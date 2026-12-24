import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".newleaf"]);
const ASYNC_HEADER_APIS = new Set(["cookies", "headers", "draftMode"]);
const APP_ROUTE_FILES = /^(page|layout|route|template|default|error|loading|not-found)\.(js|jsx|ts|tsx)$/;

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

function getScriptKind(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx" || ext === ".js") return ts.ScriptKind.JSX;
  if (ext === ".ts") return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function isAppRouterFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return /(?:^|\/)app\/.+/.test(normalized) && APP_ROUTE_FILES.test(basename(filePath));
}

function findEnclosingFunction(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur) || ts.isArrowFunction(cur)) {
      return cur;
    }
    cur = cur.parent;
  }
  return null;
}

function isAsyncFunction(fnNode) {
  return Boolean(fnNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function getAsyncInsertPosition(fnNode, sf) {
  if (ts.isFunctionDeclaration(fnNode) || ts.isFunctionExpression(fnNode)) {
    const fnKw = fnNode.getChildren(sf).find((c) => c.kind === ts.SyntaxKind.FunctionKeyword);
    if (fnKw) return fnKw.getStart(sf);
  }
  if (ts.isArrowFunction(fnNode)) {
    return fnNode.getStart(sf);
  }
  return null;
}

function isPromiseType(typeNode, sf) {
  return typeNode.getText(sf).trim().startsWith("Promise<");
}

function transformAsyncRequestApis(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const importedAsyncApis = new Set();

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === "next/headers" &&
      stmt.importClause?.namedBindings &&
      ts.isNamedImports(stmt.importClause.namedBindings)
    ) {
      for (const el of stmt.importClause.namedBindings.elements) {
        const importedName = el.propertyName?.text ?? el.name.text;
        if (ASYNC_HEADER_APIS.has(importedName)) {
          importedAsyncApis.add(el.name.text);
        }
      }
    }
  }

  const isAppFile = isAppRouterFile(filePath);
  if (importedAsyncApis.size === 0 && !isAppFile) return source;

  const edits = [];
  const asyncFunctionsToMark = new Set();

  const markEnclosingAsync = (node) => {
    const fn = findEnclosingFunction(node);
    if (fn && !isAsyncFunction(fn)) {
      asyncFunctionsToMark.add(fn);
    }
  };

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. cookies() / headers() / draftMode() -> await ...()
    if (
      importedAsyncApis.size > 0 &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      importedAsyncApis.has(node.expression.text) &&
      node.arguments.length === 0 &&
      !ts.isAwaitExpression(node.parent)
    ) {
      markEnclosingAsync(node);
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `await ${node.getText(sf)}`,
      });
      return;
    }

    // 2. App Router params / searchParams Promise<...> types and `const { ... } = params` -> `await params`
    if (isAppFile) {
      if (
        ts.isPropertySignature(node) &&
        ts.isIdentifier(node.name) &&
        (node.name.text === "params" || node.name.text === "searchParams") &&
        node.type &&
        !isPromiseType(node.type, sf)
      ) {
        edits.push({
          start: node.type.getStart(sf),
          end: node.type.getEnd(),
          replacement: `Promise<${node.type.getText(sf)}>`,
        });
      }

      if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        ts.isIdentifier(node.initializer) &&
        (node.initializer.text === "params" || node.initializer.text === "searchParams") &&
        !ts.isAwaitExpression(node.initializer.parent)
      ) {
        const fn = findEnclosingFunction(node);
        if (fn && fn.parameters.some((p) => p.getText(sf).includes(node.initializer.text))) {
          markEnclosingAsync(node);
          edits.push({
            start: node.initializer.getStart(sf),
            end: node.initializer.getEnd(),
            replacement: `await ${node.initializer.text}`,
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  for (const fn of asyncFunctionsToMark) {
    const pos = getAsyncInsertPosition(fn, sf);
    if (pos !== null) {
      edits.push({ start: pos, end: pos, replacement: "async " });
    }
  }

  if (edits.length === 0) return source;

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }
  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const orig = await readFile(file, "utf8");
  const next = transformAsyncRequestApis(file, orig);
  if (next !== orig) {
    await writeFile(file, next, "utf8");
  }
}
