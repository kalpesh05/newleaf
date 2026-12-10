import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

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

function transformEnvVars(source) {
  return source.replace(/process\.env\.REACT_APP_([A-Z0-9_]+)/g, "import.meta.env.VITE_$1");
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
  const next = transformEnvVars(original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}

const hasViteConfig =
  (await exists(join(projectRoot, "vite.config.ts"))) ||
  (await exists(join(projectRoot, "vite.config.js"))) ||
  (await exists(join(projectRoot, "vite.config.mjs")));
if (!hasViteConfig) {
  const isTs = await exists(join(projectRoot, "tsconfig.json"));
  const configFile = isTs ? "vite.config.ts" : "vite.config.mjs";
  await writeFile(
    join(projectRoot, configFile),
    `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`,
    "utf8",
  );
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
