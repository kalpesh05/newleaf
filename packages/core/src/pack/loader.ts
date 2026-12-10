import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { NewLeafError } from "../errors.js";
import {
  BreakingChangeSchema,
  PackManifestSchema,
  PackRulesSchema,
  type LoadedPack,
} from "./schema.js";

const SUPPORTED_API_VERSION = 1;

async function readJsonFile(filePath: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Could not read pack file ${filePath}`,
      likelyCause: "Missing pack file or unreadable path.",
      nextStep: "Verify the pack folder contains pack.json, rules.json, and breaking-changes.json.",
      cause: error,
    });
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Invalid JSON in pack file ${filePath}`,
      likelyCause: "Syntax error in pack JSON.",
      nextStep: "Fix the JSON syntax in the pack file.",
      cause: error,
    });
  }
}

export async function loadPackFromDir(packDir: string): Promise<LoadedPack> {
  const dir = resolve(packDir);
  const manifestRaw = await readJsonFile(join(dir, "pack.json"));
  const manifestParsed = PackManifestSchema.safeParse(manifestRaw);

  if (!manifestParsed.success) {
    const details = manifestParsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Invalid pack.json in ${dir}: ${details}`,
      likelyCause: "Pack manifest does not match PackManifestSchema.",
      nextStep: "Fix the reported fields in pack.json.",
      cause: manifestParsed.error,
    });
  }

  const manifest = manifestParsed.data;
  if (manifest.apiVersion !== SUPPORTED_API_VERSION) {
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Unsupported apiVersion ${String(manifest.apiVersion)} in pack ${manifest.id}`,
      likelyCause: `This version of NewLeaf supports apiVersion ${String(SUPPORTED_API_VERSION)} only.`,
      nextStep: "Update NewLeaf or migrate the pack manifest to apiVersion 1.",
    });
  }

  const bcRaw = await readJsonFile(join(dir, manifest.files.breakingChanges));
  const bcParsed = z.array(BreakingChangeSchema).safeParse(bcRaw);
  if (!bcParsed.success) {
    const details = bcParsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Invalid breaking-changes file in ${manifest.id}: ${details}`,
      likelyCause: "One or more breaking change entries failed schema validation.",
      nextStep: "Ensure every breaking change has valid fields and at least one source URL.",
      cause: bcParsed.error,
    });
  }

  const rulesRaw = await readJsonFile(join(dir, manifest.files.rules));
  const rulesParsed = PackRulesSchema.safeParse(rulesRaw);
  if (!rulesParsed.success) {
    const details = rulesParsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Invalid rules file in ${manifest.id}: ${details}`,
      likelyCause: "Pack rules.json failed schema validation.",
      nextStep: "Fix the reported fields in rules.json.",
      cause: rulesParsed.error,
    });
  }

  return {
    dir,
    manifest,
    breakingChanges: bcParsed.data,
    rules: rulesParsed.data,
  };
}

export async function loadPacksFromDirs(rootDirs: string[]): Promise<LoadedPack[]> {
  const loaded = new Map<string, LoadedPack>();
  for (const rootDir of rootDirs) {
    let entries;
    try {
      entries = await readdir(resolve(rootDir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const packDir = join(resolve(rootDir), entry.name);
      const pack = await loadPackFromDir(packDir);
      loaded.set(pack.manifest.id, pack);
    }
  }
  return [...loaded.values()].sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}
