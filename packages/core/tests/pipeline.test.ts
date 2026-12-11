import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import {
  AstContext,
  createUnifiedDiff,
  defineTransform,
  ensureModernizeBranch,
  formatMigrateTodo,
  getCurrentBranch,
  runApply,
  runCommand,
  runPipeline,
  runPlan,
  type EndOfLifeClient,
  type OsvClient,
  type RegistryClient,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-pipeline-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  return dir;
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("3-stage AST pipeline", () => {
  it("validates plugin metadata via defineTransform", () => {
    expect(() =>
      defineTransform({
        name: "",
        detect: () => false,
        transform: () => undefined,
      }),
    ).toThrow();

    const valid = defineTransform({
      name: "test-plugin",
      target: "vite",
      detect: () => true,
      transform: () => undefined,
    });
    expect(valid.name).toBe("test-plugin");
    expect(formatMigrateTodo("verify runtime parity")).toBe(
      "// TODO(migrate): verify runtime parity",
    );
  });

  it("respects file-level and node-level // @migrate-ignore directives", async () => {
    const root = await makeTempProject({
      "src/ignored-file.tsx": [
        "// @migrate-ignore",
        'import { Link } from "react-router-dom";',
        "export const A = () => <Link to='/a'>A</Link>;",
      ].join("\n"),
      "src/partial.tsx": [
        'import { Link } from "react-router-dom";',
        "// @migrate-ignore",
        'import { useNavigate } from "react-router-dom";',
        "export function Nav() {",
        "  // @migrate-ignore",
        "  const nav = useNavigate();",
        "  return <Link to='/home'>Home</Link>;",
        "}",
      ].join("\n"),
    });

    const ctx = await AstContext.fromProject(root);
    expect(ctx.getFilePaths()).toEqual(["src/partial.tsx"]);
    expect(ctx.isFileIgnored("src/ignored-file.tsx")).toBe(true);

    const calls = ctx.findNodes("src/partial.tsx", ts.isCallExpression);
    expect(calls).toHaveLength(0);

    const changed = ctx.rewriteImports("src/partial.tsx", (spec) =>
      spec === "react-router-dom" ? "next/link" : undefined,
    );
    expect(changed).toBe(true);

    const updated = ctx.getFileContent("src/partial.tsx") ?? "";
    // First import had @migrate-ignore above it so it stayed react-router-dom
    expect(updated).toContain('import { useNavigate } from "react-router-dom";');
    // Second import was rewritten
    expect(updated).toContain('import { Link } from "next/link";');
  });

  it("previews unified diffs and planned moves in --dry-run without modifying disk", async () => {
    const originalHome = [
      'import { Link } from "react-router-dom";',
      "export default function Home() {",
      "  return <Link to='/about'>About</Link>;",
      "}",
      "",
    ].join("\n");

    const root = await makeTempProject({
      "src/pages/Home.jsx": originalHome,
    });

    const plugin = defineTransform({
      name: "demo-router-rewrite",
      detect: (ctx) => ctx.getFilePaths().length > 0,
      transform: (ctx) => {
        for (const file of ctx.getFilePaths()) {
          ctx.rewriteImports(file, (spec) =>
            spec === "react-router-dom" ? "next/link" : undefined,
          );
        }
        ctx.stageFileMove("src/pages/Home.jsx", "app/home/page.tsx", "App Router page");
        return { notes: ["Rewrote router imports"] };
      },
    });

    const result = await runPipeline({
      projectRoot: root,
      plugins: [plugin],
      dryRun: true,
    });

    expect(result.matchedPlugins).toEqual(["demo-router-rewrite"]);
    expect(result.writeResult.dryRun).toBe(true);
    expect(result.writeResult.writtenFiles).toEqual([]);
    expect(result.writeResult.executedMoves).toEqual([]);
    expect(result.writeResult.preview).toContain("src/pages/Home.jsx -> app/home/page.tsx");
    expect(result.writeResult.preview).toContain('-import { Link } from "react-router-dom";');
    expect(result.writeResult.preview).toContain('+import { Link } from "next/link";');

    // Verify disk was untouched
    expect(await readFile(join(root, "src/pages/Home.jsx"), "utf8")).toBe(originalHome);
    expect(await exists(join(root, "app/home/page.tsx"))).toBe(false);
  });

  it("writes changes and executes file moves when dryRun is false", async () => {
    const root = await makeTempProject({
      "src/pages/Home.jsx": 'import { Link } from "react-router-dom";\n',
    });

    const plugin = defineTransform({
      name: "demo-apply",
      detect: () => true,
      transform: (ctx) => {
        ctx.rewriteImports("src/pages/Home.jsx", () => "next/link");
        ctx.stageFileMove("src/pages/Home.jsx", "app/home/page.tsx");
      },
    });

    const result = await runPipeline({
      projectRoot: root,
      plugins: [plugin],
      dryRun: false,
    });

    expect(result.writeResult.dryRun).toBe(false);
    expect(result.writeResult.writtenFiles).toEqual(["src/pages/Home.jsx"]);
    expect(result.writeResult.executedMoves).toHaveLength(1);
    expect(await exists(join(root, "src/pages/Home.jsx"))).toBe(false);
    expect(await readFile(join(root, "app/home/page.tsx"), "utf8")).toBe(
      'import { Link } from "next/link";\n',
    );
  });

  it("creates colorized unified diffs when color is enabled", () => {
    const diff = createUnifiedDiff("a.ts", "const a = 1;\n", "const a = 2;\n", { color: true });
    expect(diff).toContain("\u001b[31m-const a = 1;\u001b[0m");
    expect(diff).toContain("\u001b[32m+const a = 2;\u001b[0m");
  });

  it("generates unified diff preview on runApply --dry-run and supports chore/react-modernize", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "node-dry-run-demo",
        version: "1.0.0",
        engines: { node: ">=18.0.0" },
      }),
      "package-lock.json": JSON.stringify({
        name: "node-dry-run-demo",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: { "": { name: "node-dry-run-demo", version: "1.0.0" } },
      }),
      ".nvmrc": "18\n",
    });

    await runCommand("git", ["init"], { cwd: root, throwOnNonZero: true });
    await runCommand("git", ["config", "user.email", "test@example.com"], {
      cwd: root,
      throwOnNonZero: true,
    });
    await runCommand("git", ["config", "user.name", "Test"], {
      cwd: root,
      throwOnNonZero: true,
    });
    await runCommand("git", ["add", "-A"], { cwd: root, throwOnNonZero: true });
    await runCommand("git", ["commit", "-m", "init"], { cwd: root, throwOnNonZero: true });

    const offlineMocks: {
      registryClient: RegistryClient;
      osvClient: OsvClient;
      eolClient: EndOfLifeClient;
    } = {
      registryClient: { getPackageSummary: () => Promise.resolve(undefined) },
      osvClient: { queryBatch: () => Promise.resolve(new Map()) },
      eolClient: { getNodeCycles: () => Promise.resolve([]) },
    };

    const plan = await runPlan({
      projectRoot: root,
      targets: ["node@20"],
      scanOptions: offlineMocks,
      writePlan: true,
    });
    const stepId = plan.steps[0]?.id ?? "";
    expect(stepId).toBeTruthy();

    const dry = await runApply({
      projectRoot: root,
      stepId,
      dryRun: true,
    });
    expect(dry.dryRunPreview).toContain("--- a/.nvmrc");
    expect(dry.dryRunPreview).toContain("-18");
    expect(dry.dryRunPreview).toContain("+20");
    // Original .nvmrc on disk must remain untouched
    expect(await readFile(join(root, ".nvmrc"), "utf8")).toBe("18\n");

    // Dirty tree -> ensureModernizeBranch creates chore/react-modernize
    await writeFile(join(root, "dirty.txt"), "wip\n", "utf8");
    const branchRes = await ensureModernizeBranch(root);
    expect(branchRes.hadUncommittedChanges).toBe(true);
    expect(branchRes.created).toBe(true);
    expect(branchRes.branch).toBe("chore/react-modernize");
    expect(await getCurrentBranch(root)).toBe("chore/react-modernize");
  });
});
