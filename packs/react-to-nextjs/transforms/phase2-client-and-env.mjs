import { existsSync } from "node:fs";
import { access, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "public",
]);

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

const CLIENT_SIGNALS =
  /\b(?:useState|useEffect|useLayoutEffect|useRef|useContext|useReducer|useMemo|useCallback|useImperativeHandle|useTransition|useDeferredValue|useId|useNavigate|useRouter|usePathname|useSearchParams|useSelector|useDispatch|useHistory|useLocation|useParams|withRouter|BrowserRouter|HashRouter|MemoryRouter|createContext|createRef|connect\(|window\.|document\.|localStorage\.|sessionStorage\.|navigator\.)|extends\s+(?:React\.)?(?:Component|PureComponent)\b|\bon(?:Click|Change|Submit|KeyDown|KeyUp|MouseEnter|MouseLeave|Focus|Blur)=\s*\{/;

function hasFileIgnoreDirective(source) {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:\/\/|\/\*)\s*@migrate-ignore\b/.test(trimmed)) return true;
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      if (/@migrate-ignore\b/.test(trimmed)) return true;
      continue;
    }
    break;
  }
  return false;
}

function fixPreExistingJsxAndImports(source, relPath) {
  let out = source;

  // 1. Deduplicate identical specifiers in `import { ... } from "..."`
  const dedupedImports = out.replace(
    /import\s*\{([^}]+)\}\s*from\s*(["'][^"']+["'];?)/g,
    (full, specList, mod) => {
      const seen = new Set();
      const kept = [];
      let dup = false;
      for (const rawPart of specList.split(",")) {
        const part = rawPart.trim();
        if (!part) continue;
        if (seen.has(part)) {
          dup = true;
        } else {
          seen.add(part);
          kept.push(part);
        }
      }
      return dup ? `import { ${kept.join(", ")} } from ${mod}` : full;
    },
  );
  if (dedupedImports !== out) {
    out = dedupedImports;
    console.log(`[newleaf] Fixed duplicate import specifier in ${relPath}`);
  }

  // 2. Self-close unclosed lowercase HTML void tags in JSX (<img ...>, <br>, <hr>, <input ...>, etc.)
  // Never match PascalCase React components like <Link>, <Input>, <Col>, <Embed> (case-sensitive!)
  // and skip comments, strings, and regex literals like /<p>\s*<br>\s*<\/p>/g
  if (/<(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(?=[\s/>])/.test(out)) {
    let fixedVoid = "";
    let cursor = 0;
    let i = 0;
    let voidFixedCount = 0;
    while (i < out.length) {
      const m = /<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)(?=[\s/>])/g;
      m.lastIndex = i;
      const match = m.exec(out);
      if (!match) break;
      const idx = match.index;
      const lineStart = out.lastIndexOf("\n", idx) + 1;
      const lineBefore = out.slice(lineStart, idx);
      // Skip if inside line comment, string literal, or regex literal on this line
      const singleQuotes = (lineBefore.match(/(?<!\\)'/g) ?? []).length;
      const doubleQuotes = (lineBefore.match(/(?<!\\)"/g) ?? []).length;
      const backticks = (lineBefore.match(/(?<!\\)`/g) ?? []).length;
      const inRegexOrComment =
        /\/\//.test(lineBefore) ||
        /(?:^|[=(:,[!?&|;\s])\/(?![/*])/.test(lineBefore);
      if (singleQuotes % 2 === 1 || doubleQuotes % 2 === 1 || backticks % 2 === 1 || inRegexOrComment) {
        i = idx + match[0].length;
        continue;
      }
      const tagName = match[1].toLowerCase();
      let j = idx + match[0].length;
      let braceDepth = 0;
      let quote = null;
      let foundClose = false;
      while (j < out.length && j - idx < 2000) {
        const ch = out[j];
        if (quote) {
          if (ch === "\\" && j + 1 < out.length) {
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
          foundClose = true;
          const isSelfClosed = out[j - 1] === "/";
          const hasExplicitClose = new RegExp(`^\\s*</${tagName}\\s*>`, "i").test(
            out.slice(j + 1),
          );
          if (!isSelfClosed && !hasExplicitClose) {
            fixedVoid += `${out.slice(cursor, idx)}${out.slice(idx, j)} />`;
            cursor = j + 1;
            voidFixedCount += 1;
          }
          i = j + 1;
          break;
        }
        j += 1;
      }
      if (!foundClose) {
        i = idx + match[0].length;
      }
    }
    if (voidFixedCount > 0) {
      fixedVoid += out.slice(cursor);
      out = fixedVoid;
      console.log(`[newleaf] Fixed unclosed JSX void tag in ${relPath}`);
    }
  }

  // 3. Repair unbraced ternary JSX child ending with `}` before </tag> (e.g. `<p>\n  (a) && ... ? x : ""}\n</p>`)
  const fixedTernary = out.replace(
    /(<[A-Za-z][A-Za-z0-9.]*(?:\s+(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^}]*\})*\}|[^>"'{}])*)?>)([ \t]*\r?\n[ \t]*)(\([^<{}]+\)\s*&&[^<{}]+\?\s*[^<{}]+:\s*[^<{}]+\})([ \t]*\r?\n[ \t]*<\/[A-Za-z][A-Za-z0-9.]*>)/g,
    (full, openTag, ws1, exprWithCloseBrace, closeTag) => {
      console.log(`[newleaf] Fixed unbraced JSX expression in ${relPath}`);
      return `${openTag}${ws1}{${exprWithCloseBrace}${closeTag}`;
    },
  );
  out = fixedTernary;

  // 4. Repair suspect non-ref expressions in ref={...Id / *.id} (prevents React #284 at runtime)
  const fixedRefs = out.replace(
    /\bref=\{([A-Za-z_$][\w$.]*(?:\?\.[A-Za-z_$][\w$]*)*)\}/g,
    (full, expr) => {
      const tail = expr.split(/[.?]+/).pop() || "";
      if (/(?:Id|_id)$|^id$/.test(tail)) {
        console.log(`[newleaf] Replaced suspect non-ref 'ref={${expr}}' with data-ref-id in ${relPath}`);
        return `data-ref-id={${expr}}`;
      }
      return full;
    },
  );
  out = fixedRefs;

  // 5. Strip legacy webpack ~ tilde prefix from CSS/SCSS/LESS imports
  const fixedTildeCss = out.replace(
    /^([ \t]*import\s+(?:[^"'\n]+\s+from\s+)?)(["'])~([^"'\n]+\.(?:css|scss|sass|less))\2/gm,
    (_, prefix, quote, spec) => {
      console.log(`[newleaf] Stripped webpack ~ prefix in ${relPath}: ${spec}`);
      return `${prefix}${quote}${spec}${quote}`;
    },
  );
  out = fixedTildeCss;

  // 6. Convert top-level const x = require("./asset.png|svg|...") to ES import
  const fixedRequireAssets = out.replace(
    /^([ \t]*)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*(["'])(\.[^"'\n]+\.(?:png|jpe?g|gif|svg|webp|ico))\3\s*\);?/gm,
    (_, indent, varName, quote, spec) => {
      if (indent.length > 0) return _;
      console.log(`[newleaf] Converted require(${spec}) to ES import in ${relPath}`);
      return `import ${varName} from ${quote}${spec}${quote};`;
    },
  );
  out = fixedRequireAssets;

  // Annotate untyped React.forwardRef(...) / forwardRef(...) calls so props/ref do not infer as {}/unknown
  out = out.replace(/\b((?:React\.)?forwardRef)\s*\(/g, "$1<any, any>(");

  return out;
}

function transformClientAndEnv(source, relPath = "", externalGlobals = []) {
  if (hasFileIgnoreDirective(source)) return source;
  let out = fixPreExistingJsxAndImports(source, relPath);
  out = out.replace(/process\.env\.REACT_APP_([A-Z0-9_]+)/g, "process.env.NEXT_PUBLIC_$1");
  out = out.replace(/import\.meta\.env\.VITE_([A-Z0-9_]+)/g, "process.env.NEXT_PUBLIC_$1");

  // Guard top-level Object.assign(window|document, ...) so SSR evaluation doesn't throw ReferenceError
  out = out.replace(
    /^([ \t]*)Object\.assign\(\s*(window|document)\s*,/gm,
    '$1typeof $2 !== "undefined" && Object.assign($2,',
  );

  // Guard localStorage/sessionStorage.getItem(...) (including window.localStorage.getItem) for SSR safety
  out = out.replace(
    /(?<!typeof\s+(?:localStorage|sessionStorage)\s*!==\s*["']undefined["']\s*\?\s*)(?<!\.)\b(?:window\.)?(localStorage|sessionStorage)\.getItem\(([^()\n]+)\)/g,
    '(typeof $1 !== "undefined" ? $1.getItem($2) : null)',
  );

  // Guard localStorage/sessionStorage.setItem/removeItem(...) statements for SSR safety
  out = out.replace(
    /^([ \t]*)(?:window\.)?(localStorage|sessionStorage)\.(setItem|removeItem)\(/gm,
    '$1typeof $2 !== "undefined" && $2.$3(',
  );

  // Guard read-only window.location.<prop> expressions at module top-level (skipping assignments)
  out = out.replace(
    /(?<!typeof\s+window\s*!==\s*["']undefined["']\s*\?\s*)\bwindow\.location\.(pathname|href|search|origin|host|hostname|hash)\b(?!\s*=[^=])/g,
    '(typeof window !== "undefined" ? window.location.$1 : "")',
  );

  // Guard window.location.replace/assign/reload(...) calls for SSR safety
  out = out.replace(
    /^([ \t]*)window\.location\.(replace|assign|reload)\(/gm,
    '$1typeof window !== "undefined" && window.location.$2(',
  );

  // Guard Redux DevTools globals for SSR-safe store initialization
  out = out.replace(
    /(?<!typeof\s+window\s*!==\s*["']undefined["']\s*(?:&&|\?)\s*)\bwindow\.(__REDUX_DEVTOOLS_EXTENSION__(?:_COMPOSE__)?)\b/g,
    '(typeof window !== "undefined" ? window.$1 : undefined)',
  );

  // Guard read-only document.cookie and window.innerWidth/innerHeight expressions for SSR safety
  out = out.replace(
    /(?<!typeof\s+document\s*!==\s*["']undefined["']\s*\?\s*)\bdocument\.cookie\b(?!\s*=[^=])/g,
    '(typeof document !== "undefined" ? document.cookie : "")',
  );
  out = out.replace(
    /(?<!typeof\s+window\s*!==\s*["']undefined["']\s*\?\s*)\bwindow\.(innerWidth|innerHeight)\b(?!\s*=[^=])/g,
    '(typeof window !== "undefined" ? window.$1 : 0)',
  );

  // react-joyride v3 uses named { Joyride } export instead of default export
  out = out.replace(
    /import\s+([A-Za-z0-9_]+)\s*,\s*\{([^}]+)\}\s+from\s+["']react-joyride["'];?/g,
    (_, defName, named) =>
      defName === "Joyride"
        ? `import { Joyride, ${named.trim()} } from "react-joyride";`
        : `import { Joyride as ${defName}, ${named.trim()} } from "react-joyride";`,
  );
  out = out.replace(
    /import\s+([A-Za-z0-9_]+)\s+from\s+["']react-joyride["'];?/g,
    (_, defName) =>
      defName === "Joyride"
        ? `import { Joyride } from "react-joyride";`
        : `import { Joyride as ${defName} } from "react-joyride";`,
  );

  // Guard statement-level external browser SDK global calls (discovered via window.<Global> or multi-file undeclared SDK calls)
  for (const g of externalGlobals) {
    if (isIdentDeclaredInFile(out, g)) continue;
    const callRe = new RegExp(`^([ \\t]*)${g}\\.([A-Za-z_$][A-Za-z0-9_$]*)\\(`, "gm");
    out = out.replace(callRe, `$1typeof ${g} !== "undefined" && ${g}.$2(`);
  }

  // Migrate legacy UNSAFE_componentWillMount / componentWillMount -> componentDidMount when safe (no existing componentDidMount)
  if (
    /\b(?:UNSAFE_)?componentWillMount\s*\(\s*\)\s*\{/.test(out) &&
    !/\bcomponentDidMount\s*\(/.test(out)
  ) {
    out = out.replace(
      /^([ \t]*)(?:UNSAFE_)?componentWillMount\s*\(\s*\)\s*\{/gm,
      "$1componentDidMount() {",
    );
  }

  // Migrate deprecated componentWillReceiveProps -> UNSAFE_componentWillReceiveProps (avoids react/no-deprecated ESLint error)
  if (/\bcomponentWillReceiveProps\s*\(/.test(out) && !/\bUNSAFE_componentWillReceiveProps\b/.test(out)) {
    out = out.replace(
      /^([ \t]*)componentWillReceiveProps\s*\(/gm,
      "$1UNSAFE_componentWillReceiveProps(",
    );
  }

  // Migrate legacy string refs (ref="name" / this.refs.name) in class components for React 18/19 compatibility
  if (
    /\bextends\s+(?:React\.)?(?:Component|PureComponent)\b/.test(out) &&
    (/\bref=["'][A-Za-z_$][A-Za-z0-9_$]*["']/.test(out) || /\bthis\.refs\b/.test(out))
  ) {
    out = out.replace(
      /\bref=["']([A-Za-z_$][A-Za-z0-9_$]*)["']/g,
      "ref={(el) => { if (!this._nlRefs) this._nlRefs = {}; this._nlRefs.$1 = el; }}",
    );
    out = out.replace(/\bthis\.refs\b/g, "(this._nlRefs || {})");
  }

  const hasUseClient = /^\s*["']use client["'];?/m.test(out);
  if (!hasUseClient && CLIENT_SIGNALS.test(out)) {
    out = `"use client";\n\n${out}`;
  }

  // Annotate untyped React.forwardRef(...) / forwardRef(...) calls so props/ref do not infer as {}/unknown
  out = out.replace(/\b((?:React\.)?forwardRef)\s*\(/g, "$1<any, any>(");

  return out;
}

const STANDARD_WINDOW_PROPS = new Set([
  "location",
  "history",
  "navigator",
  "document",
  "console",
  "localStorage",
  "sessionStorage",
  "crypto",
  "performance",
  "screen",
  "parent",
  "top",
  "self",
  "opener",
  "frames",
  "innerWidth",
  "innerHeight",
  "outerWidth",
  "outerHeight",
  "scrollX",
  "scrollY",
  "pageXOffset",
  "pageYOffset",
  "devicePixelRatio",
  "matchMedia",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "addEventListener",
  "removeEventListener",
  "dispatchEvent",
  "postMessage",
  "open",
  "close",
  "alert",
  "confirm",
  "prompt",
  "atob",
  "btoa",
  "fetch",
  "URL",
  "Image",
  "Audio",
  "Event",
  "CustomEvent",
  "scrollTo",
  "scrollBy",
  "print",
  "focus",
  "blur",
  "getSelection",
  "React",
  "ReactDOM",
  "__NEXT_DATA__",
  "__REDUX_DEVTOOLS_EXTENSION__",
  "__REDUX_DEVTOOLS_EXTENSION_COMPOSE__",
]);

const STANDARD_JS_GLOBALS_AND_KEYWORDS = new Set([
  ...STANDARD_WINDOW_PROPS,
  "window",
  "Math",
  "JSON",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Date",
  "RegExp",
  "Error",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Symbol",
  "Proxy",
  "Reflect",
  "Intl",
  "Buffer",
  "process",
  "module",
  "exports",
  "require",
  "global",
  "globalThis",
  "this",
  "super",
  "arguments",
  "return",
  "await",
  "throw",
  "new",
  "typeof",
  "void",
  "delete",
  "else",
  "case",
  "default",
  "URLSearchParams",
  "FormData",
  "Blob",
  "File",
  "FileReader",
  "Headers",
  "Request",
  "Response",
  "WebSocket",
  "XMLHttpRequest",
  "MutationObserver",
  "IntersectionObserver",
  "ResizeObserver",
]);

function isIdentDeclaredInFile(content, ident) {
  const declRe = new RegExp(
    `\\b(?:import\\b[^;\\n]*\\b${ident}\\b|(?:const|let|var|function|class)\\s+${ident}\\b)|[({,]\\s*(?:\\.\\.\\.)?${ident}\\s*(?:[,):=]|$)|\\b${ident}\\s*=>`,
  );
  return declRe.test(content);
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
const fileContents = await Promise.all(files.map((f) => readFile(f, "utf8")));
const externalGlobalsSet = new Set();
const undeclaredCallFiles = new Map();
for (let idx = 0; idx < fileContents.length; idx++) {
  const content = fileContents[idx];
  for (const m of content.matchAll(/\bwindow\.([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
    const name = m[1];
    if (name && !STANDARD_WINDOW_PROPS.has(name)) {
      externalGlobalsSet.add(name);
    }
  }
  const seenInFile = new Set();
  for (const m of content.matchAll(/^([ \t]*)([A-Za-z_$][A-Za-z0-9_$]*)\.[A-Za-z_$][A-Za-z0-9_$]*\(/gm)) {
    const name = m[2];
    if (!name || STANDARD_JS_GLOBALS_AND_KEYWORDS.has(name) || seenInFile.has(name)) continue;
    seenInFile.add(name);
    if (!isIdentDeclaredInFile(content, name)) {
      undeclaredCallFiles.set(name, (undeclaredCallFiles.get(name) ?? 0) + 1);
    }
  }
}
for (const [name, count] of undeclaredCallFiles) {
  if (count >= 2) {
    externalGlobalsSet.add(name);
  }
}
const externalGlobals = [...externalGlobalsSet];

const useTs = process.env.NEWLEAF_TS === "1";

const PROP_TYPE_MAP = new Map([
  ["string", "string"],
  ["number", "number"],
  ["bool", "boolean"],
  ["func", "(...args: unknown[]) => unknown"],
  ["array", "unknown[]"],
  ["object", "Record<string, unknown>"],
  ["node", "React.ReactNode"],
  ["element", "React.ReactElement"],
  ["any", "unknown"],
]);

function propTypeExprToTs(expr, sf) {
  let required = false;
  let target = expr;
  if (ts.isPropertyAccessExpression(target) && target.name.text === "isRequired") {
    required = true;
    target = target.expression;
  }
  let tsType = "unknown";
  if (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "PropTypes"
  ) {
    tsType = PROP_TYPE_MAP.get(target.name.text) ?? "unknown";
  } else if (ts.isCallExpression(target)) {
    const callee = target.expression.getText(sf);
    const arg0 = target.arguments[0];
    if (callee.endsWith(".arrayOf") && arg0) {
      const inner = propTypeExprToTs(arg0, sf).tsType;
      tsType = inner.includes("|") || inner.includes("=>") ? `Array<${inner}>` : `${inner}[]`;
    } else if ((callee.endsWith(".shape") || callee.endsWith(".exact")) && arg0 && ts.isObjectLiteralExpression(arg0)) {
      const fields = [];
      for (const p of arg0.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          const inner = propTypeExprToTs(p.initializer, sf);
          fields.push(`${p.name.text}${inner.required ? "" : "?"}: ${inner.tsType}`);
        }
      }
      tsType = fields.length > 0 ? `{ ${fields.join("; ")} }` : "Record<string, unknown>";
    } else if (callee.endsWith(".oneOf") && arg0 && ts.isArrayLiteralExpression(arg0)) {
      const lits = arg0.elements
        .map((el) => (ts.isStringLiteral(el) || ts.isNumericLiteral(el) ? el.getText(sf) : null))
        .filter(Boolean);
      tsType = lits.length > 0 ? lits.join(" | ") : "unknown";
    } else if (callee.endsWith(".oneOfType") && arg0 && ts.isArrayLiteralExpression(arg0)) {
      const union = arg0.elements.map((el) => propTypeExprToTs(el, sf).tsType);
      tsType = union.length > 0 ? [...new Set(union)].join(" | ") : "unknown";
    } else if (callee.endsWith(".objectOf") && arg0) {
      tsType = `Record<string, ${propTypeExprToTs(arg0, sf).tsType}>`;
    }
  }
  return { tsType, required };
}

function inferLiteralTsType(expr) {
  if (!expr) return "unknown";
  if (expr.kind === ts.SyntaxKind.TrueKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) {
    return "boolean";
  }
  if (ts.isNumericLiteral(expr)) return "number";
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return "string";
  if (expr.kind === ts.SyntaxKind.NullKeyword) return "unknown | null";
  if (ts.isArrayLiteralExpression(expr)) return "unknown[]";
  if (ts.isObjectLiteralExpression(expr)) return "Record<string, unknown>";
  return "unknown";
}

function containsJsxNode(node) {
  let found = false;
  function visit(n) {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  }
  ts.forEachChild(node, visit);
  return found;
}

function inferClassInterfaces(classDecl, compName) {
  const stateTypes = new Map();
  const initialStateKeys = new Set();
  const propKeys = new Set();
  const declaredMembers = new Set();
  const instanceFields = new Set();

  for (const m of classDecl.members ?? []) {
    if (m.name && ts.isIdentifier(m.name)) {
      declaredMembers.add(m.name.text);
    }
  }

  function addStateType(key, typeStr, isInitial = false) {
    if (isInitial) initialStateKeys.add(key);
    let set = stateTypes.get(key);
    if (!set) {
      set = new Set();
      stateTypes.set(key, set);
    }
    set.add(typeStr);
  }

  function visit(n) {
    if (
      ts.isPropertyDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === "state" &&
      n.initializer &&
      ts.isObjectLiteralExpression(n.initializer)
    ) {
      for (const p of n.initializer.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          addStateType(p.name.text, inferLiteralTsType(p.initializer), true);
        } else if (ts.isShorthandPropertyAssignment(p)) {
          addStateType(p.name.text, "any", true);
        }
      }
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left) &&
      n.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      n.left.name.text === "state" &&
      ts.isObjectLiteralExpression(n.right)
    ) {
      for (const p of n.right.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          addStateType(p.name.text, inferLiteralTsType(p.initializer), true);
        } else if (ts.isShorthandPropertyAssignment(p)) {
          addStateType(p.name.text, "any", true);
        }
      }
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      n.expression.name.text === "setState" &&
      n.arguments[0] &&
      ts.isObjectLiteralExpression(n.arguments[0])
    ) {
      for (const p of n.arguments[0].properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          addStateType(p.name.text, inferLiteralTsType(p.initializer));
        } else if (ts.isShorthandPropertyAssignment(p)) {
          addStateType(p.name.text, "any");
        }
      }
    }
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left) &&
      n.left.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      const fieldName = n.left.name.text;
      if (fieldName !== "state" && fieldName !== "props" && !declaredMembers.has(fieldName)) {
        instanceFields.add(fieldName);
      }
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      n.expression.name.text === "props"
    ) {
      propKeys.add(n.name.text);
    }
    ts.forEachChild(n, visit);
  }
  ts.forEachChild(classDecl, visit);

  const propsIfaceName = `${compName}Props`;
  const stateIfaceName = `${compName}State`;
  // Use `any` for inferred untyped JS props/index signatures so property/method accesses (e.g. props.stripe.createToken) compile without TS2339
  const propsLines = [...propKeys].sort().map((k) => `  ${k}?: any;`);
  propsLines.push("  [key: string]: any;");
  const stateLines = [...stateTypes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, set]) => {
      const normalized = [...set].map((t) =>
        t === "unknown" ? "any" : t === "unknown[]" ? "any[]" : t === "unknown | null" ? "any" : t,
      );
      const unique = [...new Set(normalized)];
      const typeStr = unique.includes("any") ? "any" : unique.sort().join(" | ");
      const opt = initialStateKeys.has(k) ? "" : "?";
      return `  ${k}${opt}: ${typeStr};`;
    });
  stateLines.push("  [key: string]: any;");

  const instanceFieldsText =
    instanceFields.size > 0
      ? `\n${[...instanceFields]
          .sort()
          .map((f) => `  ${f}: any;`)
          .join("\n")}`
      : "";

  return {
    propsIfaceName,
    stateIfaceName,
    instanceFieldsText,
    propsText: `/** Props for ${compName}. */\nexport interface ${propsIfaceName} {\n${propsLines.join("\n")}\n}\n`,
    stateText: `/** State for ${compName}. */\nexport interface ${stateIfaceName} {\n${stateLines.join("\n")}\n}\n`,
  };
}

function inferFunctionPropsInterface(fnNode, compName) {
  const firstParam = fnNode.parameters?.[0];
  if (!firstParam || firstParam.type || fnNode.parameters.length !== 1) return null;
  if (!containsJsxNode(fnNode)) return null;

  const fields = new Map();
  if (ts.isObjectBindingPattern(firstParam.name)) {
    for (const el of firstParam.name.elements) {
      if (ts.isIdentifier(el.name)) {
        fields.set(el.name.text, el.initializer ? inferLiteralTsType(el.initializer) : "any");
      }
    }
  } else if (ts.isIdentifier(firstParam.name)) {
    const paramName = firstParam.name.text;
    function visit(n) {
      if (
        ts.isPropertyAccessExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === paramName
      ) {
        fields.set(n.name.text, "any");
      }
      ts.forEachChild(n, visit);
    }
    ts.forEachChild(fnNode, visit);
  }

  if (fields.size === 0) return null;
  const ifaceName = `${compName}Props`;
  const lines = [...fields.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, t]) => `  ${k}?: ${t};`);
  lines.push("  [key: string]: any;");
  return {
    ifaceName,
    ifaceText: `/** Props for ${compName}. */\nexport interface ${ifaceName} {\n${lines.join("\n")}\n}\n`,
  };
}

function enhanceTypeScriptSource(source, relPath) {
  let out = source;

  // 1. Safe top-level CJS require -> ESM import, module.exports = X -> export default X
  out = out.replace(
    /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*(["'][^"']+["'])\s*\)\s*;?$/gm,
    "import $1 from $2;",
  );
  out = out.replace(
    /^(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\(\s*(["'][^"']+["'])\s*\)\s*;?$/gm,
    (_, bindings, spec) => {
      const fixedBindings = bindings.replace(/\b([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)\b/g, "$1 as $2");
      return `import {${fixedBindings}} from ${spec};`;
    },
  );
  out = out.replace(/^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?$/gm, "export default $1;");
  out = out.replace(
    /^module\.exports\s*=\s*\{\s*([A-Za-z_$][\w$,\s]*)\s*\}\s*;?$/gm,
    (_, names) => `export { ${names.trim()} };`,
  );
  out = out.replace(/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/gm, "export const $1 =");

  // 2. Annotate untyped useState(null), useState([]), useRef(null), inline JSX event handlers, and void ref callbacks
  out = out.replace(/\buseState\(\s*null\s*\)/g, "useState<any>(null)");
  out = out.replace(/\buseState\(\s*\[\s*\]\s*\)/g, "useState<any[]>([])");
  out = out.replace(/\buseRef\(\s*null\s*\)/g, "useRef<any>(null)");
  out = out.replace(
    /\bonChange=\{\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>/g,
    "onChange={($1: any) =>",
  );
  out = out.replace(
    /\bonClick=\{\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>/g,
    "onClick={($1: any) =>",
  );
  out = out.replace(
    /\bonSubmit=\{\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>/g,
    "onSubmit={($1: any) =>",
  );
  out = out.replace(
    /\bref=\{\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*\(?\s*(this\.[A-Za-z_$][\w$]*\s*=\s*\1)\s*\)?\s*\}/g,
    "ref={($1: any) => { $2; }}",
  );

  // 3. AST PropTypes -> interface, class Props/State generics, and JSDoc headers on exported symbols
  const hasJsx = /<[A-Za-z][A-Za-z0-9.]*[\s/>]|<\/[A-Za-z][A-Za-z0-9.]*>/.test(out);
  const sf = ts.createSourceFile(
    relPath,
    out,
    ts.ScriptTarget.Latest,
    true,
    hasJsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const edits = [];
  const propInterfaces = new Map();
  const defaultPropKeys = new Map();

  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.moduleSpecifier.text === "prop-types"
    ) {
      let end = stmt.getEnd();
      if (out[end] === "\r" && out[end + 1] === "\n") end += 2;
      else if (out[end] === "\n") end += 1;
      edits.push({ start: stmt.getStart(sf), end, replacement: "" });
      continue;
    }

    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(stmt.expression.left) &&
      stmt.expression.left.name.text === "defaultProps" &&
      ts.isIdentifier(stmt.expression.left.expression) &&
      ts.isObjectLiteralExpression(stmt.expression.right)
    ) {
      const compName = stmt.expression.left.expression.text;
      const keys = new Set();
      for (const p of stmt.expression.right.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) keys.add(p.name.text);
      }
      defaultPropKeys.set(compName, keys);
    }

    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(stmt.expression.left) &&
      stmt.expression.left.name.text === "propTypes" &&
      ts.isIdentifier(stmt.expression.left.expression) &&
      ts.isObjectLiteralExpression(stmt.expression.right)
    ) {
      const compName = stmt.expression.left.expression.text;
      const ifaceName = `${compName}Props`;
      const defaults = defaultPropKeys.get(compName);
      const fields = [];
      for (const p of stmt.expression.right.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) {
          const { tsType, required } = propTypeExprToTs(p.initializer, sf);
          const isOpt = !required || Boolean(defaults?.has(p.name.text));
          fields.push(`  ${p.name.text}${isOpt ? "?" : ""}: ${tsType};`);
        }
      }
      if (fields.length > 0) {
        propInterfaces.set(compName, {
          ifaceName,
          ifaceText: `/** Props for ${compName}. */\nexport interface ${ifaceName} {\n${fields.join("\n")}\n}\n`,
        });
        let end = stmt.getEnd();
        if (out[end] === "\r" && out[end + 1] === "\n") end += 2;
        else if (out[end] === "\n") end += 1;
        edits.push({ start: stmt.getStart(sf), end, replacement: "" });
      }
    }
  }

  for (const stmt of sf.statements) {
    const isExported = Boolean(
      ts.canHaveModifiers(stmt) &&
        ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    const hasDoc = Boolean(ts.getLeadingCommentRanges(out, stmt.getFullStart())?.length);

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const info =
        propInterfaces.get(stmt.name.text) ??
        (/^[A-Z]/.test(stmt.name.text) ? inferFunctionPropsInterface(stmt, stmt.name.text) : null);
      if (info) {
        const firstParam = stmt.parameters[0];
        if (firstParam && !firstParam.type) {
          const typePos = firstParam.initializer
            ? firstParam.name.getEnd()
            : firstParam.getEnd();
          edits.push({
            start: typePos,
            end: typePos,
            replacement: `: ${info.ifaceName}`,
          });
        }
        const start = stmt.getStart(sf);
        edits.push({ start, end: start, replacement: `${info.ifaceText}\n` });
      } else if (isExported && !hasDoc && /^[A-Z]|^use[A-Z]/.test(stmt.name.text)) {
        const start = stmt.getStart(sf);
        edits.push({ start, end: start, replacement: `/** ${stmt.name.text}. */\n` });
      }
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      const propInfo = propInterfaces.get(stmt.name.text);
      const inferred = inferClassInterfaces(stmt, stmt.name.text);
      const heritage = stmt.heritageClauses?.[0]?.types?.[0];
      if (heritage && !heritage.typeArguments && /Component|PureComponent/.test(heritage.getText(sf))) {
        const propsType = propInfo ? propInfo.ifaceName : inferred.propsIfaceName;
        edits.push({
          start: heritage.getEnd(),
          end: heritage.getEnd(),
          replacement: `<${propsType}, ${inferred.stateIfaceName}>`,
        });
      }
      if (inferred.instanceFieldsText) {
        edits.push({
          start: stmt.members.pos,
          end: stmt.members.pos,
          replacement: inferred.instanceFieldsText,
        });
      }
      const start = stmt.getStart(sf);
      const ifacePrefix = propInfo
        ? `${propInfo.ifaceText}\n${inferred.stateText}\n`
        : `${inferred.propsText}\n${inferred.stateText}\n`;
      edits.push({ start, end: start, replacement: ifacePrefix });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        let fn = decl.initializer;
        if (fn && ts.isCallExpression(fn) && fn.arguments[0]) fn = fn.arguments[0];
        if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
          const info =
            propInterfaces.get(decl.name.text) ??
            (/^[A-Z]/.test(decl.name.text)
              ? inferFunctionPropsInterface(fn, decl.name.text)
              : null);
          if (!info) continue;
          const firstParam = fn.parameters[0];
          if (firstParam && !firstParam.type) {
            const typePos = firstParam.initializer
              ? firstParam.name.getEnd()
              : firstParam.getEnd();
            edits.push({
              start: typePos,
              end: typePos,
              replacement: `: ${info.ifaceName}`,
            });
          }
          const start = stmt.getStart(sf);
          edits.push({ start, end: start, replacement: `${info.ifaceText}\n` });
        }
      }
    }
  }

  // 3b. Convert top-level `module.exports = { ... }` object literals (including methods & multi-line) into named ESM exports + default export
  const topDeclaredNames = new Set();
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) topDeclaredNames.add(decl.name.text);
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      topDeclaredNames.add(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      topDeclaredNames.add(stmt.name.text);
    }
  }
  for (const stmt of sf.statements) {
    if (
      ts.isExpressionStatement(stmt) &&
      ts.isBinaryExpression(stmt.expression) &&
      stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      stmt.expression.left.getText(sf) === "module.exports" &&
      ts.isObjectLiteralExpression(stmt.expression.right)
    ) {
      const obj = stmt.expression.right;
      const exportedParts = [];
      const shorthandExports = [];
      const defaultKeys = [];
      let canConvertAll = obj.properties.length > 0;
      for (const prop of obj.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          const name = prop.name.text;
          const initText = out.slice(prop.initializer.getStart(sf), prop.initializer.getEnd());
          if (topDeclaredNames.has(name)) {
            if (initText === name) {
              shorthandExports.push(name);
              defaultKeys.push(name);
            } else {
              canConvertAll = false;
              break;
            }
          } else {
            topDeclaredNames.add(name);
            exportedParts.push(`export const ${name} = ${initText};`);
            defaultKeys.push(name);
          }
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          shorthandExports.push(prop.name.text);
          defaultKeys.push(prop.name.text);
        } else if (ts.isMethodDeclaration(prop) && ts.isIdentifier(prop.name)) {
          const name = prop.name.text;
          if (topDeclaredNames.has(name)) {
            canConvertAll = false;
            break;
          }
          topDeclaredNames.add(name);
          const isAsync = prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
            ? "async "
            : "";
          const sigAndBody = out.slice(prop.name.getEnd(), prop.getEnd());
          exportedParts.push(`export ${isAsync}function ${name}${sigAndBody}`);
          defaultKeys.push(name);
        } else {
          canConvertAll = false;
          break;
        }
      }
      if (canConvertAll) {
        if (shorthandExports.length > 0) {
          exportedParts.push(`export { ${shorthandExports.join(", ")} };`);
        }
        exportedParts.push(`export default { ${defaultKeys.join(", ")} };`);
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          replacement: exportedParts.join("\n"),
        });
      }
    }
  }

  // 3c. Annotate object literal variables that receive dynamic property assignments (e.g. paymentObj.extraUsers = ...)
  function visitDynamicObjectLiterals(node) {
    if (
      ts.isVariableDeclaration(node) &&
      !node.type &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      const varName = node.name.text;
      const litKeys = new Set();
      for (const p of node.initializer.properties) {
        if (
          (ts.isPropertyAssignment(p) ||
            ts.isShorthandPropertyAssignment(p) ||
            ts.isMethodDeclaration(p)) &&
          ts.isIdentifier(p.name)
        ) {
          litKeys.add(p.name.text);
        }
      }
      const assignRe = new RegExp(`\\b${varName}\\.([A-Za-z_$][\\w$]*)\\s*=(?!=)`, "g");
      let needsRecord = false;
      for (const m of out.matchAll(assignRe)) {
        if (m[1] && !litKeys.has(m[1])) {
          needsRecord = true;
          break;
        }
      }
      if (needsRecord) {
        const pos = node.name.getEnd();
        const hasOverlap = edits.some((e) => pos >= e.start && pos <= e.end);
        if (!hasOverlap) {
          edits.push({ start: pos, end: pos, replacement: ": Record<string, any>" });
        }
      }
    }
    ts.forEachChild(node, visitDynamicObjectLiterals);
  }
  visitDynamicObjectLiterals(sf);

  // 3d. Reconcile JS call-site arity vs function/method declarations (e.g. handleDone(a) called with 2 args -> ..._extraArgs: any[])
  const callArityStats = new Map();
  function collectCallArity(node) {
    if (ts.isCallExpression(node)) {
      let calleeName;
      if (ts.isIdentifier(node.expression)) {
        calleeName = node.expression.text;
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      ) {
        calleeName = node.expression.name.text;
      }
      if (calleeName && !node.arguments.some((a) => ts.isSpreadElement(a))) {
        const prev = callArityStats.get(calleeName);
        const argc = node.arguments.length;
        if (!prev) {
          callArityStats.set(calleeName, { min: argc, max: argc });
        } else {
          if (argc < prev.min) prev.min = argc;
          if (argc > prev.max) prev.max = argc;
        }
      }
    }
    ts.forEachChild(node, collectCallArity);
  }
  collectCallArity(sf);

  function reconcileFunctionArity(node) {
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name) &&
      node.body
    ) {
      const stats = callArityStats.get(node.name.text);
      const params = node.parameters;
      const hasRest = params.some((p) => Boolean(p.dotDotDotToken));
      if (stats && !hasRest) {
        // Mark omitted trailing parameters optional (`?`) when called with fewer args
        for (let idx = stats.min; idx < params.length; idx += 1) {
          const p = params[idx];
          if (
            p &&
            !p.questionToken &&
            !p.initializer &&
            !p.type &&
            ts.isIdentifier(p.name)
          ) {
            const pos = p.name.getEnd();
            if (!edits.some((e) => pos >= e.start && pos <= e.end)) {
              edits.push({ start: pos, end: pos, replacement: "?" });
            }
          }
        }
        // Append rest parameter when called with more args than declared
        if (stats.max > params.length) {
          const closeParenPos = params.end;
          const sep = params.length > 0 ? ", " : "";
          if (!edits.some((e) => closeParenPos >= e.start && closeParenPos <= e.end)) {
            edits.push({
              start: closeParenPos,
              end: closeParenPos,
              replacement: `${sep}..._extraArgs: any[]`,
            });
          }
        }
      }
    }
    ts.forEachChild(node, reconcileFunctionArity);
  }
  reconcileFunctionArity(sf);

  // 3d-bis. Normalize lowercase HTML/SVG attributes, boolean/numeric props, and unescaped JSX text entities
  if (hasJsx) {
    const HTML_TO_JSX_ATTRS = {
      class: "className",
      for: "htmlFor",
      srcset: "srcSet",
      contenteditable: "contentEditable",
      tabindex: "tabIndex",
      readonly: "readOnly",
      maxlength: "maxLength",
      colspan: "colSpan",
      rowspan: "rowSpan",
      crossorigin: "crossOrigin",
      frameborder: "frameBorder",
      allowfullscreen: "allowFullScreen",
      autocomplete: "autoComplete",
      autofocus: "autoFocus",
      spellcheck: "spellCheck",
      novalidate: "noValidate",
      cellpadding: "cellPadding",
      cellspacing: "cellSpacing",
      enctype: "encType",
      usemap: "useMap",
      hreflang: "hrefLang",
      viewbox: "viewBox",
      referrerpolicy: "referrerPolicy",
      playsinline: "playsInline",
      preserveaspectratio: "preserveAspectRatio",
      gradientunits: "gradientUnits",
      gradienttransform: "gradientTransform",
      clippathunits: "clipPathUnits",
      patternunits: "patternUnits",
      spreadmethod: "spreadMethod",
      stddeviation: "stdDeviation",
      "stroke-width": "strokeWidth",
      "stroke-linecap": "strokeLinecap",
      "stroke-linejoin": "strokeLinejoin",
      "stroke-opacity": "strokeOpacity",
      "stroke-dasharray": "strokeDasharray",
      "stroke-dashoffset": "strokeDashoffset",
      "fill-rule": "fillRule",
      "fill-opacity": "fillOpacity",
      "clip-rule": "clipRule",
      "clip-path": "clipPath",
      "stop-color": "stopColor",
      "stop-opacity": "stopOpacity",
      "text-anchor": "textAnchor",
      "dominant-baseline": "dominantBaseline",
    };
    const VALUELESS_STRING_ATTRS = new Set([
      "title", "placeholder", "value", "role", "id", "name", "width", "height", "className", "src", "href", "alt",
    ]);
    const BOOLEAN_ATTRS = new Set([
      "allowFullScreen", "loop", "muted", "controls", "autoPlay", "playsInline",
      "disabled", "checked", "readOnly", "required", "hidden", "open",
    ]);
    const NUMERIC_ATTRS = new Set([
      "tabIndex", "rows", "cols", "maxLength", "minLength", "colSpan", "rowSpan", "span", "start",
    ]);
    function normalizeHtmlJsxAttrs(node) {
      if (
        ts.isJsxAttribute(node) &&
        ts.isIdentifier(node.name) &&
        node.parent &&
        ts.isJsxAttributes(node.parent) &&
        node.parent.parent &&
        (ts.isJsxOpeningElement(node.parent.parent) ||
          ts.isJsxSelfClosingElement(node.parent.parent)) &&
        ts.isIdentifier(node.parent.parent.tagName) &&
        /^[a-z]/.test(node.parent.parent.tagName.text)
      ) {
        const tag = node.parent.parent.tagName.text;
        const rawAttr = node.name.text;
        const jsxName = HTML_TO_JSX_ATTRS[rawAttr] ?? rawAttr;
        if (HTML_TO_JSX_ATTRS[rawAttr]) {
          const start = node.name.getStart(sf);
          const end = node.name.getEnd();
          if (!edits.some((e) => start < e.end && end > e.start)) {
            edits.push({ start, end, replacement: jsxName });
          }
        }
        if (jsxName === "style" && node.initializer === undefined) {
          const start = node.getStart(sf);
          const end = node.getEnd();
          if (!edits.some((e) => start < e.end && end > e.start)) {
            edits.push({ start, end, replacement: "" });
          }
        } else if (
          node.initializer === undefined &&
          (VALUELESS_STRING_ATTRS.has(jsxName) &&
            (jsxName !== "href" || tag === "a" || tag === "area" || tag === "link") &&
            (jsxName !== "alt" || tag === "img" || tag === "area" || tag === "input"))
        ) {
          const pos = node.name.getEnd();
          if (!edits.some((e) => pos >= e.start && pos <= e.end)) {
            edits.push({ start: pos, end: pos, replacement: '=""' });
          }
        } else if (
          BOOLEAN_ATTRS.has(jsxName) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer)
        ) {
          const val = node.initializer.text.toLowerCase();
          const start = node.initializer.getStart(sf);
          const end = node.initializer.getEnd();
          if (!edits.some((e) => start < e.end && end > e.start)) {
            edits.push({ start, end, replacement: val === "false" ? "{false}" : "{true}" });
          }
        } else if (
          NUMERIC_ATTRS.has(jsxName) &&
          node.initializer &&
          ts.isStringLiteral(node.initializer) &&
          /^-?\d+(\.\d+)?$/.test(node.initializer.text.trim())
        ) {
          const num = node.initializer.text.trim();
          const start = node.initializer.getStart(sf);
          const end = node.initializer.getEnd();
          if (!edits.some((e) => start < e.end && end > e.start)) {
            edits.push({ start, end, replacement: `{${num}}` });
          }
        }
      } else if (ts.isJsxText(node) && !node.containsOnlyTriviaWhiteSpaces) {
        const start = node.getStart(sf);
        const end = node.getEnd();
        const text = out.slice(start, end);
        const fixed = text.replace(/'/g, "&apos;").replace(/"/g, "&quot;");
        if (fixed !== text && !edits.some((e) => start < e.end && end > e.start)) {
          edits.push({ start, end, replacement: fixed });
        }
      } else if (
        ts.isJsxAttribute(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "className" &&
        node.initializer &&
        ts.isJsxExpression(node.initializer) &&
        node.initializer.expression &&
        ts.isArrowFunction(node.initializer.expression) &&
        node.parent?.parent &&
        (ts.isJsxOpeningElement(node.parent.parent) || ts.isJsxSelfClosingElement(node.parent.parent)) &&
        ts.isIdentifier(node.parent.parent.tagName) &&
        node.parent.parent.tagName.text === "Link"
      ) {
        const fn = node.initializer.expression;
        if (fn.parameters.length === 1 && fn.parameters[0].getText(sf).includes("isActive")) {
          const start = node.initializer.getStart(sf);
          const end = node.initializer.getEnd();
          if (!edits.some((e) => start < e.end && end > e.start)) {
            edits.push({ start, end, replacement: '"item nav-item"' });
          }
        }
      }
      ts.forEachChild(node, normalizeHtmlJsxAttrs);
    }
    normalizeHtmlJsxAttrs(sf);
  }

  // 3d-ter. Annotate untyped useState([]/{}/null), new Promise(...), window.location =, and deduplicate object keys (TS1117)
  function normalizeJsToTsPatterns(node) {
    if (
      ts.isCallExpression(node) &&
      !node.typeArguments &&
      ((ts.isIdentifier(node.expression) && node.expression.text === "useState") ||
        (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "useState"))
    ) {
      const exprEnd = node.expression.getEnd();
      let typeArg = null;
      if (node.arguments.length === 0) {
        typeArg = "<any>";
      } else if (node.arguments.length === 1) {
        const arg = node.arguments[0];
        if (ts.isArrayLiteralExpression(arg) && arg.elements.length === 0) {
          typeArg = "<any[]>";
        } else if (ts.isObjectLiteralExpression(arg) && arg.properties.length === 0) {
          typeArg = "<Record<string, any>>";
        } else if (arg.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(arg) && arg.text === "undefined")) {
          typeArg = "<any>";
        }
      }
      if (typeArg && !edits.some((e) => exprEnd >= e.start && exprEnd <= e.end)) {
        edits.push({ start: exprEnd, end: exprEnd, replacement: typeArg });
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      !node.type &&
      node.initializer &&
      node.parent &&
      ts.isVariableDeclarationList(node.parent) &&
      !ts.isForOfStatement(node.parent.parent) &&
      !ts.isForInStatement(node.parent.parent)
    ) {
      let varType = null;
      if (ts.isObjectLiteralExpression(node.initializer) && node.initializer.properties.length === 0) {
        varType = ": Record<string, any>";
      } else if (ts.isArrayLiteralExpression(node.initializer) && node.initializer.elements.length === 0) {
        varType = ": any[]";
      }
      if (varType) {
        const pos = node.name.getEnd();
        if (!edits.some((e) => pos >= e.start && pos <= e.end)) {
          edits.push({ start: pos, end: pos, replacement: varType });
        }
      }
    } else if (
      ts.isNewExpression(node) &&
      !node.typeArguments &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Promise"
    ) {
      const exprEnd = node.expression.getEnd();
      if (!edits.some((e) => exprEnd >= e.start && exprEnd <= e.end)) {
        edits.push({ start: exprEnd, end: exprEnd, replacement: "<any | void>" });
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "resolve" &&
      node.arguments.length === 0
    ) {
      let cur = node.parent;
      while (cur) {
        if (ts.isNewExpression(cur) && ts.isIdentifier(cur.expression) && cur.expression.text === "Promise") {
          const pos = node.getEnd() - 1;
          if (!edits.some((e) => pos >= e.start && pos <= e.end)) {
            edits.push({ start: pos, end: pos, replacement: "undefined" });
          }
          break;
        }
        cur = cur.parent;
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "location" &&
      ts.isIdentifier(node.left.expression) &&
      node.left.expression.text === "window"
    ) {
      const pos = node.left.getEnd();
      if (!edits.some((e) => pos >= e.start && pos <= e.end)) {
        edits.push({ start: pos, end: pos, replacement: ".href" });
      }
    } else if (ts.isObjectLiteralExpression(node) && node.properties.length > 1) {
      const seen = new Map();
      for (let idx = 0; idx < node.properties.length; idx += 1) {
        const prop = node.properties[idx];
        let keyName = null;
        if (
          (ts.isPropertyAssignment(prop) ||
            ts.isShorthandPropertyAssignment(prop) ||
            ts.isMethodDeclaration(prop)) &&
          prop.name &&
          (ts.isIdentifier(prop.name) ||
            ts.isStringLiteral(prop.name) ||
            ts.isNumericLiteral(prop.name))
        ) {
          keyName = prop.name.text;
        }
        if (keyName !== null) {
          if (seen.has(keyName)) {
            const prevProp = node.properties[seen.get(keyName)];
            const start = prevProp.getFullStart();
            let end = prevProp.getEnd();
            while (end < out.length && (out[end] === " " || out[end] === "\t")) end += 1;
            if (out[end] === ",") end += 1;
            if (!edits.some((e) => start < e.end && end > e.start)) {
              edits.push({ start, end, replacement: "" });
            }
          }
          seen.set(keyName, idx);
        }
      }
    }
    ts.forEachChild(node, normalizeJsToTsPatterns);
  }
  normalizeJsToTsPatterns(sf);

  // 3e. Declare undeclared value identifiers (legacy JS implicit globals like `userCurrency`) so TS2304 doesn't fail strict builds
  const STANDARD_GLOBALS = new Set([
    "undefined", "null", "true", "false", "NaN", "Infinity", "globalThis", "window", "self",
    "document", "navigator", "location", "history", "screen", "localStorage", "sessionStorage",
    "console", "alert", "confirm", "prompt", "fetch", "Request", "Response", "Headers",
    "URL", "URLSearchParams", "FormData", "Blob", "File", "FileReader", "Image", "Audio",
    "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "ClipboardEvent", "DragEvent",
    "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "HTMLFormElement",
    "Element", "Node", "NodeList", "DOMParser", "MutationObserver", "ResizeObserver",
    "IntersectionObserver", "AbortController", "WebSocket", "Worker", "XMLHttpRequest",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame",
    "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback", "queueMicrotask",
    "atob", "btoa", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI",
    "escape", "unescape", "isNaN", "isFinite", "parseInt", "parseFloat", "eval",
    "Object", "Function", "Boolean", "Symbol", "Error", "TypeError", "RangeError", "SyntaxError",
    "ReferenceError", "Number", "BigInt", "Math", "Date", "String", "RegExp", "Array",
    "Int8Array", "Uint8Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array",
    "Map", "Set", "WeakMap", "WeakSet", "Promise", "Proxy", "Reflect", "JSON", "Intl", "crypto",
    "process", "Buffer", "global", "__dirname", "__filename", "module", "exports", "require",
    "React", "JSX", "arguments", "this", "super", "performance", "getComputedStyle", "matchMedia",
    "scrollTo", "scrollBy", "open", "close", "print", "focus", "blur", "getSelection",
    "default", "class", "function", "var", "let", "const", "return", "if", "else", "for",
    "while", "do", "switch", "case", "break", "continue", "try", "catch", "finally", "throw",
    "new", "typeof", "instanceof", "void", "delete", "in", "of", "import", "export", "from",
    "as", "await", "async", "yield", "extends", "implements", "interface", "type", "enum",
  ]);
  const declaredIds = new Set();
  function collectDeclaredIds(node) {
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      if (
        (ts.isVariableDeclaration(p) && p.name === node) ||
        (ts.isBindingElement(p) && p.name === node) ||
        (ts.isParameter(p) && p.name === node) ||
        (ts.isFunctionDeclaration(p) && p.name === node) ||
        (ts.isFunctionExpression(p) && p.name === node) ||
        (ts.isClassDeclaration(p) && p.name === node) ||
        (ts.isClassExpression(p) && p.name === node) ||
        (ts.isImportClause(p) && p.name === node) ||
        (ts.isImportSpecifier(p) && p.name === node) ||
        (ts.isNamespaceImport(p) && p.name === node) ||
        (ts.isTypeAliasDeclaration(p) && p.name === node) ||
        (ts.isInterfaceDeclaration(p) && p.name === node) ||
        (ts.isEnumDeclaration(p) && p.name === node) ||
        (ts.isTypeParameterDeclaration(p) && p.name === node) ||
        (ts.isCatchClause(p) && p.variableDeclaration?.name === node)
      ) {
        declaredIds.add(node.text);
      }
    }
    ts.forEachChild(node, collectDeclaredIds);
  }
  collectDeclaredIds(sf);

  const undeclaredIds = new Set();
  function collectUndeclaredIds(node) {
    if (ts.isIdentifier(node)) {
      const name = node.text;
      if (!STANDARD_GLOBALS.has(name) && !declaredIds.has(name)) {
        const p = node.parent;
        const isNonValuePos =
          (ts.isPropertyAccessExpression(p) && p.name === node) ||
          (ts.isPropertyAssignment(p) && p.name === node) ||
          (ts.isShorthandPropertyAssignment(p) && false) ||
          (ts.isPropertySignature(p) && p.name === node) ||
          (ts.isMethodDeclaration(p) && p.name === node) ||
          (ts.isMethodSignature(p) && p.name === node) ||
          (ts.isPropertyDeclaration(p) && p.name === node) ||
          (ts.isJsxAttribute(p) && p.name === node) ||
          ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) &&
            p.tagName === node &&
            /^[a-z]/.test(name)) ||
          (ts.isLabeledStatement(p) && p.label === node) ||
          (ts.isBreakStatement(p) && p.label === node) ||
          (ts.isContinueStatement(p) && p.label === node) ||
          ts.isTypeReferenceNode(p) ||
          (ts.isTypeOfExpression(p) && p.expression === node) ||
          (ts.isQualifiedName(p) && p.right === node) ||
          (ts.isImportEqualsDeclaration(p) && p.name === node) ||
          (ts.isImportSpecifier(p) && p.propertyName === node) ||
          (ts.isBindingElement(p) && p.propertyName === node) ||
          (ts.isExportSpecifier(p) && p.propertyName === node);
        if (!isNonValuePos) {
          undeclaredIds.add(name);
        }
      }
    }
    ts.forEachChild(node, collectUndeclaredIds);
  }
  collectUndeclaredIds(sf);

  if (undeclaredIds.size > 0) {
    let insertPos = 0;
    for (const stmt of sf.statements) {
      if (
        ts.isImportDeclaration(stmt) ||
        (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression))
      ) {
        insertPos = stmt.getEnd();
        if (out[insertPos] === "\r" && out[insertPos + 1] === "\n") insertPos += 2;
        else if (out[insertPos] === "\n") insertPos += 1;
      } else {
        break;
      }
    }
    const decls = [...undeclaredIds]
      .sort()
      .map((id) => `declare var ${id}: any;`)
      .join("\n");
    edits.push({ start: insertPos, end: insertPos, replacement: `${decls}\n` });
  }

  if (edits.length > 0) {
    edits.sort((a, b) => b.start - a.start);
    for (const edit of edits) {
      out = `${out.slice(0, edit.start)}${edit.replacement}${out.slice(edit.end)}`;
    }
    out = out.replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
  }

  // Normalize react-toastify autoClose: true -> 5000 (both config objects and inline toast.* calls) and position literals -> as const
  if (/react-toastify|\btoast\.(?:error|success|info|warn|warning)\b|\btoastConfig\b/.test(out)) {
    out = out.replace(/\bautoClose\s*:\s*true\b/g, "autoClose: 5000");
    out = out.replace(
      /(\b(?:toastConfig|toastOptions|toast\.\w+)\b[\s\S]{0,300}?\bposition\s*:\s*["'](?:top-left|top-right|top-center|bottom-left|bottom-right|bottom-center)["'])(?!\s+as\s+const)/g,
      "$1 as const",
    );
  }

  // Normalize legacy JS patterns exposed by tsc: Object.keys(x) == 0, [x] || [], and new Date(a) - new Date(b)
  out = out.replace(/\bObject\.keys\(([^)]+)\)\s*==\s*0\b/g, "Object.keys($1).length === 0");
  out = out.replace(/(\[[^\]\n]+\])\s*\|\|\s*\[\s*\]/g, "$1");
  out = out.replace(
    /(?<![+.\w])new Date\(([^)\n]+)\)\s*-\s*new Date\(([^)\n]+)\)/g,
    "+new Date($1) - +new Date($2)",
  );

  // Normalize semantic-ui-react Tab.Pane (v3 beta types omit .Pane on ForwardRefComponent<TabProps, HTMLDivElement>)
  if (
    (out.includes("<Tab.Pane") || out.includes("</Tab.Pane>")) &&
    /\bfrom\s*["']semantic-ui-react["']/.test(out)
  ) {
    if (!/\bconst TabPane\b/.test(out)) {
      out = out.replace(
        /(import\s*\{[^}]*\bTab\b[^}]*\}\s*from\s*["']semantic-ui-react["'];?[ \t]*\r?\n)/,
        "$1const TabPane = (Tab as any).Pane;\n",
      );
    }
    out = out.replace(/<Tab\.Pane\b/g, "<TabPane").replace(/<\/Tab\.Pane>/g, "</TabPane>");
  }

  // Annotate untyped React.forwardRef(...) / forwardRef(...) calls so props/ref do not infer as {}/unknown
  out = out.replace(/\b((?:React\.)?forwardRef)\s*\(/g, "$1<any, any>(");

  return out;
}

async function fileExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function collectPkgNodeScripts(root) {
  const protectedScripts = new Set();
  const queue = [];
  const visited = new Set();
  try {
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
    for (const cmd of Object.values(scripts)) {
      if (typeof cmd !== "string") continue;
      for (const m of cmd.matchAll(/\bnode\s+([A-Za-z0-9_./-]+)/g)) {
        const target = m[1]?.replace(/^\.\//, "");
        if (!target) continue;
        protectedScripts.add(target);
        const jsTarget = target.endsWith(".js") ? target : `${target}.js`;
        protectedScripts.add(jsTarget);
        queue.push(join(root, jsTarget));
      }
    }
    // Protect local CJS modules required by protected Node scripts (e.g. genrateSitemap.js -> ./getCache)
    while (queue.length > 0) {
      const curFile = queue.pop();
      if (!curFile || visited.has(curFile)) continue;
      visited.add(curFile);
      let txt;
      try {
        txt = await readFile(curFile, "utf8");
      } catch {
        continue;
      }
      for (const m of txt.matchAll(/\brequire\(\s*["'](\.[^"']+)["']\s*\)/g)) {
        const spec = m[1];
        if (!spec) continue;
        const absBase = resolve(dirname(curFile), spec);
        for (const cand of [absBase, `${absBase}.js`, join(absBase, "index.js")]) {
          if (existsSync(cand)) {
            const relCand = relative(root, cand).replace(/\\/g, "/");
            protectedScripts.add(relCand);
            queue.push(cand);
            break;
          }
        }
      }
    }
  } catch {
    // ignore
  }
  return protectedScripts;
}

const protectedNodeScripts = await collectPkgNodeScripts(projectRoot);

function isProtectedLegacyScript(relPath) {
  return (
    protectedNodeScripts.has(relPath) ||
    relPath.startsWith("webpack/") ||
    /(?:^|\/)(?:[^/]+\.config\.|next\.config\.|middleware\.js$|server\.js$)/.test(relPath)
  );
}

for (let idx = 0; idx < files.length; idx++) {
  const file = files[idx];
  const original = fileContents[idx];
  const relPath = relative(projectRoot, file).replace(/\\/g, "/");
  let next = transformClientAndEnv(original, relPath, externalGlobals);
  if (useTs && !hasFileIgnoreDirective(original) && !isProtectedLegacyScript(relPath)) {
    next = enhanceTypeScriptSource(next, relPath);
  }
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
  if (useTs && /\.(?:js|jsx)$/.test(relPath) && !isProtectedLegacyScript(relPath)) {
    const hasJsx = /<[A-Za-z][A-Za-z0-9.]*[\s/>]|<\/[A-Za-z][A-Za-z0-9.]*>/.test(next);
    const targetExt = hasJsx ? ".tsx" : ".ts";
    const targetFile = file.replace(/\.(?:js|jsx)$/, targetExt);
    if (targetFile !== file && !(await fileExists(targetFile))) {
      await rename(file, targetFile);
    }
  }
}

// 4. Cross-file post-rename passes (--ts mode):
//    a) Rewrite stale relative .js/.jsx import/export specifiers to extensionless when .ts/.tsx exists
//    b) Ensure CJS->ESM converted modules imported as default also emit `export default { ... }`
//    c) Collect TS2304 undeclared identifiers via ts.createProgram into newleaf-legacy.d.ts
if (useTs && ts) {
  const tsFiles = [];
  async function collectTsFiles(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await collectTsFiles(full);
      else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        tsFiles.push(full);
      }
    }
  }
  await collectTsFiles(projectRoot);

  const defaultImportedTargets = new Set();
  for (const tf of tsFiles) {
    let src = await readFile(tf, "utf8");
    const orig = src;
    src = src.replace(
      /(\b(?:from|import)\s*\(?\s*["'])(\.[^"']+)\.(jsx?)(["'])/g,
      (full, prefix, base, ext, quote) => {
        const absBase = resolve(dirname(tf), base);
        if (
          existsSync(`${absBase}.ts`) ||
          existsSync(`${absBase}.tsx`) ||
          existsSync(join(absBase, "index.ts")) ||
          existsSync(join(absBase, "index.tsx"))
        ) {
          return `${prefix}${base}${quote}`;
        }
        return full;
      },
    );
    if (src !== orig) {
      await writeFile(tf, src, "utf8");
    }

    for (const m of src.matchAll(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+["'](\.[^"']+)["']/gm)) {
      const spec = m[2];
      if (!spec) continue;
      const absBase = resolve(dirname(tf), spec);
      for (const cand of [
        absBase,
        `${absBase}.ts`,
        `${absBase}.tsx`,
        join(absBase, "index.ts"),
        join(absBase, "index.tsx"),
      ]) {
        if (existsSync(cand)) {
          defaultImportedTargets.add(cand);
          break;
        }
      }
    }
  }

  for (const targetFile of defaultImportedTargets) {
    if (!/\.(?:ts|tsx)$/.test(targetFile)) continue;
    const src = await readFile(targetFile, "utf8");
    if (/\bexport\s+default\b/.test(src)) continue;
    const namedExports = new Set();
    for (const m of src.matchAll(/^export\s+(?:const|let|var|function|async\s+function)\s+([A-Za-z_$][\w$]*)/gm)) {
      if (m[1]) namedExports.add(m[1]);
    }
    for (const m of src.matchAll(/^export\s*\{([^}]+)\}/gm)) {
      for (const part of m[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0]?.trim();
        if (name) namedExports.add(name);
      }
    }
    if (namedExports.size > 0) {
      const namesList = [...namedExports].join(", ");
      await writeFile(targetFile, `${src.trimEnd()}\n\nexport default { ${namesList} };\n`, "utf8");
    }
  }

  try {
    const program = ts.createProgram(tsFiles, {
      allowJs: true,
      skipLibCheck: true,
      noEmit: true,
      jsx: ts.JsxEmit.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2022,
    });
    const ts2304Names = new Set();
    for (const diag of program.getSemanticDiagnostics()) {
      if (diag.code !== 2304) continue;
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, "\n");
      const m = /Cannot find name '([A-Za-z_$][A-Za-z0-9_$]*)'/.exec(msg);
      if (m?.[1] && !/^(?:React|JSX|require|module|exports|process|Buffer)$/.test(m[1])) {
        ts2304Names.add(m[1]);
      }
    }
    if (ts2304Names.size > 0) {
      const legacyDtsPath = join(projectRoot, "newleaf-legacy.d.ts");
      const existingLegacy = (await fileExists(legacyDtsPath))
        ? await readFile(legacyDtsPath, "utf8")
        : "// Auto-generated by NewLeaf for undeclared legacy JS identifiers (TS2304)\n";
      const additions = [...ts2304Names]
        .sort()
        .filter((n) => !new RegExp(`\\bdeclare\\s+var\\s+${n}\\b`).test(existingLegacy))
        .map((n) => `declare var ${n}: any;`);
      if (additions.length > 0) {
        await writeFile(legacyDtsPath, `${existingLegacy.trimEnd()}\n${additions.join("\n")}\n`, "utf8");
      }
    }
  } catch {
    // TS program optional in environments without full type roots
  }
}
