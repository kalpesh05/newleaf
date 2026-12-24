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
    return { code: source, hasJsx: false, usedSvgr: false };
  }

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const hasJsx = extname(filePath).toLowerCase() === ".js" && containsJsx(sf);
  const edits = [];
  const hoistedImports = [];
  let assetCounter = 0;
  let usedSvgr = false;

  const isProcessEnv = (expr) =>
    ts.isPropertyAccessExpression(expr) &&
    expr.name.text === "env" &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "process";

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 0. import { ReactComponent as Logo } from './logo.svg' -> import Logo from './logo.svg?react'
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.toLowerCase().endsWith(".svg") &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      const elements = node.importClause.namedBindings.elements;
      const rcElem = elements.find((el) => (el.propertyName?.text ?? el.name.text) === "ReactComponent");
      if (rcElem) {
        usedSvgr = true;
        const localName = rcElem.name.text;
        const svgPath = node.moduleSpecifier.text;
        const remaining = elements.filter((el) => el !== rcElem);
        const lines = [];
        if (node.importClause.name || remaining.length > 0) {
          const parts = [];
          if (node.importClause.name) parts.push(node.importClause.name.text);
          if (remaining.length > 0) {
            parts.push(`{ ${remaining.map((el) => el.getText(sf)).join(", ")} }`);
          }
          lines.push(`import ${parts.join(", ")} from "${svgPath}";`);
        }
        lines.push(`import ${localName} from "${svgPath}?react";`);
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: lines.join("\n"),
        });
        return;
      }
    }

    // 0b. process.env.NODE_ENV === "production" / "development" -> import.meta.env.PROD / DEV
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
    ) {
      const isNegated =
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken;
      const checkEnvCompare = (envNode, litNode) =>
        ts.isPropertyAccessExpression(envNode) &&
        envNode.name.text === "NODE_ENV" &&
        isProcessEnv(envNode.expression) &&
        ts.isStringLiteral(litNode) &&
        (litNode.text === "production" || litNode.text === "development");

      let envValue = null;
      if (checkEnvCompare(node.left, node.right)) {
        envValue = node.right.text;
      } else if (checkEnvCompare(node.right, node.left)) {
        envValue = node.left.text;
      }
      if (envValue) {
        const flag = envValue === "production" ? "import.meta.env.PROD" : "import.meta.env.DEV";
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: isNegated ? `!${flag}` : flag,
        });
        return;
      }
    }

    // 1. process.env.REACT_APP_X / NODE_ENV / PUBLIC_URL
    if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression)) {
      if (node.name.text.startsWith("REACT_APP_")) {
        const viteName = `VITE_${node.name.text.slice("REACT_APP_".length)}`;
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `import.meta.env.${viteName}`,
        });
        return;
      }
      if (node.name.text === "NODE_ENV") {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: "import.meta.env.MODE",
        });
        return;
      }
      if (node.name.text === "PUBLIC_URL") {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: '""',
        });
        return;
      }
    }

    // 1b. process.env["REACT_APP_X"]
    if (
      ts.isElementAccessExpression(node) &&
      isProcessEnv(node.expression) &&
      ts.isStringLiteral(node.argumentExpression) &&
      node.argumentExpression.text.startsWith("REACT_APP_")
    ) {
      const viteName = `VITE_${node.argumentExpression.text.slice("REACT_APP_".length)}`;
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
    return { code: source, hasJsx, usedSvgr };
  }

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }
  if (hoistedImports.length > 0) {
    next = `${hoistedImports.join("\n")}\n${next}`;
  }
  return { code: next, hasJsx, usedSvgr };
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

function resolveHomepageBase(homepage) {
  if (typeof homepage !== "string" || !homepage.trim()) return null;
  const trimmed = homepage.trim();
  if (trimmed === "." || trimmed === "./") return "./";
  try {
    const pathname = trimmed.startsWith("http") ? new URL(trimmed).pathname : trimmed;
    const normalized = pathname.endsWith("/") ? pathname : `${pathname}/`;
    return normalized === "/" ? null : normalized;
  } catch {
    return null;
  }
}

