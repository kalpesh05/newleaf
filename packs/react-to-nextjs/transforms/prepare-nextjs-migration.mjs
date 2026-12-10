import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".newleaf"]);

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

const CLIENT_SIGNALS = /\b(?:useState|useEffect|useRef|useContext|useReducer|window\.|document\.|localStorage\.)/;

function transformNextMigration(source) {
  let out = source;
  out = out.replace(/process\.env\.REACT_APP_([A-Z0-9_]+)/g, "process.env.NEXT_PUBLIC_$1");
  out = out.replace(/import\.meta\.env\.VITE_([A-Z0-9_]+)/g, "process.env.NEXT_PUBLIC_$1");

  const hasUseClient = /^\s*["']use client["'];?/m.test(out);
  if (!hasUseClient && CLIENT_SIGNALS.test(out)) {
    out = `"use client";\n\n${out}`;
  }
  return out;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformNextMigration(original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}

// Scaffold Next.js App Router entry files if not present
const hasNextConfig =
  (await exists(join(projectRoot, "next.config.mjs"))) ||
  (await exists(join(projectRoot, "next.config.ts"))) ||
  (await exists(join(projectRoot, "next.config.js")));
if (!hasNextConfig) {
  await writeFile(
    join(projectRoot, "next.config.mjs"),
    `/** @type {import("next").NextConfig} */\nconst nextConfig = {};\n\nexport default nextConfig;\n`,
    "utf8",
  );
}

const appDir = join(projectRoot, "app");
if (!(await exists(join(appDir, "layout.tsx"))) && !(await exists(join(appDir, "layout.jsx")))) {
  await mkdir(appDir, { recursive: true });
  await writeFile(
    join(appDir, "layout.tsx"),
    `import type { ReactNode } from "react";\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
    "utf8",
  );
}
