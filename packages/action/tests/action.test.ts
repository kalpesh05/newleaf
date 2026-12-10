import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runAction } from "../src/index.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

describe("newleaf github action", () => {
  it("runs scan mode offline and produces grade and markdown report", async () => {
    const output = await runAction({
      mode: "scan",
      directory: resolve(FIXTURES_DIR, "native-module-app"),
      targets: [],
      offline: true,
    });

    expect(output.grade).toBe("C");
    expect(output.reportMarkdown).toContain("# NewLeaf Scan & Security Audit Report");
    expect(output.reportMarkdown).toContain("sharp");
  });
});
