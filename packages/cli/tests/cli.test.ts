import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommand } from "newleaf-core";
import { describe, expect, it, vi } from "vitest";
import { CLI_VERSION, createProgram } from "../src/index.js";
import { runInteractiveWizard } from "../src/interactive.js";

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

  it("executes CLI when invoked through an npx-style bin symlink", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "newleaf-symlink-"));
    try {
      const binPath = resolve(dir, "newleaf");
      const distEntry = resolve(import.meta.dirname, "../dist/index.js");
      await symlink(distEntry, binPath);
      const res = await runCommand(process.execPath, [binPath, "--version"], { cwd: dir });
      expect(res.exitCode).toBe(0);
      expect(res.stdout.trim()).toBe(CLI_VERSION);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("auto-detects stack and guides target selection in interactive wizard", async () => {
    const dir = await mkdtemp(resolve(tmpdir(), "newleaf-wizard-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "cra-legacy",
          version: "1.0.0",
          dependencies: {
            react: "^17.0.2",
            "react-scripts": "5.0.1",
            "react-router-dom": "^5.3.4",
          },
        }),
        "utf8",
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "cra-legacy",
          version: "1.0.0",
          lockfileVersion: 3,
          packages: { "": { name: "cra-legacy", version: "1.0.0" } },
        }),
        "utf8",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(join(dir, "src/index.js"), "export const x = 1;\n", "utf8");

      const answers = ["", "y", "n"]; // Enter -> recommended targets, y -> dryRun, n -> autoBranch
      const outputChunks: string[] = [];

      const res = await runInteractiveWizard({
        projectRoot: dir,
        offline: true,
        ask: () => Promise.resolve(answers.shift() ?? ""),
        write: (text) => {
          outputChunks.push(text);
        },
      });

      expect(res.selectedTargets).toEqual([
        "cra-to-vite",
        "react-18-to-19",
        "react-router-v5-to-v6",
      ]);
      expect(res.dryRun).toBe(true);
      expect(res.autoBranch).toBe(false);
      expect(res.stepCount).toBeGreaterThan(0);
      expect(outputChunks.join("")).toContain("newleaf apply --all --dry-run");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
