import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

const CSS_PROP_MAP = new Map([
  ["display:flex", "flex"],
  ["display:grid", "grid"],
  ["display:block", "block"],
  ["display:inline-block", "inline-block"],
  ["display:none", "hidden"],
  ["flex-direction:column", "flex-col"],
  ["flex-direction:row", "flex-row"],
  ["align-items:center", "items-center"],
  ["justify-content:center", "justify-center"],
  ["justify-content:space-between", "justify-between"],
  ["padding:4px", "p-1"],
  ["padding:8px", "p-2"],
  ["padding:12px", "p-3"],
  ["padding:16px", "p-4"],
  ["padding:24px", "p-6"],
  ["margin:8px", "m-2"],
  ["margin:16px", "m-4"],
  ["gap:8px", "gap-2"],
  ["gap:16px", "gap-4"],
  ["border-radius:4px", "rounded"],
  ["border-radius:8px", "rounded-lg"],
  ["border-radius:9999px", "rounded-full"],
  ["font-weight:bold", "font-bold"],
  ["font-weight:600", "font-semibold"],
  ["color:white", "text-white"],
  ["color:#fff", "text-white"],
  ["color:black", "text-black"],
  ["width:100%", "w-full"],
  ["text-align:center", "text-center"],
  ["cursor:pointer", "cursor-pointer"],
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

function cssBlockToTailwind(cssText) {
  const classes = [];
  const unmapped = [];
  for (const rawDecl of cssText.split(";")) {
    const decl = rawDecl.trim();
    if (!decl) continue;
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim().toLowerCase();
    const key = `${prop}:${val}`;
    const tw = CSS_PROP_MAP.get(key);
    if (tw) {
      classes.push(tw);
    } else {
      unmapped.push(decl);
    }
  }
  return { classes, unmapped };
}

function transformTailwindAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let styledImportStmt = null;
  let remainingStyledCalls = 0;

  for (const stmt of sf.statements) {
    if (hasNodeIgnoreDirective(sf, stmt)) continue;

    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === "styled-components"
    ) {
      styledImportStmt = stmt;
      continue;
    }

    if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) {
      const decl = stmt.declarationList.declarations[0];
      if (
        decl &&
        ts.isIdentifier(decl.name) &&
        decl.initializer &&
        ts.isTaggedTemplateExpression(decl.initializer) &&
        ts.isPropertyAccessExpression(decl.initializer.tag) &&
        ts.isIdentifier(decl.initializer.tag.expression) &&
        decl.initializer.tag.expression.text === "styled"
      ) {
        const compName = decl.name.text;
        const htmlTag = decl.initializer.tag.name.text;
        const tpl = decl.initializer.template;

        if (!ts.isNoSubstitutionTemplateLiteral(tpl)) {
          remainingStyledCalls += 1;
          if (!hasTodoMarker(sf, stmt)) {
            const start = stmt.getStart(sf);
            edits.push({
              start,
              end: start,
              replacement: "// TODO(migrate): convert dynamic styled-components interpolation to Tailwind\n",
            });
          }
          continue;
        }

        const { classes, unmapped } = cssBlockToTailwind(tpl.text);
        const classAttr = classes.length > 0 ? ` className="${classes.join(" ")}"` : "";
        const isExported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        const exportPrefix = isExported ? "export " : "";
        const todoPrefix =
          unmapped.length > 0
            ? `// TODO(migrate): review unmapped CSS rules: ${unmapped.join("; ")}\n`
            : "";
        const isTsx = extname(filePath).toLowerCase() === ".tsx";
        const propsType = isTsx ? `: React.ComponentProps<"${htmlTag}">` : "";
        const replacement = `${todoPrefix}${exportPrefix}function ${compName}({ className = "", ...props }${propsType}) {\n  return <${htmlTag}${classAttr ? ` className={\`${classes.join(" ")} \${className}\`.trim()}` : ` className={className}`} {...props} />;\n}`;

        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          replacement,
        });
      }
    }
  }

  if (styledImportStmt && remainingStyledCalls === 0 && edits.length > 0) {
    let end = styledImportStmt.getEnd();
    if (source[end] === "\r" && source[end + 1] === "\n") end += 2;
    else if (source[end] === "\n") end += 1;
    edits.push({ start: styledImportStmt.getStart(sf), end, replacement: "" });
  }

  if (edits.length === 0) return source;
  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }
  return next.replace(/^\n+/, "");
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformTailwindAst(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
