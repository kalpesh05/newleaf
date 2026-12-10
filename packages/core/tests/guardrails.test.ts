import { describe, expect, it } from "vitest";
import { evaluatePatchGuardrails } from "../src/index.js";

const DEFAULT_LIMITS = { maxFiles: 5, maxChangedLines: 50 };

describe("repair guardrails (adversarial)", () => {
  it("allows a clean, bounded unified diff", () => {
    const diff = [
      "--- a/src/server.ts",
      "+++ b/src/server.ts",
      "@@ -1,3 +1,3 @@",
      "-const x: string = 123;",
      "+const x: string = String(123);",
    ].join("\n");

    const verdict = evaluatePatchGuardrails(diff, DEFAULT_LIMITS);
    expect(verdict.allowed).toBe(true);
    expect(verdict.touchedFiles).toEqual(["src/server.ts"]);
    expect(verdict.changedLines).toBe(2);
  });

  it("rejects test skipping (.skip, xit)", () => {
    const skipDiff = [
      "--- a/tests/app.test.ts",
      "+++ b/tests/app.test.ts",
      "@@ -1,3 +1,3 @@",
      "-it('works', () => {});",
      "+it.skip('works', () => {});",
    ].join("\n");

    const verdict = evaluatePatchGuardrails(skipDiff, DEFAULT_LIMITS);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("Skips or isolates tests");
  });

  it("rejects @ts-ignore, @ts-nocheck, eslint-disable, and any casts", () => {
    const patterns = [
      "+// @ts-ignore",
      "+// @ts-nocheck",
      "+// eslint-disable-next-line",
      "+const x = foo as any;",
      "+const y: any = bar;",
    ];

    for (const line of patterns) {
      const diff = `--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const a = 1;\n${line}`;
      const verdict = evaluatePatchGuardrails(diff, DEFAULT_LIMITS);
      expect(verdict.allowed).toBe(false);
    }
  });

  it("rejects edits to lockfiles, CI configs, and tsconfig/eslint/vitest configs", () => {
    const protectedFiles = [
      "package-lock.json",
      "pnpm-lock.yaml",
      "yarn.lock",
      ".github/workflows/ci.yml",
      "tsconfig.json",
      "eslint.config.mjs",
      "vitest.config.ts",
    ];

    for (const file of protectedFiles) {
      const diff = `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-a\n+b`;
      const verdict = evaluatePatchGuardrails(diff, DEFAULT_LIMITS);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reasons.join(" ")).toContain("protected config or lockfile");
    }
  });

  it("rejects path traversal outside project root", () => {
    const diff = "--- a/../outside.ts\n+++ b/../outside.ts\n@@ -1 +1 @@\n-a\n+b";
    const verdict = evaluatePatchGuardrails(diff, DEFAULT_LIMITS);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("escapes project root");
  });

  it("rejects patches exceeding maxFiles or maxChangedLines", () => {
    const diff = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "-1",
      "+2",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "-1",
      "+2",
    ].join("\n");

    const fileLimitVerdict = evaluatePatchGuardrails(diff, { maxFiles: 1, maxChangedLines: 50 });
    expect(fileLimitVerdict.allowed).toBe(false);
    expect(fileLimitVerdict.reasons.join(" ")).toContain("maxFiles");

    const lineLimitVerdict = evaluatePatchGuardrails(diff, { maxFiles: 5, maxChangedLines: 2 });
    expect(lineLimitVerdict.allowed).toBe(false);
    expect(lineLimitVerdict.reasons.join(" ")).toContain("maxChangedLines");
  });
});
