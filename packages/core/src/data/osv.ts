import { z } from "zod";
import type { Severity } from "../types.js";
import type { DiskCache } from "./cache.js";

export const OsvVulnerabilitySchema = z.object({
  id: z.string(),
  summary: z.string().optional(),
  severity: SeveritySchemaFallback(),
  references: z.array(z.string()),
});

function SeveritySchemaFallback() {
  return z.enum(["critical", "high", "medium", "low", "info"]);
}

export type OsvVulnerability = z.infer<typeof OsvVulnerabilitySchema>;

const OsvBatchResponseSchema = z.object({
  results: z.array(
    z.object({
      vulns: z
        .array(
          z
            .object({
              id: z.string(),
              summary: z.string().optional(),
              database_specific: z
                .object({
                  severity: z.string().optional(),
                })
                .passthrough()
                .optional(),
              references: z.array(z.object({ url: z.string() }).passthrough()).optional(),
            })
            .passthrough(),
        )
        .optional(),
    }),
  ),
});

export interface OsvQuery {
  name: string;
  version: string;
}

export interface OsvClient {
  queryBatch(queries: OsvQuery[]): Promise<Map<string, OsvVulnerability[]>>;
}

function mapOsvSeverity(raw?: string): Severity {
  const normalized = raw?.toLowerCase();
  if (normalized === "critical") return "critical";
  if (normalized === "high") return "high";
  if (normalized === "moderate" || normalized === "medium") return "medium";
  if (normalized === "low") return "low";
  return "high";
}

const OSV_TTL_MS = 12 * 60 * 60 * 1000;

export class HttpOsvClient implements OsvClient {
  private readonly cache: DiskCache | undefined;
  private readonly endpoint: string;
  private readonly offline: boolean;

  constructor(options: { cache?: DiskCache; endpoint?: string; offline?: boolean } = {}) {
    this.cache = options.cache;
    this.endpoint = options.endpoint ?? "https://api.osv.dev/v1/querybatch";
    this.offline = options.offline ?? false;
  }

  public async queryBatch(queries: OsvQuery[]): Promise<Map<string, OsvVulnerability[]>> {
    const resultMap = new Map<string, OsvVulnerability[]>();
    if (queries.length === 0) {
      return resultMap;
    }

    const uncached: OsvQuery[] = [];
    for (const q of queries) {
      const key = `${q.name}@${q.version}`;
      const cached = await this.cache?.get("osv", key, z.array(OsvVulnerabilitySchema));
      if (cached?.isFresh || (this.offline && cached)) {
        resultMap.set(key, cached.data);
      } else {
        uncached.push(q);
      }
    }

    if (uncached.length === 0 || this.offline) {
      return resultMap;
    }

    try {
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          queries: uncached.map((q) => ({
            package: { ecosystem: "npm", name: q.name },
            version: q.version,
          })),
        }),
      });

      if (!response.ok) {
        return resultMap;
      }

      const rawJson: unknown = await response.json();
      const parsed = OsvBatchResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return resultMap;
      }

      for (let i = 0; i < uncached.length; i += 1) {
        const query = uncached[i];
        if (!query) continue;
        const key = `${query.name}@${query.version}`;
        const rawVulns = parsed.data.results[i]?.vulns ?? [];
        const mapped: OsvVulnerability[] = rawVulns.map((v) => ({
          id: v.id,
          ...(v.summary !== undefined ? { summary: v.summary } : {}),
          severity: mapOsvSeverity(v.database_specific?.severity),
          references: (v.references ?? []).map((r) => r.url),
        }));
        resultMap.set(key, mapped);
        await this.cache?.set("osv", key, mapped, OSV_TTL_MS);
      }
    } catch {
      // Degrade gracefully when offline or network errors occur
    }

    return resultMap;
  }
}
