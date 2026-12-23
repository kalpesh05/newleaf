import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FakeLlmProvider,
  VerifyReceiptSchema,
  applyDeterministicCompileFixes,
  buildVerifyReceipt,
  getRegressions,
  getStatus,
  parsePeerConflictError,
  parseVerifyFailures,
  prepareOutDirWorkspace,
  renderVerifyReceiptMarkdown,
  resolveVerifiers,
  runApply,
  runApplyAll,
  runCommand,
  runPlan,
  runRollback,
  runVerifiers,
  updatePackageJsonDeps,
  writeVerifyReceipt,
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

  it("v66 Milestone B: parses ERESOLVE peer conflicts, Next.js TS errors, and applies deterministic compile fixes", async () => {
    const peerErr = parsePeerConflictError(
      [
        "npm ERR! code ERESOLVE",
        "npm ERR! ERESOLVE unable to resolve dependency tree",
        'npm ERR! Could not resolve dependency: peer react@"^17.0.0" from legacy-widget@1.0.0',
      ].join("\n"),
    );
    expect(peerErr.isPeerConflict).toBe(true);
    expect(peerErr.summary).toContain("ERESOLVE");
    expect(parsePeerConflictError("npm ERR! 404 Not Found").isPeerConflict).toBe(false);

    const parsedNext = parseVerifyFailures(
      "build",
      [
        "./account/Addons/InjectedCheckoutForm.tsx:3:15",
        "Type error: Type 'true' is not assignable to type 'number | false'.",
      ].join("\n"),
    );
    expect(parsedNext).toEqual([
      {
        file: "account/Addons/InjectedCheckoutForm.tsx",
        line: 3,
        message: "Type error: Type 'true' is not assignable to type 'number | false'.",
      },
    ]);

    const dir = await mkdtemp(join(tmpdir(), "newleaf-v66-det-"));
    try {
      await mkdir(join(dir, "account", "Addons"), { recursive: true });
      await mkdir(join(dir, "src", "helpers"), { recursive: true });
      await writeFile(join(dir, "src", "helpers", "crypt.ts"), "export const x = 1;\n");
      await writeFile(
        join(dir, "account", "Addons", "InjectedCheckoutForm.tsx"),
        [
          'import { x } from "../../src/helpers/crypt.js";',
          "export function f() {",
          "  return { autoClose: true, x };",
          "}",
        ].join("\n"),
      );

      const det = await applyDeterministicCompileFixes(dir, [
        {
          verifier: "build",
          status: "fail",
          durationMs: 10,
          logPath: "build.log",
          failures: [
            {
              file: "account/Addons/InjectedCheckoutForm.tsx",
              line: 3,
              message: "Type error: Type 'true' is not assignable to type 'number | false'.",
            },
            {
              file: "account/Addons/InjectedCheckoutForm.tsx",
              line: 1,
              message:
                "Cannot find module '../../src/helpers/crypt.js' or its corresponding type declarations.",
            },
          ],
        },
      ]);
      expect(det.fixedFiles).toEqual(["account/Addons/InjectedCheckoutForm.tsx"]);
      const updated = await readFile(
        join(dir, "account", "Addons", "InjectedCheckoutForm.tsx"),
        "utf8",
      );
      expect(updated).toContain('import { x } from "../../src/helpers/crypt";');
      expect(updated).toContain("autoClose: 5000");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v67 Milestone C: generates Zod-validated .newleaf/verify.json and .newleaf/verify.md receipts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v67-receipt-"));
    try {
      const fullPass = buildVerifyReceipt({
        stepResults: [
          {
            stepId: "s1",
            branch: "newleaf/s1",
            status: "success",
            commits: ["abc"],
            repairAttempts: 0,
            unresolved: [],
            verify: [
              { verifier: "build", status: "pass", durationMs: 10, logPath: "b.log", failures: [] },
              {
                verifier: "typecheck",
                status: "pass",
                durationMs: 10,
                logPath: "t.log",
                failures: [],
              },
              { verifier: "test", status: "pass", durationMs: 10, logPath: "u.log", failures: [] },
            ],
          },
        ],
        smokeCheck: { passed: true, checkedRoutes: 3, failures: [] },
        now: new Date("2026-12-17T00:00:00Z"),
      });
      expect(VerifyReceiptSchema.parse(fullPass).overallStatus).toBe("pass");
      expect(fullPass.verifiedPassing.map((i) => i.name)).toEqual([
        "build",
        "typecheck",
        "test",
        "route-smoke",
      ]);
      expect(fullPass.notVerifiedOrManual).toHaveLength(0);

      const partial = buildVerifyReceipt({
        stepResults: [
          {
            stepId: "s1",
            branch: "newleaf/s1",
            status: "partial",
            commits: [],
            repairAttempts: 1,
            unresolved: ["[build] src/app.tsx: Type error"],
            verify: [
              { verifier: "build", status: "fail", durationMs: 10, logPath: "b.log", failures: [] },
            ],
          },
        ],
        plan: {
          createdAt: "2026-12-17T00:00:00Z",
          targets: ["nextjs", "--all"],
          steps: [],
          warnings: [],
          dependencyAudit: [
            {
              name: "eslint",
              current: "6.8.0",
              target: "9.0.0",
              tier: "major-gated",
              reason: "Cross-major update with no AST codemod pack",
            },
          ],
        },
        now: new Date("2026-12-17T00:00:00Z"),
      });
      expect(partial.overallStatus).toBe("partial");
      expect(partial.notVerifiedOrManual.some((i) => i.name === "dep:eslint")).toBe(true);
      expect(partial.notVerifiedOrManual.some((i) => i.name === "test")).toBe(true);

      const { jsonPath, mdPath } = await writeVerifyReceipt(dir, partial);
      const savedJson = VerifyReceiptSchema.parse(
        JSON.parse(await readFile(jsonPath, "utf8")) as unknown,
      );
      expect(savedJson.overallStatus).toBe("partial");
      const md = await readFile(mdPath, "utf8");
      expect(md).toContain("# Verification Receipt");
      expect(md).toContain("## Verified & Passing");
      expect(md).toContain("## Not Verified / Manual Review");
      expect(md).toContain("dep:eslint");
      expect(renderVerifyReceiptMarkdown(fullPass)).toContain("**Overall Status:** `pass`");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 1: updatePackageJsonDeps supports add, update, and remove across sections", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-deps-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "deps-test",
            version: "1.0.0",
            dependencies: { react: "^17.0.0", "react-scripts": "4.0.3" },
            devDependencies: { eslint: "^6.8.0" },
          },
          null,
          2,
        ),
      );

      const changed = await updatePackageJsonDeps(dir, [
        { name: "next", to: "^15.0.0", action: "add" },
        { name: "typescript", to: "^5.7.3", action: "add", section: "devDependencies" },
        { name: "eslint", to: "^8.57.1" },
        { name: "react-scripts", to: "*", action: "remove" },
        { name: "not-installed", to: "^1.0.0" },
      ]);

      expect(changed).toEqual(["package.json"]);
      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
      };
      expect(pkg.dependencies.next).toBe("^15.0.0");
      expect(pkg.dependencies["react-scripts"]).toBeUndefined();
      expect(pkg.dependencies["not-installed"]).toBeUndefined();
      expect(pkg.devDependencies.eslint).toBe("^8.57.1");
      expect(pkg.devDependencies.typescript).toBe("^5.7.3");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 1: --skip-install skips runtime build/typecheck/lint verifiers and marks receipt partial", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-skip-install-"));
    try {
      const progressMessages: string[] = [];
      const skipped = await runVerifiers({
        project: {
          root: dir,
          packageManager: "npm",
          workspaces: [],
          nodeVersionSources: [],
          scripts: { build: "next build", lint: "eslint ." },
          language: "ts",
        },
        stepId: "s1",
        config: {},
        skipVerifiers: new Set(["build", "typecheck", "lint"]),
        skipReason: "--skip-install: node_modules not reconciled with package.json",
        onProgress: (msg) => progressMessages.push(msg),
      });

      expect(progressMessages).toHaveLength(3);
      expect(progressMessages[0]).toContain("skipped");
      expect(skipped).toHaveLength(3);
      expect(skipped.every((v) => v.status === "skipped")).toBe(true);
      expect(skipped[0]?.failures[0]?.message).toContain("--skip-install");

      const receipt = buildVerifyReceipt({
        stepResults: [
          {
            stepId: "s1",
            branch: "newleaf/s1",
            status: "success",
            commits: [],
            repairAttempts: 0,
            unresolved: [],
            verify: skipped,
          },
        ],
        now: new Date("2026-12-17T00:00:00Z"),
      });

      expect(receipt.overallStatus).toBe("partial");
      expect(receipt.notVerifiedOrManual.some((i) => i.name === "build")).toBe(true);
      expect(receipt.notVerifiedOrManual.some((i) => i.name === "typecheck")).toBe(true);
      expect(receipt.notVerifiedOrManual.some((i) => i.name === "lint")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 3: getRegressions does not let broken legacy build mask failing next build", () => {
    const baseline = [
      {
        verifier: "build",
        status: "fail" as const,
        command: "set NODE_ENV=production & webpack",
        durationMs: 10,
        logPath: "b0.log",
        failures: [],
      },
    ];
    const current = [
      {
        verifier: "build",
        status: "fail" as const,
        command: "next build",
        durationMs: 10,
        logPath: "b1.log",
        failures: [{ message: "Type error" }],
      },
    ];
    const regressions = getRegressions(baseline, current);
    expect(regressions).toHaveLength(1);
    expect(regressions[0]?.command).toBe("next build");
  });

  it("Milestone 3: resolveVerifiers runs full tsc before next build and adds standalone eslint", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m3-verifiers-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "account"), { recursive: true });
      const verifiers = resolveVerifiers(
        {
          root: dir,
          packageManager: "npm",
          workspaces: [],
          nodeVersionSources: [],
          scripts: { build: "next build" },
          language: "ts",
        },
        {},
      );
      expect(verifiers.map((v) => v.verifier)).toEqual(["typecheck", "build", "lint"]);
      expect(verifiers[0]?.command).toContain("--pretty false");
      expect(verifiers[2]?.command).toBe("npx eslint src account");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 3: deterministic repair handles ToastOptions position as const and double-quoted .js imports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m3-det-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(join(dir, "src", "helper.ts"), "export const ok = 1;\n");
      await writeFile(
        join(dir, "src", "ToastCaller.tsx"),
        [
          'import { ok } from "./helper.js";',
          'toast.error("err", {',
          '  position: "bottom-left",',
          "  autoClose: true,",
          "});",
        ].join("\n"),
      );

      const det = await applyDeterministicCompileFixes(dir, [
        {
          verifier: "typecheck",
          status: "fail",
          durationMs: 1,
          logPath: "",
          failures: [
            {
              file: "src/ToastCaller.tsx",
              line: 1,
              message: 'Cannot find module "./helper.js" or its corresponding type declarations.',
            },
            {
              file: "src/ToastCaller.tsx",
              line: 2,
              message:
                "Argument of type '{ position: string; autoClose: boolean; }' is not assignable to parameter of type 'ToastOptions<unknown>'. Types of property 'position' are incompatible.",
            },
            {
              file: "src/ToastCaller.tsx",
              line: 4,
              message: "Type 'true' is not assignable to type 'number | false'.",
            },
          ],
        },
      ]);

      expect(det.fixedFiles).toEqual(["src/ToastCaller.tsx"]);
      const updated = await readFile(join(dir, "src", "ToastCaller.tsx"), "utf8");
      expect(updated).toContain('from "./helper"');
      expect(updated).toContain('position: "bottom-left" as const');
      expect(updated).toContain("autoClose: 5000");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("places express-to-nestjs dev tooling companions in devDependencies", async () => {
    const dir = await initTempGitRepoFromFixture("express-old-node");
    try {
      await runPlan({
        projectRoot: dir,
        targets: ["express-to-nestjs"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      const results = await runApplyAll({ projectRoot: dir, skipInstall: true });
      expect(results.every((r) => r.status === "success")).toBe(true);

      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      expect(pkg.devDependencies?.typescript).toBeDefined();
      expect(pkg.devDependencies?.tsx).toBeDefined();
      expect(pkg.devDependencies?.["@types/node"]).toBeDefined();
      expect(pkg.devDependencies?.["@types/jest"]).toBeDefined();
      expect(pkg.devDependencies?.["@nestjs/testing"]).toBeDefined();
      expect(pkg.dependencies?.typescript).toBeUndefined();
      expect(pkg.dependencies?.tsx).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("chains express-js-to-ts before express-to-nestjs when ts: true is set", async () => {
    const dir = await initTempGitRepoFromFixture("express-old-node");
    try {
      await runPlan({
        projectRoot: dir,
        targets: ["express-to-nestjs"],
        ts: true,
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      const results = await runApplyAll({ projectRoot: dir, skipInstall: true, ts: true });
      expect(results.length).toBe(2);
      expect(results.every((r) => r.status === "success")).toBe(true);

      expect(existsSync(join(dir, "index.ts"))).toBe(true);
      expect(existsSync(join(dir, "index.js"))).toBe(false);
      expect(existsSync(join(dir, "src", "nest", "main.ts"))).toBe(true);
      expect(existsSync(join(dir, "src", "nest", "app.module.ts"))).toBe(true);

      const tsconfig = JSON.parse(await readFile(join(dir, "tsconfig.json"), "utf8")) as {
        compilerOptions?: {
          experimentalDecorators?: boolean;
          emitDecoratorMetadata?: boolean;
          module?: string;
          rootDir?: string;
        };
      };
      expect(tsconfig.compilerOptions?.experimentalDecorators).toBe(true);
      expect(tsconfig.compilerOptions?.emitDecoratorMetadata).toBe(true);
      expect(tsconfig.compilerOptions?.module).toBe("CommonJS");
      expect(tsconfig.compilerOptions?.rootDir).toBe(".");
      const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
      expect(gitignore).toContain("dist/");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skips install-dependent baseline verifiers across all steps when skipInstall is set and upgrades react<18", async () => {
    const srcDir = await initTempGitRepoFromFixture("react-17-app");
    const outDir = await mkdtemp(join(tmpdir(), "newleaf-r17-outdir-"));
    await rm(outDir, { recursive: true, force: true });
    try {
      await runPlan({
        projectRoot: srcDir,
        targets: ["react-to-nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });

      const targetRoot = await prepareOutDirWorkspace({ sourceRoot: srcDir, outDir });
      const results = await runApplyAll({
        projectRoot: targetRoot,
        skipInstall: true,
        ts: true,
      });

      expect(results.map((r) => r.stepId)).toEqual(["s1", "s2", "s3", "s4"]);
      expect(results.every((r) => r.status === "success")).toBe(true);
      expect(
        results.every((r) => r.verify.some((v) => v.verifier === "typecheck" && v.status === "skipped")),
      ).toBe(true);

      const pkg = JSON.parse(await readFile(join(targetRoot, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      expect(pkg.dependencies?.react).toBe("^18.3.1");
      expect(pkg.dependencies?.["react-dom"]).toBe("^18.3.1");
      expect(pkg.devDependencies?.typescript).toBe("^5.7.3");
    } finally {
      await rm(srcDir, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
