import type { StepResult, VerifyReceipt, VerifyResult } from "newleaf-core";
import { z } from "zod";

export const AiHandoffTaskKindSchema = z.enum([
  "unresolved-step-item",
  "verifier-failure",
  "verifier-skipped",
  "dependency-gated",
]);

export const AiHandoffTaskSchema = z.object({
  kind: AiHandoffTaskKindSchema,
  stepId: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().min(1),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  suggestedAction: z.string().min(1),
});

export type AiHandoffTask = z.infer<typeof AiHandoffTaskSchema>;

export const AiHandoffSummarySchema = z.object({
  totalTasks: z.number().int().nonnegative(),
  byKind: z.object({
    "unresolved-step-item": z.number().int().nonnegative(),
    "verifier-failure": z.number().int().nonnegative(),
    "verifier-skipped": z.number().int().nonnegative(),
    "dependency-gated": z.number().int().nonnegative(),
  }),
  tasks: z.array(AiHandoffTaskSchema),
});

export type AiHandoffSummary = z.infer<typeof AiHandoffSummarySchema>;

/**
 * Extracts structured, actionable tasks for an AI coding agent from
 * deterministic step results, standalone verifier outputs, and receipts.
 */
export function buildAiHandoffSummary(options: {
  stepResults?: readonly StepResult[];
  verifyResults?: readonly VerifyResult[];
  receipt?: VerifyReceipt;
}): AiHandoffSummary {
  const tasks: AiHandoffTask[] = [];
  const seen = new Set<string>();

  const pushTask = (task: AiHandoffTask) => {
    const key = `${task.kind}::${task.stepId}::${task.title}::${task.detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    tasks.push(task);
  };

  for (const step of options.stepResults ?? []) {
    for (const unresolved of step.unresolved) {
      pushTask({
        kind: "unresolved-step-item",
        stepId: step.stepId,
        title: `Resolve remaining item in step ${step.stepId}`,
        detail: unresolved,
        suggestedAction:
          "Inspect the referenced file or config and apply the manual/semantic migration change.",
      });
    }

    collectVerifyTasks(step.stepId, step.verify, pushTask);
  }

  if (options.verifyResults) {
    collectVerifyTasks("verify", options.verifyResults, pushTask);
  }

  if (options.receipt) {
    for (const item of options.receipt.notVerifiedOrManual) {
      if (item.name.startsWith("dep:")) {
        pushTask({
          kind: "dependency-gated",
          stepId: "plan",
          title: `Review gated dependency ${item.name.slice(4)}`,
          detail: item.detail,
          suggestedAction:
            "Check breaking changes and peer dependencies before upgrading this package manually.",
        });
      }
    }
  }

  const byKind = {
    "unresolved-step-item": 0,
    "verifier-failure": 0,
    "verifier-skipped": 0,
    "dependency-gated": 0,
  };
  for (const t of tasks) {
    byKind[t.kind] += 1;
  }

  return AiHandoffSummarySchema.parse({
    totalTasks: tasks.length,
    byKind,
    tasks,
  });
}

function collectVerifyTasks(
  stepId: string,
  verifyResults: readonly VerifyResult[],
  pushTask: (task: AiHandoffTask) => void,
): void {
  for (const v of verifyResults) {
    if (v.status === "fail") {
      if (v.failures.length > 0) {
        for (const f of v.failures) {
          pushTask({
            kind: "verifier-failure",
            stepId,
            title: `${v.verifier} failure${f.file ? ` in ${f.file}` : ""}`,
            detail: f.message,
            ...(f.file !== undefined ? { file: f.file } : {}),
            ...(f.line !== undefined ? { line: f.line } : {}),
            suggestedAction: `Fix the ${v.verifier} error and re-run verify.`,
          });
        }
      } else {
        pushTask({
          kind: "verifier-failure",
          stepId,
          title: `${v.verifier} failed`,
          detail: `${v.verifier} exited with non-zero status. See log at ${v.logPath}.`,
          suggestedAction: `Inspect ${v.logPath}, fix the ${v.verifier} errors, and re-run verify.`,
        });
      }
    } else if (v.status === "skipped") {
      pushTask({
        kind: "verifier-skipped",
        stepId,
        title: `${v.verifier} skipped`,
        detail: v.failures[0]?.message ?? `${v.verifier} was skipped.`,
        suggestedAction: `Ensure dependencies are installed and ${v.verifier} is configured, then run verify.`,
      });
    }
  }
}
