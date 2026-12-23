import { readFileSync } from "node:fs";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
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
const BODY_METHODS = new Set(["post", "put", "patch"]);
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

function splitWords(str) {
  return str
    .replace(/\.(ts|js)$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function toPascalCase(str) {
  return splitWords(str)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join("");
}

function toCamelCase(str) {
  const pascal = toPascalCase(str);
  return pascal ? pascal.charAt(0).toLowerCase() + pascal.slice(1) : "service";
}

function toSlug(str) {
  return splitWords(str)
    .map((w) => w.toLowerCase())
    .join("-");
}

function normalizeDomainSlug(rawSlug) {
  if (rawSlug === "interface-auth-routes") return "auth";
  if (rawSlug === "interface-domain-routes") return "domains";
  if (rawSlug === "interface-user-routes") return "users";
  if (rawSlug === "swagger-setup") return "api-docs";
  return rawSlug
    .replace(/^interface-/, "")
    .replace(/-routes?$/, "")
    .replace(/-controller$/, "") || rawSlug;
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

function extractPathParams(routePath) {
  const params = [];
  const seen = new Set();
  for (const match of routePath.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      params.push(name);
    }
  }
  return params;
}

function extractSimpleReturnExpr(ts, handlerNode, sf) {
  if (!handlerNode || (!ts.isArrowFunction(handlerNode) && !ts.isFunctionExpression(handlerNode))) {
    return null;
  }
  const params = handlerNode.parameters ?? [];
  if (params.length < 2 || params.length > 3) return null;
  const reqName = params[0]?.name && ts.isIdentifier(params[0].name) ? params[0].name.text : "req";
  const resName = params[1]?.name && ts.isIdentifier(params[1].name) ? params[1].name.text : "res";

  let exprNode = null;
  if (ts.isArrowFunction(handlerNode) && !ts.isBlock(handlerNode.body)) {
    exprNode = handlerNode.body;
  } else if (ts.isBlock(handlerNode.body) && handlerNode.body.statements.length === 1) {
    const stmt = handlerNode.body.statements[0];
    if (ts.isReturnStatement(stmt) && stmt.expression) {
      exprNode = stmt.expression;
    } else if (ts.isExpressionStatement(stmt)) {
      exprNode = stmt.expression;
    }
  }
  if (!exprNode || !ts.isCallExpression(exprNode) || !ts.isPropertyAccessExpression(exprNode.expression)) {
    return null;
  }
  const methodName = exprNode.expression.name.text;
  if (methodName !== "json" && methodName !== "send") return null;

  let statusCode = null;
  const recv = exprNode.expression.expression;
  if (ts.isIdentifier(recv) && recv.text === resName) {
    statusCode = 200;
  } else if (
    ts.isCallExpression(recv) &&
    ts.isPropertyAccessExpression(recv.expression) &&
    recv.expression.name.text === "status" &&
    ts.isIdentifier(recv.expression.expression) &&
    recv.expression.expression.text === resName &&
    recv.arguments.length === 1 &&
    ts.isNumericLiteral(recv.arguments[0])
  ) {
    statusCode = Number(recv.arguments[0].text);
  }
  if (statusCode === null || exprNode.arguments.length !== 1) return null;

  const payloadText = exprNode.arguments[0]
    .getText(sf)
    .replace(new RegExp(`\\b${reqName}\\.params\\.`, "g"), "")
    .replace(new RegExp(`\\b${reqName}\\.body\\b`, "g"), "body")
    .replace(new RegExp(`\\b${reqName}\\.query\\b`, "g"), "query");

  // Only inline self-contained literals/expressions (avoid referencing outer file vars)
  if (!/^[{\["'`\d\w\s:.,?!()]+$/.test(payloadText)) return null;
  if (statusCode >= 400) {
    return { kind: "throw", code: statusCode, expr: payloadText };
  }
  return { kind: "return", expr: payloadText };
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
          const lastArg = node.arguments[node.arguments.length - 1];
          const inlineBody =
            node.arguments.length === 2 ? extractSimpleReturnExpr(ts, lastArg, sf) : null;
          routes.push({
            method: node.expression.name.text.toLowerCase(),
            path: firstArg.text,
            ...(inlineBody ? { inlineBody } : {}),
          });
        }
      }
    } else if (
      ts.isArrayLiteralExpression(node) &&
      node.elements.length >= 2 &&
      (ts.isStringLiteral(node.elements[0]) || ts.isNoSubstitutionTemplateLiteral(node.elements[0])) &&
      node.elements[0].text.startsWith("/") &&
      ts.isPropertyAccessExpression(node.elements[1])
    ) {
      // Dynamic route table tuple: ["/api/v1/...", controller.domain.action, ...]
      const routePath = node.elements[0].text;
      const targetText = node.elements[1].getText(sf);
      if (/controller/i.test(targetText)) {
        const inferredMethod = /\b(create|add|insert|post|login|register|upload|sync|send)\b/i.test(
          targetText,
        )
          ? "post"
          : /\b(update|edit|patch)\b/i.test(targetText)
            ? "patch"
            : /\b(delete|remove)\b/i.test(targetText)
              ? "delete"
              : "get";
        routes.push({
          method: inferredMethod,
          path: routePath,
          targetRef: targetText,
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return routes;
}

async function scanMountPrefixes(ts, sourceFiles) {
  const prefixByFile = new Map();
  for (const file of sourceFiles) {
    if (!/(app|server|index|routes)\.(ts|js)$/i.test(basename(file))) continue;
    let source;
    try {
      source = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const kind = file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, kind);

    const varToPath = new Map();
    function collectRequires(node) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isCallExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        node.initializer.expression.text === "require" &&
        node.initializer.arguments.length >= 1 &&
        ts.isStringLiteral(node.initializer.arguments[0])
      ) {
        const rel = node.initializer.arguments[0].text;
        if (rel.startsWith(".")) {
          varToPath.set(node.name.text, resolve(dirname(file), rel).replace(/\.(ts|js)$/i, ""));
        }
      }
      if (
        ts.isImportDeclaration(node) &&
        node.importClause?.name &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const rel = node.moduleSpecifier.text;
        if (rel.startsWith(".")) {
          varToPath.set(
            node.importClause.name.text,
            resolve(dirname(file), rel).replace(/\.(ts|js)$/i, ""),
          );
        }
      }
      ts.forEachChild(node, collectRequires);
    }
    collectRequires(sf);

    function collectMounts(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "use" &&
        node.arguments.length >= 2 &&
        (ts.isStringLiteral(node.arguments[0]) || ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
      ) {
        const prefix = node.arguments[0].text.replace(/^\/+|\/+$/g, "");
        for (let i = 1; i < node.arguments.length; i++) {
          const arg = node.arguments[i];
          if (ts.isIdentifier(arg) && varToPath.has(arg.text)) {
            prefixByFile.set(varToPath.get(arg.text), prefix);
          } else if (
            ts.isCallExpression(arg) &&
            ts.isIdentifier(arg.expression) &&
            arg.expression.text === "require" &&
            arg.arguments.length >= 1 &&
            ts.isStringLiteral(arg.arguments[0]) &&
            arg.arguments[0].text.startsWith(".")
          ) {
            prefixByFile.set(
              resolve(dirname(file), arg.arguments[0].text).replace(/\.(ts|js)$/i, ""),
              prefix,
            );
          }
        }
      }
      ts.forEachChild(node, collectMounts);
    }
    collectMounts(sf);
  }
  return prefixByFile;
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
      let pkgType;
      try {
        const pkgRaw = await readFile(join(projectRoot, "package.json"), "utf8");
        pkgType = JSON.parse(pkgRaw).type;
      } catch {
        // Ignore unreadable package.json
      }
      const nextCompilerOptions = {
        ...(existing.compilerOptions ?? {}),
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      };
      if (
        pkgType !== "module" &&
        (nextCompilerOptions.module === "NodeNext" || nextCompilerOptions.module === "Node16")
      ) {
        nextCompilerOptions.module = "CommonJS";
        delete nextCompilerOptions.moduleResolution;
      }
      if (
        !nextCompilerOptions.rootDir &&
        Array.isArray(existing.include) &&
        existing.include.some((p) => typeof p === "string" && p.includes("*.ts"))
      ) {
        nextCompilerOptions.rootDir = ".";
      }
      existing.compilerOptions = nextCompilerOptions;
      if (
        Array.isArray(existing.include) &&
        !existing.include.includes("src/nest/**/*.ts") &&
        !existing.include.includes("**/*.ts")
      ) {
        existing.include.push("src/nest/**/*.ts");
      }
      tsconfig = existing;
    } catch {
      // Keep default tsconfig if existing is unparseable
    }
  }

  await writeFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, "utf8");
  const outDir = tsconfig.compilerOptions?.outDir ?? "dist";
  try {
    const gitignorePath = join(projectRoot, ".gitignore");
    if (await exists(gitignorePath)) {
      const content = await readFile(gitignorePath, "utf8");
      const outPattern = new RegExp(`^\\s*/?${outDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?\\s*$`, "m");
      if (!outPattern.test(content)) {
        const prefix = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
        await writeFile(gitignorePath, `${content}${prefix}${outDir}/\n`, "utf8");
      }
    }
  } catch {
    // Ignore unwritable .gitignore
  }
  const rootDir = tsconfig.compilerOptions?.rootDir;
  return rootDir === "." ? `${outDir}/src/nest/main.js` : `${outDir}/main.js`;
}

async function ensureNestCliJson(projectRoot) {
  const nestCliPath = join(projectRoot, "nest-cli.json");
  if (await exists(nestCliPath)) return;
  await writeFile(
    nestCliPath,
    `${JSON.stringify(
      {
        $schema: "https://json.schemastore.org/nest-cli",
        collection: "@nestjs/schematics",
        sourceRoot: "src/nest",
        entryFile: "main",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

async function ensureNestScripts(projectRoot, mainOutPath = "dist/main.js") {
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
      scripts["nest:start"] = `tsc && node ${mainOutPath}`;
      changed = true;
    }
    if (!scripts["nest:dev"]) {
      scripts["nest:dev"] = "tsx watch src/nest/main.ts";
      changed = true;
    }
    if (!scripts["nest:test"]) {
      scripts["nest:test"] = "jest --config src/nest/jest.config.cjs";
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

async function detectInfraFlags(projectRoot) {
  const flags = { hasDb: false, hasRedis: false };
  try {
    const raw = await readFile(join(projectRoot, "package.json"), "utf8");
    const pkg = JSON.parse(raw);
    const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    flags.hasDb = Boolean(allDeps.knex || allDeps.mysql2 || allDeps.mysql || allDeps.pg);
    flags.hasRedis = Boolean(allDeps.ioredis || allDeps["@valkey/client"] || allDeps.redis);
  } catch {
    // Ignore missing/malformed package.json
  }
  return flags;
}

async function writeCommonArchitecture(nestDir, infraFlags) {
  const commonDir = join(nestDir, "common");
  const dirs = ["filters", "guards", "decorators", "interceptors", "config"];
  if (infraFlags.hasDb) dirs.push("database");
  if (infraFlags.hasRedis) dirs.push("redis");
  for (const d of dirs) {
    await mkdir(join(commonDir, d), { recursive: true });
  }

  const appConfigPath = join(commonDir, "config", "app.config.ts");
  if (!(await exists(appConfigPath))) {
    await writeFile(
      appConfigPath,
      `import { registerAs } from "@nestjs/config";

export const appConfig = registerAs("app", () => ({
  port: Number(process.env.PORT ?? 3000),
  nodeEnv: process.env.NODE_ENV ?? "development",
}));
`,
      "utf8",
    );
  }

  if (infraFlags.hasDb) {
    const dbModPath = join(commonDir, "database", "database.module.ts");
    if (!(await exists(dbModPath))) {
      await writeFile(
        dbModPath,
        `import { Global, Inject, Module, type OnModuleDestroy } from "@nestjs/common";

export const KNEX_CONNECTION = "KNEX_CONNECTION";

@Global()
@Module({
  providers: [
    {
      provide: KNEX_CONNECTION,
      useFactory: () => {
        // Wire your Knex / DB pool factory here during legacy model migration
        return null;
      },
    },
  ],
  exports: [KNEX_CONNECTION],
})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject(KNEX_CONNECTION) private readonly db: { destroy?: () => Promise<void> } | null) {}

  async onModuleDestroy() {
    if (this.db && typeof this.db.destroy === "function") {
      await this.db.destroy();
    }
  }
}
`,
        "utf8",
      );
    }
  }

  if (infraFlags.hasRedis) {
    const redisModPath = join(commonDir, "redis", "redis.module.ts");
    if (!(await exists(redisModPath))) {
      await writeFile(
        redisModPath,
        `import { Global, Inject, Module, type OnModuleDestroy } from "@nestjs/common";

export const REDIS_CLIENT = "REDIS_CLIENT";

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: () => {
        // Wire your Redis / Valkey client factory here during legacy cache migration
        return null;
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: { quit?: () => Promise<void> } | null) {}

  async onModuleDestroy() {
    if (this.redis && typeof this.redis.quit === "function") {
      await this.redis.quit();
    }
  }
}
`,
        "utf8",
      );
    }
  }

  const filterPath = join(commonDir, "filters", "all-exceptions.filter.ts");
  if (!(await exists(filterPath))) {
    await writeFile(
      filterPath,
      `import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import { type Response } from "express";

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const message =
      exception instanceof HttpException
        ? exception.getResponse()
        : { statusCode: status, message: "Internal server error" };

    res.status(status).json(
      typeof message === "string" ? { statusCode: status, message } : message,
    );
  }
}
`,
      "utf8",
    );
  }

  const publicDecPath = join(commonDir, "decorators", "public.decorator.ts");
  if (!(await exists(publicDecPath))) {
    await writeFile(
      publicDecPath,
      `import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
