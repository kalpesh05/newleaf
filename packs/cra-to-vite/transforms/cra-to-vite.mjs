import { access, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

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

function containsJsx(sf) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return found;
}

function transformSourceAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) {
    return { code: source, hasJsx: false };
  }

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const hasJsx = extname(filePath).toLowerCase() === ".js" && containsJsx(sf);
  const edits = [];
  const hoistedImports = [];
  let assetCounter = 0;

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. process.env.REACT_APP_X -> import.meta.env.VITE_X
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text.startsWith("REACT_APP_") &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "env" &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "process"
    ) {
      const viteName = `VITE_${node.name.text.slice("REACT_APP_".length)}`;
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `import.meta.env.${viteName}`,
      });
      return;
    }

    // 2. const logo = require('./logo.svg') -> import logo from './logo.svg';
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.length === 1
    ) {
      const decl = node.declarationList.declarations[0];
      if (
        decl &&
        ts.isIdentifier(decl.name) &&
        decl.initializer &&
        ts.isCallExpression(decl.initializer) &&
        ts.isIdentifier(decl.initializer.expression) &&
        decl.initializer.expression.text === "require" &&
        decl.initializer.arguments.length === 1 &&
        ts.isStringLiteral(decl.initializer.arguments[0])
      ) {
        const mod = decl.initializer.arguments[0].text;
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `import ${decl.name.text} from "${mod}";`,
        });
        return;
      }
    }

    // 3. Inline require('./asset.png') -> hoisted import __viteAsset0 from './asset.png';
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const mod = node.arguments[0].text;
      const ident = `__viteAsset${String(assetCounter)}`;
      assetCounter += 1;
      hoistedImports.push(`import ${ident} from "${mod}";`);
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: ident,
      });
      return;
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  if (edits.length === 0 && hoistedImports.length === 0) {
    return { code: source, hasJsx };
  }

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }
  if (hoistedImports.length > 0) {
    next = `${hoistedImports.join("\n")}\n${next}`;
  }
  return { code: next, hasJsx };
}

async function readTsConfigAliases(projectRoot) {
  const tsconfigPath = join(projectRoot, "tsconfig.json");
  if (!(await exists(tsconfigPath))) return [];
  try {
    const raw = await readFile(tsconfigPath, "utf8");
    const parsed = ts.parseConfigFileTextToJson(tsconfigPath, raw);
    const paths = parsed.config?.compilerOptions?.paths;
    if (!paths || typeof paths !== "object") return [];
    const aliases = [];
    for (const [key, targets] of Object.entries(paths)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      const cleanKey = key.replace(/\/\*$/, "");
      const cleanTarget = String(targets[0]).replace(/^\.\//, "").replace(/\/\*$/, "");
      aliases.push({ find: cleanKey, replacement: cleanTarget });
    }
    return aliases;
  } catch {
    return [];
  }
}

async function detectEntryScript(projectRoot) {
  const candidates = [
    "/src/main.tsx",
    "/src/main.jsx",
    "/src/index.tsx",
    "/src/index.jsx",
    "/src/index.ts",
    "/src/index.js",
  ];
  for (const candidate of candidates) {
    if (await exists(join(projectRoot, candidate.slice(1)))) {
      return candidate;
    }
  }
  return "/src/index.js";
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const { code, hasJsx } = transformSourceAst(file, original);
  if (code !== original) {
    await writeFile(file, code, "utf8");
  }
  if (hasJsx && extname(file).toLowerCase() === ".js") {
    await rename(file, `${file.slice(0, -3)}.jsx`);
  }
}

// Sync package.json scripts if present
const pkgPath = join(projectRoot, "package.json");
if (await exists(pkgPath)) {
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    const scripts = pkg.scripts ?? {};
    const usesCra =
      (typeof scripts.start === "string" && scripts.start.includes("react-scripts")) ||
      (typeof scripts.build === "string" && scripts.build.includes("react-scripts"));
    if (usesCra) {
      pkg.scripts = {
        ...scripts,
        dev: "vite",
        start: "vite",
        build: "vite build",
        preview: "vite preview",
      };
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    }
  } catch {
    // ignore malformed package.json
  }
}

const hasViteConfig =
  (await exists(join(projectRoot, "vite.config.ts"))) ||
  (await exists(join(projectRoot, "vite.config.js"))) ||
  (await exists(join(projectRoot, "vite.config.mjs")));
if (!hasViteConfig) {
  const isTs = await exists(join(projectRoot, "tsconfig.json"));
  const configFile = isTs ? "vite.config.ts" : "vite.config.mjs";
  const aliases = await readTsConfigAliases(projectRoot);
  if (aliases.length > 0) {
    const aliasEntries = aliases
      .map((a) => `      "${a.find}": path.resolve(__dirname, "${a.replacement}"),`)
      .join("\n");
    await writeFile(
      join(projectRoot, configFile),
      `import path from "node:path";\nimport { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n  resolve: {\n    alias: {\n${aliasEntries}\n    },\n  },\n});\n`,
      "utf8",
    );
  } else {
    await writeFile(
      join(projectRoot, configFile),
      `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`,
      "utf8",
    );
  }
}

const rootIndexHtml = join(projectRoot, "index.html");
const publicIndexHtml = join(projectRoot, "public", "index.html");
if (!(await exists(rootIndexHtml)) && (await exists(publicIndexHtml))) {
  let html = await readFile(publicIndexHtml, "utf8");
  html = html.replace(/%PUBLIC_URL%/g, "");
  const entryScript = await detectEntryScript(projectRoot);
  if (!html.includes(`type="module"`)) {
    const scriptTag = `    <script type="module" src="${entryScript}"></script>\n`;
    if (html.includes("  </body>")) {
      html = html.replace("  </body>", `${scriptTag}  </body>`);
    } else if (html.includes("</body>")) {
      html = html.replace("</body>", `${scriptTag}</body>`);
    } else {
      html = `${html}\n${scriptTag}`;
    }
  }
  await writeFile(rootIndexHtml, html, "utf8");
}
