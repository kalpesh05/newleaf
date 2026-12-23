import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FakeLlmProvider,
  createLlmProvider,
  listNestModules,
  portAllNestModules,
  portNestModule,
  validateConfig,
} from "../src/index.js";

async function createSampleNestWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "newleaf-port-module-"));
  await mkdir(join(dir, "v1", "controllers"), { recursive: true });
  await mkdir(join(dir, "src", "nest", "modules", "tables", "dto"), { recursive: true });
  await mkdir(join(dir, "src", "nest", "common", "database"), { recursive: true });

  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "sample-nest", version: "1.0.0", scripts: {} }, null, 2),
    "utf8",
  );
  await writeFile(
    join(dir, "v1", "controllers", "tableController.js"),
    `exports.listTables = async (req, res) => { return res.json([{ id: 1 }]); };\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "v1", "app.js"),
    `const tableController = require("./controllers/tableController");\nconst routes = [["/api/v1/tables", tableController.listTables]];\nmodule.exports = routes;\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "src", "nest", "common", "database", "database.module.ts"),
    `export const KNEX_CONNECTION = "KNEX_CONNECTION";\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "src", "nest", "modules", "tables", "dto", "tables.dto.ts"),
    `import { Allow } from "class-validator";\nexport class TablesPayloadDto {\n  @Allow()\n  payload?: Record<string, unknown>;\n}\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "src", "nest", "modules", "tables", "tables.service.ts"),
    `import { Injectable } from "@nestjs/common";\n@Injectable()\nexport class TablesService {\n  getApiV1Tables() {\n    // TODO: port handler from v1/app.js (GET /api/v1/tables -> tableController.listTables)\n    return { migratedFrom: "v1/app.js", route: "/api/v1/tables" };\n  }\n}\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "src", "nest", "modules", "tables", "tables.controller.ts"),
    `import { Controller } from "@nestjs/common";\nimport { TablesService } from "./tables.service";\n@Controller()\nexport class TablesController {\n  constructor(private readonly tablesService: TablesService) {}\n  // Handled by mounted legacy Express router until ported:\n  // @Get("api/v1/tables")\n  // getApiV1Tables() { return this.tablesService.getApiV1Tables(); }\n}\n`,
    "utf8",
  );
  await writeFile(
    join(dir, "src", "nest", "modules", "tables", "tables.module.ts"),
    `import { Module } from "@nestjs/common";\nimport { TablesController } from "./tables.controller";\nimport { TablesService } from "./tables.service";\n@Module({ controllers: [TablesController], providers: [TablesService] })\nexport class TablesModule {}\n`,
    "utf8",
  );
  return dir;
}

