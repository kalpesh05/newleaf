import { access, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walkJs(dir) {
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
      files.push(...(await walkJs(full)));
    } else if (entry.name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files;
}

function convertExpressJs(source) {
  let out = source;
  out = out.replace(
    /const\s+express\s*=\s*require\(\s*["']express["']\s*\);?/,
    'import express, { type Request, type Response } from "express";',
  );
  out = out.replace(
    /\(\s*(_?req)\s*,\s*(_?res)\s*\)\s*=>/g,
    "($1: Request, $2: Response) =>",
  );
  out = out.replace(/module\.exports\s*=\s*([^;\n]+);?/, "export default $1;");
  return out;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());

const tsconfigPath = join(projectRoot, "tsconfig.json");
if (!(await exists(tsconfigPath))) {
  await writeFile(
    tsconfigPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          allowJs: true,
          strict: true,
          esModuleInterop: true,
          outDir: "dist",
        },
        include: ["src", "*.ts"],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

const jsFiles = await walkJs(projectRoot);
for (const jsFile of jsFiles) {
  const tsFile = jsFile.replace(/\.js$/, ".ts");
  if (await exists(tsFile)) continue;
  const content = await readFile(jsFile, "utf8");
  const converted = convertExpressJs(content);
  await writeFile(tsFile, converted, "utf8");
  await rename(jsFile, `${jsFile}.bak`).catch(() => undefined);
  // Remove backup so fixture/project stays clean
  const { rm } = await import("node:fs/promises");
  await rm(`${jsFile}.bak`, { force: true });
}
