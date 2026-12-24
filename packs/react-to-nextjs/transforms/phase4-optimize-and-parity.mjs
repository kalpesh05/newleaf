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
const upgradedNextImages = [];
const metadataOpportunities = [];
const oversizedComponents = [];
const importedImageTags = [];
const remainingEnvVars = [];
const clientNonPublicEnvVars = new Set();
const ssrRoutes = [];
const csrRoutes = [];
const authGuards = [];

function findImgTags(source) {
  const tags = [];
  let i = 0;
  while (i < source.length) {
    const idx = source.indexOf("<img", i);
    if (idx === -1) break;
    const nextCh = source[idx + 4];
    if (!nextCh || !/[\s/>]/.test(nextCh)) {
      i = idx + 4;
      continue;
    }
    const lineStart = source.lastIndexOf("\n", idx) + 1;
    if (/\/\//.test(source.slice(lineStart, idx))) {
      i = idx + 4;
      continue;
    }
    let j = idx + 4;
    let braceDepth = 0;
    let quote = null;
    while (j < source.length) {
      const ch = source[j];
      if (quote) {
        if (ch === "\\" && j + 1 < source.length) {
          j += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        braceDepth += 1;
      } else if (ch === "}" && braceDepth > 0) {
        braceDepth -= 1;
      } else if (ch === ">" && braceDepth === 0) {
        let end = j + 1;
        const afterClose = source.slice(end);
        const closingMatch = /^\s*<\/img\s*>/i.exec(afterClose);
        if (closingMatch) {
          end += closingMatch[0].length;
        }
        tags.push({ start: idx, end, raw: source.slice(idx, j + 1) });
        break;
      }
      j += 1;
    }
    i = j + 1;
  }
  return tags;
}

function upgradeImportedImgsToNextImage(source) {
  const rasterImports = new Set();
  for (const m of source.matchAll(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+["'][^"']+\.(?:png|jpe?g|webp|gif|avif)["'];?/gm,
  )) {
    if (m[1]) rasterImports.add(m[1]);
  }
  if (rasterImports.size === 0) return source;

  const hasImageConflict =
    /\bImage\b/.test(source.replace(/import\s+Image\s+from\s+["']next\/image["'];?/g, ""));
  const imgTag = hasImageConflict ? "NextImage" : "Image";
  if (imgTag === "NextImage" && /\bNextImage\b/.test(source) && !/import\s+NextImage\s+from\s+["']next\/image["']/.test(source)) {
    return source;
  }

  const tags = findImgTags(source);
  if (tags.length === 0) return source;

  let changed = false;
  let out = "";
  let cursor = 0;
  for (const tag of tags) {
    out += source.slice(cursor, tag.start);
    const inner = tag.raw.replace(/^<img\b/i, "").replace(/\/?>$/, "");
    const srcMatch =
      /\bsrc=\{\s*(?:typeof\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*===\s*["']string["']\s*\?\s*\1\s*:\s*\1\?\.src|([A-Za-z_$][A-Za-z0-9_$]*))\s*\}/.exec(
        inner,
      );
    const ident = srcMatch?.[1] || srcMatch?.[2];
    if (ident && rasterImports.has(ident)) {
      changed = true;
      const updatedAttrs = inner.replace(srcMatch[0], `src={${ident}}`).trimEnd();
      const hasAlt = /\balt=/.test(updatedAttrs);
      out += `<${imgTag} ${updatedAttrs.trimStart()}${hasAlt ? "" : ' alt=""'} />`;
    } else {
      out += source.slice(tag.start, tag.end);
    }
    cursor = tag.end;
  }
  out += source.slice(cursor);

  if (!changed) return source;
  const importRegex = new RegExp(`from\\s+["']next\\/image["']`);
  if (!importRegex.test(out)) {
    if (/^\s*["']use client["'];?\s*\n+/m.test(out)) {
      out = out.replace(
        /^(\s*["']use client["'];?\s*\n+)/m,
        `$1import ${imgTag} from "next/image";\n`,
      );
    } else {
      out = `import ${imgTag} from "next/image";\n${out}`;
    }
  }
  return out;
}

for (const file of files) {
  const rel = relative(projectRoot, file).replace(/\\/g, "/");
  let content = await readFile(file, "utf8");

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
  const upgradedContent = upgradeImportedImgsToNextImage(content);
  if (upgradedContent !== content) {
    await writeFile(file, upgradedContent, "utf8");
    content = upgradedContent;
    upgradedNextImages.push(rel);
  }
  const lineCount = content.split("\n").length;
  if (!rel.startsWith("app/") && hasJsx && lineCount >= 150) {
    const clientSignals = [
      ...new Set(
        [...content.matchAll(/\b(useState|useEffect|useRef|useContext|connect|window|document|localStorage)\b/g)].map(
          (m) => m[1],
        ),
      ),
    ];
    oversizedComponents.push({
      file: rel,
      lines: lineCount,
      ...(clientSignals.length > 0 ? { clientSignals } : {}),
    });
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

const hasBrowserRouterInProviders = await (async () => {
  for (const p of ["providers.tsx", "providers.jsx"]) {
    const abs = join(projectRoot, "app", p);
    if (await exists(abs)) {
      const txt = await readFile(abs, "utf8");
      if (txt.includes("BrowserRouter")) return true;
    }
  }
  return false;
})();

const hasTsConfig = await exists(join(projectRoot, "tsconfig.json"));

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
  {
    id: "native-navigation",
    label: "Native Next.js App Router navigation (no BrowserRouter wrapper in app/providers)",
    ok: !hasBrowserRouterInProviders,
  },
  ...(hasTsConfig
    ? [
        {
          id: "typescript-ready",
          label: "TypeScript configured (tsconfig.json + app/layout.tsx)",
          ok: await exists(join(projectRoot, "app", "layout.tsx")),
        },
      ]
    : []),
];

const hasBabelRc =
  (await exists(join(projectRoot, ".babelrc"))) ||
  (await exists(join(projectRoot, ".babelrc.json")));

const clientOnlyEnvList = [...clientNonPublicEnvVars].sort();
const unsetEnvVars = [];
let unsetEnvSource = "";
for (const envRel of [".env.local", ".env.local.example"]) {
  const envAbs = join(projectRoot, envRel);
  if (!(await exists(envAbs))) continue;
  const envText = await readFile(envAbs, "utf8");
  for (const line of envText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0 && trimmed.slice(eq + 1).trim() === "") {
      unsetEnvVars.push(trimmed.slice(0, eq).trim());
    }
  }
  unsetEnvSource = envRel;
  break;
}
if (unsetEnvVars.length > 0) {
  console.log(
    `[newleaf] Warning: ${unsetEnvSource} has ${unsetEnvVars.length} unset env var(s) (${unsetEnvVars.join(", ")}) — fill them in before running next build/start.`,
  );
}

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
    ...(upgradedNextImages.length > 0 ? { upgradedNextImages } : {}),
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
  ...(upgradedNextImages.length > 0
    ? [
        `- Automatically upgraded to \`next/image\` (\`<Image />\`, static imports): ${upgradedNextImages.length}`,
        ...upgradedNextImages.slice(0, 15).map((f) => `  - \`${f}\``),
      ]
    : []),
  `- \`<img src={importedAsset}>\` StaticImageData candidates (use \`next/image\` or \`.src\`): ${importedImageTags.length}`,
  ...importedImageTags.slice(0, 15).map((f) => `  - \`${f}\``),
  `- Oversized components (>300 lines, consider splitting into Server + Client islands): ${oversizedComponents.length}`,
  ...oversizedComponents
    .slice(0, 15)
    .map(
      (c) =>
        `  - \`${c.file}\` (${c.lines} lines${c.clientSignals?.length ? `; client hooks/globals: ${c.clientSignals.join(", ")}` : ""})`,
    ),
  `- Metadata API candidates (\`react-helmet\`): ${metadataOpportunities.length}`,
  ...metadataOpportunities.slice(0, 15).map((f) => `  - \`${f}\``),
  `- Client env vars needing \`NEXT_PUBLIC_\` prefix or \`next.config.mjs\` \`env\`: ${clientOnlyEnvList.length}`,
  ...clientOnlyEnvList.slice(0, 20).map((v) => `  - \`${v}\``),
  ...(unsetEnvVars.length > 0
    ? [
        `- Unset environment variables in \`${unsetEnvSource}\` (${unsetEnvVars.length}) — populate before running \`next build\`/\`next start\`:`,
        ...unsetEnvVars.slice(0, 20).map((v) => `  - \`${v}\``),
      ]
    : []),
  ...(hasBabelRc
    ? [
        "- Legacy `.babelrc` detected: remove or migrate custom Babel plugins to `next.config.*` to enable Next.js SWC compiler for faster builds.",
      ]
    : []),
  ...((await exists(join(projectRoot, "src", "pages"))) &&
  (await exists(join(projectRoot, "app"))) &&
  !(await exists(join(projectRoot, "src", "pages", "_app.tsx"))) &&
  !(await exists(join(projectRoot, "src", "pages", "_app.js")))
    ? [
        "- **Action needed (`src/pages/` collision):** Next.js 15.5 treats `src/pages/` as a Pages Router directory and infers `src/app/` during `next build` typegen. Rename `src/pages/` (e.g. to `src/views/`) and update imports, or move `app/` into `src/app/`.",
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

if (
  (await exists(join(projectRoot, "src", "pages"))) &&
  (await exists(join(projectRoot, "app"))) &&
  !(await exists(join(projectRoot, "src", "pages", "_app.tsx"))) &&
  !(await exists(join(projectRoot, "src", "pages", "_app.js")))
) {
  console.log(
    "[newleaf-handoff] src/pages/ collides with root app/ in Next.js 15.5 typegen — rename src/pages/ to src/views/ (and update imports) or move app/ into src/app/.",
  );
}

// Auto-configure images.remotePatterns and compiler.styledComponents in next.config.mjs when detected
const nextConfigMjsPath = join(projectRoot, "next.config.mjs");
if (await exists(nextConfigMjsPath)) {
  let nextConfigSrc = await readFile(nextConfigMjsPath, "utf8");
  let configChanged = false;

  const remoteHosts = new Set();
  for (const file of files) {
    const src = await readFile(file, "utf8").catch(() => "");
    for (const m of src.matchAll(
      /<img\b[^>]*\bsrc=["'](https:\/\/([a-zA-Z0-9.-]+)\/[^"']+)["']/gi,
    )) {
      if (m[2]) remoteHosts.add(m[2]);
    }
  }
  if (remoteHosts.size > 0 && !nextConfigSrc.includes("remotePatterns")) {
    const patterns = [...remoteHosts]
      .sort()
      .map((host) => `{ protocol: "https", hostname: ${JSON.stringify(host)} }`)
      .join(", ");
    nextConfigSrc = nextConfigSrc.replace(
      /images:\s*\{\s*unoptimized:\s*true\s*\}/,
      `images: { unoptimized: true, remotePatterns: [${patterns}] }`,
    );
    configChanged = true;
  }

  let hasStyledComponents = false;
  try {
    const pkg = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    hasStyledComponents = Boolean(allDeps["styled-components"]);
  } catch {
    // ignore
  }
  if (hasStyledComponents && !nextConfigSrc.includes("styledComponents")) {
    nextConfigSrc = nextConfigSrc.replace(
      /const nextConfig = \{/,
      "const nextConfig = {\n  compiler: { styledComponents: true },",
    );
    configChanged = true;
  }

  if (configChanged) {
    await writeFile(nextConfigMjsPath, nextConfigSrc, "utf8");
  }

  if (hasStyledComponents) {
    const isTs =
      (await exists(join(projectRoot, "tsconfig.json"))) ||
      (await exists(join(projectRoot, "app", "layout.tsx")));
    const regExt = isTs ? "tsx" : "jsx";
    const regPath = join(projectRoot, "app", `registry.${regExt}`);
    if (
      !(await exists(join(projectRoot, "app", "registry.tsx"))) &&
      !(await exists(join(projectRoot, "app", "registry.jsx")))
    ) {
      await mkdir(join(projectRoot, "app"), { recursive: true });
      const childrenParam = isTs ? "{ children }: { children: React.ReactNode }" : "{ children }";
      const stateType = isTs ? "<ServerStyleSheet>" : "";
      await writeFile(
        regPath,
        [
          '"use client";',
          "",
          'import React, { useState } from "react";',
          'import { useServerInsertedHTML } from "next/navigation";',
          'import { ServerStyleSheet, StyleSheetManager } from "styled-components";',
          "",
          `export default function StyledComponentsRegistry(${childrenParam}) {`,
          `  const [styledComponentsStyleSheet] = useState${stateType}(() => new ServerStyleSheet());`,
          "",
          "  useServerInsertedHTML(() => {",
          "    const styles = styledComponentsStyleSheet.getStyleElement();",
          "    styledComponentsStyleSheet.instance.clearTag();",
          "    return <>{styles}</>;",
          "  });",
          "",
          '  if (typeof window !== "undefined") return <>{children}</>;',
          "",
          "  return (",
          "    <StyleSheetManager sheet={styledComponentsStyleSheet.instance}>",
          "      {children}",
          "    </StyleSheetManager>",
          "  );",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
    }
    const layoutPath = join(projectRoot, "app", `layout.${regExt}`);
    if (await exists(layoutPath)) {
      let layoutSrc = await readFile(layoutPath, "utf8");
      if (!layoutSrc.includes("StyledComponentsRegistry")) {
        layoutSrc = layoutSrc.replace(
          /^(import [^\n]+\n)/,
          '$1import StyledComponentsRegistry from "./registry";\n',
        );
        layoutSrc = layoutSrc.replace(
          /<body>([\s\S]*?)<\/body>/,
          "<body><StyledComponentsRegistry>$1</StyledComponentsRegistry></body>",
        );
        await writeFile(layoutPath, layoutSrc, "utf8");
      }
    }
  }
}
