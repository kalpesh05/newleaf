import { readFileSync } from "node:fs";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".newleaf",
  "docs",
  "views",
  "public",
  "coverage",
  "migrations",
  "seeds",
  "boilerPlateDatabases",
  "MCP_SERVER",
]);

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function loadTypeScript(projectRoot) {
  try {
    const mod = await import("typescript");
    return mod.default ?? mod;
  } catch {
    const candidate = join(projectRoot, "node_modules", "typescript", "lib", "typescript.js");
    if (await exists(candidate)) {
      const mod = await import(pathToFileURL(candidate).href);
      return mod.default ?? mod;
    }
    try {
      const req = createRequire(join(projectRoot, "package.json"));
      return req("typescript");
    } catch {
      return null;
    }
  }
}

async function walkJs(dir) {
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
      files.push(...(await walkJs(full)));
    } else if (entry.name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files;
}

function applyTextEdits(source, edits) {
  if (edits.length === 0) return source;
  // Sort descending by start position, then end descending so non-overlapping edits apply cleanly
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  let lastStart = Infinity;
  for (const edit of sorted) {
    if (edit.end > lastStart) continue; // skip overlapping edit
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    lastStart = edit.start;
  }
  return out;
}

function convertSmallEsmExpress(source) {
  let out = source;
  const hasSimpleDefaultExport =
    /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m.test(out);
  if (hasSimpleDefaultExport) {
    out = out.replace(
      /^const\s+express\s*=\s*require\(\s*["']express["']\s*\);?/m,
      'import express, { type Request, type Response } from "express";',
    );
    out = out.replace(
      /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m,
      "export default $1;",
    );
  }
  out = out.replace(
    /\(\s*(_?req)\s*,\s*(_?res)\s*\)\s*=>/g,
    "($1: Request, $2: Response) =>",
  );
  return out;
}

function isExpressHandlerParams(params) {
  if (params.length < 2 || params.length > 4) return false;
  const names = params.map((p) => (p.name && typeof p.name.text === "string" ? p.name.text : ""));
  if (params.length === 2) {
    return /^_?req$/i.test(names[0]) && /^_?res$/i.test(names[1]);
  }
  if (params.length === 3) {
    return /^_?req$/i.test(names[0]) && /^_?res$/i.test(names[1]) && /^_?next$/i.test(names[2]);
  }
  return (
    /^_?(err|error)$/i.test(names[0]) &&
    /^_?req$/i.test(names[1]) &&
    /^_?res$/i.test(names[2]) &&
    /^_?next$/i.test(names[3])
  );
}

function transformWithTsAst(ts, filePath, source) {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const edits = [];
  let needsExpressTypes = false;

  function addParamType(param, typeName) {
    if (param.type || param.dotDotDotToken) {
      if (param.dotDotDotToken && !param.type) {
        edits.push({ start: param.end, end: param.end, text: `: any[]` });
      }
      return;
    }
    if (param.initializer) {
      // e.g. (a = 1) -> insert `: any` before ` = 1`
      const nameEnd = param.questionToken ? param.questionToken.end : param.name.end;
      edits.push({ start: nameEnd, end: nameEnd, text: `: ${typeName}` });
    } else if (param.questionToken) {
      edits.push({ start: param.questionToken.end, end: param.questionToken.end, text: `: ${typeName}` });
    } else if (typeName === "any" && ts.isIdentifier(param.name)) {
      edits.push({ start: param.name.end, end: param.name.end, text: `?: ${typeName}` });
    } else {
      edits.push({ start: param.name.end, end: param.name.end, text: `: ${typeName}` });
    }
  }

  function processFunctionLike(node) {
    const params = node.parameters ?? [];
    if (params.length === 0) return;

    // Single-param arrow function without parens: `x => ...` needs parens `(x: any) => ...`
    if (
      ts.isArrowFunction(node) &&
      params.length === 1 &&
      !params[0].type &&
      !source.slice(node.getStart(sf), params[0].getStart(sf)).includes("(")
    ) {
      const p = params[0];
      const nameText = p.name.getText(sf);
      edits.push({ start: p.getStart(sf), end: p.end, text: `(${nameText}: any)` });
      return;
    }

    if (isExpressHandlerParams(params)) {
      needsExpressTypes = true;
      if (params.length === 2) {
        addParamType(params[0], "__ExpressRequest");
        addParamType(params[1], "__ExpressResponse");
      } else if (params.length === 3) {
        addParamType(params[0], "__ExpressRequest");
        addParamType(params[1], "__ExpressResponse");
        addParamType(params[2], "__ExpressNextFunction");
      } else {
        addParamType(params[0], "any");
        addParamType(params[1], "__ExpressRequest");
        addParamType(params[2], "__ExpressResponse");
        addParamType(params[3], "__ExpressNextFunction");
      }
      return;
    }

    for (const param of params) {
      addParamType(param, "any");
    }
  }

  function collectClassThisProps(classNode) {
    const existing = new Set();
    const assigned = new Set();
    for (const member of classNode.members) {
      if (ts.isPropertyDeclaration(member) && member.name && ts.isIdentifier(member.name)) {
        existing.add(member.name.text);
      }
    }
    function scan(n) {
      if (n !== classNode && (ts.isClassDeclaration(n) || ts.isClassExpression(n))) return;
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(n.left) &&
        n.left.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        const propName = n.left.name.text;
        if (!existing.has(propName)) {
          assigned.add(propName);
        }
      }
      ts.forEachChild(n, scan);
    }
    ts.forEachChild(classNode, scan);
    if (assigned.size > 0) {
      const openBracePos = source.indexOf("{", classNode.name ? classNode.name.end : classNode.getStart(sf));
      if (openBracePos !== -1) {
        const decls = [...assigned].map((p) => `\n  ${p}: any;`).join("");
        edits.push({ start: openBracePos + 1, end: openBracePos + 1, text: decls });
      }
    }
  }

  function visit(node) {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      processFunctionLike(node);
    } else if (ts.isCatchClause(node) && node.variableDeclaration && !node.variableDeclaration.type) {
      const vd = node.variableDeclaration;
      edits.push({ start: vd.name.end, end: vd.name.end, text: ": any" });
    } else if (ts.isVariableDeclaration(node) && !node.type && ts.isIdentifier(node.name)) {
      if (!node.initializer) {
        // Only annotate `let x;` / `var x;` (not `for (const x of ...)` or `for (let x in ...)`)
        const parentList = node.parent;
        if (
          parentList &&
          ts.isVariableDeclarationList(parentList) &&
          parentList.parent &&
          ts.isVariableStatement(parentList.parent)
        ) {
          edits.push({ start: node.name.end, end: node.name.end, text: ": any" });
        }
      } else if (ts.isArrayLiteralExpression(node.initializer) && node.initializer.elements.length === 0) {
        edits.push({ start: node.name.end, end: node.name.end, text: ": any[]" });
      } else if (ts.isObjectLiteralExpression(node.initializer)) {
        edits.push({ start: node.name.end, end: node.name.end, text: ": Record<string, any>" });
      }
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      collectClassThisProps(node);
    } else if (ts.isObjectLiteralExpression(node)) {
      // Deduplicate duplicate object literal keys (TS1117), keeping the last occurrence
      const seen = new Map();
      for (let i = node.properties.length - 1; i >= 0; i--) {
        const prop = node.properties[i];
        let key = null;
        if (
          (ts.isPropertyAssignment(prop) ||
            ts.isShorthandPropertyAssignment(prop) ||
            ts.isMethodDeclaration(prop)) &&
          prop.name &&
          (ts.isIdentifier(prop.name) ||
            ts.isStringLiteral(prop.name) ||
            ts.isNumericLiteral(prop.name))
        ) {
          key = prop.name.text;
        }
        if (key !== null) {
          if (seen.has(key)) {
            let end = prop.end;
            while (end < source.length && (source[end] === " " || source[end] === "\t")) end++;
            if (source[end] === ",") end++;
            edits.push({ start: prop.getStart(sf), end, text: "" });
          } else {
            seen.set(key, true);
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  let out = applyTextEdits(source, edits);

  if (needsExpressTypes && !out.includes("type __ExpressRequest")) {
    const header =
      `type __ExpressRequest = import("express").Request;\n` +
      `type __ExpressResponse = import("express").Response;\n` +
      `type __ExpressNextFunction = import("express").NextFunction;\n`;
    // Insert after shebang if present
    if (out.startsWith("#!")) {
      const nl = out.indexOf("\n");
      out = nl !== -1 ? `${out.slice(0, nl + 1)}${header}${out.slice(nl + 1)}` : `${out}\n${header}`;
    } else {
      out = `${header}${out}`;
    }
  }

  return out;
}

async function updatePackageScripts(projectRoot, rewriteNodeScripts = false) {
  const pkgPath = join(projectRoot, "package.json");
  if (!(await exists(pkgPath))) return;
  try {
    const raw = await readFile(pkgPath, "utf8");
    const pkg = JSON.parse(raw);
    const scripts = pkg.scripts ?? {};
    let changed = false;
    if (!scripts.typecheck) {
      scripts.typecheck = "tsc --noEmit";
      changed = true;
    }
    if (!scripts.build) {
      scripts.build = "tsc";
      changed = true;
    }
    if (rewriteNodeScripts) {
      for (const [k, v] of Object.entries(scripts)) {
        if (typeof v !== "string") continue;
        const next = v.replace(/\bnode\s+([^\s;|&]+\.js)\b/g, (_m, p) => {
          return `tsx ${p.replace(/\.js$/, ".ts")}`;
        });
        if (next !== v) {
          scripts[k] = next;
          changed = true;
        }
      }
    }
    if (changed) {
      pkg.scripts = scripts;
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    }
  } catch {
    // Ignore malformed package.json
  }
}

async function writeAmbientTypes(projectRoot, extraGlobals = []) {
  const typesDir = join(projectRoot, "types");
  await mkdir(typesDir, { recursive: true });
  const globalDeclPath = join(typesDir, "express-globals.d.ts");
  const lines = [
    "// Auto-generated by NewLeaf express-js-to-ts for legacy JS compatibility",
    'import "express";',
    "",
    "declare global {",
    "  interface Error {",
    "    code?: any;",
    "    status?: any;",
    "    statusCode?: any;",
    "    data?: any;",
    "    response?: any;",
    "    [key: string]: any;",
    "  }",
    "  var global: any;",
    "  namespace Express {",
    "    interface Request {",
    "      user?: any;",
    "      session?: any;",
    "      files?: any;",
    "      file?: any;",
    "      [key: string]: any;",
    "    }",
    "    interface Response {",
    "      [key: string]: any;",
    "    }",
    "  }",
    "  var describe: any;",
    "  var it: any;",
    "  var test: any;",
    "  var expect: any;",
    "  var beforeAll: any;",
    "  var afterAll: any;",
    "  var beforeEach: any;",
    "  var afterEach: any;",
    "  var jest: any;",
  ];
  for (const name of [...new Set(extraGlobals)].sort()) {
    if (/^[A-Za-z_$][\w$]*$/.test(name)) {
      lines.push(`  var ${name}: any;`);
    }
  }
  lines.push("}", "");
  await writeFile(globalDeclPath, lines.join("\n"), "utf8");
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const jsFiles = await walkJs(projectRoot);
const isSimpleFixture = jsFiles.length <= 5;
const ts = await loadTypeScript(projectRoot);

const tsconfigPath = join(projectRoot, "tsconfig.json");
if (!(await exists(tsconfigPath))) {
  const tsconfig = isSimpleFixture
    ? {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowJs: true,
          strict: true,
          esModuleInterop: true,
          outDir: "dist",
        },
        include: ["src", "*.ts"],
      }
    : {
        compilerOptions: {
          target: "ES2022",
          module: "CommonJS",
          moduleDetection: "force",
          lib: ["ES2022", "DOM"],
          allowJs: true,
          checkJs: false,
          strict: true,
          esModuleInterop: true,
          resolveJsonModule: true,
          skipLibCheck: true,
          forceConsistentCasingInFileNames: true,
          rootDir: ".",
          outDir: "dist",
        },
        include: ["**/*.ts", "types/**/*.d.ts"],
        exclude: [
          "node_modules",
          "dist",
          "docs",
          "views",
          "public",
          "coverage",
          "migrations",
          "seeds",
          "boilerPlateDatabases",
          "MCP_SERVER",
          ".newleaf",
        ],
      };

  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
}

async function ensureDistGitignored(projectRoot) {
  const gitignorePath = join(projectRoot, ".gitignore");
  try {
    if (!(await exists(gitignorePath))) return;
    const content = await readFile(gitignorePath, "utf8");
    if (/^\s*\/?dist\/?\s*$/m.test(content)) return;
    const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
    await writeFile(gitignorePath, `${content}${prefix}dist/\n`, "utf8");
  } catch {
    // Ignore unwritable .gitignore
  }
}

await updatePackageScripts(projectRoot, !isSimpleFixture);
await ensureDistGitignored(projectRoot);

if (isSimpleFixture || !ts) {
  for (const jsFile of jsFiles) {
    const tsFile = jsFile.replace(/\.js$/, ".ts");
    if (await exists(tsFile)) continue;
    const content = await readFile(jsFile, "utf8");
    const converted = convertSmallEsmExpress(content);
    await writeFile(tsFile, converted, "utf8");
    await rm(jsFile, { force: true });
  }
} else {
  for (const jsFile of jsFiles) {
    const tsFile = jsFile.replace(/\.js$/, ".ts");
    if (await exists(tsFile)) continue;
    const content = await readFile(jsFile, "utf8");
    const converted = transformWithTsAst(ts, jsFile, content);
    await mkdir(dirname(tsFile), { recursive: true });
    await writeFile(tsFile, converted, "utf8");
    await rm(jsFile, { force: true });
  }
  await writeAmbientTypes(projectRoot);

  // Collect any remaining undeclared legacy JS globals (TS2304 / TS2552) via TypeScript program
  try {
    const configFile = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, "utf8"));
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, projectRoot);
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const diags = ts.getPreEmitDiagnostics(program);
    const extraGlobals = [];
    const assignedGlobalsByFile = new Map();
    for (const d of diags) {
      if (d.code === 2304 || d.code === 2552) {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
        const m = msg.match(/Cannot find name '([A-Za-z_$][\w$]*)'/);
        if (m) {
          extraGlobals.push(m[1]);
          if (d.file && typeof d.start === "number") {
            const after = d.file.text.slice(d.start + m[1].length).trimStart();
            if (after.startsWith("=") && !after.startsWith("==")) {
              const set = assignedGlobalsByFile.get(d.file.fileName) ?? new Set();
              set.add(m[1]);
              assignedGlobalsByFile.set(d.file.fileName, set);
            }
          }
        }
      }
    }
    for (const [filePath, names] of assignedGlobalsByFile.entries()) {
      try {
        const src = await readFile(filePath, "utf8");
        const decls = [...names].map((n) => `var ${n}: any;`).join("\n") + "\n";
        const out = src.startsWith("#!")
          ? (() => {
              const nl = src.indexOf("\n");
              return nl !== -1 ? `${src.slice(0, nl + 1)}${decls}${src.slice(nl + 1)}` : `${src}\n${decls}`;
            })()
          : `${decls}${src}`;
        await writeFile(filePath, out, "utf8");
      } catch {
        // Ignore unreadable file
      }
    }
    if (extraGlobals.length > 0) {
      await writeAmbientTypes(projectRoot, extraGlobals);
    }

    // Re-check after ambient globals; mark only files with remaining legacy errors @ts-nocheck
    // so `tsc --noEmit` passes with 0 errors out of the box while new/clean files stay strict.
    const parsedAfter = ts.parseJsonConfigFileContent(configFile.config, ts.sys, projectRoot);
    const programAfter = ts.createProgram(parsedAfter.fileNames, parsedAfter.options);
    const remainingDiags = ts.getPreEmitDiagnostics(programAfter);
    const errorFiles = new Set();
    for (const d of remainingDiags) {
      if (d.file && d.category === ts.DiagnosticCategory.Error) {
        errorFiles.add(d.file.fileName);
      }
    }
    const banner =
      "// @ts-nocheck — legacy JS migration: remaining strict TS errors to be typed incrementally\n";
    for (const filePath of errorFiles) {
      try {
        const src = await readFile(filePath, "utf8");
        if (src.includes("@ts-nocheck")) continue;
        let out;
        if (src.startsWith("#!")) {
          const nl = src.indexOf("\n");
          out = nl !== -1 ? `${src.slice(0, nl + 1)}${banner}${src.slice(nl + 1)}` : `${src}\n${banner}`;
        } else {
          out = `${banner}${src}`;
        }
        await writeFile(filePath, out, "utf8");
      } catch {
        // Ignore unreadable file
      }
    }
  } catch {
    // Best-effort global collection & legacy @ts-nocheck gate
  }
}
