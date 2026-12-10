import semver from "semver";
import type { NewLeafConfig } from "../config.js";
import type { NodeCycle } from "../data/endoflife.js";
import type { OsvVulnerability } from "../data/osv.js";
import type { DependencyInfo, Finding, ProjectContext } from "../types.js";

function extractMajorFromNodeHint(hint: string): string | undefined {
  const cleaned = hint.trim().replace(/^v/, "");
  const match = /(\d{1,2})/.exec(cleaned);
  return match?.[1];
}

export function isCycleEol(cycle: NodeCycle, now: Date): boolean {
  if (typeof cycle.eol === "boolean") {
    return cycle.eol;
  }
  const eolDate = Date.parse(cycle.eol);
  return Number.isFinite(eolDate) && eolDate <= now.getTime();
}

export function scanNodeVersions(
  project: ProjectContext,
  cycles: NodeCycle[],
  now: Date = new Date(),
): Finding[] {
  const findings: Finding[] = [];
  const detectedMajors = new Set<string>();

  for (const src of project.nodeVersionSources) {
    const major = extractMajorFromNodeHint(src.value);
    if (!major) continue;
    detectedMajors.add(major);

    const cycle = cycles.find((c) => c.cycle === major);
    if (cycle && isCycleEol(cycle, now)) {
      const eolLabel = typeof cycle.eol === "string" ? cycle.eol : "already EOL";
      findings.push({
        id: `eol:node:${major}:${src.source}`,
        kind: "eol",
        severity: "critical",
        subject: "node",
        message: `Node ${major} (${src.source}: ${src.value}) is end-of-life (EOL: ${eolLabel}).`,
        evidence: [`${src.source}=${src.value}`, `endoflife.date:cycle=${cycle.cycle}`],
        suggestedStepIds: [`node-${major}-to-${String(Number(major) + 2)}`],
      });
    }
  }

  if (detectedMajors.size > 1) {
    findings.push({
      id: "incompatible:node-version-mismatch",
      kind: "incompatible",
      severity: "high",
      subject: "node",
      message: `Conflicting Node version declarations found across config files (${project.nodeVersionSources.map((s) => `${s.source}=${s.value}`).join(", ")}).`,
      evidence: project.nodeVersionSources.map((s) => `${s.source}=${s.value}`),
      suggestedStepIds: [],
    });
  }

  return findings;
}

