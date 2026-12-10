import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NewLeafError, loadConfig, validateConfig } from "../src/index.js";

describe("config validation", () => {
  it("applies defaults for an empty config object", () => {
    const config = validateConfig({});
    expect(config.policy.minReleaseAgeDays).toBe(7);
    expect(config.policy.allowYoungIfSecurityFix).toBe(true);
    expect(config.policy.requireProvenance).toBe(false);
    expect(config.install.ignoreScripts).toBe(false);
    expect(config.repair.enabled).toBe(false);
    expect(config.repair.maxAttempts).toBe(5);
    expect(config.repair.maxFiles).toBe(8);
    expect(config.repair.maxChangedLines).toBe(150);
    expect(config.packs.extra).toEqual([]);
  });

  it("rejects unknown keys and invalid values with E_CONFIG_INVALID", () => {
    expect(() => validateConfig({ unknownKey: true })).toThrowError(NewLeafError);
    try {
      validateConfig({ policy: { minReleaseAgeDays: -1 } });
    } catch (error) {
      expect(error).toBeInstanceOf(NewLeafError);
      expect((error as NewLeafError).code).toBe("E_CONFIG_INVALID");
    }
  });

  it("loads defaults when newleaf.config.json does not exist", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-cfg-"));
    try {
      const config = await loadConfig(dir);
      expect(config.policy.minReleaseAgeDays).toBe(7);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("loads and validates a valid newleaf.config.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-cfg-"));
    try {
      await writeFile(
        join(dir, "newleaf.config.json"),
        JSON.stringify({
          policy: { minReleaseAgeDays: 14 },
          repair: { enabled: true, maxAttempts: 3 },
        }),
      );
      const config = await loadConfig(dir);
      expect(config.policy.minReleaseAgeDays).toBe(14);
      expect(config.repair.enabled).toBe(true);
      expect(config.repair.maxAttempts).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
