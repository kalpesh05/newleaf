import { access, readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "public",
  "coverage",
]);

const OVERSIZED_LINE_THRESHOLD = 150;

export interface ComponentModuleSummary {
  file: string;
  lineCount: number;
  hasJsx: boolean;
  componentNames: string[];
  clientSignals: string[];
  dataFetchingSignals: string[];
  frameworkPatterns: string[];
  isOversized: boolean;
  hasMultipleComponents: boolean;
  splitCandidate: boolean;
}

export interface ProjectArchitectureSummary {
  entryPoints: string[];
  ssrRoutes: { path: string; template: string; file: string }[];
  csrRoutes: { path: string; file: string }[];
  authGuards: { kind: string; file: string; detail: string }[];
  clientEnvVars: string[];
  components: ComponentModuleSummary[];
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walkSourceFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkSourceFiles(full)));
    } else if (/\.(js|jsx|ts|tsx|mjs|cjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function containsJsx(node: ts.Node): boolean {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
    return true;
  }
  return Boolean(ts.forEachChild(node, (child) => (containsJsx(child) ? true : undefined)));
}

function inspectSourceModule(rel: string, content: string): ComponentModuleSummary {
  const scriptKind = rel.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : rel.endsWith(".ts")
      ? ts.ScriptKind.TS
      : rel.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(rel, content, ts.ScriptTarget.Latest, true, scriptKind);

  const componentNames: string[] = [];
  const hasJsx = containsJsx(sf);

  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && /^[A-Z]/.test(stmt.name.text)) {
      componentNames.push(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name && /^[A-Z]/.test(stmt.name.text)) {
      componentNames.push(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          /^[A-Z]/.test(decl.name.text) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) ||
            ts.isFunctionExpression(decl.initializer) ||
            ts.isCallExpression(decl.initializer))
        ) {
          componentNames.push(decl.name.text);
        }
      }
    }
  }

  const clientSignals = [
    ...new Set(
      [
        ...content.matchAll(
          /\b(useState|useEffect|useLayoutEffect|useRef|useContext|useReducer|useMemo|useCallback|useTransition|useDeferredValue|createContext|window|document|localStorage|sessionStorage|navigator)\b|\bon(?:Click|Change|Submit|KeyDown|KeyUp|MouseEnter|MouseLeave|Focus|Blur)(?=\s*=\s*\{)/g,
        ),
      ].map((m) => m[1] ?? m[0]),
    ),
  ];

  const dataFetchingSignals: string[] = [];
  if (/\bfetch\s*\(/.test(content)) dataFetchingSignals.push("fetch");
  if (/\baxios\b/.test(content)) dataFetchingSignals.push("axios");
  if (/\buseQuery\b|\buseMutation\b/.test(content)) dataFetchingSignals.push("tanstack-query");
  if (/\buseEffect\b[\s\S]{0,300}\b(?:fetch|axios)\b/.test(content)) {
    dataFetchingSignals.push("useEffect-fetch");
  }
  if (/\bconnect\s*\(/.test(content) || /\buseSelector\b|\buseDispatch\b/.test(content)) {
    dataFetchingSignals.push("redux");
  }

  const frameworkPatterns: string[] = [];
  if (/<img\b/i.test(content)) frameworkPatterns.push("img-tag");
  if (/react-helmet/i.test(content)) frameworkPatterns.push("react-helmet");
  if (/react-router/.test(content)) frameworkPatterns.push("react-router");
  if (/\bforwardRef\b/.test(content)) frameworkPatterns.push("forwardRef");
  if (/styled-components|@emotion\/styled/.test(content)) {
    frameworkPatterns.push("styled-components");
  }
  if (/\b(?:router|app)\.(?:get|post|put|delete|patch|use)\s*\(/.test(content)) {
    frameworkPatterns.push("express-routes");
  }
  if (/extends\s+(?:React\.)?(?:Component|PureComponent)\b/.test(content)) {
    frameworkPatterns.push("class-component");
  }

  const lineCount = content.split(/\r?\n/).length;
  const isOversized = lineCount >= OVERSIZED_LINE_THRESHOLD;
  const hasMultipleComponents = componentNames.length >= 2;
  const splitCandidate =
    (hasJsx && (isOversized || hasMultipleComponents)) ||
    (isOversized && frameworkPatterns.includes("express-routes"));

  return {
    file: rel,
    lineCount,
    hasJsx,
    componentNames,
    clientSignals,
    dataFetchingSignals,
    frameworkPatterns,
    isOversized,
    hasMultipleComponents,
    splitCandidate,
  };
}

/**
 * Inspects entrypoints, SSR vs CSR routes, auth guards/redirects, client env vars,
 * and component/module structure so migration plans reflect the real architecture of the repository.
 */
export async function analyzeProjectArchitecture(
  projectRoot: string,
): Promise<ProjectArchitectureSummary> {
  const root = resolve(projectRoot);
  const entryPoints: string[] = [];
  for (const candidate of [
    "webpack.config.js",
    "webpack.config.mjs",
    "vite.config.ts",
    "vite.config.js",
    "server.js",
    "src/index.tsx",
    "src/index.jsx",
    "src/index.ts",
    "src/index.js",
    "src/client/index.tsx",
    "src/client/index.jsx",
    "src/client/index.js",
    "src/main.tsx",
    "src/main.jsx",
    "src/App.tsx",
    "src/App.jsx",
    "src/App.js",
    "src/client/App.tsx",
    "src/client/App.jsx",
    "src/client/App.js",
  ]) {
    if (await exists(join(root, candidate))) {
      entryPoints.push(candidate);
    }
  }

  const files = (await walkSourceFiles(root)).sort();
  const ssrRoutes: ProjectArchitectureSummary["ssrRoutes"] = [];
  const csrRoutes: ProjectArchitectureSummary["csrRoutes"] = [];
  const authGuards: ProjectArchitectureSummary["authGuards"] = [];
  const clientEnvSet = new Set<string>();
  const components: ComponentModuleSummary[] = [];

  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }

    components.push(inspectSourceModule(rel, content));

    if (rel.startsWith("app/")) continue;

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
        if (m[1]) csrRoutes.push({ path: m[1], file: rel });
      }
      const objCsrRegex = /\{\s*path\s*:\s*["']([^"']+)["']\s*,\s*element\s*:/g;
      for (const m of content.matchAll(objCsrRegex)) {
        if (m[1]) csrRoutes.push({ path: m[1], file: rel });
      }
    }

    const guardMatch = /\b(PrivateRoute|ProtectedRoute|AuthRoute|RequireAuth)\b/.exec(content);
    if (guardMatch?.[1]) {
      authGuards.push({
        kind: guardMatch[1],
        file: rel,
        detail: `Uses ${guardMatch[1]} wrapper for protected navigation.`,
      });
    }
    const redirectMatch = /<(?:Redirect|Navigate)\b[^>]*\bto=["']([^"']+)["']/.exec(content);
    if (redirectMatch?.[1]) {
      authGuards.push({
        kind: "route-redirect",
        file: rel,
        detail: `Redirects to "${redirectMatch[1]}".`,
      });
    }

    if (rel.startsWith("src/") || /\.(jsx|tsx)$/.test(rel) || content.includes("react")) {
      for (const m of content.matchAll(/\bprocess\.env\.([A-Z0-9_]+)\b/g)) {
        const name = m[1];
        if (
          name &&
          name !== "NODE_ENV" &&
          !name.startsWith("NEXT_PUBLIC_") &&
          !name.startsWith("REACT_APP_")
        ) {
          clientEnvSet.add(name);
        }
      }
    }
  }

  return {
    entryPoints,
    ssrRoutes,
    csrRoutes,
    authGuards,
    clientEnvVars: [...clientEnvSet].sort(),
    components,
  };
}