export function scanDependencies(
  dependencies: DependencyInfo[],
  vulnsByPkg: Map<string, OsvVulnerability[]>,
  policy: NewLeafConfig["policy"],
  targetNodeVersion: string | undefined,
  now: Date = new Date(),
): Finding[] {
  const findings: Finding[] = [];
  const installedMap = new Map(dependencies.map((d) => [d.name, d.current]));
  const cooldownMs = policy.minReleaseAgeDays * 24 * 60 * 60 * 1000;

  for (const dep of dependencies) {
    const pkgKey = `${dep.name}@${dep.current}`;
    const vulns = vulnsByPkg.get(pkgKey) ?? [];

    for (const vuln of vulns) {
      findings.push({
        id: `cve:${vuln.id}:${dep.name}`,
        kind: "vulnerable",
        severity: vuln.severity,
        subject: dep.name,
        message: `${dep.name}@${dep.current} has known vulnerability ${vuln.id}${vuln.summary ? `: ${vuln.summary}` : "."}`,
        evidence: [vuln.id, ...vuln.references.slice(0, 2)],
        suggestedStepIds: [],
      });
    }

    if (dep.deprecated) {
      findings.push({
        id: `deprecated:${dep.name}`,
        kind: "deprecated",
        severity: "high",
        subject: dep.name,
        message: `${dep.name}@${dep.current} is deprecated: ${dep.deprecated}`,
        evidence: [`registry:deprecated=${dep.deprecated}`],
        suggestedStepIds: [],
      });
    }

    if (dep.hasNativeBuild) {
      findings.push({
        id: `incompatible:native:${dep.name}`,
        kind: "incompatible",
        severity: "medium",
        subject: dep.name,
        message: `${dep.name}@${dep.current} uses a native addon build and may require recompilation or upgrade on Node major bumps.`,
        evidence: ["native-build-marker"],
        suggestedStepIds: [],
      });
    }

    const currentValid = semver.valid(semver.coerce(dep.current));
    const latestValid = semver.valid(semver.coerce(dep.latest));
    if (currentValid && latestValid && semver.lt(currentValid, latestValid)) {
      const majorBehind = semver.major(latestValid) - semver.major(currentValid);
      if (majorBehind > 0 || dep.kind === "dep" || dep.kind === "dev") {
        findings.push({
          id: `outdated:${dep.name}`,
          kind: "outdated",
          severity: majorBehind >= 2 ? "medium" : "low",
          subject: dep.name,
          message: `${dep.name} is at ${dep.current} (latest: ${dep.latest}${majorBehind > 0 ? `, ${String(majorBehind)} major behind` : ""}).`,
          evidence: [`current=${dep.current}`, `latest=${dep.latest}`],
          suggestedStepIds: [],
        });
      }
    }

    if (dep.engines && targetNodeVersion) {
      const coercedNode = semver.valid(semver.coerce(targetNodeVersion));
      if (coercedNode && !semver.satisfies(coercedNode, dep.engines)) {
        findings.push({
          id: `incompatible:engines:${dep.name}`,
          kind: "incompatible",
          severity: "high",
          subject: dep.name,
          message: `${dep.name}@${dep.current} declares engines.node "${dep.engines}", which excludes Node ${coercedNode}.`,
          evidence: [`engines.node=${dep.engines}`, `node=${coercedNode}`],
          suggestedStepIds: [],
        });
      }
    }

    if (dep.peers) {
      for (const [peerName, peerRange] of Object.entries(dep.peers)) {
        const installedPeer = installedMap.get(peerName);
        if (!installedPeer) continue;
        const coercedPeer = semver.valid(semver.coerce(installedPeer));
        if (coercedPeer && !semver.satisfies(coercedPeer, peerRange)) {
          findings.push({
            id: `incompatible:peer:${dep.name}:${peerName}`,
            kind: "incompatible",
            severity: "medium",
            subject: dep.name,
            message: `${dep.name}@${dep.current} expects peer ${peerName}@${peerRange}, found ${installedPeer}.`,
            evidence: [`peer=${peerName}@${peerRange}`, `installed=${installedPeer}`],
            suggestedStepIds: [],
          });
        }
      }
    }

    const supplyFlags: string[] = [];
    if (dep.latestPublishedAt && policy.minReleaseAgeDays > 0) {
      const publishedMs = Date.parse(dep.latestPublishedAt);
      if (Number.isFinite(publishedMs) && now.getTime() - publishedMs < cooldownMs) {
        supplyFlags.push(
          `latest ${dep.latest} published within ${String(policy.minReleaseAgeDays)}-day cooldown`,
        );
      }
    }
    if (policy.requireProvenance && dep.hasProvenance === false) {
      supplyFlags.push("missing npm provenance attestation");
    }
    if (dep.installScripts && dep.installScripts.length > 0) {
      supplyFlags.push(`install scripts present (${dep.installScripts.join(", ")})`);
    }
    if (dep.maintainersChanged) {
      supplyFlags.push("maintainers changed vs installed release");
    }

    if (supplyFlags.length > 0) {
      findings.push({
        id: `supply_chain:${dep.name}`,
        kind: "supply_chain",
        severity: dep.maintainersChanged ? "high" : "info",
        subject: dep.name,
        message: `${dep.name} supply-chain signals: ${supplyFlags.join("; ")}.`,
        evidence: supplyFlags,
        suggestedStepIds: [],
      });
    }
  }

  return findings;
}
