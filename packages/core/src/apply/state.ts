import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { SeveritySchema } from "../types.js";

export const StepProgressSchema = z.object({
  stepId: z.string().min(1),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
  preStepCommit: z.string().min(1),
  status: z.enum(["in_progress", "success", "partial", "failed", "rolled_back"]),
  completedActions: z.array(z.string()),
  commits: z.array(z.string()),
  repairAttempts: z.number().int().nonnegative(),
  unresolved: z.array(z.string()),
  verify: z.array(
    z.object({
      verifier: z.string(),
      status: z.enum(["pass", "fail", "skipped"]),
      command: z.string().optional(),
      durationMs: z.number(),
      logPath: z.string(),
      failures: z.array(
        z.object({
          file: z.string().optional(),
          line: z.number().optional(),
          message: z.string(),
        }),
      ),
    }),
  ),
  risk: SeveritySchema.optional(),
});

export const ApplyStateSchema = z.object({
  updatedAt: z.string().min(1),
  steps: z.record(StepProgressSchema),
});

export type StepProgress = z.infer<typeof StepProgressSchema>;
export type ApplyState = z.infer<typeof ApplyStateSchema>;

export function getStatePath(projectRoot: string): string {
  return join(projectRoot, ".newleaf", "state.json");
}

export async function loadApplyState(projectRoot: string): Promise<ApplyState> {
  const statePath = getStatePath(projectRoot);
  try {
    const raw = await readFile(statePath, "utf8");
    const parsed = ApplyStateSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // No state file yet
  }
  return {
    updatedAt: new Date().toISOString(),
    steps: {},
  };
}

export async function saveApplyState(projectRoot: string, state: ApplyState): Promise<void> {
  const statePath = getStatePath(projectRoot);
  await mkdir(dirname(statePath), { recursive: true });
  const nextState: ApplyState = {
    updatedAt: new Date().toISOString(),
    steps: state.steps,
  };
  ApplyStateSchema.parse(nextState);
  await writeFile(statePath, `${JSON.stringify(nextState, null, 2)}\n`, "utf8");
}