describe("portNestModule", () => {
  it("lists scaffolded NestJS modules and ports a module with FakeLlmProvider + HTTP replay", async () => {
    const dir = await createSampleNestWorkspace();
    try {
      const modules = await listNestModules(dir);
      expect(modules).toEqual(["tables"]);

      await writeFile(
        join(dir, "exchanges.json"),
        JSON.stringify([
          {
            id: "list-tables",
            method: "GET",
            path: "/api/v1/tables",
            expectedStatus: 200,
            expectedBody: JSON.stringify([{ id: 1 }]),
          },
        ]),
        "utf8",
      );

      const llm = new FakeLlmProvider([
        JSON.stringify({
          service:
            'import { Inject, Injectable, Optional } from "@nestjs/common";\nimport { KNEX_CONNECTION } from "../../common/database/database.module";\n@Injectable()\nexport class TablesService {\n  constructor(@Optional() @Inject(KNEX_CONNECTION) private readonly knex?: unknown) {}\n  getApiV1Tables() { return [{ id: 1 }]; }\n}\n',
          controller:
            'import { Controller, Get } from "@nestjs/common";\nimport { TablesService } from "./tables.service";\n@Controller()\nexport class TablesController {\n  constructor(private readonly tablesService: TablesService) {}\n  @Get("api/v1/tables")\n  getApiV1Tables() { return this.tablesService.getApiV1Tables(); }\n}\n',
          summary: "Ported listTables with KNEX_CONNECTION DI",
        }),
      ]);

      const mockFetch: typeof fetch = () =>
        Promise.resolve(
          new Response(JSON.stringify([{ id: 1 }]), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );

      const res = await portNestModule({
        projectRoot: dir,
        moduleSlug: "tables",
        llm,
        skipVerify: true,
        replayBaseUrl: "http://127.0.0.1:3000",
        exchangesFile: "exchanges.json",
        fetchFn: mockFetch,
      });

      expect(res.verified).toBe(true);
      expect(res.referencedLegacyFiles).toContain("v1/app.js");
      expect(res.referencedLegacyFiles).toContain("v1/controllers/tableController.js");
      expect(res.updatedFiles).toEqual([
        "src/nest/modules/tables/tables.service.ts",
        "src/nest/modules/tables/tables.controller.ts",
      ]);
      expect(res.replayResult?.status).toBe("pass");
      expect(res.tokenUsage).toEqual({
        provider: "fake",
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
      });

      const updatedSvc = await readFile(
        join(dir, "src", "nest", "modules", "tables", "tables.service.ts"),
        "utf8",
      );
      expect(updatedSvc).toContain("KNEX_CONNECTION");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("supports dryRun without modifying files and rejects unknown module slugs or invalid LLM JSON", async () => {
    const dir = await createSampleNestWorkspace();
    try {
      const dryRes = await portNestModule({
        projectRoot: dir,
        moduleSlug: "tables",
        dryRun: true,
        llm: new FakeLlmProvider([JSON.stringify({ summary: "Preview only" })]),
      });
      expect(dryRes.dryRun).toBe(true);
      expect(dryRes.updatedFiles).toEqual([]);

      await expect(
        portNestModule({
          projectRoot: dir,
          moduleSlug: "does-not-exist",
          llm: new FakeLlmProvider(["{}"]),
        }),
      ).rejects.toThrow(/not found/i);

      await expect(
        portNestModule({
          projectRoot: dir,
          moduleSlug: "tables",
          llm: new FakeLlmProvider(["not valid json"]),
        }),
      ).rejects.toThrow(/not valid JSON/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ports all modules sequentially with progress events via portAllNestModules", async () => {
    const dir = await createSampleNestWorkspace();
    try {
      await mkdir(join(dir, "src", "nest", "modules", "orders", "dto"), { recursive: true });
      await writeFile(
        join(dir, "src", "nest", "modules", "orders", "orders.service.ts"),
        `import { Injectable } from "@nestjs/common";\n@Injectable()\nexport class OrdersService { getOrders() { return []; } }\n`,
        "utf8",
      );
      await writeFile(
        join(dir, "src", "nest", "modules", "orders", "orders.controller.ts"),
        `import { Controller } from "@nestjs/common";\n@Controller("orders")\nexport class OrdersController {}\n`,
        "utf8",
      );
      await writeFile(
        join(dir, "src", "nest", "modules", "orders", "dto", "orders.dto.ts"),
        `export class OrdersPayloadDto {}\n`,
        "utf8",
      );
      await writeFile(
        join(dir, "src", "nest", "modules", "orders", "orders.module.ts"),
        `import { Module } from "@nestjs/common";\n@Module({})\nexport class OrdersModule {}\n`,
        "utf8",
      );

      const events: string[] = [];
      const batch = await portAllNestModules({
        projectRoot: dir,
        skipVerify: true,
        llm: new FakeLlmProvider([
          JSON.stringify({ summary: "Ported orders" }),
          JSON.stringify({ summary: "Ported tables" }),
        ]),
        onProgress: (ev) => {
          events.push(`${String(ev.index)}/${String(ev.total)}:${ev.moduleSlug}:${ev.phase}`);
        },
      });

      expect(batch.total).toBe(2);
      expect(batch.succeeded).toBe(2);
      expect(batch.failed).toBe(0);
      expect(batch.tokenUsage).toEqual({
        provider: "fake",
        inputTokens: 200,
        outputTokens: 100,
        totalTokens: 300,
      });
      expect(events).toEqual([
        "1/2:orders:start",
        "1/2:orders:done",
        "2/2:tables:start",
        "2/2:tables:done",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("auto-detects GEMINI_API_KEY, GOOGLE_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, OPENAI_API_KEY, and ANTHROPIC_API_KEY", () => {
    const keys = [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "OPENROUTER_API_KEY",
      "GROQ_API_KEY",
    ] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

    const clearAll = () => {
      for (const k of keys) Reflect.deleteProperty(process.env, k);
    };

    try {
      clearAll();
      const emptyCfg = validateConfig({});
      expect(() => createLlmProvider(emptyCfg)).toThrow(/No LLM provider configured/i);

      clearAll();
      process.env.GEMINI_API_KEY = "test-gemini";
      expect(createLlmProvider(emptyCfg).name).toBe("gemini");

      clearAll();
      process.env.GOOGLE_API_KEY = "test-google";
      expect(createLlmProvider(emptyCfg).name).toBe("gemini");

      clearAll();
      process.env.OPENROUTER_API_KEY = "test-openrouter";
      expect(createLlmProvider(emptyCfg).name).toBe("openrouter");

      clearAll();
      process.env.GROQ_API_KEY = "test-groq";
      expect(createLlmProvider(emptyCfg).name).toBe("groq");

      clearAll();
      process.env.OPENAI_API_KEY = "test-openai";
      expect(createLlmProvider(emptyCfg).name).toBe("openai");

      clearAll();
      process.env.ANTHROPIC_API_KEY = "test-anthropic";
      expect(createLlmProvider(emptyCfg).name).toBe("anthropic");

      const explicitGeminiCfg = validateConfig({
        llm: {
          provider: "gemini",
          model: "gemini-2.5-pro",
          apiKeyEnv: "GEMINI_API_KEY",
        },
      });
      expect(createLlmProvider(explicitGeminiCfg).name).toBe("gemini");
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) {
          Reflect.deleteProperty(process.env, k);
        } else {
          process.env[k] = saved[k];
        }
      }
    }
  });
});
