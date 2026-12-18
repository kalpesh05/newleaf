import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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
  "MCP_SERVER",
  "tests",
  "test",
  "__tests__",
]);

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);
const METHOD_DECORATOR = {
  get: "Get",
  post: "Post",
  put: "Put",
  patch: "Patch",
  delete: "Delete",
  options: "Options",
  head: "Head",
  all: "All",
};

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function loadTypeScript(projectRoot) {
  try {
    const mod = await import("typescript");
    return mod.default ?? mod;
  } catch {
    const candidate = join(projectRoot, "node_modules", "typescript", "lib", "typescript.js");
    if (await exists(candidate)) {
      const mod = await import(pathToFileURL(candidate).href);
      return mod.default ?? mod;
    }
    try {
      const req = createRequire(join(projectRoot, "package.json"));
      return req("typescript");
    } catch {
      return null;
    }
  }
}

async function walkSourceFiles(dir) {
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
      files.push(...(await walkSourceFiles(full)));
    } else if (/\.(ts|js)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      files.push(full);
    }
  }
  return files;
}

function toPascalCase(str) {
  return str
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

function toSlug(str) {
  return str
    .replace(/\.(ts|js)$/i, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function sanitizeMethodName(httpMethod, routePath, index) {
  const cleanPath = routePath
    .replace(/^\/+/, "")
    .replace(/[:*]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();
  const suffix = toPascalCase(cleanPath || "root");
  return `${httpMethod.toLowerCase()}${suffix}${index > 0 ? String(index) : ""}`;
}

function extractExpressRoutes(ts, filePath, source) {
  const kind = filePath.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.ES2022, true, kind);
  const routes = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      HTTP_METHODS.has(node.expression.name.text) &&
      node.arguments.length >= 2
    ) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) {
        const receiver = node.expression.expression.getText(sf);
        if (/(app|router|route)/i.test(receiver)) {
          routes.push({
            method: node.expression.name.text.toLowerCase(),
            path: firstArg.text,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return routes;
}

async function ensureNestTsconfig(projectRoot) {
  const tsconfigPath = join(projectRoot, "tsconfig.json");
  let tsconfig = {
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
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      outDir: "dist",
    },
    include: ["src/nest/**/*.ts"],
    exclude: ["node_modules", "dist"],
  };

  if (await exists(tsconfigPath)) {
    try {
      const raw = await readFile(tsconfigPath, "utf8");
      const existing = JSON.parse(raw);
      existing.compilerOptions = {
        ...(existing.compilerOptions ?? {}),
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      };
      if (Array.isArray(existing.include) && !existing.include.includes("src/nest/**/*.ts") && !existing.include.includes("**/*.ts")) {
        existing.include.push("src/nest/**/*.ts");
      }
      tsconfig = existing;
    } catch {
      // Keep default tsconfig if existing is unparseable
    }
  }

  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
}

async function ensureNestScripts(projectRoot) {
  const pkgPath = join(projectRoot, "package.json");
  if (!(await exists(pkgPath))) return;
  try {
    const raw = await readFile(pkgPath, "utf8");
    const pkg = JSON.parse(raw);
    const scripts = pkg.scripts ?? {};
    let changed = false;
    if (!scripts["nest:build"]) {
      scripts["nest:build"] = "tsc --noEmit";
      changed = true;
    }
    if (!scripts["nest:start"]) {
      scripts["nest:start"] = "tsx src/nest/main.ts";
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
const nestDir = join(projectRoot, "src", "nest");
await mkdir(nestDir, { recursive: true });

const controllerPath = join(nestDir, "health.controller.ts");
if (!(await exists(controllerPath))) {
  await writeFile(
    controllerPath,
    `import { Controller, Get } from "@nestjs/common";

@Controller("health")
export class HealthController {
  @Get()
  check() {
    return { ok: true };
  }
}
`,
    "utf8",
  );
}

const ts = await loadTypeScript(projectRoot);
const sourceFiles = (await walkSourceFiles(projectRoot)).filter(
  (f) => !f.startsWith(nestDir),
);

const generatedModules = [];

if (ts && sourceFiles.length > 0) {
  await ensureNestTsconfig(projectRoot);
  await ensureNestScripts(projectRoot);

  const usedSlugs = new Set();
  for (const file of sourceFiles) {
    const content = await readFile(file, "utf8");
    const routes = extractExpressRoutes(ts, file, content);
    if (routes.length === 0) continue;

    const rel = relative(projectRoot, file);
    const baseName = basename(file).replace(/\.(ts|js)$/i, "");
    let slug = toSlug(baseName === "index" || baseName === "app" ? rel : baseName);
    if (!slug) slug = "legacy";
    while (usedSlugs.has(slug)) {
      slug = `${slug}-mod`;
    }
    usedSlugs.add(slug);

    const pascal = toPascalCase(slug) || "Legacy";
    const modDir = join(nestDir, "modules", slug);
    await mkdir(modDir, { recursive: true });

    const decoratorsUsed = new Set(["Controller"]);
    const seenMethods = new Set();
    const ctrlMethods = [];
    const svcMethods = [];

    for (let i = 0; i < Math.min(routes.length, 40); i++) {
      const r = routes[i];
      const dec = METHOD_DECORATOR[r.method] ?? "Get";
      decoratorsUsed.add(dec);
      let fnName = sanitizeMethodName(r.method, r.path, 0);
      let suffix = 1;
      while (seenMethods.has(fnName)) {
        fnName = sanitizeMethodName(r.method, r.path, suffix++);
      }
      seenMethods.add(fnName);

      const nestRoutePath = r.path.replace(/^\/+/, "");
      ctrlMethods.push(
        `  @${dec}(${nestRoutePath ? JSON.stringify(nestRoutePath) : ""})\n` +
          `  ${fnName}() {\n` +
          `    return this.${slug.replace(/-/g, "_")}Service.${fnName}();\n` +
          `  }`,
      );
      svcMethods.push(
        `  ${fnName}() {\n` +
          `    // TODO: port handler from ${rel} (${r.method.toUpperCase()} ${r.path})\n` +
          `    return { migratedFrom: ${JSON.stringify(rel)}, route: ${JSON.stringify(r.path)} };\n` +
          `  }`,
      );
    }

    const svcProp = `${slug.replace(/-/g, "_")}Service`;
    const svcFile = join(modDir, `${slug}.service.ts`);
    if (!(await exists(svcFile))) {
      await writeFile(
        svcFile,
        `import { Injectable } from "@nestjs/common";\n\n@Injectable()\nexport class ${pascal}Service {\n${svcMethods.join("\n\n")}\n}\n`,
        "utf8",
      );
    }

    const ctrlFile = join(modDir, `${slug}.controller.ts`);
    if (!(await exists(ctrlFile))) {
      await writeFile(
        ctrlFile,
        `import { ${[...decoratorsUsed].sort().join(", ")} } from "@nestjs/common";\nimport { ${pascal}Service } from "./${slug}.service";\n\n@Controller()\nexport class ${pascal}Controller {\n  constructor(private readonly ${svcProp}: ${pascal}Service) {}\n\n${ctrlMethods.join("\n\n")}\n}\n`,
        "utf8",
      );
    }

    const modFile = join(modDir, `${slug}.module.ts`);
    if (!(await exists(modFile))) {
      await writeFile(
        modFile,
        `import { Module } from "@nestjs/common";\nimport { ${pascal}Controller } from "./${slug}.controller";\nimport { ${pascal}Service } from "./${slug}.service";\n\n@Module({\n  controllers: [${pascal}Controller],\n  providers: [${pascal}Service],\n})\nexport class ${pascal}Module {}\n`,
        "utf8",
      );
    }

    generatedModules.push({ slug, pascal });
  }

  const mainPath = join(nestDir, "main.ts");
  if (!(await exists(mainPath))) {
    await writeFile(
      mainPath,
      `import "reflect-metadata";\nimport { NestFactory } from "@nestjs/core";\nimport { type NestExpressApplication } from "@nestjs/platform-express";\nimport { AppModule } from "./app.module";\n\nasync function bootstrap() {\n  const app = await NestFactory.create<NestExpressApplication>(AppModule);\n  // Mount legacy Express routers during strangler transition:\n  // app.use(require("../../v1/app"));\n  const port = Number(process.env.PORT ?? 3000);\n  await app.listen(port);\n}\n\nbootstrap().catch((err) => {\n  console.error("Failed to start NestJS strangler app:", err);\n  process.exit(1);\n});\n`,
      "utf8",
    );
  }
}

const modulePath = join(nestDir, "app.module.ts");
if (!(await exists(modulePath))) {
  if (generatedModules.length === 0) {
    await writeFile(
      modulePath,
      `import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";

@Module({
  controllers: [HealthController],
})
export class AppModule {}
`,
      "utf8",
    );
  } else {
    const imports = generatedModules
      .map((m) => `import { ${m.pascal}Module } from "./modules/${m.slug}/${m.slug}.module";`)
      .join("\n");
    const modList = generatedModules.map((m) => `    ${m.pascal}Module,`).join("\n");
    await writeFile(
      modulePath,
      `import { Module } from "@nestjs/common";\nimport { HealthController } from "./health.controller";\n${imports}\n\n@Module({\n  imports: [\n${modList}\n  ],\n  controllers: [HealthController],\n})\nexport class AppModule {}\n`,
      "utf8",
    );
  }
}
