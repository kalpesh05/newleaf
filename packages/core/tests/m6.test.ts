import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  replayHttpExchanges,
  runPackTest,
  runPlan,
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

describe("M6 migration packs and HTTP replay verifier", () => {
  it("plans express-to-nestjs, express-js-to-ts, react-csr-to-ssr, and react-to-nextjs migrations", async () => {
    const expressNestPlan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      targets: ["express-to-nestjs", "express-js-to-ts"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
    });

    expect(expressNestPlan.steps.map((s) => s.packId)).toEqual([
      "express-to-nestjs",
      "express-js-to-ts",
    ]);

    const chainedTsNestPlan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "express-old-node"),
      targets: ["express-to-nestjs"],
      ts: true,
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
    });

    expect(chainedTsNestPlan.steps.map((s) => s.packId)).toEqual([
      "express-js-to-ts",
      "express-to-nestjs",
    ]);
    expect(chainedTsNestPlan.steps[1]?.dependsOn).toEqual([chainedTsNestPlan.steps[0]?.id]);

    const reactPlan = await runPlan({
      projectRoot: join(FIXTURES_DIR, "react-17-app"),
      targets: ["react-csr-to-ssr", "react-to-nextjs"],
      packDirs: [PACKS_DIR],
      scanOptions: OFFLINE_MOCKS,
      writePlan: false,
    });

    expect(reactPlan.steps.map((s) => s.packId)).toEqual([
      "react-csr-to-ssr",
      "react-to-nextjs:foundation",
      "react-to-nextjs:client-and-env",
      "react-to-nextjs:routes-and-nav",
      "react-to-nextjs:optimize-and-parity",
    ]);
  });

  it("passes runPackTest with idempotency for all M6 migration packs", async () => {
    for (const packId of ["express-to-nestjs", "react-csr-to-ssr", "react-to-nextjs"]) {
      const res = await runPackTest(join(PACKS_DIR, packId));
      expect(res.passed).toBe(true);
      expect(res.idempotent).toBe(true);
    }
  });

  it("replays recorded HTTP exchanges and detects status/body mismatches offline", async () => {
    const mockFetch: typeof fetch = (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/health")) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, ts: "now" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    };

    const passRes = await replayHttpExchanges({
      baseUrl: "http://localhost:3000",
      exchanges: [
        {
          id: "health",
          method: "GET",
          path: "/health",
          expectedStatus: 200,
          expectedBody: JSON.stringify({ ok: true, ts: "earlier" }),
          ignoreJsonFields: ["ts"],
        },
      ],
      fetchFn: mockFetch,
    });
    expect(passRes.status).toBe("pass");

    const failRes = await replayHttpExchanges({
      baseUrl: "http://localhost:3000",
      exchanges: [
        {
          id: "missing",
          method: "GET",
          path: "/users",
          expectedStatus: 200,
          expectedBody: JSON.stringify({ users: [] }),
        },
      ],
      fetchFn: mockFetch,
    });
    expect(failRes.status).toBe("fail");
    expect(failRes.failures.length).toBeGreaterThanOrEqual(2);
  });
});
