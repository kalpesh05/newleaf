import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  UpgradePlanSchema,
  analyzeProjectArchitecture,
  loadPackFromDir,
  loadPacksFromDirs,
  renderPlanHtml,
  renderPlanMarkdown,
  renderPlanTerminal,
  runCommand,
  runPlan,
  runRouteSmokeCheck,
  selectSafeTarget,
  type DependencyInfo,
  type EndOfLifeClient,
  type OsvClient,
  type RegistryClient,
} from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");
const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");
const FIXED_NOW = new Date("2026-12-09T12:00:00Z");

const OFFLINE_MOCKS: {
  registryClient: RegistryClient;
  osvClient: OsvClient;
  eolClient: EndOfLifeClient;
} = {
  registryClient: { getPackageSummary: () => Promise.resolve(undefined) },
  osvClient: { queryBatch: () => Promise.resolve(new Map()) },
  eolClient: { getNodeCycles: () => Promise.resolve([]) },
};

describe("pack loader and validation", () => {
  it("loads all built-in draft packs from packs/", async () => {
    const packs = await loadPacksFromDirs([PACKS_DIR]);
    const ids = packs.map((p) => p.manifest.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "node-14-to-16",
        "node-16-to-18",
        "node-18-to-20",
        "node-20-to-22",
        "node-22-to-24",
        "react-16-to-17",
        "react-17-to-18",
        "react-18-to-19",
        "nestjs-8-to-9",
        "nestjs-9-to-10",
        "nestjs-10-to-11",
        "next-13-to-14",
        "next-14-to-15",
        "next-15-to-16",
        "express-4-to-5",
        "cra-to-vite",
      ]),
    );
  });

  it("rejects packs with unsupported apiVersion or missing sources (adversarial)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-badpack-"));
    try {
      await writeFile(
        join(dir, "pack.json"),
        JSON.stringify({
          apiVersion: 99,
          id: "bad-pack",
          title: "Bad Pack",
          kind: "version-upgrade",
          subject: "node",
          from: "14.x",
          to: "16.x",
          status: "draft",
          confidence: "low",
          lastVerified: "2026-12-09",
          maintainers: ["test"],
          sources: [{ title: "Docs", url: "https://nodejs.org" }],
          files: { breakingChanges: "bc.json", rules: "rules.json" },
        }),
      );
      await writeFile(join(dir, "bc.json"), "[]");
      await writeFile(join(dir, "rules.json"), "{}");

      await expect(loadPackFromDir(dir)).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_PACK_INVALID",
      });

      await writeFile(
        join(dir, "pack.json"),
        JSON.stringify({
          apiVersion: 1,
          id: "no-sources",
          title: "No Sources",
          kind: "version-upgrade",
          subject: "node",
          from: "14.x",
          to: "16.x",
          status: "draft",
          confidence: "low",
          lastVerified: "2026-12-09",
          maintainers: ["test"],
          sources: [],
          files: { breakingChanges: "bc.json", rules: "rules.json" },
        }),
      );

      await expect(loadPackFromDir(dir)).rejects.toMatchObject({
        name: "NewLeafError",
        code: "E_PACK_INVALID",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("safe target selection (adversarial)", () => {
  const baseDep: DependencyInfo = {
    name: "example-pkg",
    current: "1.0.0",
    range: "^1.0.0",
    latest: "2.0.0",
    kind: "dep",
    hasNativeBuild: false,
  };

  it("never selects knownBadVersions or maintainer-changed releases", () => {
    const decision = selectSafeTarget({
      dependency: baseDep,
      candidates: [
        { version: "2.0.2", publishedAt: "2026-11-01T00:00:00Z", hasProvenance: true },
        {
          version: "2.0.1",
          publishedAt: "2026-11-01T00:00:00Z",
          hasProvenance: true,
          maintainersChanged: true,
        },
        { version: "2.0.0", publishedAt: "2026-10-01T00:00:00Z", hasProvenance: true },
      ],
      knownBadVersions: ["2.0.2"],
      hasActiveAdvisory: false,
      policy: { minReleaseAgeDays: 7, allowYoungIfSecurityFix: true, requireProvenance: true },
      now: FIXED_NOW,
    });

    expect(decision.selectedVersion).toBe("2.0.0");
    expect(decision.rejectedReasons).toEqual(
      expect.arrayContaining([
        "2.0.2: listed in pack knownBadVersions",
        "2.0.1: maintainer change flagged",
      ]),
    );
  });

  it("rejects releases within cooldown unless allowYoungIfSecurityFix and active advisory", () => {
    const youngCandidate = {
      version: "1.0.5",
      publishedAt: "2026-12-08T12:00:00Z",
      hasProvenance: true,
    };

    const blocked = selectSafeTarget({
      dependency: baseDep,
      candidates: [youngCandidate],
      knownBadVersions: [],
      hasActiveAdvisory: false,
      policy: { minReleaseAgeDays: 7, allowYoungIfSecurityFix: true, requireProvenance: false },
      now: FIXED_NOW,
    });
    expect(blocked.selectedVersion).toBeUndefined();

    const allowed = selectSafeTarget({
      dependency: baseDep,
      candidates: [youngCandidate],
      knownBadVersions: [],
      hasActiveAdvisory: true,
      policy: { minReleaseAgeDays: 7, allowYoungIfSecurityFix: true, requireProvenance: false },
      now: FIXED_NOW,
    });
    expect(allowed.selectedVersion).toBe("1.0.5");
    expect(allowed.rationale).toContain("allowYoungIfSecurityFix=true");
  });
});

describe("planner", () => {
  it("guards window.localStorage.getItem without leaving dangling window. in phase2", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-storage-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "TopBar.jsx"),
        `export function TopBar() {\n  const v = window.localStorage.getItem("appVersion");\n  const u = localStorage.getItem("user");\n  const p = window.location.pathname;\n  window.location.replace("/404");\n  return v || u || p;\n}\n`,
      );
      const res = await runCommand(
        process.execPath,
        [join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs"), dir],
        { cwd: dir },
      );
      expect(res.exitCode).toBe(0);
      const out = await readFile(join(dir, "src", "TopBar.jsx"), "utf8");
      expect(out).not.toContain("window.(");
      expect(out).toContain(
        '(typeof localStorage !== "undefined" ? localStorage.getItem("appVersion") : null)',
      );
      expect(out).toContain('(typeof window !== "undefined" ? window.location.pathname : "")');
      expect(out).toContain('typeof window !== "undefined" && window.location.replace("/404")');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("converts React.lazy routes, multi-line Routes, and optional params in phase3", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-lazy-routes-"));
    try {
      await mkdir(join(dir, "src", "client", "pages"), { recursive: true });
      await writeFile(
        join(dir, "src", "client", "pages", "Login.jsx"),
        `export default function Login() { return null; }\n`,
      );
      await writeFile(
        join(dir, "src", "client", "pages", "Embed.jsx"),
        `export default function Embed() { return null; }\n`,
      );
      await writeFile(
        join(dir, "src", "client", "client.js"),
        `import { lazy } from "react";\nimport { Routes, Route } from "react-router-dom";\nconst Login = lazy(() => import("./pages/Login"));\nconst Embed = lazy(() => import("./pages/Embed"));\nexport default function ClientApp() {\n  return (\n    <Routes>\n      <Route\n        path="/login"\n        element={<Login />}\n      />\n      <Route path="/embed/:stackId/:tableId?" element={<Embed />} />\n      <Route path="/interfaces/:interfaceId" element={<Login />} />\n      <Route path="/interfaces/:interfacePageId/edit" element={<Embed />} />\n      <Route path="/thank-you-limited-offer-:plan" element={<Login />} />\n      <Route path="/a/:b?/c" element={<Embed />} />\n      <Route path="/admin/*" element={<Login />} />\n      <Route path="/admin/:id/users" element={<Embed />} />\n    </Routes>\n  );\n}\n`,
      );

      const res = await runCommand(
        process.execPath,
        [join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs"), dir],
        { cwd: dir },
      );
      expect(res.exitCode).toBe(0);

      await expect(access(join(dir, "app", "login", "page.jsx"))).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "embed", "[stackId]", "[[...tableId]]", "page.jsx")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "interfaces", "[interfaceId]", "page.jsx")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "interfaces", "[interfaceId]", "edit", "page.jsx")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "thank-you-limited-offer-[plan]", "page.jsx")),
      ).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "a", "[b]", "c", "page.jsx"))).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "admin", "[id]", "users", "page.jsx")),
      ).resolves.toBeUndefined();
      const homePage = await readFile(join(dir, "app", "page.jsx"), "utf8");
      expect(homePage).not.toContain("<BrowserRouter>");
      expect(homePage).toContain("export default function HomePage()");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("analyzes entrypoints, SSR vs CSR routes, auth guards, and client env vars during planning", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-arch-"));
    try {
      await mkdir(join(dir, "src", "client"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "hybrid-app",
          version: "1.0.0",
          dependencies: { react: "^18.2.0", "react-router-dom": "^6.0.0", express: "^4.18.0" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({ name: "hybrid-app", version: "1.0.0", lockfileVersion: 3, packages: {} }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/pricing", (req, res) => res.render("pricing"));\n`,
      );
      await writeFile(
        join(dir, "src", "client", "index.js"),
        `import { Route, Redirect } from "react-router-dom";\nconst key = process.env.FILESTACK_API_KEY;\nexport const routes = () => <><PrivateRoute path="/dashboard" /><Redirect from="/" to="/login" /></>;\n`,
      );

      const arch = await analyzeProjectArchitecture(dir);
      expect(arch.entryPoints).toContain("server.js");
      expect(arch.entryPoints).toContain("src/client/index.js");
      expect(arch.ssrRoutes).toHaveLength(1);
      expect(arch.authGuards.length).toBeGreaterThanOrEqual(2);
      expect(arch.clientEnvVars).toContain("FILESTACK_API_KEY");

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react-to-nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
        writePlan: false,
        now: FIXED_NOW,
      });
      expect(plan.steps[0]?.blockers.join(" ")).toContain("auth guard/redirect");
      expect(plan.steps[0]?.blockers.join(" ")).toContain("FILESTACK_API_KEY");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("plans react-to-nextjs as 4 ordered phases with dependencies", async () => {
    const plan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "react-17-app"),
      targets: ["react-to-nextjs"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
      now: FIXED_NOW,
    });
    expect(plan.steps.map((s) => s.packId)).toEqual([
      "react-to-nextjs:foundation",
      "react-to-nextjs:client-and-env",
      "react-to-nextjs:routes-and-nav",
      "react-to-nextjs:optimize-and-parity",
    ]);
    expect(plan.steps[0]?.dependsOn).toEqual([]);
    expect(plan.steps[1]?.dependsOn).toEqual(["s1"]);
    expect(plan.steps[2]?.dependsOn).toEqual(["s2"]);
    expect(plan.steps[3]?.dependsOn).toEqual(["s3"]);
  });

  it("plans Node 14 -> 24 in five ordered steps", async () => {
    const plan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      targets: ["node@24"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      now: FIXED_NOW,
    });
    expect(plan.steps.map((s) => s.packId)).toEqual([
      "node-14-to-16",
      "node-16-to-18",
      "node-18-to-20",
      "node-20-to-22",
      "node-22-to-24",
    ]);
  });

  it("plans Node 14 -> 20 in three ordered steps with blockers and valid schema", async () => {
    const plan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      targets: ["node@20"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
      now: FIXED_NOW,
    });

    expect(UpgradePlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.steps.map((s) => s.packId)).toEqual([
      "node-14-to-16",
      "node-16-to-18",
      "node-18-to-20",
    ]);
    expect(plan.steps[1]?.dependsOn).toEqual(["s1"]);
    expect(plan.steps[2]?.dependsOn).toEqual(["s2"]);
    expect(plan.steps[0]?.blockers.join(" ")).toContain("request");

    const planMd = renderPlanMarkdown(plan);
    expect(planMd).toContain("# NewLeaf Implementation Plan");
    expect(planMd).toContain("Copy-Paste Prompt for AI Coding Agent");

    const planHtml = renderPlanHtml(plan);
    expect(planHtml).toContain("NewLeaf Implementation Plan");
  });

  it("flags enzyme-adapter-react-17 blocker when planning react@18", async () => {
    const plan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "react-17-app"),
      targets: ["react@18"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
      now: FIXED_NOW,
    });

    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.packId).toBe("react-17-to-18");
    expect(plan.steps[0]?.blockers.join(" ")).toContain("enzyme-adapter-react-17");
  });

  it("batches patch/minor and sequences majors with --all", async () => {
    const plan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      all: true,
      packDirs: [PACKS_DIR],
      scanOptions: {
        registryClient: {
          getPackageSummary: (name) => {
            if (name === "express") {
              return Promise.resolve({
                name: "express",
                latest: "4.21.1",
                latestPublishedAt: "2026-10-01T00:00:00Z",
                hasProvenance: true,
                installScripts: [],
                maintainersChanged: false,
              });
            }
            if (name === "jsonwebtoken") {
              return Promise.resolve({
                name: "jsonwebtoken",
                latest: "9.0.2",
                latestPublishedAt: "2026-10-01T00:00:00Z",
                hasProvenance: true,
                installScripts: [],
                maintainersChanged: false,
              });
            }
            return Promise.resolve(undefined);
          },
        },
        osvClient: OFFLINE_MOCKS.osvClient,
        eolClient: OFFLINE_MOCKS.eolClient,
      },
      writePlan: false,
      now: FIXED_NOW,
    });

    expect(plan.steps.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(plan.steps[1]?.dependsOn).toEqual(["s1"]);
    expect(plan.steps[0]?.packId).toBe("generic-patch-minor");
    expect(plan.steps[0]?.dependencyChanges).toEqual([{ name: "express", to: "^4.21.1" }]);
    expect(plan.steps[1]?.packId).toBe("generic-major");
    expect(plan.steps[1]?.dependencyChanges).toEqual([{ name: "jsonwebtoken", to: "^9.0.2" }]);
  });

  it("groups same-scope major updates into a single step in --all", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-scope-group-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "scope-group",
          version: "1.0.0",
          devDependencies: { "@babel/cli": "^7.0.0", "@babel/core": "^7.0.0" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "scope-group",
          lockfileVersion: 3,
          packages: {
            "": { name: "scope-group" },
            "node_modules/@babel/cli": { version: "7.28.0", dev: true },
            "node_modules/@babel/core": { version: "7.28.0", dev: true },
          },
        }),
      );

      const plan = await runPlan({
        projectRoot: dir,
        all: true,
        packDirs: [PACKS_DIR],
        scanOptions: {
          registryClient: {
            getPackageSummary: (name) =>
              Promise.resolve({
                name,
                latest: "8.1.5",
                latestPublishedAt: "2026-10-01T00:00:00Z",
                hasProvenance: true,
                installScripts: [],
                maintainersChanged: false,
              }),
          },
          osvClient: OFFLINE_MOCKS.osvClient,
          eolClient: OFFLINE_MOCKS.eolClient,
        },
        writePlan: false,
        now: FIXED_NOW,
      });

      expect(plan.steps).toHaveLength(1);
      expect(plan.steps[0]?.packId).toBe("generic-major-group");
      expect(plan.steps[0]?.dependencyChanges).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("extracts vendor CSS in phase1 and reports oversized components and imported image tags in phase4", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-enhancements-"));
    try {
      await mkdir(join(dir, "src", "client"), { recursive: true });
      await mkdir(join(dir, "src", "components"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-enhancements",
          version: "1.0.0",
          dependencies: { react: "^18.2.0", "react-dom": "^18.2.0", "react-scripts": "5.0.1" },
        }),
      );
      await writeFile(
        join(dir, "src", "client", "index.js"),
        [
          'import "semantic-ui-css/semantic.min.css";',
          'import "bootstrap/dist/css/bootstrap.min.css";',
          'import "../main.scss";',
          "export default function App() { return null; }",
        ].join("\n"),
      );
      await writeFile(join(dir, "src", "main.scss"), "body { margin: 0; }\n");
      const longLines = Array.from({ length: 305 }, (_, i) => `// line ${String(i + 1)}`);
      await writeFile(
        join(dir, "src", "components", "BigWidget.js"),
        [...longLines, "export function BigWidget() { return <div>Big</div>; }"].join("\n"),
      );
      await writeFile(
        join(dir, "src", "components", "LogoBanner.js"),
        [
          'import logo from "./logo.png";',
          'export function LogoBanner() { return <img src={logo} alt="logo" />; }',
        ].join("\n"),
      );

      const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
      const phase4 = join(
        PACKS_DIR,
        "react-to-nextjs",
        "transforms",
        "phase4-optimize-and-parity.mjs",
      );
      const r1 = await runCommand("node", [phase1, dir], { cwd: dir });
      expect(r1.exitCode).toBe(0);
      const r4 = await runCommand("node", [phase4, dir], { cwd: dir });
      expect(r4.exitCode).toBe(0);

      const layout = await readFile(join(dir, "app", "layout.jsx"), "utf8");
      expect(layout).toContain('import "../src/main.scss";');
      expect(layout).toContain('import "semantic-ui-css/semantic.min.css";');
      expect(layout).toContain('import "bootstrap/dist/css/bootstrap.min.css";');

      const parityJson = JSON.parse(
        await readFile(join(dir, ".newleaf", "migration-parity.json"), "utf8"),
      ) as {
        optimizations: {
          oversizedComponents: Array<{ file: string; lines: number }>;
          importedImageTags: string[];
        };
      };
      expect(parityJson.optimizations.oversizedComponents).toEqual([
        { file: "src/components/BigWidget.js", lines: 306 },
      ]);
      expect(parityJson.optimizations.importedImageTags).toEqual(["src/components/LogoBanner.js"]);

      const parityMd = await readFile(join(dir, ".newleaf", "migration-parity.md"), "utf8");
      expect(parityMd).toContain("src/components/BigWidget.js");
      expect(parityMd).toContain("src/components/LogoBanner.js");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("extracts vendor CSS from package.json main, redirects root Navigate route, and unwraps imported img src", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v25-"));
    try {
      await mkdir(join(dir, "src", "client"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-v25",
          version: "1.0.0",
          main: "src/client/custom-entry.js",
          dependencies: {
            react: "^18.2.0",
            "react-dom": "^18.2.0",
            "react-router-dom": "^6.20.0",
            "react-scripts": "5.0.1",
          },
        }),
      );
      await writeFile(
        join(dir, "src", "client", "custom-entry.js"),
        [
          'import "semantic-ui-css/semantic.min.css";',
          'import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";',
          'import logo from "./logo.png";',
          "function CacheBuster({ children }) { return children; }",
          "function Login() { return <img src={logo} alt='Logo' />; }",
          "export default function App() {",
          "  return (",
          "    <CacheBuster>",
          "      <BrowserRouter>",
          "        <Routes>",
          '          <Route path="/" element={<Navigate to="/dashboard" replace />} />',
          '          <Route path="/login" element={<Login />} />',
          "        </Routes>",
          "      </BrowserRouter>",
          "    </CacheBuster>",
          "  );",
          "}",
        ].join("\n"),
      );

      const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
      const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
      const r1 = await runCommand("node", [phase1, dir], { cwd: dir });
      expect(r1.exitCode).toBe(0);
      const r3 = await runCommand("node", [phase3, dir], { cwd: dir });
      expect(r3.exitCode).toBe(0);

      const layout = await readFile(join(dir, "app", "layout.jsx"), "utf8");
      expect(layout).toContain('import "semantic-ui-css/semantic.min.css";');

      const homePage = await readFile(join(dir, "app", "page.jsx"), "utf8");
      expect(homePage).toContain('redirect("/dashboard")');

      const entry = await readFile(join(dir, "src", "client", "custom-entry.js"), "utf8");
      expect(entry).toContain('src={typeof logo === "string" ? logo : logo?.src}');

      // Idempotent on second run
      const r3Again = await runCommand("node", [phase3, dir], { cwd: dir });
      expect(r3Again.exitCode).toBe(0);
      const entryAgain = await readFile(join(dir, "src", "client", "custom-entry.js"), "utf8");
      expect(entryAgain).toBe(entry);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("forwards non-NEXT_PUBLIC_ env vars into next.config.mjs, copies .env, and uses ssr:false dynamic CSR pages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v26-"));
    try {
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-v26",
          version: "1.0.0",
          dependencies: {
            react: "^18.2.0",
            "react-dom": "^18.2.0",
            "react-router-dom": "^6.20.0",
            "react-scripts": "5.0.1",
          },
        }),
      );
      await writeFile(
        join(dir, ".env"),
        "FILESTACK_API_KEY=test-key\nAPI_HOST=http://localhost:4000\n",
      );
      await writeFile(
        join(dir, "src", "pages", "Login.jsx"),
        "const key = process.env.FILESTACK_API_KEY;\nexport default function Login() { return <div>{key}</div>; }\n",
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { BrowserRouter, Route, Routes } from "react-router-dom";',
          'import Login from "./pages/Login";',
          "export default function App() {",
          '  return <BrowserRouter><Routes><Route path="/login" element={<Login />} /></Routes></BrowserRouter>;',
          "}",
        ].join("\n"),
      );

      const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
      const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
      expect((await runCommand("node", [phase1, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const nextConfig = await readFile(join(dir, "next.config.mjs"), "utf8");
      expect(nextConfig).toContain('FILESTACK_API_KEY: process.env.FILESTACK_API_KEY ?? ""');

      const envLocal = await readFile(join(dir, ".env.local"), "utf8");
      expect(envLocal).toContain("FILESTACK_API_KEY=test-key");

      const loginPage = await readFile(join(dir, "app", "login", "page.jsx"), "utf8");
      expect(loginPage).toContain('import Login from "../../src/pages/Login";');
      expect(loginPage).not.toContain("{ ssr: false }");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("generates API rewrites, .env.local.example, storage guards, and smart auth middleware", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v27-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-v27",
          version: "1.0.0",
          proxy: "http://localhost:5000",
          dependencies: {
            react: "^18.2.0",
            "react-dom": "^18.2.0",
            "react-router-dom": "^6.20.0",
            "react-scripts": "5.0.1",
          },
        }),
      );
      await writeFile(
        join(dir, "src", "RequireAuth.jsx"),
        [
          'import { Navigate } from "react-router-dom";',
          "export function RequireAuth({ children, authed }) {",
          '  localStorage.setItem("lastSeen", "1");',
          '  if (!authed) return <Navigate to="/signin" replace />;',
          "  return children;",
          "}",
        ].join("\n"),
      );

      const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
      const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
      const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
      expect((await runCommand("node", [phase1, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const apiProxy = await readFile(join(dir, "app", "api", "[...path]", "route.js"), "utf8");
      expect(apiProxy).toContain("http://localhost:5000");
      expect(apiProxy).toContain("rewriteSetCookieForHttp");

      const guardFile = await readFile(join(dir, "src", "RequireAuth.jsx"), "utf8");
      expect(guardFile).toContain('typeof localStorage !== "undefined" && localStorage.setItem(');

      const mw = await readFile(join(dir, "middleware.js"), "utf8");
      expect(mw).toContain('const LOGIN_ROUTE = "/signin";');
      expect(mw).toContain("process.env.AUTH_COOKIE_NAME");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("archives SWC-covered .babelrc and preserves custom Babel plugins", async () => {
    const dirStandard = await mkdtemp(join(tmpdir(), "newleaf-r2n-babel-std-"));
    const dirCustom = await mkdtemp(join(tmpdir(), "newleaf-r2n-babel-custom-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    try {
      await writeFile(
        join(dirStandard, "package.json"),
        JSON.stringify({ name: "babel-std", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dirStandard, ".babelrc"),
        JSON.stringify({
          presets: ["@babel/preset-env", ["@babel/preset-react", { runtime: "automatic" }]],
          plugins: ["@babel/plugin-proposal-class-properties"],
        }),
      );
      expect((await runCommand("node", [phase1, dirStandard], { cwd: dirStandard })).exitCode).toBe(
        0,
      );
      await expect(access(join(dirStandard, ".babelrc"))).rejects.toThrow();
      await expect(access(join(dirStandard, ".babelrc.legacy.bak"))).resolves.toBeUndefined();

      await writeFile(
        join(dirCustom, "package.json"),
        JSON.stringify({
          name: "babel-custom",
          version: "1.0.0",
          dependencies: { react: "^18.2.0" },
        }),
      );
      await writeFile(
        join(dirCustom, ".babelrc"),
        JSON.stringify({
          presets: ["@babel/preset-env"],
          plugins: ["babel-plugin-macros"],
        }),
      );
      expect((await runCommand("node", [phase1, dirCustom], { cwd: dirCustom })).exitCode).toBe(0);
      await expect(access(join(dirCustom, ".babelrc"))).resolves.toBeUndefined();
    } finally {
      await rm(dirStandard, { recursive: true, force: true });
      await rm(dirCustom, { recursive: true, force: true });
    }
  });

  it("rewrites react-router-dom hooks and Navigate to app/_newleaf-router backed by next/navigation", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-m2-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-m2",
          version: "1.0.0",
          dependencies: { react: "^18.2.0", "react-router-dom": "^6.20.0" },
        }),
      );
      await writeFile(
        join(dir, "src", "NavWidget.jsx"),
        [
          'import { Link, useNavigate, useLocation, useParams, Navigate } from "react-router-dom";',
          "export function NavWidget() {",
          "  const navigate = useNavigate();",
          "  const loc = useLocation();",
          "  const params = useParams();",
          '  if (!params.id) return <Navigate to="/login" replace />;',
          '  return <Link to="/dashboard">{loc.pathname}</Link>;',
          "}",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const widget = await readFile(join(dir, "src", "NavWidget.jsx"), "utf8");
      expect(widget).toContain('import Link from "next/link";');
      expect(widget).toContain('import { useParams } from "next/navigation";');
      expect(widget).toContain(
        'import { useNavigate, useLocation, Navigate } from "../app/_newleaf-router";',
      );
      expect(widget).toContain('<Link href="/dashboard">');
      expect(widget).not.toContain('from "react-router-dom"');

      const compat = await readFile(join(dir, "app", "_newleaf-router.js"), "utf8");
      expect(compat).toContain('from "next/navigation"');
      expect(compat).toContain("export function useNavigate()");
      expect(compat).toContain("export function useLocation()");
      expect(compat).toContain("export function Navigate(");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("converts Express EJS templates into Next.js Server Components with metadata and JSX", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-m3-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "template"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-m3", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/about", (req, res) => { res.render("about", { headline: "About Us" }); });\n`,
      );
      await writeFile(
        join(dir, "template", "about.ejs"),
        [
          "<!DOCTYPE html><html><head>",
          "<title>About Page</title>",
          '<meta name="description" content="Learn more">',
          "</head><body>",
          '<div class="hero" style="color: red; font-size: 16px">',
          "<h1><%= headline %></h1>",
          '<img src="/hero.png" alt="Hero">',
          "</div>",
          "</body></html>",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const aboutPage = await readFile(join(dir, "app", "about", "page.jsx"), "utf8");
      expect(aboutPage).toContain('title: "About Page"');
      expect(aboutPage).toContain('description: "Learn more"');
      expect(aboutPage).toContain('className="hero"');
      expect(aboutPage).toContain('style={{ "color": "red", "fontSize": "16px" }}');
      expect(aboutPage).toContain("<h1>About Us</h1>");
      expect(aboutPage).toContain('<img src="/hero.png" alt="Hero" />');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("upgrades static raster img imports to next/image and reports clientSignals for oversized components", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-m4-"));
    const phase4 = join(
      PACKS_DIR,
      "react-to-nextjs",
      "transforms",
      "phase4-optimize-and-parity.mjs",
    );
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-m4", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      const filler = Array.from({ length: 305 }, (_, i) => `// line ${String(i + 1)}`);
      await writeFile(
        join(dir, "src", "Hero.jsx"),
        [
          '"use client";',
          'import { useState } from "react";',
          'import logo from "./logo.png";',
          ...filler,
          "export function Hero() {",
          "  const [open] = useState(false);",
          '  return <img src={typeof logo === "string" ? logo : logo?.src} className="logo" alt="Logo" />;',
          "}",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase4, dir], { cwd: dir })).exitCode).toBe(0);

      const hero = await readFile(join(dir, "src", "Hero.jsx"), "utf8");
      expect(hero).toContain('import Image from "next/image";');
      expect(hero).toContain('<Image src={logo} className="logo" alt="Logo" />');

      const parity = JSON.parse(
        await readFile(join(dir, ".newleaf", "migration-parity.json"), "utf8"),
      ) as {
        optimizations: {
          upgradedNextImages?: string[];
          oversizedComponents: Array<{ file: string; lines: number; clientSignals?: string[] }>;
        };
      };
      expect(parity.optimizations.upgradedNextImages).toEqual(["src/Hero.jsx"]);
      expect(parity.optimizations.oversizedComponents[0]?.clientSignals).toEqual(["useState"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("handles arrow functions inside <img> props and avoids Image identifier collisions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-imgfix-"));
    const phase4 = join(
      PACKS_DIR,
      "react-to-nextjs",
      "transforms",
      "phase4-optimize-and-parity.mjs",
    );
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-imgfix",
          version: "1.0.0",
          dependencies: { react: "^18.2.0" },
        }),
      );
      await writeFile(
        join(dir, "src", "Logo.jsx"),
        [
          '"use client";',
          'import { Dropdown, Image, Modal } from "semantic-ui-react";',
          'import StackByLogo from "./logo.png";',
          "export function Logo({ onGo }) {",
          "  return (",
          "    <img",
          "      src={StackByLogo}",
          '      onClick={() => onGo("/")}',
          '      alt="Stackby Logo"',
          "    />",
          "  );",
          "}",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase4, dir], { cwd: dir })).exitCode).toBe(0);

      const logo = await readFile(join(dir, "src", "Logo.jsx"), "utf8");
      expect(logo).toContain('import NextImage from "next/image";');
      expect(logo).toContain("<NextImage");
      expect(logo).toContain('onClick={() => onGo("/")}');
      expect(logo).toContain('alt="Stackby Logo"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("falls back to dangerouslySetInnerHTML when an EJS template has unbalanced HTML5 tags", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-ejs-unbalanced-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "template"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-ejs-unbal",
          version: "1.0.0",
          dependencies: { react: "^18.2.0" },
        }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/affiliate", (req, res) => { res.render("affiliate"); });\n`,
      );
      await writeFile(
        join(dir, "template", "affiliate.ejs"),
        `<html><head><title>Partner</title></head><body><div><h2><span>Benefits</span> <span> of becoming </h2></div></body></html>`,
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const page = await readFile(join(dir, "app", "affiliate", "page.jsx"), "utf8");
      expect(page).toContain('title: "Partner"');
      expect(page).toContain("dangerouslySetInnerHTML={{ __html:");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("consumes explicit </img> closing tags and handles EJS expressions inside HTML attributes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v31-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    const phase4 = join(
      PACKS_DIR,
      "react-to-nextjs",
      "transforms",
      "phase4-optimize-and-parity.mjs",
    );
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "template"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-v31", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/integrations", (req, res) => { res.render("integrations"); });\n`,
      );
      await writeFile(
        join(dir, "template", "integrations.ejs"),
        `<html><body><a class="nav-link <%= active ? 'active' : '' %>" href="/integrations/<%= slug %>">All</a></body></html>`,
      );
      await writeFile(
        join(dir, "src", "Banner.jsx"),
        [
          'import logo from "./logo.png";',
          'export function Banner() { return <img src={logo} alt="Logo"></img>; }',
        ].join("\n"),
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase4, dir], { cwd: dir })).exitCode).toBe(0);

      const intPage = await readFile(join(dir, "app", "integrations", "page.jsx"), "utf8");
      expect(intPage).toContain('href="/integrations/"');
      expect(intPage).not.toContain("{/* ejs:");

      const banner = await readFile(join(dir, "src", "Banner.jsx"), "utf8");
      expect(banner).toContain('<Image src={logo} alt="Logo" />');
      expect(banner).not.toContain("</img>");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("converts XML/SVG namespace attributes (xmlns:xlink, xml:space) cleanly in EJS Server Components", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v32-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "template"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-v32", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/apps", (req, res) => { res.render("apps"); });\n`,
      );
      await writeFile(
        join(dir, "template", "apps.ejs"),
        `<html><body><div><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xml:space="preserve"><path d="M0 0" /></svg></div></body></html>`,
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const page = await readFile(join(dir, "app", "apps", "page.jsx"), "utf8");
      expect(page).not.toContain("xmlns:xlink=");
      expect(page).not.toContain("xml:space=");
      expect(page).toContain('xmlnsXlink="http://www.w3.org/1999/xlink"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("strips <link> tags containing EJS %> expressions cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v33-"));
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "template"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-v33", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "server.js"),
        `app.get("/tools/:slug", (req, res) => { res.render("utilityPage"); });\n`,
      );
      await writeFile(
        join(dir, "template", "utilityPage.ejs"),
        `<link rel="stylesheet" href="<%= manifest['utilities.css'] %>" />\n<div id="root"></div>`,
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const page = await readFile(join(dir, "app", "tools", "[slug]", "page.jsx"), "utf8");
      expect(page).not.toContain("stylesheet");
      expect(page).not.toContain("manifest");
      expect(page).toContain('<div id="root"></div>');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("detects pre-existing source syntax issues in plan and auto-fixes common JSX/import bugs in phase2", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v34-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "r2n-v34",
          version: "1.0.0",
          dependencies: { react: "^18.2.0", "react-dom": "^18.2.0" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "r2n-v34",
          lockfileVersion: 3,
          packages: { "": { name: "r2n-v34" } },
        }),
      );
      await writeFile(
        join(dir, "src", "Broken.jsx"),
        [
          'import { default as React, default as React } from "react";',
          "export function Broken({ items }) {",
          "  return (",
          "    <div>",
          '      <img src="https://example.com/a.png">',
          '      <p style={{ marginLeft: "10px" }}>',
          '        (items) && items.length > 0 ? items.length + " items" : ""}',
          "      </p>",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react-to-nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
        writePlan: false,
        now: FIXED_NOW,
      });
      expect(
        plan.warnings.some((w) => w.includes("Pre-existing source syntax issue(s) detected")),
      ).toBe(true);

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);
      expect(r2.stdout).toContain("Fixed duplicate import specifier in src/Broken.jsx");
      expect(r2.stdout).toContain("Fixed unclosed JSX void tag in src/Broken.jsx");
      expect(r2.stdout).toContain("Fixed unbraced JSX expression in src/Broken.jsx");

      const fixed = await readFile(join(dir, "src", "Broken.jsx"), "utf8");
      expect(fixed).toContain('import { default as React } from "react";');
      expect(fixed).toContain('<img src="https://example.com/a.png" />');
      expect(fixed).toContain('{(items) && items.length > 0 ? items.length + " items" : ""}');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never self-closes PascalCase React components like <Link> or <Input>", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v36-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-v36", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      const original = [
        'import { Link } from "react-router-dom";',
        'import { Input, Button } from "semantic-ui-react";',
        "export function Card() {",
        "  return (",
        "    <div>",
        '      <Link to="/pricing">',
        "        Change Pricing Plan",
        "      </Link>",
        "      <Input>",
        "        <Button>Copy</Button>",
        "      </Input>",
        "    </div>",
        "  );",
        "}",
      ].join("\n");
      await writeFile(join(dir, "src", "Card.jsx"), original);

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);
      expect(r2.stdout).not.toContain("Fixed unclosed JSX void tag");

      const after = await readFile(join(dir, "src", "Card.jsx"), "utf8");
      expect(after).toBe(original);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ignores void tags inside regex literals and comments while still fixing later JSX void tags", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-r2n-v37-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "r2n-v37", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "src", "Activity.jsx"),
        [
          "export function Activity({ text }) {",
          '  const clean = text.replace(/<p>\\s*<br>\\s*<\\/p>/g, "");',
          "  // <input unclosed comment",
          "  return (",
          "    <div>",
          '      <img src="https://example.com/a.png">',
          "      {clean}",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);

      const after = await readFile(join(dir, "src", "Activity.jsx"), "utf8");
      expect(after).toContain("/<p>\\s*<br>\\s*<\\/p>/g");
      expect(after).toContain('<img src="https://example.com/a.png" />');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves closing </img> on URL-based img tags when upgrading imported raster img tags", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-phase4-img-close-"));
    try {
      const phase4 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase4-optimize-and-parity.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { next: "15.5.0", react: "18.3.1" } }),
      );
      await writeFile(
        join(dir, "src", "Automation.jsx"),
        [
          'import sortIcon from "./sort.png";',
          "export function Automation() {",
          "  return (",
          "    <div>",
          "      <img src={sortIcon}></img>",
          '      <img src="https://example.com/slack.png"></img>',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const r4 = await runCommand("node", [phase4, dir], { cwd: dir });
      expect(r4.exitCode).toBe(0);

      const after = await readFile(join(dir, "src", "Automation.jsx"), "utf8");
      expect(after).toContain('import Image from "next/image";');
      expect(after).toContain('<Image src={sortIcon} alt="" />');
      expect(after).toContain('<img src="https://example.com/slack.png"></img>');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("extracts Express views shell scripts/metadata, guards external window globals, and warns on unset .env.local vars", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-express-shell-globals-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      const phase2 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase2-client-and-env.mjs",
      );
      const phase4 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase4-optimize-and-parity.mjs",
      );
      await mkdir(join(dir, "template"), { recursive: true });
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { react: "18.3.1" } }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "app",
          lockfileVersion: 3,
          packages: { "": { name: "app", dependencies: { react: "18.3.1" } } },
        }),
      );
      await writeFile(join(dir, "server.js"), 'app.set("views", __dirname + "/template");\n');
      await writeFile(
        join(dir, "template", "app.ejs"),
        [
          "<html><head>",
          "<title>My Express React App</title>",
          '<meta name="description" content="Generic SPA shell" />',
          '<script src="https://cdn.example.com/widget.js"></script>',
          '</head><body><div id="root"></div></body></html>',
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "WidgetHandler.js"),
        [
          "export function initWidget() {",
          "  if (window.CustomWidget) window.CustomWidget.show();",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "Login.js"),
        [
          "export function onLogin(user) {",
          "  CustomWidget.identify(user.id);",
          "  inlineChat.identify(user.id);",
          "  return process.env.SECRET_KEY;",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "Dashboard.js"),
        ["export function onDashboard() {", '  inlineChat.chat("show");', "}"].join("\n"),
      );
      await writeFile(join(dir, ".env.local"), "SECRET_KEY=\n");

      const r1 = await runCommand("node", [phase1, dir], { cwd: dir });
      expect(r1.exitCode).toBe(0);
      const layout = await readFile(join(dir, "app", "layout.jsx"), "utf8");
      expect(layout).toContain('import Script from "next/script";');
      expect(layout).toContain(
        '<Script src="https://cdn.example.com/widget.js" strategy="afterInteractive" />',
      );
      expect(layout).toContain('"My Express React App"');
      expect(layout).toContain('"Generic SPA shell"');

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);
      const loginAfter = await readFile(join(dir, "src", "Login.js"), "utf8");
      expect(loginAfter).toContain(
        'typeof CustomWidget !== "undefined" && CustomWidget.identify(user.id);',
      );
      expect(loginAfter).toContain(
        'typeof inlineChat !== "undefined" && inlineChat.identify(user.id);',
      );
      const dashAfter = await readFile(join(dir, "src", "Dashboard.js"), "utf8");
      expect(dashAfter).toContain('typeof inlineChat !== "undefined" && inlineChat.chat("show");');

      const r4 = await runCommand("node", [phase4, dir], { cwd: dir });
      expect(r4.exitCode).toBe(0);
      expect(r4.stdout).toContain("unset env var(s) (SECRET_KEY)");
      const parityMd = await readFile(join(dir, ".newleaf", "migration-parity.md"), "utf8");
      expect(parityMd).toContain("Unset environment variables in `.env.local`");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("wires react-safeguard into package.json and app/providers.jsx only when NEWLEAF_SAFEGUARD=1", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-safeguard-optin-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { react: "18.3.1" } }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "app",
          lockfileVersion: 3,
          packages: { "": { name: "app", dependencies: { react: "18.3.1" } } },
        }),
      );

      const r1 = await runCommand("node", [phase1, dir], {
        cwd: dir,
        env: { ...process.env, NEWLEAF_SAFEGUARD: "1" },
      });
      expect(r1.exitCode).toBe(0);

      const pkgAfter = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      expect(pkgAfter.dependencies["react-safeguard"]).toBe("^1.3.0");

      const providers = await readFile(join(dir, "app", "providers.jsx"), "utf8");
      expect(providers).toContain(
        'import { GuardianProvider, SafeSection } from "react-safeguard";',
      );
      expect(providers).toContain('import { GuardianDevOverlay } from "react-safeguard/dev";');
      expect(providers).toContain('<GuardianProvider><SafeSection name="AppRoot">');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("migrates UNSAFE_componentWillMount to componentDidMount when no componentDidMount exists", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-unsafe-willmount-"));
    try {
      const phase2 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase2-client-and-env.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "LegacyA.jsx"),
        [
          "import React, { Component } from 'react';",
          "export class LegacyA extends Component {",
          "  UNSAFE_componentWillMount() {",
          "    this.init();",
          "  }",
          "  render() { return <div />; }",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "LegacyB.jsx"),
        [
          "import React, { Component } from 'react';",
          "export class LegacyB extends Component {",
          "  UNSAFE_componentWillMount() { this.a(); }",
          "  componentDidMount() { this.b(); }",
          "  render() { return <div />; }",
          "}",
        ].join("\n"),
      );

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);

      const afterA = await readFile(join(dir, "src", "LegacyA.jsx"), "utf8");
      expect(afterA).toContain("componentDidMount() {");
      expect(afterA).not.toContain("UNSAFE_componentWillMount");

      const afterB = await readFile(join(dir, "src", "LegacyB.jsx"), "utf8");
      expect(afterB).toContain("UNSAFE_componentWillMount() { this.a(); }");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("migrates legacy string refs and this.refs in class components to callback refs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-string-refs-"));
    try {
      const phase2 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase2-client-and-env.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "Workspace.jsx"),
        [
          "import React, { Component } from 'react';",
          "export class Workspace extends Component {",
          "  measure() { return this.refs.overlay.clientWidth; }",
          "  render() { return <div ref=\"overlay\"><input ref='search' /></div>; }",
          "}",
        ].join("\n"),
      );

      const r2 = await runCommand("node", [phase2, dir], { cwd: dir });
      expect(r2.exitCode).toBe(0);

      const after = await readFile(join(dir, "src", "Workspace.jsx"), "utf8");
      expect(after).not.toMatch(/\bref=["']overlay["']/);
      expect(after).not.toMatch(/\bref=["']search["']/);
      expect(after).toContain("if (!this._nlRefs) this._nlRefs = {}; this._nlRefs.overlay = el;");
      expect(after).toContain("if (!this._nlRefs) this._nlRefs = {}; this._nlRefs.search = el;");
      expect(after).toContain("(this._nlRefs || {}).overlay.clientWidth");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("configures experimental.optimizePackageImports in next.config.mjs for detected heavy barrel packages", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-optimize-imports-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "app",
          dependencies: { react: "18.3.1", "react-icons": "^5.0.0", lodash: "^4.17.21" },
        }),
      );

      const r1 = await runCommand("node", [phase1, dir], { cwd: dir });
      expect(r1.exitCode).toBe(0);

      const nextConfig = await readFile(join(dir, "next.config.mjs"), "utf8");
      expect(nextConfig).toContain("optimizePackageImports");
      expect(nextConfig).toContain("react-icons");
      expect(nextConfig).toContain("lodash");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("scaffolds cookie-rewriting app/api/[...path]/route.js proxy when API_HOST is detected", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-api-proxy-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { react: "18.3.1" } }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "app",
          lockfileVersion: 3,
          packages: { "": { name: "app", dependencies: { react: "18.3.1" } } },
        }),
      );
      await writeFile(join(dir, "src", "api.js"), "export const host = process.env.API_HOST;\n");

      const r1 = await runCommand("node", [phase1, dir], { cwd: dir });
      expect(r1.exitCode).toBe(0);

      const routeJs = await readFile(join(dir, "app", "api", "[...path]", "route.js"), "utf8");
      expect(routeJs).toContain("rewriteSetCookieForHttp");
      expect(routeJs).toContain("getSetCookie");
      expect(routeJs).toContain("export const POST = handler;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("flags suspect ref={...Id} and conditional return before React hooks in plan preflight warnings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-react-preflight-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { react: "18.3.1" } }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          name: "app",
          lockfileVersion: 3,
          packages: { "": { name: "app", dependencies: { react: "18.3.1" } } },
        }),
      );
      await writeFile(
        join(dir, "src", "WorkspaceCard.jsx"),
        [
          "import React, { useMemo } from 'react';",
          "export function WorkspaceCard({ ok, workspace }) {",
          "  if (ok) return <div ref={workspace.workspaceId} />;",
          "  const label = useMemo(() => workspace.name, [workspace.name]);",
          "  return <div>{label}</div>;",
          "}",
        ].join("\n"),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react-to-nextjs"],
        offline: true,
      });
      const preflight = plan.warnings.find((w) =>
        w.includes("Pre-existing source syntax issue(s)"),
      );
      expect(preflight).toBeDefined();
      expect(preflight).toContain("React #284");
      expect(preflight).toContain("React #300");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 1: migrates NavLink/useParams/useSearchParams/useHistory to Next.js and removes BrowserRouter from app/providers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m1-native-nav-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      const phase3 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase3-routes-and-nav.mjs",
      );
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "app",
          dependencies: { react: "18.3.1", "react-router-dom": "^6.0.0", "react-redux": "^8.0.0" },
        }),
      );
      await writeFile(join(dir, "src", "store.js"), "export const store = {};\n");
      await writeFile(
        join(dir, "src", "Header.jsx"),
        [
          'import { NavLink, useParams, useSearchParams, useHistory } from "react-router-dom";',
          "export function Header() {",
          "  const { id } = useParams();",
          "  const [sp] = useSearchParams();",
          "  const history = useHistory();",
          '  return <NavLink to="/home" onClick={() => history.push("/x")}>{id}{sp.get("q")}</NavLink>;',
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route } from "react-router-dom";',
          'import { Header } from "./Header";',
          'export default function App() { return <Routes><Route path="/header" element={<Header />} /></Routes>; }',
        ].join("\n"),
      );

      expect((await runCommand("node", [phase1, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const headerAfter = await readFile(join(dir, "src", "Header.jsx"), "utf8");
      expect(headerAfter).toContain('import Link from "next/link";');
      expect(headerAfter).toContain(
        'import { useParams, useSearchParams } from "next/navigation";',
      );
      expect(headerAfter).toContain('<Link href="/home"');
      expect(headerAfter).not.toContain("react-router-dom");

      const providersAfter = await readFile(join(dir, "app", "providers.jsx"), "utf8");
      expect(providersAfter).not.toContain("BrowserRouter");
      expect(providersAfter).toContain("<Provider store={store}>{children}</Provider>");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 2: emits Server Component pages with lifted Helmet metadata and reserves ssr:false for browser-only modules", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m2-rsc-pages-"));
    try {
      const phase3 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase3-routes-and-nav.mjs",
      );
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }));
      await writeFile(
        join(dir, "src", "pages", "About.jsx"),
        [
          'import { Helmet } from "react-helmet";',
          "export default function About() {",
          "  return (",
          "    <div>",
          "      <Helmet>",
          "        <title>About Us</title>",
          '        <meta name="description" content="About page description" />',
          '        <link rel="canonical" href="https://example.com/about" />',
          "      </Helmet>",
          "      <h1>About</h1>",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "pages", "Editor.jsx"),
        [
          'import { Editor } from "draft-js";',
          "export default function EditorPage() {",
          "  return <Editor />;",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route } from "react-router-dom";',
          'import About from "./pages/About";',
          'import EditorPage from "./pages/Editor";',
          "export default function App() {",
          "  return (",
          "    <Routes>",
          '      <Route path="/about" element={<About />} />',
          '      <Route path="/editor" element={<EditorPage />} />',
          "    </Routes>",
          "  );",
          "}",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase3, dir], { cwd: dir })).exitCode).toBe(0);

      const aboutPage = await readFile(join(dir, "app", "about", "page.jsx"), "utf8");
      expect(aboutPage).not.toContain('"use client"');
      expect(aboutPage).not.toContain("ssr: false");
      expect(aboutPage).toContain("export const metadata");
      expect(aboutPage).toContain('"title": "About Us"');
      expect(aboutPage).toContain('"description": "About page description"');
      expect(aboutPage).toContain('"canonical": "https://example.com/about"');

      const editorPage = await readFile(join(dir, "app", "editor", "page.jsx"), "utf8");
      const editorClient = await readFile(join(dir, "app", "editor", "_client.jsx"), "utf8");
      expect(editorPage).toContain("ClientWrapper");
      expect(editorClient).toContain("ssr: false");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 3: converts JS/JSX project to TypeScript (.ts/.tsx) and tsconfig.json when NEWLEAF_TS=1", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m3-ts-"));
    try {
      const phase1 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase1-foundation.mjs",
      );
      const phase2 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase2-client-and-env.mjs",
      );
      const phase3 = resolve(
        __dirname,
        "../../../packs/react-to-nextjs/transforms/phase3-routes-and-nav.mjs",
      );
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "app", dependencies: { react: "18.3.1", "react-redux": "^8.0.0" } }),
      );
      await writeFile(join(dir, "src", "store.js"), "export const store = {};\n");
      await writeFile(
        join(dir, "src", "pages", "Home.js"),
        "export default function Home() { return <div>{process.env.API_HOST}</div>; }\n",
      );
      await writeFile(
        join(dir, "src", "App.js"),
        [
          'import { Routes, Route } from "react-router-dom";',
          'import Home from "./pages/Home";',
          'export default function App() { return <Routes><Route path="/home" element={<Home />} /></Routes>; }',
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const tsconfig = JSON.parse(await readFile(join(dir, "tsconfig.json"), "utf8")) as {
        compilerOptions: { jsx: string };
      };
      expect(tsconfig.compilerOptions.jsx).toBe("preserve");

      await expect(access(join(dir, "app", "layout.tsx"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "providers.tsx"))).resolves.toBeUndefined();
      await expect(
        access(join(dir, "app", "api", "[...path]", "route.ts")),
      ).resolves.toBeUndefined();
      await expect(access(join(dir, "src", "store.ts"))).resolves.toBeUndefined();
      await expect(access(join(dir, "src", "pages", "Home.tsx"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "home", "page.tsx"))).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 1: scans TS readiness, breakage hotspots, route groups, and monolithic split plans into plan & reports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m1-scanner-"));
    try {
      await mkdir(join(dir, "src", "components"), { recursive: true });
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "legacy-spa",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "react-router-dom": "^6.0.0",
              "react-redux": "^8.0.0",
              lodash: "^4.17.21",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "legacy-spa",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "": {
                name: "legacy-spa",
                version: "1.0.0",
                dependencies: {
                  react: "^18.2.0",
                  "react-dom": "^18.2.0",
                  "react-router-dom": "^6.0.0",
                  "react-redux": "^8.0.0",
                  lodash: "^4.17.21",
                },
              },
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, ".env"), "REACT_APP_API_URL=https://api.example.com\n");
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route } from "react-router-dom";',
          "export default function App() {",
          "  return (",
          "    <Routes>",
          '      <Route path="/" element={<div />} />',
          '      <Route path="/login" element={<div />} />',
          '      <Route path="/dashboard" element={<div />} />',
          "    </Routes>",
          "  );",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "components", "LegacyCard.jsx"),
        [
          'const React = require("react");',
          'const PropTypes = require("prop-types");',
          'import { NavLink, useSearchParams } from "react-router-dom";',
          'import { connect } from "react-redux";',
          "function LegacyCard(props) {",
          "  const [user, setUser] = React.useState(null);",
          "  const [items, setItems] = React.useState([]);",
          "  const [params] = useSearchParams();",
          '  if (typeof window !== "undefined") window.Gleap?.open();',
          '  return <NavLink to="/home" activeClassName="active"><button onClick={(e) => setUser(e)} /></NavLink>;',
          "}",
          "LegacyCard.propTypes = { title: PropTypes.string.isRequired };",
          "module.exports = connect()(LegacyCard);",
        ].join("\n"),
      );
      const padding = Array.from({ length: 300 }, (_, i) => `  // line ${String(i)}`).join("\n");
      await writeFile(
        join(dir, "src", "pages", "BigDashboard.js"),
        [
          'import React from "react";',
          "export default class BigDashboard extends React.Component {",
          "  _renderHeader() { return <header />; }",
          "  _renderSidebar() { return <aside />; }",
          padding,
          "  render() { return <div>{this._renderHeader()}{this._renderSidebar()}</div>; }",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "components", "RichEditor.jsx"),
        [
          'import ReactQuill from "react-quill";',
          "const ctx = require.context('./icons', false, /\\.svg$/);",
          "export default function RichEditor() { return <ReactQuill />; }",
        ].join("\n"),
      );

      const arch = await analyzeProjectArchitecture(dir);
      expect(arch.tsReadiness?.fileCounts.jsx).toBe(3);
      expect(arch.tsReadiness?.fileCounts.js).toBe(1);
      expect(arch.tsReadiness?.cjsFiles).toContain("src/components/LegacyCard.jsx");
      expect(arch.tsReadiness?.propTypesFiles).toContain("src/components/LegacyCard.jsx");
      expect(arch.tsReadiness?.classComponentFiles).toContain("src/pages/BigDashboard.js");
      expect(arch.tsReadiness?.untypedHookHotspots[0]?.signals).toEqual(
        expect.arrayContaining(["useState(null)", "useState([])", "untyped-event-handler"]),
      );
      expect(arch.tsReadiness?.missingTypesPackages).toEqual(
        expect.arrayContaining(["@types/lodash", "@types/react", "@types/react-redux"]),
      );
      expect(arch.tsReadiness?.windowGlobals).toContain("Gleap");

      expect(arch.migrationBreakages?.routeGroups).toEqual([
        { group: "(marketing)", routes: ["/"] },
        { group: "(auth)", routes: ["/login"] },
        { group: "(app)", routes: ["/dashboard"] },
      ]);
      expect(arch.migrationBreakages?.monolithicSplits[0]?.file).toBe("src/pages/BigDashboard.js");
      expect(arch.migrationBreakages?.monolithicSplits[0]?.kind).toBe("class");
      expect(arch.migrationBreakages?.monolithicSplits[0]?.suggestedOutputs).toEqual(
        expect.arrayContaining([
          "src/pages/BigDashboard.types.ts",
          "src/pages/BigDashboard.constants.ts",
          "src/pages/BigDashboard.utils.ts",
          "src/pages/Header.tsx",
          "src/pages/Sidebar.tsx",
        ]),
      );
      expect(arch.migrationBreakages?.suspenseRouterFiles).toContain(
        "src/components/LegacyCard.jsx",
      );
      expect(arch.migrationBreakages?.navLinkActiveFiles).toContain(
        "src/components/LegacyCard.jsx",
      );
      expect(arch.migrationBreakages?.connectHocFiles).toContain("src/components/LegacyCard.jsx");
      expect(arch.migrationBreakages?.envKeyRenameNeeded).toEqual(["REACT_APP_API_URL"]);
      expect(arch.migrationBreakages?.browserOnlyDynamicFiles).toContain(
        "src/components/RichEditor.jsx",
      );
      expect(arch.migrationBreakages?.legacyBundlerPatterns).toEqual(
        expect.arrayContaining([
          { file: "src/components/RichEditor.jsx", pattern: "require.context()" },
        ]),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react-to-nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: { offline: true, ...OFFLINE_MOCKS },
        writePlan: false,
        now: FIXED_NOW,
      });
      expect(() => UpgradePlanSchema.parse(plan)).not.toThrow();

      const term = renderPlanTerminal(plan);
      expect(term).toContain("TypeScript Readiness Inventory:");
      expect(term).toContain("Next.js Architecture & Breakage Map:");
      expect(term).toContain("REACT_APP_API_URL");

      const md = renderPlanMarkdown(plan);
      expect(md).toContain("## TypeScript Readiness Inventory");
      expect(md).toContain("## Next.js Architecture & Breakage Map");

      const html = renderPlanHtml(plan);
      expect(html).toContain("TypeScript Readiness Inventory");
      expect(html).toContain("Next.js Architecture &amp; Breakage Map");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 2: --ts generates @types/*, modules.d.ts, global.d.ts, CJS->ESM, PropTypes->interface, hook generics, and Next 15 PageProps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m2-ts-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m2-ts-app",
            version: "1.0.0",
            dependencies: {
              react: "^19.0.0",
              "react-dom": "^19.0.0",
              "react-router-dom": "^6.20.0",
              lodash: "^4.17.21",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "src", "pages", "ItemDetail.jsx"),
        [
          'const React = require("react");',
          'const PropTypes = require("prop-types");',
          "function ItemDetail({ title, tags, status }) {",
          "  const [selected, setSelected] = React.useState(null);",
          "  const [list, setList] = React.useState([]);",
          "  const boxRef = React.useRef(null);",
          '  if (typeof window !== "undefined") window.Gleap?.open();',
          "  return <div ref={boxRef}>{title} ({status}) {tags.length}</div>;",
          "}",
          "ItemDetail.defaultProps = { status: 'draft' };",
          "ItemDetail.propTypes = {",
          "  title: PropTypes.string.isRequired,",
          "  tags: PropTypes.arrayOf(PropTypes.string).isRequired,",
          "  status: PropTypes.oneOf(['draft', 'live']),",
          "};",
          "module.exports = ItemDetail;",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route } from "react-router-dom";',
          'import ItemDetail from "./pages/ItemDetail";',
          'export default function App() { return <Routes><Route path="/items/:slug" element={<ItemDetail />} /></Routes>; }',
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        devDependencies: Record<string, string>;
      };
      expect(pkg.devDependencies["@types/react"]).toBe("^19.0.0");
      expect(pkg.devDependencies["@types/lodash"]).toBeDefined();

      await expect(access(join(dir, "next-env.d.ts"))).resolves.toBeUndefined();
      await expect(access(join(dir, "src", "types", "modules.d.ts"))).resolves.toBeUndefined();
      const globalDts = await readFile(join(dir, "src", "types", "global.d.ts"), "utf8");
      expect(globalDts).toContain("Gleap?: unknown;");

      const itemTsx = await readFile(join(dir, "src", "pages", "ItemDetail.tsx"), "utf8");
      expect(itemTsx).toContain('import React from "react";');
      expect(itemTsx).toContain("export interface ItemDetailProps");
      expect(itemTsx).toContain("title: string;");
      expect(itemTsx).toContain("tags: string[];");
      expect(itemTsx).toContain("status?: 'draft' | 'live';");
      expect(itemTsx).toContain("useState<any>(null)");
      expect(itemTsx).toContain("useState<any[]>([])");
      expect(itemTsx).toContain("useRef<any>(null)");
      expect(itemTsx).toContain("export default ItemDetail;");

      const pageTsx = await readFile(join(dir, "app", "items", "[slug]", "page.tsx"), "utf8");
      expect(pageTsx).toContain("interface PageProps");
      expect(pageTsx).toContain("params: Promise<{");
      expect(pageTsx).toContain("slug: string;");
      expect(pageTsx).toContain("export default async function Page(_props: PageProps)");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 3: renames .env.local keys, scaffolds app boundaries, strips NavLink active props, wraps Suspense, and isolates ssr:false", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m3-next-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m3-next-app",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "react-router-dom": "^6.20.0",
              "react-quill": "^2.0.0",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, ".env"), "REACT_APP_API=https://api.example.com\nVITE_MODE=prod\n");
      await writeFile(
        join(dir, "src", "pages", "SearchPage.jsx"),
        [
          'import { NavLink, useSearchParams } from "react-router-dom";',
          "export default function SearchPage() {",
          "  const [params] = useSearchParams();",
          '  return <NavLink to="/home" activeClassName="is-active" exact>{params.get("q")}</NavLink>;',
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "pages", "EditorPage.jsx"),
        [
          'import ReactQuill from "react-quill";',
          'import { Helmet } from "react-helmet";',
          "export default function EditorPage() {",
          "  return <><Helmet><title>Editor</title></Helmet><ReactQuill /></>;",
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route } from "react-router-dom";',
          'import SearchPage from "./pages/SearchPage";',
          'import EditorPage from "./pages/EditorPage";',
          "export default function App() {",
          '  return <Routes><Route path="/search" element={<SearchPage />} /><Route path="/editor" element={<EditorPage />} /></Routes>;',
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const envLocal = await readFile(join(dir, ".env.local"), "utf8");
      expect(envLocal).toContain("NEXT_PUBLIC_API=https://api.example.com");
      expect(envLocal).toContain("NEXT_PUBLIC_MODE=prod");

      await expect(access(join(dir, "app", "not-found.tsx"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "error.tsx"))).resolves.toBeUndefined();

      const searchComp = await readFile(join(dir, "src", "pages", "SearchPage.tsx"), "utf8");
      expect(searchComp).toContain('href="/home"');
      expect(searchComp).not.toContain("activeClassName");

      const searchPage = await readFile(join(dir, "app", "search", "page.tsx"), "utf8");
      expect(searchPage).toContain('import { Suspense } from "react";');
      expect(searchPage).toContain("<Suspense fallback={null}>");

      const editorPage = await readFile(join(dir, "app", "editor", "page.tsx"), "utf8");
      const editorClient = await readFile(join(dir, "app", "editor", "_client.tsx"), "utf8");
      expect(editorPage).not.toContain('"use client"');
      expect(editorPage).toContain("export const metadata: Metadata");
      expect(editorClient).toContain('"use client";');
      expect(editorClient).toContain("ssr: false");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 4: auto-configures images.remotePatterns and compiler.styledComponents in next.config.mjs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m4-opt-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase4 = join(
      PACKS_DIR,
      "react-to-nextjs",
      "transforms",
      "phase4-optimize-and-parity.mjs",
    );
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m4-opt-app",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "styled-components": "^6.1.0",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "src", "Hero.tsx"),
        [
          'import styled from "styled-components";',
          "export default function Hero() {",
          '  return <img src="https://cdn.example.com/hero.png" alt="Hero" />;',
          "}",
        ].join("\n"),
      );

      expect((await runCommand("node", [phase1, dir], { cwd: dir })).exitCode).toBe(0);
      expect((await runCommand("node", [phase4, dir], { cwd: dir })).exitCode).toBe(0);

      const nextConfig = await readFile(join(dir, "next.config.mjs"), "utf8");
      expect(nextConfig).toContain("remotePatterns");
      expect(nextConfig).toContain("cdn.example.com");
      expect(nextConfig).toContain("styledComponents: true");

      const registry = await readFile(join(dir, "app", "registry.jsx"), "utf8");
      expect(registry).toContain("useServerInsertedHTML");
      expect(registry).toContain("ServerStyleSheet");

      const layout = await readFile(join(dir, "app", "layout.jsx"), "utf8");
      expect(layout).toContain("StyledComponentsRegistry");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v51 Milestone 1: preserves prebuild scripts, excludes DOM globals from global.d.ts, filters secret env keys, and generates _newleaf-router + pages for client.tsx", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v51-m1-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src", "client", "pages"), { recursive: true });
      await mkdir(join(dir, "webpack"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "v51-m1-app",
            version: "1.0.0",
            scripts: {
              prebuild: "node generate-build-version",
            },
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "react-router-dom": "^6.20.0",
              lodash: "^4.17.21",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, "generate-build-version.js"), "console.log('1.0.0');\n");
      await writeFile(join(dir, "webpack", "webpack.dev.js"), "module.exports = {};\n");
      await writeFile(
        join(dir, "src", "client", "pages", "Home.js"),
        [
          'import { useNavigate } from "react-router-dom";',
          "export default function Home() {",
          "  const nav = useNavigate();",
          '  if (typeof window !== "undefined") { window.top?.focus(); window.Gleap?.open(); }',
          '  const host = process.env.API_HOST || "";',
          '  const secret = process.env.ENCRYPTION_KEY || "";',
          '  return <button onClick={() => nav("/about")}>{host}{secret}</button>;',
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "client", "client.js"),
        [
          'import React from "react";',
          'import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";',
          'import Home from "./pages/Home";',
          "export function AppRoutes() {",
          '  return <BrowserRouter><Routes><Route path="/home" element={<Home />} /><Route path="*" element={<Navigate to="/home" />} /></Routes></BrowserRouter>;',
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      await expect(access(join(dir, "generate-build-version.js"))).resolves.toBeUndefined();
      await expect(access(join(dir, "webpack", "webpack.dev.js"))).resolves.toBeUndefined();

      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        devDependencies: Record<string, string>;
      };
      expect(pkg.devDependencies["@types/lodash"]).not.toBe("latest");

      const tsconfig = JSON.parse(await readFile(join(dir, "tsconfig.json"), "utf8")) as {
        exclude: string[];
      };
      expect(tsconfig.exclude).toContain("webpack");

      const globalDts = await readFile(join(dir, "src", "types", "global.d.ts"), "utf8");
      expect(globalDts).toContain("Gleap?: unknown;");
      expect(globalDts).not.toMatch(/\btop\?:/);
      expect(globalDts).not.toMatch(/\bfocus\?:/);

      const nextConfig = await readFile(join(dir, "next.config.mjs"), "utf8");
      expect(nextConfig).toContain("API_HOST:");
      expect(nextConfig).not.toContain("ENCRYPTION_KEY:");

      const providersTsx = await readFile(join(dir, "app", "providers.tsx"), "utf8");
      expect(providersTsx).not.toContain(": null");

      await expect(access(join(dir, "app", "_newleaf-router.ts"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "home", "page.tsx"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "not-found.tsx"))).resolves.toBeUndefined();
      await expect(access(join(dir, "app", "error.tsx"))).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v51 Milestone 2: infers class Props/State, function Props without PropTypes, and inline JSX event types", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v51-m2-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "Panel.jsx"),
        [
          'import React from "react";',
          "export class Panel extends React.Component {",
          "  constructor(props) {",
          "    super(props);",
          "    this.state = { open: false, count: 0, items: [] };",
          "  }",
          "  render() {",
          "    return <div>{this.props.heading} {this.state.count}</div>;",
          "  }",
          "}",
          "export const FilterInput = ({ label, limit = 10 }) => {",
          "  return <input aria-label={label} data-limit={limit} onChange={(e) => console.log(e.target.value)} />;",
          "};",
          "export const DefaultedBtn = ({ onSelect } = {}) => {",
          "  return <button onClick={() => onSelect?.()}>Go</button>;",
          "};",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const panelTsx = await readFile(join(dir, "src", "Panel.tsx"), "utf8");
      expect(panelTsx).toContain("export interface PanelProps");
      expect(panelTsx).toContain("heading?: any;");
      expect(panelTsx).toContain("export interface PanelState");
      expect(panelTsx).toContain("open: boolean;");
      expect(panelTsx).toContain("count: number;");
      expect(panelTsx).toContain("items: any[];");
      expect(panelTsx).toContain("extends React.Component<PanelProps, PanelState>");
      expect(panelTsx).toContain("export interface FilterInputProps");
      expect(panelTsx).toContain("limit?: number;");
      expect(panelTsx).toContain("({ label, limit = 10 }: FilterInputProps)");
      expect(panelTsx).toContain("(e: any) =>");
      expect(panelTsx).toContain("({ onSelect }: DefaultedBtnProps = {})");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v52: aligns [...slug] PageProps with string[] and wraps parent route in Suspense when child uses useSearchParams", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v52-docs-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src", "components"), { recursive: true });
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "v52-docs-app",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "react-router-dom": "^6.20.0",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "src", "components", "FilterChild.tsx"),
        'import { useSearchParams } from "react-router-dom";\nexport function FilterChild() { const [p] = useSearchParams(); return <span>{p.get("q")}</span>; }\n',
      );
      await writeFile(
        join(dir, "src", "pages", "DocsPage.tsx"),
        'import { FilterChild } from "../components/FilterChild";\nexport default function DocsPage() { return <div><FilterChild /></div>; }\n',
      );
      await writeFile(
        join(dir, "src", "App.tsx"),
        'import { Routes, Route } from "react-router-dom";\nimport DocsPage from "./pages/DocsPage";\nexport default function App() { return <Routes><Route path="/docs/*" element={<DocsPage />} /></Routes>; }\n',
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const docsPage = await readFile(join(dir, "app", "docs", "[...slug]", "page.tsx"), "utf8");
      expect(docsPage).toContain("slug: string[];");
      expect(docsPage).not.toContain("slug?:");
      expect(docsPage).toContain('import { Suspense } from "react";');
      expect(docsPage).toContain("<Suspense fallback={null}>");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v55 Milestone 1: populates deep planning detectors (auth, server, html, ssr risks, css, preExistingIssues) and writes .newleaf/plan.md", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v55-plan-"));
    try {
      await mkdir(join(dir, "public"), { recursive: true });
      await mkdir(join(dir, "src", "store"), { recursive: true });
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "deep-plan-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0", "react-router-dom": "6.20.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "deep-plan-fixture",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "": {
                name: "deep-plan-fixture",
                version: "1.0.0",
                dependencies: {
                  react: "18.2.0",
                  "react-dom": "18.2.0",
                  "react-router-dom": "6.20.0",
                },
              },
              "node_modules/react": { version: "18.2.0" },
              "node_modules/react-dom": { version: "18.2.0" },
              "node_modules/react-router-dom": { version: "6.20.0" },
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }, null, 2),
      );
      await writeFile(
        join(dir, "public", "index.html"),
        [
          "<!doctype html>",
          "<html><head>",
          '<meta charset="utf-8" />',
          '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap" />',
          '<script src="https://cdn.example.com/analytics.js" async></script>',
          "<script>window.__INIT__ = true;</script>",
          "</head><body><div id='root'></div></body></html>",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "server.js"),
        [
          'const express = require("express");',
          "const app = express();",
          'app.use("/api", { target: "https://api.example.com" });',
          'app.get("/health", (req, res) => res.send("ok"));',
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "store", "index.js"),
        [
          'import { createStore } from "redux";',
          'export const initialToken = localStorage.getItem("auth_token");',
          'export const safeCheck = typeof window !== "undefined" ? window.location.href : "";',
          "export const store = createStore(() => ({}));",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "pages", "Dashboard.jsx"),
        [
          'import React, { useEffect } from "react";',
          'import "../styles/dashboard.css";',
          'import "~antd/dist/antd.css";',
          'const logo = require("./logo.png");',
          "export default function Dashboard() {",
          "  useEffect(() => { window.scrollTo(0, 0); }, []);",
          '  return <div ref={rowData.id}><img src={logo} alt="logo" /></div>;',
          "}",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        [
          'import { Routes, Route, Navigate } from "react-router-dom";',
          'import Dashboard from "./pages/Dashboard";',
          "function RequireAuth({ children }) { return children; }",
          "export default function App() {",
          "  return (",
          "    <Routes>",
          '      <Route path="/dashboard" element={<RequireAuth><Dashboard /></RequireAuth>} />',
          '      <Route path="/old" element={<Navigate to="/login" />} />',
          "    </Routes>",
          "  );",
          "}",
        ].join("\n"),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react-to-nextjs"],
        packsDir: PACKS_DIR,
      });

      const mb = plan.migrationBreakages;
      expect(mb).toBeDefined();
      expect(mb?.authAndMiddleware?.authStorageKeys).toContain("auth_token");
      expect(mb?.authAndMiddleware?.loginRedirects).toContain("/login");
      expect(mb?.authAndMiddleware?.protectedRoutes).toContain("/dashboard");

      expect(mb?.serverAndApi?.entryFiles).toContain("server.js");
      expect(mb?.serverAndApi?.proxyTargets).toContain("/api");
      expect(mb?.serverAndApi?.expressRoutes).toEqual(
        expect.arrayContaining([expect.objectContaining({ method: "GET", path: "/health" })]),
      );

      expect(mb?.htmlScriptsAndHead?.htmlFile).toBe("public/index.html");
      expect(mb?.htmlScriptsAndHead?.externalScripts).toEqual([
        { src: "https://cdn.example.com/analytics.js", asyncOrDefer: true },
      ]);
      expect(mb?.htmlScriptsAndHead?.inlineScriptCount).toBe(1);
      expect(mb?.htmlScriptsAndHead?.fontLinks).toEqual([
        "https://fonts.googleapis.com/css2?family=Inter&display=swap",
      ]);

      expect(mb?.ssrStateRisks?.storeSingletons).toContain("src/store/index.js");
      expect(mb?.ssrStateRisks?.topLevelBrowserReads).toEqual([
        { file: "src/store/index.js", line: 2, symbol: "localStorage" },
      ]);

      expect(mb?.cssAndAssets?.nonLayoutGlobalCss).toContain(
        "src/pages/Dashboard.jsx -> ../styles/dashboard.css",
      );
      expect(mb?.cssAndAssets?.webpackTildeImports).toEqual([
        { file: "src/pages/Dashboard.jsx", specifier: "~antd/dist/antd.css" },
      ]);
      expect(mb?.cssAndAssets?.requireAssetCalls).toEqual([
        { file: "src/pages/Dashboard.jsx", specifier: "./logo.png" },
      ]);
      expect(mb?.cssAndAssets?.rawImgTagFiles).toContain("src/pages/Dashboard.jsx");
      expect(mb?.cssAndAssets?.pathAliases).toEqual(["@/*"]);

      expect(plan.preExistingIssues?.length).toBeGreaterThan(0);
      expect(plan.preExistingIssues?.some((i) => i.file === "src/pages/Dashboard.jsx")).toBe(true);

      const planMd = await readFile(join(dir, ".newleaf", "plan.md"), "utf8");
      expect(planMd).toContain("# Upgrade Plan (react-to-nextjs)");
      expect(planMd).toContain("## Next.js Architecture & Breakage Map");
      expect(planMd).toContain("## Pre-Existing Source Issues");

      const terminal = renderPlanTerminal(plan);
      expect(terminal).toContain("Full per-file plan written to .newleaf/plan.md");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v56 Milestone 2: preserves font links + next/script in layout, repairs suspect ref={...Id}, strips ~ CSS, and converts require(asset)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v56-m2-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "public"), { recursive: true });
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m2-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "public", "index.html"),
        [
          "<!doctype html>",
          "<html><head>",
          "<title>M2 App</title>",
          '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap" />',
          '<script src="https://cdn.example.com/sdk.js"></script>',
          "</head><body><div id='root'></div></body></html>",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "Widget.jsx"),
        [
          'import React, { useRef } from "react";',
          'import "~antd/dist/antd.css";',
          'const logo = require("./logo.png");',
          "export function Widget({ rowData }) {",
          "  const inputRef = useRef(null);",
          '  return <div ref={rowData.rowId}><input ref={inputRef} /><img src={logo} alt="x" /></div>;',
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const layout = await readFile(join(dir, "app", "layout.tsx"), "utf8");
      expect(layout).toContain('import Script from "next/script";');
      expect(layout).toContain('src="https://cdn.example.com/sdk.js"');
      expect(layout).toContain(
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap" />',
      );

      const widget = await readFile(join(dir, "src", "Widget.tsx"), "utf8");
      expect(widget).toContain('import "antd/dist/antd.css";');
      expect(widget).not.toContain("~antd");
      expect(widget).toContain('import logo from "./logo.png";');
      expect(widget).toContain("data-ref-id={rowData.rowId}");
      expect(widget).toContain("ref={inputRef}");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v57 Milestone 3: extracts server.js proxy target into api route, guards Redux/DOM SSR globals, and scopes middleware.ts from plan.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v57-m3-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, ".newleaf"), { recursive: true });
      await mkdir(join(dir, "src", "store"), { recursive: true });
      await mkdir(join(dir, "src", "pages"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m3-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0", "react-router-dom": "6.20.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "server.js"),
        [
          'const express = require("express");',
          'const { createProxyMiddleware } = require("http-proxy-middleware");',
          "const app = express();",
          'app.use("/api", createProxyMiddleware({ target: "https://api.example.com", changeOrigin: true }));',
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "store", "index.js"),
        [
          "export const devtools = window.__REDUX_DEVTOOLS_EXTENSION__;",
          "export const ck = document.cookie;",
          "export const vw = window.innerWidth;",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "pages", "Dashboard.jsx"),
        "export default function Dashboard() { return <div>Dashboard</div>; }\n",
      );
      await writeFile(
        join(dir, "src", "App.jsx"),
        'import { Routes, Route } from "react-router-dom";\nimport Dashboard from "./pages/Dashboard";\nexport default function App() { return <Routes><Route path="/dashboard" element={<Dashboard />} /></Routes>; }\n',
      );
      await writeFile(
        join(dir, ".newleaf", "plan.json"),
        JSON.stringify(
          {
            migrationBreakages: {
              routeGroups: [
                { group: "(marketing)", routes: ["/", "/pricing"] },
                { group: "(app)", routes: ["/dashboard"] },
              ],
              authAndMiddleware: {
                protectedRoutes: ["/dashboard"],
                authStorageKeys: ["auth_token"],
                loginRedirects: ["/signin"],
              },
            },
          },
          null,
          2,
        ),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const apiRoute = await readFile(join(dir, "app", "api", "[...path]", "route.ts"), "utf8");
      expect(apiRoute).toContain('const FALLBACK_TARGET = "https://api.example.com";');

      const storeTs = await readFile(join(dir, "src", "store", "index.ts"), "utf8");
      expect(storeTs).toContain(
        '(typeof window !== "undefined" ? window.__REDUX_DEVTOOLS_EXTENSION__ : undefined)',
      );
      expect(storeTs).toContain('(typeof document !== "undefined" ? document.cookie : "")');
      expect(storeTs).toContain('(typeof window !== "undefined" ? window.innerWidth : 0)');

      const mwTs = await readFile(join(dir, "middleware.ts"), "utf8");
      expect(mwTs).toContain('const LOGIN_ROUTE = "/signin";');
      expect(mwTs).toContain('"/pricing"');
      expect(mwTs).toContain("AUTH_COOKIE_NAME=auth_token");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v58 Milestone 4: emits ambient global.d.ts vars from plan, fixes react-toastify ToastOptions, and verifies route smoke check", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v58-m4-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, ".newleaf"), { recursive: true });
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "m4-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0", "react-toastify": "10.0.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, ".newleaf", "plan.json"),
        JSON.stringify({ tsReadiness: { windowGlobals: ["Gleap", "mixpanel"] } }, null, 2),
      );
      await writeFile(
        join(dir, "src", "notify.js"),
        [
          'import { toast } from "react-toastify";',
          'const toastConfig = { position: "top-right", autoClose: true, closeButton: false };',
          "export const notify = (msg) => {",
          '  toast.error("Inline", { position: "bottom-left", autoClose: true, closeButton: false });',
          "  return toast.error(msg, toastConfig);",
          "};",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const globalDts = await readFile(join(dir, "src", "types", "global.d.ts"), "utf8");
      expect(globalDts).toContain("Gleap?: unknown;");
      expect(globalDts).toContain("var Gleap: any;");
      expect(globalDts).toContain("var mixpanel: any;");

      const notifyTs = await readFile(join(dir, "src", "notify.ts"), "utf8");
      expect(notifyTs).toContain("autoClose: 5000");
      expect(notifyTs).not.toContain("autoClose: true");
      expect(notifyTs).toContain('position: "top-right" as const');

      const okSmoke = await runRouteSmokeCheck({
        baseUrl: "http://127.0.0.1:3000",
        routes: ["/", "/login"],
        fetchImpl: (input) => {
          const path =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (path.endsWith("/login")) {
            return Promise.resolve(new Response("<html>Login</html>", { status: 200 }));
          }
          return Promise.resolve(new Response("", { status: 307 }));
        },
      });
      expect(okSmoke.passed).toBe(true);
      expect(okSmoke.checkedRoutes).toBe(2);

      const failSmoke = await runRouteSmokeCheck({
        baseUrl: "http://127.0.0.1:3000",
        routes: ["/dashboard", "/broken"],
        fetchImpl: (input) => {
          const path =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (path.endsWith("/broken")) {
            return Promise.resolve(new Response("err", { status: 500 }));
          }
          return Promise.resolve(new Response('<div id="__next_error__"></div>', { status: 200 }));
        },
      });
      expect(failSmoke.passed).toBe(false);
      expect(failSmoke.failures).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v59: strips stale .js/.jsx extension from generated app/**/page.tsx component imports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v59-ext-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase3 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs");
    try {
      await mkdir(join(dir, "src", "pages", "AiCreator"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "v59-ext-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0", "react-router-dom": "6.20.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "src", "pages", "AiCreator", "index.tsx"),
        "export default function AiCreator() { return <div>AI</div>; }\n",
      );
      await writeFile(
        join(dir, "src", "App.tsx"),
        'import { Routes, Route } from "react-router-dom";\nimport AiCreator from "./pages/AiCreator/index.js";\nexport default function App() { return <Routes><Route path="/ai-database-creator" element={<AiCreator />} /></Routes>; }\n',
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase3, dir], { cwd: dir, env })).exitCode).toBe(0);

      const pageTsx = await readFile(join(dir, "app", "ai-database-creator", "page.tsx"), "utf8");
      expect(pageTsx).toContain('import AiCreator from "../../src/pages/AiCreator/index";');
      expect(pageTsx).not.toContain("/index.js");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v60: converts top-level CJS exports.<name> and module.exports = { ... } to ESM named exports in --ts mode", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v60-cjs-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src", "helpers"), { recursive: true });
      await writeFile(
        join(dir, "src", "helpers", "crypt.js"),
        [
          'const crypto = require("crypto");',
          "exports.encrypt = function (text) { return text; };",
          "exports.decrypt = function (text) { return crypto ? text : text; };",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "helpers", "pair.js"),
        ["const a = 1;", "const b = 2;", "module.exports = { a, b };"].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const cryptTs = await readFile(join(dir, "src", "helpers", "crypt.ts"), "utf8");
      expect(cryptTs).toContain('import crypto from "crypto";');
      expect(cryptTs).toContain("export const encrypt = function (text)");
      expect(cryptTs).toContain("export const decrypt = function (text)");

      const pairTs = await readFile(join(dir, "src", "helpers", "pair.ts"), "utf8");
      expect(pairTs).toContain("export { a, b };");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v61: infers any for untyped class/function props so nested method calls (this.props.stripe.createToken) typecheck", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v61-props-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "Checkout.jsx"),
        [
          'import React, { Component } from "react";',
          "export class Checkout extends Component {",
          "  handlePay() { return this.props.stripe.createToken({}); }",
          "  render() { return <button onClick={() => this.handlePay()}>Pay</button>; }",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const checkoutTsx = await readFile(join(dir, "src", "Checkout.tsx"), "utf8");
      expect(checkoutTsx).toContain("stripe?: any;");
      expect(checkoutTsx).toContain("[key: string]: any;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v62: converts multiline module.exports = { key: val, fn() {} } to ESM named exports and annotates dynamic object literals", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v62-const-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "const.js"),
        [
          "module.exports = {",
          "  MAX_FILES: 10,",
          "  emailsToExludes: ['a@b.com'],",
          "  LighterColor(c) { return c; },",
          "};",
        ].join("\n"),
      );
      await writeFile(
        join(dir, "src", "checkout.js"),
        [
          "export function runPay(extra) {",
          "  const paymentObj = { priceId: 'p1' };",
          "  if (extra) { paymentObj.extraUsers = extra; }",
          "  return paymentObj;",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const constTs = await readFile(join(dir, "src", "const.ts"), "utf8");
      expect(constTs).toContain("export const MAX_FILES = 10;");
      expect(constTs).toContain("export const emailsToExludes = ['a@b.com'];");
      expect(constTs).toContain("export function LighterColor(c) { return c; }");
      expect(constTs).toContain("export default { MAX_FILES, emailsToExludes, LighterColor };");

      const checkoutTs = await readFile(join(dir, "src", "checkout.ts"), "utf8");
      expect(checkoutTs).toContain("const paymentObj: Record<string, any> = { priceId: 'p1' };");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v64: reconciles JS extra/omitted call arguments on same-file methods and functions in --ts mode", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v64-arity-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "Form.jsx"),
        [
          'import React, { Component } from "react";',
          "export class Form extends Component {",
          "  handleDone(priceId) { return priceId; }",
          "  submit() { return this.handleDone('p1', 1); }",
          "  render() { return <button onClick={() => this.submit()}>Go</button>; }",
          "}",
          "function helper(a, b) { return a || b; }",
          "export const x = helper('onlyOne');",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const formTsx = await readFile(join(dir, "src", "Form.tsx"), "utf8");
      expect(formTsx).toContain("handleDone(priceId, ..._extraArgs: any[])");
      expect(formTsx).toContain("function helper(a, b?)");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v65 Milestone A: classifies dependencies into pack-backed, safe-minor, major-gated, and peer-conflict and gates unbacked majors when safeMajorsOnly=true", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v65-mA-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "mA-fixture",
            version: "1.0.0",
            dependencies: {
              react: "18.2.0",
              "react-dom": "18.2.0",
              lodash: "4.17.20",
              "legacy-widget": "1.0.0",
            },
            devDependencies: {
              eslint: "6.8.0",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "mA-fixture",
            lockfileVersion: 3,
            packages: {
              "": {
                name: "mA-fixture",
                version: "1.0.0",
                dependencies: {
                  react: "18.2.0",
                  "react-dom": "18.2.0",
                  lodash: "4.17.20",
                  "legacy-widget": "1.0.0",
                },
                devDependencies: { eslint: "6.8.0" },
              },
              "node_modules/react": { version: "18.2.0" },
              "node_modules/react-dom": { version: "18.2.0" },
              "node_modules/lodash": { version: "4.17.20" },
              "node_modules/legacy-widget": {
                version: "1.0.0",
                peerDependencies: { react: "^17.0.0 || ^18.0.0" },
              },
              "node_modules/eslint": { version: "6.8.0", dev: true },
            },
          },
          null,
          2,
        ),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react@19"],
        all: true,
        safeMajorsOnly: true,
        packDirs: [PACKS_DIR],
        scanOptions: {
          registryClient: {
            getPackageSummary: (name) => {
              const table: Record<string, { latest: string; peers?: Record<string, string> }> = {
                react: { latest: "19.0.0" },
                "react-dom": { latest: "19.0.0" },
                lodash: { latest: "4.17.21" },
                "legacy-widget": { latest: "1.1.0", peers: { react: "^17.0.0 || ^18.0.0" } },
                eslint: { latest: "9.0.0" },
              };
              const entry = table[name];
              if (!entry) return Promise.resolve(undefined);
              return Promise.resolve({
                name,
                latest: entry.latest,
                latestPublishedAt: "2026-10-01T00:00:00Z",
                hasProvenance: true,
                installScripts: [],
                maintainersChanged: false,
                ...(entry.peers ? { peers: entry.peers } : {}),
              });
            },
          },
          osvClient: OFFLINE_MOCKS.osvClient,
          eolClient: OFFLINE_MOCKS.eolClient,
        },
        now: FIXED_NOW,
      });

      const byName = new Map((plan.dependencyAudit ?? []).map((d) => [d.name, d]));
      expect(byName.get("react-dom")?.tier).toBe("pack-backed");
      expect(byName.get("lodash")?.tier).toBe("safe-minor");
      expect(byName.get("eslint")?.tier).toBe("major-gated");
      expect(byName.get("legacy-widget")?.tier).toBe("peer-conflict");

      // Unbacked major (eslint) must be gated out of steps when safeMajorsOnly=true
      expect(plan.steps.some((s) => s.dependencyChanges.some((d) => d.name === "eslint"))).toBe(
        false,
      );
      expect(plan.warnings.some((w) => w.includes("Gated unbacked major upgrade eslint"))).toBe(
        true,
      );

      const planMd = await readFile(join(dir, ".newleaf", "plan.md"), "utf8");
      expect(planMd).toContain("## Dependency Upgrade Audit");
      expect(planMd).toContain("`major-gated`");
      expect(planMd).toContain("`peer-conflict`");

      const term = renderPlanTerminal(plan);
      expect(term).toContain("Dependency Upgrade Audit:");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gates @types/express@5 major upgrade when express@4 is not upgrading to v5", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-types-companion-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "express-app",
          version: "1.0.0",
          dependencies: { express: "^4.17.1" },
          devDependencies: { "@types/express": "^4.17.21" },
        }),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": {
              dependencies: { express: "^4.17.1" },
              devDependencies: { "@types/express": "^4.17.21" },
            },
            "node_modules/express": { version: "4.17.1" },
            "node_modules/@types/express": { version: "4.17.21", dev: true },
          },
        }),
      );

      const plan = await runPlan({
        projectRoot: dir,
        all: true,
        safeMajorsOnly: true,
        packDirs: [PACKS_DIR],
        scanOptions: {
          registryClient: {
            getPackageSummary: (name) => {
              if (name === "express") {
                return Promise.resolve({
                  name,
                  latest: "4.21.2",
                  latestPublishedAt: "2026-10-01T00:00:00Z",
                  hasProvenance: true,
                  installScripts: [],
                  maintainersChanged: false,
                });
              }
              if (name === "@types/express") {
                return Promise.resolve({
                  name,
                  latest: "5.0.6",
                  latestPublishedAt: "2026-10-01T00:00:00Z",
                  hasProvenance: true,
                  installScripts: [],
                  maintainersChanged: false,
                });
              }
              return Promise.resolve(undefined);
            },
          },
          osvClient: OFFLINE_MOCKS.osvClient,
          eolClient: OFFLINE_MOCKS.eolClient,
        },
        now: FIXED_NOW,
      });

      const byName = new Map((plan.dependencyAudit ?? []).map((d) => [d.name, d]));
      expect(byName.get("@types/express")?.tier).toBe("peer-conflict");
      expect(byName.get("@types/express")?.reason).toContain("exceeds express@4.");
      expect(
        plan.steps.some((s) => s.dependencyChanges.some((d) => d.name === "@types/express")),
      ).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v68: emits ambient declare var for undeclared legacy JS identifiers like userCurrency without touching standard globals", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v68-undecl-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "CardForm.jsx"),
        [
          'import React from "react";',
          "export function CardForm() {",
          "  console.log(window.location.href);",
          "  return <div>{userCurrency.toLowerCase()}</div>;",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const cardTsx = await readFile(join(dir, "src", "CardForm.tsx"), "utf8");
      expect(cardTsx).toContain("declare var userCurrency: any;");
      expect(cardTsx).not.toContain("declare var console:");
      expect(cardTsx).not.toContain("declare var window:");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v69: suggests alternatives in dependencyAudit & plan.md and upgrades legacy eslint <8 in phase1", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v69-alt-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "v69-fixture",
            version: "1.0.0",
            dependencies: { react: "18.2.0", "react-dom": "18.2.0", moment: "2.29.4" },
            devDependencies: { eslint: "6.8.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "v69-fixture",
            lockfileVersion: 3,
            packages: {
              "": {
                name: "v69-fixture",
                version: "1.0.0",
                dependencies: { react: "18.2.0", "react-dom": "18.2.0", moment: "2.29.4" },
                devDependencies: { eslint: "6.8.0" },
              },
              "node_modules/react": { version: "18.2.0" },
              "node_modules/react-dom": { version: "18.2.0" },
              "node_modules/moment": { version: "2.29.4" },
              "node_modules/eslint": { version: "6.8.0", dev: true },
            },
          },
          null,
          2,
        ),
      );

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["nextjs"],
        all: true,
        safeMajorsOnly: true,
        packDirs: [PACKS_DIR],
        scanOptions: {
          registryClient: {
            getPackageSummary: (name) => {
              if (name === "moment") {
                return Promise.resolve({
                  name,
                  latest: "2.31.0",
                  latestPublishedAt: "2026-10-01T00:00:00Z",
                  hasProvenance: true,
                  installScripts: [],
                  maintainersChanged: true,
                });
              }
              if (name === "eslint") {
                return Promise.resolve({
                  name,
                  latest: "9.0.0",
                  latestPublishedAt: "2026-10-01T00:00:00Z",
                  hasProvenance: true,
                  installScripts: [],
                  maintainersChanged: false,
                });
              }
              return Promise.resolve(undefined);
            },
          },
          osvClient: OFFLINE_MOCKS.osvClient,
          eolClient: OFFLINE_MOCKS.eolClient,
        },
        now: FIXED_NOW,
      });

      const byName = new Map((plan.dependencyAudit ?? []).map((d) => [d.name, d]));
      expect(byName.get("moment")?.alternative).toContain("date-fns");
      expect(byName.get("eslint")?.alternative).toContain("eslint-config-next");

      const planMd = await readFile(join(dir, ".newleaf", "plan.md"), "utf8");
      expect(planMd).toContain("| Package | Current | Target | Tier | Reason | Alternative |");
      expect(planMd).toContain("date-fns");

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      const updatedPkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        devDependencies?: Record<string, string>;
      };
      expect(updatedPkg.devDependencies?.eslint).toBe("^8.57.1");
      expect(updatedPkg.devDependencies?.["eslint-config-next"]).toBe("^15.5.0");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v70: widens class State field types across initial this.state and this.setState() calls", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v70-state-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "DeleteAccount.jsx"),
        [
          'import React from "react";',
          "export class DeleteAccount extends React.Component {",
          "  constructor(props) {",
          "    super(props);",
          "    this.state = { error: false, password: '' };",
          "  }",
          "  submit() {",
          '    this.setState({ error: "Password Required" });',
          "  }",
          "  render() { return <div>{this.state.error}</div>; }",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const tsx = await readFile(join(dir, "src", "DeleteAccount.tsx"), "utf8");
      expect(tsx).toContain("error: boolean | string;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 2: detects transitive eslint@6.8.0 and legacy .eslintrc in Next.js planning", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m2-eslint-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "cra-transitive-eslint",
            version: "1.0.0",
            dependencies: { react: "^17.0.2", "react-dom": "^17.0.2", "react-scripts": "4.0.3" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "cra-transitive-eslint",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "": { dependencies: { react: "^17.0.2", "react-scripts": "4.0.3" } },
              "node_modules/eslint": { version: "6.8.0" },
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, ".eslintrc.json"), "{}\n");
      await writeFile(join(dir, "src", "index.js"), "console.log('hi');\n");

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: {
          offline: true,
          registryClient: { getPackageSummary: () => Promise.resolve(undefined) },
          osvClient: { queryBatch: () => Promise.resolve(new Map()) },
          eolClient: { getNodeCycles: () => Promise.resolve([]) },
        },
        writePlan: false,
      });

      const s1Deps = plan.steps[0]?.dependencyChanges ?? [];
      expect(s1Deps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "eslint", to: "^8.57.1", action: "add" }),
          expect.objectContaining({ name: "eslint-config-next", to: "^15.5.0", action: "add" }),
        ]),
      );
      expect(plan.dependencyAudit?.some((d) => d.name === "eslint" && d.current === "6.8.0")).toBe(
        true,
      );
      expect(plan.warnings.some((w) => w.includes(".eslintrc.json"))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Milestone 2: flags bidirectional ERESOLVE peer conflicts for legacy packages against target upgrades", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-m2-peer-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "legacy-peer-app",
            version: "1.0.0",
            dependencies: {
              react: "^17.0.2",
              "react-stripe-elements": "2.0.1",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "legacy-peer-app",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "": { dependencies: { react: "^17.0.2", "react-stripe-elements": "2.0.1" } },
              "node_modules/react": { version: "17.0.2" },
              "node_modules/react-stripe-elements": { version: "2.0.1" },
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, "src", "index.js"), "console.log('hi');\n");

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["react@19"],
        packDirs: [PACKS_DIR],
        scanOptions: {
          offline: true,
          registryClient: {
            getPackageSummary: (name) => {
              if (name === "react-stripe-elements") {
                return Promise.resolve({
                  name: "react-stripe-elements",
                  latest: "2.0.1",
                  peers: { react: "^16.0.0" },
                  hasProvenance: false,
                  installScripts: [],
                  maintainersChanged: false,
                });
              }
              if (name === "react") {
                return Promise.resolve({
                  name: "react",
                  latest: "19.0.0",
                  hasProvenance: false,
                  installScripts: [],
                  maintainersChanged: false,
                });
              }
              return Promise.resolve(undefined);
            },
          },
          osvClient: { queryBatch: () => Promise.resolve(new Map()) },
          eolClient: { getNodeCycles: () => Promise.resolve([]) },
        },
        writePlan: false,
      });

      expect(plan.warnings.some((w) => w.includes("react-stripe-elements@2.0.1"))).toBe(true);
      expect(
        plan.dependencyAudit?.some(
          (d) => d.name === "react-stripe-elements" && d.tier === "peer-conflict",
        ),
      ).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("v73: skips reserved keyword default in declare var and protects CJS modules required by prebuild scripts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-v73-default-prebuild-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "prebuild-test", scripts: { prebuild: "node genrateSitemap" } }),
      );
      await writeFile(join(dir, "genrateSitemap.js"), 'const cache = require("./getCache");\n');
      await writeFile(join(dir, "getCache.js"), "module.exports = { ok: true };\n");
      await writeFile(
        join(dir, "src", "LostConnectionModel.jsx"),
        'import { default as React } from "react";\nexport default function Lost() { return <div />; }\n',
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const lostTsx = await readFile(join(dir, "src", "LostConnectionModel.tsx"), "utf8");
      expect(lostTsx).not.toContain("declare var default");

      // getCache.js required by protected genrateSitemap.js must remain .js (not renamed to .ts)
      const cacheJs = await readFile(join(dir, "getCache.js"), "utf8");
      expect(cacheJs).toContain("module.exports");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("upgrades stale eslint-plugin-import@^2.31.0 in planner and phase1 when eslint-config-next is used", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-import-plugin-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "stale-import-plugin",
            version: "1.0.0",
            dependencies: { react: "^18.2.0", "react-dom": "^18.2.0" },
            devDependencies: { eslint: "^8.57.1", "eslint-config-next": "^15.5.0" },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "package-lock.json"),
        JSON.stringify(
          {
            name: "stale-import-plugin",
            version: "1.0.0",
            lockfileVersion: 3,
            packages: {
              "": { dependencies: { react: "^18.2.0" } },
              "node_modules/eslint-plugin-import": { version: "2.20.1" },
            },
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, "src", "index.js"), "console.log('hi');\n");

      const plan = await runPlan({
        projectRoot: dir,
        targets: ["nextjs"],
        packDirs: [PACKS_DIR],
        scanOptions: {
          offline: true,
          registryClient: { getPackageSummary: () => Promise.resolve(undefined) },
          osvClient: { queryBatch: () => Promise.resolve(new Map()) },
          eolClient: { getNodeCycles: () => Promise.resolve([]) },
        },
        writePlan: false,
      });

      const s1Deps = plan.steps[0]?.dependencyChanges ?? [];
      expect(s1Deps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "eslint-plugin-import",
            to: "^2.31.0",
            action: "add",
          }),
        ]),
      );

      expect((await runCommand("node", [phase1, dir], { cwd: dir })).exitCode).toBe(0);
      const updatedPkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        devDependencies?: Record<string, string>;
      };
      expect(updatedPkg.devDependencies?.["eslint-plugin-import"]).toBe("^2.31.0");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("normalizes lowercase HTML attributes on intrinsic JSX elements without touching custom components", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-html-jsx-attrs-"));
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "src", "About.jsx"),
        [
          'import React from "react";',
          "const CustomWidget = (props) => <div {...props} />;",
          "export default function About() {",
          "  const note = 'class=\"ignored\" srcset=\"ignored\"';",
          "  return (",
          '    <div class="box" tabindex="0">',
          '      <label for="email">Email</label>',
          '      <span contenteditable="false">{note}</span>',
          '      <img srcset="a.png 1x, b.png 2x" src="a.png" alt />',
          '      <a href target="_self">Retry</a>',
          '      <CustomWidget class="keep-prop" />',
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const tsx = await readFile(join(dir, "src", "About.tsx"), "utf8");
      expect(tsx).toContain('<div className="box" tabIndex={0}>');
      expect(tsx).toContain('<label htmlFor="email">Email</label>');
      expect(tsx).toContain('<span contentEditable="false">{note}</span>');
      expect(tsx).toContain('<img srcSet="a.png 1x, b.png 2x" src="a.png" alt="" />');
      expect(tsx).toContain('<a href="" target="_self">Retry</a>');
      expect(tsx).toContain('<CustomWidget class="keep-prop" />');
      expect(tsx).toContain(`const note = 'class="ignored" srcset="ignored"';`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("automates Stackby-derived TS/ESLint fixes in phase1 and phase2 (overrides, SVG/boolean props, useState, Promise, Tab.Pane, TS1117)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-stackby-auto-"));
    const phase1 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase1-foundation.mjs");
    const phase2 = join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs");
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify(
          {
            name: "stackby-auto",
            version: "1.0.0",
            dependencies: {
              react: "^18.2.0",
              "react-dom": "^18.2.0",
              "moment-duration-format": "^2.3.2",
              "semantic-ui-react": "^3.0.0-beta.2",
            },
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "src", "Widget.jsx"),
        [
          'import React, { useState } from "react";',
          'import { Tab } from "semantic-ui-react";',
          "export class LegacyBox extends React.Component {",
          "  componentWillReceiveProps(next) { return next; }",
          "  render() { return <Tab.Pane>Hi</Tab.Pane>; }",
          "}",
          "export default function Widget() {",
          "  const [items, setItems] = useState([]);",
          "  const [meta, setMeta] = useState({});",
          "  let opts = {};",
          "  const rows = [];",
          "  const emptyObjCheck = Object.keys(opts) == 0;",
          "  const diffMs = new Date(2026, 0, 2) - new Date(2026, 0, 1);",
          "  const arrOrEmpty = [1] || [];",
          "  const cfg = { color: 'red', size: 1, color: 'blue' };",
          "  const check = () => new Promise((resolve) => { resolve(); });",
          "  const go = () => { window.location = '/next'; };",
          "  return (",
          '    <div>',
          '      <svg viewbox="0 0 10 10" stroke-width="2" />',
          '      <video playsinline="" style />',
          "      <p>It's working</p>",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );

      const env = { ...process.env, NEWLEAF_TS: "1" };
      expect((await runCommand("node", [phase1, dir], { cwd: dir, env })).exitCode).toBe(0);
      expect((await runCommand("node", [phase2, dir], { cwd: dir, env })).exitCode).toBe(0);

      const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
        overrides?: Record<string, string>;
      };
      expect(pkg.overrides?.["@types/react"]).toBe("^18.3.12");

      const globalDts = await readFile(join(dir, "src", "types", "global.d.ts"), "utf8");
      expect(globalDts).toContain("getYear(): number;");
      expect(globalDts).toContain('declare module "moment"');
      expect(globalDts).toContain('declare module "react"');

      const tsx = await readFile(join(dir, "src", "Widget.tsx"), "utf8");
      expect(tsx).toContain("UNSAFE_componentWillReceiveProps(");
      expect(tsx).toContain("const TabPane = (Tab as any).Pane;");
      expect(tsx).toContain("<TabPane>Hi</TabPane>");
      expect(tsx).toContain("useState<any[]>([])");
      expect(tsx).toContain("useState<Record<string, any>>({})");
      expect(tsx).toContain("let opts: Record<string, any> = {};");
      expect(tsx).toContain("const rows: any[] = [];");
      expect(tsx).toContain("Object.keys(opts).length === 0");
      expect(tsx).toContain("+new Date(2026, 0, 2) - +new Date(2026, 0, 1)");
      expect(tsx).toContain("const arrOrEmpty = [1];");
      expect(tsx).toContain("new Promise<any | void>");
      expect(tsx).toContain("resolve(undefined)");
      expect(tsx).toContain("window.location.href = '/next'");
      expect(tsx).not.toContain("color: 'red'");
      expect(tsx).toContain("color: 'blue'");
      expect(tsx).toContain('viewBox="0 0 10 10" strokeWidth="2"');
      expect(tsx).toContain("<video playsInline={true}  />");
      expect(tsx).toContain("<p>It&apos;s working</p>");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("resolves version-upgrade packs directly by pack ID (e.g. next-14-to-15) even without a lockfile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-pack-id-"));
    try {
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "next-14-app",
          version: "1.0.0",
          dependencies: { next: "^14.2.0" },
        }),
      );
      const plan = await runPlan({
        projectRoot: dir,
        targets: ["next-14-to-15"],
        packDirs: [PACKS_DIR],
        scanOptions: OFFLINE_MOCKS,
      });
      expect(plan.steps).toHaveLength(1);
      expect(plan.steps[0]?.packId).toBe("next-14-to-15");
      expect(plan.steps[0]?.transforms.map((t) => t.id)).toContain("async-request-apis");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rewrites NavLink end prop and className={({ isActive }) => ...} callback for next/link", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-navlink-cb-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "navlink-cb", version: "1.0.0", dependencies: { react: "^18.2.0" } }),
      );
      await writeFile(
        join(dir, "src", "Sidebar.tsx"),
        [
          'import { NavLink } from "react-router-dom";',
          "export function Sidebar() {",
          '  return <NavLink end to="/dash" className={({ isActive }) => "nav " + (isActive ? "on" : "off")}>Dash</NavLink>;',
          "}",
        ].join("\n"),
      );
      const res = await runCommand(
        "node",
        [join(PACKS_DIR, "react-to-nextjs", "transforms", "phase3-routes-and-nav.mjs"), dir],
        { cwd: dir },
      );
      expect(res.exitCode).toBe(0);
      const after = await readFile(join(dir, "src", "Sidebar.tsx"), "utf8");
      expect(after).toContain('import Link from "next/link";');
      expect(after).toContain('href="/dash"');
      expect(after).not.toMatch(/\bend\b/);
      expect(after).not.toContain("({ isActive }) =>");
      expect(after).toContain("const isActive = false;");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("annotates untyped React.forwardRef calls with <any, any> in --ts mode", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-forwardref-ts-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name: "fwd-ref", version: "1.0.0", dependencies: { react: "^19.0.0" } }),
      );
      await writeFile(
        join(dir, "src", "Popover.jsx"),
        [
          'import * as React from "react";',
          'export const PopoverContent = React.forwardRef(({ className, align = "center", ...props }, ref) => (',
          '  <div ref={ref} data-align={align} className={className} {...props} />',
          "));",
        ].join("\n"),
      );
      const res = await runCommand(
        "node",
        [join(PACKS_DIR, "react-to-nextjs", "transforms", "phase2-client-and-env.mjs"), dir],
        { cwd: dir, env: { ...process.env, NEWLEAF_TS: "1" } },
      );
      expect(res.exitCode).toBe(0);
      const after = await readFile(join(dir, "src", "Popover.tsx"), "utf8");
      expect(after).toContain("React.forwardRef<any, any>(");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
