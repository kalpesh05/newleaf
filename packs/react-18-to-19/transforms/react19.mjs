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

function getScriptKind(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx" || ext === ".js") return ts.ScriptKind.JSX;
  if (ext === ".ts") return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function isForwardRefCall(node) {
  if (!ts.isCallExpression(node)) return false;
  if (ts.isIdentifier(node.expression) && node.expression.text === "forwardRef") {
    return true;
  }
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "React" &&
    node.expression.name.text === "forwardRef"
  ) {
    return true;
  }
  return false;
}

function isReactDomRenderCall(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "ReactDOM" &&
    node.expression.name.text === "render" &&
    node.arguments.length >= 2
  );
}

function transformReact19Ast(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let needsCreateRootImport = false;
  const hasCreateRootImport = source.includes("react-dom/client") && source.includes("createRoot");

  // Collect defaultProps assignments: ComponentName.defaultProps = { ... }
  const defaultPropsMap = new Map();
  for (const stmt of sf.statements) {
    if (hasNodeIgnoreDirective(sf, stmt)) continue;
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(stmt.expression.left) &&
      stmt.expression.left.name.text === "defaultProps" &&
      ts.isIdentifier(stmt.expression.left.expression) &&
      ts.isObjectLiteralExpression(stmt.expression.right)
    ) {
      const compName = stmt.expression.left.expression.text;
      const defaults = new Map();
      for (const prop of stmt.expression.right.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          defaults.set(prop.name.text, prop.initializer.getText(sf));
        }
      }
      if (defaults.size > 0) {
        defaultPropsMap.set(compName, { defaults, stmt });
      }
    }
  }

  // Collect React.FC<Props> / FC<Props> interface names needing children?: React.ReactNode
  const fcPropsNames = new Set();
  const collectFcTypes = (node) => {
    if (ts.isTypeReferenceNode(node)) {
      const typeName = node.typeName.getText(sf);
      if ((typeName === "React.FC" || typeName === "FC") && node.typeArguments?.length === 1) {
        const arg = node.typeArguments[0];
        if (arg && ts.isTypeReferenceNode(arg) && ts.isIdentifier(arg.typeName)) {
          fcPropsNames.add(arg.typeName.text);
        }
      }
    }
    ts.forEachChild(node, collectFcTypes);
  };
  ts.forEachChild(sf, collectFcTypes);

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. ReactDOM.render(<App />, root) -> createRoot(root).render(<App />)
    if (isReactDomRenderCall(node)) {
      const elementArg = node.arguments[0].getText(sf);
      const containerArg = node.arguments[1].getText(sf);
      needsCreateRootImport = true;
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `createRoot(${containerArg}).render(${elementArg})`,
      });
      return;
    }

    // 2. React.forwardRef((props, ref) => ...) / forwardRef(({ a }, ref) => ...)
    if (isForwardRefCall(node) && node.arguments.length >= 1) {
      const inner = node.arguments[0];
      if (inner && (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner))) {
        const params = inner.parameters;
        const firstParam = params[0];
        const secondParam = params[1];
        const refName = secondParam ? secondParam.name.getText(sf) : "ref";

        let newParamsText;
        if (firstParam && ts.isObjectBindingPattern(firstParam.name)) {
          const existingElements = firstParam.name.elements.map((el) => el.getText(sf));
          if (!existingElements.some((e) => e === refName || e.startsWith(`${refName}:`))) {
            existingElements.push(refName);
          }
          const typeAnn = firstParam.type ? `: ${firstParam.type.getText(sf)} & { ${refName}?: React.Ref<unknown> }` : "";
          newParamsText = `({ ${existingElements.join(", ")} }${typeAnn})`;
        } else if (firstParam) {
          const pName = firstParam.name.getText(sf);
          const typeAnn = firstParam.type ? `: ${firstParam.type.getText(sf)} & { ${refName}?: React.Ref<unknown> }` : "";
          newParamsText = `(${pName}${typeAnn})`;
        } else {
          newParamsText = `({ ${refName} })`;
        }

        const bodyText = inner.body.getText(sf);
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `${newParamsText} => ${bodyText}`,
        });
        return;
      }
    }

    // 3. Apply defaultProps to matching function declaration parameters
    if (ts.isFunctionDeclaration(node) && node.name && defaultPropsMap.has(node.name.text)) {
      const entry = defaultPropsMap.get(node.name.text);
      const firstParam = node.parameters[0];
      if (entry && firstParam && ts.isObjectBindingPattern(firstParam.name)) {
        const updatedElements = firstParam.name.elements.map((el) => {
          const propName = el.name.getText(sf);
          if (!el.initializer && entry.defaults.has(propName)) {
            return `${el.getText(sf)} = ${entry.defaults.get(propName)}`;
          }
          return el.getText(sf);
        });
        edits.push({
          start: firstParam.name.getStart(sf),
          end: firstParam.name.getEnd(),
          replacement: `{ ${updatedElements.join(", ")} }`,
        });
        // Remove the Component.defaultProps = ... statement
        let end = entry.stmt.getEnd();
        if (source[end] === "\r" && source[end + 1] === "\n") end += 2;
        else if (source[end] === "\n") end += 1;
        edits.push({
          start: entry.stmt.getStart(sf),
          end,
          replacement: "",
        });
      }
    }

    // 4. Patch React.FC<Props> interface to include children?: React.ReactNode
    if (ts.isInterfaceDeclaration(node) && fcPropsNames.has(node.name.text)) {
      const hasChildren = node.members.some(
        (m) => ts.isPropertySignature(m) && m.name.getText(sf) === "children",
      );
      if (!hasChildren) {
        const openBracePos = node.getText(sf).indexOf("{");
        if (openBracePos !== -1) {
          const insertPos = node.getStart(sf) + openBracePos + 1;
          edits.push({
            start: insertPos,
            end: insertPos,
            replacement: "\n  children?: React.ReactNode;",
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  if (edits.length === 0 && !needsCreateRootImport) {
    return source;
  }

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }

  if (needsCreateRootImport && !hasCreateRootImport) {
    next = `import { createRoot } from "react-dom/client";\n${next}`;
  }

  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformReact19Ast(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
