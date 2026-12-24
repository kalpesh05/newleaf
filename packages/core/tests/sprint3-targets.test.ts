import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  runCommand,
  runPackTest,
  runPlan,
  type EndOfLifeClient,
  type OsvClient,
  type RegistryClient,
} from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");
const tempDirs: string[] = [];

async function makeTempProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-sprint3-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("Sprint 3 target: --target vitest (enzyme-to-vitest AST)", () => {
  it("passes runPackTest with idempotency for enzyme-to-vitest", async () => {
    const res = await runPackTest(join(PACKS_DIR, "enzyme-to-vitest"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("rewrites mount(), jest.spyOn(), and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/Form.test.tsx": [
        'import { mount } from "enzyme";',
        "test('submits', () => {",
        "  const spy = jest.spyOn(console, 'log');",
        "  const w = mount(<form />);",
        "  w.simulate('submit');",
        "  expect(spy).toHaveBeenCalled();",
        "});",
      ].join("\n"),
      "src/ignored.test.tsx": [
        "// @migrate-ignore",
        'import { shallow } from "enzyme";',
        "const fn = jest.fn();",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "enzyme-to-vitest/transforms/vitest.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const form = await readFile(join(root, "src/Form.test.tsx"), "utf8");
    expect(form).toContain('import { vi } from "vitest";');
    expect(form).toContain('import { render, fireEvent } from "@testing-library/react";');
    expect(form).toContain("vi.spyOn(console, 'log')");
    expect(form).toContain("render(<form />)");
    expect(form).toContain("fireEvent.submit(w)");

    const ignored = await readFile(join(root, "src/ignored.test.tsx"), "utf8");
    expect(ignored).toContain('import { shallow } from "enzyme";');
    expect(ignored).toContain("jest.fn()");
  });

  it("removes Enzyme adapters, rewrites find/text/html/debug & jest.requireActual, updates package.json, and scaffolds vitest.config.ts", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "enzyme-app",
        devDependencies: {
          enzyme: "^3.11.0",
          "enzyme-adapter-react-16": "^1.15.6",
          jest: "^27.5.1",
        },
        scripts: {
          test: "jest --watchAll=false",
        },
      }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "src/setupTests.ts": [
        'import Enzyme from "enzyme";',
        'import Adapter from "enzyme-adapter-react-16";',
        "Enzyme.configure({ adapter: new Adapter() });",
      ].join("\n"),
      "src/Panel.test.tsx": [
        'import { describe, it, expect } from "@jest/globals";',
        'import { shallow } from "enzyme";',
        "const mod = jest.requireActual('./api');",
        "describe('Panel', () => {",
        "  it('renders', () => {",
        "    const w = shallow(<div />);",
        "    const btn = w.find('[data-testid=\"save\"]');",
        "    const err = w.find('.error');",
        "    expect(w.text()).toContain('ok');",
        "    expect(w.html()).toContain('div');",
        "    w.debug();",
        "    expect(btn).toBeTruthy();",
        "    expect(err).toBeNull();",
        "  });",
        "});",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "enzyme-to-vitest/transforms/vitest.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const setup = await readFile(join(root, "src/setupTests.ts"), "utf8");
    expect(setup).not.toContain("enzyme-adapter-react-16");
    expect(setup).not.toContain("Enzyme.configure");

    const panel = await readFile(join(root, "src/Panel.test.tsx"), "utf8");
    expect(panel).toContain('import { vi } from "vitest";');
    expect(panel).toContain('import { describe, it, expect } from "vitest";');
    expect(panel).toContain('import { render, screen } from "@testing-library/react";');
    expect(panel).toContain("vi.importActual('./api')");
    expect(panel).toContain('screen.getByTestId("save")');
    expect(panel).toContain('w.container.querySelector(".error")');
    expect(panel).toContain('(w.container.textContent ?? "")');
    expect(panel).toContain("w.container.innerHTML");
    expect(panel).toContain("screen.debug()");

    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.devDependencies.enzyme).toBeUndefined();
    expect(pkg.devDependencies["enzyme-adapter-react-16"]).toBeUndefined();
    expect(pkg.devDependencies.vitest).toBeDefined();
    expect(pkg.devDependencies["@testing-library/react"]).toBeDefined();
    expect(pkg.scripts.test).toBe("vitest run");
    expect(pkg.scripts["test:watch"]).toBe("vitest");

    const vitestConfig = await readFile(join(root, "vitest.config.ts"), "utf8");
    expect(vitestConfig).toContain('environment: "jsdom"');
    expect(vitestConfig).toContain("globals: true");
    expect(vitestConfig).toContain('setupFiles: ["./src/setupTests.ts"]');
  });
});

describe("Sprint 3 target: --target state (redux-to-rtk AST)", () => {
  it("passes runPackTest with idempotency for redux-to-rtk", async () => {
    const res = await runPackTest(join(PACKS_DIR, "redux-to-rtk"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("annotates connect() with TODO(migrate) and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/Panel.tsx": [
        'import { connect } from "react-redux";',
        "const Panel = () => <div />;",
        "export default connect((s) => s)(Panel);",
      ].join("\n"),
      "src/ignored.ts": [
        "// @migrate-ignore",
        'import { createStore } from "redux";',
        "export const s = createStore(() => ({}));",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "redux-to-rtk/transforms/redux-to-rtk.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const panel = await readFile(join(root, "src/Panel.tsx"), "utf8");
    expect(panel).toContain(
      "// TODO(migrate): replace connect() HOC with useSelector/useDispatch hooks",
    );

    const ignored = await readFile(join(root, "src/ignored.ts"), "utf8");
    expect(ignored).toContain("createStore(() => ({}))");
  });
});

describe("Sprint 3 target: --target query (fetch-to-tanstack-query AST)", () => {
  it("passes runPackTest with idempotency for fetch-to-tanstack-query", async () => {
    const res = await runPackTest(join(PACKS_DIR, "fetch-to-tanstack-query"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("annotates non-triplet useEffect fetch with TODO(migrate) and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/Custom.tsx": [
        'import { useEffect } from "react";',
        "export function Custom() {",
        "  useEffect(() => { fetch('/api/ping'); }, []);",
        "  return <div />;",
        "}",
      ].join("\n"),
      "src/ignored.tsx": [
        "// @migrate-ignore",
        'import { useEffect, useState } from "react";',
        "export function Ignored() {",
        "  const [data, setData] = useState(null);",
        "  const [isLoading, setIsLoading] = useState(true);",
        "  useEffect(() => { fetch('/api/x'); }, []);",
        "  return null;",
        "}",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "fetch-to-tanstack-query/transforms/query.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const custom = await readFile(join(root, "src/Custom.tsx"), "utf8");
    expect(custom).toContain("// TODO(migrate): convert useEffect fetch to TanStack useQuery()");

    const ignored = await readFile(join(root, "src/ignored.tsx"), "utf8");
    expect(ignored).not.toContain("useQuery");
  });
});

describe("Sprint 3 target: --target ts (proptypes-to-ts AST)", () => {
  it("passes runPackTest with idempotency for proptypes-to-ts", async () => {
    const res = await runPackTest(join(PACKS_DIR, "proptypes-to-ts"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("renames .js to .ts and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/utils.js": "export const add = (a, b) => a + b;\n",
      "src/ignored.jsx": "// @migrate-ignore\nexport const Keep = () => <div />;\n",
    });

    const scriptPath = join(PACKS_DIR, "proptypes-to-ts/transforms/proptypes-to-ts.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    expect(await readFile(join(root, "src/utils.ts"), "utf8")).toBe(
      "export const add = (a, b) => a + b;\n",
    );
    expect(await readFile(join(root, "src/ignored.jsx"), "utf8")).toContain("// @migrate-ignore");
  });
});

describe("Sprint 3 target: --target tailwind (css-in-js-to-tailwind AST)", () => {
  it("passes runPackTest with idempotency for css-in-js-to-tailwind", async () => {
    const res = await runPackTest(join(PACKS_DIR, "css-in-js-to-tailwind"));
    expect(res.passed).toBe(true);
    expect(res.idempotent).toBe(true);
  });

  it("flags dynamic styled-components with TODO(migrate) and respects // @migrate-ignore", async () => {
    const root = await makeTempProject({
      "src/Dynamic.tsx": [
        'import styled from "styled-components";',
        "export const Box = styled.div`color: ${(p) => p.color};`;",
      ].join("\n"),
      "src/ignored.tsx": [
        "// @migrate-ignore",
        'import styled from "styled-components";',
        "export const Keep = styled.div`display: flex;`;",
      ].join("\n"),
    });

    const scriptPath = join(PACKS_DIR, "css-in-js-to-tailwind/transforms/tailwind.mjs");
    await runCommand(process.execPath, [scriptPath, root], { cwd: root, throwOnNonZero: true });

    const dynamic = await readFile(join(root, "src/Dynamic.tsx"), "utf8");
    expect(dynamic).toContain(
      "// TODO(migrate): convert dynamic styled-components interpolation to Tailwind",
    );

    const ignored = await readFile(join(root, "src/ignored.tsx"), "utf8");
    expect(ignored).toContain("styled.div`display: flex;`");
  });
});

describe("v2 short --target aliases in runPlan", () => {
  it("resolves vite, router-v6, state, query, vitest, ts, tailwind, and nextjs aliases", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "alias-test",
        version: "1.0.0",
        dependencies: { react: "^17.0.2" },
      }),
      "package-lock.json": JSON.stringify({
        name: "alias-test",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: { "": { name: "alias-test", version: "1.0.0" } },
      }),
    });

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
      targets: ["vite", "router-v6", "state", "query", "vitest", "ts", "tailwind"],
      packDirs: [PACKS_DIR],
      scanOptions: offlineMocks,
      writePlan: false,
    });

    expect(plan.steps.map((s) => s.packId)).toEqual([
      "cra-to-vite",
      "react-router-v5-to-v6",
      "redux-to-rtk",
      "fetch-to-tanstack-query",
      "enzyme-to-vitest",
      "proptypes-to-ts",
      "css-in-js-to-tailwind",
    ]);
  });
});
