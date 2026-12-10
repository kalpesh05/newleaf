import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { runTransform, updatePackageJsonDeps } from "../apply/transforms.js";
import { NewLeafError } from "../errors.js";
import type { UpgradeStep } from "../types.js";
import { loadPackFromDir } from "./loader.js";

export async function scaffoldPack(packsRoot: string, packId: string): Promise<string> {
  if (!/^[a-z0-9-]+$/.test(packId)) {
    throw new NewLeafError({
      code: "E_PACK_INVALID",
      message: `Invalid pack id "${packId}". Use lowercase letters, numbers, and hyphens only.`,
      likelyCause: "Pack ID contains unsupported characters.",
      nextStep: "Choose an ID like 'react-17-to-18' or 'express-js-to-ts'.",
    });
  }

  const packDir = resolve(packsRoot, packId);
  await mkdir(join(packDir, "transforms"), { recursive: true });
  await mkdir(join(packDir, "detectors"), { recursive: true });
  await mkdir(join(packDir, "fixtures", "before"), { recursive: true });
  await mkdir(join(packDir, "fixtures", "after"), { recursive: true });
  await mkdir(join(packDir, "tests"), { recursive: true });

  const today = new Date().toISOString().slice(0, 10);

  await writeFile(
    join(packDir, "pack.json"),
    `${JSON.stringify(
      {
        apiVersion: 1,
        id: packId,
        title: packId,
        kind: "version-upgrade",
        subject: "example",
        from: ">=1.0.0 <2.0.0",
        to: "2.x",
        status: "draft",
        confidence: "low",
        lastVerified: today,
        maintainers: ["newleaf-contributor"],
        sources: [{ title: "Official Upgrade Guide", url: "https://example.com/upgrade" }],
        files: {
          breakingChanges: "breaking-changes.json",
          rules: "rules.json",
          notes: "notes.md",
        },
        transforms: [],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  await writeFile(join(packDir, "breaking-changes.json"), "[]\n", "utf8");
  await writeFile(
    join(packDir, "rules.json"),
    `${JSON.stringify(
      {
        dependencyMoves: [],
        companions: [],
        incompatible: [],
        replacements: [],
        knownBadVersions: [],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(join(packDir, "notes.md"), `# ${packId}\n\nManual migration notes.\n`, "utf8");

  const samplePkg = `${JSON.stringify({ name: "fixture-app", version: "1.0.0", dependencies: {} }, null, 2)}\n`;
  await writeFile(join(packDir, "fixtures", "before", "package.json"), samplePkg, "utf8");
  await writeFile(join(packDir, "fixtures", "after", "package.json"), samplePkg, "utf8");

  return packDir;
}

const IGNORED_FILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", ".DS_Store"]);

async function collectFiles(dir: string, rootDir = dir): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (IGNORED_FILES.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectFiles(full, rootDir);
      for (const [k, v] of nested.entries()) {
        result.set(k, v);
      }
    } else {
      const rel = relative(rootDir, full);
      result.set(rel, await readFile(full, "utf8"));
    }
  }
  return result;
}

function diffFileMaps(expected: Map<string, string>, actual: Map<string, string>): string[] {
  const diffs: string[] = [];
  const allKeys = new Set([...expected.keys(), ...actual.keys()]);
  for (const key of allKeys) {
    const exp = expected.get(key);
    const act = actual.get(key);
    if (exp === undefined) {
      diffs.push(`Unexpected extra file: ${key}`);
    } else if (act === undefined) {
      diffs.push(`Missing expected file: ${key}`);
    } else if (exp.trim() !== act.trim()) {
      diffs.push(`Content mismatch in ${key}`);
    }
  }
  return diffs;
}

export interface PackTestResult {
  packId: string;
  passed: boolean;
  idempotent: boolean;
  diffs: string[];
}

export async function runPackTest(packDir: string): Promise<PackTestResult> {
  const pack = await loadPackFromDir(packDir);
  const beforeDir = join(pack.dir, "fixtures", "before");
  const afterDir = join(pack.dir, "fixtures", "after");

  const tempDir = await mkdtemp(join(tmpdir(), `newleaf-packtest-${pack.manifest.id}-`));
  try {
    await cp(beforeDir, tempDir, { recursive: true });

    const step: UpgradeStep = {
      id: "pack-test",
      title: pack.manifest.title,
      packId: pack.manifest.id,
      from: pack.manifest.from,
      to: pack.manifest.to,
      dependencyChanges: pack.rules.dependencyMoves,
      transforms: pack.manifest.transforms.map((t) => ({
        id: t.id,
        type: t.type,
        ...(t.path !== undefined ? { path: join(pack.dir, t.path) } : {}),
        ...(t.command !== undefined ? { command: t.command } : {}),
        ...(t.appliesTo !== undefined ? { appliesTo: t.appliesTo } : {}),
        risk: t.risk,
      })),
      risk: "low",
      targetRationale: "pack test harness",
      blockers: [],
      dependsOn: [],
    };

    // Run 1
    await updatePackageJsonDeps(tempDir, step.dependencyChanges);
    for (const transform of step.transforms) {
      await runTransform(tempDir, step, transform);
    }
    const afterFirstRun = await collectFiles(tempDir);

    // Run 2 (idempotency check)
    await updatePackageJsonDeps(tempDir, step.dependencyChanges);
    for (const transform of step.transforms) {
      await runTransform(tempDir, step, transform);
    }
    const afterSecondRun = await collectFiles(tempDir);
    const idempotencyDiffs = diffFileMaps(afterFirstRun, afterSecondRun);
    const idempotent = idempotencyDiffs.length === 0;

    const expectedFiles = await collectFiles(afterDir);
    const diffs = [
      ...diffFileMaps(expectedFiles, afterFirstRun),
      ...idempotencyDiffs.map((d) => `Idempotency failure: ${d}`),
    ];

    return {
      packId: pack.manifest.id,
      passed: diffs.length === 0 && idempotent,
      idempotent,
      diffs,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
