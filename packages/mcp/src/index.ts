import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  NewLeafError,
  VerifyReceiptSchema,
  buildVerifyReceipt,
  detectProject,
  getStatus,
  loadApplyState,
  loadConfig,
  loadPlanFile,
  prepareOutDirWorkspace,
  renderScanMarkdown,
  runAnalyze,
  runApply,
  runApplyAll,
  runPlan,
  runScan,
  runVerifiers,
  writeVerifyReceipt,
  type ReadinessReport,
  type StepResult,
  type UpgradePlan,
  type VerifyReceipt,
  type VerifyResult,
} from "newleaf-core";
import { z } from "zod";
import { buildAiHandoffSummary, type AiHandoffSummary } from "./handoff.js";
import {
  assertDisjointOutDir,
  assertSafeStepId,
  assertSafeTargets,
  assertSafeWorkspacePath,
} from "./security.js";

export * from "./handoff.js";
export * from "./security.js";

export async function executeAnalyzeTool(args: { projectRoot: string }): Promise<ReadinessReport> {
  const projectRoot = assertSafeWorkspacePath(args.projectRoot, { mustExist: true });
  return runAnalyze({ projectRoot });
}

export async function executeApplyStepTool(args: {
  projectRoot: string;
  stepId: string;
  confirm?: boolean | undefined;
  dryRun?: boolean | undefined;
  skipInstall?: boolean | undefined;
}): Promise<StepResult> {
  const projectRoot = assertSafeWorkspacePath(args.projectRoot, { mustExist: true });
  const stepId = assertSafeStepId(args.stepId);
  if (args.confirm !== true) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: "apply_step is a mutating operation and requires confirm: true.",
      likelyCause: "Safety confirmation flag was not set.",
      nextStep: "Pass confirm: true after reviewing the plan.",
    });
  }
  return runApply({
    projectRoot,
    stepId,
    ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
    ...(args.skipInstall !== undefined ? { skipInstall: args.skipInstall } : {}),
  });
}

export interface ApplyAllToolResult {
  workspaceRoot: string;
  results: StepResult[];
  receiptPath?: string;
  receipt?: VerifyReceipt;
  aiHandoff: AiHandoffSummary;
}

export async function executeApplyAllTool(args: {
  projectRoot: string;
  outDir?: string | undefined;
  confirm?: boolean | undefined;
  dryRun?: boolean | undefined;
  skipInstall?: boolean | undefined;
  safeguard?: boolean | undefined;
  ts?: boolean | undefined;
}): Promise<ApplyAllToolResult> {
  if (args.dryRun !== true && args.confirm !== true) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: "apply_all writes files to disk and requires confirm: true (or dryRun: true).",
      likelyCause: "Safety confirmation flag was not set.",
      nextStep: "Pass confirm: true (and optionally outDir to keep the source repo untouched).",
    });
  }

  const sourceRoot = assertSafeWorkspacePath(args.projectRoot, { mustExist: true });
  let workspaceRoot = sourceRoot;
  if (args.outDir !== undefined) {
    const safeOutDir = assertSafeWorkspacePath(args.outDir, {
      label: "outDir",
      mustExist: false,
    });
    assertDisjointOutDir(sourceRoot, safeOutDir);
    workspaceRoot = await prepareOutDirWorkspace({
      sourceRoot,
      outDir: safeOutDir,
    });
  }

  const config = await loadConfig(workspaceRoot);
  const results = await runApplyAll({
    projectRoot: workspaceRoot,
    ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
    ...(args.skipInstall !== undefined ? { skipInstall: args.skipInstall } : {}),
    ...(args.safeguard !== undefined ? { safeguard: args.safeguard } : {}),
    ...(args.ts !== undefined ? { ts: args.ts } : {}),
    config,
  });

  let receipt: VerifyReceipt | undefined;
  let receiptPath: string | undefined;
  if (args.dryRun !== true && results.length > 0) {
    let parsedPlan: UpgradePlan | undefined;
    try {
      parsedPlan = await loadPlanFile(workspaceRoot);
    } catch {
      // Plan file is optional for receipt enrichment.
    }
    receipt = buildVerifyReceipt({
      stepResults: results,
      ...(parsedPlan !== undefined ? { plan: parsedPlan } : {}),
    });
    const written = await writeVerifyReceipt(workspaceRoot, receipt);
    receiptPath = written.mdPath;
  }

  const aiHandoff = buildAiHandoffSummary({
    stepResults: results,
    ...(receipt !== undefined ? { receipt } : {}),
  });

  return {
    workspaceRoot,
    results,
    ...(receiptPath !== undefined ? { receiptPath } : {}),
    ...(receipt !== undefined ? { receipt } : {}),
    aiHandoff,
  };
}

