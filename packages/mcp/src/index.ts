import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  NewLeafError,
  getStatus,
  loadApplyState,
  renderScanMarkdown,
  runApply,
  runPlan,
  runScan,
} from "newleaf-core";
import { z } from "zod";

export async function executeApplyStepTool(args: {
  projectRoot: string;
  stepId: string;
  confirm?: boolean | undefined;
  dryRun?: boolean | undefined;
  skipInstall?: boolean | undefined;
}) {
  if (args.confirm !== true) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: "apply_step is a mutating operation and requires confirm: true.",
      likelyCause: "Safety confirmation flag was not set.",
      nextStep: "Pass confirm: true after reviewing the plan.",
    });
  }
  return runApply({
    projectRoot: resolve(args.projectRoot),
    stepId: args.stepId,
    ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
    ...(args.skipInstall !== undefined ? { skipInstall: args.skipInstall } : {}),
  });
}

export function createNewLeafMcpServer(): McpServer {
  const server = new McpServer({
    name: "newleaf",
    version: "0.0.1",
  });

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
      const result = await runScan({
        projectRoot: resolve(projectRoot),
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
      const plan = await runPlan({
        projectRoot: resolve(projectRoot),
        ...(targets !== undefined ? { targets } : {}),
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
    "report",
    {
      description: "Return scan markdown report or current apply status/state",
      inputSchema: {
        projectRoot: z.string().min(1),
        mode: z.enum(["status", "state", "scan-md"]).default("status"),
        offline: z.boolean().optional(),
      },
    },
    async ({ projectRoot, mode, offline }) => {
      const root = resolve(projectRoot);
      if (mode === "scan-md") {
        const scan = await runScan({
          projectRoot: root,
          ...(offline !== undefined ? { offline } : {}),
        });
        return { content: [{ type: "text", text: renderScanMarkdown(scan) }] };
      }
      if (mode === "state") {
        const state = await loadApplyState(root);
        return { content: [{ type: "text", text: JSON.stringify(state, null, 2) }] };
      }
      const status = await getStatus(root);
      return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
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
