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

function findJsxOpenTagEnd(source, openStart) {
  let i = openStart;
  let braceDepth = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === ">" && braceDepth === 0) {
      return i;
    }
    i += 1;
  }
  return -1;
}

function findMatchingBrace(source, openBraceIdx) {
  let i = openBraceIdx + 1;
  let depth = 1;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function rewriteNavLinkClassNameCallbacks(attrs) {
  const re = /\bclassName\s*=\s*\{/g;
  let out = "";
  let cursor = 0;
  let m;
  while ((m = re.exec(attrs)) !== null) {
    const openBrace = m.index + m[0].length - 1;
    const closeBrace = findMatchingBrace(attrs, openBrace);
    if (closeBrace === -1) continue;
    const inner = attrs.slice(openBrace + 1, closeBrace).trim();
    const arrowMatch =
      /^(?:\(\s*\{\s*([^}]+)\s*\}\s*\)|([A-Za-z_$][A-Za-z0-9_$]*))\s*=>\s*([\s\S]+)$/.exec(inner);
    if (!arrowMatch) continue;
    const destructured = arrowMatch[1];
    const singleParam = arrowMatch[2];
    const body = arrowMatch[3].trim();
    let decls = "";
    if (destructured) {
      const names = destructured
        .split(",")
        .map((s) => s.trim().split(":")[0].split("=")[0].trim())
        .filter((n) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n));
      decls = names.map((n) => `const ${n} = false;`).join(" ");
    } else if (singleParam) {
      decls = `const ${singleParam} = { isActive: false, isPending: false };`;
    }
    const iifeBody = body.startsWith("{")
      ? `${decls} ${body.slice(1, -1).trim()}`
      : `${decls} return (${body});`;
    out += attrs.slice(cursor, m.index) + `className={(() => { ${iifeBody} })()}`;
    cursor = closeBrace + 1;
    re.lastIndex = cursor;
  }
  return out + attrs.slice(cursor);
}

function rewriteNavLinkTags(source) {
  let out = "";
  let cursor = 0;
  const tagRe = /<NavLink(?=[\s>/])/g;
  let m;
  while ((m = tagRe.exec(source)) !== null) {
    const tagEnd = findJsxOpenTagEnd(source, m.index + "<NavLink".length);
    if (tagEnd === -1) continue;
    let attrs = source.slice(m.index + "<NavLink".length, tagEnd);
    attrs = attrs
      .replace(/\bto=/g, "href=")
      .replace(/\s+activeClassName=(?:"[^"]*"|'[^']*'|\{[^}]*\})/g, "")
      .replace(/\s+activeStyle=\{[^}]*\}/g, "")
      .replace(/\s+(?:exact|end)(?=\s|$|\/)/g, "");
    attrs = rewriteNavLinkClassNameCallbacks(attrs);
    out += source.slice(cursor, m.index) + `<Link${attrs}>`;
    cursor = tagEnd + 1;
    tagRe.lastIndex = cursor;
  }
  return (out + source.slice(cursor)).replace(/<\/NavLink>/g, "</Link>");
}

const ROUTER_COMPAT_SPECIFIERS = new Set(["useNavigate", "useLocation", "useHistory", "Navigate"]);
const NEXT_NAV_DIRECT_SPECIFIERS = new Set(["useParams", "useSearchParams"]);

