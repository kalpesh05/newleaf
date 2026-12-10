import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CLI_VERSION, createProgram } from "../src/index.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

describe("newleaf cli", () => {
  it("exposes the expected version and subcommands", () => {
    const program = createProgram();
    expect(program.version()).toBe(CLI_VERSION);
    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toEqual(
      expect.arrayContaining(["scan", "plan", "apply", "status", "rollback", "report", "pack"]),
    );
  });

  it("scaffolds and tests a pack via CLI pack new / pack test", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "newleaf-cli-pack-"));
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    });

    const prevExitCode = process.exitCode;
    try {
      const program = createProgram();
      await program.parseAsync([
        "node",
        "newleaf",
        "--json",
        "pack",
        "new",
        "demo-pack",
        "--packs-dir",
        dir,
      ]);
      const created = JSON.parse(chunks.join("")) as { ok: boolean; packId: string };
      expect(created.ok).toBe(true);
      expect(created.packId).toBe("demo-pack");

      chunks.length = 0;
      await program.parseAsync([
        "node",
        "newleaf",
        "--json",
        "pack",
        "test",
        "demo-pack",
        "--packs-dir",
        dir,
      ]);
      const tested = JSON.parse(chunks.join("")) as { passed: boolean; idempotent: boolean };
      expect(tested.passed).toBe(true);
      expect(tested.idempotent).toBe(true);
    } finally {
      process.exitCode = prevExitCode;
      spy.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs scan --offline --json against a fixture project", async () => {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    });

    const prevExitCode = process.exitCode;
    try {
      const program = createProgram();
      await program.parseAsync([
        "node",
        "newleaf",
        "--json",
        "scan",
        "--dir",
        resolve(FIXTURES_DIR, "native-module-app"),
        "--offline",
      ]);
      const parsed = JSON.parse(chunks.join("")) as {
        project: { packageManager: string };
        exposure: { nativeModuleCount: number };
      };
      expect(parsed.project.packageManager).toBe("npm");
      expect(parsed.exposure.nativeModuleCount).toBeGreaterThanOrEqual(1);
    } finally {
      process.exitCode = prevExitCode;
      spy.mockRestore();
    }
  });

  it("runs plan node@20 --offline --no-write --json against express-old-node", async () => {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
      return true;
    });

    const prevExitCode = process.exitCode;
    try {
      const program = createProgram();
      await program.parseAsync([
        "node",
        "newleaf",
        "--json",
        "plan",
        "node@20",
        "--dir",
        resolve(FIXTURES_DIR, "express-old-node"),
        "--offline",
        "--no-write",
      ]);
      const parsed = JSON.parse(chunks.join("")) as {
        steps: { packId: string }[];
      };
      expect(parsed.steps.map((s) => s.packId)).toEqual([
        "node-14-to-16",
        "node-16-to-18",
        "node-18-to-20",
      ]);
    } finally {
      process.exitCode = prevExitCode;
      spy.mockRestore();
    }
  });
});
