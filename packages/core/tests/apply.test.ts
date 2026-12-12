import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FakeLlmProvider,
  getStatus,
  parseVerifyFailures,
  prepareOutDirWorkspace,
  runApply,
  runApplyAll,
  runCommand,
  runPlan,
  runRollback,
  type EndOfLifeClient,
  type OsvClient,
  type RegistryClient,
} from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");
const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

const OFFLINE_MOCKS: {
  registryClient: RegistryClient;
  osvClient: OsvClient;
  eolClient: EndOfLifeClient;
} = {
  registryClient: { getPackageSummary: () => Promise.resolve(undefined) },
  osvClient: { queryBatch: () => Promise.resolve(new Map()) },
  eolClient: { getNodeCycles: () => Promise.resolve([]) },
};

async function initTempGitRepoFromFixture(fixtureName: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-apply-"));
  await cp(join(FIXTURES_DIR, fixtureName), dir, { recursive: true });
  await writeFile(join(dir, ".gitignore"), ".newleaf/\nnode_modules/\n");
  await runCommand("git", ["init"], { cwd: dir, throwOnNonZero: true });
  await runCommand("git", ["config", "user.email", "test@newleaf.dev"], {
    cwd: dir,
    throwOnNonZero: true,
  });
  await runCommand("git", ["config", "user.name", "NewLeaf Test"], {
    cwd: dir,
    throwOnNonZero: true,
  });
  await runCommand("git", ["add", "-A"], { cwd: dir, throwOnNonZero: true });
  await runCommand("git", ["commit", "-m", "initial"], { cwd: dir, throwOnNonZero: true });
  return dir;
}

describe("verify failure parsers", () => {
  it("parses tsc, eslint, and vitest failure formats", () => {
    const tscOut =
      "src/index.ts(12,5): error TS2322: Type 'number' is not assignable to type 'string'.";
    expect(parseVerifyFailures("typecheck", tscOut)).toEqual([
      {
        file: "src/index.ts",
        line: 12,
        message: "TS2322: Type 'number' is not assignable to type 'string'.",
      },
    ]);

    const eslintOut = "src/app.ts:4:10: error Unexpected any";
    expect(parseVerifyFailures("lint", eslintOut)).toEqual([
      { file: "src/app.ts", line: 4, message: "error Unexpected any" },
    ]);

    const vitestOut = " FAIL  tests/app.test.ts > adds numbers";
    expect(parseVerifyFailures("test", vitestOut)).toEqual([
      { file: "tests/app.test.ts", message: "> adds numbers" },
    ]);
  });

  it("parses bundler import errors and SSR ReferenceError frames in build output", () => {
    const buildOut = [
      "./src/client/pages/dashboard_New/index.js",
      "Attempted import error: 'unmountComponentAtNode' is not exported from 'react-dom'.",
      "",
      "ReferenceError: window is not defined",
      "    at NotFoundPage.UNSAFE_componentWillMount (src/client/pages/notFoundPage/index.js:12:5)",
    ].join("\n");

    expect(parseVerifyFailures("build", buildOut)).toEqual([
      {
        file: "src/client/pages/dashboard_New/index.js",
        message:
          "Attempted import error: 'unmountComponentAtNode' is not exported from 'react-dom'.",
      },
      {
        file: "src/client/pages/notFoundPage/index.js",
        line: 12,
        message: "ReferenceError: window is not defined",
      },
    ]);
  });
});

