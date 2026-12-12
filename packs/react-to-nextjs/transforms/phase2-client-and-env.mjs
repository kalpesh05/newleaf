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

function transformClientAndEnv(source) {
  if (hasFileIgnoreDirective(source)) return source;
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
