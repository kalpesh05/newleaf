import { access, copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "public",
  "app",
]);

async function walkSourceFiles(dir) {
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
      files.push(...(await walkSourceFiles(full)));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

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
const useSafeguard = process.env.NEWLEAF_SAFEGUARD === "1";
const useTs = process.env.NEWLEAF_TS === "1";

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
  const reactMajorMatch = /(\d+)/.exec(String(deps.react ?? ""));
  if (reactMajorMatch?.[1] && Number(reactMajorMatch[1]) < 18) {
    deps.react = "^18.3.1";
    pkg.dependencies = deps;
    changed = true;
  }
  const reactDomMajorMatch = /(\d+)/.exec(String(deps["react-dom"] ?? ""));
  if (reactDomMajorMatch?.[1] && Number(reactDomMajorMatch[1]) < 18) {
    deps["react-dom"] = "^18.3.1";
    pkg.dependencies = deps;
    changed = true;
  }
  if (useSafeguard && !deps["react-safeguard"]) {
    deps["react-safeguard"] = "^1.3.0";
    pkg.dependencies = deps;
    changed = true;
  }
  const devDeps =
    pkg.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {};
  if (useTs) {
    const reactMajor19 = String(deps.react ?? "").includes("19");
    const tsMajorMatch = /(\d+)/.exec(String(devDeps.typescript ?? deps.typescript ?? ""));
    if (!devDeps.typescript || (tsMajorMatch?.[1] && Number(tsMajorMatch[1]) < 5)) {
      devDeps.typescript = "^5.7.3";
      changed = true;
    }
    if (!devDeps["@types/react"]) {
      devDeps["@types/react"] = reactMajor19 ? "^19.0.0" : "^18.3.12";
      changed = true;
    }
    if (!devDeps["@types/react-dom"]) {
      devDeps["@types/react-dom"] = reactMajor19 ? "^19.0.0" : "^18.3.1";
      changed = true;
    }
    if (!devDeps["@types/node"]) {
      devDeps["@types/node"] = "^22.10.0";
      changed = true;
    }
    const extraTypesMap = {
      lodash: ["@types/lodash", "^4.17.13"],
      uuid: ["@types/uuid", "^10.0.0"],
      "react-redux": ["@types/react-redux", "^7.1.34"],
      express: ["@types/express", "^5.0.0"],
      jest: ["@types/jest", "^29.5.14"],
      "js-cookie": ["@types/js-cookie", "^3.0.6"],
      "crypto-js": ["@types/crypto-js", "^4.2.2"],
    };
    for (const [pkgName, [typesPkg, typesVer]] of Object.entries(extraTypesMap)) {
      if ((deps[pkgName] || devDeps[pkgName]) && !devDeps[typesPkg] && !deps[typesPkg]) {
        devDeps[typesPkg] = typesVer;
        changed = true;
      }
    }
    pkg.devDependencies = devDeps;
    // Pin @types/react via npm overrides so legacy packages (e.g. react-rating) bundling older @types/react do not trigger TS2786
    const overrides = pkg.overrides && typeof pkg.overrides === "object" ? pkg.overrides : {};
    if (!overrides["@types/react"]) {
      overrides["@types/react"] = devDeps["@types/react"];
      pkg.overrides = overrides;
      changed = true;
    }
  }
  const existingEslint = String(devDeps.eslint ?? deps.eslint ?? "");
  const eslintMajorMatch = /(\d+)/.exec(existingEslint);
  if (eslintMajorMatch?.[1] && Number(eslintMajorMatch[1]) < 8) {
    if (deps.eslint) {
      deps.eslint = "^8.57.1";
      pkg.dependencies = deps;
    } else {
      devDeps.eslint = "^8.57.1";
      pkg.devDependencies = devDeps;
    }
    if (!devDeps["eslint-config-next"] && !deps["eslint-config-next"]) {
      devDeps["eslint-config-next"] = "^15.5.0";
      pkg.devDependencies = devDeps;
    }
    changed = true;
  }
  const existingImportPlugin = String(
    devDeps["eslint-plugin-import"] ?? deps["eslint-plugin-import"] ?? "",
  );
  const importPluginMatch = /(\d+)\.(\d+)/.exec(existingImportPlugin);
  const importPluginTooOld =
    !existingImportPlugin ||
    (importPluginMatch &&
      (Number(importPluginMatch[1]) < 2 ||
        (Number(importPluginMatch[1]) === 2 && Number(importPluginMatch[2]) < 31)));
  if ((devDeps["eslint-config-next"] || deps["eslint-config-next"]) && importPluginTooOld) {
    if (deps["eslint-plugin-import"]) {
      deps["eslint-plugin-import"] = "^2.31.0";
      pkg.dependencies = deps;
    } else {
      devDeps["eslint-plugin-import"] = "^2.31.0";
      pkg.devDependencies = devDeps;
    }
    changed = true;
  }
  if (deps["react-scripts"]) {
    delete deps["react-scripts"];
    changed = true;
  }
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

  // 1b. Align legacy CRA .eslintrc.json ("react-app", "prettier") to Next.js ("next/core-web-vitals")
  const eslintrcPath = join(projectRoot, ".eslintrc.json");
  const eslintrc = await readJson(eslintrcPath);
  if (eslintrc && typeof eslintrc === "object" && !Array.isArray(eslintrc)) {
    const ext = Array.isArray(eslintrc.extends)
      ? eslintrc.extends
      : typeof eslintrc.extends === "string"
        ? [eslintrc.extends]
        : [];
    const hasCraOrPrettier = ext.includes("react-app") || ext.includes("prettier");
    if (hasCraOrPrettier) {
      const nextExt = ext
        .map((e) => (e === "react-app" ? "next/core-web-vitals" : e))
        .filter((e) => e !== "prettier" || devDeps["eslint-config-prettier"] || deps["eslint-config-prettier"]);
      if (!nextExt.includes("next/core-web-vitals")) nextExt.unshift("next/core-web-vitals");
      eslintrc.extends = nextExt;
      if (Array.isArray(eslintrc.plugins) && !devDeps["eslint-plugin-prettier"] && !deps["eslint-plugin-prettier"]) {
        eslintrc.plugins = eslintrc.plugins.filter((p) => p !== "prettier");
        if (eslintrc.rules && typeof eslintrc.rules === "object") {
          delete eslintrc.rules["prettier/prettier"];
        }
      }
      await writeFile(eslintrcPath, `${JSON.stringify(eslintrc, null, 2)}\n`, "utf8");
    }
  }
}

