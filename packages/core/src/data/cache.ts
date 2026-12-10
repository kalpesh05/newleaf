import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { z } from "zod";

const CacheEnvelopeSchema = z.object({
  fetchedAt: z.string(),
  ttlMs: z.number().nonnegative(),
  etag: z.string().optional(),
  data: z.unknown(),
});

export interface DiskCacheEntry<T> {
  fetchedAt: string;
  ttlMs: number;
  etag?: string;
  data: T;
  isFresh: boolean;
}

export class DiskCache {
  private readonly cacheRoot: string;

  constructor(projectRoot: string) {
    this.cacheRoot = join(projectRoot, ".newleaf", "cache");
  }

  private getPath(namespace: string, key: string): string {
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 24);
    const safePrefix = key.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 40);
    return join(this.cacheRoot, namespace, `${safePrefix}-${hash}.json`);
  }

  public async get<T>(
    namespace: string,
    key: string,
    schema: z.ZodType<T>,
  ): Promise<DiskCacheEntry<T> | undefined> {
    const filePath = this.getPath(namespace, key);
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch {
      return undefined;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      return undefined;
    }

    const envelope = CacheEnvelopeSchema.safeParse(parsedJson);
    if (!envelope.success) {
      return undefined;
    }

    const validatedData = schema.safeParse(envelope.data.data);
    if (!validatedData.success) {
      return undefined;
    }

    const ageMs = Date.now() - Date.parse(envelope.data.fetchedAt);
    const isFresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= envelope.data.ttlMs;

    return {
      fetchedAt: envelope.data.fetchedAt,
      ttlMs: envelope.data.ttlMs,
      ...(envelope.data.etag !== undefined ? { etag: envelope.data.etag } : {}),
      data: validatedData.data,
      isFresh,
    };
  }

  public async set(
    namespace: string,
    key: string,
    data: unknown,
    ttlMs: number,
    etag?: string,
  ): Promise<void> {
    const filePath = this.getPath(namespace, key);
    await mkdir(dirname(filePath), { recursive: true });
    const payload = {
      fetchedAt: new Date().toISOString(),
      ttlMs,
      ...(etag !== undefined ? { etag } : {}),
      data,
    };
    await writeFile(filePath, JSON.stringify(payload), "utf8");
  }
}