function rewriteRouterLinks(source, compatImportPath) {
  let out = source;
  let usedCompat = false;
  if (/from\s+["']react-router-dom["']/.test(out)) {
    let rewroteNavLink = false;
    out = out.replace(
      /import\s*\{([^}]+)\}\s*from\s*["']react-router-dom["'];?/g,
      (full, specList) => {
        const parts = specList
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        let hasLink = false;
        let hasNavLink = false;
        const nextNavParts = [];
        const compatParts = [];
        const remainingParts = [];
        for (const p of parts) {
          const baseName = p.split(/\s+as\s+/)[0].trim();
          if (baseName === "Link" && p === "Link") {
            hasLink = true;
          } else if (baseName === "NavLink" && p === "NavLink") {
            hasNavLink = true;
            rewroteNavLink = true;
          } else if (NEXT_NAV_DIRECT_SPECIFIERS.has(baseName)) {
            nextNavParts.push(p);
          } else if (ROUTER_COMPAT_SPECIFIERS.has(baseName)) {
            compatParts.push(p);
          } else {
            remainingParts.push(p);
          }
        }
        if (!hasLink && !hasNavLink && nextNavParts.length === 0 && compatParts.length === 0) {
          return full;
        }
        const lines = [];
        if (hasLink || hasNavLink) lines.push('import Link from "next/link";');
        if (nextNavParts.length > 0) {
          lines.push(`import { ${nextNavParts.join(", ")} } from "next/navigation";`);
        }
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
    if (rewroteNavLink) {
      out = rewriteNavLinkTags(out);
    }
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
    const viewsDirMatch = /\.set\(\s*["']views["']\s*,\s*[^"']*["']([^"']+)["']/.exec(original);
    const customViewsDir = viewsDirMatch?.[1];
    const ssrRegex =
      /\.(?:get|all)\(\s*["']([^"']+)["'][\s\S]{0,400}?res\.render\(\s*["']([^"']+)["'](?:\s*,\s*(\{[^}]{0,400}\}))?/g;
    for (const m of original.matchAll(ssrRegex)) {
      const routePath = m[1];
      const template = m[2];
      const localsRaw = m[3] ?? "";
      if (routePath && template && !routePath.includes("*")) {
        discoveredSsrRoutes.push({ routePath, template, customViewsDir, localsRaw });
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

if (needsRouterCompat) {
  const compatTarget = join(projectRoot, compatFileRel);
  const compatCode = isTs
    ? `"use client";\n\nimport { useEffect } from "react";\nimport { usePathname, useRouter, useSearchParams } from "next/navigation";\n\nexport function useNavigate() {\n  const router = useRouter();\n  return (to: string | number, options?: { replace?: boolean }) => {\n    if (typeof to === "number") {\n      if (to < 0) router.back();\n      else router.forward();\n      return;\n    }\n    if (options?.replace) router.replace(to);\n    else router.push(to);\n  };\n}\n\nexport function useHistory() {\n  const router = useRouter();\n  return {\n    push: (to: string) => router.push(to),\n    replace: (to: string) => router.replace(to),\n    goBack: () => router.back(),\n    goForward: () => router.forward(),\n  };\n}\n\nexport function useLocation() {\n  const pathname = usePathname() || "/";\n  const searchParams = useSearchParams();\n  const qs = searchParams?.toString();\n  return {\n    pathname,\n    search: qs ? \`?\${qs}\` : "",\n    hash: typeof window !== "undefined" ? window.location.hash : "",\n    state: null,\n    key: "default",\n  };\n}\n\nexport function Navigate({ to, replace }: { to: string; replace?: boolean }) {\n  const router = useRouter();\n  useEffect(() => {\n    if (replace) router.replace(to);\n    else router.push(to);\n  }, [router, to, replace]);\n  return null;\n}\n`
    : `"use client";\n\nimport { useEffect } from "react";\nimport { usePathname, useRouter, useSearchParams } from "next/navigation";\n\nexport function useNavigate() {\n  const router = useRouter();\n  return (to, options) => {\n    if (typeof to === "number") {\n      if (to < 0) router.back();\n      else router.forward();\n      return;\n    }\n    if (options?.replace) router.replace(to);\n    else router.push(to);\n  };\n}\n\nexport function useHistory() {\n  const router = useRouter();\n  return {\n    push: (to) => router.push(to),\n    replace: (to) => router.replace(to),\n    goBack: () => router.back(),\n    goForward: () => router.forward(),\n  };\n}\n\nexport function useLocation() {\n  const pathname = usePathname() || "/";\n  const searchParams = useSearchParams();\n  const qs = searchParams?.toString();\n  return {\n    pathname,\n    search: qs ? \`?\${qs}\` : "",\n    hash: typeof window !== "undefined" ? window.location.hash : "",\n    state: null,\n    key: "default",\n  };\n}\n\nexport function Navigate({ to, replace }) {\n  const router = useRouter();\n  useEffect(() => {\n    if (replace) router.replace(to);\n    else router.push(to);\n  }, [router, to, replace]);\n  return null;\n}\n`;
  await mkdir(join(projectRoot, "app"), { recursive: true });
  await writeFile(compatTarget, compatCode, "utf8");
}

const dynamicSlugByParent = new Map();
const sortedRoutes = [...discoveredRoutes].sort((a, b) => {
  const aWild = a.routePath.includes("*") || a.routePath.includes("?") ? 1 : 0;
  const bWild = b.routePath.includes("*") || b.routePath.includes("?") ? 1 : 0;
  return aWild - bWild;
});

async function resolveModuleFile(absBase) {
  const stripped = absBase.replace(/\.(tsx|jsx|ts|js)$/, "");
  const candidates = [
    absBase,
    `${stripped}.tsx`,
    `${stripped}.ts`,
    `${stripped}.jsx`,
    `${stripped}.js`,
    join(stripped, "index.tsx"),
    join(stripped, "index.ts"),
    join(stripped, "index.jsx"),
    join(stripped, "index.js"),
  ];
  for (const c of candidates) {
    if (await exists(c)) return c;
  }
  return undefined;
}

function extractStaticHelmetMetadata(source) {
  const helmetMatch = /<Helmet\b[^>]*>([\s\S]*?)<\/Helmet>/i.exec(source);
  if (!helmetMatch?.[1]) return undefined;
  const inner = helmetMatch[1];
  const meta = {};
  const titleMatch = /<title\b[^>]*>([^<{]+)<\/title>/i.exec(inner);
  if (titleMatch?.[1]?.trim()) {
    meta.title = titleMatch[1].trim();
  }
  const descMatch =
    /<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["']([^"'{]+)["'][^>]*>/i.exec(inner) ||
    /<meta\b[^>]*\bcontent=["']([^"'{]+)["'][^>]*\bname=["']description["'][^>]*>/i.exec(inner);
  if (descMatch?.[1]?.trim()) {
    meta.description = descMatch[1].trim();
  }
  const canonMatch =
    /<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"'{]+)["'][^>]*>/i.exec(inner) ||
    /<link\b[^>]*\bhref=["']([^"'{]+)["'][^>]*\brel=["']canonical["'][^>]*>/i.exec(inner);
  if (canonMatch?.[1]?.trim()) {
    meta.alternates = { canonical: canonMatch[1].trim() };
  }
  return Object.keys(meta).length > 0 ? meta : undefined;
}

const BROWSER_ONLY_IMPORT_RE =
  /from\s+["'](?:draft-js|react-quill|react-rte|react-ace|brace|monaco-editor)["']/;

function needsSsrFalseDynamic(source) {
  if (!source) return false;
  if (BROWSER_ONLY_IMPORT_RE.test(source)) return true;
  let braceDepth = 0;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("/*") || line.startsWith("*")) continue;
    if (
      braceDepth === 0 &&
      !/typeof\s+(?:window|document|localStorage|sessionStorage|navigator)\b/.test(line) &&
      /\b(?:window|document|localStorage|sessionStorage)\./.test(line)
    ) {
      return true;
    }
    for (const ch of line) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    }
  }
  return false;
}

for (const route of sortedRoutes) {
  try {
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
  let relFromPage = relative(targetDir, absTargetModule)
    .replace(/\\/g, "/")
    .replace(/\.(?:js|jsx|ts|tsx)$/, "");
  if (!relFromPage.startsWith(".")) relFromPage = `./${relFromPage}`;

  const resolvedTargetFile = await resolveModuleFile(absTargetModule);
  const targetSource = resolvedTargetFile ? await readFile(resolvedTargetFile, "utf8") : undefined;
  const helmetMeta = targetSource ? extractStaticHelmetMetadata(targetSource) : undefined;
  const useClientDynamic = needsSsrFalseDynamic(targetSource);

  async function checkTransitiveSuspense(absFile, depth = 0, visited = new Set()) {
    if (!absFile || depth > 3 || visited.has(absFile)) return false;
    visited.add(absFile);
    let src;
    try {
      src = await readFile(absFile, "utf8");
    } catch {
      return false;
    }
    if (/\b(?:useSearchParams|useLocation)\s*\(/.test(src)) return true;
    const imps = parseImports(src);
    for (const { spec } of imps.values()) {
      if (!spec.startsWith(".")) continue;
      const childPath = await resolveModuleFile(resolve(dirname(absFile), spec));
      if (childPath && (await checkTransitiveSuspense(childPath, depth + 1, visited))) {
        return true;
      }
    }
    return false;
  }

  const needsSuspense = await checkTransitiveSuspense(resolvedTargetFile);
  const compImport = imp.isDefault
    ? `import ${route.compName} from "${relFromPage}";`
    : `import { ${route.compName} } from "${relFromPage}";`;
  const metaTypeImport = isTs && helmetMeta ? `import type { Metadata } from "next";\n` : "";
  const metaTypeAnn = isTs ? ": Metadata" : "";
  const metaBlock = helmetMeta
    ? `\nexport const metadata${metaTypeAnn} = ${JSON.stringify(helmetMeta, null, 2)};\n`
    : "";
  const dynamicSegMatches = [...subDir.matchAll(/(\[\[?\.\.\.|\[)([A-Za-z0-9_]+)\]?\]/g)];
  let pagePropsBlock = "";
  let pageSig = "export default function Page()";
  if (isTs && dynamicSegMatches.length > 0) {
    const paramFields = dynamicSegMatches
      .map((m) => {
        const raw = m[0];
        const seg = m[2];
        if (!seg) return null;
        if (raw.startsWith("[[...")) return `    ${seg}?: string[];`;
        if (raw.startsWith("[...")) return `    ${seg}: string[];`;
        if (raw.startsWith("[")) return `    ${seg}: string;`;
        return null;
      })
      .filter(Boolean)
      .join("\n");
    if (paramFields) {
      pagePropsBlock = `\ninterface PageProps {\n  params: Promise<{\n${paramFields}\n  }>;\n  searchParams: Promise<Record<string, string | string[] | undefined>>;\n}\n`;
      pageSig = "export default async function Page(_props: PageProps)";
    }
  }

  await mkdir(targetDir, { recursive: true });
  if (useClientDynamic) {
    const clientWrapperFile = join(targetDir, `_client.${pageExt}`);
    const dynamicLoader = imp.isDefault
      ? `const ${route.compName} = dynamic(() => import("${relFromPage}"), { ssr: false });`
      : `const ${route.compName} = dynamic(() => import("${relFromPage}").then((m) => m.${route.compName}), { ssr: false });`;
    await writeFile(
      clientWrapperFile,
      `"use client";\n\nimport dynamic from "next/dynamic";\n\n${dynamicLoader}\n\nexport default function ClientWrapper() {\n  return <${route.compName} />;\n}\n`,
      "utf8",
    );
    const suspenseImport = needsSuspense ? 'import { Suspense } from "react";\n' : "";
    const bodyJsx = needsSuspense
      ? `<Suspense fallback={null}>\n      <ClientWrapper />\n    </Suspense>`
      : "<ClientWrapper />";
    await writeFile(
      targetFile,
      `${metaTypeImport}${suspenseImport}import ClientWrapper from "./_client";\n${metaBlock}${pagePropsBlock}\n${pageSig} {\n  return ${bodyJsx};\n}\n`,
      "utf8",
    );
  } else {
    const suspenseImport = needsSuspense ? 'import { Suspense } from "react";\n' : "";
    const bodyJsx = needsSuspense
      ? `<Suspense fallback={null}>\n      <${route.compName} />\n    </Suspense>`
      : `<${route.compName} />`;
    await writeFile(
      targetFile,
      `${metaTypeImport}${suspenseImport}${compImport}\n${metaBlock}${pagePropsBlock}\n${pageSig} {\n  return ${bodyJsx};\n}\n`,
      "utf8",
    );
  }
  } catch {
    // Skip individual route errors so remaining pages and boundaries still generate
  }
}

function parseSimpleLocals(localsRaw) {
  const locals = new Map();
  if (!localsRaw) return locals;
  for (const m of localsRaw.matchAll(/([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*["']([^"']*)["']/g)) {
    if (m[1]) locals.set(m[1], m[2] ?? "");
  }
  return locals;
}

function inlineStyleToJsx(styleStr) {
  const entries = [];
  for (const decl of styleStr.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const rawProp = decl.slice(0, idx).trim();
    const rawVal = decl.slice(idx + 1).trim();
    if (!rawProp || !rawVal) continue;
    const camelProp = rawProp.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    entries.push(`${JSON.stringify(camelProp)}: ${JSON.stringify(rawVal)}`);
  }
  return entries.length > 0 ? `style={{ ${entries.join(", ")} }}` : "";
}

function isBalancedJsx(jsxBody) {
  // Reject raw { or } that could break JSX (allow only our style={{...}} and {/* ejs: ... */} markers)
  const withoutSafeBraces = jsxBody
    .replace(/style=\{\{[^}]*\}\}/g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\s*""\}/g, "");
  if (/[{}]/.test(withoutSafeBraces)) return false;

  // Reject unquoted HTML attributes (e.g. width=100) which are invalid in JSX
  if (/<[A-Za-z][^>]*\s[A-Za-z_:-]+=(?!["'{])[^\s>]+/.test(jsxBody)) return false;

  // Reject XML/SVG namespace attributes (e.g. xmlns:xlink, xml:space, xlink:href) which React JSX rejects
  if (/<[A-Za-z][^>]*\s[A-Za-z_][A-Za-z0-9_-]*:[A-Za-z0-9_-]+=/.test(jsxBody)) return false;

  const stack = [];
  const tagRegex = /<\/?([A-Za-z][A-Za-z0-9-]*)([^>]*?)\/?>/g;
  for (const m of jsxBody.matchAll(tagRegex)) {
    const raw = m[0];
    const tagName = m[1].toLowerCase();
    if (raw.startsWith("</")) {
      if (stack.length === 0 || stack[stack.length - 1] !== tagName) {
        return false;
      }
      stack.pop();
    } else if (!raw.endsWith("/>")) {
      stack.push(tagName);
    }
  }
  return stack.length === 0;
}

function convertEjsToServerComponent(ejsSource, routePath, templateName, locals) {
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(ejsSource);
  const rawTitle = titleMatch?.[1]?.replace(/<%[\s\S]*?%>/g, "").trim();
  const descMatch = /<meta\s+name=["']description["']\s+content=["']([^"']*)["']/i.exec(ejsSource);
  const rawDesc = descMatch?.[1]?.replace(/<%[\s\S]*?%>/g, "").trim();

  let body = ejsSource;
  const mainMatch = /<main\b[^>]*>[\s\S]*?<\/main>/i.exec(body);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(body);
  if (mainMatch) {
    body = mainMatch[0];
  } else if (bodyMatch?.[1]) {
    body = bodyMatch[1];
  }

  // Strip scripts, styles, HTML comments, doctype/head wrappers
  body = body
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  // Replace EJS output tags with known string locals or empty string BEFORE stripping <link> tags (%> contains >)
  body = body
    .replace(/<%[-=]\s*([\s\S]*?)\s*%>/g, (_, expr) => {
      const trimmed = expr.trim();
      return locals.has(trimmed) ? locals.get(trimmed) : "";
    })
    .replace(/<%[\s\S]*?%>/g, "")
    .replace(/<link\b[^>]*>/gi, "");

  const cleanHtml = body.trim();

  // Convert HTML attributes & void tags to valid JSX
  body = body
    .replace(/\bclass=/g, "className=")
    .replace(/\bfor=/g, "htmlFor=")
    .replace(/\btabindex=/gi, "tabIndex=")
    .replace(/\bcolspan=/gi, "colSpan=")
    .replace(/\browspan=/gi, "rowSpan=")
    .replace(/\bxmlns:xlink=/gi, "xmlnsXlink=")
    .replace(/\bxlink:href=/gi, "xlinkHref=")
    .replace(/\bxml:space=/gi, "xmlSpace=")
    .replace(/\bstyle="([^"]*)"/gi, (_, s) => inlineStyleToJsx(s))
    .replace(/\bstyle='([^']*)'/gi, (_, s) => inlineStyleToJsx(s))
    .replace(
      /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b([^>]*?)(?<!\/)>/gi,
      "<$1$2 />",
    )
    .trim();

  if (!body) {
    body = `<main><h1>${routePath}</h1></main>`;
  } else if (!isBalancedJsx(body)) {
    body = `<main dangerouslySetInnerHTML={{ __html: ${JSON.stringify(cleanHtml)} }} />`;
  } else if (!/^<(?:main|div|section|article|header|footer)\b/i.test(body)) {
    body = `<main>\n${body}\n</main>`;
  } else {
    body = `<>\n${body}\n</>`;
  }

  const metaFields = [];
  if (rawTitle) metaFields.push(`  title: ${JSON.stringify(rawTitle)},`);
  if (rawDesc) metaFields.push(`  description: ${JSON.stringify(rawDesc)},`);
  const metaBlock =
    metaFields.length > 0 ? `\nexport const metadata = {\n${metaFields.join("\n")}\n};\n` : "";

  return `// Server Component migrated from Express/EJS template "${templateName}" (${routePath})${metaBlock}\nexport default function SsrRoutePage() {\n  return (\n    ${body}\n  );\n}\n`;
}

async function resolveEjsTemplate(projectRoot, templateName, customViewsDir) {
  const tplRel = templateName.endsWith(".ejs") ? templateName : `${templateName}.ejs`;
  const candidates = [
    ...(customViewsDir ? [join(projectRoot, customViewsDir, tplRel)] : []),
    join(projectRoot, "views", tplRel),
    join(projectRoot, "template", tplRel),
    join(projectRoot, "templates", tplRel),
    join(projectRoot, "src", "views", tplRel),
    join(projectRoot, tplRel),
  ];
  for (const cand of candidates) {
    if (await exists(cand)) {
      return await readFile(cand, "utf8");
    }
  }
  return undefined;
}

// Convert Express/EJS SSR routes into Next.js Server Components
for (const ssr of discoveredSsrRoutes) {
  const subDir = routePathToAppDir(ssr.routePath, dynamicSlugByParent);
  if (subDir === null) continue;
  const targetDir = subDir ? join(projectRoot, "app", subDir) : join(projectRoot, "app");
  if ((await exists(join(targetDir, "page.tsx"))) || (await exists(join(targetDir, "page.jsx")))) {
    continue;
  }
  await mkdir(targetDir, { recursive: true });
  const ejsSource = await resolveEjsTemplate(projectRoot, ssr.template, ssr.customViewsDir);
  const locals = parseSimpleLocals(ssr.localsRaw);
  const pageCode = ejsSource
    ? convertEjsToServerComponent(ejsSource, ssr.routePath, ssr.template, locals)
    : `// Server Component stub migrated from Express SSR template "${ssr.template}"\nexport default function SsrRoutePage() {\n  return (\n    <main>\n      <h1>Migrated SSR Route (${ssr.routePath})</h1>\n      <p>Convert EJS template "${ssr.template}" into this Next.js Server Component.</p>\n    </main>\n  );\n}\n`;
  await writeFile(join(targetDir, `page.${pageExt}`), pageCode, "utf8");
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
        let relFromApp = relative(join(projectRoot, "app"), absTarget)
          .replace(/\\/g, "/")
          .replace(/\.(tsx|jsx|ts|js)$/, "");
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
        await mkdir(join(projectRoot, "app"), { recursive: true });
        await writeFile(
          join(projectRoot, "app", `page.${pageExt}`),
          `import RootEntry from "${importPath}";\n\nexport default function HomePage() {\n  return <RootEntry />;\n}\n`,
          "utf8",
        );
        rootCreated = true;
      }
      if (rootCreated) break;
    }
  }
}

// Scaffold Next.js middleware stub if auth guards/redirects or protected routes are detected
const detectedGuards = [];
let detectedLoginRoute = "/login";
let detectedCookieName = "";
const marketingPublicPrefixes = [];
let planHasProtectedRoutes = false;

const planJsonPath = join(projectRoot, ".newleaf", "plan.json");
if (await exists(planJsonPath)) {
  try {
    const planData = JSON.parse(await readFile(planJsonPath, "utf8"));
    const am = planData?.migrationBreakages?.authAndMiddleware;
    if (am) {
      if (Array.isArray(am.protectedRoutes) && am.protectedRoutes.length > 0) {
        planHasProtectedRoutes = true;
      }
      if (Array.isArray(am.loginRedirects) && am.loginRedirects[0]?.startsWith("/")) {
        detectedLoginRoute = am.loginRedirects[0];
      }
      if (Array.isArray(am.authStorageKeys) && am.authStorageKeys.length > 0) {
        detectedCookieName = am.authStorageKeys[0];
      }
    }
    const groups = planData?.migrationBreakages?.routeGroups;
    if (Array.isArray(groups)) {
      const mkt = groups.find((g) => g.group === "(marketing)");
      if (mkt && Array.isArray(mkt.routes)) {
        for (const r of mkt.routes) {
          if (typeof r === "string" && r.startsWith("/") && r !== "/" && !r.includes(":")) {
            marketingPublicPrefixes.push(r.replace(/\/\*$/, ""));
          }
        }
      }
    }
  } catch {
    // Ignore invalid plan.json
  }
}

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

// Check if any non-entrypoint file still needs BrowserRouter / react-router-dom; if not, strip BrowserRouter from app/providers.*
const rootRouterFiles = new Set(
  [
    ...discoveredRoutes.map((r) => relative(projectRoot, r.sourceFile).replace(/\\/g, "/")),
    "src/App.tsx",
    "src/App.jsx",
    "src/App.js",
    "src/client/client.tsx",
    "src/client/client.jsx",
    "src/client/client.js",
  ].filter(Boolean),
);
let remainingRouterFiles = 0;
for (const file of files) {
  const rel = relative(projectRoot, file).replace(/\\/g, "/");
  if (rel.startsWith("app/") || rootRouterFiles.has(rel)) continue;
  const src = await readFile(file, "utf8");
  if (/from\s+["']react-router-dom["']/.test(src)) {
    remainingRouterFiles += 1;
  }
}
if (remainingRouterFiles === 0) {
  for (const provName of ["providers.tsx", "providers.jsx"]) {
    const provPath = join(projectRoot, "app", provName);
    if (!(await exists(provPath))) continue;
    let provSrc = await readFile(provPath, "utf8");
    if (provSrc.includes("BrowserRouter")) {
      provSrc = provSrc
        .replace(/import\s*\{\s*useEffect,\s*useState\s*\}\s*from\s*["']react["'];?\n?/g, "")
        .replace(/import\s*\{\s*BrowserRouter\s*\}\s*from\s*["']react-router-dom["'];?\n?/g, "")
        .replace(/  const \[mounted, setMounted\] = useState\(false\);\n  useEffect\(\(\) => \{\n    setMounted\(true\);\n  \}, \[\]\);\n/g, "")
        .replace(/return\s+\{mounted \? <BrowserRouter>\{children\}<\/BrowserRouter> : (?:null|children)\}/g, "return <>{children}</>")
        .replace(/return\s+\(mounted \? <BrowserRouter>\{children\}<\/BrowserRouter> : (?:null|children)\)/g, "return <>{children}</>")
        .replace(/\{mounted \? <BrowserRouter>\{children\}<\/BrowserRouter> : (?:null|children)\}/g, "{children}")
        .replace(/\(mounted \? <BrowserRouter>\{children\}<\/BrowserRouter> : (?:null|children)\)/g, "{children}");
      await writeFile(provPath, provSrc, "utf8");
    }
  }
}
if ((detectedGuards.length > 0 || planHasProtectedRoutes) && !(await exists(mwTs)) && !(await exists(mwJs))) {
  const mwExt = isTs ? "ts" : "js";
  const reqType = isTs ? ": NextRequest" : "";
  const typeImport = isTs ? `import type { NextRequest } from "next/server";\n` : "";
  const cookieHint = detectedCookieName || "connect.sid";
  const publicPrefixes = [
    ...new Set([
      detectedLoginRoute,
      "/signup",
      "/forgot",
      "/resetpassword",
      "/sso",
      "/auth",
      "/api",
      "/_next",
      "/favicon.ico",
      ...marketingPublicPrefixes.slice(0, 100),
    ]),
  ];
  await writeFile(
    join(projectRoot, `middleware.${mwExt}`),
    `import { NextResponse } from "next/server";\n${typeImport}\n// Auth guards detected in: ${detectedGuards.slice(0, 5).join(", ") || "plan.authAndMiddleware"}\nconst LOGIN_ROUTE = ${JSON.stringify(detectedLoginRoute)};\nconst PUBLIC_PREFIXES = ${JSON.stringify(publicPrefixes)};\n\n// To enforce server-side redirects before client bundles load, set AUTH_COOKIE_NAME=${cookieHint} in .env.local\nexport function middleware(request${reqType}) {\n  const cookieName = process.env.AUTH_COOKIE_NAME;\n  if (!cookieName) {\n    return NextResponse.next();\n  }\n  const { pathname } = request.nextUrl;\n  if (pathname === "/" || PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(\`\${prefix}/\`))) {\n    return NextResponse.next();\n  }\n  if (!request.cookies.get(cookieName)?.value) {\n    const loginUrl = request.nextUrl.clone();\n    loginUrl.pathname = LOGIN_ROUTE;\n    loginUrl.searchParams.set("next", pathname);\n    return NextResponse.redirect(loginUrl);\n  }\n  return NextResponse.next();\n}\n\nexport const config = {\n  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],\n};\n`,
    "utf8",
  );
}

// Scaffold app/not-found and app/error boundaries when App Router pages were generated
if (sortedRoutes.length > 0) {
  const appDir = join(projectRoot, "app");
  await mkdir(appDir, { recursive: true });
  if (
    !(await exists(join(appDir, "not-found.tsx"))) &&
    !(await exists(join(appDir, "not-found.jsx")))
  ) {
    await writeFile(
      join(appDir, `not-found.${pageExt}`),
      [
        'import Link from "next/link";',
        "",
        "/** App-wide 404 Not Found boundary. */",
        "export default function NotFound() {",
        "  return (",
        '    <main style={{ padding: "2rem", textAlign: "center" }}>',
        "      <h1>Page Not Found</h1>",
        "      <p>The page you requested could not be found.</p>",
        '      <Link href="/">Return Home</Link>',
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  if (!(await exists(join(appDir, "error.tsx"))) && !(await exists(join(appDir, "error.jsx")))) {
    const errParam = isTs
      ? "{ error, reset }: { error: Error & { digest?: string }; reset: () => void }"
      : "{ error, reset }";
    await writeFile(
      join(appDir, `error.${pageExt}`),
      [
        '"use client";',
        "",
        "/** App-wide client error boundary. */",
        `export default function Error(${errParam}) {`,
        "  return (",
        '    <main style={{ padding: "2rem", textAlign: "center" }}>',
        "      <h1>Something went wrong</h1>",
        '      <p>{error?.message || "An unexpected error occurred."}</p>',
        '      <button type="button" onClick={() => reset()}>Try again</button>',
        "    </main>",
        "  );",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
  }
}
