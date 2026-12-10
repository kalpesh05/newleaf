import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runPackTest, scaffoldPack } from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");

describe("pack authoring and test harness", () => {
  it("scaffolds a valid pack and passes runPackTest with idempotency", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-packs-"));
    try {
      const packDir = await scaffoldPack(dir, "sample-upgrade");
      const res = await runPackTest(packDir);
      expect(res.packId).toBe("sample-upgrade");
      expect(res.passed).toBe(true);
      expect(res.idempotent).toBe(true);
      expect(res.diffs).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("detects fixture mismatch when after/ differs from transform output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-packs-fail-"));
    try {
      const packDir = await scaffoldPack(dir, "mismatch-pack");
      await writeFile(
        join(packDir, "fixtures", "after", "package.json"),
        JSON.stringify({ name: "different", version: "2.0.0" }, null, 2),
      );
      const res = await runPackTest(packDir);
      expect(res.passed).toBe(false);
      expect(res.diffs.join(" ")).toContain("Content mismatch in package.json");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("passes runPackTest with idempotency on codemod packs", async () => {
    for (const packId of [
      "react-17-to-18",
      "express-js-to-ts",
      "react-to-nextjs",
      "next-14-to-15",
      "cra-to-vite",
    ]) {
      const res = await runPackTest(join(PACKS_DIR, packId));
      expect(res.diffs).toEqual([]);
      expect(res.passed).toBe(true);
      expect(res.idempotent).toBe(true);
    }
  });
});
