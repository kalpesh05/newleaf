import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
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

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = (await walk(projectRoot)).sort();

const serverComponentCandidates = [];
const nextImageOpportunities = [];
const metadataOpportunities = [];
const oversizedComponents = [];
const importedImageTags = [];
const remainingEnvVars = [];
const clientNonPublicEnvVars = new Set();
const ssrRoutes = [];
const csrRoutes = [];
const authGuards = [];

for (const file of files) {
  const rel = relative(projectRoot, file).replace(/\\/g, "/");
  const content = await readFile(file, "utf8");

  const hasJsx = /<[A-Za-z][A-Za-z0-9.]*[\s/>]|React\.createElement\s*\(/.test(content);
  if (
    !rel.startsWith("app/") &&
    !/^next\.config\./.test(rel) &&
    !/^\s*["']use client["'];?/m.test(content) &&
    hasJsx &&
    /\bexport\s+(?:default\s+)?(?:function|const)\b/.test(content)
  ) {
    serverComponentCandidates.push(rel);
  }
  if (/<img\b/i.test(content)) {
    nextImageOpportunities.push(rel);
  }
  if (
    /^\s*import\s+\w+\s+from\s+["'][^"']+\.(?:png|jpe?g|svg|webp|gif)["'];?/m.test(content) &&
    /<img\b/i.test(content)
  ) {
    importedImageTags.push(rel);
  }
  const lineCount = content.split("\n").length;
  if (!rel.startsWith("app/") && hasJsx && lineCount > 300) {
    oversizedComponents.push({ file: rel, lines: lineCount });
  }
  if (/react-helmet/i.test(content)) {
    metadataOpportunities.push(rel);
  }
  if (/\b(?:PrivateRoute|ProtectedRoute|AuthRoute|RequireAuth)\b/.test(content)) {
    authGuards.push({ kind: "route-guard", file: rel });
  }
  const redirMatch = /<(?:Redirect|Navigate)\b[^>]*\bto=["']([^"']+)["']/.exec(content);
  if (redirMatch?.[1]) {
    authGuards.push({ kind: "redirect", to: redirMatch[1], file: rel });
  }
  if (/process\.env\.REACT_APP_|import\.meta\.env\.VITE_/.test(content)) {
    remainingEnvVars.push(rel);
  }
  if (/^\s*["']use client["'];?/m.test(content)) {
    for (const m of content.matchAll(/\bprocess\.env\.([A-Z0-9_]+)\b/g)) {
      const name = m[1];
      if (name && name !== "NODE_ENV" && !name.startsWith("NEXT_PUBLIC_")) {
        clientNonPublicEnvVars.add(name);
      }
    }
  }

  // Detect Express/EJS SSR routes vs React CSR routes
  if (content.includes("res.render(")) {
    const ssrRegex =
      /\.(?:get|all)\(\s*["']([^"']+)["'][\s\S]{0,400}?res\.render\(\s*["']([^"']+)["']/g;
    for (const m of content.matchAll(ssrRegex)) {
      if (m[1] && m[2]) {
        ssrRoutes.push({ path: m[1], template: m[2], file: rel });
      }
    }
  }
  if (content.includes("react-router")) {
    const csrRegex = /<Route\b[^>]*\bpath=["']([^"']+)["']/g;
    for (const m of content.matchAll(csrRegex)) {
      if (m[1]) {
        csrRoutes.push({ path: m[1], file: rel });
      }
    }
    const objCsrRegex = /\{\s*path\s*:\s*["']([^"']+)["']\s*,\s*element\s*:/g;
    for (const m of content.matchAll(objCsrRegex)) {
      if (m[1]) {
        csrRoutes.push({ path: m[1], file: rel });
      }
    }
  }
}

const checks = [
  {
    id: "next-config",
    label: "next.config.* present",
    ok:
      (await exists(join(projectRoot, "next.config.mjs"))) ||
      (await exists(join(projectRoot, "next.config.ts"))) ||
      (await exists(join(projectRoot, "next.config.js"))),
  },
  {
    id: "app-layout",
    label: "app/layout.* present",
    ok:
      (await exists(join(projectRoot, "app", "layout.tsx"))) ||
      (await exists(join(projectRoot, "app", "layout.jsx"))),
  },
  {
    id: "env-vars-migrated",
    label: "All REACT_APP_*/VITE_* env vars migrated",
    ok: remainingEnvVars.length === 0,
  },
];

const hasBabelRc =
  (await exists(join(projectRoot, ".babelrc"))) ||
  (await exists(join(projectRoot, ".babelrc.json")));

const clientOnlyEnvList = [...clientNonPublicEnvVars].sort();

const report = {
  parityChecks: checks,
  routes: {
    ssr: ssrRoutes,
    csr: csrRoutes,
  },
  authGuards,
  optimizations: {
    serverComponentCandidates,
    nextImageOpportunities,
    importedImageTags,
    oversizedComponents,
    metadataOpportunities,
    clientNonPublicEnvVars: clientOnlyEnvList,
    ...(hasBabelRc ? { swcMigrationHint: true } : {}),
  },
};

const mdLines = [
  "# React to Next.js Migration Parity & Optimization Report",
  "",
  "## Parity Checks",
  ...checks.map((c) => `- [${c.ok ? "x" : " "}] ${c.label}`),
  "",
  "## Route Classification (SSR vs CSR)",
  `- Express/EJS SSR routes detected: ${ssrRoutes.length}`,
  ...ssrRoutes.slice(0, 20).map((r) => `  - \`${r.path}\` -> template \`${r.template}\` (from \`${r.file}\`)`),
  `- React Router CSR routes detected: ${csrRoutes.length}`,
  ...csrRoutes.slice(0, 20).map((r) => `  - \`${r.path}\` (from \`${r.file}\`)`),
  `- Auth guards & redirects detected: ${authGuards.length}`,
  ...authGuards
    .slice(0, 20)
    .map((g) => `  - ${g.kind}${g.to ? ` -> \`${g.to}\`` : ""} (in \`${g.file}\`)`),
  "",
  "## Next.js Improvement Opportunities",
  `- Server Component candidates (no client hooks/DOM): ${serverComponentCandidates.length}`,
  ...serverComponentCandidates.slice(0, 15).map((f) => `  - \`${f}\``),
  `- \`next/image\` candidates (\`<img>\` tags): ${nextImageOpportunities.length}`,
  ...nextImageOpportunities.slice(0, 15).map((f) => `  - \`${f}\``),
  `- \`<img src={importedAsset}>\` StaticImageData candidates (use \`next/image\` or \`.src\`): ${importedImageTags.length}`,
  ...importedImageTags.slice(0, 15).map((f) => `  - \`${f}\``),
  `- Oversized components (>300 lines, consider splitting into Server + Client islands): ${oversizedComponents.length}`,
  ...oversizedComponents.slice(0, 15).map((c) => `  - \`${c.file}\` (${c.lines} lines)`),
  `- Metadata API candidates (\`react-helmet\`): ${metadataOpportunities.length}`,
  ...metadataOpportunities.slice(0, 15).map((f) => `  - \`${f}\``),
  `- Client env vars needing \`NEXT_PUBLIC_\` prefix or \`next.config.mjs\` \`env\`: ${clientOnlyEnvList.length}`,
  ...clientOnlyEnvList.slice(0, 20).map((v) => `  - \`${v}\``),
  ...(hasBabelRc
    ? [
        "- Legacy `.babelrc` detected: remove or migrate custom Babel plugins to `next.config.*` to enable Next.js SWC compiler for faster builds.",
      ]
    : []),
  "",
];

await mkdir(join(projectRoot, ".newleaf"), { recursive: true });
await writeFile(
  join(projectRoot, ".newleaf", "migration-parity.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);
await writeFile(
  join(projectRoot, ".newleaf", "migration-parity.md"),
  `${mdLines.join("\n")}\n`,
  "utf8",
);
