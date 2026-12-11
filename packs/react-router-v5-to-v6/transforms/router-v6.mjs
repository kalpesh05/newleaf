import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);
const ROUTER_MODULES = new Set(["react-router-dom", "react-router"]);
const IMPORT_RENAMES = new Map([
  ["Switch", "Routes"],
  ["useHistory", "useNavigate"],
  ["Redirect", "Navigate"],
]);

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

function transformRouterV6Ast(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  const historyVarNames = new Set();

  // First pass: collect variables initialized with `useHistory()`
  const collectHistoryVars = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "useHistory"
    ) {
      historyVarNames.add(node.name.text);
    }
    ts.forEachChild(node, collectHistoryVars);
  };
  ts.forEachChild(sf, collectHistoryVars);

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. Rename react-router-dom / react-router named imports: Switch -> Routes, useHistory -> useNavigate, Redirect -> Navigate
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      ROUTER_MODULES.has(node.moduleSpecifier.text) &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const spec of node.importClause.namedBindings.elements) {
        if (!spec.propertyName && IMPORT_RENAMES.has(spec.name.text)) {
          edits.push({
            start: spec.name.getStart(sf),
            end: spec.name.getEnd(),
            replacement: IMPORT_RENAMES.get(spec.name.text),
          });
        }
      }
      return;
    }

    // 2. <Switch> / </Switch> -> <Routes> / </Routes>
    if (ts.isJsxOpeningElement(node) && ts.isIdentifier(node.tagName) && node.tagName.text === "Switch") {
      edits.push({ start: node.tagName.getStart(sf), end: node.tagName.getEnd(), replacement: "Routes" });
    }
    if (ts.isJsxClosingElement(node) && ts.isIdentifier(node.tagName) && node.tagName.text === "Switch") {
      edits.push({ start: node.tagName.getStart(sf), end: node.tagName.getEnd(), replacement: "Routes" });
    }

    // 3. <Route exact path="..." component={Home} /> -> <Route path="..." element={<Home />} />
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === "Route"
    ) {
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) continue;
        const attrName = attr.name.text;
        if (attrName === "exact") {
          // Remove exact prop (+ preceding whitespace)
          edits.push({
            start: attr.getFullStart(),
            end: attr.getEnd(),
            replacement: "",
          });
        } else if (attrName === "component" && attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
          const compExpr = attr.initializer.expression.getText(sf);
          edits.push({
            start: attr.getStart(sf),
            end: attr.getEnd(),
            replacement: `element={<${compExpr} />}`,
          });
        }
      }
    }

    // 4. <Redirect to="/login" /> -> <Navigate to="/login" replace />
    if (ts.isJsxSelfClosingElement(node) && ts.isIdentifier(node.tagName) && node.tagName.text === "Redirect") {
      edits.push({ start: node.tagName.getStart(sf), end: node.tagName.getEnd(), replacement: "Navigate" });
      const hasReplace = node.attributes.properties.some(
        (a) => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === "replace",
      );
      if (!hasReplace) {
        const insertPos = node.attributes.getEnd();
        edits.push({ start: insertPos, end: insertPos, replacement: " replace" });
      }
    }

    // 5. const history = useHistory() -> const navigate = useNavigate()
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      historyVarNames.has(node.name.text) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "useHistory"
    ) {
      edits.push({ start: node.name.getStart(sf), end: node.name.getEnd(), replacement: "navigate" });
      edits.push({
        start: node.initializer.expression.getStart(sf),
        end: node.initializer.expression.getEnd(),
        replacement: "useNavigate",
      });
      return;
    }

    // 6. useHistory() standalone call -> useNavigate()
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "useHistory"
    ) {
      edits.push({ start: node.expression.getStart(sf), end: node.expression.getEnd(), replacement: "useNavigate" });
      return;
    }

    // 7. history.push(x) -> navigate(x), history.replace(x) -> navigate(x, { replace: true }), history.goBack() -> navigate(-1)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      historyVarNames.has(node.expression.expression.text)
    ) {
      const method = node.expression.name.text;
      const arg0 = node.arguments[0]?.getText(sf);
      if (method === "push" && arg0) {
        edits.push({ start: node.getStart(sf), end: node.getEnd(), replacement: `navigate(${arg0})` });
        return;
      }
      if (method === "replace" && arg0) {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `navigate(${arg0}, { replace: true })`,
        });
        return;
      }
      if (method === "goBack") {
        edits.push({ start: node.getStart(sf), end: node.getEnd(), replacement: "navigate(-1)" });
        return;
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
  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformRouterV6Ast(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
