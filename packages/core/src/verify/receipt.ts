import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import type { StepResult, UpgradePlan } from "../types.js";
import { SmokeCheckResultSchema, type SmokeCheckResult } from "./smoke.js";

export const VerifyReceiptItemSchema = z.object({
  name: z.string().min(1),
  detail: z.string().min(1),
});

export const VerifyReceiptStepSchema = z.object({
  stepId: z.string().min(1),
  status: z.enum(["success", "partial", "failed"]),
  repairAttempts: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
});

export const VerifyReceiptSchema = z.object({
  generatedAt: z.string().min(1),
  overallStatus: z.enum(["pass", "partial", "fail"]),
  verifiedPassing: z.array(VerifyReceiptItemSchema),
  notVerifiedOrManual: z.array(VerifyReceiptItemSchema),
  stepSummaries: z.array(VerifyReceiptStepSchema),
  smokeCheck: SmokeCheckResultSchema.optional(),
});

export type VerifyReceipt = z.infer<typeof VerifyReceiptSchema>;

export function buildVerifyReceipt(options: {
  stepResults: StepResult[];
  plan?: UpgradePlan;
  smokeCheck?: SmokeCheckResult;
  now?: Date;
}): VerifyReceipt {
  const now = options.now ?? new Date();
  const verifiedPassing: z.infer<typeof VerifyReceiptItemSchema>[] = [];
  const notVerifiedOrManual: z.infer<typeof VerifyReceiptItemSchema>[] = [];

  const latestVerifierStatus = new Map<string, "pass" | "fail" | "skipped">();
  const latestSkippedReason = new Map<string, string>();
  for (const res of options.stepResults) {
    for (const v of res.verify) {
      latestVerifierStatus.set(v.verifier, v.status);
      if (v.status === "skipped" && v.failures[0]?.message) {
        latestSkippedReason.set(v.verifier, v.failures[0].message);
      }
    }
    for (const u of res.unresolved) {
      notVerifiedOrManual.push({ name: `Step ${res.stepId} unresolved`, detail: u });
    }
  }

  let anyCoreVerifierSkipped = false;
  for (const verifier of ["build", "typecheck", "lint", "test", "smoke"] as const) {
    const status = latestVerifierStatus.get(verifier);
    if (status === "pass") {
      verifiedPassing.push({
        name: verifier,
        detail: `${verifier} passed after final step.`,
      });
    } else if (status === "fail") {
      notVerifiedOrManual.push({
        name: verifier,
        detail: `${verifier} failed after final step.`,
      });
    } else if (status === "skipped") {
      if (verifier === "build" || verifier === "typecheck" || verifier === "lint") {
        anyCoreVerifierSkipped = true;
      }
      notVerifiedOrManual.push({
        name: verifier,
        detail: latestSkippedReason.get(verifier) ?? `${verifier} was skipped.`,
      });
    } else if (verifier === "test" && options.stepResults.length > 0) {
      notVerifiedOrManual.push({
        name: "test",
        detail: "No test verifier ran (no test script configured).",
      });
    }
  }

  if (options.smokeCheck) {
    if (options.smokeCheck.passed) {
      verifiedPassing.push({
        name: "route-smoke",
        detail: `Checked ${String(options.smokeCheck.checkedRoutes)} route(s) with no HTTP 5xx or SSR/React runtime errors.`,
      });
    } else {
      for (const f of options.smokeCheck.failures) {
        notVerifiedOrManual.push({
          name: `route-smoke (${f.route})`,
          detail: `HTTP ${String(f.status)}: ${f.reason}`,
        });
      }
    }
  }

  if (options.plan?.dependencyAudit) {
    const gated = options.plan.dependencyAudit.filter(
      (d) => d.tier === "major-gated" || d.tier === "peer-conflict",
    );
    for (const d of gated) {
      notVerifiedOrManual.push({
        name: `dep:${d.name}`,
        detail: `${d.tier} (${d.current} -> ${d.target}): ${d.reason}`,
      });
    }
  }

  const allSucceeded =
    options.stepResults.length > 0 && options.stepResults.every((s) => s.status === "success");
  const anyFailed = options.stepResults.some((s) => s.status === "failed");
  const smokeFailed = options.smokeCheck ? !options.smokeCheck.passed : false;

  const overallStatus: VerifyReceipt["overallStatus"] = anyFailed
    ? "fail"
    : allSucceeded && !smokeFailed && !anyCoreVerifierSkipped
      ? "pass"
      : "partial";

  return VerifyReceiptSchema.parse({
    generatedAt: now.toISOString(),
    overallStatus,
    verifiedPassing,
    notVerifiedOrManual,
    stepSummaries: options.stepResults.map((s) => ({
      stepId: s.stepId,
      status: s.status,
      repairAttempts: s.repairAttempts,
      unresolvedCount: s.unresolved.length,
    })),
    ...(options.smokeCheck !== undefined ? { smokeCheck: options.smokeCheck } : {}),
  });
}

export function renderVerifyReceiptMarkdown(receipt: VerifyReceipt): string {
  const md: string[] = [];
  md.push("# Verification Receipt");
  md.push("");
  md.push(`- **Generated:** ${receipt.generatedAt}`);
  md.push(`- **Overall Status:** \`${receipt.overallStatus}\``);
  md.push("");

  md.push("## Verified & Passing");
  md.push("");
  if (receipt.verifiedPassing.length === 0) {
    md.push("- None recorded.");
  } else {
    for (const item of receipt.verifiedPassing) {
      md.push(`- **${item.name}**: ${item.detail}`);
    }
  }
  md.push("");

  md.push("## Not Verified / Manual Review");
  md.push("");
  if (receipt.notVerifiedOrManual.length === 0) {
    md.push("- None.");
  } else {
    for (const item of receipt.notVerifiedOrManual) {
      md.push(`- **${item.name}**: ${item.detail}`);
    }
  }
  md.push("");

  if (receipt.stepSummaries.length > 0) {
    md.push("## Applied Steps");
    md.push("");
    md.push("| Step | Status | Repair Attempts | Unresolved |");
    md.push("|------|--------|----------------:|-----------:|");
    for (const s of receipt.stepSummaries) {
      md.push(
        `| \`${s.stepId}\` | \`${s.status}\` | ${String(s.repairAttempts)} | ${String(s.unresolvedCount)} |`,
      );
    }
    md.push("");
  }

  return `${md.join("\n")}\n`;
}

export async function writeVerifyReceipt(
  projectRoot: string,
  receipt: VerifyReceipt,
): Promise<{ jsonPath: string; mdPath: string }> {
  const root = resolve(projectRoot);
  const dir = join(root, ".newleaf");
  const jsonPath = join(dir, "verify.json");
  const mdPath = join(dir, "verify.md");
  await mkdir(dir, { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  await writeFile(mdPath, renderVerifyReceiptMarkdown(receipt), "utf8");
  return { jsonPath, mdPath };
}
