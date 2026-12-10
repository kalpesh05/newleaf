import semver from "semver";
import type {
  DependencyInfo,
  ExposureSummary,
  Finding,
  RiskBreakdown,
  Severity,
} from "../types.js";

const SEVERITY_BASE_SCORE: Record<Severity, number> = {
  critical: 90,
  high: 70,
  medium: 45,
  low: 20,
  info: 10,
};

export function scoreFindings(findings: Finding[]): RiskBreakdown[] {
  return findings.map((f) => {
    const base = SEVERITY_BASE_SCORE[f.severity];
    const reasons = [`base severity=${f.severity} (${String(base)})`, `kind=${f.kind}`];
    return {
      findingId: f.id,
      score: base,
      reasons,
    };
  });
}

export function buildExposureSummary(
  dependencies: DependencyInfo[],
  findings: Finding[],
): ExposureSummary {
  const directPackages = dependencies.filter((d) => d.kind === "dep" || d.kind === "dev").length;
  const transitivePackages = dependencies.length - directPackages;

  let outdatedCount = 0;
  let majorBehindCount = 0;
  for (const dep of dependencies) {
    const cur = semver.valid(semver.coerce(dep.current));
    const lat = semver.valid(semver.coerce(dep.latest));
    if (cur && lat && semver.lt(cur, lat)) {
      outdatedCount += 1;
      if (semver.major(lat) > semver.major(cur)) {
        majorBehindCount += 1;
      }
    }
  }

  const vulnerableFindings = findings.filter((f) => f.kind === "vulnerable");
  const criticalOrHighVulnerabilities = vulnerableFindings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;
  const eolNodeCount = findings.filter((f) => f.kind === "eol").length;
  const deprecatedCount = findings.filter((f) => f.kind === "deprecated").length;
  const incompatibleCount = findings.filter((f) => f.kind === "incompatible").length;
  const supplyChainFlagsCount = findings.filter((f) => f.kind === "supply_chain").length;
  const nativeModuleCount = dependencies.filter((d) => d.hasNativeBuild).length;

  let overallGrade: ExposureSummary["overallGrade"] = "A";
  let gradeReason = "No EOL runtimes, critical/high CVEs, or major compatibility blockers found.";

  if (eolNodeCount > 0 || vulnerableFindings.some((f) => f.severity === "critical")) {
    overallGrade = "F";
    gradeReason = "End-of-life Node runtime or critical vulnerability detected.";
  } else if (criticalOrHighVulnerabilities > 0 || deprecatedCount > 0) {
    overallGrade = "D";
    gradeReason = "High-severity vulnerability or deprecated package in use.";
  } else if (incompatibleCount > 0 || majorBehindCount >= 5) {
    overallGrade = "C";
    gradeReason = "Compatibility issues or 5+ packages are behind by at least one major version.";
  } else if (outdatedCount > 0) {
    overallGrade = "B";
    gradeReason = "Some outdated packages exist, with no critical/high advisories.";
  }

  return {
    totalPackages: dependencies.length,
    directPackages,
    transitivePackages,
    outdatedCount,
    majorBehindCount,
    vulnerableCount: vulnerableFindings.length,
    criticalOrHighVulnerabilities,
    eolNodeCount,
    deprecatedCount,
    incompatibleCount,
    supplyChainFlagsCount,
    nativeModuleCount,
    overallGrade,
    gradeReason,
  };
}
