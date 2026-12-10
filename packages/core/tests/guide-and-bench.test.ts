import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadPacksFromDirs,
  renderBenchmarkMarkdown,
  renderLlmsTxt,
  renderPackGuideMarkdown,
  runBenchmark,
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

describe("guide renderer and benchmark harness", () => {
  it("renders pack guides with draft notice and generates llms.txt", async () => {
    const packs = await loadPacksFromDirs([PACKS_DIR]);
    const reactPack = packs.find((p) => p.manifest.id === "react-17-to-18");
    expect(reactPack).toBeDefined();
    if (!reactPack) return;

    const md = renderPackGuideMarkdown(reactPack);
    expect(md).toContain("# React 17 to 18");
    expect(md).toContain("Status: DRAFT");
    expect(md).toContain("enzyme-adapter-react-17");

    const llms = renderLlmsTxt(packs);
    expect(llms).toContain("# NewLeaf");
    expect(llms).toContain("guides/react-17-to-18.md");
  });

  it("runs offline benchmark across fixture repositories", async () => {
    const summary = await runBenchmark(
      [
        {
          name: "express-old-node",
          projectRoot: join(FIXTURES_DIR, "express-old-node"),
          planTargets: ["node@20"],
        },
        {
          name: "react-17-app",
          projectRoot: join(FIXTURES_DIR, "react-17-app"),
          planTargets: ["react@18"],
        },
      ],
      {
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      },
    );

    expect(summary.repos).toHaveLength(2);
    expect(summary.repos[0]?.stepsPlanned).toBe(3);
    expect(summary.repos[1]?.stepsPlanned).toBe(1);

    const md = renderBenchmarkMarkdown(summary);
    expect(md).toContain("# NewLeaf Benchmark Results");
    expect(md).toContain("express-old-node");
  });
});
