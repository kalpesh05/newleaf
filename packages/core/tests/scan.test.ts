import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  renderScanHtml,
  renderScanMarkdown,
  renderScanTerminal,
  renderUpgradeHealthBadgeSvg,
  runScan,
  type EndOfLifeClient,
  type NodeCycle,
  type OsvClient,
  type OsvVulnerability,
  type RegistryClient,
  type RegistryPackageSummary,
} from "../src/index.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const FIXED_NOW = new Date("2026-12-09T12:00:00Z");

const MOCK_CYCLES: NodeCycle[] = [
  { cycle: "14", eol: "2023-04-30" },
  { cycle: "16", eol: "2023-09-11" },
  { cycle: "18", eol: "2025-04-30" },
  { cycle: "20", eol: "2026-04-30" },
  { cycle: "22", eol: "2027-04-30" },
];

function createMockClients(
  registryData: Record<string, RegistryPackageSummary>,
  osvData: Record<string, OsvVulnerability[]>,
): { registryClient: RegistryClient; osvClient: OsvClient; eolClient: EndOfLifeClient } {
  return {
    registryClient: {
      getPackageSummary: (name) => Promise.resolve(registryData[name]),
    },
    osvClient: {
      queryBatch: (queries) => {
        const map = new Map<string, OsvVulnerability[]>();
        for (const q of queries) {
          const key = `${q.name}@${q.version}`;
          map.set(key, osvData[key] ?? []);
        }
        return Promise.resolve(map);
      },
    },
    eolClient: {
      getNodeCycles: () => Promise.resolve(MOCK_CYCLES),
    },
  };
}

