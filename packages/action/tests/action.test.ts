import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runAction } from "../src/index.js";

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

describe("newleaf github action", () => {
  it("runs scan mode offline and produces grade and markdown report", async () => {
    const output = await runAction({
      mode: "scan",
      directory: resolve(FIXTURES_DIR, "native-module-app"),
      targets: [],
      offline: true,
    });

    expect(output.grade).toBe("C");
    expect(output.passed).toBe(true);
    expect(output.reportMarkdown).toContain("# NewLeaf Scan & Security Audit Report");
    expect(output.reportMarkdown).toContain("sharp");
  });

  it("runs analyze mode and enforces minConfidence gate", async () => {
    const base = await runAction({
      mode: "analyze",
      directory: resolve(FIXTURES_DIR, "react-17-app"),
      targets: [],
      offline: true,
    });

    expect(typeof base.confidence).toBe("number");
    expect(base.passed).toBe(true);
    expect(base.reportMarkdown).toContain("# Migration Readiness Audit");

    const passingGate = await runAction({
      mode: "analyze",
      directory: resolve(FIXTURES_DIR, "react-17-app"),
      targets: [],
      offline: true,
      minConfidence: 0,
    });
    expect(passingGate.passed).toBe(true);
    expect(passingGate.reportMarkdown).toContain("Readiness Gate:** PASS");

    const ssrDir = await mkdtemp(join(tmpdir(), "newleaf-action-ssr-"));
    tempDirs.push(ssrDir);
    await writeFile(
      join(ssrDir, "package.json"),
      JSON.stringify({
        name: "ssr-blocker-app",
        version: "1.0.0",
        dependencies: { react: "^18.0.0" },
      }),
      "utf8",
    );
    await writeFile(
      join(ssrDir, "App.tsx"),
      "export function App() { return <div>{window.location.href}</div>; }\n",
      "utf8",
    );

    const failingGate = await runAction({
      mode: "analyze",
      directory: ssrDir,
      targets: [],
      offline: true,
      minConfidence: 100,
    });
    expect(failingGate.passed).toBe(false);
    expect(failingGate.reportMarkdown).toContain("Readiness Gate:** FAIL");
  });

  it("runs verify mode and produces a verification table", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-action-verify-"));
    tempDirs.push(dir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ name: "verify-smoke", version: "1.0.0" }),
      "utf8",
    );

    const output = await runAction({
      mode: "verify",
      directory: dir,
      targets: [],
      offline: true,
    });

    expect(output.passed).toBe(true);
    expect(output.reportMarkdown).toContain("## NewLeaf Verification Report");
  });

  it("rejects apply mode without step", async () => {
    await expect(
      runAction({
        mode: "apply",
        directory: resolve(FIXTURES_DIR, "express-old-node"),
        targets: [],
        offline: true,
      }),
    ).rejects.toThrow("INPUT_STEP is required when mode=apply");
  });

  it("rejects filesystem root, invalid stepId, and flag-injected targets", async () => {
    await expect(
      runAction({
        mode: "analyze",
        directory: "/",
        targets: [],
        offline: true,
      }),
    ).rejects.toThrow(/filesystem root/);

    await expect(
      runAction({
        mode: "plan",
        directory: resolve(FIXTURES_DIR, "express-old-node"),
        targets: ["--evil"],
        offline: true,
      }),
    ).rejects.toThrow(/Invalid upgrade target/);

    await expect(
      runAction({
        mode: "apply",
        directory: resolve(FIXTURES_DIR, "express-old-node"),
        targets: [],
        step: "../evil",
        offline: true,
      }),
    ).rejects.toThrow(/Invalid step ID/);
  });
});
