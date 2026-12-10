import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { commitAll, getHeadCommit, resetHard } from "../apply/git.js";
import type { NewLeafConfig } from "../config.js";
import type { LlmProvider } from "../llm/provider.js";
import { redactSecrets, type Logger } from "../logger.js";
import { runCommand } from "../run-command.js";
import type { ProjectContext, UpgradeStep, VerifyResult } from "../types.js";
import { getRegressions, runVerifiers } from "../verify/verify.js";
import { evaluatePatchGuardrails } from "./guardrails.js";

export interface RepairLoopResult {
  attempts: number;
  commits: string[];
  verify: VerifyResult[];
  rejectedReasons: string[];
  unresolved: string[];
}

function extractDiff(rawText: string): string {
  const fenced = /```(?:diff|patch)?\s*\n([\s\S]*?)```/i.exec(rawText);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return rawText.trim();
}

export async function runRepairLoop(options: {
  project: ProjectContext;
  step: UpgradeStep;
  baseline: VerifyResult[];
  initialVerify: VerifyResult[];
  config: NewLeafConfig;
  llm: LlmProvider;
  logger?: Logger;
}): Promise<RepairLoopResult> {
  let currentVerify = options.initialVerify;
  const commits: string[] = [];
  const rejectedReasons: string[] = [];
  let attempts = 0;

  for (let attempt = 1; attempt <= options.config.repair.maxAttempts; attempt += 1) {
    const regressions = getRegressions(options.baseline, currentVerify);
    if (regressions.length === 0) {
      return { attempts, commits, verify: currentVerify, rejectedReasons, unresolved: [] };
    }

    attempts = attempt;
    const failureLines: string[] = [];
    const targetFiles = new Set<string>();

    for (const reg of regressions) {
      for (const f of reg.failures) {
        failureLines.push(
          `[${reg.verifier}] ${f.file ?? ""}${f.line ? `:${String(f.line)}` : ""}: ${f.message}`,
        );
        if (f.file) targetFiles.add(f.file);
      }
    }

    const fileSnippets: string[] = [];
    for (const relFile of [...targetFiles].slice(0, options.config.repair.maxFiles)) {
      try {
        const content = await readFile(resolve(options.project.root, relFile), "utf8");
        const redacted = redactSecrets(content).slice(0, 8000);
        fileSnippets.push(`--- ${relFile} ---\n${redacted}`);
      } catch {
        // Ignore unreadable files
      }
    }

    const response = await options.llm.propose({
      system:
        "You are a code repair assistant. Return ONLY a unified diff (--- a/... +++ b/...). Never skip tests, never add @ts-ignore or eslint-disable or any casts, and never edit lockfiles or config files.",
      messages: [
        {
          role: "user",
          content: `Upgrade step: ${options.step.title}\nFailures:\n${failureLines.join("\n")}\n\nFiles:\n${fileSnippets.join("\n\n")}`,
        },
      ],
      maxOutputTokens: 2048,
    });

    const diffText = extractDiff(response.text);
    const verdict = evaluatePatchGuardrails(diffText, {
      maxFiles: options.config.repair.maxFiles,
      maxChangedLines: options.config.repair.maxChangedLines,
    });

    if (!verdict.allowed) {
      rejectedReasons.push(`Attempt ${String(attempt)}: ${verdict.reasons.join("; ")}`);
      continue;
    }

    const beforeCommit = await getHeadCommit(options.project.root, options.logger);
    const patchDir = join(options.project.root, ".newleaf");
    const patchFile = join(patchDir, "repair.patch");
    await mkdir(patchDir, { recursive: true });
    await writeFile(patchFile, `${diffText}\n`, "utf8");

    const applyRes = await runCommand("git", ["apply", "--whitespace=nowarn", patchFile], {
      cwd: options.project.root,
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
    });
    await rm(patchFile, { force: true });

    if (applyRes.exitCode !== 0) {
      rejectedReasons.push(
        `Attempt ${String(attempt)}: git apply failed (${applyRes.stderr.trim()})`,
      );
      await resetHard(options.project.root, beforeCommit, options.logger);
      continue;
    }

    const commitSha = await commitAll(
      options.project.root,
      `newleaf: repair attempt ${String(attempt)} for ${options.step.id}`,
      options.logger,
    );

    const nextVerify = await runVerifiers({
      project: options.project,
      stepId: options.step.id,
      config: options.config.verify,
      ...(options.logger !== undefined ? { logger: options.logger } : {}),
    });

    const prevFailureCount = regressions.reduce((sum, r) => sum + r.failures.length, 0);
    const nextRegressions = getRegressions(options.baseline, nextVerify);
    const nextFailureCount = nextRegressions.reduce((sum, r) => sum + r.failures.length, 0);

    if (nextFailureCount > prevFailureCount) {
      rejectedReasons.push(`Attempt ${String(attempt)}: patch increased failures, reverted.`);
      await resetHard(options.project.root, beforeCommit, options.logger);
      continue;
    }

    if (commitSha) commits.push(commitSha);
    currentVerify = nextVerify;
  }

  const remaining = getRegressions(options.baseline, currentVerify).flatMap((r) =>
    r.failures.map((f) => `[${r.verifier}] ${f.file ? `${f.file}: ` : ""}${f.message}`),
  );

  return {
    attempts,
    commits,
    verify: currentVerify,
    rejectedReasons,
    unresolved: remaining,
  };
}
