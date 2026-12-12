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
  // Also support React.lazy / loadable: const Login = lazy(() => import("./pages/Login"))
  const lazyRegex =
    /(?:const|let|var)\s+([A-Z][A-Za-z0-9_]*)\s*=\s*(?:React\.)?(?:lazy|loadable)\(\s*(?:\/\*[\s\S]*?\*\/\s*)?\(\)\s*=>\s*import\(\s*(?:\/\*[\s\S]*?\*\/\s*)?["']([^"']+)["']\s*\)\s*\)/g;
  for (const m of source.matchAll(lazyRegex)) {
    if (m[1] && m[2]) {
      imports.set(m[1], { spec: m[2].trim(), isDefault: true });
    }
  }
  return imports;
}

function routePathToAppDir(routePath, dynamicSlugByParent) {
  const cleaned = routePath.trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  const rawSegs = cleaned
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  const outSegs = [];
  for (let i = 0; i < rawSegs.length; i++) {
    const seg = rawSegs[i];
    const isLast = i === rawSegs.length - 1;
    let mapped;
    const isDynamic = seg === "*" || seg.startsWith(":");
    if (seg === "*") {
      mapped = isLast ? "[...slug]" : "[slug]";
    } else if (seg.startsWith(":") && seg.endsWith("?")) {
      mapped = isLast ? `[[...${seg.slice(1, -1)}]]` : `[${seg.slice(1, -1)}]`;
    } else if (seg.startsWith(":")) {
      mapped = `[${seg.slice(1)}]`;
    } else {
      mapped = seg.replace(/:([A-Za-z0-9_]+)\??/g, "[$1]");
    }
    if (isDynamic && dynamicSlugByParent) {
      const parentKey = outSegs.join("/");
      const isCatchAll = mapped.startsWith("[...") || mapped.startsWith("[[...");
      const existing = dynamicSlugByParent.get(parentKey);
      if (existing) {
        if (isCatchAll) {
          // Cannot have both [id] and [...slug] as siblings under the same parent in Next.js
          return null;
        }
        mapped = existing;
      } else if (!isCatchAll) {
        dynamicSlugByParent.set(parentKey, mapped);
      }
    }
    outSegs.push(mapped);
  }
  return outSegs.join("/");
}

const ROUTER_COMPAT_SPECIFIERS = new Set(["useNavigate", "useLocation", "useParams", "Navigate"]);

