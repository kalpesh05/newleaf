import { access, readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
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

export interface TsReadinessSummary {
  fileCounts: {
    js: number;
    jsx: number;
    ts: number;
    tsx: number;
    mjs: number;
    cjs: number;
  };
  cjsFiles: string[];
  propTypesFiles: string[];
  classComponentFiles: string[];
  untypedHookHotspots: { file: string; signals: string[] }[];
  missingTypesPackages: string[];
  windowGlobals: string[];
}

export interface AuthAndMiddlewareSummary {
  protectedRoutes: string[];
  authStorageKeys: string[];
  loginRedirects: string[];
}

export interface ServerAndApiSummary {
  entryFiles: string[];
  proxyTargets: string[];
  expressRoutes: { method: string; path: string; file: string }[];
  htmlTemplateInjections: string[];
}

export interface HtmlScriptsAndHeadSummary {
  htmlFile?: string;
  externalScripts: { src: string; asyncOrDefer: boolean }[];
  inlineScriptCount: number;
  fontLinks: string[];
  metaTagsCount: number;
}

export interface SsrStateRisksSummary {
  storeSingletons: string[];
  topLevelBrowserReads: { file: string; line: number; symbol: string }[];
}

export interface CssAndAssetsSummary {
  nonLayoutGlobalCss: string[];
  webpackTildeImports: { file: string; specifier: string }[];
  requireAssetCalls: { file: string; specifier: string }[];
  rawImgTagFiles: string[];
  pathAliases: string[];
}

export interface MigrationBreakageSummary {
  routeGroups: { group: "(marketing)" | "(auth)" | "(app)"; routes: string[] }[];
  monolithicSplits: {
    file: string;
    lineCount: number;
    kind: "class" | "function" | "module";
    suggestedOutputs: string[];
  }[];
  suspenseRouterFiles: string[];
  navLinkActiveFiles: string[];
  connectHocFiles: string[];
  envKeyRenameNeeded: string[];
  browserOnlyDynamicFiles: string[];
  legacyBundlerPatterns: { file: string; pattern: string }[];
  authAndMiddleware?: AuthAndMiddlewareSummary;
  serverAndApi?: ServerAndApiSummary;
  htmlScriptsAndHead?: HtmlScriptsAndHeadSummary;
  ssrStateRisks?: SsrStateRisksSummary;
  cssAndAssets?: CssAndAssetsSummary;
}

export interface ProjectArchitectureSummary {
  entryPoints: string[];
  ssrRoutes: { path: string; template: string; file: string }[];
  csrRoutes: { path: string; file: string }[];
  authGuards: { kind: string; file: string; detail: string }[];
  clientEnvVars: string[];
  components: ComponentModuleSummary[];
  tsReadiness?: TsReadinessSummary;
  migrationBreakages?: MigrationBreakageSummary;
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
const MONOLITHIC_LINE_THRESHOLD = 300;

const STANDARD_WINDOW_PROPS = new Set([
  "location",
  "history",
  "navigator",
  "document",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "scrollY",
  "scrollX",
  "pageYOffset",
  "pageXOffset",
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
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "fetch",
  "localStorage",
  "sessionStorage",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "matchMedia",
  "getComputedStyle",
  "postMessage",
  "atob",
  "btoa",
  "URL",
  "console",
  "performance",
  "crypto",
  "devicePixelRatio",
  "screen",
  "parent",
  "top",
  "self",
  "frameElement",
  "CustomEvent",
  "Event",
]);

const KNOWN_SDK_GLOBALS = [
  "Gleap",
  "gist",
  "mixpanel",
  "gtag",
  "dataLayer",
  "Intercom",
  "Stripe",
  "FB",
];

const PACKAGE_TO_TYPES: Record<string, string> = {
  react: "@types/react",
  "react-dom": "@types/react-dom",
  lodash: "@types/lodash",
  uuid: "@types/uuid",
  "react-redux": "@types/react-redux",
  express: "@types/express",
  jest: "@types/jest",
  "js-cookie": "@types/js-cookie",
  "crypto-js": "@types/crypto-js",
};

const BROWSER_ONLY_PACKAGES_RE =
  /from\s+["'](?:draft-js|react-quill|react-rte|react-ace|brace|monaco-editor|leaflet|mapbox-gl|xterm|konva)(?:\/[^"']*)?["']|require\(\s*["'](?:draft-js|react-quill|react-rte|react-ace|brace|monaco-editor|leaflet|mapbox-gl|xterm|konva)(?:\/[^"']*)?["']\s*\)/;

function classifyRouteGroup(routePath: string): "(marketing)" | "(auth)" | "(app)" {
  const lower = routePath.toLowerCase();
  if (
    /^\/(?:login|signin|signup|register|forgot|reset|auth|sso|verify|oauth)(?:\/|$)/.test(lower)
  ) {
    return "(auth)";
  }
  if (
    /^\/(?:dashboard|workspace|stack|account|settings|billing|referrals|admin|app|embed|form|views)(?:\/|$)/.test(
      lower,
    )
  ) {
    return "(app)";
  }
  return "(marketing)";
}

function buildMonolithicSplitSuggestion(
  rel: string,
  content: string,
  comp: ComponentModuleSummary,
): {
  file: string;
  lineCount: number;
  kind: "class" | "function" | "module";
  suggestedOutputs: string[];
} {
  const dir = dirname(rel) === "." ? "" : `${dirname(rel)}/`;
  const ext = extname(rel);
  const rawBase = basename(rel, ext);
  const base = rawBase === "index" ? basename(dirname(rel)) || "index" : rawBase;
  const kind: "class" | "function" | "module" = comp.frameworkPatterns.includes("class-component")
    ? "class"
    : comp.hasJsx
      ? "function"
      : "module";

  const outputs = [
    `${dir}${base}.types.ts`,
    `${dir}${base}.constants.ts`,
    `${dir}${base}.utils.ts`,
  ];

  const renderMatches = [...content.matchAll(/\b(_render[A-Z][A-Za-z0-9_]*)\s*\(/g)].map(
    (m) => m[1],
  );
  const uniqueRenders = [...new Set(renderMatches)].slice(0, 4);
  for (const fnName of uniqueRenders) {
    if (fnName) {
      const cleanName = fnName.replace(/^_render/, "");
      outputs.push(`${dir}${cleanName}.tsx`);
    }
  }

  return {
    file: rel,
    lineCount: comp.lineCount,
    kind,
    suggestedOutputs: outputs,
  };
}

async function detectMissingTypesPackages(root: string): Promise<string[]> {
  try {
    const raw = await readFile(join(root, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = pkg.dependencies ?? {};
    const devDeps = pkg.devDependencies ?? {};
    const allDeps = { ...deps, ...devDeps };
    const missing: string[] = [];
    for (const [pkgName, typesPkg] of Object.entries(PACKAGE_TO_TYPES)) {
      if (allDeps[pkgName] && !allDeps[typesPkg]) {
        missing.push(typesPkg);
      }
    }
    if (!allDeps["@types/node"] && (deps.express || deps.next || allDeps.typescript)) {
      missing.push("@types/node");
    }
    return [...new Set(missing)].sort();
  } catch {
    return [];
  }
}

async function detectLegacyEnvKeys(root: string): Promise<string[]> {
  const keys = new Set<string>();
  for (const envFile of [".env", ".env.local"]) {
    try {
      const content = await readFile(join(root, envFile), "utf8");
      for (const line of content.split(/\r?\n/)) {
        const match = /^\s*(?:export\s+)?((?:REACT_APP|VITE)_[A-Z0-9_]+)\s*=/.exec(line);
        if (match?.[1]) keys.add(match[1]);
      }
    } catch {
      // Ignore missing env files
    }
  }
  return [...keys].sort();
}

async function detectHtmlScriptsAndHead(root: string): Promise<HtmlScriptsAndHeadSummary> {
  const candidates = ["public/index.html", "index.html", "views/index.ejs", "src/index.html"];
  for (const candidate of candidates) {
    try {
      const html = await readFile(join(root, candidate), "utf8");
      const externalScripts: { src: string; asyncOrDefer: boolean }[] = [];
      let inlineScriptCount = 0;
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        const attrs = m[1] ?? "";
        const body = (m[2] ?? "").trim();
        const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
        if (srcMatch?.[1]) {
          externalScripts.push({
            src: srcMatch[1],
            asyncOrDefer: /\b(?:async|defer)\b/i.test(attrs),
          });
        } else if (body.length > 0) {
          inlineScriptCount += 1;
        }
      }

      const fontLinks: string[] = [];
      for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
        const attrs = m[1] ?? "";
        const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
        if (
          hrefMatch?.[1] &&
          /fonts\.googleapis|fonts\.gstatic|use\.typekit|font/i.test(hrefMatch[1])
        ) {
          fontLinks.push(hrefMatch[1]);
        }
      }

      const metaTagsCount = [...html.matchAll(/<meta\b[^>]*>/gi)].length;
      return {
        htmlFile: candidate,
        externalScripts,
        inlineScriptCount,
        fontLinks: [...new Set(fontLinks)],
        metaTagsCount,
      };
    } catch {
      // Try next candidate
    }
  }
  return {
    externalScripts: [],
    inlineScriptCount: 0,
    fontLinks: [],
    metaTagsCount: 0,
  };
}

async function detectPathAliases(root: string): Promise<string[]> {
  for (const cfgFile of ["tsconfig.json", "jsconfig.json"]) {
    try {
      const raw = await readFile(join(root, cfgFile), "utf8");
      const parsed = ts.parseConfigFileTextToJson(cfgFile, raw);
      const paths = (
        parsed.config as { compilerOptions?: { paths?: Record<string, unknown> } } | undefined
      )?.compilerOptions?.paths;
      if (paths && typeof paths === "object") {
        return Object.keys(paths).sort();
      }
    } catch {
      // Ignore invalid/missing config
    }
  }
  return [];
}

const BROWSER_GLOBAL_RE = /\b(window|document|localStorage|sessionStorage)\b/;

function findTopLevelBrowserReads(
  rel: string,
  content: string,
): { file: string; line: number; symbol: string }[] {
  if (!BROWSER_GLOBAL_RE.test(content)) return [];
  const sf = ts.createSourceFile(
    rel,
    content,
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith(".tsx") || rel.endsWith(".jsx") || rel.endsWith(".js")
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS,
  );
  const hits: { file: string; line: number; symbol: string }[] = [];
  const seen = new Set<string>();

  function isTypeofBrowserGuard(cond: ts.Expression): boolean {
    const text = cond.getText(sf);
    return /\btypeof\s+(?:window|document|localStorage|sessionStorage)\s*!==?\s*["']undefined["']/.test(
      text,
    );
  }

  function visitTopLevel(node: ts.Node): void {
    // Do not descend into function/class/method/arrow bodies (only module-scope execution)
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node)
    ) {
      return;
    }
    if (ts.isTypeOfExpression(node)) {
      return;
    }
    if (ts.isConditionalExpression(node) && isTypeofBrowserGuard(node.condition)) {
      visitTopLevel(node.whenFalse);
      return;
    }
    if (ts.isIfStatement(node) && isTypeofBrowserGuard(node.expression)) {
      if (node.elseStatement) visitTopLevel(node.elseStatement);
      return;
    }
    if (
      ts.isIdentifier(node) &&
      (node.text === "window" ||
        node.text === "document" ||
        node.text === "localStorage" ||
        node.text === "sessionStorage")
    ) {
      const parent = node.parent;
      // Ignore property name in foo.window / obj.document
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        return;
      }
      if (ts.isPropertyAssignment(parent) && parent.name === node) {
        return;
      }
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const key = `${String(line)}:${node.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({ file: rel, line, symbol: node.text });
      }
      return;
    }
    ts.forEachChild(node, visitTopLevel);
  }

  for (const stmt of sf.statements) {
    visitTopLevel(stmt);
  }
  return hits;
}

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

  const fileCounts = { js: 0, jsx: 0, ts: 0, tsx: 0, mjs: 0, cjs: 0 };
  const cjsFiles: string[] = [];
  const propTypesFiles: string[] = [];
  const classComponentFiles: string[] = [];
  const untypedHookHotspots: { file: string; signals: string[] }[] = [];
  const windowGlobalsSet = new Set<string>();

  const monolithicSplits: MigrationBreakageSummary["monolithicSplits"] = [];
  const suspenseRouterFiles: string[] = [];
  const navLinkActiveFiles: string[] = [];
  const connectHocFiles: string[] = [];
  const browserOnlyDynamicFiles: string[] = [];
  const legacyBundlerPatterns: { file: string; pattern: string }[] = [];

  const protectedRoutesSet = new Set<string>();
  const authStorageKeysSet = new Set<string>();
  const loginRedirectsSet = new Set<string>();
  const serverEntryFilesSet = new Set<string>();
  const proxyTargetsSet = new Set<string>();
  const expressRoutes: { method: string; path: string; file: string }[] = [];
  const htmlTemplateInjectionsSet = new Set<string>();
  const storeSingletons: string[] = [];
  const topLevelBrowserReads: { file: string; line: number; symbol: string }[] = [];
  const nonLayoutGlobalCss: string[] = [];
  const webpackTildeImports: { file: string; specifier: string }[] = [];
  const requireAssetCalls: { file: string; specifier: string }[] = [];
  const rawImgTagFiles: string[] = [];

  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }

    if (rel.endsWith(".tsx")) fileCounts.tsx += 1;
    else if (rel.endsWith(".ts")) fileCounts.ts += 1;
    else if (rel.endsWith(".jsx")) fileCounts.jsx += 1;
    else if (rel.endsWith(".js")) fileCounts.js += 1;
    else if (rel.endsWith(".mjs")) fileCounts.mjs += 1;
    else if (rel.endsWith(".cjs")) fileCounts.cjs += 1;

    const comp = inspectSourceModule(rel, content);
    components.push(comp);

    if (
      /\brequire\s*\(\s*["'][^"']+["']\s*\)|\bmodule\.exports\b|\bexports\.[A-Za-z0-9_]+\s*=/.test(
        content,
      )
    ) {
      cjsFiles.push(rel);
    }
    if (/\.propTypes\s*=|\bstatic\s+propTypes\s*=|\.defaultProps\s*=/.test(content)) {
      propTypesFiles.push(rel);
    }
    if (comp.frameworkPatterns.includes("class-component")) {
      classComponentFiles.push(rel);
    }

    const hookSignals: string[] = [];
    if (/\buseState\s*\(\s*null\s*\)/.test(content)) hookSignals.push("useState(null)");
    if (/\buseState\s*\(\s*\[\s*\]\s*\)/.test(content)) hookSignals.push("useState([])");
    if (/\buseRef\s*\(\s*null\s*\)/.test(content)) hookSignals.push("useRef(null)");
    if (
      /\bon(?:Click|Change|Submit|KeyDown)\s*=\s*\{\s*\(\s*[a-zA-Z_$][\w$]*\s*\)\s*=>/.test(content)
    ) {
      hookSignals.push("untyped-event-handler");
    }
    if (hookSignals.length > 0 && /\.(?:js|jsx)$/.test(rel)) {
      untypedHookHotspots.push({ file: rel, signals: hookSignals });
    }

    for (const m of content.matchAll(/\bwindow\.([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
      const prop = m[1];
      if (prop && !STANDARD_WINDOW_PROPS.has(prop)) {
        windowGlobalsSet.add(prop);
      }
    }
    for (const sdk of KNOWN_SDK_GLOBALS) {
      if (new RegExp(`\\b${sdk}\\b`).test(content)) {
        windowGlobalsSet.add(sdk);
      }
    }

    if (comp.lineCount >= MONOLITHIC_LINE_THRESHOLD && comp.hasJsx) {
      monolithicSplits.push(buildMonolithicSplitSuggestion(rel, content, comp));
    }

    if (/\b(?:useSearchParams|useLocation)\s*\(/.test(content)) {
      suspenseRouterFiles.push(rel);
    }
    if (/<NavLink\b[^>]*(?:activeClassName|activeStyle|isActive)/.test(content)) {
      navLinkActiveFiles.push(rel);
    }
    if (/\bconnect\s*\(/.test(content) && /react-redux/.test(content)) {
      connectHocFiles.push(rel);
    }
    if (BROWSER_ONLY_PACKAGES_RE.test(content)) {
      browserOnlyDynamicFiles.push(rel);
    }
    if (/\brequire\.context\s*\(/.test(content)) {
      legacyBundlerPatterns.push({ file: rel, pattern: "require.context()" });
    }
    if (/\bPUBLIC_URL\b/.test(content)) {
      legacyBundlerPatterns.push({ file: rel, pattern: "PUBLIC_URL" });
    }
    if (/import\s*\{[^}]*\bReactComponent\b[^}]*\}\s*from\s*["'][^"']+\.svg["']/.test(content)) {
      legacyBundlerPatterns.push({ file: rel, pattern: "SVG ReactComponent import" });
    }
    if (/\bimport\.meta\.env\.(?:MODE|DEV|PROD|BASE_URL)\b/.test(content)) {
      legacyBundlerPatterns.push({ file: rel, pattern: "import.meta.env.*" });
    }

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
      for (const pm of content.matchAll(
        /<(?:PrivateRoute|ProtectedRoute|AuthRoute|RequireAuth)\b[^>]*\bpath=["']([^"']+)["']/g,
      )) {
        if (pm[1]) protectedRoutesSet.add(pm[1]);
      }
    }
    const redirectMatch = /<(?:Redirect|Navigate)\b[^>]*\bto=["']([^"']+)["']/.exec(content);
    if (redirectMatch?.[1]) {
      authGuards.push({
        kind: "route-redirect",
        file: rel,
        detail: `Redirects to "${redirectMatch[1]}".`,
      });
      if (/login|signin|auth|dashboard/i.test(redirectMatch[1])) {
        loginRedirectsSet.add(redirectMatch[1]);
      }
    }
    for (const sk of content.matchAll(
      /(?:localStorage|sessionStorage)\.(?:getItem|setItem)\(\s*["']([^"']+)["']\s*[,)]|Cookies\.get\(\s*["']([^"']+)["']\s*\)/g,
    )) {
      const key = sk[1] ?? sk[2];
      if (key && /token|auth|session|jwt|user|sid/i.test(key)) {
        authStorageKeysSet.add(key);
      }
    }

    // Server & API entrypoints / proxies / Express routes
    if (
      rel === "server.js" ||
      rel.startsWith("server/") ||
      /\bexpress\s*\(\s*\)/.test(content) ||
      /\bcreateProxyMiddleware\s*\(/.test(content)
    ) {
      serverEntryFilesSet.add(rel);
      for (const pm of content.matchAll(
        /\b(?:createProxyMiddleware|proxy)\s*\(\s*(?:["']([^"']+)["']\s*,\s*)?\{[\s\S]{0,200}?\btarget\s*:\s*["']([^"']+)["']/g,
      )) {
        const target = pm[2] ?? pm[1];
        if (target) proxyTargetsSet.add(target);
      }
      for (const um of content.matchAll(/\bapp\.use\(\s*["'](\/api[^"']*)["']/g)) {
        if (um[1]) proxyTargetsSet.add(um[1]);
      }
      for (const rm of content.matchAll(
        /\b(?:app|router)\.(get|post|put|delete|patch|all)\(\s*["']([^"']+)["']/g,
      )) {
        const method = rm[1]?.toUpperCase();
        const routePath = rm[2];
        if (method && routePath) {
          expressRoutes.push({ method, path: routePath, file: rel });
        }
      }
      if (/\bres\.render\s*\(/.test(content) || /\bres\.sendFile\s*\(/.test(content)) {
        htmlTemplateInjectionsSet.add(rel);
      }
    }

    // SSR state risks: module-level store singletons & top-level browser global reads
    if (
      /\b(?:createStore|configureStore|persistStore)\s*\(/.test(content) &&
      !/\bfunction\s+makeStore\b|\bconst\s+makeStore\b/.test(content)
    ) {
      storeSingletons.push(rel);
    }
    const topReads = findTopLevelBrowserReads(rel, content);
    if (topReads.length > 0) {
      topLevelBrowserReads.push(...topReads);
    }

    // CSS & asset patterns
    if (!rel.startsWith("app/layout") && !rel.startsWith("pages/_app")) {
      for (const cm of content.matchAll(
        /import\s+(?:[^"']+\s+from\s+)?["']([^"']+\.(?:css|scss|sass|less))["']/g,
      )) {
        const spec = cm[1];
        if (spec && !/\.module\.(?:css|scss|sass|less)$/i.test(spec)) {
          nonLayoutGlobalCss.push(`${rel} -> ${spec}`);
        }
      }
    }
    for (const tm of content.matchAll(
      /(?:import\s+(?:[^"']*\s+from\s+)?|@import\s+)["'](~[^"']+)["']/g,
    )) {
      if (tm[1]) webpackTildeImports.push({ file: rel, specifier: tm[1] });
    }
    for (const am of content.matchAll(
      /\brequire\(\s*["']([^"']+\.(?:png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot))["']\s*\)/gi,
    )) {
      if (am[1]) requireAssetCalls.push({ file: rel, specifier: am[1] });
    }
    if (/<img\b/.test(content) && comp.hasJsx) {
      rawImgTagFiles.push(rel);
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

  const [missingTypesPackages, envKeyRenameNeeded, htmlScriptsAndHead, pathAliases] =
    await Promise.all([
      detectMissingTypesPackages(root),
      detectLegacyEnvKeys(root),
      detectHtmlScriptsAndHead(root),
      detectPathAliases(root),
    ]);

  const groupBuckets: Record<"(marketing)" | "(auth)" | "(app)", Set<string>> = {
    "(marketing)": new Set<string>(),
    "(auth)": new Set<string>(),
    "(app)": new Set<string>(),
  };
  for (const r of [...csrRoutes, ...ssrRoutes]) {
    groupBuckets[classifyRouteGroup(r.path)].add(r.path);
  }
  const routeGroups = (["(marketing)", "(auth)", "(app)"] as const)
    .filter((group) => groupBuckets[group].size > 0)
    .map((group) => ({ group, routes: [...groupBuckets[group]].sort() }));
  for (const appRoute of groupBuckets["(app)"]) {
    protectedRoutesSet.add(appRoute);
  }

  return {
    entryPoints,
    ssrRoutes,
    csrRoutes,
    authGuards,
    clientEnvVars: [...clientEnvSet].sort(),
    components,
    tsReadiness: {
      fileCounts,
      cjsFiles,
      propTypesFiles,
      classComponentFiles,
      untypedHookHotspots,
      missingTypesPackages,
      windowGlobals: [...windowGlobalsSet].sort(),
    },
    migrationBreakages: {
      routeGroups,
      monolithicSplits,
      suspenseRouterFiles,
      navLinkActiveFiles,
      connectHocFiles,
      envKeyRenameNeeded,
      browserOnlyDynamicFiles,
      legacyBundlerPatterns,
      authAndMiddleware: {
        protectedRoutes: [...protectedRoutesSet].sort(),
        authStorageKeys: [...authStorageKeysSet].sort(),
        loginRedirects: [...loginRedirectsSet].sort(),
      },
      serverAndApi: {
        entryFiles: [...serverEntryFilesSet].sort(),
        proxyTargets: [...proxyTargetsSet].sort(),
        expressRoutes,
        htmlTemplateInjections: [...htmlTemplateInjectionsSet].sort(),
      },
      htmlScriptsAndHead,
      ssrStateRisks: {
        storeSingletons: [...new Set(storeSingletons)].sort(),
        topLevelBrowserReads,
      },
      cssAndAssets: {
        nonLayoutGlobalCss: [...new Set(nonLayoutGlobalCss)].sort(),
        webpackTildeImports,
        requireAssetCalls,
        rawImgTagFiles: [...new Set(rawImgTagFiles)].sort(),
        pathAliases,
      },
    },
  };
}
