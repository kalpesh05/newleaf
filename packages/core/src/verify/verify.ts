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
}

export function resolveVerifiers(
  project: ProjectContext,
  config: NewLeafConfig["verify"],
): VerifierCommand[] {
  const pmRun = (script: string) =>
    project.packageManager === "npm" ? `npm run ${script}` : `${project.packageManager} ${script}`;

  const list: VerifierCommand[] = [];

  const buildCmd = config.build ?? (project.scripts.build ? pmRun("build") : undefined);
  if (buildCmd) list.push({ verifier: "build", command: buildCmd });

  const typecheckCmd =
    config.typecheck ??
    (project.scripts.typecheck
      ? pmRun("typecheck")
      : project.language !== "js"
        ? "npx tsc --noEmit --incremental false"
        : undefined);
  if (typecheckCmd) list.push({ verifier: "typecheck", command: typecheckCmd });

  const lintCmd = config.lint ?? (project.scripts.lint ? pmRun("lint") : undefined);
  if (lintCmd) list.push({ verifier: "lint", command: lintCmd });

  const testCmd = config.test ?? (project.scripts.test ? pmRun("test") : undefined);
  if (testCmd) list.push({ verifier: "test", command: testCmd });

  if (config.smoke) {
    list.push({ verifier: "smoke", command: config.smoke });
  }

  return list;
}

export async function runVerifiers(options: {
  project: ProjectContext;
  stepId: string;
  config: NewLeafConfig["verify"];
  skipVerifiers?: ReadonlySet<string>;
  skipReason?: string;
  logger?: Logger;
}): Promise<VerifyResult[]> {
  const commands = resolveVerifiers(options.project, options.config);
  const results: VerifyResult[] = [];

  for (const item of commands) {
    if (options.skipVerifiers?.has(item.verifier)) {
      results.push({
        verifier: item.verifier,
        status: "skipped",
        durationMs: 0,
        logPath: "",
        failures: options.skipReason ? [{ message: options.skipReason }] : [],
      });
      continue;
    }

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

    results.push({
      verifier: item.verifier,
      status: res.exitCode === 0 ? "pass" : "fail",
      durationMs: res.durationMs,
      logPath,
      failures: res.exitCode === 0 ? [] : parseVerifyFailures(item.verifier, combined),
    });
  }

  return results;
}

export function getRegressions(baseline: VerifyResult[], current: VerifyResult[]): VerifyResult[] {
  const baselineMap = new Map(baseline.map((b) => [b.verifier, b.status]));
  return current.filter((c) => {
    if (c.status !== "fail") return false;
    const baseStatus = baselineMap.get(c.verifier);
    return baseStatus !== "fail";
  });
}
