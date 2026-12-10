import { access, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import semver from "semver";
import type { Logger } from "../logger.js";
import { runCommand } from "../run-command.js";
import type { TransformRef, UpgradeStep } from "../types.js";

export interface TransformExecutionResult {
  changedFiles: string[];
  notes: string[];
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function updatePackageJsonDeps(
  projectRoot: string,
  changes: { name: string; to: string }[],
): Promise<string[]> {
  if (changes.length === 0) return [];
  const pkgPath = resolve(projectRoot, "package.json");
  const raw = await readFile(pkgPath, "utf8");
  const pkg = JSON.parse(raw) as Record<string, unknown>;
  let modified = false;

  for (const change of changes) {
    for (const section of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const record = pkg[section];
      if (record && typeof record === "object" && !Array.isArray(record)) {
        const deps = record as Record<string, string>;
        if (change.name in deps) {
          deps[change.name] = change.to;
          modified = true;
        }
      }
    }
  }

  if (!modified) return [];
  await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  return ["package.json"];
}

export async function updateNodeDeclarations(
  projectRoot: string,
  targetVersion: string,
): Promise<TransformExecutionResult> {
  const coerced = semver.coerce(targetVersion);
  const major = coerced ? String(semver.major(coerced)) : targetVersion.replace(/\.x$/, "");
  const changedFiles: string[] = [];
  const notes: string[] = [];

  for (const fileName of [".nvmrc", ".node-version"]) {
    const filePath = resolve(projectRoot, fileName);
    if (await exists(filePath)) {
      await writeFile(filePath, `${major}\n`, "utf8");
      changedFiles.push(fileName);
    }
  }

  const pkgPath = resolve(projectRoot, "package.json");
  if (await exists(pkgPath)) {
    const raw = await readFile(pkgPath, "utf8");
    const pkg = JSON.parse(raw) as { engines?: Record<string, string> };
    if (pkg.engines?.node) {
      pkg.engines.node = `>=${major}`;
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
      changedFiles.push("package.json");
    }
  }

  const dockerfilePath = resolve(projectRoot, "Dockerfile");
  if (await exists(dockerfilePath)) {
    const raw = await readFile(dockerfilePath, "utf8");
    const updated = raw.replace(/^(\s*FROM\s+node:)([0-9]+(?:\.[0-9]+)*)(.*)$/gim, `$1${major}$3`);
    if (updated !== raw) {
      await writeFile(dockerfilePath, updated, "utf8");
      changedFiles.push("Dockerfile");
    }
  }

  if (changedFiles.length === 0) {
    notes.push(`No Node version declaration files found to update for Node ${major}.`);
  }

  return { changedFiles, notes };
}

export async function runTransform(
  projectRoot: string,
  step: UpgradeStep,
  transform: TransformRef,
  logger?: Logger,
): Promise<TransformExecutionResult> {
  if (transform.type === "builtin" && transform.id === "update-node-declarations") {
    return updateNodeDeclarations(projectRoot, step.to);
  }

  if (transform.type === "external-cli" && transform.command) {
    const [cmd, ...args] = transform.command.split(/\s+/);
    if (!cmd) return { changedFiles: [], notes: ["Empty external-cli command."] };
    const res = await runCommand(cmd, args, {
      cwd: projectRoot,
      ...(logger !== undefined ? { logger } : {}),
    });
    return {
      changedFiles: [],
      notes: [
        res.exitCode === 0
          ? `Executed ${transform.command}`
          : `External transform ${transform.command} exited with ${String(res.exitCode)}`,
      ],
    };
  }

  if ((transform.type === "jscodeshift" || transform.type === "ts-morph") && transform.path) {
    const isJsScript = transform.path.endsWith(".mjs") || transform.path.endsWith(".js");
    const bin = isJsScript ? process.execPath : "npx";
    const args = isJsScript
      ? [transform.path, projectRoot]
      : transform.type === "jscodeshift"
        ? ["jscodeshift", "-t", transform.path, "."]
        : ["tsx", transform.path];
    const res = await runCommand(bin, args, {
      cwd: projectRoot,
      ...(logger !== undefined ? { logger } : {}),
    });
    return {
      changedFiles: [],
      notes: [
        res.exitCode === 0
          ? `Ran ${transform.type} transform ${transform.id}`
          : `Transform ${transform.id} exited with ${String(res.exitCode)}`,
      ],
    };
  }

  return { changedFiles: [], notes: [`Skipped unsupported transform ${transform.id}`] };
}
