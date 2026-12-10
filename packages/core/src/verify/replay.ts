import { z } from "zod";
import type { VerifyFailure, VerifyResult } from "../types.js";

export const HttpRecordedExchangeSchema = z.object({
  id: z.string().min(1),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]),
  path: z.string().startsWith("/"),
  requestHeaders: z.record(z.string()).optional(),
  requestBody: z.string().optional(),
  expectedStatus: z.number().int(),
  expectedHeaders: z.record(z.string()).optional(),
  expectedBody: z.string().optional(),
  ignoreJsonFields: z.array(z.string()).optional(),
});

export type HttpRecordedExchange = z.infer<typeof HttpRecordedExchangeSchema>;

function normalizeJsonValue(value: unknown, ignoreFields: Set<string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeJsonValue(item, ignoreFields));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (ignoreFields.has(k)) continue;
      out[k] = normalizeJsonValue(v, ignoreFields);
    }
    return out;
  }
  return value;
}

function bodiesMatch(
  expected: string,
  actual: string,
  ignoreFields: Set<string>,
): { match: boolean; reason?: string } {
  try {
    const expJson = normalizeJsonValue(JSON.parse(expected) as unknown, ignoreFields);
    const actJson = normalizeJsonValue(JSON.parse(actual) as unknown, ignoreFields);
    const expStr = JSON.stringify(expJson);
    const actStr = JSON.stringify(actJson);
    return expStr === actStr
      ? { match: true }
      : { match: false, reason: `JSON body mismatch: expected ${expStr}, got ${actStr}` };
  } catch {
    return expected.trim() === actual.trim()
      ? { match: true }
      : { match: false, reason: "Text body mismatch" };
  }
}

export async function replayHttpExchanges(options: {
  baseUrl: string;
  exchanges: HttpRecordedExchange[];
  fetchFn?: typeof fetch;
  logPath?: string;
}): Promise<VerifyResult> {
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const started = Date.now();
  const failures: VerifyFailure[] = [];
  const base = options.baseUrl.replace(/\/$/, "");

  for (const rawEx of options.exchanges) {
    const ex = HttpRecordedExchangeSchema.parse(rawEx);
    const url = `${base}${ex.path}`;

    try {
      const response = await fetchImpl(url, {
        method: ex.method,
        ...(ex.requestHeaders !== undefined ? { headers: ex.requestHeaders } : {}),
        ...(ex.requestBody !== undefined ? { body: ex.requestBody } : {}),
      });

      if (response.status !== ex.expectedStatus) {
        failures.push({
          message: `[${ex.id}] ${ex.method} ${ex.path}: expected status ${String(ex.expectedStatus)}, got ${String(response.status)}`,
        });
      }

      if (ex.expectedHeaders) {
        for (const [headerName, expectedVal] of Object.entries(ex.expectedHeaders)) {
          const actualVal = response.headers.get(headerName);
          if (actualVal !== expectedVal) {
            failures.push({
              message: `[${ex.id}] ${ex.method} ${ex.path}: header "${headerName}" expected "${expectedVal}", got "${actualVal ?? ""}"`,
            });
          }
        }
      }

      if (ex.expectedBody !== undefined) {
        const actualBody = await response.text();
        const cmp = bodiesMatch(ex.expectedBody, actualBody, new Set(ex.ignoreJsonFields ?? []));
        if (!cmp.match) {
          failures.push({
            message: `[${ex.id}] ${ex.method} ${ex.path}: ${cmp.reason ?? "Body mismatch"}`,
          });
        }
      }
    } catch (error) {
      failures.push({
        message: `[${ex.id}] ${ex.method} ${ex.path}: request error (${error instanceof Error ? error.message : String(error)})`,
      });
    }
  }

  return {
    verifier: "replay",
    status: failures.length === 0 ? "pass" : "fail",
    durationMs: Date.now() - started,
    logPath: options.logPath ?? "",
    failures,
  };
}
