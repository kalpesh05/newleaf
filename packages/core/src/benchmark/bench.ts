import { basename, resolve } from "node:path";
import { runPlan } from "../plan/planner.js";
import { runScan, type RunScanOptions } from "../scan/scan.js";

export interface BenchmarkTarget {
  name?: string;
  projectRoot: string;
  planTargets?: string[];
  all?: boolean;
}

export interface BenchmarkRepoResult {
  name: string;
  projectRoot: string;
  grade: string;
  findingsCount: number;
  stepsPlanned: number;
  blockersCount: number;
  suggestedPathsCount: number;
  wallClockMs: number;
  error?: string;
}

export interface BenchmarkSummary {
  ranAt: string;
  repos: BenchmarkRepoResult[];
}

export async function runBenchmark(
  targets: BenchmarkTarget[],
  options: {
    packDirs?: string[];
    scanOptions?: Omit<RunScanOptions, "projectRoot">;
  } = {},
): Promise<BenchmarkSummary> {
  const results: BenchmarkRepoResult[] = [];

  for (const target of targets) {
    const root = resolve(target.projectRoot);
    const name = target.name ?? basename(root);
    const started = Date.now();

    try {
      const scan = await runScan({
        projectRoot: root,
        ...options.scanOptions,
      });

      const plan = await runPlan({
        projectRoot: root,
        ...(target.planTargets !== undefined ? { targets: target.planTargets } : {}),
        ...(target.all !== undefined ? { all: target.all } : {}),
        ...(options.packDirs !== undefined ? { packDirs: options.packDirs } : {}),
        scanResult: scan,
        ...(options.scanOptions !== undefined ? { scanOptions: options.scanOptions } : {}),
        writePlan: false,
      });

      const blockersCount = plan.steps.reduce((sum, s) => sum + s.blockers.length, 0);
      results.push({
        name,
        projectRoot: root,
        grade: scan.exposure.overallGrade,
        findingsCount: scan.findings.length,
        stepsPlanned: plan.steps.length,
        blockersCount,
        suggestedPathsCount: scan.suggestedPaths.length,
        wallClockMs: Date.now() - started,
      });
    } catch (error) {
      results.push({
        name,
        projectRoot: root,
        grade: "F",
        findingsCount: 0,
        stepsPlanned: 0,
        blockersCount: 0,
        suggestedPathsCount: 0,
        wallClockMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ranAt: new Date().toISOString(),
    repos: results,
  };
}

export function renderBenchmarkMarkdown(summary: BenchmarkSummary): string {
  const lines: string[] = [];
  lines.push("# NewLeaf Benchmark Results");
  lines.push("");
  lines.push(`Run at: ${summary.ranAt}`);
  lines.push("");
  lines.push("| Repo | Grade | Findings | Steps | Blockers | Paths | Time (ms) | Status |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const r of summary.repos) {
    lines.push(
      `| ${r.name} | ${r.grade} | ${String(r.findingsCount)} | ${String(r.stepsPlanned)} | ${String(r.blockersCount)} | ${String(r.suggestedPathsCount)} | ${String(r.wallClockMs)} | ${r.error ? `FAIL: ${r.error}` : "OK"} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
