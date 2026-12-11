import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

async function walk(dir) {
  const files = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function hasFileIgnoreDirective(source) {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:\/\/|\/\*)\s*@migrate-ignore\b/.test(trimmed)) return true;
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      if (/@migrate-ignore\b/.test(trimmed)) return true;
      continue;
    }
    break;
  }
  return false;
}

function hasNodeIgnoreDirective(sf, node) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart());
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((r) => /@migrate-ignore\b/.test(sf.text.slice(r.pos, r.end)));
}

function hasTodoMarker(sf, node) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart());
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((r) => /TODO\(migrate\):/.test(sf.text.slice(r.pos, r.end)));
}

function getScriptKind(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx" || ext === ".js") return ts.ScriptKind.JSX;
  if (ext === ".ts") return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function findFetchCallInNode(sf, rootNode) {
  let result = null;
  const visit = (node) => {
    if (result) return;
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "fetch" && node.arguments.length >= 1) {
        result = { kind: "fetch", urlText: node.arguments[0].getText(sf) };
        return;
      }
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "axios" &&
        node.expression.name.text === "get" &&
        node.arguments.length >= 1
      ) {
        result = { kind: "axios", urlText: node.arguments[0].getText(sf) };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(rootNode, visit);
  return result;
}

function parseUseStateStmt(stmt) {
  if (!ts.isVariableStatement(stmt) || stmt.declarationList.declarations.length !== 1) return null;
  const decl = stmt.declarationList.declarations[0];
  if (
    !decl ||
    !ts.isArrayBindingPattern(decl.name) ||
    decl.name.elements.length < 1 ||
    !decl.initializer ||
    !ts.isCallExpression(decl.initializer) ||
    !ts.isIdentifier(decl.initializer.expression) ||
    decl.initializer.expression.text !== "useState"
  ) {
    return null;
  }
  const firstEl = decl.name.elements[0];
  if (!firstEl || !ts.isBindingElement(firstEl) || !ts.isIdentifier(firstEl.name)) return null;
  return { varName: firstEl.name.text, stmt };
}

function transformQueryAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let needsUseQueryImport = false;
  const hasUseQueryImport = /from\s+["']@tanstack\/react-query["']/.test(source);

  const visitBlock = (block) => {
    if (!ts.isBlock(block)) return;

    let dataState = null;
    let loadingState = null;
    let errorState = null;

    for (const stmt of block.statements) {
      if (hasNodeIgnoreDirective(sf, stmt)) continue;

      const parsedState = parseUseStateStmt(stmt);
      if (parsedState) {
        if (/^(is)?loading$/i.test(parsedState.varName)) {
          loadingState = parsedState;
        } else if (/^err(or)?$/i.test(parsedState.varName)) {
          errorState = parsedState;
        } else if (!dataState) {
          dataState = parsedState;
        }
        continue;
      }

      if (
        ts.isExpressionStatement(stmt) &&
        ts.isCallExpression(stmt.expression) &&
        ts.isIdentifier(stmt.expression.expression) &&
        stmt.expression.expression.text === "useEffect" &&
        stmt.expression.arguments.length >= 1
      ) {
        const effectCb = stmt.expression.arguments[0];
        const fetchInfo = effectCb ? findFetchCallInNode(sf, effectCb) : null;
        if (!fetchInfo) continue;

        if (dataState && loadingState) {
          needsUseQueryImport = true;
          const queryFn =
            fetchInfo.kind === "fetch"
              ? `async () => (await fetch(${fetchInfo.urlText})).json()`
              : `async () => (await axios.get(${fetchInfo.urlText})).data`;
          const keyExpr = fetchInfo.urlText;

          const destructured = [
            dataState.varName === "data" ? "data" : `data: ${dataState.varName}`,
            loadingState.varName === "isLoading" ? "isLoading" : `isLoading: ${loadingState.varName}`,
            ...(errorState
              ? [errorState.varName === "error" ? "error" : `error: ${errorState.varName}`]
              : []),
          ];

          const useQueryCode = [
            `const { ${destructured.join(", ")} } = useQuery({`,
            `  queryKey: [${keyExpr}],`,
            `  queryFn: ${queryFn},`,
            `});`,
          ].join("\n  ");

          // Replace useEffect statement with useQuery(...) and remove the old useState triplet statements
          edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), replacement: useQueryCode });
          for (const stateEntry of [dataState, loadingState, errorState]) {
            if (!stateEntry) continue;
            let start = stateEntry.stmt.getStart(sf);
            while (start > 0 && (source[start - 1] === " " || source[start - 1] === "\t")) {
              start -= 1;
            }
            let end = stateEntry.stmt.getEnd();
            if (source[end] === "\r" && source[end + 1] === "\n") end += 2;
            else if (source[end] === "\n") end += 1;
            edits.push({ start, end, replacement: "" });
          }
          dataState = null;
          loadingState = null;
          errorState = null;
        } else if (!hasTodoMarker(sf, stmt)) {
          const start = stmt.getStart(sf);
          edits.push({
            start,
            end: start,
            replacement: "// TODO(migrate): convert useEffect fetch to TanStack useQuery()\n  ",
          });
        }
      }
    }
  };

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;
    if (ts.isBlock(node)) {
      visitBlock(node);
    }
    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  if (edits.length === 0) return source;
  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }

  // Collapse extra blank lines left by removed useState statements
  next = next.replace(/\{\n\n+/g, "{\n").replace(/\n{3,}/g, "\n\n");

  if (needsUseQueryImport && !hasUseQueryImport) {
    next = `import { useQuery } from "@tanstack/react-query";\n${next}`;
  }

  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformQueryAst(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