export interface VerifyToolResult {
  projectRoot: string;
  passed: boolean;
  results: VerifyResult[];
  aiHandoff: AiHandoffSummary;
}

export async function executeVerifyTool(args: { projectRoot: string }): Promise<VerifyToolResult> {
  const root = assertSafeWorkspacePath(args.projectRoot, { mustExist: true });
  const { context } = await detectProject(root);
  const config = await loadConfig(root);
  const results = await runVerifiers({
    project: context,
    stepId: "verify",
    config: config.verify,
  });
  const aiHandoff = buildAiHandoffSummary({ verifyResults: results });
  return {
    projectRoot: root,
    passed: results.every((r) => r.status !== "fail"),
    results,
    aiHandoff,
  };
}

async function readVerifyReceiptIfPresent(projectRoot: string): Promise<VerifyReceipt | undefined> {
  try {
    const raw = await readFile(join(projectRoot, ".newleaf", "verify.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return VerifyReceiptSchema.parse(parsed);
  } catch {
    return undefined;
  }
}

function toCompletedStepResults(steps: readonly ApplyStateStep[]): StepResult[] {
  const completed: StepResult[] = [];
  for (const step of steps) {
    if (step.status === "in_progress") continue;
    completed.push({
      stepId: step.stepId,
      branch: step.branch,
      status: step.status,
      commits: step.commits,
      verify: step.verify.map((v) => ({
        verifier: v.verifier,
        status: v.status,
        command: v.command,
        durationMs: v.durationMs,
        logPath: v.logPath,
        failures: v.failures.map((f) => ({
          message: f.message,
          ...(f.file !== undefined ? { file: f.file } : {}),
          ...(f.line !== undefined ? { line: f.line } : {}),
        })),
      })),
      repairAttempts: step.repairAttempts,
      unresolved: step.unresolved,
    });
  }
  return completed;
}

type ApplyStateStep = Awaited<ReturnType<typeof loadApplyState>>["steps"][string];

export async function executeReportTool(args: {
  projectRoot: string;
  mode: "status" | "state" | "scan-md" | "verify-receipt" | "ai-handoff";
  offline?: boolean | undefined;
}): Promise<string> {
  const root = assertSafeWorkspacePath(args.projectRoot, { mustExist: true });
  if (args.mode === "scan-md") {
    const scan = await runScan({
      projectRoot: root,
      ...(args.offline !== undefined ? { offline: args.offline } : {}),
    });
    return renderScanMarkdown(scan);
  }
  if (args.mode === "state") {
    const state = await loadApplyState(root);
    return JSON.stringify(state, null, 2);
  }
  if (args.mode === "verify-receipt") {
    const existing = await readVerifyReceiptIfPresent(root);
    if (existing) {
      return JSON.stringify(existing, null, 2);
    }
    const state = await loadApplyState(root);
    const stepResults = toCompletedStepResults(Object.values(state.steps));
    const receipt = buildVerifyReceipt({ stepResults });
    return JSON.stringify(receipt, null, 2);
  }
  if (args.mode === "ai-handoff") {
    const state = await loadApplyState(root);
    const receipt = await readVerifyReceiptIfPresent(root);
    const stepResults = toCompletedStepResults(Object.values(state.steps));
    const handoff = buildAiHandoffSummary({
      stepResults,
      ...(receipt !== undefined ? { receipt } : {}),
    });
    return JSON.stringify(handoff, null, 2);
  }
  const status = await getStatus(root);
  return JSON.stringify(status, null, 2);
}

export function createNewLeafMcpServer(): McpServer {
  const server = new McpServer({
    name: "newleaf",
    version: "0.0.1",
  });

  server.registerTool(
    "analyze",
    {
      description:
        "Inspect a JS/TS repository via AST (read-only) and return a migration readiness report with confidence score and SSR/legacy blockers",
      inputSchema: {
        projectRoot: z.string().min(1),
      },
    },
    async ({ projectRoot }) => {
      const report = await executeAnalyzeTool({ projectRoot });
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
      };
    },
  );

  server.registerTool(
    "scan",
    {
      description:
        "Scan a JS/TS project for outdated packages, CVEs, Node EOL, and suggested upgrade/migration paths",
      inputSchema: {
        projectRoot: z.string().min(1),
        offline: z.boolean().optional(),
      },
    },
    async ({ projectRoot, offline }) => {
      const safeRoot = assertSafeWorkspacePath(projectRoot, { mustExist: true });
      const result = await runScan({
        projectRoot: safeRoot,
        ...(offline !== undefined ? { offline } : {}),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "plan",
    {
      description: "Generate an ordered upgrade plan for targets or --all",
      inputSchema: {
        projectRoot: z.string().min(1),
        targets: z.array(z.string()).optional(),
        all: z.boolean().optional(),
        offline: z.boolean().optional(),
        writePlan: z.boolean().optional(),
      },
    },
    async ({ projectRoot, targets, all, offline, writePlan }) => {
      const safeRoot = assertSafeWorkspacePath(projectRoot, { mustExist: true });
      const safeTargets = assertSafeTargets(targets);
      const plan = await runPlan({
        projectRoot: safeRoot,
        ...(safeTargets !== undefined ? { targets: safeTargets } : {}),
        ...(all !== undefined ? { all } : {}),
        scanOptions: { ...(offline !== undefined ? { offline } : {}) },
        ...(writePlan !== undefined ? { writePlan } : {}),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(plan, null, 2) }],
      };
    },
  );

  server.registerTool(
    "apply_step",
    {
      description:
        "Apply one planned upgrade step on an isolated git branch (requires confirm: true)",
      inputSchema: {
        projectRoot: z.string().min(1),
        stepId: z.string().min(1),
        confirm: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        skipInstall: z.boolean().optional(),
      },
    },
    async (args) => {
      const result = await executeApplyStepTool(args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "apply_all",
    {
      description:
        "Apply all planned upgrade steps (optionally cloned into outDir so the original repo stays untouched) and return a structured aiHandoff task list for remaining manual/semantic edits",
      inputSchema: {
        projectRoot: z.string().min(1),
        outDir: z.string().min(1).optional(),
        confirm: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        skipInstall: z.boolean().optional(),
        safeguard: z.boolean().optional(),
        ts: z.boolean().optional(),
      },
    },
    async (args) => {
      const result = await executeApplyAllTool(args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "verify",
    {
      description:
        "Run build, typecheck, lint, and test verifiers on a project and return structured pass/fail results plus aiHandoff tasks",
      inputSchema: {
        projectRoot: z.string().min(1),
      },
    },
    async ({ projectRoot }) => {
      const result = await executeVerifyTool({ projectRoot });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  server.registerTool(
    "report",
    {
      description:
        "Return scan markdown report, apply status/state, verify receipt, or structured ai-handoff tasks",
      inputSchema: {
        projectRoot: z.string().min(1),
        mode: z
          .enum(["status", "state", "scan-md", "verify-receipt", "ai-handoff"])
          .default("status"),
        offline: z.boolean().optional(),
      },
    },
    async (args) => {
      const text = await executeReportTool(args);
      return { content: [{ type: "text", text }] };
    },
  );

  return server;
}

function isMcpEntrypoint(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMcpEntrypoint()) {
  const server = createNewLeafMcpServer();
  const transport = new StdioServerTransport();
  void server.connect(transport);
}