function rewriteRouterLinks(source, compatImportPath) {
  let out = source;
  let usedCompat = false;
  if (/from\s+["']react-router-dom["']/.test(out)) {
    out = out.replace(
      /import\s*\{([^}]+)\}\s*from\s*["']react-router-dom["'];?/g,
      (full, specList) => {
        const parts = specList
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        let hasLink = false;
        const compatParts = [];
        const remainingParts = [];
        for (const p of parts) {
          const baseName = p.split(/\s+as\s+/)[0].trim();
          if (baseName === "Link" && p === "Link") {
            hasLink = true;
          } else if (ROUTER_COMPAT_SPECIFIERS.has(baseName)) {
            compatParts.push(p);
          } else {
            remainingParts.push(p);
          }
        }
        if (!hasLink && compatParts.length === 0) return full;
        const lines = [];
        if (hasLink) lines.push('import Link from "next/link";');
        if (compatParts.length > 0) {
          usedCompat = true;
          lines.push(`import { ${compatParts.join(", ")} } from "${compatImportPath}";`);
        }
        if (remainingParts.length > 0) {
          lines.push(`import { ${remainingParts.join(", ")} } from "react-router-dom";`);
        }
        return lines.join("\n");
      },
    );
    if (/import\s+Link\s+from\s+["']next\/link["'];/.test(out)) {
      out = out.replace(/<Link(\s+[^>]*?)\bto=/g, "<Link$1href=");
    }
  }
  return { out, usedCompat };
}

function rewriteImportedImages(source) {
  const imageImports = new Set();
  for (const m of source.matchAll(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+["'][^"']+\.(?:png|jpe?g|svg|webp|gif|avif|ico)["'];?/gm,
  )) {
    if (m[1]) imageImports.add(m[1]);
  }
  if (imageImports.size === 0) return source;
  return source.replace(
    /(<img\b[^>]*?\bsrc=\{)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(\})/gi,
    (full, prefix, ident, suffix) => {
      if (!imageImports.has(ident)) return full;
      return `${prefix}typeof ${ident} === "string" ? ${ident} : ${ident}?.src${suffix}`;
    },
  );
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const isTs =
  (await exists(join(projectRoot, "tsconfig.json"))) ||
  (await exists(join(projectRoot, "app", "layout.tsx")));
const pageExt = isTs ? "tsx" : "jsx";

const files = await walk(projectRoot);
const discoveredRoutes = [];
const discoveredSsrRoutes = [];
let needsRouterCompat = false;
const compatFileRel = isTs ? "app/_newleaf-router.ts" : "app/_newleaf-router.js";
const compatAbsNoExt = join(projectRoot, compatFileRel.replace(/\.(ts|js)$/, ""));

for (const file of files) {
  const original = await readFile(file, "utf8");
  let relToCompat = relative(dirname(file), compatAbsNoExt).replace(/\\/g, "/");
  if (!relToCompat.startsWith(".")) relToCompat = `./${relToCompat}`;
  const linkRes = rewriteRouterLinks(original, relToCompat);
  if (linkRes.usedCompat) needsRouterCompat = true;
  const updated = rewriteImportedImages(linkRes.out);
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

  // Match <Route ... /> (including multi-line and any attribute order)
  const jsxRouteTagRegex = /<(?:Route|PrivateRoute|ProtectedRoute)\b([\s\S]*?)\/?>/g;
  for (const tagMatch of original.matchAll(jsxRouteTagRegex)) {
    const attrs = tagMatch[1] ?? "";
    const pathMatch = /\bpath=["']([^"']+)["']/.exec(attrs);
    const compMatch =
      /\belement=\{<([A-Z][A-Za-z0-9_]*)\b/.exec(attrs) ??
      /\bcomponent=\{([A-Z][A-Za-z0-9_]*)\}/.exec(attrs);
    const routePath = pathMatch?.[1];
    const compName = compMatch?.[1];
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

const dynamicSlugByParent = new Map();
const sortedRoutes = [...discoveredRoutes].sort((a, b) => {
  const aWild = a.routePath.includes("*") || a.routePath.includes("?") ? 1 : 0;
  const bWild = b.routePath.includes("*") || b.routePath.includes("?") ? 1 : 0;
  return aWild - bWild;
});

for (const route of sortedRoutes) {
  const subDir = routePathToAppDir(route.routePath, dynamicSlugByParent);
  if (subDir === null) continue;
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

  const dynamicLoader = imp.isDefault
    ? `const ${route.compName} = dynamic(() => import("${relFromPage}"), { ssr: false });`
    : `const ${route.compName} = dynamic(() => import("${relFromPage}").then((m) => m.${route.compName}), { ssr: false });`;

  await mkdir(targetDir, { recursive: true });
  await writeFile(
    targetFile,
    `"use client";\n\nimport dynamic from "next/dynamic";\n\n${dynamicLoader}\n\nexport default function Page() {\n  return <${route.compName} />;\n}\n`,
    "utf8",
  );
}

// Scaffold Server Component stubs for Express/EJS SSR routes not already covered by CSR pages
for (const ssr of discoveredSsrRoutes) {
  const subDir = routePathToAppDir(ssr.routePath, dynamicSlugByParent);
  if (subDir === null) continue;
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

// Fallback root page if root app/page.* is still missing
const rootPageTsx = join(projectRoot, "app", "page.tsx");
const rootPageJsx = join(projectRoot, "app", "page.jsx");
if (!(await exists(rootPageTsx)) && !(await exists(rootPageJsx))) {
  let rootCreated = false;

  // Root redirect first: <Redirect from="/" to="/..." /> or <Route path="/" element={<Navigate to="/..." />} />
  for (const file of files) {
    const src = await readFile(file, "utf8");
    const v5Match = /<(?:Redirect|Navigate)\b[^>]*\bfrom=["']\/["'][^>]*\bto=["']([^"']+)["']/.exec(
      src,
    );
    const v6Match =
      /<Route\b[^>]*\bpath=["']\/["'][^>]*\belement=\{<(?:Navigate|Redirect)\b[^>]*\bto=["']([^"']+)["']/.exec(
        src,
      );
    const targetTo = v5Match?.[1] ?? v6Match?.[1];
    if (targetTo) {
      await mkdir(join(projectRoot, "app"), { recursive: true });
      await writeFile(
        join(projectRoot, "app", `page.${pageExt}`),
        `import { redirect } from "next/navigation";\n\nexport default function HomePage() {\n  redirect(${JSON.stringify(targetTo)});\n}\n`,
        "utf8",
      );
      rootCreated = true;
      break;
    }
  }

  if (!rootCreated) {
    for (const appRel of [
    "src/App.tsx",
    "src/App.jsx",
    "src/App.ts",
    "src/App.js",
    "src/client/App.tsx",
    "src/client/App.jsx",
    "src/client/App.ts",
    "src/client/App.js",
    "src/app/App.tsx",
    "src/app/App.jsx",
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
      rootCreated = true;
      break;
    }
  }
  }

  // Deep fallback: inspect entry files (src/index.*, src/client/index.*, src/main.*) for root component
  if (!rootCreated) {
    const WRAPPER_NAMES = new Set([
      "Provider",
      "BrowserRouter",
      "HashRouter",
      "Router",
      "PersistGate",
      "StrictMode",
      "React.StrictMode",
      "ThemeProvider",
      "CacheBuster",
      "ErrorBoundary",
    ]);
    for (const entryRel of [
      "src/index.tsx",
      "src/index.jsx",
      "src/index.js",
      "src/client/index.tsx",
      "src/client/index.jsx",
      "src/client/index.js",
      "src/client/client.tsx",
      "src/client/client.jsx",
      "src/client/client.js",
      "src/main.tsx",
      "src/main.jsx",
    ]) {
      const entryPath = join(projectRoot, entryRel);
      if (!(await exists(entryPath))) continue;
      const entrySrc = await readFile(entryPath, "utf8");
      const entryImports = parseImports(entrySrc);
      for (const m of entrySrc.matchAll(/<([A-Z][A-Za-z0-9_]*)\b[^>]*\/?>/g)) {
        const comp = m[1];
        if (!comp || WRAPPER_NAMES.has(comp)) continue;
        const imp = entryImports.get(comp);
        if (!imp || !imp.spec.startsWith(".")) continue;
        const absTarget = resolve(dirname(entryPath), imp.spec);
        let relFromApp = relative(join(projectRoot, "app"), absTarget).replace(/\\/g, "/");
        if (!relFromApp.startsWith(".")) relFromApp = `./${relFromApp}`;
        const importLine = imp.isDefault
          ? `import ${comp} from "${relFromApp}";`
          : `import { ${comp} } from "${relFromApp}";`;
        await mkdir(join(projectRoot, "app"), { recursive: true });
        await writeFile(
          join(projectRoot, "app", `page.${pageExt}`),
          `${importLine}\n\nexport default function HomePage() {\n  return <${comp} />;\n}\n`,
          "utf8",
        );
        rootCreated = true;
        break;
      }
      if (!rootCreated && /export\s+default\s+/.test(entrySrc)) {
        const importPath = `../${entryRel.replace(/\.(tsx|jsx|ts|js)$/, "")}`;
        const providersAlreadyHasRouter =
          (await exists(join(projectRoot, "app", "providers.tsx"))) ||
          (await exists(join(projectRoot, "app", "providers.jsx")));
        const usesRouterWithoutProvider =
          !providersAlreadyHasRouter &&
          /from\s+["']react-router-dom["']/.test(entrySrc) &&
          !/<(?:BrowserRouter|HashRouter|MemoryRouter)\b/.test(entrySrc);
        await mkdir(join(projectRoot, "app"), { recursive: true });
        if (usesRouterWithoutProvider) {
          await writeFile(
            join(projectRoot, "app", `page.${pageExt}`),
            `"use client";\n\nimport { useEffect, useState } from "react";\nimport { BrowserRouter } from "react-router-dom";\nimport RootEntry from "${importPath}";\n\nexport default function HomePage() {\n  const [mounted, setMounted] = useState(false);\n  useEffect(() => {\n    setMounted(true);\n  }, []);\n  if (!mounted) return null;\n  return (\n    <BrowserRouter>\n      <RootEntry />\n    </BrowserRouter>\n  );\n}\n`,
            "utf8",
          );
        } else {
          await writeFile(
            join(projectRoot, "app", `page.${pageExt}`),
            `import RootEntry from "${importPath}";\n\nexport default function HomePage() {\n  return <RootEntry />;\n}\n`,
            "utf8",
          );
        }
        rootCreated = true;
      }
      if (rootCreated) break;
    }
  }
}

// Scaffold Next.js middleware stub if auth guards/redirects are detected
const detectedGuards = [];
let detectedLoginRoute = "/login";
let detectedCookieName = "";
for (const file of files) {
  const src = await readFile(file, "utf8");
  if (/\b(?:PrivateRoute|ProtectedRoute|AuthRoute|RequireAuth)\b/.test(src)) {
    detectedGuards.push(relative(projectRoot, file).replace(/\\/g, "/"));
    const redir = /<(?:Navigate|Redirect)\b[^>]*\bto=\{?\s*["'](\/[^"'?]+)/.exec(src);
    if (redir?.[1]) {
      detectedLoginRoute = redir[1];
    }
  }
  if (!detectedCookieName) {
    const cookieMatch =
      /(?:req\.cookies(?:\[["']([A-Za-z0-9_.-]+)["']\]|\.([A-Za-z0-9_]+))|cookies\.get\(\s*["']([A-Za-z0-9_.-]+)["']\s*\))/.exec(
        src,
      );
    detectedCookieName = cookieMatch?.[1] ?? cookieMatch?.[2] ?? cookieMatch?.[3] ?? "";
  }
}
const mwTs = join(projectRoot, "middleware.ts");
const mwJs = join(projectRoot, "middleware.js");
if (needsRouterCompat) {
  const compatTarget = join(projectRoot, compatFileRel);
  const compatCode = isTs
    ? `"use client";\n\nimport { useEffect } from "react";\nimport { useParams as useNextParams, usePathname, useRouter, useSearchParams } from "next/navigation";\n\nexport function useNavigate() {\n  const router = useRouter();\n  return (to: string | number, options?: { replace?: boolean }) => {\n    if (typeof to === "number") {\n      if (to < 0) router.back();\n      else router.forward();\n      return;\n    }\n    if (options?.replace) router.replace(to);\n    else router.push(to);\n  };\n}\n\nexport function useLocation() {\n  const pathname = usePathname() || "/";\n  const searchParams = useSearchParams();\n  const qs = searchParams?.toString();\n  return {\n    pathname,\n    search: qs ? \`?\${qs}\` : "",\n    hash: typeof window !== "undefined" ? window.location.hash : "",\n    state: null,\n    key: "default",\n  };\n}\n\nexport function useParams() {\n  return useNextParams() || {};\n}\n\nexport function Navigate({ to, replace }: { to: string; replace?: boolean }) {\n  const router = useRouter();\n  useEffect(() => {\n    if (replace) router.replace(to);\n    else router.push(to);\n  }, [router, to, replace]);\n  return null;\n}\n`
    : `"use client";\n\nimport { useEffect } from "react";\nimport { useParams as useNextParams, usePathname, useRouter, useSearchParams } from "next/navigation";\n\nexport function useNavigate() {\n  const router = useRouter();\n  return (to, options) => {\n    if (typeof to === "number") {\n      if (to < 0) router.back();\n      else router.forward();\n      return;\n    }\n    if (options?.replace) router.replace(to);\n    else router.push(to);\n  };\n}\n\nexport function useLocation() {\n  const pathname = usePathname() || "/";\n  const searchParams = useSearchParams();\n  const qs = searchParams?.toString();\n  return {\n    pathname,\n    search: qs ? \`?\${qs}\` : "",\n    hash: typeof window !== "undefined" ? window.location.hash : "",\n    state: null,\n    key: "default",\n  };\n}\n\nexport function useParams() {\n  return useNextParams() || {};\n}\n\nexport function Navigate({ to, replace }) {\n  const router = useRouter();\n  useEffect(() => {\n    if (replace) router.replace(to);\n    else router.push(to);\n  }, [router, to, replace]);\n  return null;\n}\n`;
  await mkdir(join(projectRoot, "app"), { recursive: true });
  await writeFile(compatTarget, compatCode, "utf8");
}
if (detectedGuards.length > 0 && !(await exists(mwTs)) && !(await exists(mwJs))) {
  const mwExt = isTs ? "ts" : "js";
  const reqType = isTs ? ": NextRequest" : "";
  const typeImport = isTs ? `import type { NextRequest } from "next/server";\n` : "";
  const cookieHint = detectedCookieName || "connect.sid";
  await writeFile(
    join(projectRoot, `middleware.${mwExt}`),
    `import { NextResponse } from "next/server";\n${typeImport}\n// Auth guards detected in: ${detectedGuards.slice(0, 5).join(", ")}\nconst LOGIN_ROUTE = ${JSON.stringify(detectedLoginRoute)};\nconst PUBLIC_PREFIXES = [LOGIN_ROUTE, "/signup", "/forgot", "/resetpassword", "/sso", "/auth", "/api", "/_next", "/favicon.ico"];\n\n// To enforce server-side redirects before client bundles load, set AUTH_COOKIE_NAME=${cookieHint} in .env.local\nexport function middleware(request${reqType}) {\n  const cookieName = process.env.AUTH_COOKIE_NAME;\n  if (!cookieName) {\n    return NextResponse.next();\n  }\n  const { pathname } = request.nextUrl;\n  if (PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(\`\${prefix}/\`))) {\n    return NextResponse.next();\n  }\n  if (!request.cookies.get(cookieName)?.value) {\n    const loginUrl = request.nextUrl.clone();\n    loginUrl.pathname = LOGIN_ROUTE;\n    loginUrl.searchParams.set("next", pathname);\n    return NextResponse.redirect(loginUrl);\n  }\n  return NextResponse.next();\n}\n\nexport const config = {\n  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],\n};\n`,
    "utf8",
  );
}
