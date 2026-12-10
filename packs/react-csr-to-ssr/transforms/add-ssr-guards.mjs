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

function replaceCreateRootWithHydrateRoot(source) {
  if (!source.includes("createRoot(")) return source;
  let out = source.replace(
    /import\s*\{\s*createRoot\s*\}\s*from\s*["']react-dom\/client["'];?/,
    'import { hydrateRoot } from "react-dom/client";',
  );
  // Replace `createRoot(el).render(app)` -> `hydrateRoot(el, app)`
  const marker = "createRoot(";
  let result = "";
  let i = 0;
  while (i < out.length) {
    const idx = out.indexOf(marker, i);
    if (idx === -1) {
      result += out.slice(i);
      break;
    }
    result += out.slice(i, idx);
    let pos = idx + marker.length;
    let depth = 1;
    while (pos < out.length && depth > 0) {
      if (out[pos] === "(") depth += 1;
      else if (out[pos] === ")") depth -= 1;
      pos += 1;
    }
    const container = out.slice(idx + marker.length, pos - 1).trim();
    const rest = out.slice(pos);
    const renderMatch = /^\s*\.render\(\s*/.exec(rest);
    if (depth === 0 && renderMatch) {
      let rPos = pos + renderMatch[0].length;
      let rDepth = 1;
      while (rPos < out.length && rDepth > 0) {
        if (out[rPos] === "(") rDepth += 1;
        else if (out[rPos] === ")") rDepth -= 1;
        rPos += 1;
      }
      if (rDepth === 0) {
        const element = out.slice(pos + renderMatch[0].length, rPos - 1).trim();
        result += `hydrateRoot(${container}, ${element})`;
        i = rPos;
        continue;
      }
    }
    result += marker;
    i = idx + marker.length;
  }
  return result;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const orig = await readFile(file, "utf8");
  const next = replaceCreateRootWithHydrateRoot(orig);
  if (next !== orig) {
    await writeFile(file, next, "utf8");
  }
}
