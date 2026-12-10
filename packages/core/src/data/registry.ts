import { z } from "zod";
import type { DiskCache } from "./cache.js";

export const RegistryVersionMetaSchema = z
  .object({
    version: z.string().optional(),
    deprecated: z.string().optional(),
    engines: z.record(z.string()).optional(),
    peerDependencies: z.record(z.string()).optional(),
    scripts: z.record(z.string()).optional(),
    maintainers: z.array(z.object({ name: z.string().optional() }).passthrough()).optional(),
    dist: z
      .object({
        attestations: z.unknown().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const RegistryPackageResponseSchema = z
  .object({
    name: z.string(),
    "dist-tags": z.record(z.string()).optional(),
    time: z.record(z.string()).optional(),
    versions: z.record(RegistryVersionMetaSchema).optional(),
  })
  .passthrough();

export const RegistryPackageSummarySchema = z.object({
  name: z.string(),
  latest: z.string(),
  deprecated: z.string().optional(),
  lastPublish: z.string().optional(),
  latestPublishedAt: z.string().optional(),
  engines: z.string().optional(),
  peers: z.record(z.string()).optional(),
  hasProvenance: z.boolean(),
  installScripts: z.array(z.string()),
  maintainersChanged: z.boolean(),
});

export type RegistryPackageSummary = z.infer<typeof RegistryPackageSummarySchema>;

export interface RegistryClient {
  getPackageSummary(
    name: string,
    currentVersion?: string,
  ): Promise<RegistryPackageSummary | undefined>;
}

const REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;

export class HttpRegistryClient implements RegistryClient {
  private readonly cache: DiskCache | undefined;
  private readonly baseUrl: string;
  private readonly offline: boolean;

  constructor(options: { cache?: DiskCache; baseUrl?: string; offline?: boolean } = {}) {
    this.cache = options.cache;
    this.baseUrl = options.baseUrl ?? "https://registry.npmjs.org";
    this.offline = options.offline ?? false;
  }

  public async getPackageSummary(
    name: string,
    currentVersion?: string,
  ): Promise<RegistryPackageSummary | undefined> {
    const cached = await this.cache?.get("registry", name, RegistryPackageSummarySchema);
    if (cached?.isFresh || this.offline) {
      return cached?.data;
    }

    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (cached?.etag) {
      headers["if-none-match"] = cached.etag;
    }

    try {
      const encoded = name.startsWith("@")
        ? `@${encodeURIComponent(name.slice(1))}`
        : encodeURIComponent(name);
      const response = await fetch(`${this.baseUrl}/${encoded}`, { headers });
      if (response.status === 304 && cached) {
        await this.cache?.set("registry", name, cached.data, REGISTRY_TTL_MS, cached.etag);
        return cached.data;
      }
      if (!response.ok) {
        return cached?.data;
      }

      const rawJson: unknown = await response.json();
      const parsed = RegistryPackageResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return cached?.data;
      }

      const data = parsed.data;
      const latest = data["dist-tags"]?.latest ?? currentVersion ?? "0.0.0";
      const latestMeta = data.versions?.[latest];
      const currentMeta = currentVersion ? data.versions?.[currentVersion] : undefined;

      const installScripts = Object.keys(latestMeta?.scripts ?? {}).filter(
        (s) => s === "preinstall" || s === "install" || s === "postinstall",
      );

      const latestMaintainers = new Set(
        (latestMeta?.maintainers ?? []).map((m) => m.name).filter((n): n is string => Boolean(n)),
      );
      const currentMaintainers = new Set(
        (currentMeta?.maintainers ?? []).map((m) => m.name).filter((n): n is string => Boolean(n)),
      );
      const maintainersChanged =
        currentMaintainers.size > 0 &&
        latestMaintainers.size > 0 &&
        [...latestMaintainers].some((m) => !currentMaintainers.has(m));

      const summary: RegistryPackageSummary = {
        name: data.name,
        latest,
        ...(latestMeta?.deprecated !== undefined ? { deprecated: latestMeta.deprecated } : {}),
        ...(data.time?.modified !== undefined ? { lastPublish: data.time.modified } : {}),
        ...(data.time?.[latest] !== undefined ? { latestPublishedAt: data.time[latest] } : {}),
        ...(latestMeta?.engines?.node !== undefined ? { engines: latestMeta.engines.node } : {}),
        ...(latestMeta?.peerDependencies !== undefined
          ? { peers: latestMeta.peerDependencies }
          : {}),
        hasProvenance: Boolean(latestMeta?.dist?.attestations),
        installScripts,
        maintainersChanged,
      };

      const etag = response.headers.get("etag") ?? undefined;
      await this.cache?.set("registry", name, summary, REGISTRY_TTL_MS, etag);
      return summary;
    } catch {
      return cached?.data;
    }
  }
}