describe("newleaf scan engine", () => {
  it("detects EOL Node, CVEs, deprecated packages, and suggests Express migrations", async () => {
    const clients = createMockClients(
      {
        express: {
          name: "express",
          latest: "5.0.1",
          hasProvenance: true,
          installScripts: [],
          maintainersChanged: false,
        },
        jsonwebtoken: {
          name: "jsonwebtoken",
          latest: "9.0.2",
          hasProvenance: false,
          installScripts: [],
          maintainersChanged: false,
        },
        request: {
          name: "request",
          latest: "2.88.2",
          deprecated: "request has been deprecated",
          hasProvenance: false,
          installScripts: [],
          maintainersChanged: false,
        },
      },
      {
        "jsonwebtoken@8.5.1": [
          {
            id: "GHSA-8cf7-32gw-wr33",
            summary: "Improper verification of cryptographic signature",
            severity: "high",
            references: ["https://osv.dev/vulnerability/GHSA-8cf7-32gw-wr33"],
          },
        ],
      },
    );

    const result = await runScan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      ...clients,
      now: FIXED_NOW,
    });

    expect(result.project.packageManager).toBe("npm");
    expect(result.project.language).toBe("js");
    expect(result.exposure.eolNodeCount).toBeGreaterThanOrEqual(1);
    expect(result.exposure.vulnerableCount).toBe(1);
    expect(result.exposure.deprecatedCount).toBe(1);
    expect(result.exposure.overallGrade).toBe("F");

    const pathIds = result.suggestedPaths.map((p) => p.id);
    expect(pathIds).toContain("upgrade-node-lts");
    expect(pathIds).toContain("migrate-express-ts");
    expect(pathIds).toContain("migrate-express-nestjs");

    const terminal = renderScanTerminal(result);
    expect(terminal).toContain("CRITICAL");
    expect(terminal).toContain("jsonwebtoken");

    const md = renderScanMarkdown(result);
    expect(md).toContain("## Direct & Dev Dependencies");
    expect(md).toContain("GHSA-8cf7-32gw-wr33");

    const html = renderScanHtml(result);
    expect(html).toContain("NewLeaf Security & Upgrade Audit");
    expect(html).toContain("Grade F");

    const svg = renderUpgradeHealthBadgeSvg(result);
    expect(svg).toContain("<svg");
    expect(svg).toContain("F (1 CVE)");
  });

  it("detects React 17 stack, suggests React upgrades, CSR->SSR, and Next.js migration", async () => {
    const clients = createMockClients(
      {
        react: {
          name: "react",
          latest: "19.0.0",
          latestPublishedAt: "2026-12-08T00:00:00Z",
          hasProvenance: true,
          installScripts: [],
          maintainersChanged: true,
        },
      },
      {},
    );

    const result = await runScan({
      projectRoot: join(FIXTURES_DIR, "react-17-app"),
      ...clients,
      now: FIXED_NOW,
    });

    expect(result.project.language).toBe("ts");
    const pathIds = result.suggestedPaths.map((p) => p.id);
    expect(pathIds).toContain("upgrade-react");
    expect(pathIds).toContain("migrate-react-ssr");
    expect(pathIds).toContain("migrate-react-nextjs");

    const supplyFindings = result.findings.filter((f) => f.kind === "supply_chain");
    expect(supplyFindings.length).toBeGreaterThanOrEqual(1);
    expect(supplyFindings[0]?.evidence.join(" ")).toContain("7-day cooldown");
  });

  it("flags native addon modules", async () => {
    const clients = createMockClients({}, {});
    const result = await runScan({
      projectRoot: join(FIXTURES_DIR, "native-module-app"),
      ...clients,
      now: FIXED_NOW,
    });

    expect(result.exposure.nativeModuleCount).toBeGreaterThanOrEqual(1);
    expect(result.findings.some((f) => f.id === "incompatible:native:sharp")).toBe(true);
  });

  it("flags conflicting Node version hints across files", async () => {
    const clients = createMockClients({}, {});
    const result = await runScan({
      projectRoot: join(FIXTURES_DIR, "conflicting-node-hints"),
      ...clients,
      now: FIXED_NOW,
    });

    expect(result.findings.some((f) => f.id === "incompatible:node-version-mismatch")).toBe(true);
  });

  it("parses package-lock.json with legacy array engines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-arr-engines-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "legacy-app", version: "1.0.0", dependencies: { glob: "7.0.0" } }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "legacy-app",
          lockfileVersion: 3,
          packages: {
            "": { name: "legacy-app" },
            "node_modules/glob": {
              version: "7.0.0",
              engines: ["node >= 0.8"],
            },
          },
        }),
      );
      const result = await runScan({ projectRoot: dir, offline: true });
      expect(result.dependencies[0]?.engines).toBe("node >= 0.8");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not suggest backend Express migrations on React frontend apps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-fe-express-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "react-fe",
          version: "1.0.0",
          dependencies: { react: "^18.2.0" },
          devDependencies: { express: "^4.18.2" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "react-fe",
          lockfileVersion: 3,
          packages: {
            "": { name: "react-fe" },
            "node_modules/react": { version: "18.2.0" },
            "node_modules/express": { version: "4.18.2", dev: true },
          },
        }),
      );
      const result = await runScan({ projectRoot: dir, offline: true });
      const pathIds = result.suggestedPaths.map((p) => p.id);
      expect(pathIds).not.toContain("migrate-express-nestjs");
      expect(pathIds).not.toContain("migrate-express-ts");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("throws E_NO_LOCKFILE when no lockfile exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-nolock-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "no-lock", version: "1.0.0" }),
      );
      await expect(runScan({ projectRoot: dir, offline: true })).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_NO_LOCKFILE",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("classifies lockfile dev:true packages not in package.json as transitive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-trans-dev-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "trans-dev",
          version: "1.0.0",
          devDependencies: { eslint: "8.57.0" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { devDependencies: { eslint: "8.57.0" } },
            "node_modules/eslint": { version: "8.57.0", dev: true },
            "node_modules/code-point-at": { version: "1.1.0", dev: true },
          },
        }),
      );
      const result = await runScan({ projectRoot: dir, offline: true });
      const eslintDep = result.dependencies.find((d) => d.name === "eslint");
      const transDep = result.dependencies.find((d) => d.name === "code-point-at");
      expect(eslintDep?.kind).toBe("dev");
      expect(transDep?.kind).toBe("transitive");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("synthesizes dependencies from package.json when allowMissingLockfile is true", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-nolock-fallback-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "no-lock-fallback",
          version: "1.0.0",
          dependencies: { react: "^17.0.2" },
          devDependencies: { typescript: "^4.9.5" },
        }),
      );
      const result = await runScan({
        projectRoot: dir,
        offline: true,
        allowMissingLockfile: true,
      });
      expect(result.dependencies.find((d) => d.name === "react")?.current).toBe("17.0.2");
      expect(result.dependencies.find((d) => d.name === "typescript")?.kind).toBe("dev");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
