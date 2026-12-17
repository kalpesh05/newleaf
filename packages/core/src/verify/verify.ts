import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NewLeafConfig } from "../config.js";
import type { Logger } from "../logger.js";
import { runCommand } from "../run-command.js";
import type { ProjectContext, VerifyResult } from "../types.js";
import { parseVerifyFailures } from "./parsers.js";

export interface VerifierCommand {
  verifier: "build" | "typecheck" | "lint" | "test" | "smoke";
  command: string;
  resolvedCommand?: string;
}

export function resolveVerifiers(
  project: ProjectContext,
  config: NewLeafConfig["verify"],
): VerifierCommand[] {
  const pmRun = (script: string) =>
    project.packageManager === "npm" ? `npm run ${script}` : `${project.packageManager} ${script}`;

  const list: VerifierCommand[] = [];
  const isNextBuild = Boolean(project.scripts.build?.includes("next build"));

  const buildCmd = config.build ?? (project.scripts.build ? pmRun("build") : undefined);
  const buildEntry: VerifierCommand | undefined = buildCmd
    ? {
        verifier: "build",
        command: buildCmd,
        resolvedCommand: config.build ?? project.scripts.build ?? buildCmd,
      }
    : undefined;

  const typecheckCmd =
    config.typecheck ??
    (project.scripts.typecheck
      ? pmRun("typecheck")
      : project.language !== "js"
        ? "npx tsc --noEmit --incremental false --pretty false"
        : undefined);
  const typecheckEntry: VerifierCommand | undefined = typecheckCmd
    ? {
        verifier: "typecheck",
        command: typecheckCmd,
        resolvedCommand: config.typecheck ?? project.scripts.typecheck ?? typecheckCmd,
      }
    : undefined;

  // For Next.js builds, run full-repo typecheck BEFORE next build so all TS errors surface at once
  if (isNextBuild) {
    if (typecheckEntry) list.push(typecheckEntry);
    if (buildEntry) list.push(buildEntry);
  } else {
    if (buildEntry) list.push(buildEntry);
    if (typecheckEntry) list.push(typecheckEntry);
  }

  let lintCmd = config.lint ?? (project.scripts.lint ? pmRun("lint") : undefined);
  let resolvedLintCmd = config.lint ?? project.scripts.lint ?? lintCmd;
  if (!lintCmd && isNextBuild) {
    const lintDirs = ["app", "src", "account"].filter((d) => existsSync(join(project.root, d)));
    if (lintDirs.length > 0) {
      lintCmd = `npx eslint ${lintDirs.join(" ")}`;
      resolvedLintCmd = lintCmd;
    }
  }
  if (lintCmd) {
    list.push({
      verifier: "lint",
      command: lintCmd,
      ...(resolvedLintCmd !== undefined ? { resolvedCommand: resolvedLintCmd } : {}),
    });
  }

  const testCmd = config.test ?? (project.scripts.test ? pmRun("test") : undefined);
  if (testCmd) {
    list.push({
      verifier: "test",
      command: testCmd,
      resolvedCommand: config.test ?? project.scripts.test ?? testCmd,
    });
  }

  if (config.smoke) {
    list.push({ verifier: "smoke", command: config.smoke, resolvedCommand: config.smoke });
  }

  return list;
}

export async function runVerifiers(options: {
  project: ProjectContext;
  stepId: string;
  config: NewLeafConfig["verify"];
  skipVerifiers?: ReadonlySet<string>;
  skipReason?: string;
  onProgress?: (msg: string) => void;
  logger?: Logger;
}): Promise<VerifyResult[]> {
  const commands = resolveVerifiers(options.project, options.config);
  const results: VerifyResult[] = [];

  for (const item of commands) {
    if (options.skipVerifiers?.has(item.verifier)) {
      options.onProgress?.(`${item.verifier}: skipped (${options.skipReason ?? "not reconciled"})`);
      results.push({
        verifier: item.verifier,
        status: "skipped",
        ...(item.resolvedCommand !== undefined ? { command: item.resolvedCommand } : {}),
        durationMs: 0,
        logPath: "",
        failures: options.skipReason ? [{ message: options.skipReason }] : [],
      });
      continue;
    }

    options.onProgress?.(`Running ${item.verifier} (${item.command})...`);
    const parts = item.command.trim().split(/\s+/);
    const cmd = parts[0];
    if (!cmd) continue;
    const args = parts.slice(1);

    const logPath = join(
      options.project.root,
      ".newleaf",
      "logs",
      options.stepId,
      `${item.verifier}.log`,
    );
    await mkdir(dirname(logPath), { recursive: true });

    const res = await runCommand(cmd, args, {
      cwd: options.project.root,
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
    });

    const combined = `${res.stdout}\n${res.stderr}`.trim();
    await writeFile(logPath, `${combined}\n`, "utf8");

    const status = res.exitCode === 0 ? "pass" : "fail";
    options.onProgress?.(
      `${item.verifier}: ${status} (${(res.durationMs / 1000).toFixed(1)}s)${status === "fail" ? ` — log: ${logPath}` : ""}`,
    );

    results.push({
      verifier: item.verifier,
      status,
      ...(item.resolvedCommand !== undefined ? { command: item.resolvedCommand } : {}),
      durationMs: res.durationMs,
      logPath,
      failures: res.exitCode === 0 ? [] : parseVerifyFailures(item.verifier, combined),
    });
  }

  return results;
}

export function getRegressions(baseline: VerifyResult[], current: VerifyResult[]): VerifyResult[] {
  const baselineMap = new Map(baseline.map((b) => [b.verifier, b]));
  return current.filter((c) => {
    if (c.status !== "fail") return false;
    const baseEntry = baselineMap.get(c.verifier);
    if (!baseEntry || baseEntry.status !== "fail") return true;
    // If the underlying command changed (e.g. legacy CRA webpack build -> next build),
    // a failing pre-migration baseline must not mask a failing post-migration build.
    if (baseEntry.command && c.command && baseEntry.command !== c.command) {
      return true;
    }
    return false;
  });
}
