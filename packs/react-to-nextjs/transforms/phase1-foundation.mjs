import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());

// 1. Update package.json with Next.js dependency & scripts
const pkgPath = join(projectRoot, "package.json");
const pkg = await readJson(pkgPath);
if (pkg && typeof pkg === "object") {
  let changed = false;
  const deps = pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {};
  if (!deps.next) {
    deps.next = "^15.0.0";
    pkg.dependencies = deps;
    changed = true;
  }
  if (deps["react-scripts"]) {
    delete deps["react-scripts"];
    changed = true;
  }
  const devDeps =
    pkg.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {};
  for (const legacyLoader of [
    "ejs-html-loader",
    "html-webpack-plugin",
    "webpack-dev-server",
  ]) {
    if (devDeps[legacyLoader]) {
      delete devDeps[legacyLoader];
      changed = true;
    }
  }
  const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  if (scripts.dev !== "next dev") {
    scripts.dev = "next dev";
    changed = true;
  }
  if (scripts.build !== "next build") {
    scripts.build = "next build";
    changed = true;
  }
  if (scripts.start !== "next start") {
    scripts.start = "next start";
    changed = true;
  }
  pkg.scripts = scripts;
  if (changed) {
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
}

// 2. Scaffold next.config.mjs (with images.unoptimized so existing <img> tags work out of the box)
const hasNextConfig =
  (await exists(join(projectRoot, "next.config.mjs"))) ||
  (await exists(join(projectRoot, "next.config.ts"))) ||
  (await exists(join(projectRoot, "next.config.js")));
if (!hasNextConfig) {
  await writeFile(
    join(projectRoot, "next.config.mjs"),
    `/** @type {import("next").NextConfig} */\nconst nextConfig = {\n  // Preserves existing <img> behavior; remove once migrated to next/image\n  images: { unoptimized: true },\n};\n\nexport default nextConfig;\n`,
    "utf8",
  );
}

// 3. Align tsconfig.json for Next.js App Router if present
const tsconfigPath = join(projectRoot, "tsconfig.json");
const tsconfig = await readJson(tsconfigPath);
if (tsconfig && typeof tsconfig === "object") {
  let tsChanged = false;
  const co =
    tsconfig.compilerOptions && typeof tsconfig.compilerOptions === "object"
      ? tsconfig.compilerOptions
      : {};
  if (co.jsx !== "preserve") {
    co.jsx = "preserve";
    tsChanged = true;
  }
  const plugins = Array.isArray(co.plugins) ? co.plugins : [];
  if (!plugins.some((p) => p && p.name === "next")) {
    plugins.push({ name: "next" });
    co.plugins = plugins;
    tsChanged = true;
  }
  tsconfig.compilerOptions = co;
  if (Array.isArray(tsconfig.include) && !tsconfig.include.includes(".next/types/**/*.ts")) {
    tsconfig.include.push(".next/types/**/*.ts");
    tsChanged = true;
  }
  if (tsChanged) {
    await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
  }
}

// 4. Detect global CSS and HTML <title>/<meta description>
const cssCandidates = [
  "src/index.css",
  "src/App.css",
  "src/styles/globals.css",
  "src/globals.css",
];
const detectedCss = [];
for (const rel of cssCandidates) {
  if (await exists(join(projectRoot, rel))) {
    detectedCss.push(`../${rel}`);
  }
}

let pageTitle = "Migrated Next.js App";
let pageDescription = "Migrated from React SPA to Next.js App Router";
for (const htmlRel of ["index.html", "public/index.html"]) {
  const htmlPath = join(projectRoot, htmlRel);
  if (await exists(htmlPath)) {
    const html = await readFile(htmlPath, "utf8");
    const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
    if (titleMatch?.[1]?.trim()) {
      pageTitle = titleMatch[1].trim();
    }
    const descMatch = /<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i.exec(html);
    if (descMatch?.[1]?.trim()) {
      pageDescription = descMatch[1].trim();
    }
    break;
  }
}

// 5. Scaffold app/layout.tsx or app/layout.jsx
const appDir = join(projectRoot, "app");
if (!(await exists(join(appDir, "layout.tsx"))) && !(await exists(join(appDir, "layout.jsx")))) {
  await mkdir(appDir, { recursive: true });
  const isTs =
    (await exists(tsconfigPath)) ||
    (await exists(join(projectRoot, "src", "App.tsx"))) ||
    (await exists(join(projectRoot, "src", "Counter.tsx")));
  const cssImports = detectedCss.map((c) => `import "${c}";`).join("\n");
  const cssBlock = cssImports ? `${cssImports}\n` : "";

  if (isTs) {
    await writeFile(
      join(appDir, "layout.tsx"),
      `import type { Metadata } from "next";\nimport type { ReactNode } from "react";\n${cssBlock}\nexport const metadata: Metadata = {\n  title: ${JSON.stringify(pageTitle)},\n  description: ${JSON.stringify(pageDescription)},\n};\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
      "utf8",
    );
  } else {
    await writeFile(
      join(appDir, "layout.jsx"),
      `${cssBlock}export const metadata = {\n  title: ${JSON.stringify(pageTitle)},\n  description: ${JSON.stringify(pageDescription)},\n};\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n      <body>{children}</body>\n    </html>\n  );\n}\n`,
      "utf8",
    );
  }
}
