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

function toCamelCase(raw) {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+([a-z0-9])/g, (_, c) => c.toUpperCase())
    .replace(/[^a-z0-9]/g, "");
}

function transformReduxAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let needsConfigureStore = false;
  let needsCreateSlice = false;
  const hasRtkImport = /from\s+["']@reduxjs\/toolkit["']/.test(source);

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. Rewrite `import { createStore } from "redux"` -> `import { configureStore } from "@reduxjs/toolkit"`
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "redux"
    ) {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        const hasCreateStore = named.elements.some(
          (el) => el.name.text === "createStore" || el.name.text === "legacy_createStore",
        );
        if (hasCreateStore) {
          edits.push({
            start: node.getStart(sf),
            end: node.getEnd(),
            replacement: 'import { configureStore } from "@reduxjs/toolkit";',
          });
          return;
        }
      }
    }

    // 2. createStore(reducer) -> configureStore({ reducer })
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "createStore" || node.expression.text === "legacy_createStore") &&
      node.arguments.length === 1
    ) {
      const reducerArg = node.arguments[0].getText(sf);
      needsConfigureStore = true;
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `configureStore({ reducer: ${reducerArg} })`,
      });
      return;
    }

    // 3. Flag `connect(...)` HOC calls with standardized TODO(migrate)
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "connect"
    ) {
      const stmt = node.parent;
      if (stmt && !hasTodoMarker(sf, stmt)) {
        const start = stmt.getStart(sf);
        edits.push({
          start,
          end: start,
          replacement: "// TODO(migrate): replace connect() HOC with useSelector/useDispatch hooks\n",
        });
      }
    }

    // 4. Convert simple switch/case reducer functions into createSlice()
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      node.parameters.length === 2 &&
      node.body
    ) {
      const stateParam = node.parameters[0];
      const actionParam = node.parameters[1];
      const switchStmt = node.body.statements.find((s) => ts.isSwitchStatement(s));
      if (
        stateParam &&
        actionParam &&
        ts.isIdentifier(stateParam.name) &&
        ts.isIdentifier(actionParam.name) &&
        switchStmt &&
        ts.isPropertyAccessExpression(switchStmt.expression) &&
        ts.isIdentifier(switchStmt.expression.expression) &&
        switchStmt.expression.expression.text === actionParam.name.text &&
        switchStmt.expression.name.text === "type"
      ) {
        const sliceName = node.name.text.replace(/Reducer$/i, "") || node.name.text;
        const initialStateText = stateParam.initializer ? stateParam.initializer.getText(sf) : "{}";
        const reducerEntries = [];
        let convertible = true;

        for (const clause of switchStmt.caseBlock.clauses) {
          if (ts.isDefaultClause(clause)) continue;
          if (!ts.isStringLiteral(clause.expression)) {
            convertible = false;
            break;
          }
          const retStmt = clause.statements.find((s) => ts.isReturnStatement(s));
          if (!retStmt || !retStmt.expression) {
            convertible = false;
            break;
          }
          const actionKey = toCamelCase(clause.expression.text);
          const rawExpr = retStmt.expression.getText(sf);
          const bodyExpr = ts.isObjectLiteralExpression(retStmt.expression)
            ? `(${rawExpr})`
            : rawExpr;
          reducerEntries.push(`    ${actionKey}: (${stateParam.name.text}, ${actionParam.name.text}) => ${bodyExpr},`);
        }

        if (convertible && reducerEntries.length > 0) {
          needsCreateSlice = true;
          const sliceVar = `${sliceName}Slice`;
          const replacement = [
            `export const ${sliceVar} = createSlice({`,
            `  name: "${sliceName}",`,
            `  initialState: ${initialStateText},`,
            `  reducers: {`,
            ...reducerEntries,
            `  },`,
            `});`,
            `export default ${sliceVar}.reducer;`,
          ].join("\n");
          edits.push({
            start: node.getStart(sf),
            end: node.getEnd(),
            replacement,
          });
          return;
        }
      }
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

  if (!hasRtkImport) {
    const rtkImports = [];
    if (needsCreateSlice && !/import\s*\{[^}]*\bcreateSlice\b/.test(next)) {
      rtkImports.push("createSlice");
    }
    if (needsConfigureStore && !/import\s*\{[^}]*\bconfigureStore\b/.test(next)) {
      rtkImports.push("configureStore");
    }
    if (rtkImports.length > 0) {
      if (next.includes('from "@reduxjs/toolkit"')) {
        next = next.replace(
          /import\s*\{([^}]+)\}\s*from\s*"@reduxjs\/toolkit";/,
          (_, existing) => `import { ${existing.trim()}, ${rtkImports.join(", ")} } from "@reduxjs/toolkit";`,
        );
      } else {
        next = `import { ${rtkImports.join(", ")} } from "@reduxjs/toolkit";\n${next}`;
      }
    }
  }

  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformReduxAst(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
