import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzeProjectArchitecture,
  applyRefactorTargets,
  buildRefactorTargetsForTarget,
  FakeLlmProvider,
  renderPlanTerminal,
  runPlan,
  runRefactorGate,
  splitMonolithicFile,
  splitMultiComponentFile,
  type UpgradeStep,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempProject(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `newleaf-${name}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("architecture analysis, target-aware planning, and component splitting", () => {
  it("analyzes component line counts, client signals, data fetching, and framework patterns", async () => {
    const root = await makeTempProject("arch");
    await mkdir(join(root, "src", "pages"), { recursive: true });

    const longPadding = Array.from(
      { length: 155 },
      (_, i) => `      <li>Item ${String(i)}</li>`,
    ).join("\n");
    await writeFile(
      join(root, "src", "pages", "Dashboard.tsx"),
      `"use client";
import React, { useState, useEffect } from "react";
import { Helmet } from "react-helmet";

function FilterBar({ onFilter }: { onFilter: (q: string) => void }) {
  const [query, setQuery] = useState("");
  return (
    <input
      value={query}
      onChange={(e) => {
        setQuery(e.target.value);
        onFilter(e.target.value);
      }}
    />
  );
}

export default function Dashboard() {
  useEffect(() => {
    fetch("/api/stats");
  }, []);

  return (
    <main>
      <Helmet><title>Dashboard</title></Helmet>
      <img src="/logo.png" alt="Logo" />
      <FilterBar onFilter={() => {}} />
      <ul>
${longPadding}
      </ul>
    </main>
  );
}
`,
      "utf8",
    );

    const arch = await analyzeProjectArchitecture(root);
    expect(arch.components).toHaveLength(1);
    const comp = arch.components[0];
    expect(comp?.file).toBe("src/pages/Dashboard.tsx");
    expect(comp?.isOversized).toBe(true);
    expect(comp?.hasMultipleComponents).toBe(true);
    expect(comp?.splitCandidate).toBe(true);
    expect(comp?.componentNames).toEqual(["FilterBar", "Dashboard"]);
    expect(comp?.clientSignals).toEqual(
      expect.arrayContaining(["useState", "useEffect", "onChange"]),
    );
    expect(comp?.dataFetchingSignals).toContain("useEffect-fetch");
    expect(comp?.frameworkPatterns).toEqual(expect.arrayContaining(["img-tag", "react-helmet"]));
  });

  it("generates target-specific refactorTargets depending on the selected upgrade", async () => {
    const root = await makeTempProject("plan-targets");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "sample-app",
        version: "1.0.0",
        dependencies: {
          react: "^18.2.0",
          "react-dom": "^18.2.0",
          express: "^4.18.0",
        },
      }),
      "utf8",
    );
    await writeFile(
      join(root, "package-lock.json"),
      JSON.stringify({
        name: "sample-app",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "sample-app",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              express: "^4.18.0",
            },
          },
          "node_modules/react": { version: "18.2.0" },
          "node_modules/react-dom": { version: "18.2.0" },
          "node_modules/express": { version: "4.18.2" },
        },
      }),
      "utf8",
    );

    const longRows = Array.from({ length: 155 }, (_, i) => `      <p>Row ${String(i)}</p>`).join(
      "\n",
    );
    await writeFile(
      join(root, "src", "UsersPage.tsx"),
      `import React, { useState, useEffect } from "react";

function SearchBox() {
  const [text, setText] = useState("");
  return <button onClick={() => setText("go")}>{text}</button>;
}

export default function UsersPage() {
  useEffect(() => {
    fetch("/api/users");
  }, []);
  return (
    <div>
      <img src="/avatar.png" alt="avatar" />
      <SearchBox />
${longRows}
    </div>
  );
}
`,
      "utf8",
    );

    const longRoutes = Array.from(
      { length: 160 },
      (_, i) => `router.get("/item-${String(i)}", (_req, res) => res.json({ ok: true }));`,
    ).join("\n");
    await writeFile(
      join(root, "src", "routes.ts"),
      `import express from "express";
const router = express.Router();
${longRoutes}
export default router;
`,
      "utf8",
    );

    const arch = await analyzeProjectArchitecture(root);

    const nextTargets = buildRefactorTargetsForTarget("react-to-nextjs", arch);
    expect(
      nextTargets.some((t) => t.kind === "split-server-client" && t.file === "src/UsersPage.tsx"),
    ).toBe(true);
    expect(nextTargets.some((t) => t.kind === "next-image" && t.file === "src/UsersPage.tsx")).toBe(
      true,
    );
    expect(
      nextTargets.some((t) => t.kind === "server-data-fetch" && t.file === "src/UsersPage.tsx"),
    ).toBe(true);

    const nestTargets = buildRefactorTargetsForTarget("express-to-nestjs", arch);
    expect(
      nestTargets.some((t) => t.kind === "split-controller-service" && t.file === "src/routes.ts"),
    ).toBe(true);

    expect(buildRefactorTargetsForTarget("express-js-to-ts", arch)).toEqual([]);

    const queryTargets = buildRefactorTargetsForTarget("fetch-to-tanstack-query", arch);
    expect(
      queryTargets.some((t) => t.kind === "extract-query-hook" && t.file === "src/UsersPage.tsx"),
    ).toBe(true);

    const nextPlan = await runPlan({
      projectRoot: root,
      targets: ["react-to-nextjs"],
      scanOptions: { offline: true },
      writePlan: false,
    });
    expect(nextPlan.architectureInsights?.length).toBeGreaterThan(0);
    const lastStep = nextPlan.steps[nextPlan.steps.length - 1];
    expect(lastStep?.refactorTargets?.some((t) => t.kind === "split-server-client")).toBe(true);

    const rendered = renderPlanTerminal(nextPlan);
    expect(rendered).toContain("Refactor Targets");
    expect(rendered).toContain("Architecture Insights:");
  });

  it("deterministically splits interactive subcomponents into .client.tsx and keeps Server Component parent", async () => {
    const root = await makeTempProject("split-deterministic");
    await mkdir(join(root, "src", "pages"), { recursive: true });

    const targetRel = "src/pages/Catalog.tsx";
    await writeFile(
      join(root, targetRel),
      `"use client";

import React, { useState } from "react";

function CategoryFilter({ initial }: { initial: string }) {
  const [selected, setSelected] = useState(initial);
  return <button onClick={() => setSelected("all")}>{selected}</button>;
}

export default function Catalog() {
  return (
    <section>
      <h1>Catalog</h1>
      <CategoryFilter initial="books" />
    </section>
  );
}
`,
      "utf8",
    );

    const res = await splitMultiComponentFile(root, targetRel, true);
    expect(res.changed).toBe(true);
    expect(res.writtenFiles).toEqual(["src/pages/Catalog.tsx", "src/pages/Catalog.client.tsx"]);

    const parentContent = await readFile(join(root, "src/pages/Catalog.tsx"), "utf8");
    const clientContent = await readFile(join(root, "src/pages/Catalog.client.tsx"), "utf8");

    expect(parentContent).not.toContain('"use client"');
    expect(parentContent).toContain('import { CategoryFilter } from "./Catalog.client";');
    expect(parentContent).toContain("export default function Catalog()");
    expect(parentContent).not.toContain("function CategoryFilter");

    expect(clientContent.startsWith('"use client";')).toBe(true);
    expect(clientContent).toContain("export function CategoryFilter");

    // Idempotent on second run
    const second = await splitMultiComponentFile(root, targetRel, true);
    expect(second.changed).toBe(false);
  });

  it("uses FakeLlmProvider for target-aware refactoring and rejects unsafe paths", async () => {
    const root = await makeTempProject("split-llm");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "app", version: "1.0.0" }),
      "utf8",
    );
    await writeFile(
      join(root, "src", "Monolith.tsx"),
      `import React, { useState } from "react";
export default function Monolith() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
`,
      "utf8",
    );

    const fakeLlm = new FakeLlmProvider([
      JSON.stringify({
        files: [
          {
            path: "src/Monolith.tsx",
            content:
              'import { CounterButton } from "./CounterButton";\nexport default function Monolith() {\n  return <CounterButton />;\n}\n',
          },
          {
            path: "src/CounterButton.tsx",
            content:
              '"use client";\nimport { useState } from "react";\nexport function CounterButton() {\n  const [count, setCount] = useState(0);\n  return <button onClick={() => setCount(count + 1)}>{count}</button>;\n}\n',
          },
          {
            path: "../escape.ts",
            content: "malicious",
          },
          {
            path: "package.json",
            content: "malicious",
          },
        ],
      }),
    ]);

    const step: UpgradeStep = {
      id: "s1",
      title: "Migrate to Next.js",
      packId: "react-to-nextjs:phase4",
      from: "react",
      to: "next@15",
      dependencyChanges: [],
      transforms: [],
      risk: "medium",
      targetRationale: "Split monolith",
      blockers: [],
      dependsOn: [],
      refactorTargets: [
        {
          file: "src/Monolith.tsx",
          kind: "split-server-client",
          lineCount: 200,
          reason: "Monolith component with client state",
        },
      ],
    };

    const changed = await applyRefactorTargets({
      projectRoot: root,
      step,
      llmProvider: fakeLlm,
    });

    expect(changed).toEqual(["src/Monolith.tsx", "src/CounterButton.tsx"]);
    const pkgAfter = await readFile(join(root, "package.json"), "utf8");
    expect(pkgAfter).toContain('"name":"app"');
    const counter = await readFile(join(root, "src", "CounterButton.tsx"), "utf8");
    expect(counter.startsWith('"use client";')).toBe(true);
  });

  it("preserves export parity and moves free-variable constants/helpers during component splitting (Rules 2, 3, 4)", async () => {
    const root = await makeTempProject("split-parity");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(
      join(root, "src", "Widget.tsx"),
      `import React, { useState } from "react";

const BADGE_LABEL = "Active";
function formatBadge(n: number) {
  return \`\${BADGE_LABEL}: \${String(n)}\`;
}

export function InteractiveCounter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{formatBadge(count)}</button>;
}

export default function Widget() {
  return (
    <section>
      <h1>{BADGE_LABEL}</h1>
      <InteractiveCounter />
    </section>
  );
}
`,
      "utf8",
    );

    const res = await splitMultiComponentFile(root, "src/Widget.tsx", true);
    expect(res.changed).toBe(true);
    expect(res.writtenFiles).toEqual(["src/Widget.tsx", "src/Widget.client.tsx"]);

    const parent = await readFile(join(root, "src", "Widget.tsx"), "utf8");
    const client = await readFile(join(root, "src", "Widget.client.tsx"), "utf8");

    // Rule (2): Export parity preserved
    expect(parent).toContain('export { InteractiveCounter } from "./Widget.client";');
    // Rule (3): Free-variable constant & helper moved and imported cleanly
    expect(client).toContain("BADGE_LABEL");
    expect(client).toContain("function formatBadge");
    expect(parent).toContain("BADGE_LABEL");

    // Rule (4): Gate passes with zero parse errors
    const gate = await runRefactorGate(root, res.writtenFiles);
    expect(gate.ok).toBe(true);
    expect(gate.syntaxIssues).toEqual([]);
  });

  it("Milestone 3: deterministically splits monolithic >300-line single-component files into types, constants, and utils", async () => {
    const root = await makeTempProject("mono-split");
    await mkdir(join(root, "src"), { recursive: true });
    const padding = Array.from({ length: 300 }, (_, i) => `      <li>Row ${String(i)}</li>`).join(
      "\n",
    );
    await writeFile(
      join(root, "src", "BigView.tsx"),
      `"use client";
import React, { useState } from "react";

export interface BigViewProps {
  title: string;
}

export const MAX_ROWS = 100;

export function formatTitle(raw: string): string {
  return raw.trim().toUpperCase();
}

export default function BigView({ title }: BigViewProps) {
  const [count, setCount] = useState(0);
  return (
    <section>
      <h1>{formatTitle(title)} ({count}/{MAX_ROWS})</h1>
      <button onClick={() => setCount(count + 1)}>+</button>
      <ul>
${padding}
      </ul>
    </section>
  );
}
`,
      "utf8",
    );

    const res = await splitMonolithicFile(root, "src/BigView.tsx");
    expect(res.changed).toBe(true);
    expect(res.writtenFiles).toEqual(
      expect.arrayContaining([
        "src/BigView.types.ts",
        "src/BigView.constants.ts",
        "src/BigView.utils.ts",
        "src/BigView.tsx",
      ]),
    );

    const parent = await readFile(join(root, "src", "BigView.tsx"), "utf8");
    expect(parent).toContain('export type { BigViewProps } from "./BigView.types";');
    expect(parent).toContain('export { MAX_ROWS } from "./BigView.constants";');
    expect(parent).toContain('export { formatTitle } from "./BigView.utils";');

    const gate = await runRefactorGate(root, res.writtenFiles);
    expect(gate.ok).toBe(true);
    expect(gate.syntaxIssues).toEqual([]);
  });

  it("v51 Milestone 3: extracts stateless class _render* methods into *.sections.tsx", async () => {
    const root = await makeTempProject("class-render-split");
    await mkdir(join(root, "src"), { recursive: true });
    const padding = Array.from({ length: 300 }, (_, i) => `      <li>Item ${String(i)}</li>`).join(
      "\n",
    );
    await writeFile(
      join(root, "src", "BigPanel.tsx"),
      `"use client";
import React from "react";

export default class BigPanel extends React.Component<{ title: string }, { count: number }> {
  _renderHeader(title: string) {
    return <header><h1>{title}</h1></header>;
  }

  render() {
    return (
      <section>
        {this._renderHeader(this.props.title)}
        <ul>
${padding}
        </ul>
      </section>
    );
  }
}
`,
      "utf8",
    );

    const res = await splitMonolithicFile(root, "src/BigPanel.tsx");
    expect(res.changed).toBe(true);
    expect(res.writtenFiles).toContain("src/BigPanel.sections.tsx");

    const sections = await readFile(join(root, "src", "BigPanel.sections.tsx"), "utf8");
    const parent = await readFile(join(root, "src", "BigPanel.tsx"), "utf8");
    expect(sections).toContain("export function renderHeader(title: string)");
    expect(parent).toContain('import { renderHeader } from "./BigPanel.sections";');
    expect(parent).toContain("renderHeader(this.props.title)");

    const gate = await runRefactorGate(root, res.writtenFiles);
    expect(gate.ok).toBe(true);
    expect(gate.syntaxIssues).toEqual([]);
  });

  it("v53 Tier 1 & Tier 2: extracts read-only this.props/this.state _render* methods (skipping this.setState) and nested render* helpers", async () => {
    const root = await makeTempProject("tier1-tier2-split");
    await mkdir(join(root, "src"), { recursive: true });
    const padding = Array.from({ length: 300 }, (_, i) => `      <li>Item ${String(i)}</li>`).join(
      "\n",
    );

    await writeFile(
      join(root, "src", "ClassPanel.tsx"),
      `"use client";
import React from "react";

export default class ClassPanel extends React.Component<{ title: string }, { count: number }> {
  _renderSummary(prefix: string) {
    return <div>{prefix}: {this.props.title} ({this.state.count})</div>;
  }

  _renderMutator() {
    return <button onClick={() => this.setState({ count: 1 })}>Mutate</button>;
  }

  render() {
    return (
      <section>
        {this._renderSummary("Info")}
        {this._renderMutator()}
        <ul>
${padding}
        </ul>
      </section>
    );
  }
}
`,
      "utf8",
    );

    const classRes = await splitMonolithicFile(root, "src/ClassPanel.tsx");
    expect(classRes.changed).toBe(true);
    const classSections = await readFile(join(root, "src", "ClassPanel.sections.tsx"), "utf8");
    const classParent = await readFile(join(root, "src", "ClassPanel.tsx"), "utf8");
    expect(classSections).toContain(
      "export function renderSummary(props: Record<string, any>, state: Record<string, any>, prefix: string)",
    );
    expect(classSections).not.toContain("renderMutator");
    expect(classParent).toContain('renderSummary(this.props, this.state, "Info")');
    expect(classParent).toContain("this._renderMutator()");
    expect((await runRefactorGate(root, classRes.writtenFiles)).ok).toBe(true);

    await writeFile(
      join(root, "src", "FuncPanel.tsx"),
      `"use client";
import React, { useState } from "react";

export default function FuncPanel({ label }: { label: string }) {
  const [active, setActive] = useState(false);

  const renderToolbar = (suffix: string) => {
    return <header>{label} - {String(active)} - {suffix}</header>;
  };

  return (
    <main>
      {renderToolbar("top")}
      <button onClick={() => setActive(!active)}>Toggle</button>
      <ul>
${padding}
      </ul>
    </main>
  );
}
`,
      "utf8",
    );

    const funcRes = await splitMonolithicFile(root, "src/FuncPanel.tsx");
    expect(funcRes.changed).toBe(true);
    const funcSections = await readFile(join(root, "src", "FuncPanel.sections.tsx"), "utf8");
    const funcParent = await readFile(join(root, "src", "FuncPanel.tsx"), "utf8");
    expect(funcSections).toContain("export function renderToolbar({ active, label }");
    expect(funcParent).toContain('renderToolbar({ active, label }, "top")');
    expect((await runRefactorGate(root, funcRes.writtenFiles)).ok).toBe(true);
  });

  it("v54: resolves .js -> .tsx refactorTargets, extracts interfaces despite field name collisions, and extracts camelCase consts/arrows", async () => {
    const root = await makeTempProject("v54-resolve-split");
    await mkdir(join(root, "src", "pages"), { recursive: true });
    const padding = Array.from({ length: 300 }, (_, i) => `      <li>Row ${String(i)}</li>`).join(
      "\n",
    );

    await writeFile(
      join(root, "src", "pages", "Dash.tsx"),
      `"use client";
import React from "react";
import { renameWorkspace } from "./actions";

export interface DashProps {
  renameWorkspace?: () => void;
}

const toastConfig = { position: "bottom-left", closeButton: false };
const reorder = (list: unknown[]) => list.slice();

export default class Dash extends React.Component<DashProps, Record<string, unknown>> {
  render() {
    return (
      <main data-pos={toastConfig.position} data-len={reorder([]).length}>
        <ul>
${padding}
        </ul>
      </main>
    );
  }
}
`,
      "utf8",
    );

    const step: UpgradeStep = {
      id: "s4",
      title: "Optimize",
      packId: "react-to-nextjs:optimize-and-parity",
      from: "18",
      to: "15",
      dependencyChanges: [],
      transforms: [],
      risk: "medium",
      targetRationale: "Test",
      blockers: [],
      dependsOn: [],
      refactorTargets: [
        {
          file: "src/pages/Dash.js",
          kind: "split-server-client",
          lineCount: 330,
          reason: "Test .js -> .tsx resolution",
        },
      ],
    };

    const written = await applyRefactorTargets({ projectRoot: root, step });
    expect(written).toEqual(
      expect.arrayContaining([
        "src/pages/Dash.types.ts",
        "src/pages/Dash.constants.ts",
        "src/pages/Dash.utils.ts",
        "src/pages/Dash.tsx",
      ]),
    );
    const types = await readFile(join(root, "src", "pages", "Dash.types.ts"), "utf8");
    const constants = await readFile(join(root, "src", "pages", "Dash.constants.ts"), "utf8");
    const utils = await readFile(join(root, "src", "pages", "Dash.utils.ts"), "utf8");
    expect(types).toContain("export interface DashProps");
    expect(constants).toContain("export const toastConfig");
    expect(utils).toContain("export const reorder");
    expect((await runRefactorGate(root, written)).ok).toBe(true);
  });
});
