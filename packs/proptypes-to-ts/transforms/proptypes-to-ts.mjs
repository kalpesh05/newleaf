import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

const PROP_TYPE_MAP = new Map([
  ["string", "string"],
  ["number", "number"],
  ["bool", "boolean"],
  ["func", "(...args: unknown[]) => unknown"],
  ["array", "unknown[]"],
  ["object", "Record<string, unknown>"],
  ["node", "React.ReactNode"],
  ["element", "React.ReactElement"],
  ["any", "unknown"],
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
    } else if (/\.(js|jsx)$/.test(entry.name)) {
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

function containsJsx(sf) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return found;
}

function propTypeExprToTs(expr, sf) {
  let required = false;
  let target = expr;
  if (ts.isPropertyAccessExpression(target) && target.name.text === "isRequired") {
    required = true;
    target = target.expression;
  }
  let tsType = "unknown";
  if (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "PropTypes"
  ) {
    tsType = PROP_TYPE_MAP.get(target.name.text) ?? "unknown";
  } else if (ts.isCallExpression(target)) {
    const callee = target.expression.getText(sf);
    const arg0 = target.arguments[0];
    if (callee.endsWith(".arrayOf") && arg0) {
      const inner = propTypeExprToTs(arg0, sf).tsType;
      tsType = inner.includes("|") || inner.includes("=>") ? `Array<${inner}>` : `${inner}[]`;
    } else if ((callee.endsWith(".shape") || callee.endsWith(".exact")) && arg0 && ts.isObjectLiteralExpression(arg0)) {
      const shapeFields = [];
      for (const p of arg0.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          const inner = propTypeExprToTs(p.initializer, sf);
          shapeFields.push(`${p.name.text}${inner.required ? "" : "?"}: ${inner.tsType}`);
        }
      }
      tsType = shapeFields.length > 0 ? `{ ${shapeFields.join("; ")} }` : "Record<string, unknown>";
    } else if (callee.endsWith(".oneOf") && arg0 && ts.isArrayLiteralExpression(arg0)) {
      const lits = arg0.elements
        .map((el) => (ts.isStringLiteral(el) || ts.isNumericLiteral(el) ? el.getText(sf) : null))
        .filter(Boolean);
      tsType = lits.length > 0 ? lits.join(" | ") : "unknown";
    } else if (callee.endsWith(".oneOfType") && arg0 && ts.isArrayLiteralExpression(arg0)) {
      const union = arg0.elements.map((el) => propTypeExprToTs(el, sf).tsType);
      tsType = union.length > 0 ? [...new Set(union)].join(" | ") : "unknown";
    } else if (callee.endsWith(".objectOf") && arg0) {
      const inner = propTypeExprToTs(arg0, sf).tsType;
      tsType = `Record<string, ${inner}>`;
    }
  }
  return { tsType, required };
}

function transformPropTypesAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) {
    return { code: source, targetExt: extname(filePath).toLowerCase() };
  }

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX);
  const hasJsx = extname(filePath).toLowerCase() === ".jsx" || containsJsx(sf);
  const targetExt = hasJsx ? ".tsx" : ".ts";
  const edits = [];
  const interfacesToEmit = new Map();

  const defaultPropKeys = new Map();

  for (const stmt of sf.statements) {
    if (hasNodeIgnoreDirective(sf, stmt)) continue;

    // 1. Remove `import PropTypes from "prop-types";`
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === "prop-types"
    ) {
      let end = stmt.getEnd();
      if (source[end] === "\r" && source[end + 1] === "\n") end += 2;
      else if (source[end] === "\n") end += 1;
      edits.push({ start: stmt.getStart(sf), end, replacement: "" });
      continue;
    }

    // 2. Collect `Comp.defaultProps = { ... };`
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
      const keys = new Set();
      for (const prop of stmt.expression.right.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          keys.add(prop.name.text);
        }
      }
      defaultPropKeys.set(compName, keys);
    }

    // 3. Collect `Comp.propTypes = { ... };`
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(stmt.expression.left) &&
      stmt.expression.left.name.text === "propTypes" &&
      ts.isIdentifier(stmt.expression.left.expression) &&
      ts.isObjectLiteralExpression(stmt.expression.right)
    ) {
      const compName = stmt.expression.left.expression.text;
      const ifaceName = `${compName}Props`;
      const defaults = defaultPropKeys.get(compName);
      const fields = [];
      for (const prop of stmt.expression.right.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          const { tsType, required } = propTypeExprToTs(prop.initializer, sf);
          const isOpt = !required || Boolean(defaults?.has(prop.name.text));
          fields.push(`  ${prop.name.text}${isOpt ? "?" : ""}: ${tsType};`);
        }
      }
      if (fields.length > 0) {
        interfacesToEmit.set(compName, {
          ifaceName,
          ifaceText: `export interface ${ifaceName} {\n${fields.join("\n")}\n}\n`,
        });
        let end = stmt.getEnd();
        if (source[end] === "\r" && source[end + 1] === "\n") end += 2;
        else if (source[end] === "\n") end += 1;
        edits.push({ start: stmt.getStart(sf), end, replacement: "" });
      }
    }
  }

  // 4. Annotate matching function, arrow/memo/forwardRef, and class components
  for (const stmt of sf.statements) {
    if (hasNodeIgnoreDirective(sf, stmt)) continue;
    if (ts.isFunctionDeclaration(stmt) && stmt.name && interfacesToEmit.has(stmt.name.text)) {
      const info = interfacesToEmit.get(stmt.name.text);
      const firstParam = stmt.parameters[0];
      if (firstParam && !firstParam.type) {
        const typePos = firstParam.initializer ? firstParam.name.getEnd() : firstParam.getEnd();
        edits.push({
          start: typePos,
          end: typePos,
          replacement: `: ${info.ifaceName}`,
        });
      }
      const start = stmt.getStart(sf);
      edits.push({ start, end: start, replacement: `${info.ifaceText}\n` });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !interfacesToEmit.has(decl.name.text)) continue;
        const info = interfacesToEmit.get(decl.name.text);
        let fn = decl.initializer;
        if (fn && ts.isCallExpression(fn) && fn.arguments[0]) {
          fn = fn.arguments[0];
        }
        if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
          const firstParam = fn.parameters[0];
          if (firstParam && !firstParam.type) {
            const typePos = firstParam.initializer
              ? firstParam.name.getEnd()
              : firstParam.getEnd();
            edits.push({
              start: typePos,
              end: typePos,
              replacement: `: ${info.ifaceName}`,
            });
          }
          const start = stmt.getStart(sf);
          edits.push({ start, end: start, replacement: `${info.ifaceText}\n` });
        }
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name && interfacesToEmit.has(stmt.name.text)) {
      const info = interfacesToEmit.get(stmt.name.text);
      const heritage = stmt.heritageClauses?.[0]?.types?.[0];
      if (heritage && !heritage.typeArguments) {
        edits.push({
          start: heritage.getEnd(),
          end: heritage.getEnd(),
          replacement: `<${info.ifaceName}, Record<string, unknown>>`,
        });
      }
      const start = stmt.getStart(sf);
      edits.push({ start, end: start, replacement: `${info.ifaceText}\n` });
    }
  }

  if (edits.length === 0) {
    return { code: source, targetExt };
  }

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }
  next = next.replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
  return { code: next, targetExt };
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const { code, targetExt } = transformPropTypesAst(file, original);
  if (code !== original) {
    await writeFile(file, code, "utf8");
  }
  const currentExt = extname(file).toLowerCase();
  if (!hasFileIgnoreDirective(original) && currentExt !== targetExt) {
    await rename(file, `${file.slice(0, -currentExt.length)}${targetExt}`);
  }
}