async function migrateEnvFiles(projectRoot) {
  const envNames = [
    ".env",
    ".env.local",
    ".env.development",
    ".env.development.local",
    ".env.production",
    ".env.production.local",
    ".env.test",
    ".env.test.local",
  ];
  for (const name of envNames) {
    const envPath = join(projectRoot, name);
    if (!(await exists(envPath))) continue;
    const raw = await readFile(envPath, "utf8");
    const updated = raw.replace(/^(\s*(?:export\s+)?)REACT_APP_([A-Za-z0-9_]*=)/gm, "$1VITE_$2");
    if (updated !== raw) {
      await writeFile(envPath, updated, "utf8");
    }
  }
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
let anySvgr = false;
for (const file of files) {
  const original = await readFile(file, "utf8");
  const { code, hasJsx, usedSvgr } = transformSourceAst(file, original);
  if (usedSvgr) anySvgr = true;
  if (code !== original) {
    await writeFile(file, code, "utf8");
  }
  if (hasJsx && extname(file).toLowerCase() === ".js") {
    await rename(file, `${file.slice(0, -3)}.jsx`);
  }
}

await migrateEnvFiles(projectRoot);

// Sync package.json scripts, dependencies, proxy, and homepage if present
let pkgProxy = null;
let pkgBase = null;
const pkgPath = join(projectRoot, "package.json");
if (await exists(pkgPath)) {
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    const scripts = pkg.scripts ?? {};
    const usesCra =
      (typeof scripts.start === "string" && scripts.start.includes("react-scripts")) ||
      (typeof scripts.build === "string" && scripts.build.includes("react-scripts")) ||
      Boolean(pkg.dependencies?.["react-scripts"] || pkg.devDependencies?.["react-scripts"]);
    if (pkg.proxy) {
      pkgProxy = pkg.proxy;
    }
    pkgBase = resolveHomepageBase(pkg.homepage);

    if (usesCra) {
      let changed = false;
      pkg.scripts = {
        ...scripts,
        dev: "vite",
        start: "vite",
        build: "vite build",
        preview: "vite preview",
      };
      changed = true;
      if (pkg.dependencies?.["react-scripts"]) {
        delete pkg.dependencies["react-scripts"];
      }
      if (pkg.devDependencies?.["react-scripts"]) {
        delete pkg.devDependencies["react-scripts"];
      }
      pkg.devDependencies = pkg.devDependencies ?? {};
      if (!pkg.devDependencies.vite && !pkg.dependencies?.vite) {
        pkg.devDependencies.vite = "^6.0.0";
      }
      if (!pkg.devDependencies["@vitejs/plugin-react"] && !pkg.dependencies?.["@vitejs/plugin-react"]) {
        pkg.devDependencies["@vitejs/plugin-react"] = "^4.3.0";
      }
      if (anySvgr && !pkg.devDependencies["vite-plugin-svgr"] && !pkg.dependencies?.["vite-plugin-svgr"]) {
        pkg.devDependencies["vite-plugin-svgr"] = "^4.3.0";
      }
      if (changed) {
        await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
      }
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
  const imports = [];
  if (aliases.length > 0) {
    imports.push('import path from "node:path";');
    imports.push('import { fileURLToPath } from "node:url";');
  }
  imports.push('import { defineConfig } from "vite";');
  imports.push('import react from "@vitejs/plugin-react";');
  if (anySvgr) {
    imports.push('import svgr from "vite-plugin-svgr";');
  }

  const preamble = aliases.length > 0 ? '\nconst __dirname = path.dirname(fileURLToPath(import.meta.url));\n' : "";
  const pluginsList = anySvgr ? "[react(), svgr()]" : "[react()]";
  const configLines = [`  plugins: ${pluginsList},`];
  if (pkgBase) {
    configLines.push(`  base: ${JSON.stringify(pkgBase)},`);
  }
  if (aliases.length > 0) {
    const aliasEntries = aliases
      .map((a) => `      "${a.find}": path.resolve(__dirname, "${a.replacement}"),`)
      .join("\n");
    configLines.push(`  resolve: {\n    alias: {\n${aliasEntries}\n    },\n  },`);
  }
  if (typeof pkgProxy === "string" && pkgProxy.trim()) {
    configLines.push(
      `  server: {\n    proxy: {\n      "/api": {\n        target: ${JSON.stringify(pkgProxy.trim())},\n        changeOrigin: true,\n      },\n    },\n  },`,
    );
  } else if (pkgProxy && typeof pkgProxy === "object") {
    configLines.push(`  server: {\n    proxy: ${JSON.stringify(pkgProxy, null, 6).replace(/\n/g, "\n    ")},\n  },`);
  }

  await writeFile(
    join(projectRoot, configFile),
    `${imports.join("\n")}\n${preamble}\nexport default defineConfig({\n${configLines.join("\n")}\n});\n`,
    "utf8",
  );
}

// Scaffold src/vite-env.d.ts for TypeScript projects
if (await exists(join(projectRoot, "tsconfig.json"))) {
  const srcDir = join(projectRoot, "src");
  const viteEnvPath = join(srcDir, "vite-env.d.ts");
  if ((await exists(srcDir)) && !(await exists(viteEnvPath))) {
    const refs = ['/// <reference types="vite/client" />'];
    if (anySvgr) {
      refs.push('/// <reference types="vite-plugin-svgr/client" />');
    }
    await writeFile(viteEnvPath, `${refs.join("\n")}\n`, "utf8");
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
