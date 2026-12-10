import semver from "semver";
import type { NewLeafConfig } from "../config.js";
import type { DependencyInfo } from "../types.js";

export interface CandidateRelease {
  version: string;
  publishedAt?: string;
  hasProvenance?: boolean;
  maintainersChanged?: boolean;
}

export interface SafeTargetInput {
  dependency: DependencyInfo;
  candidates: CandidateRelease[];
  knownBadVersions: string[];
  hasActiveAdvisory: boolean;
  policy: NewLeafConfig["policy"];
  now?: Date;
}

export interface SafeTargetDecision {
  selectedVersion: string | undefined;
  rationale: string;
  rejectedReasons: string[];
}

export function selectSafeTarget(input: SafeTargetInput): SafeTargetDecision {
  const now = input.now ?? new Date();
  const cooldownMs = input.policy.minReleaseAgeDays * 24 * 60 * 60 * 1000;
  const badSet = new Set(input.knownBadVersions);
  const rejectedReasons: string[] = [];

  const sorted = [...input.candidates].sort((a, b) => {
    const va = semver.valid(semver.coerce(a.version));
    const vb = semver.valid(semver.coerce(b.version));
    if (!va || !vb) return 0;
    return semver.rcompare(va, vb);
  });

  for (const candidate of sorted) {
    if (badSet.has(candidate.version)) {
      rejectedReasons.push(`${candidate.version}: listed in pack knownBadVersions`);
      continue;
    }

    if (candidate.maintainersChanged) {
      rejectedReasons.push(`${candidate.version}: maintainer change flagged`);
      continue;
    }

    if (input.policy.requireProvenance && candidate.hasProvenance === false) {
      rejectedReasons.push(`${candidate.version}: missing required npm provenance`);
      continue;
    }

    if (candidate.publishedAt && input.policy.minReleaseAgeDays > 0) {
      const publishedMs = Date.parse(candidate.publishedAt);
      const ageMs = now.getTime() - publishedMs;
      if (Number.isFinite(publishedMs) && ageMs < cooldownMs) {
        if (input.policy.allowYoungIfSecurityFix && input.hasActiveAdvisory) {
          return {
            selectedVersion: candidate.version,
            rationale: `Selected ${candidate.version} within ${String(input.policy.minReleaseAgeDays)}-day cooldown because allowYoungIfSecurityFix=true and an active advisory affects ${input.dependency.name}.`,
            rejectedReasons,
          };
        }
        rejectedReasons.push(
          `${candidate.version}: within ${String(input.policy.minReleaseAgeDays)}-day release-age cooldown`,
        );
        continue;
      }
    }

    return {
      selectedVersion: candidate.version,
      rationale: `Selected ${candidate.version} (past ${String(input.policy.minReleaseAgeDays)}-day cooldown, not in knownBadVersions, no supply-chain red flags).`,
      rejectedReasons,
    };
  }

  return {
    selectedVersion: undefined,
    rationale:
      rejectedReasons.length > 0
        ? `No safe target found for ${input.dependency.name}: ${rejectedReasons.join("; ")}`
        : `No newer candidate versions available for ${input.dependency.name}.`,
    rejectedReasons,
  };
}
