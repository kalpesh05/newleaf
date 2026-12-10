import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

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

function replaceReactDomRenderCalls(source) {
  const marker = "ReactDOM.render(";
  let out = "";
  let i = 0;

  while (i < source.length) {
    const idx = source.indexOf(marker, i);
    if (idx === -1) {
      out += source.slice(i);
      break;
    }
    out += source.slice(i, idx);
    let pos = idx + marker.length;
    let depth = 1;
    let commaIdx = -1;
    while (pos < source.length && depth > 0) {
      const ch = source[pos];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      else if (ch === "," && depth === 1 && commaIdx === -1) commaIdx = pos;
      pos += 1;
    }
    if (depth === 0 && commaIdx !== -1) {
      const element = source.slice(idx + marker.length, commaIdx).trim();
      const container = source.slice(commaIdx + 1, pos - 1).trim();
      out += `createRoot(${container}).render(${element})`;
      i = pos;
    } else {
      out += marker;
      i = idx + marker.length;
    }
  }
  return out;
}

function transformSource(source) {
  if (!source.includes("ReactDOM.render(")) {
    return source;
  }

  let updated = replaceReactDomRenderCalls(source);

  if (updated !== source) {
    if (!updated.includes("react-dom/client")) {
      if (/import\s+ReactDOM\s+from\s+["']react-dom["'];?/.test(updated)) {
        if (!/ReactDOM\./.test(updated)) {
          updated = updated.replace(
            /import\s+ReactDOM\s+from\s+["']react-dom["'];?/,
            'import { createRoot } from "react-dom/client";',
          );
        } else {
          updated = `import { createRoot } from "react-dom/client";\n${updated}`;
        }
      } else {
        updated = `import { createRoot } from "react-dom/client";\n${updated}`;
      }
    }
  }

  return updated;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformSource(original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}
