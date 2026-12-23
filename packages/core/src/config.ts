import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { NewLeafError } from "./errors.js";

export const VerifyConfigSchema = z
  .object({
    build: z.string().min(1).optional(),
    typecheck: z.string().min(1).optional(),
    lint: z.string().min(1).optional(),
    test: z.string().min(1).optional(),
    smoke: z.string().min(1).optional(),
  })
  .strict();

export const PolicyConfigSchema = z
  .object({
    minReleaseAgeDays: z.number().int().min(0).default(7),
    allowYoungIfSecurityFix: z.boolean().default(true),
    requireProvenance: z.boolean().default(false),
  })
  .strict();

export const InstallConfigSchema = z
  .object({
    ignoreScripts: z.boolean().default(false),
  })
  .strict();

export const RepairConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    maxAttempts: z.number().int().min(1).max(20).default(5),
    maxFiles: z.number().int().min(1).max(50).default(8),
    maxChangedLines: z.number().int().min(10).max(2000).default(150),
  })
  .strict();

export const LlmConfigSchema = z
  .object({
    provider: z.enum(["anthropic", "openai", "openai-compatible", "gemini", "openrouter", "groq"]),
    model: z.string().min(1),
    apiKeyEnv: z.string().min(1),
    baseUrl: z.string().url().optional(),
  })
  .strict();

export const PacksConfigSchema = z
  .object({
    extra: z.array(z.string().min(1)).default([]),
  })
  .strict();

export const NewLeafConfigSchema = z
  .object({
    verify: VerifyConfigSchema.default({}),
    policy: PolicyConfigSchema.default({}),
    ignore: z.array(z.string()).default([]),
    install: InstallConfigSchema.default({}),
    repair: RepairConfigSchema.default({}),
    llm: LlmConfigSchema.optional(),
    packs: PacksConfigSchema.default({}),
  })
  .strict();

export type NewLeafConfig = z.infer<typeof NewLeafConfigSchema>;

export function validateConfig(raw: unknown): NewLeafConfig {
  const parsed = NewLeafConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid newleaf.config.json: ${details}`,
      likelyCause:
        "A field in newleaf.config.json has an unexpected type, unknown key, or out-of-range value.",
      nextStep: "Fix the reported fields in newleaf.config.json and re-run.",
      cause: parsed.error,
    });
  }
  return parsed.data;
}

export async function loadConfig(
  projectRoot: string,
  configFileName = "newleaf.config.json",
): Promise<NewLeafConfig> {
  const configPath = resolve(projectRoot, configFileName);
  let rawText: string;
  try {
    rawText = await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return validateConfig({});
    }
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Could not read ${configPath}`,
      likelyCause: "File permissions or I/O error while reading config.",
      nextStep: "Verify the file is readable and try again.",
      cause: error,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid JSON in ${configPath}`,
      likelyCause: "Syntax error in JSON file.",
      nextStep: "Fix the JSON syntax in newleaf.config.json.",
      cause: error,
    });
  }

  return validateConfig(parsedJson);
}
