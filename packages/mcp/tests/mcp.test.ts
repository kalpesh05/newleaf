import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runPlan } from "newleaf-core";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeStepId,
  assertSafeTargets,
  assertSafeWorkspacePath,
  buildAiHandoffSummary,
  createNewLeafMcpServer,
  executeAnalyzeTool,
  executeApplyAllTool,
  executeApplyStepTool,
  executeReportTool,
} from "../src/index.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("newleaf mcp server", () => {
  it("creates an MCP server instance", () => {
    const server = createNewLeafMcpServer();
    expect(server).toBeDefined();
  });

  it("runs analyze tool on a fixture without modifying files", async () => {
    const report = await executeAnalyzeTool({
      projectRoot: resolve(FIXTURES_DIR, "react-17-app"),
    });
    expect(report.stack.reactVersion).toBeTruthy();
    expect(typeof report.confidence.deterministicCoveragePercent).toBe("number");
  });

  it("rejects apply_step without confirm: true", async () => {
    await expect(
      executeApplyStepTool({
        projectRoot: resolve(FIXTURES_DIR, "express-old-node"),
        stepId: "s1",
      }),
    ).rejects.toMatchObject({
      name: "NewLeafError",
      code: "E_CONFIG_INVALID",
    });
  });

  it("rejects apply_all without confirm: true or dryRun: true", async () => {
    await expect(
      executeApplyAllTool({
        projectRoot: resolve(FIXTURES_DIR, "express-old-node"),
      }),
    ).rejects.toMatchObject({
      name: "NewLeafError",
      code: "E_CONFIG_INVALID",
    });
  });

  it("builds structured aiHandoff summary with deduplication", () => {
    const summary = buildAiHandoffSummary({
      stepResults: [
        {
          stepId: "s2",
          branch: "newleaf/s2",
          status: "partial",
          commits: [],
          repairAttempts: 0,
          unresolved: [
            "Dynamic require() in src/legacy.ts cannot be converted to ESM automatically.",
            "Dynamic require() in src/legacy.ts cannot be converted to ESM automatically.",
          ],
          verify: [
            {
              verifier: "typecheck",
              status: "fail",
              durationMs: 120,
              logPath: ".newleaf/logs/s2-typecheck.log",
              failures: [
                {
                  file: "src/App.tsx",
                  line: 42,
                  message: "Property 'foo' does not exist on type 'Props'.",
                },
              ],
            },
            {
              verifier: "test",
              status: "skipped",
              durationMs: 0,
              logPath: ".newleaf/logs/s2-test.log",
              failures: [{ message: "No test script configured." }],
            },
          ],
        },
      ],
      receipt: {
        generatedAt: "2026-12-18T00:00:00.000Z",
        overallStatus: "partial",
        verifiedPassing: [],
        notVerifiedOrManual: [
          {
            name: "dep:redux",
            detail: "major-gated (4.2.1 -> 5.0.1): Major upgrade requires manual review.",
          },
        ],
        stepSummaries: [],
      },
    });

    expect(summary.totalTasks).toBe(4);
    expect(summary.byKind).toEqual({
      "unresolved-step-item": 1,
      "verifier-failure": 1,
      "verifier-skipped": 1,
      "dependency-gated": 1,
    });
    expect(summary.tasks[1]).toMatchObject({
      kind: "verifier-failure",
      file: "src/App.tsx",
      line: 42,
    });
  });

  it("returns ai-handoff and verify-receipt from report tool", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-mcp-test-"));
    tempDirs.push(dir);
    await mkdir(join(dir, ".newleaf"), { recursive: true });
    await writeFile(
      join(dir, ".newleaf", "state.json"),
      JSON.stringify({
        updatedAt: "2026-12-18T00:00:00.000Z",
        steps: {
          s1: {
            stepId: "s1",
            branch: "newleaf/s1",
            baseBranch: "main",
            preStepCommit: "abc1234",
            status: "partial",
            completedActions: ["update-pkg"],
            commits: [],
            verify: [],
            repairAttempts: 0,
            unresolved: ["Fill in NEXT_PUBLIC_API_HOST in .env.local"],
          },
        },
      }),
      "utf8",
    );

    const handoffRaw = await executeReportTool({
      projectRoot: dir,
      mode: "ai-handoff",
    });
    const handoff = JSON.parse(handoffRaw) as {
      totalTasks: number;
      tasks: Array<{ detail: string }>;
    };
    expect(handoff.totalTasks).toBe(1);
    expect(handoff.tasks[0]?.detail).toContain("NEXT_PUBLIC_API_HOST");

    const receiptRaw = await executeReportTool({
      projectRoot: dir,
      mode: "verify-receipt",
    });
    const receipt = JSON.parse(receiptRaw) as { overallStatus: string };
    expect(receipt.overallStatus).toBe("partial");
  });

  it("executes analyze -> plan -> apply_all with outDir without mutating source repo", async () => {
    const sourceDir = await mkdtemp(join(tmpdir(), "newleaf-mcp-src-"));
    const outDir = await mkdtemp(join(tmpdir(), "newleaf-mcp-out-"));
    tempDirs.push(sourceDir, outDir);

    const originalPkg = JSON.stringify(
      {
        name: "legacy-cra-sample",
        version: "1.0.0",
        dependencies: {
          react: "^17.0.2",
          "react-dom": "^17.0.2",
          "react-scripts": "5.0.1",
        },
      },
      null,
      2,
    );
    await writeFile(join(sourceDir, "package.json"), originalPkg, "utf8");
    await writeFile(
      join(sourceDir, "newleaf.config.json"),
      JSON.stringify({
        verify: {
          build: "echo ok",
          typecheck: "echo ok",
          lint: "echo ok",
          test: "echo ok",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(sourceDir, "package-lock.json"),
      JSON.stringify(
        {
          name: "legacy-cra-sample",
          version: "1.0.0",
          lockfileVersion: 3,
          requires: true,
          packages: {
            "": {
              name: "legacy-cra-sample",
              version: "1.0.0",
              dependencies: {
                react: "^17.0.2",
                "react-dom": "^17.0.2",
                "react-scripts": "5.0.1",
              },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await mkdir(join(sourceDir, "src"), { recursive: true });
    await writeFile(
      join(sourceDir, "src", "App.tsx"),
      "export function App() { return <div>{process.env.REACT_APP_API_URL}</div>; }\n",
      "utf8",
    );

    const readiness = await executeAnalyzeTool({ projectRoot: sourceDir });
    expect(readiness.stack.reactVersion).toBe("^17.0.2");

    const plan = await runPlan({
      projectRoot: sourceDir,
      targets: ["react-to-nextjs"],
      packDirs: [resolve(import.meta.dirname, "../../../packs")],
      scanOptions: { offline: true },
      writePlan: true,
    });
    expect(plan.steps.length).toBeGreaterThan(0);

    const applied = await executeApplyAllTool({
      projectRoot: sourceDir,
      outDir,
      confirm: true,
      skipInstall: true,
      ts: true,
    });

    expect(applied.workspaceRoot).toBe(realpathSync(outDir));
    expect(applied.results.length).toBeGreaterThan(0);
    expect(applied.aiHandoff).toBeDefined();
    expect(applied.receiptPath).toContain("verify.md");

    // Source repository package.json must remain untouched
    const sourcePkgAfter = await readFile(join(sourceDir, "package.json"), "utf8");
    expect(sourcePkgAfter).toBe(originalPkg);

    // Output workspace should have Next.js dependency scaffolded
    const outPkgAfter = await readFile(join(outDir, "package.json"), "utf8");
    expect(outPkgAfter).toContain('"next"');
  }, 30000);

  describe("security guardrails (adversarial)", () => {
    it("rejects filesystem root and null-byte path injection", async () => {
      await expect(executeAnalyzeTool({ projectRoot: "/" })).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_CONFIG_INVALID",
      });
      await expect(executeAnalyzeTool({ projectRoot: "/tmp/evil\0path" })).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_CONFIG_INVALID",
      });
    });

    it("rejects overlapping outDir inside source projectRoot", async () => {
      const sourceDir = await mkdtemp(join(tmpdir(), "newleaf-mcp-overlap-"));
      tempDirs.push(sourceDir);
      await writeFile(join(sourceDir, "package.json"), '{"name":"a","version":"1.0.0"}', "utf8");

      await expect(
        executeApplyAllTool({
          projectRoot: sourceDir,
          outDir: join(sourceDir, "migrated"),
          confirm: true,
        }),
      ).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_CONFIG_INVALID",
      });
    });

    it("blocks symlink escapes outside NEWLEAF_MCP_ALLOWED_ROOTS", async () => {
      const allowedRoot = await mkdtemp(join(tmpdir(), "newleaf-allowed-"));
      const outsideDir = await mkdtemp(join(tmpdir(), "newleaf-outside-"));
      tempDirs.push(allowedRoot, outsideDir);

      const escapeLink = join(allowedRoot, "escape-link");
      await symlink(outsideDir, escapeLink);

      expect(() =>
        assertSafeWorkspacePath(escapeLink, {
          mustExist: true,
          allowedRoots: [allowedRoot],
        }),
      ).toThrow(/NEWLEAF_MCP_ALLOWED_ROOTS/);
    });

    it("rejects path traversal and flag injection in stepId and targets", () => {
      expect(() => assertSafeStepId("../etc/passwd")).toThrow();
      expect(() => assertSafeStepId("--evil")).toThrow();
      expect(() => assertSafeTargets(["--upload-to-evil"])).toThrow();
      expect(() => assertSafeTargets(["../../secret"])).toThrow();
      expect(assertSafeStepId("s1")).toBe("s1");
      expect(assertSafeTargets(["react-to-nextjs", "node@22"])).toEqual([
        "react-to-nextjs",
        "node@22",
      ]);
    });

    it("does not copy symlinks into outDir workspace", async () => {
      const sourceDir = await mkdtemp(join(tmpdir(), "newleaf-sym-src-"));
      const outsideSecret = await mkdtemp(join(tmpdir(), "newleaf-sym-secret-"));
      const outDir = await mkdtemp(join(tmpdir(), "newleaf-sym-out-"));
      tempDirs.push(sourceDir, outsideSecret, outDir);

      await writeFile(join(outsideSecret, "secret.txt"), "TOP_SECRET", "utf8");
      await writeFile(
        join(sourceDir, "package.json"),
        JSON.stringify({ name: "sym-app", version: "1.0.0" }),
        "utf8",
      );
      await symlink(join(outsideSecret, "secret.txt"), join(sourceDir, "leaked.txt"));

      const { prepareOutDirWorkspace } = await import("newleaf-core");
      await prepareOutDirWorkspace({ sourceRoot: sourceDir, outDir });
      expect(existsSync(join(outDir, "package.json"))).toBe(true);
      expect(existsSync(join(outDir, "leaked.txt"))).toBe(false);
    });
  });
});
