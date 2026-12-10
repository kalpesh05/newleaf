import { z } from "zod";
import type { DiskCache } from "./cache.js";

export const NodeCycleSchema = z
  .object({
    cycle: z.string(),
    eol: z.union([z.string(), z.boolean()]),
    lts: z.union([z.string(), z.boolean()]).optional(),
    latest: z.string().optional(),
  })
  .passthrough();

export type NodeCycle = z.infer<typeof NodeCycleSchema>;

export interface EndOfLifeClient {
  getNodeCycles(): Promise<NodeCycle[]>;
}

const EOL_TTL_MS = 24 * 60 * 60 * 1000;

export class HttpEndOfLifeClient implements EndOfLifeClient {
  private readonly cache: DiskCache | undefined;
  private readonly endpoint: string;
  private readonly offline: boolean;

  constructor(options: { cache?: DiskCache; endpoint?: string; offline?: boolean } = {}) {
    this.cache = options.cache;
    this.endpoint = options.endpoint ?? "https://endoflife.date/api/nodejs.json";
    this.offline = options.offline ?? false;
  }

  public async getNodeCycles(): Promise<NodeCycle[]> {
    const cached = await this.cache?.get("eol", "nodejs", z.array(NodeCycleSchema));
    if (cached?.isFresh || (this.offline && cached)) {
      return cached.data;
    }

    if (this.offline) {
      return [];
    }

    try {
      const response = await fetch(this.endpoint, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        return cached?.data ?? [];
      }
      const rawJson: unknown = await response.json();
      const parsed = z.array(NodeCycleSchema).safeParse(rawJson);
      if (!parsed.success) {
        return cached?.data ?? [];
      }
      await this.cache?.set("eol", "nodejs", parsed.data, EOL_TTL_MS);
      return parsed.data;
    } catch {
      return cached?.data ?? [];
    }
  }
}
