import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "app",
  "public",
]);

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

function parseImports(source) {
  const imports = new Map();
  const importRegex = /import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?/g;
  for (const match of source.matchAll(importRegex)) {
    const clause = match[1].trim();
    const spec = match[2].trim();
    if (!clause.startsWith("{")) {
      const defName = clause.split(",")[0].trim();
      if (defName) imports.set(defName, { spec, isDefault: true });
    }
    const namedMatch = /\{([^}]+)\}/.exec(clause);
    if (namedMatch) {
      for (const part of namedMatch[1].split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const [orig, alias] = trimmed.split(/\s+as\s+/).map((s) => s.trim());
        imports.set(alias || orig, { spec, isDefault: false });
      }
    }
  }
  return imports;
}

function routePathToAppDir(routePath) {
  const cleaned = routePath.trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  return cleaned
    .split("/")
    .map((seg) => {
      if (seg === "*") return "[...slug]";
      if (seg.startsWith(":")) return `[${seg.slice(1)}]`;
      return seg;
    })
    .join("/");
}

function rewriteRouterLinks(source) {
  let out = source;
  if (/from\s+["']react-router-dom["']/.test(out)) {
    out = out.replace(
      /import\s*\{\s*Link\s*\}\s*from\s*["']react-router-dom["'];?/g,
      'import Link from "next/link";',
    );
    out = out.replace(/<Link(\s+[^>]*?)\bto=/g, "<Link$1href=");
  }
  return out;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const isTs =
  (await exists(join(projectRoot, "tsconfig.json"))) ||
  (await exists(join(projectRoot, "app", "layout.tsx")));
const pageExt = isTs ? "tsx" : "jsx";

const files = await walk(projectRoot);
const discoveredRoutes = [];
const discoveredSsrRoutes = [];

for (const file of files) {
  const original = await readFile(file, "utf8");
  const updated = rewriteRouterLinks(original);
  if (updated !== original) {
    await writeFile(file, updated, "utf8");
  }

  // Detect Express/EJS SSR routes (excluding catch-all '*')
  if (original.includes("res.render(")) {
    const ssrRegex =
      /\.(?:get|all)\(\s*["']([^"']+)["'][\s\S]{0,400}?res\.render\(\s*["']([^"']+)["']/g;
    for (const m of original.matchAll(ssrRegex)) {
      const routePath = m[1];
      const template = m[2];
      if (routePath && template && !routePath.includes("*")) {
        discoveredSsrRoutes.push({ routePath, template });
      }
    }
  }

  if (!original.includes("react-router")) continue;
  const imports = parseImports(original);

  // Match <Route path="/..." element={<Comp .../>} /> or component={Comp}
  const jsxRouteRegex =
    /<Route\b[^>]*\bpath=["']([^"']+)["'][^>]*\b(?:element=\{<([A-Z][A-Za-z0-9_]*)\b[^>]*\/?>\}|component=\{([A-Z][A-Za-z0-9_]*)\})/g;
  for (const m of original.matchAll(jsxRouteRegex)) {
    const routePath = m[1];
    const compName = m[2] || m[3];
    if (routePath && compName) {
      discoveredRoutes.push({ routePath, compName, sourceFile: file, imports });
    }
  }

  // Match createBrowserRouter([{ path: "/...", element: <Comp /> }])
  const objRouteRegex =
    /\{\s*path\s*:\s*["']([^"']+)["']\s*,\s*element\s*:\s*<([A-Z][A-Za-z0-9_]*)\b[^>]*\/?>/g;
  for (const m of original.matchAll(objRouteRegex)) {
    const routePath = m[1];
    const compName = m[2];
    if (routePath && compName) {
      discoveredRoutes.push({ routePath, compName, sourceFile: file, imports });
    }
  }
}

for (const route of discoveredRoutes) {
  const subDir = routePathToAppDir(route.routePath);
  const targetDir = subDir ? join(projectRoot, "app", subDir) : join(projectRoot, "app");
  const targetFile = join(targetDir, `page.${pageExt}`);
  if ((await exists(join(targetDir, "page.tsx"))) || (await exists(join(targetDir, "page.jsx")))) {
    continue;
  }

  const imp = route.imports.get(route.compName);
  if (!imp || !imp.spec.startsWith(".")) continue;

  const absTargetModule = resolve(dirname(route.sourceFile), imp.spec);
  let relFromPage = relative(targetDir, absTargetModule).replace(/\\/g, "/");
  if (!relFromPage.startsWith(".")) relFromPage = `./${relFromPage}`;

  const importStmt = imp.isDefault
    ? `import ${route.compName} from "${relFromPage}";`
    : `import { ${route.compName} } from "${relFromPage}";`;

  await mkdir(targetDir, { recursive: true });
  await writeFile(
    targetFile,
    `${importStmt}\n\nexport default function Page() {\n  return <${route.compName} />;\n}\n`,
    "utf8",
  );
}

// Scaffold Server Component stubs for Express/EJS SSR routes not already covered by CSR pages
for (const ssr of discoveredSsrRoutes) {
  const subDir = routePathToAppDir(ssr.routePath);
  const targetDir = subDir ? join(projectRoot, "app", subDir) : join(projectRoot, "app");
  if ((await exists(join(targetDir, "page.tsx"))) || (await exists(join(targetDir, "page.jsx")))) {
    continue;
  }
  await mkdir(targetDir, { recursive: true });
  await writeFile(
    join(targetDir, `page.${pageExt}`),
    `// Server Component stub migrated from Express SSR template "${ssr.template}"\nexport default function SsrRoutePage() {\n  return (\n    <main>\n      <h1>Migrated SSR Route (${ssr.routePath})</h1>\n      <p>Convert EJS template "${ssr.template}" into this Next.js Server Component.</p>\n    </main>\n  );\n}\n`,
    "utf8",
  );
}

// Fallback root page if root app/page.* is still missing and an App entry exists
const rootPageTsx = join(projectRoot, "app", "page.tsx");
const rootPageJsx = join(projectRoot, "app", "page.jsx");
if (!(await exists(rootPageTsx)) && !(await exists(rootPageJsx))) {
  for (const appRel of [
    "src/App.tsx",
    "src/App.jsx",
    "src/App.ts",
    "src/App.js",
    "src/client/App.tsx",
    "src/client/App.jsx",
    "src/client/App.ts",
    "src/client/App.js",
  ]) {
    const appPath = join(projectRoot, appRel);
    if (await exists(appPath)) {
      const appSource = await readFile(appPath, "utf8");
      const hasDefault = /export\s+default\s+/.test(appSource);
      const importLine = hasDefault
        ? `import App from "../${appRel.replace(/\.(tsx|jsx|ts|js)$/, "")}";`
        : `import { App } from "../${appRel.replace(/\.(tsx|jsx|ts|js)$/, "")}";`;
      await mkdir(join(projectRoot, "app"), { recursive: true });
      await writeFile(
        join(projectRoot, "app", `page.${pageExt}`),
        `${importLine}\n\nexport default function HomePage() {\n  return <App />;\n}\n`,
        "utf8",
      );
      break;
    }
  }
}
