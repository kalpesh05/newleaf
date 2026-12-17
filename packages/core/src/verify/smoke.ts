import { z } from "zod";

export const SmokeCheckOptionsSchema = z.object({
  baseUrl: z.string().url(),
  routes: z.array(z.string().min(1)).min(1),
  timeoutMs: z.number().int().positive().default(5000),
});

export type SmokeCheckOptions = z.input<typeof SmokeCheckOptionsSchema> & {
  fetchImpl?: typeof fetch;
};

export const SmokeRouteFailureSchema = z.object({
  route: z.string(),
  status: z.number().int().nonnegative(),
  reason: z.string(),
});

export const SmokeCheckResultSchema = z.object({
  passed: z.boolean(),
  checkedRoutes: z.number().int().nonnegative(),
  failures: z.array(SmokeRouteFailureSchema),
});

export type SmokeCheckResult = z.infer<typeof SmokeCheckResultSchema>;

const RUNTIME_ERROR_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /__next_error__/i, reason: "Next.js SSR error boundary rendered" },
  {
    pattern: /Application error:\s*a client-side exception/i,
    reason: "Client-side exception banner rendered",
  },
  { pattern: /Minified React error #300/i, reason: "React hook-order error (#300)" },
  { pattern: /Minified React error #284/i, reason: "React invalid ref error (#284)" },
];

export async function runRouteSmokeCheck(options: SmokeCheckOptions): Promise<SmokeCheckResult> {
  const parsed = SmokeCheckOptionsSchema.parse({
    baseUrl: options.baseUrl,
    routes: options.routes,
    timeoutMs: options.timeoutMs,
  });
  const fetchFn = options.fetchImpl ?? fetch;
  const base = parsed.baseUrl.replace(/\/+$/, "");
  const failures: z.infer<typeof SmokeRouteFailureSchema>[] = [];

  for (const route of parsed.routes) {
    const normalizedRoute = route.startsWith("/") ? route : `/${route}`;
    const url = `${base}${normalizedRoute}`;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, parsed.timeoutMs);
    try {
      const res = await fetchFn(url, { redirect: "manual", signal: controller.signal });
      if (res.status >= 500) {
        failures.push({
          route: normalizedRoute,
          status: res.status,
          reason: `HTTP ${String(res.status)} server error`,
        });
        continue;
      }
      const body = await res.text();
      for (const check of RUNTIME_ERROR_PATTERNS) {
        if (check.pattern.test(body)) {
          failures.push({
            route: normalizedRoute,
            status: res.status,
            reason: check.reason,
          });
          break;
        }
      }
    } catch (err) {
      failures.push({
        route: normalizedRoute,
        status: 0,
        reason: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return SmokeCheckResultSchema.parse({
    passed: failures.length === 0,
    checkedRoutes: parsed.routes.length,
    failures,
  });
}
