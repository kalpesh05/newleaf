import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createNewLeafMcpServer, executeApplyStepTool } from "../src/index.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../../../fixtures");

describe("newleaf mcp server", () => {
  it("creates an MCP server instance", () => {
    const server = createNewLeafMcpServer();
    expect(server).toBeDefined();
  });

  it("rejects apply_step without confirm: true", async () => {
    await expect(
      executeApplyStepTool({
        projectRoot: resolve(FIXTURES_DIR, "express-old-node"),
        stepId: "s1",
      }),
    ).rejects.toMatchObject({
      name: "NewLeafError",
      code: "E_CONFIG_INVALID",
    });
  });
});