describe("apply, repair, resume, and rollback", () => {
  it("applies a Node step on a git branch, updates .nvmrc/engines, and rolls back cleanly", async () => {
    const dir = await initTempGitRepoFromFixture("express-old-node");
    try {
      await runPlan({
        projectRoot: dir,
        targets: ["node@16"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      const beforeHead = (
        await runCommand("git", ["rev-parse", "HEAD"], { cwd: dir, throwOnNonZero: true })
      ).stdout.trim();

      const result = await runApply({
        projectRoot: dir,
        stepId: "s1",
        skipInstall: true,
      });

      expect(result.status).toBe("success");
      expect(result.branch).toBe("newleaf/s1-node-14-to-16");
      expect((await readFile(join(dir, ".nvmrc"), "utf8")).trim()).toBe("16");

      const status = await getStatus(dir);
      expect(status[0]?.status).toBe("success");

      const rolled = await runRollback({ projectRoot: dir, stepId: "s1" });
      expect(rolled.restoredCommit).toBe(beforeHead);
      expect((await readFile(join(dir, ".nvmrc"), "utf8")).trim()).toBe("14");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("repairs a failing check using FakeLlmProvider while rejecting forbidden patches", async () => {
    const dir = await initTempGitRepoFromFixture("express-old-node");
    try {
      await writeFile(join(dir, "index.js"), "const ok = false;\nif (!ok) { process.exit(1); }\n");
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "express-old-node",
            version: "1.0.0",
            engines: { node: ">=14" },
            scripts: { test: "node index.js" },
            dependencies: { express: "^4.17.1" },
          },
          null,
          2,
        ),
      );
      await runCommand("git", ["add", "-A"], { cwd: dir, throwOnNonZero: true });
      await runCommand("git", ["commit", "-m", "add failing test"], {
        cwd: dir,
        throwOnNonZero: true,
      });

      await runPlan({
        projectRoot: dir,
        targets: ["node@16"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      // Baseline already fails -> test is NOT a regression; let's test a step that introduces a failure
      // by making index.js fail only when .nvmrc is 16!
      await writeFile(
        join(dir, "index.js"),
        "const fs = require('node:fs');\nif (fs.readFileSync('.nvmrc', 'utf8').trim() === '16') { process.exit(1); }\n",
      );
      await runCommand("git", ["add", "-A"], { cwd: dir, throwOnNonZero: true });
      await runCommand("git", ["commit", "-m", "fail on node 16"], {
        cwd: dir,
        throwOnNonZero: true,
      });

      const fakeLlm = new FakeLlmProvider([
        // Attempt 1: forbidden @ts-ignore -> rejected by guardrails
        "--- a/index.js\n+++ b/index.js\n@@ -1,2 +1,2 @@\n+// @ts-ignore\n const fs = require('node:fs');",
        // Attempt 2: valid fix
        "--- a/index.js\n+++ b/index.js\n@@ -1,2 +1,2 @@\n const fs = require('node:fs');\n-if (fs.readFileSync('.nvmrc', 'utf8').trim() === '16') { process.exit(1); }\n+if (fs.readFileSync('.nvmrc', 'utf8').trim() === '16') { process.exit(0); }",
      ]);

      const result = await runApply({
        projectRoot: dir,
        stepId: "s1",
        skipInstall: true,
        config: {
          verify: { test: "node index.js" },
          policy: { minReleaseAgeDays: 7, allowYoungIfSecurityFix: true, requireProvenance: false },
          ignore: [],
          install: { ignoreScripts: false },
          repair: { enabled: true, maxAttempts: 3, maxFiles: 4, maxChangedLines: 50 },
          packs: { extra: [] },
        },
        llmProvider: fakeLlm,
      });

      expect(result.status).toBe("success");
      expect(result.repairAttempts).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("clones into a new --out-dir folder and applies all steps sequentially without touching source", async () => {
    const srcDir = await initTempGitRepoFromFixture("express-old-node");
    const outDir = await mkdtemp(join(tmpdir(), "newleaf-outdir-"));
    await rm(outDir, { recursive: true, force: true });

    try {
      await runPlan({
        projectRoot: srcDir,
        targets: ["node@18"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      const targetRoot = await prepareOutDirWorkspace({ sourceRoot: srcDir, outDir });
      const results = await runApplyAll({ projectRoot: targetRoot, skipInstall: true });

      expect(results.map((r) => r.stepId)).toEqual(["s1", "s2"]);
      expect(results.every((r) => r.status === "success")).toBe(true);
      expect((await readFile(join(targetRoot, ".nvmrc"), "utf8")).trim()).toBe("18");
      // Original source project remains untouched at Node 14
      expect((await readFile(join(srcDir, ".nvmrc"), "utf8")).trim()).toBe("14");
    } finally {
      await rm(srcDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
