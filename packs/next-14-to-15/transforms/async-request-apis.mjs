import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".newleaf"]);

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

function transformAsyncRequestApis(source) {
  if (!source.includes("next/headers")) return source;
  let out = source;
  out = out.replace(/(?<!await\s)\b(cookies|headers)\(\)/g, "await $1()");
  return out;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const orig = await readFile(file, "utf8");
  const next = transformAsyncRequestApis(orig);
  if (next !== orig) {
    await writeFile(file, next, "utf8");
  }
}