// 2. Scaffold next.config.mjs (with images.unoptimized and detected non-NEXT_PUBLIC_ env vars)
const detectedEnvKeys = new Set();
for (const srcFile of await walkSourceFiles(projectRoot)) {
  const src = await readFile(srcFile, "utf8");
  for (const m of src.matchAll(/\bprocess\.env\.([A-Z0-9_]+)\b/g)) {
    const key = m[1];
    if (
      key &&
      key !== "NODE_ENV" &&
      !key.startsWith("NEXT_PUBLIC_") &&
      !key.startsWith("REACT_APP_") &&
      !key.startsWith("VITE_")
    ) {
      detectedEnvKeys.add(key);
    }
  }
}

const hasNextConfig =
  (await exists(join(projectRoot, "next.config.mjs"))) ||
  (await exists(join(projectRoot, "next.config.ts"))) ||
  (await exists(join(projectRoot, "next.config.js")));
let proxyTarget = typeof pkg?.proxy === "string" ? pkg.proxy.trim() : "";
if (!proxyTarget) {
  for (const srvCandidate of ["server.js", "server.ts", "src/setupProxy.js", "src/setupProxy.ts"]) {
    const srvPath = join(projectRoot, srvCandidate);
    if (!(await exists(srvPath))) continue;
    const srvSrc = await readFile(srvPath, "utf8");
    const m =
      /\b(?:createProxyMiddleware|proxy)\s*\(\s*(?:["'][^"']+["']\s*,\s*)?\{[\s\S]{0,250}?\btarget\s*:\s*["'](https?:\/\/[^"']+)["']/.exec(
        srvSrc,
      ) ||
      /\bapp\.use\(\s*["']\/api[^"']*["']\s*,\s*\{[\s\S]{0,250}?\btarget\s*:\s*["'](https?:\/\/[^"']+)["']/.exec(
        srvSrc,
      );
    if (m?.[1]) {
      proxyTarget = m[1].trim();
      break;
    }
  }
}
const hasApiProxy =
  Boolean(proxyTarget) || detectedEnvKeys.has("API_HOST") || detectedEnvKeys.has("BACKEND_URL");
const BARREL_OPTIMIZE_PACKAGES = [
  "react-icons",
  "lodash",
  "lodash-es",
  "semantic-ui-react",
  "@mui/material",
  "@mui/icons-material",
  "antd",
  "@ant-design/icons",
  "lucide-react",
  "date-fns",
  "recharts",
  "@chakra-ui/react",
];

function isSensitiveServerEnvKey(name) {
  const PUBLIC_ALLOWLIST =
    /^(?:CAPTCHA_SITE_KEY|FILESTACK_API_KEY|.*_SITE_KEY|.*_PUBLIC_KEY|.*_PUBLISHABLE_KEY|POSTHOG_KEY|MIXPANEL_TOKEN|GA_MEASUREMENT_ID)$/i;
  if (PUBLIC_ALLOWLIST.test(name)) return false;
  return /^(?:ENCRYPTION_KEY|STACKBY_API_KEY|STRIPE_API_KEY)$|(?:^|_)(?:SECRET|PAT|PASSWORD|PASS|PRIVATE|CREDENTIAL|DATABASE_URL|MONGO_URI|REDIS_URL|JWT)(?:_|$)/i.test(
    name,
  );
}

if (!hasNextConfig) {
  const sortedEnvKeys = [...detectedEnvKeys].filter((k) => !isSensitiveServerEnvKey(k)).sort();
  const envBlock =
    sortedEnvKeys.length > 0
      ? `\n  env: {\n${sortedEnvKeys.map((k) => `    ${k}: process.env.${k} ?? "",`).join("\n")}\n  },`
      : "";
  const allDeps = {
    ...(pkg?.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {}),
    ...(pkg?.devDependencies && typeof pkg.devDependencies === "object" ? pkg.devDependencies : {}),
  };
  const optimizePkgs = BARREL_OPTIMIZE_PACKAGES.filter((p) => Boolean(allDeps[p]));
  const experimentalBlock =
    optimizePkgs.length > 0
      ? `\n  experimental: {\n    optimizePackageImports: ${JSON.stringify(optimizePkgs)},\n  },`
      : "";
  await writeFile(
    join(projectRoot, "next.config.mjs"),
    `/** @type {import("next").NextConfig} */\nconst nextConfig = {\n  // Preserves existing <img> behavior; remove once migrated to next/image\n  images: { unoptimized: true },${experimentalBlock}${envBlock}\n};\n\nexport default nextConfig;\n`,
    "utf8",
  );
}

// 2b. Scaffold cookie-safe /api/[...path] proxy route when API_HOST / BACKEND_URL / proxy is detected
if (hasApiProxy) {
  const apiProxyDir = join(projectRoot, "app", "api", "[...path]");
  const apiProxyTs = join(apiProxyDir, "route.ts");
  const apiProxyJs = join(apiProxyDir, "route.js");
  if (!(await exists(apiProxyTs)) && !(await exists(apiProxyJs))) {
    await mkdir(apiProxyDir, { recursive: true });
    const useTsApi = useTs || (await exists(join(projectRoot, "tsconfig.json")));
    const proxyCode = useTsApi
      ? `export const dynamic = "force-dynamic";

const FALLBACK_TARGET = ${JSON.stringify(proxyTarget)};

function rewriteSetCookieForHttp(cookie: string): string {
  return cookie
    .replace(/;\\s*Domain=[^;]*/gi, "")
    .replace(/;\\s*Secure(?=\\s*;|$)/gi, "")
    .replace(/;\\s*SameSite=None/gi, "; SameSite=Lax");
}

async function handler(
  req: Request,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const apiTarget =
    process.env.API_HOST ||
    process.env.BACKEND_URL ||
    process.env.NEXT_PUBLIC_API_HOST ||
    FALLBACK_TARGET;
  if (!apiTarget || !/^https?:\\/\\//.test(apiTarget)) {
    return Response.json({ error: "API_HOST is not configured" }, { status: 500 });
  }
  const { path = [] } = await context.params;
  const incomingUrl = new URL(req.url);
  const targetUrl = \`\${apiTarget.replace(/\\/$/, "")}/api/\${path.join("/")}\${incomingUrl.search}\`;

  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("connection");
  headers.delete("content-length");

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const upstream = await fetch(targetUrl, {
    method: req.method,
    headers,
    ...(hasBody ? { body: await req.arrayBuffer() } : {}),
    redirect: "manual",
  });

  const resHeaders = new Headers(upstream.headers);
  resHeaders.delete("content-encoding");
  resHeaders.delete("content-length");

  const isLocalHttp = incomingUrl.protocol === "http:";
  const getSetCookie = (upstream.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (isLocalHttp && typeof getSetCookie === "function") {
    const cookies = getSetCookie.call(upstream.headers);
    if (cookies.length > 0) {
      resHeaders.delete("set-cookie");
      for (const c of cookies) {
        resHeaders.append("set-cookie", rewriteSetCookieForHttp(c));
      }
    }
  }

  return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
`
      : `export const dynamic = "force-dynamic";

const FALLBACK_TARGET = ${JSON.stringify(proxyTarget)};

function rewriteSetCookieForHttp(cookie) {
  return cookie
    .replace(/;\\s*Domain=[^;]*/gi, "")
    .replace(/;\\s*Secure(?=\\s*;|$)/gi, "")
    .replace(/;\\s*SameSite=None/gi, "; SameSite=Lax");
}

async function handler(req, context) {
  const apiTarget =
    process.env.API_HOST ||
    process.env.BACKEND_URL ||
    process.env.NEXT_PUBLIC_API_HOST ||
    FALLBACK_TARGET;
  if (!apiTarget || !/^https?:\\/\\//.test(apiTarget)) {
    return Response.json({ error: "API_HOST is not configured" }, { status: 500 });
  }
  const { path = [] } = await context.params;
  const incomingUrl = new URL(req.url);
  const targetUrl = \`\${apiTarget.replace(/\\/$/, "")}/api/\${path.join("/")}\${incomingUrl.search}\`;

  const headers = new Headers(req.headers);
  headers.delete("host");
  headers.delete("connection");
  headers.delete("content-length");

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const upstream = await fetch(targetUrl, {
    method: req.method,
    headers,
    ...(hasBody ? { body: await req.arrayBuffer() } : {}),
    redirect: "manual",
  });

  const resHeaders = new Headers(upstream.headers);
  resHeaders.delete("content-encoding");
  resHeaders.delete("content-length");

  const isLocalHttp = incomingUrl.protocol === "http:";
  if (isLocalHttp && typeof upstream.headers.getSetCookie === "function") {
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length > 0) {
      resHeaders.delete("set-cookie");
      for (const c of cookies) {
        resHeaders.append("set-cookie", rewriteSetCookieForHttp(c));
      }
    }
  }

  return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
export const HEAD = handler;
export const OPTIONS = handler;
`;
    await writeFile(useTsApi ? apiProxyTs : apiProxyJs, proxyCode, "utf8");
  }
}

// Copy .env -> .env.local if .env exists and .env.local is missing, renaming REACT_APP_*/VITE_* -> NEXT_PUBLIC_*
if ((await exists(join(projectRoot, ".env"))) && !(await exists(join(projectRoot, ".env.local")))) {
  const rawEnv = await readFile(join(projectRoot, ".env"), "utf8");
  const migratedEnv = rawEnv.replace(
    /^(\s*(?:export\s+)?)(?:REACT_APP|VITE)_([A-Z0-9_]+)(\s*=)/gm,
    "$1NEXT_PUBLIC_$2$3",
  );
  await writeFile(join(projectRoot, ".env.local"), migratedEnv, "utf8");
} else if (
  detectedEnvKeys.size > 0 &&
  !(await exists(join(projectRoot, ".env.local"))) &&
  !(await exists(join(projectRoot, ".env.local.example")))
) {
  const exampleLines = [...detectedEnvKeys]
    .sort()
    .map((k) => `${k}=`);
  await writeFile(
    join(projectRoot, ".env.local.example"),
    `# Detected client environment variables — copy to .env.local and fill in values\n${exampleLines.join("\n")}\n`,
    "utf8",
  );
}

// 3. Align or scaffold tsconfig.json for Next.js App Router
const tsconfigPath = join(projectRoot, "tsconfig.json");
const tsconfig = await readJson(tsconfigPath);
const discoveredSourceRoots = [];
for (const candidateRoot of ["src", "account", "pages", "components", "lib", "utils", "hooks", "store", "helpers"]) {
  if (await exists(join(projectRoot, candidateRoot))) {
    discoveredSourceRoots.push(candidateRoot);
  }
}
if (discoveredSourceRoots.length === 0) discoveredSourceRoots.push("src");
const dynamicSourceIncludes = discoveredSourceRoots.flatMap((r) => [`${r}/**/*.ts`, `${r}/**/*.tsx`]);

if (useTs && !tsconfig) {
  await writeFile(
    tsconfigPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2017",
          lib: ["dom", "dom.iterable", "esnext"],
          allowJs: true,
          skipLibCheck: true,
          strict: false,
          noEmit: true,
          esModuleInterop: true,
          module: "esnext",
          moduleResolution: "bundler",
          resolveJsonModule: true,
          isolatedModules: true,
          jsx: "preserve",
          incremental: true,
          types: ["node"],
          plugins: [{ name: "next" }],
          paths: { "@/*": ["./*"] },
        },
        include: [
          "next-env.d.ts",
          "global.d.ts",
          "newleaf-legacy.d.ts",
          "app/**/*.ts",
          "app/**/*.tsx",
          ...dynamicSourceIncludes,
          ".next/types/**/*.ts",
        ],
        exclude: ["node_modules", "webpack", "server.js", "src/helpers/renderer.tsx"],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
} else if (tsconfig && typeof tsconfig === "object") {
  let tsChanged = false;
  const co =
    tsconfig.compilerOptions && typeof tsconfig.compilerOptions === "object"
      ? tsconfig.compilerOptions
      : {};
  if (co.jsx !== "preserve") {
    co.jsx = "preserve";
    tsChanged = true;
  }
  if (co.moduleResolution !== "bundler") {
    co.moduleResolution = "bundler";
    tsChanged = true;
  }
  if (!Array.isArray(co.types)) {
    co.types = ["node"];
    tsChanged = true;
  }
  const plugins = Array.isArray(co.plugins) ? co.plugins : [];
  if (!plugins.some((p) => p && p.name === "next")) {
    plugins.push({ name: "next" });
    co.plugins = plugins;
    tsChanged = true;
  }
  tsconfig.compilerOptions = co;
  if (Array.isArray(tsconfig.include)) {
    for (const inc of ["next-env.d.ts", "global.d.ts", "newleaf-legacy.d.ts", ...dynamicSourceIncludes, ".next/types/**/*.ts"]) {
      if (!tsconfig.include.includes(inc)) {
        tsconfig.include.push(inc);
        tsChanged = true;
      }
    }
  }
  if (tsChanged) {
    await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
  }
}

// 3b. Scaffold TypeScript ambient declarations (next-env.d.ts, modules.d.ts, global.d.ts)
if (useTs) {
  const nextEnvPath = join(projectRoot, "next-env.d.ts");
  if (!(await exists(nextEnvPath))) {
    await writeFile(
      nextEnvPath,
      [
        '/// <reference types="next" />',
        '/// <reference types="next/image-types/global" />',
        "",
        "// NOTE: This file should not be edited",
        "// see https://nextjs.org/docs/app/api-reference/config/typescript for more information.",
        "",
      ].join("\n"),
      "utf8",
    );
  }

  const typesDir = join(projectRoot, "src", "types");
  await mkdir(typesDir, { recursive: true });

  const modulesDtsPath = join(typesDir, "modules.d.ts");
  if (!(await exists(modulesDtsPath))) {
    await writeFile(
      modulesDtsPath,
      [
        "/** Ambient module declarations for stylesheets and static assets. */",
        'declare module "*.css";',
        'declare module "*.scss";',
        'declare module "*.sass";',
        'declare module "*.less";',
        'declare module "*.svg" {',
        '  const content: string | { src: string; height?: number; width?: number };',
        "  export default content;",
        "}",
        'declare module "*.png" {',
        "  const src: { src: string; height: number; width: number; blurDataURL?: string };",
        "  export default src;",
        "}",
        'declare module "*.jpg" {',
        "  const src: { src: string; height: number; width: number; blurDataURL?: string };",
        "  export default src;",
        "}",
        'declare module "*.jpeg" {',
        "  const src: { src: string; height: number; width: number; blurDataURL?: string };",
        "  export default src;",
        "}",
        'declare module "*.webp" {',
        "  const src: { src: string; height: number; width: number; blurDataURL?: string };",
        "  export default src;",
        "}",
        'declare module "*.gif" {',
        "  const src: { src: string; height: number; width: number; blurDataURL?: string };",
        "  export default src;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
  }

  const detectedGlobals = new Set();
  const globalSrcFiles = [];
  async function walkForGlobals(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walkForGlobals(full);
      else if (/\.(?:js|jsx|ts|tsx)$/.test(entry.name)) globalSrcFiles.push(full);
    }
  }
  for (const srcRoot of discoveredSourceRoots) {
    await walkForGlobals(join(projectRoot, srcRoot));
  }
  const knownSdks = ["Gleap", "gist", "mixpanel", "gtag", "dataLayer", "Intercom", "Stripe", "FB"];
  for (const f of globalSrcFiles) {
    try {
      const txt = await readFile(f, "utf8");
      for (const sdk of knownSdks) {
        if (new RegExp(`\\b${sdk}\\b`).test(txt)) detectedGlobals.add(sdk);
      }
      for (const m of txt.matchAll(/\bwindow\.([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
        const g = m[1];
        if (
          g &&
          ![
            "location",
            "history",
            "navigator",
            "document",
            "innerWidth",
            "innerHeight",
            "scrollY",
            "scrollX",
            "scrollTo",
            "open",
            "close",
            "alert",
            "confirm",
            "prompt",
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
            "fetch",
            "localStorage",
            "sessionStorage",
            "addEventListener",
            "removeEventListener",
            "matchMedia",
            "getComputedStyle",
            "requestAnimationFrame",
            "cancelAnimationFrame",
            "postMessage",
            "atob",
            "btoa",
            "URL",
            "console",
            "performance",
            "crypto",
            "MutationObserver",
            "clipboardData",
            "dispatchEvent",
            "focus",
            "blur",
            "getSelection",
            "opener",
            "parent",
            "top",
            "self",
            "frames",
            "length",
            "name",
            "status",
            "stop",
            "scroll",
            "scrollBy",
            "screenLeft",
            "screenTop",
            "screenX",
            "screenY",
            "requestIdleCallback",
            "cancelIdleCallback",
            "visualViewport",
            "toolbar",
            "event",
            "onload",
            "onerror",
            "onresize",
            "onscroll",
          ].includes(g)
        ) {
          detectedGlobals.add(g);
        }
      }
    } catch {
      // ignore
    }
  }

  const planJsonPath = join(projectRoot, ".newleaf", "plan.json");
  if (await exists(planJsonPath)) {
    try {
      const planData = JSON.parse(await readFile(planJsonPath, "utf8"));
      const wg = planData?.tsReadiness?.windowGlobals;
      if (Array.isArray(wg)) {
        for (const g of wg) {
          if (typeof g === "string" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(g)) {
            detectedGlobals.add(g);
          }
        }
      }
    } catch {
      // Ignore invalid plan.json
    }
  }

  const globalDtsPath = join(typesDir, "global.d.ts");
  if (!(await exists(globalDtsPath))) {
    const sortedGlobals = [...detectedGlobals].sort();
    const windowMembers = sortedGlobals.map((g) => `    ${g}?: unknown;`).join("\n");
    const ambientVars = sortedGlobals
      .map((g) => `  // eslint-disable-next-line no-var\n  var ${g}: any;`)
      .join("\n");
    await writeFile(
      globalDtsPath,
      [
        "/** Global Window & third-party SDK type augmentations. */",
        "export {};",
        "",
        "declare global {",
        "  interface Window {",
        windowMembers || "    [key: string]: unknown;",
        "  }",
        "  interface Date {",
        "    getYear(): number;",
        "  }",
        "  interface Element {",
        "    readonly style: CSSStyleDeclaration;",
        "    readonly offsetHeight: number;",
        "  }",
        "  interface ChildNode {",
        "    readonly offsetHeight: number;",
        "  }",
        "  interface HTMLElement {",
        "    readonly contentWindow: Window | null;",
        "  }",
        "  interface EventTarget {",
        "    value?: any;",
        "  }",
        ...(ambientVars ? [ambientVars] : []),
        "}",
        "",
        'declare module "react" {',
        "  interface HTMLAttributes<T> {",
        "    value?: any;",
        "  }",
        "}",
        ...(pkg?.dependencies?.["moment-duration-format"] || pkg?.devDependencies?.["moment-duration-format"]
          ? [
              "",
              'declare module "moment" {',
              "  interface Duration {",
              "    format(template?: string | ((...args: any[]) => string), precision?: number, settings?: Record<string, any>): string;",
              "  }",
              "}",
            ]
          : []),
        "",
      ].join("\n"),
      "utf8",
    );
  }
}

// 4. Detect global CSS and HTML <title>/<meta description>
const cssCandidates = [
  "src/index.css",
  "src/App.css",
  "src/styles/globals.css",
  "src/globals.css",
  "src/main.scss",
  "src/index.scss",
  "src/App.scss",
  "src/styles/globals.scss",
];
const detectedCss = [];
for (const rel of cssCandidates) {
  if (await exists(join(projectRoot, rel))) {
    detectedCss.push(`../${rel}`);
  }
}
const entryCandidates = [
  ...(typeof pkg?.main === "string" ? [pkg.main] : []),
  "src/index.tsx",
  "src/index.jsx",
  "src/index.ts",
  "src/index.js",
  "src/client/index.tsx",
  "src/client/index.jsx",
  "src/client/index.js",
  "src/client/client.tsx",
  "src/client/client.jsx",
  "src/client/client.js",
  "src/main.tsx",
  "src/main.jsx",
];
const seenCss = new Set(detectedCss);
for (const entryRel of entryCandidates) {
  const entryPath = join(projectRoot, entryRel);
  if (!(await exists(entryPath))) continue;
  const entryContent = await readFile(entryPath, "utf8");
  for (const m of entryContent.matchAll(
    /^\s*import\s+["']([^./][^"']*\.(?:css|scss|sass|less))["'];?/gm,
  )) {
    if (m[1] && !seenCss.has(m[1])) {
      seenCss.add(m[1]);
      detectedCss.push(m[1]);
    }
  }
}

let pageTitle = "Migrated Next.js App";
let pageDescription = "Migrated from React SPA to Next.js App Router";
const externalScriptSrcs = [];
const seenScripts = new Set();
const fontLinkHrefs = [];
const seenFontLinks = new Set();

function extractShellMetadataAndScripts(html) {
  const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
  if (titleMatch?.[1]) {
    const cleaned = titleMatch[1].replace(/<%[\s\S]*?%>/g, "").trim();
    if (cleaned && pageTitle === "Migrated Next.js App") {
      pageTitle = cleaned;
    }
  }
  const descMatch = /<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i.exec(html);
  if (descMatch?.[1]) {
    const cleaned = descMatch[1].replace(/<%[\s\S]*?%>/g, "").trim();
    if (cleaned && pageDescription === "Migrated from React SPA to Next.js App Router") {
      pageDescription = cleaned;
    }
  }
  for (const m of html.matchAll(/<script\b[^>]*\bsrc=["'](https?:\/\/[^"']+)["'][^>]*>/gi)) {
    const src = m[1]?.trim();
    if (src && !src.includes("<%") && !seenScripts.has(src)) {
      seenScripts.add(src);
      externalScriptSrcs.push(src);
    }
  }
  for (const m of html.matchAll(/<link\b[^>]*\bhref=["'](https?:\/\/[^"']+)["'][^>]*>/gi)) {
    const href = m[1]?.trim();
    if (
      href &&
      !href.includes("<%") &&
      /fonts\.googleapis|fonts\.gstatic|use\.typekit/i.test(href) &&
      !seenFontLinks.has(href)
    ) {
      seenFontLinks.add(href);
      fontLinkHrefs.push(href);
    }
  }
}

let foundHtmlShell = false;
for (const htmlRel of ["index.html", "public/index.html"]) {
  const htmlPath = join(projectRoot, htmlRel);
  if (await exists(htmlPath)) {
    extractShellMetadataAndScripts(await readFile(htmlPath, "utf8"));
    foundHtmlShell = true;
    break;
  }
}

if (!foundHtmlShell) {
  const viewDirs = new Set(["views", "templates", "template"]);
  for (const srvRel of ["server.js", "server.ts", "app.js", "app.ts", "index.js"]) {
    const srvPath = join(projectRoot, srvRel);
    if (!(await exists(srvPath))) continue;
    const srvSrc = await readFile(srvPath, "utf8");
    for (const m of srvSrc.matchAll(
      /app\.set\(\s*["']views["']\s*,\s*(?:__dirname\s*\+\s*["']([^"']+)["']|path\.join\(\s*__dirname\s*,\s*["']([^"']+)["']\s*\)|["']([^"']+)["'])/g,
    )) {
      const dir = (m[1] || m[2] || m[3] || "").replace(/^\/+/, "");
      if (dir) viewDirs.add(dir);
    }
  }
  for (const vDir of viewDirs) {
    const absViewDir = join(projectRoot, vDir);
    if (!(await exists(absViewDir))) continue;
    let entries = [];
    try {
      entries = await readdir(absViewDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const preferred = ["index.html", "index.ejs", "app.ejs", "app.html"];
    const candidates = [
      ...preferred.filter((name) => entries.some((e) => e.isFile() && e.name === name)),
      ...entries
        .filter(
          (e) =>
            e.isFile() &&
            /\.(?:ejs|html)$/i.test(e.name) &&
            !preferred.includes(e.name) &&
            !/404|500|error/i.test(e.name),
        )
        .map((e) => e.name),
    ];
    for (const name of candidates) {
      const tpl = await readFile(join(absViewDir, name), "utf8");
      if (/id=["'](?:root|app)["']/.test(tpl) || preferred.includes(name)) {
        extractShellMetadataAndScripts(tpl);
        if (externalScriptSrcs.length > 0 || pageTitle !== "Migrated Next.js App") {
          foundHtmlShell = true;
          break;
        }
      }
    }
    if (foundHtmlShell) break;
  }
}

// 4b. Detect react-redux + store file and react-router-dom
const hasRedux = Boolean(pkg?.dependencies?.["react-redux"] || pkg?.devDependencies?.["react-redux"]);
const hasRouter = Boolean(
  pkg?.dependencies?.["react-router-dom"] || pkg?.devDependencies?.["react-router-dom"],
);
let detectedStoreImport;
if (hasRedux) {
  const storeCandidates = [
    "src/store/index.ts",
    "src/store/index.js",
    "src/store.ts",
    "src/store.js",
    "src/client/store/index.ts",
    "src/client/store/index.js",
    "src/client/store.ts",
    "src/client/store.js",
    "src/redux/store/index.ts",
    "src/redux/store/index.js",
    "src/redux/store.ts",
    "src/redux/store.js",
  ];
  for (const rel of storeCandidates) {
    const abs = join(projectRoot, rel);
    if (await exists(abs)) {
      const storeSrc = await readFile(abs, "utf8");
      const stripped = storeSrc
        .replace(/\/\/.*$/gm, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");
      const hasNamedStore =
        /export\s+(?:const|let|var)\s+store\b/.test(stripped) ||
        /export\s*\{[^}]*\bstore\b/.test(stripped);
      const isDefault = !hasNamedStore && /export\s+default\s+/.test(stripped);
      if (isDefault || hasNamedStore) {
        detectedStoreImport = {
          spec: `../${rel.replace(/\.(tsx|jsx|ts|js)$/, "")}`,
          isDefault,
        };
        break;
      }
    }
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

  let providersImport = "";
  let bodyChildren = "{children}";
  if (detectedStoreImport || hasRouter || useSafeguard) {
    const provExt = isTs ? "tsx" : "jsx";
    const provFile = join(appDir, `providers.${provExt}`);
    if (!(await exists(provFile))) {
      const childrenType = isTs ? ": { children: ReactNode }" : "";
      const reactNodeImport = isTs ? `import type { ReactNode } from "react";\n` : "";
      const reduxImports = detectedStoreImport
        ? `import { Provider } from "react-redux";\n${
            detectedStoreImport.isDefault
              ? `import store from "${detectedStoreImport.spec}";`
              : `import { store } from "${detectedStoreImport.spec}";`
          }\n`
        : "";
      const routerImports = hasRouter
        ? `import { useEffect, useState } from "react";\nimport { BrowserRouter } from "react-router-dom";\n`
        : "";
      const safeguardImports = useSafeguard
        ? `import { GuardianProvider, SafeSection } from "react-safeguard";\nimport { GuardianDevOverlay } from "react-safeguard/dev";\n`
        : "";
      const mountGuard = hasRouter
        ? `  const [mounted, setMounted] = useState(false);\n  useEffect(() => {\n    setMounted(true);\n  }, []);\n`
        : "";
      let returnExpr = "{children}";
      if (hasRouter && detectedStoreImport) {
        returnExpr = `<Provider store={store}>{mounted ? <BrowserRouter>{children}</BrowserRouter> : children}</Provider>`;
      } else if (hasRouter) {
        returnExpr = `(mounted ? <BrowserRouter>{children}</BrowserRouter> : children)`;
      } else if (detectedStoreImport) {
        returnExpr = `<Provider store={store}>{children}</Provider>`;
      }
      if (useSafeguard) {
        const innerJsx = returnExpr.startsWith("{") ? returnExpr : `{${returnExpr}}`;
        returnExpr = `<GuardianProvider><SafeSection name="AppRoot">${innerJsx}</SafeSection><GuardianDevOverlay /></GuardianProvider>`;
      }
      await writeFile(
        provFile,
        `"use client";\n\n${reactNodeImport}${safeguardImports}${routerImports}${reduxImports}\nexport function Providers({ children }${childrenType}) {\n${mountGuard}  return ${returnExpr};\n}\n`,
        "utf8",
      );
    }
    providersImport = `import { Providers } from "./providers";\n`;
    bodyChildren = "<Providers>{children}</Providers>";
  }

  const scriptImport = externalScriptSrcs.length > 0 ? `import Script from "next/script";\n` : "";
  const scriptTags =
    externalScriptSrcs.length > 0
      ? `\n${externalScriptSrcs.map((src) => `        <Script src=${JSON.stringify(src)} strategy="afterInteractive" />`).join("\n")}`
      : "";
  const headSection =
    fontLinkHrefs.length > 0
      ? `      <head>\n${fontLinkHrefs.map((href) => `        <link rel="stylesheet" href=${JSON.stringify(href)} />`).join("\n")}\n      </head>\n`
      : "";

  if (isTs) {
    await writeFile(
      join(appDir, "layout.tsx"),
      `import type { Metadata } from "next";\nimport type { ReactNode } from "react";\n${scriptImport}${providersImport}${cssBlock}\nexport const dynamic = "force-dynamic";\n\nexport const metadata: Metadata = {\n  title: ${JSON.stringify(pageTitle)},\n  description: ${JSON.stringify(pageDescription)},\n};\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n${headSection}      <body>${bodyChildren}${scriptTags}</body>\n    </html>\n  );\n}\n`,
      "utf8",
    );
  } else {
    await writeFile(
      join(appDir, "layout.jsx"),
      `${scriptImport}${providersImport}${cssBlock}export const dynamic = "force-dynamic";\n\nexport const metadata = {\n  title: ${JSON.stringify(pageTitle)},\n  description: ${JSON.stringify(pageDescription)},\n};\n\nexport default function RootLayout({ children }) {\n  return (\n    <html lang="en">\n${headSection}      <body>${bodyChildren}${scriptTags}</body>\n    </html>\n  );\n}\n`,
      "utf8",
    );
  }
}

// 6. Archive legacy .babelrc if all presets/plugins are covered by Next.js SWC
function isSwcCoveredBabelEntry(entry) {
  const name = Array.isArray(entry) ? entry[0] : entry;
  if (typeof name !== "string") return false;
  return (
    name === "next/babel" ||
    name === "react-refresh/babel" ||
    name.startsWith("@babel/preset-env") ||
    name.startsWith("@babel/preset-react") ||
    name.startsWith("@babel/preset-typescript") ||
    name.startsWith("@babel/plugin-proposal-") ||
    name.startsWith("@babel/plugin-transform-") ||
    name.startsWith("@babel/plugin-syntax-")
  );
}

for (const babelFile of [".babelrc", ".babelrc.json"]) {
  const babelPath = join(projectRoot, babelFile);
  if (!(await exists(babelPath))) continue;
  const parsed = await readJson(babelPath);
  if (!parsed || typeof parsed !== "object") continue;
  const presets = Array.isArray(parsed.presets) ? parsed.presets : [];
  const plugins = Array.isArray(parsed.plugins) ? parsed.plugins : [];
  const envEntries =
    parsed.env && typeof parsed.env === "object" ? Object.values(parsed.env) : [];
  const envAllCovered = envEntries.every((e) => {
    if (!e || typeof e !== "object") return false;
    const ep = Array.isArray(e.presets) ? e.presets : [];
    const epl = Array.isArray(e.plugins) ? e.plugins : [];
    return ep.every(isSwcCoveredBabelEntry) && epl.every(isSwcCoveredBabelEntry);
  });
  if (
    presets.every(isSwcCoveredBabelEntry) &&
    plugins.every(isSwcCoveredBabelEntry) &&
    envAllCovered
  ) {
    await rename(babelPath, join(projectRoot, `${babelFile}.legacy.bak`));
  }
}
