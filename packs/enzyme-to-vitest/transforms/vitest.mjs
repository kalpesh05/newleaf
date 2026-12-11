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

function transformVitestAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let usesFireEvent = false;
  let usesVi = false;
  const hasViImport = /from\s+["']vitest["']/.test(source) && /\bvi\b/.test(source);
  let enzymeImportNode = null;

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. Track `import { shallow, mount } from "enzyme"`
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "enzyme"
    ) {
      enzymeImportNode = node;
      return;
    }

    // 2. shallow(...) / mount(...) -> render(...)
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "shallow" || node.expression.text === "mount")
    ) {
      edits.push({
        start: node.expression.getStart(sf),
        end: node.expression.getEnd(),
        replacement: "render",
      });
    }

    // 3. target.simulate("click", ...) -> fireEvent.click(target, ...)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "simulate" &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const targetText = node.expression.expression.getText(sf);
      const eventName = node.arguments[0].text;
      const extraArgs = node.arguments.slice(1).map((a) => a.getText(sf));
      const callArgs = [targetText, ...extraArgs].join(", ");
      usesFireEvent = true;
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `fireEvent.${eventName}(${callArgs})`,
      });
      return;
    }

    // 4. jest.* -> vi.*
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "jest"
    ) {
      usesVi = true;
      edits.push({
        start: node.expression.getStart(sf),
        end: node.expression.getEnd(),
        replacement: "vi",
      });
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  if (enzymeImportNode) {
    const rtlImports = usesFireEvent ? ["render", "fireEvent"] : ["render"];
    edits.push({
      start: enzymeImportNode.getStart(sf),
      end: enzymeImportNode.getEnd(),
      replacement: `import { ${rtlImports.join(", ")} } from "@testing-library/react";`,
    });
  }

  if (edits.length === 0) return source;

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }

  if (usesVi && !hasViImport) {
    next = `import { vi } from "vitest";\n${next}`;
  }

  return next;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformVitestAst(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
