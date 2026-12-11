import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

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
  /\b(?:useState|useEffect|useLayoutEffect|useRef|useContext|useReducer|useMemo|useCallback|useImperativeHandle|useTransition|useDeferredValue|useId|createContext|createRef|window\.|document\.|localStorage\.|sessionStorage\.|navigator\.)|extends\s+(?:React\.)?(?:Component|PureComponent)\b|\bon(?:Click|Change|Submit|KeyDown|KeyUp|MouseEnter|MouseLeave|Focus|Blur)=\s*\{/;

function transformClientAndEnv(source) {
  let out = source;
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
  const next = transformClientAndEnv(original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
