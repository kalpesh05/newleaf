import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { NewLeafError } from "../errors.js";
import { createLlmProvider, type LlmProvider } from "../llm/provider.js";
import { redactSecrets, type Logger } from "../logger.js";
import { runCommand } from "../run-command.js";
import type { VerifyResult } from "../types.js";
import { HttpRecordedExchangeSchema, replayHttpExchanges } from "../verify/replay.js";

const PortModuleLlmOutputSchema = z.object({
  controller: z.string().min(1).optional(),
  service: z.string().min(1).optional(),
  dto: z.string().min(1).optional(),
  module: z.string().min(1).optional(),
  spec: z.string().min(1).optional(),
  summary: z.string().optional(),
});

export type PortModuleLlmOutput = z.infer<typeof PortModuleLlmOutputSchema>;

export interface PortModuleOptions {
  projectRoot: string;
  moduleSlug: string;
  llm?: LlmProvider;
  dryRun?: boolean;
  skipVerify?: boolean;
  maxRepairAttempts?: number;
  replayBaseUrl?: string;
  exchangesFile?: string;
  fetchFn?: typeof fetch;
  logger?: Logger;
}

export interface TokenUsageSummary {
  provider: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface PortModuleResult {
  moduleSlug: string;
  moduleDir: string;
  referencedLegacyFiles: string[];
  updatedFiles: string[];
  attempts: number;
  verified: boolean;
  verifyResults: VerifyResult[];
  replayResult?: VerifyResult;
  tokenUsage: TokenUsageSummary;
  summary: string;
  dryRun: boolean;
  proposed?: PortModuleLlmOutput;
}

export async function listNestModules(projectRoot: string): Promise<string[]> {
  const modulesDir = join(resolve(projectRoot), "src", "nest", "modules");
  if (!existsSync(modulesDir)) return [];
  const entries = await readdir(modulesDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

function parseJsonFromLlm(rawText: string): PortModuleLlmOutput {
  const trimmed = rawText.trim();
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(candidate);
  } catch (error) {
    throw new NewLeafError({
      code: "E_COMMAND_FAILED",
      message: "LLM response for module porting was not valid JSON.",
      likelyCause: "The model returned prose or malformed JSON instead of the requested JSON object.",
      nextStep: "Re-run `newleaf port --module <slug>` or use a model that supports structured JSON output.",
      cause: error,
    });
  }

  const validated = PortModuleLlmOutputSchema.safeParse(parsedRaw);
  if (!validated.success) {
    const details = validated.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new NewLeafError({
      code: "E_COMMAND_FAILED",
      message: `LLM response failed schema validation: ${details}`,
      likelyCause: "One or more fields in the LLM output had an unexpected type or empty string.",
      nextStep: "Re-run `newleaf port --module <slug>`.",
      cause: validated.error,
    });
  }

  return validated.data;
}

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function resolveLegacyImportPath(
  fromFileAbs: string,
  specifier: string,
  projectRoot: string,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(fromFileAbs), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.js`,
    join(base, "index.ts"),
    join(base, "index.js"),
  ];
  for (const cand of candidates) {
    if (existsSync(cand)) {
      return relative(projectRoot, cand).replace(/\\/g, "/");
    }
  }
  return undefined;
}

async function collectLegacyContext(
  projectRoot: string,
  serviceSource: string,
  controllerSource: string,
): Promise<{ legacyFiles: string[]; snippets: string[] }> {
  const combined = `${serviceSource}\n${controllerSource}`;
  const relSet = new Set<string>();

  const todoRegex = /port handler from\s+([^\s(]+)(?:\s*\(([^)]*)\))?/g;
  for (const m of combined.matchAll(todoRegex)) {
    if (m[1]) relSet.add(m[1]);
  }

  const migratedFromRegex = /migratedFrom:\s*"([^"]+)"/g;
  for (const m of combined.matchAll(migratedFromRegex)) {
    if (m[1]) relSet.add(m[1]);
  }

  const targetSymbols = new Set<string>();
  const targetRefRegex = /->\s*([A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)?/g;
  for (const m of combined.matchAll(targetRefRegex)) {
    if (m[1]) targetSymbols.add(m[1]);
  }

  const extraRelSet = new Set<string>();
  for (const rel of relSet) {
    const abs = resolve(projectRoot, rel);
    const src = await readIfExists(abs);
    if (!src) continue;

    // Resolve local require/import targets referenced by controller symbols
    for (const sym of targetSymbols) {
      const reqMatch = new RegExp(
        `(?:const|let|var)\\s+(?:\\{[^}]*\\b${sym}\\b[^}]*\\}|${sym})\\s*=\\s*require\\(\\s*["']([^"']+)["']\\s*\\)`,
      ).exec(src);
      const impMatch = new RegExp(
        `import\\s+(?:[^;]*\\b${sym}\\b[^;]*)\\s+from\\s+["']([^"']+)["']`,
      ).exec(src);
      const spec = reqMatch?.[1] ?? impMatch?.[1];
      if (spec) {
        const resolvedRel = resolveLegacyImportPath(abs, spec, projectRoot);
        if (resolvedRel) extraRelSet.add(resolvedRel);
      }
    }
  }

  const allRels = [...new Set([...relSet, ...extraRelSet])];
  const snippets: string[] = [];
  for (const rel of allRels.slice(0, 6)) {
    const content = await readIfExists(resolve(projectRoot, rel));
    if (content) {
      snippets.push(`--- Legacy file: ${rel} ---\n${redactSecrets(content).slice(0, 12000)}`);
    }
  }

  return { legacyFiles: allRels, snippets };
}

async function runModuleChecks(
  projectRoot: string,
  logger?: Logger,
): Promise<{ ok: boolean; results: VerifyResult[]; failureText: string }> {
  let scripts: Record<string, string> = {};
  try {
    const pkgRaw = await readFile(join(projectRoot, "package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
    scripts = pkg.scripts ?? {};
  } catch {
    // Use fallback tsc command
  }

  const results: VerifyResult[] = [];
  const failureParts: string[] = [];

  const buildCmd = scripts["nest:build"] ? "npm run nest:build" : "npx tsc --noEmit";
  const buildStarted = Date.now();
  const [buildBin, ...buildArgs] = buildCmd.split(/\s+/);
  const buildRes = await runCommand(buildBin ?? "npx", buildArgs, {
    cwd: projectRoot,
    ...(logger !== undefined ? { logger } : {}),
  });
  const buildOk = buildRes.exitCode === 0;
  results.push({
    verifier: "typecheck",
    status: buildOk ? "pass" : "fail",
    command: buildCmd,
    durationMs: Date.now() - buildStarted,
    logPath: "",
    failures: buildOk
      ? []
      : [{ message: (buildRes.stderr || buildRes.stdout || "nest:build failed").slice(0, 4000) }],
  });
  if (!buildOk) {
    failureParts.push(`[nest:build]\n${(buildRes.stderr || buildRes.stdout).slice(0, 4000)}`);
  }

  if (buildOk && scripts["nest:test"]) {
    const testStarted = Date.now();
    const testRes = await runCommand("npm", ["run", "nest:test"], {
      cwd: projectRoot,
      ...(logger !== undefined ? { logger } : {}),
    });
    const testOk = testRes.exitCode === 0;
    results.push({
      verifier: "test",
      status: testOk ? "pass" : "fail",
      command: "npm run nest:test",
      durationMs: Date.now() - testStarted,
      logPath: "",
      failures: testOk
        ? []
        : [{ message: (testRes.stderr || testRes.stdout || "nest:test failed").slice(0, 4000) }],
    });
    if (!testOk) {
      failureParts.push(`[nest:test]\n${(testRes.stderr || testRes.stdout).slice(0, 4000)}`);
    }
  }

  return {
    ok: results.every((r) => r.status === "pass"),
    results,
    failureText: failureParts.join("\n\n"),
  };
}

export async function portNestModule(options: PortModuleOptions): Promise<PortModuleResult> {
  const root = resolve(options.projectRoot);
  const slug = options.moduleSlug.trim();
  const modDir = join(root, "src", "nest", "modules", slug);

  if (!existsSync(modDir)) {
    const available = await listNestModules(root);
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `NestJS module "${slug}" not found at ${modDir}.`,
      likelyCause: "The module slug does not match an existing directory under src/nest/modules/.",
      nextStep:
        available.length > 0
          ? `Choose one of: ${available.slice(0, 15).join(", ")}`
          : "Run `newleaf apply --target express-to-nestjs` first to scaffold NestJS modules.",
    });
  }

  const config = await loadConfig(root);
  const llm = options.llm ?? createLlmProvider(config);

  const ctrlPath = join(modDir, `${slug}.controller.ts`);
  const svcPath = join(modDir, `${slug}.service.ts`);
  const dtoPath = join(modDir, "dto", `${slug}.dto.ts`);
  const modPath = join(modDir, `${slug}.module.ts`);
  const specPath = join(modDir, `${slug}.controller.spec.ts`);

  const ctrlSrc = (await readIfExists(ctrlPath)) ?? "";
  const svcSrc = (await readIfExists(svcPath)) ?? "";
  const dtoSrc = (await readIfExists(dtoPath)) ?? "";
  const modSrc = (await readIfExists(modPath)) ?? "";
  const specSrc = (await readIfExists(specPath)) ?? "";

  const hasKnex = existsSync(join(root, "src", "nest", "common", "database", "database.module.ts"));
  const hasRedis = existsSync(join(root, "src", "nest", "common", "redis", "redis.module.ts"));
  const { legacyFiles, snippets } = await collectLegacyContext(root, svcSrc, ctrlSrc);

  const systemPrompt = [
    "You are a senior NestJS TypeScript architect porting an Express.js module into idiomatic NestJS 11.",
    "Return ONLY valid JSON (no markdown commentary outside JSON) matching this schema:",
    '{ "controller"?: string, "service"?: string, "dto"?: string, "module"?: string, "spec"?: string, "summary"?: string }',
    "Rules:",
    "- Use strict TypeScript (no `any` unless unavoidable, no `@ts-ignore`, no eslint-disable).",
    "- In the service, inject `ConfigService` and, when database/cache is used, `@Optional() @Inject(KNEX_CONNECTION)` (from `../../common/database/database.module`) and/or `@Optional() @Inject(REDIS_CLIENT)` (from `../../common/redis/redis.module`).",
    "- Throw NestJS `HttpException` / `BadRequestException` / `NotFoundException` / `UnauthorizedException` instead of calling `res.status(...).json(...)`.",
    "- Replace `@Allow()` placeholder DTO fields with real `class-validator` decorators (`@IsString()`, `@IsOptional()`, `@IsNumber()`, etc.).",
    "- In the controller, uncomment and activate any `// Handled by mounted legacy Express router until ported:` routes that you implement in the service.",
  ].join("\n");

  const diHints = [
    `Available DI tokens:`,
    `- ConfigService from "@nestjs/config"`,
    ...(hasKnex ? [`- KNEX_CONNECTION from "../../common/database/database.module"`] : []),
    ...(hasRedis ? [`- REDIS_CLIENT from "../../common/redis/redis.module"`] : []),
  ].join("\n");

  const userPrompt = [
    `Target NestJS module slug: ${slug}`,
    diHints,
    `\nCurrent NestJS module files:`,
    `--- ${slug}.controller.ts ---\n${ctrlSrc}`,
    `--- ${slug}.service.ts ---\n${svcSrc}`,
    `--- dto/${slug}.dto.ts ---\n${dtoSrc}`,
    `--- ${slug}.module.ts ---\n${modSrc}`,
    ...(specSrc ? [`--- ${slug}.controller.spec.ts ---\n${specSrc}`] : []),
    ...(snippets.length > 0 ? [`\nReferenced legacy Express files:\n${snippets.join("\n\n")}`] : []),
  ].join("\n\n");

  const initialResp = await llm.propose({
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
    maxOutputTokens: 4096,
  });

  let inputTokens = initialResp.usage.inputTokens;
  let outputTokens = initialResp.usage.outputTokens;
  let currentProposal = parseJsonFromLlm(initialResp.text);

  if (options.dryRun) {
    return {
      moduleSlug: slug,
      moduleDir: modDir,
      referencedLegacyFiles: legacyFiles,
      updatedFiles: [],
      attempts: 1,
      verified: false,
      verifyResults: [],
      tokenUsage: {
        provider: llm.name,
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      summary: currentProposal.summary ?? `Dry-run proposal generated for module "${slug}".`,
      dryRun: true,
      proposed: currentProposal,
    };
  }

  const writeProposal = async (proposal: PortModuleLlmOutput): Promise<string[]> => {
    const written: string[] = [];
    if (proposal.dto) {
      await mkdir(dirname(dtoPath), { recursive: true });
      await writeFile(dtoPath, proposal.dto, "utf8");
      written.push(relative(root, dtoPath).replace(/\\/g, "/"));
    }
    if (proposal.service) {
      await writeFile(svcPath, proposal.service, "utf8");
      written.push(relative(root, svcPath).replace(/\\/g, "/"));
    }
    if (proposal.controller) {
      await writeFile(ctrlPath, proposal.controller, "utf8");
      written.push(relative(root, ctrlPath).replace(/\\/g, "/"));
    }
    if (proposal.module) {
      await writeFile(modPath, proposal.module, "utf8");
      written.push(relative(root, modPath).replace(/\\/g, "/"));
    }
    if (proposal.spec) {
      await writeFile(specPath, proposal.spec, "utf8");
      written.push(relative(root, specPath).replace(/\\/g, "/"));
    }
    return written;
  };

  let updatedFiles = await writeProposal(currentProposal);
  let attempts = 1;
  let verified = true;
  let verifyResults: VerifyResult[] = [];

  if (!options.skipVerify) {
    const maxAttempts = options.maxRepairAttempts ?? config.repair.maxAttempts;
    let check = await runModuleChecks(root, options.logger);
    verifyResults = check.results;
    verified = check.ok;

    while (!verified && attempts < maxAttempts) {
      attempts += 1;
      const repairPrompt = [
        `The ported module "${slug}" failed verification:`,
        check.failureText,
        `Current files:`,
        `--- ${slug}.controller.ts ---\n${(await readIfExists(ctrlPath)) ?? ""}`,
        `--- ${slug}.service.ts ---\n${(await readIfExists(svcPath)) ?? ""}`,
        `--- dto/${slug}.dto.ts ---\n${(await readIfExists(dtoPath)) ?? ""}`,
        `Fix all errors and return the updated JSON object.`,
      ].join("\n\n");

      const repairResp = await llm.propose({
        system: systemPrompt,
        messages: [{ role: "user", content: repairPrompt }],
        maxOutputTokens: 4096,
      });

      inputTokens += repairResp.usage.inputTokens;
      outputTokens += repairResp.usage.outputTokens;
      currentProposal = parseJsonFromLlm(repairResp.text);
      updatedFiles = [...new Set([...updatedFiles, ...(await writeProposal(currentProposal))])];
      check = await runModuleChecks(root, options.logger);
      verifyResults = check.results;
      verified = check.ok;
    }
  }

  let replayResult: VerifyResult | undefined;
  if (options.replayBaseUrl && options.exchangesFile) {
    const rawExchanges = await readFile(resolve(root, options.exchangesFile), "utf8");
    const exchanges = z.array(HttpRecordedExchangeSchema).parse(JSON.parse(rawExchanges));
    replayResult = await replayHttpExchanges({
      baseUrl: options.replayBaseUrl,
      exchanges,
      ...(options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
    });
    if (replayResult.status !== "pass") {
      verified = false;
    }
  }

  return {
    moduleSlug: slug,
    moduleDir: modDir,
    referencedLegacyFiles: legacyFiles,
    updatedFiles,
    attempts,
    verified,
    verifyResults,
    ...(replayResult !== undefined ? { replayResult } : {}),
    tokenUsage: {
      provider: llm.name,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
    summary: currentProposal.summary ?? `Ported NestJS module "${slug}".`,
    dryRun: false,
  };
}

export interface PortAllModulesOptions {
  projectRoot: string;
  llm?: LlmProvider;
  dryRun?: boolean;
  skipVerify?: boolean;
  stopOnError?: boolean;
  maxRepairAttempts?: number;
  replayBaseUrl?: string;
  exchangesFile?: string;
  fetchFn?: typeof fetch;
  logger?: Logger;
  onProgress?: (event: {
    index: number;
    total: number;
    moduleSlug: string;
    phase: "start" | "done" | "error";
    verified?: boolean;
    totalTokens?: number;
    error?: string;
  }) => void;
}

export interface PortAllModulesResult {
  total: number;
  succeeded: number;
  failed: number;
  tokenUsage: TokenUsageSummary;
  results: PortModuleResult[];
  errors: Array<{ moduleSlug: string; message: string }>;
}

export async function portAllNestModules(
  options: PortAllModulesOptions,
): Promise<PortAllModulesResult> {
  const root = resolve(options.projectRoot);
  const modules = await listNestModules(root);
  if (modules.length === 0) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `No NestJS modules found under ${join(root, "src", "nest", "modules")}.`,
      likelyCause: "NestJS strangler scaffolding has not been applied yet.",
      nextStep: "Run `newleaf apply --target express-to-nestjs` first.",
    });
  }

  const config = await loadConfig(root);
  const llm = options.llm ?? createLlmProvider(config);
  const results: PortModuleResult[] = [];
  const errors: Array<{ moduleSlug: string; message: string }> = [];

  for (let i = 0; i < modules.length; i += 1) {
    const moduleSlug = modules[i];
    if (!moduleSlug) continue;

    options.onProgress?.({
      index: i + 1,
      total: modules.length,
      moduleSlug,
      phase: "start",
    });

    try {
      const res = await portNestModule({
        projectRoot: root,
        moduleSlug,
        llm,
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.skipVerify !== undefined ? { skipVerify: options.skipVerify } : {}),
        ...(options.maxRepairAttempts !== undefined
          ? { maxRepairAttempts: options.maxRepairAttempts }
          : {}),
        ...(options.replayBaseUrl !== undefined ? { replayBaseUrl: options.replayBaseUrl } : {}),
        ...(options.exchangesFile !== undefined ? { exchangesFile: options.exchangesFile } : {}),
        ...(options.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
        ...(options.logger !== undefined ? { logger: options.logger } : {}),
      });
      results.push(res);
      options.onProgress?.({
        index: i + 1,
        total: modules.length,
        moduleSlug,
        phase: "done",
        verified: res.dryRun || res.verified,
        totalTokens: res.tokenUsage.totalTokens,
      });
      if (!res.dryRun && !res.verified && options.stopOnError) {
        errors.push({ moduleSlug, message: "Verification failed after repair attempts." });
        break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ moduleSlug, message });
      options.onProgress?.({
        index: i + 1,
        total: modules.length,
        moduleSlug,
        phase: "error",
        error: message,
      });
      const isFatalProviderError =
        (error instanceof NewLeafError && error.code === "E_CONFIG_INVALID") ||
        /API returned HTTP (401|403|404)\b/.test(message);
      if (options.stopOnError || isFatalProviderError) {
        break;
      }
    }
  }

  const succeeded = results.filter((r) => r.dryRun || r.verified).length;
  const failed = modules.length - succeeded;
  const totalInputTokens = results.reduce((sum, r) => sum + r.tokenUsage.inputTokens, 0);
  const totalOutputTokens = results.reduce((sum, r) => sum + r.tokenUsage.outputTokens, 0);

  return {
    total: modules.length,
    succeeded,
    failed,
    tokenUsage: {
      provider: llm.name,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
    },
    results,
    errors,
  };
}