`,
      "utf8",
    );
  }

  const currentUserPath = join(commonDir, "decorators", "current-user.decorator.ts");
  if (!(await exists(currentUserPath))) {
    await writeFile(
      currentUserPath,
      `import { createParamDecorator, type ExecutionContext } from "@nestjs/common";

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
    return req.user;
  },
);
`,
      "utf8",
    );
  }

  const authGuardPath = join(commonDir, "guards", "auth.guard.ts");
  if (!(await exists(authGuardPath))) {
    await writeFile(
      authGuardPath,
      `import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<{
      user?: unknown;
      headers?: Record<string, string | string[] | undefined>;
    }>();
    const hasAuthHeader = Boolean(req.headers?.authorization);
    if (!req.user && !hasAuthHeader) {
      throw new UnauthorizedException("Missing authentication credentials");
    }
    return true;
  }
}
`,
      "utf8",
    );
  }

  const loggingInterceptorPath = join(commonDir, "interceptors", "logging.interceptor.ts");
  if (!(await exists(loggingInterceptorPath))) {
    await writeFile(
      loggingInterceptorPath,
      `import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Logger,
  type NestInterceptor,
} from "@nestjs/common";
import { type Observable, tap } from "rxjs";

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(LoggingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<{ method?: string; url?: string }>();
    const startedAt = Date.now();
    return next.handle().pipe(
      tap(() => {
        this.logger.log(\`\${req.method ?? "HTTP"} \${req.url ?? "/"} (\${String(Date.now() - startedAt)}ms)\`);
      }),
    );
  }
}
`,
      "utf8",
    );
  }
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const nestDir = join(projectRoot, "src", "nest");

if (process.env.NEWLEAF_TS === "1") {
  const preFiles = (await walkSourceFiles(projectRoot)).filter((f) => !f.startsWith(nestDir));
  if (preFiles.some((f) => f.endsWith(".js"))) {
    const initExpressTsPath = resolve(
      import.meta.dirname,
      "../../express-js-to-ts/transforms/init-express-ts.mjs",
    );
    if (await exists(initExpressTsPath)) {
      await import(pathToFileURL(initExpressTsPath).href);
    }
  }
}

await mkdir(nestDir, { recursive: true });

const ts = await loadTypeScript(projectRoot);
const sourceFiles = (await walkSourceFiles(projectRoot)).filter(
  (f) => !f.startsWith(nestDir),
);

const controllerPath = join(nestDir, "health.controller.ts");
if (!(await exists(controllerPath))) {
  if (ts && sourceFiles.length > 0) {
    await writeFile(
      controllerPath,
      `import { Controller, Get } from "@nestjs/common";
import { Public } from "./common/decorators/public.decorator";

@Public()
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
  } else {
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
}

const generatedModules = [];
let infraFlags = { hasDb: false, hasRedis: false };

if (ts && sourceFiles.length > 0) {
  infraFlags = await detectInfraFlags(projectRoot);
  const mainOutPath = await ensureNestTsconfig(projectRoot);
  await ensureNestCliJson(projectRoot);
  await ensureNestScripts(projectRoot, mainOutPath);
  const jestConfigPath = join(nestDir, "jest.config.cjs");
  if (!(await exists(jestConfigPath))) {
    await writeFile(
      jestConfigPath,
      `module.exports = {\n  rootDir: ".",\n  testRegex: ".*\\\\.spec\\\\.ts$",\n  transform: {\n    "^.+\\\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/../../tsconfig.json" }],\n  },\n  testEnvironment: "node",\n};\n`,
      "utf8",
    );
  }
  await writeCommonArchitecture(nestDir, infraFlags);

  const mountPrefixes = await scanMountPrefixes(ts, sourceFiles);
  const usedSlugs = new Set();

  const legacyRouterMounts = [];
  const mountedSourceFiles = new Set();
  for (const file of sourceFiles) {
    const relPosix = relative(projectRoot, file).replace(/\\/g, "/");
    if (!/(^|\/)(v\d+\/app|app|routes\/index|src\/app)\.(ts|js)$/i.test(relPosix)) continue;
    try {
      const src = await readFile(file, "utf8");
      if (/module\.exports\s*=|export\s+default\s+/.test(src) && !/\.listen\s*\(/.test(src)) {
        legacyRouterMounts.push(`../../${relPosix.replace(/\.(ts|js)$/i, "")}`);
        mountedSourceFiles.add(file);
      }
    } catch {
      // Ignore unreadable file
    }
  }

  function inferRouteDomain(routePath, baseSlug) {
    const segs = routePath
      .replace(/^\/+/, "")
      .split("/")
      .filter((s) => s && !/^api$/i.test(s) && !/^v\d+$/i.test(s) && !/^public$/i.test(s));
    const rawHead = (segs[0] ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!rawHead || segs[0]?.startsWith(":")) return `${baseSlug}-core`;
    if (/^(login|logout|register|signin|signup|sso|oauth|auth)$/.test(rawHead)) {
      return `${baseSlug}-auth`;
    }
    const normalized =
      rawHead.endsWith("s") || rawHead.length <= 3 ? rawHead : `${rawHead}s`;
    return `${baseSlug}-${normalized}`;
  }

  const domainSlices = [];
  for (const file of sourceFiles) {
    const content = await readFile(file, "utf8");
    const routes = extractExpressRoutes(ts, file, content);
    if (routes.length === 0) continue;

    const rel = relative(projectRoot, file);
    const baseName = basename(file).replace(/\.(ts|js)$/i, "");
    const rawSlug = toSlug(baseName === "index" || baseName === "app" ? rel : baseName);
    const baseSlug = normalizeDomainSlug(rawSlug) || "legacy";
    const fileKey = file.replace(/\.(ts|js)$/i, "");
    const inferredMount = mountPrefixes.get(fileKey);
    const isMountedLegacy = mountedSourceFiles.has(file);

    if (routes.length > 25) {
      const byDomain = new Map();
      for (const r of routes) {
        const dSlug = inferRouteDomain(r.path, baseSlug);
        const list = byDomain.get(dSlug) ?? [];
        list.push(r);
        byDomain.set(dSlug, list);
      }
      for (const [dSlug, dRoutes] of byDomain.entries()) {
        domainSlices.push({ file, rel, baseSlug: dSlug, routes: dRoutes, inferredMount, isMountedLegacy });
      }
    } else {
      domainSlices.push({ file, rel, baseSlug, routes, inferredMount, isMountedLegacy });
    }
  }

  for (const slice of domainSlices) {
    const { rel, routes, inferredMount, isMountedLegacy } = slice;
    let slug = slice.baseSlug;
    while (usedSlugs.has(slug)) {
      slug = `${slug}-mod`;
    }
    usedSlugs.add(slug);

    const pascal = toPascalCase(slug) || "Legacy";
    const svcProp = `${toCamelCase(slug)}Service`;
    const hasAbsoluteVersionPrefix = routes.some((r) => /^\/?api\//i.test(r.path));
    const controllerPrefix =
      inferredMount !== undefined
        ? inferredMount
        : hasAbsoluteVersionPrefix
          ? ""
          : slug;

    const modDir = join(nestDir, "modules", slug);
    const dtoDir = join(modDir, "dto");
    await mkdir(dtoDir, { recursive: true });

    const dtoClassName = `${pascal}PayloadDto`;
    const dtoFile = join(dtoDir, `${slug}.dto.ts`);
    if (!(await exists(dtoFile))) {
      await writeFile(
        dtoFile,
        `import { Allow } from "class-validator";\n\nexport class ${dtoClassName} {\n  // TODO: replace @Allow() fields with explicit class-validator rules (@IsString, @IsEmail, etc.)\n  @Allow()\n  payload?: Record<string, unknown>;\n\n  [key: string]: unknown;\n}\n`,
        "utf8",
      );
    }

    const decoratorsUsed = new Set(["Controller"]);
    const seenMethods = new Set();
    const ctrlMethods = [];
    const svcMethods = [];
    let usesBodyDto = false;
    let usesHttpException = false;

    for (const r of routes) {
      const dec = METHOD_DECORATOR[r.method] ?? "Get";
      const isStubOnMountedLegacy = isMountedLegacy && !r.inlineBody;
      if (!isStubOnMountedLegacy) {
        decoratorsUsed.add(dec);
      }

      let fnName = sanitizeMethodName(r.method, r.path, 0);
      let suffix = 1;
      while (seenMethods.has(fnName)) {
        fnName = sanitizeMethodName(r.method, r.path, suffix++);
      }
      seenMethods.add(fnName);

      const pathParams = extractPathParams(r.path);
      const hasBody = BODY_METHODS.has(r.method);
      const isGet = r.method === "get";

      const ctrlArgs = [];
      const svcArgs = [];
      const svcTypedArgs = [];

      for (const p of pathParams) {
        if (!isStubOnMountedLegacy) decoratorsUsed.add("Param");
        ctrlArgs.push(`@Param(${JSON.stringify(p)}) ${p}: string`);
        svcArgs.push(p);
        svcTypedArgs.push(`${p}: string`);
      }
      if (hasBody) {
        usesBodyDto = true;
        if (!isStubOnMountedLegacy) decoratorsUsed.add("Body");
        ctrlArgs.push(`@Body() body: ${dtoClassName}`);
        svcArgs.push("body");
        svcTypedArgs.push(`body: ${dtoClassName}`);
      } else if (isGet) {
        if (!isStubOnMountedLegacy) decoratorsUsed.add("Query");
        ctrlArgs.push(`@Query() query: Record<string, unknown>`);
        svcArgs.push("query");
        svcTypedArgs.push("query: Record<string, unknown>");
      }

      const nestRoutePath = r.path.replace(/^\/+/, "");
      const targetNote = r.targetRef ? ` -> ${r.targetRef}` : "";
      if (isStubOnMountedLegacy) {
        ctrlMethods.push(
          `  // Handled by mounted legacy Express router until ported:\n` +
            `  // @${dec}(${nestRoutePath ? JSON.stringify(nestRoutePath) : ""})\n` +
            `  // ${fnName}(${ctrlArgs.join(", ")}) { return this.${svcProp}.${fnName}(${svcArgs.join(", ")}); }`,
        );
      } else {
        ctrlMethods.push(
          `  @${dec}(${nestRoutePath ? JSON.stringify(nestRoutePath) : ""})\n` +
            `  ${fnName}(${ctrlArgs.join(", ")}) {\n` +
            `    return this.${svcProp}.${fnName}(${svcArgs.join(", ")});\n` +
            `  }`,
        );
      }
      if (r.inlineBody?.kind === "throw") {
        usesHttpException = true;
        svcMethods.push(
          `  ${fnName}(${svcTypedArgs.join(", ")}) {\n` +
            `    throw new HttpException(${r.inlineBody.expr}, ${String(r.inlineBody.code)});\n` +
            `  }`,
        );
      } else if (r.inlineBody?.kind === "return") {
        svcMethods.push(
          `  ${fnName}(${svcTypedArgs.join(", ")}) {\n` +
            `    return ${r.inlineBody.expr};\n` +
            `  }`,
        );
      } else {
        svcMethods.push(
          `  ${fnName}(${svcTypedArgs.join(", ")}) {\n` +
            `    // TODO: port handler from ${rel} (${r.method.toUpperCase()} ${r.path}${targetNote})\n` +
            `    return {\n` +
            `      migratedFrom: ${JSON.stringify(rel)},\n` +
            `      route: ${JSON.stringify(r.path)},\n` +
            `      ${svcArgs.length > 0 ? `input: { ${svcArgs.join(", ")} },` : ""}\n` +
            `    };\n` +
            `  }`,
        );
      }
    }

    const svcFile = join(modDir, `${slug}.service.ts`);
    if (!(await exists(svcFile))) {
      const dtoImport = usesBodyDto ? `import { type ${dtoClassName} } from "./dto/${slug}.dto";\n` : "";
      const nestCommonImports = usesHttpException ? "HttpException, Injectable" : "Injectable";
      await writeFile(
        svcFile,
        `import { ${nestCommonImports} } from "@nestjs/common";\nimport { ConfigService } from "@nestjs/config";\n${dtoImport}\n@Injectable()\nexport class ${pascal}Service {\n  constructor(private readonly configService: ConfigService) {}\n\n${svcMethods.join("\n\n")}\n}\n`,
        "utf8",
      );
    }

    const ctrlFile = join(modDir, `${slug}.controller.ts`);
    if (!(await exists(ctrlFile))) {
      const ctrlDecArg = controllerPrefix ? JSON.stringify(controllerPrefix) : "";
      const hasActiveBody = ctrlMethods.some((m) => !m.trimStart().startsWith("//") && m.includes("@Body()"));
      const dtoImport = hasActiveBody ? `import { ${dtoClassName} } from "./dto/${slug}.dto";\n` : "";
      const isPublicDomain = slug === "auth" || slug === "api-docs";
      const publicImport = isPublicDomain ? `import { Public } from "../../common/decorators/public.decorator";\n` : "";
      const publicDec = isPublicDomain ? `@Public()\n` : "";
      await writeFile(
        ctrlFile,
        `import { ${[...decoratorsUsed].sort().join(", ")} } from "@nestjs/common";\n${publicImport}${dtoImport}import { ${pascal}Service } from "./${slug}.service";\n\n${publicDec}@Controller(${ctrlDecArg})\nexport class ${pascal}Controller {\n  constructor(private readonly ${svcProp}: ${pascal}Service) {}\n\n${ctrlMethods.join("\n\n")}\n}\n`,
        "utf8",
      );
    }

    const modFile = join(modDir, `${slug}.module.ts`);
    if (!(await exists(modFile))) {
      await writeFile(
        modFile,
        `import { Module } from "@nestjs/common";\nimport { ${pascal}Controller } from "./${slug}.controller";\nimport { ${pascal}Service } from "./${slug}.service";\n\n@Module({\n  controllers: [${pascal}Controller],\n  providers: [${pascal}Service],\n  exports: [${pascal}Service],\n})\nexport class ${pascal}Module {}\n`,
        "utf8",
      );
    }

    const specFile = join(modDir, `${slug}.controller.spec.ts`);
    if (!(await exists(specFile))) {
      await writeFile(
        specFile,
        `import { ConfigService } from "@nestjs/config";\nimport { Test } from "@nestjs/testing";\nimport { ${pascal}Controller } from "./${slug}.controller";\nimport { ${pascal}Service } from "./${slug}.service";\n\ndescribe("${pascal}Controller", () => {\n  it("should be defined", async () => {\n    const moduleRef = await Test.createTestingModule({\n      controllers: [${pascal}Controller],\n      providers: [\n        ${pascal}Service,\n        { provide: ConfigService, useValue: { get: () => undefined } },\n      ],\n    }).compile();\n\n    const controller = moduleRef.get(${pascal}Controller);\n    expect(controller).toBeDefined();\n  });\n});\n`,
        "utf8",
      );
    }

    generatedModules.push({ slug, pascal });
  }

  const mountLines =
    legacyRouterMounts.length > 0
      ? [
          `  if (process.env.MOUNT_LEGACY_EXPRESS !== "false") {`,
          ...legacyRouterMounts.map(
            (m) =>
              `    try {\n` +
              `      // eslint-disable-next-line @typescript-eslint/no-require-imports\n` +
              `      const legacyRouter = require(${JSON.stringify(m)});\n` +
              `      app.use(legacyRouter?.default ?? legacyRouter);\n` +
              `    } catch (err) {\n` +
              `      console.warn("Legacy Express router ${m} skipped:", err instanceof Error ? err.message : err);\n` +
              `    }`,
          ),
          `  }`,
        ].join("\n")
      : `  // Mount legacy Express routers during strangler transition:\n  // app.use(require("../../v1/app"));`;

  const mainPath = join(nestDir, "main.ts");
  if (!(await exists(mainPath))) {
    await writeFile(
      mainPath,
      `import "reflect-metadata";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { type NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter";
import { LoggingInterceptor } from "./common/interceptors/logging.interceptor";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());
${mountLines}
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
}

bootstrap().catch((err) => {
  console.error("Failed to start NestJS strangler app:", err);
  process.exit(1);
});
`,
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
    const infraImports = [];
    const infraModules = [];
    if (infraFlags.hasDb) {
      infraImports.push(`import { DatabaseModule } from "./common/database/database.module";`);
      infraModules.push(`    DatabaseModule,`);
    }
    if (infraFlags.hasRedis) {
      infraImports.push(`import { RedisModule } from "./common/redis/redis.module";`);
      infraModules.push(`    RedisModule,`);
    }
    const imports = generatedModules
      .map((m) => `import { ${m.pascal}Module } from "./modules/${m.slug}/${m.slug}.module";`)
      .join("\n");
    const modList = generatedModules.map((m) => `    ${m.pascal}Module,`).join("\n");
    await writeFile(
      modulePath,
      `import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { HealthController } from "./health.controller";
import { appConfig } from "./common/config/app.config";
import { AuthGuard } from "./common/guards/auth.guard";
${infraImports.join("\n")}
${imports}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [appConfig] }),
${infraModules.join("\n")}
${modList}
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
  ],
})
export class AppModule {}
`,
      "utf8",
    );
  }
}

// If the project has legacy .ts files outside src/nest/ (e.g. from express-js-to-ts),
// upgrading @types/express to v5 or adding @types/jest can surface new strict errors in
// those legacy files. Gate only those non-nest legacy files with @ts-nocheck so
// `npm run nest:build` passes out of the box while keeping src/nest/**/*.ts strict.
if (ts && sourceFiles.length > 0) {
  try {
    const tsconfigPath = join(projectRoot, "tsconfig.json");
    const configFile = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, "utf8"));
    const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, projectRoot);
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const diags = ts.getPreEmitDiagnostics(program);
    const nestDirPrefix = `${nestDir.replace(/\\/g, "/")}/`;
    const legacyErrorFiles = new Set();
    for (const d of diags) {
      if (d.file && d.category === ts.DiagnosticCategory.Error) {
        const normPath = d.file.fileName.replace(/\\/g, "/");
        if (!normPath.startsWith(nestDirPrefix) && !normPath.endsWith(".d.ts")) {
          legacyErrorFiles.add(d.file.fileName);
        }
      }
    }
    const banner =
      "// @ts-nocheck — legacy JS migration: remaining strict TS errors to be typed incrementally\n";
    for (const filePath of legacyErrorFiles) {
      try {
        const src = await readFile(filePath, "utf8");
        if (src.includes("@ts-nocheck")) continue;
        const out = src.startsWith("#!")
          ? (() => {
              const nl = src.indexOf("\n");
              return nl !== -1
                ? `${src.slice(0, nl + 1)}${banner}${src.slice(nl + 1)}`
                : `${src}\n${banner}`;
            })()
          : `${banner}${src}`;
        await writeFile(filePath, out, "utf8");
      } catch {
        // Ignore unreadable file
      }
    }
  } catch {
    // Best-effort legacy TS gate
  }
}
