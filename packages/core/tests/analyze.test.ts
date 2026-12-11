import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderAnalyzeMarkdown, renderAnalyzeTerminal, runAnalyze } from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempProject(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-analyze-"));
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

describe("pre-migration readiness analyzer (--analyze)", () => {
  it("extracts stack, JS/TS ratio, SSR blockers outside useEffect, legacy blockers, and confidence", async () => {
    const root = await makeTempProject({
      "package.json": JSON.stringify({
        name: "legacy-spa",
        dependencies: {
          react: "^17.0.2",
          "react-scripts": "5.0.1",
          "react-router-dom": "^5.3.4",
        },
        devDependencies: {
          enzyme: "^3.11.0",
        },
      }),
      "src/index.js": [
        'const React = require("react");',
        'const ReactDOM = require("react-dom");',
        "ReactDOM.render(<App />, document.getElementById('root'));",
      ].join("\n"),
      "src/LegacyClass.jsx": [
        'import React from "react";',
        "export class LegacyClass extends React.Component {",
        "  render() { return <div>{localStorage.getItem('k')}</div>; }",
        "}",
      ].join("\n"),
      "src/SafeHooks.tsx": [
        'import { useEffect } from "react";',
        "export function SafeHooks() {",
        "  useEffect(() => {",
        "    window.scrollTo(0, 0);",
        "    navigator.clipboard.writeText('ok');",
        "  }, []);",
        "  const guarded = typeof document !== 'undefined' ? document.title : '';",
        "  return <div>{guarded}</div>;",
        "}",
      ].join("\n"),
      "src/Legacy.test.ts": [
        'import { shallow } from "enzyme";',
        "export const run = () => shallow;",
      ].join("\n"),
    });

    const report = await runAnalyze({ projectRoot: root });

    expect(report.stack).toEqual({
      reactVersion: "^17.0.2",
      bundler: "react-scripts",
      routerVersion: "^5.3.4",
    });

    expect(report.files).toEqual({
      jsFiles: 2,
      tsFiles: 2,
      totalFiles: 4,
      tsRatioPercent: 50,
      ignoredFiles: 0,
    });

    // SafeHooks.tsx uses window/navigator inside useEffect and document inside typeof guard, so 0 hits there
    expect(report.ssrBlockers.fileCount).toBe(2);
    expect(report.ssrBlockers.hits.map((h) => `${h.file}:${h.symbol}`)).toEqual([
      "src/LegacyClass.jsx:localStorage",
      "src/index.js:document",
    ]);

    expect(report.legacyBlockers.reactDomRender).toHaveLength(1);
    expect(report.legacyBlockers.classComponents).toHaveLength(1);
    expect(report.legacyBlockers.commonjsRequire).toHaveLength(2);
    expect(report.legacyBlockers.enzymeImports).toHaveLength(1);

    // 3 of 4 files flagged (SafeHooks.tsx is clean) => 25% deterministic coverage
    expect(report.confidence.flaggedFileCount).toBe(3);
    expect(report.confidence.deterministicCoveragePercent).toBe(25);
    expect(report.confidence.summary).toContain("25% deterministic AST coverage");

    const terminal = renderAnalyzeTerminal(report);
    expect(terminal).toContain("React:    ^17.0.2");
    expect(terminal).toContain("Bundler:  react-scripts");

    const md = renderAnalyzeMarkdown(report);
    expect(md).toContain("# Migration Readiness Audit");
    expect(md).toContain("`src/LegacyClass.jsx`");
    expect(md).toContain("`localStorage`");
  });
});
