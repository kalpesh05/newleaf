import { access, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".newleaf",
  "docs",
  "views",
  "public",
  "coverage",
  "migrations",
  "seeds",
  "boilerPlateDatabases",
]);

const LARGE_REPO_THRESHOLD = 50;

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
  const hasSimpleDefaultExport =
    /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m.test(out);

  if (hasSimpleDefaultExport) {
    out = out.replace(
      /^const\s+express\s*=\s*require\(\s*["']express["']\s*\);?/m,
      'import express, { type Request, type Response } from "express";',
    );
    out = out.replace(
      /^module\.exports\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/m,
      "export default $1;",
    );
  }

  out = out.replace(
    /\(\s*(_?req)\s*,\s*(_?res)\s*\)\s*=>/g,
    "($1: Request, $2: Response) =>",
  );
  return out;
}

async function updatePackageScripts(projectRoot) {
  const pkgPath = join(projectRoot, "package.json");
  if (!(await exists(pkgPath))) return;
  try {
    const raw = await readFile(pkgPath, "utf8");
    const pkg = JSON.parse(raw);
    const scripts = pkg.scripts ?? {};
    let changed = false;
    if (!scripts.typecheck) {
      scripts.typecheck = "tsc --noEmit";
      changed = true;
    }
    if (!scripts.build) {
      scripts.build = "tsc";
      changed = true;
    }
    if (changed) {
      pkg.scripts = scripts;
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    }
  } catch {
    // Ignore malformed package.json
  }
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const jsFiles = await walkJs(projectRoot);
const isLargeRepo = jsFiles.length > LARGE_REPO_THRESHOLD;

const tsconfigPath = join(projectRoot, "tsconfig.json");
if (!(await exists(tsconfigPath))) {
  const tsconfig = isLargeRepo
    ? {
        compilerOptions: {
          target: "ES2022",
          module: "CommonJS",
          moduleDetection: "force",
          lib: ["ES2022", "DOM"],
          allowJs: true,
          checkJs: false,
          strict: true,
          esModuleInterop: true,
          resolveJsonModule: true,
          skipLibCheck: true,
          forceConsistentCasingInFileNames: true,
          rootDir: ".",
          outDir: "dist",
        },
        include: ["**/*.ts", "**/*.js"],
        exclude: [
          "node_modules",
          "dist",
          "docs",
          "views",
          "boilerPlateDatabases",
          ".newleaf",
        ],
      }
    : {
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
      };

  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
}

await updatePackageScripts(projectRoot);

// For large repos, keep legacy .js files intact under allowJs: true so tsc --noEmit
// passes immediately while new .ts files are checked with strict: true.
if (!isLargeRepo) {
  for (const jsFile of jsFiles) {
    const tsFile = jsFile.replace(/\.js$/, ".ts");
    if (await exists(tsFile)) continue;
    const content = await readFile(jsFile, "utf8");
    const converted = convertExpressJs(content);
    await writeFile(tsFile, converted, "utf8");
    await rm(jsFile, { force: true });
  }
}
