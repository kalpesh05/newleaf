import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import semver from "semver";
import { z } from "zod";
import { updatePackageJsonDeps } from "../apply/transforms.js";
import { NewLeafError } from "../errors.js";
import { loadPacksFromDirs, type LoadedPack } from "../pack/index.js";
import {
  analyzeProjectArchitecture,
  type ProjectArchitectureSummary,
} from "../project/architecture.js";
import { runCommand } from "../run-command.js";
import { runScan, type RunScanOptions } from "../scan/scan.js";
import { scanSourceSyntaxIssues } from "../scan/syntax-preflight.js";
import {
  SeveritySchema,
  type DependencyChange,
  type RefactorTarget,
  type ScanResult,
  type UpgradePlan,
  type UpgradeStep,
  type DependencyAuditItem,
} from "../types.js";
import { selectSafeTarget } from "./safe-target.js";

export const RefactorTargetSchema = z.object({
  file: z.string().min(1),
  kind: z.enum([
    "split-server-client",
    "split-long-component",
    "split-controller-service",
    "extract-query-hook",
    "extract-rtk-slice",
    "extract-tailwind-component",
    "modernize-react19",
    "next-image",
    "next-metadata",
    "server-data-fetch",
  ]),
  lineCount: z.number().int().nonnegative(),
  reason: z.string().min(1),
  suggestedOutputFiles: z.array(z.string()).optional(),
});

export const UpgradeStepSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  packId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  dependencyChanges: z.array(
    z.object({
      name: z.string().min(1),
      to: z.string().min(1),
      action: z.enum(["add", "update", "remove"]).optional(),
      section: z.enum(["dependencies", "devDependencies"]).optional(),
    }),
  ),
  transforms: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(["jscodeshift", "ts-morph", "external-cli", "builtin"]),
      path: z.string().optional(),
      command: z.string().optional(),
      appliesTo: z.array(z.string()).optional(),
      risk: SeveritySchema,
    }),
  ),
  risk: SeveritySchema,
  targetRationale: z.string().min(1),
  blockers: z.array(z.string()),
  dependsOn: z.array(z.string()),
  refactorTargets: z.array(RefactorTargetSchema).optional(),
});

export const TsReadinessSummarySchema = z.object({
  fileCounts: z.object({
    js: z.number().int().nonnegative(),
    jsx: z.number().int().nonnegative(),
    ts: z.number().int().nonnegative(),
    tsx: z.number().int().nonnegative(),
    mjs: z.number().int().nonnegative(),
    cjs: z.number().int().nonnegative(),
  }),
  cjsFiles: z.array(z.string()),
  propTypesFiles: z.array(z.string()),
  classComponentFiles: z.array(z.string()),
  untypedHookHotspots: z.array(
    z.object({
      file: z.string(),
      signals: z.array(z.string()),
    }),
  ),
  missingTypesPackages: z.array(z.string()),
  windowGlobals: z.array(z.string()),
});

export const AuthAndMiddlewareSummarySchema = z.object({
  protectedRoutes: z.array(z.string()),
  authStorageKeys: z.array(z.string()),
  loginRedirects: z.array(z.string()),
});

export const ServerAndApiSummarySchema = z.object({
  entryFiles: z.array(z.string()),
  proxyTargets: z.array(z.string()),
  expressRoutes: z.array(
    z.object({
      method: z.string(),
      path: z.string(),
      file: z.string(),
    }),
  ),
  htmlTemplateInjections: z.array(z.string()),
});

export const HtmlScriptsAndHeadSummarySchema = z.object({
  htmlFile: z.string().optional(),
  externalScripts: z.array(
    z.object({
      src: z.string(),
      asyncOrDefer: z.boolean(),
    }),
  ),
  inlineScriptCount: z.number().int().nonnegative(),
  fontLinks: z.array(z.string()),
  metaTagsCount: z.number().int().nonnegative(),
});

export const SsrStateRisksSummarySchema = z.object({
  storeSingletons: z.array(z.string()),
  topLevelBrowserReads: z.array(
    z.object({
      file: z.string(),
      line: z.number().int().nonnegative(),
      symbol: z.string(),
    }),
  ),
});

export const CssAndAssetsSummarySchema = z.object({
  nonLayoutGlobalCss: z.array(z.string()),
  webpackTildeImports: z.array(z.object({ file: z.string(), specifier: z.string() })),
  requireAssetCalls: z.array(z.object({ file: z.string(), specifier: z.string() })),
  rawImgTagFiles: z.array(z.string()),
  pathAliases: z.array(z.string()),
});

export const PreExistingIssueSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().nonnegative(),
  message: z.string().min(1),
});

export const DependencyAuditItemSchema = z.object({
  name: z.string().min(1),
  current: z.string().min(1),
  target: z.string().min(1),
  tier: z.enum(["pack-backed", "safe-minor", "major-gated", "peer-conflict"]),
  reason: z.string().min(1),
  alternative: z.string().optional(),
});

export const MigrationBreakageSummarySchema = z.object({
  routeGroups: z.array(
    z.object({
      group: z.enum(["(marketing)", "(auth)", "(app)"]),
      routes: z.array(z.string()),
    }),
  ),
  monolithicSplits: z.array(
    z.object({
      file: z.string(),
      lineCount: z.number().int().nonnegative(),
      kind: z.enum(["class", "function", "module"]),
      suggestedOutputs: z.array(z.string()),
    }),
  ),
  suspenseRouterFiles: z.array(z.string()),
  navLinkActiveFiles: z.array(z.string()),
  connectHocFiles: z.array(z.string()),
  envKeyRenameNeeded: z.array(z.string()),
  browserOnlyDynamicFiles: z.array(z.string()),
  legacyBundlerPatterns: z.array(
    z.object({
      file: z.string(),
      pattern: z.string(),
    }),
  ),
  authAndMiddleware: AuthAndMiddlewareSummarySchema.optional(),
  serverAndApi: ServerAndApiSummarySchema.optional(),
  htmlScriptsAndHead: HtmlScriptsAndHeadSummarySchema.optional(),
  ssrStateRisks: SsrStateRisksSummarySchema.optional(),
  cssAndAssets: CssAndAssetsSummarySchema.optional(),
});

export const UpgradePlanSchema = z.object({
  createdAt: z.string().min(1),
  targets: z.array(z.string()),
  steps: z.array(UpgradeStepSchema),
  warnings: z.array(z.string()),
  architectureInsights: z.array(z.string()).optional(),
  tsReadiness: TsReadinessSummarySchema.optional(),
  migrationBreakages: MigrationBreakageSummarySchema.optional(),
  preExistingIssues: z.array(PreExistingIssueSchema).optional(),
  dependencyAudit: z.array(DependencyAuditItemSchema).optional(),
});

const SUBJECT_ALIASES: Record<string, string> = {
  nestjs: "@nestjs/core",
  nextjs: "next",
};

const TARGET_ALIASES: Record<string, string> = {
  vite: "cra-to-vite",
  react19: "react@19",
  router: "react-router-v5-to-v6",
  "router-v6": "react-router-v5-to-v6",
  nextjs: "react-to-nextjs",
  state: "redux-to-rtk",
  query: "fetch-to-tanstack-query",
  vitest: "enzyme-to-vitest",
  test: "enzyme-to-vitest",
  ts: "proptypes-to-ts",
  tailwind: "css-in-js-to-tailwind",
};

export function parseTargetSpec(raw: string): { subject: string; targetVersion: string } {
  const atIdx = raw.lastIndexOf("@");
  if (atIdx > 0) {
    const rawSubject = raw.slice(0, atIdx);
    const subject = SUBJECT_ALIASES[rawSubject] ?? rawSubject;
    return { subject, targetVersion: raw.slice(atIdx + 1) };
  }
  const subject = SUBJECT_ALIASES[raw] ?? raw;
  return { subject, targetVersion: "latest" };
}

function getCurrentSubjectVersion(scan: ScanResult, subject: string): string | undefined {
  if (subject === "node") {
    const raw = scan.project.nodeVersionSources[0]?.value;
    if (!raw) return undefined;
    const coerced = semver.coerce(raw);
    return coerced?.version;
  }
  const dep = scan.dependencies.find((d) => d.name === subject);
  if (!dep) return undefined;
  return semver.coerce(dep.current)?.version ?? dep.current;
}

function targetSatisfied(currentVer: string, targetSpec: string): boolean {
  if (targetSpec === "latest") return false;
  const currentCoerced = semver.coerce(currentVer);
  const targetCoerced = semver.coerce(targetSpec);
  if (!currentCoerced || !targetCoerced) return false;
  return semver.major(currentCoerced) >= semver.major(targetCoerced);
}

function findPackChain(
  packs: LoadedPack[],
  subject: string,
  startVersion: string,
  targetVersion: string,
): LoadedPack[] {
  const subjectPacks = packs.filter(
    (p) => p.manifest.kind === "version-upgrade" && p.manifest.subject === subject,
  );
  if (subjectPacks.length === 0) return [];

  interface QueueNode {
    version: string;
    chain: LoadedPack[];
  }

  const queue: QueueNode[] = [{ version: startVersion, chain: [] }];
  const visited = new Set<string>([startVersion]);

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;

    if (current.chain.length > 0 && targetSatisfied(current.version, targetVersion)) {
      return current.chain;
    }

    for (const pack of subjectPacks) {
      const coerced = semver.coerce(current.version);
      if (!coerced || !semver.satisfies(coerced, pack.manifest.from)) {
        continue;
      }
      const nextCoerced = semver.coerce(pack.manifest.to);
      if (!nextCoerced) continue;
      const nextVer = nextCoerced.version;
      if (visited.has(nextVer)) continue;
      visited.add(nextVer);
      queue.push({
        version: nextVer,
        chain: [...current.chain, pack],
      });
    }
  }

  return [];
}

function evaluatePackBlockers(
  pack: LoadedPack,
  scan: ScanResult,
): { blockers: string[]; dependencyChanges: DependencyChange[] } {
  const blockers: string[] = [];
  const dependencyChanges: DependencyChange[] = [...pack.rules.dependencyMoves];
  const installed = new Map(scan.dependencies.map((d) => [d.name, d]));

  for (const inc of pack.rules.incompatible) {
    if (installed.has(inc.name)) {
      const suggest = inc.suggest.length > 0 ? ` Suggest: ${inc.suggest.join(", ")}.` : "";
      blockers.push(`Incompatible package ${inc.name}: ${inc.reason}${suggest}`);
    }
  }

  for (const rep of pack.rules.replacements) {
    if (installed.has(rep.name)) {
      blockers.push(
        `Deprecated package ${rep.name}: ${rep.reason} Replace with: ${rep.suggest.join(" or ")}.`,
      );
    }
  }

  for (const comp of pack.rules.companions) {
    if (comp.onlyIf === "typescript" && scan.project.language === "js") continue;
    if (comp.onlyIf === "javascript" && scan.project.language === "ts") continue;

    const dep = installed.get(comp.name);
    if (!dep || (dep.kind === "transitive" && pack.manifest.kind === "migration")) {
      if (pack.manifest.kind === "migration" && comp.to) {
        dependencyChanges.push({
          name: comp.name,
          to: comp.to,
          action: "add",
          ...(comp.section !== undefined ? { section: comp.section } : {}),
        });
      }
      continue;
    }

    if (comp.to) {
      dependencyChanges.push({ name: comp.name, to: comp.to });
    } else if (comp.minForTarget) {
      const cur = semver.coerce(dep.current);
      const min = semver.coerce(comp.minForTarget);
      if (cur && min && semver.lt(cur, min)) {
        dependencyChanges.push({ name: comp.name, to: `^${comp.minForTarget}` });
        blockers.push(
          `Companion ${comp.name}@${dep.current} must be upgraded to >=${comp.minForTarget}: ${comp.reason}`,
        );
      }
    }
  }

  if (pack.manifest.subject === "node") {
    const nativeDeps = scan.dependencies.filter((d) => d.hasNativeBuild);
    for (const nd of nativeDeps) {
      blockers.push(
        `Native module ${nd.name}@${nd.current} may require rebuild or upgrade for Node ${pack.manifest.to}.`,
      );
    }
  }

  return { blockers, dependencyChanges };
}

const CURATED_ALTERNATIVES: Record<string, string> = {
  "react-helmet": "Next.js Metadata API (`export const metadata`)",
  "react-helmet-async": "Next.js Metadata API (`export const metadata`)",
  "react-router-dom": "Next.js App Router (`app/**/page`, `next/link`, `next/navigation`)",
  "react-stripe-elements": "@stripe/react-stripe-js + @stripe/stripe-js",
  moment: "date-fns or dayjs (smaller bundle, tree-shakeable)",
  "moment-timezone": "date-fns-tz or Intl.DateTimeFormat",
  "node-sass": "sass (Dart Sass)",
  jquery: "Native DOM APIs or React refs",
  request: "native fetch() or undici",
  tslint: "eslint + typescript-eslint",
  enzyme: "@testing-library/react + vitest",
  "react-scripts": "next (Next.js App Router)",
};

function suggestAlternativePackage(
  name: string,
  current: string,
  packs: LoadedPack[],
): string | undefined {
  for (const pack of packs) {
    const rep = pack.rules.replacements.find((r) => r.name === name);
    if (rep && rep.suggest.length > 0) {
      return `${rep.suggest.join(" or ")} (${rep.reason})`;
    }
  }
  if (name === "eslint") {
    const cur = semver.coerce(current);
    if (cur && cur.major < 8) {
      return "eslint@^8.57.1 + eslint-config-next (or eslint@^9)";
    }
  }
  return CURATED_ALTERNATIVES[name];
}

function buildAllPackageSteps(
  scan: ScanResult,
  packs: LoadedPack[],
  policy: NonNullable<RunScanOptions["config"]>["policy"],
  now: Date,
  startIndex: number,
  targetPeerVersions: Map<string, string>,
  safeMajorsOnly: boolean,
): { steps: UpgradeStep[]; warnings: string[]; dependencyAudit: DependencyAuditItem[] } {
  const steps: UpgradeStep[] = [];
  const warnings: string[] = [];
  const dependencyAudit: DependencyAuditItem[] = [];
  const patchMinorChanges: { name: string; to: string }[] = [];
  const patchMinorBlockers: string[] = [];
  const packSubjects = new Set<string>();
  for (const p of packs) {
    packSubjects.add(p.manifest.subject);
    for (const dm of p.rules.dependencyMoves) packSubjects.add(dm.name);
    for (const comp of p.rules.companions) packSubjects.add(comp.name);
  }

  const knownBadByPkg = new Map<string, string[]>();
  for (const pack of packs) {
    for (const bad of pack.rules.knownBadVersions) {
      const existing = knownBadByPkg.get(bad.name) ?? [];
      knownBadByPkg.set(bad.name, [...existing, ...bad.versions]);
    }
  }

  const majorGroups = new Map<
    string,
    {
      name: string;
      current: string;
      toVersion: string;
      rationale: string;
      blockers: string[];
      highRisk: boolean;
    }[]
  >();

  const directDeps = scan.dependencies.filter((d) => d.kind === "dep" || d.kind === "dev");
  for (const dep of directDeps) {
    const cur = semver.coerce(dep.current);
    const lat = semver.coerce(dep.latest);
    if (!cur || !lat || !semver.lt(cur, lat)) continue;

    const hasActiveAdvisory = scan.findings.some(
      (f) => f.kind === "vulnerable" && f.subject === dep.name,
    );
    const decision = selectSafeTarget({
      dependency: dep,
      candidates: [
        {
          version: dep.latest,
          ...(dep.latestPublishedAt !== undefined ? { publishedAt: dep.latestPublishedAt } : {}),
          ...(dep.hasProvenance !== undefined ? { hasProvenance: dep.hasProvenance } : {}),
          ...(dep.maintainersChanged !== undefined
            ? { maintainersChanged: dep.maintainersChanged }
            : {}),
        },
      ],
      knownBadVersions: knownBadByPkg.get(dep.name) ?? [],
      hasActiveAdvisory,
      policy,
      now,
    });

    if (!decision.selectedVersion) {
      warnings.push(decision.rationale);
      const alt = suggestAlternativePackage(dep.name, dep.current, packs);
      dependencyAudit.push({
        name: dep.name,
        current: dep.current,
        target: dep.latest,
        tier: "major-gated",
        reason: decision.rationale,
        ...(alt ? { alternative: alt } : {}),
      });
      continue;
    }

    const selectedCoerced = semver.coerce(decision.selectedVersion);
    if (!selectedCoerced) continue;

    const peerConflicts: string[] = [];
    if (dep.peers) {
      for (const [peerName, peerRange] of Object.entries(dep.peers)) {
        const targetPeerVer = targetPeerVersions.get(peerName);
        const coercedTarget = targetPeerVer ? semver.coerce(targetPeerVer) : null;
        if (coercedTarget && !semver.satisfies(coercedTarget, peerRange)) {
          peerConflicts.push(
            `peer ${peerName}@${peerRange} conflicts with target ${peerName}@${coercedTarget.version}`,
          );
        }
      }
    }
    // Reverse peer check: existing direct/dev dependencies whose peerDependencies conflict with upgrading `dep`
    for (const existing of directDeps) {
      if (existing.name === dep.name || !existing.peers) continue;
      const reqRange = existing.peers[dep.name];
      if (reqRange && !semver.satisfies(selectedCoerced, reqRange)) {
        peerConflicts.push(
          `${existing.name}@${existing.current} requires peer ${dep.name}@${reqRange} (conflicts with ${selectedCoerced.version})`,
        );
      }
    }
    if (dep.name.startsWith("@types/")) {
      const rawTypeName = dep.name.slice("@types/".length);
      const runtimePkg = rawTypeName.includes("__")
        ? `@${rawTypeName.replace("__", "/")}`
        : rawTypeName;
      const runtimeTarget = targetPeerVersions.get(runtimePkg);
      const runtimeCur = directDeps.find((d) => d.name === runtimePkg)?.current;
      const runtimeCoerced = semver.coerce(runtimeTarget ?? runtimeCur);
      if (runtimeCoerced && semver.major(selectedCoerced) > semver.major(runtimeCoerced)) {
        peerConflicts.push(
          `${dep.name}@${selectedCoerced.version} major ${String(semver.major(selectedCoerced))} exceeds ${runtimePkg}@${runtimeCoerced.version}`,
        );
      }
    }
    if (dep.deprecated) {
      peerConflicts.push(`deprecated: ${dep.deprecated}`);
    }

    const isSameMajor = semver.major(selectedCoerced) === semver.major(cur);
    const isPackBacked = packSubjects.has(dep.name);
    let tier: DependencyAuditItem["tier"];
    let auditReason: string;
    if (peerConflicts.length > 0) {
      tier = "peer-conflict";
      auditReason = peerConflicts.join("; ");
    } else if (isPackBacked) {
      tier = "pack-backed";
      auditReason = `Covered by migration/upgrade pack for "${dep.name}".`;
    } else if (isSameMajor) {
      tier = "safe-minor";
      auditReason = "Same-major update passing cooldown and known-bad checks.";
    } else {
      tier = "major-gated";
      auditReason =
        "Cross-major update with no AST codemod pack; verify breaking API changes before applying.";
    }

    const alt = suggestAlternativePackage(dep.name, dep.current, packs);
    dependencyAudit.push({
      name: dep.name,
      current: dep.current,
      target: decision.selectedVersion,
      tier,
      reason: auditReason,
      ...(alt && (tier === "major-gated" || tier === "peer-conflict") ? { alternative: alt } : {}),
    });

    if (isSameMajor) {
      patchMinorChanges.push({ name: dep.name, to: `^${decision.selectedVersion}` });
      if (peerConflicts.length > 0) {
        patchMinorBlockers.push(`${dep.name}: ${peerConflicts.join("; ")}`);
      }
    } else if (
      safeMajorsOnly &&
      (tier === "peer-conflict" || (tier === "major-gated" && !isPackBacked))
    ) {
      warnings.push(
        `Gated unbacked major upgrade ${dep.name} ${dep.current} -> ${decision.selectedVersion} (--safe-majors).`,
      );
    } else {
      const scopeMatch = /^(@[^/]+)\//.exec(dep.name);
      const groupKey = scopeMatch?.[1] ?? dep.name;
      const list = majorGroups.get(groupKey) ?? [];
      list.push({
        name: dep.name,
        current: dep.current,
        toVersion: decision.selectedVersion,
        rationale: decision.rationale,
        blockers: peerConflicts.map((c) => `${dep.name}: ${c}`),
        highRisk: peerConflicts.length > 0 || !isPackBacked,
      });
      majorGroups.set(groupKey, list);
    }
  }

  for (const [groupKey, items] of majorGroups.entries()) {
    const first = items[0];
    if (!first) continue;
    const groupBlockers = items.flatMap((i) => i.blockers);
    const isHighRisk = items.some((i) => i.highRisk);
    if (items.length === 1) {
      steps.push({
        id: "pending",
        title: `Upgrade ${first.name} ${first.current} -> ${first.toVersion}`,
        packId: "generic-major",
        from: first.current,
        to: first.toVersion,
        dependencyChanges: [{ name: first.name, to: `^${first.toVersion}` }],
        transforms: [],
        risk: isHighRisk ? "high" : "medium",
        targetRationale: first.rationale,
        blockers: groupBlockers,
        dependsOn: [],
      });
    } else {
      steps.push({
        id: "pending",
        title: `Upgrade ${groupKey}/* (${String(items.length)} packages)`,
        packId: "generic-major-group",
        from: "current",
        to: "major",
        dependencyChanges: items.map((item) => ({ name: item.name, to: `^${item.toVersion}` })),
        transforms: [],
        risk: isHighRisk ? "high" : "medium",
        targetRationale: `Grouped ${String(items.length)} ${groupKey}/* packages passing ${String(policy.minReleaseAgeDays)}-day cooldown and known-bad checks.`,
        blockers: groupBlockers,
        dependsOn: [],
      });
    }
  }

  const ordered: UpgradeStep[] = [];
  if (patchMinorChanges.length > 0) {
    ordered.push({
      id: "pending",
      title: `Batch safe patch/minor updates (${String(patchMinorChanges.length)} packages)`,
      packId: "generic-patch-minor",
      from: "current",
      to: "safe-minor",
      dependencyChanges: patchMinorChanges,
      transforms: [],
      risk: "low",
      targetRationale: `Batched ${String(patchMinorChanges.length)} same-major updates passing ${String(policy.minReleaseAgeDays)}-day cooldown and known-bad checks.`,
      blockers: patchMinorBlockers,
      dependsOn: [],
    });
  }
  ordered.push(...steps);

  for (let i = 0; i < ordered.length; i += 1) {
    const step = ordered[i];
    if (!step) continue;
    step.id = `s${String(startIndex + i)}`;
    const prev = ordered[i - 1];
    step.dependsOn = prev ? [prev.id] : [];
  }

  return { steps: ordered, warnings, dependencyAudit };
}

function suggestSplitOutputPath(file: string, suffix: string): string {
  const dotIdx = file.lastIndexOf(".");
  if (dotIdx === -1) return `${file}${suffix}`;
  return `${file.slice(0, dotIdx)}${suffix}${file.slice(dotIdx)}`;
}

export function buildRefactorTargetsForTarget(
  targetId: string,
  arch: ProjectArchitectureSummary,
): RefactorTarget[] {
  const normalized = targetId.toLowerCase();
  if (normalized.includes("express-js-to-ts") || normalized === "express-ts") {
    return [];
  }
  const targets: RefactorTarget[] = [];

  for (const comp of arch.components) {
    if (normalized.includes("next")) {
      if (
        comp.hasJsx &&
        comp.clientSignals.length > 0 &&
        (comp.isOversized || comp.hasMultipleComponents)
      ) {
        targets.push({
          file: comp.file,
          kind: "split-server-client",
          lineCount: comp.lineCount,
          reason: `Long/multi-component file (${String(comp.lineCount)} lines) with client signals (${comp.clientSignals.slice(0, 4).join(", ")}) — split into Server Component shell and Client island.`,
          suggestedOutputFiles: [suggestSplitOutputPath(comp.file, ".client")],
        });
      } else if (comp.hasJsx && comp.isOversized) {
        const splitPlan = arch.migrationBreakages?.monolithicSplits.find(
          (m) => m.file === comp.file,
        );
        targets.push({
          file: comp.file,
          kind: "split-long-component",
          lineCount: comp.lineCount,
          reason: `Oversized JSX component (${String(comp.lineCount)} lines) — decompose into focused subcomponents.`,
          ...(splitPlan ? { suggestedOutputFiles: splitPlan.suggestedOutputs } : {}),
        });
      }
      if (comp.frameworkPatterns.includes("img-tag")) {
        targets.push({
          file: comp.file,
          kind: "next-image",
          lineCount: comp.lineCount,
          reason: "Uses raw <img> tags — upgrade to next/image <Image /> for optimization.",
        });
      }
      if (comp.frameworkPatterns.includes("react-helmet")) {
        targets.push({
          file: comp.file,
          kind: "next-metadata",
          lineCount: comp.lineCount,
          reason: "Uses react-helmet — migrate to Next.js Metadata API.",
        });
      }
      if (comp.dataFetchingSignals.includes("useEffect-fetch")) {
        targets.push({
          file: comp.file,
          kind: "server-data-fetch",
          lineCount: comp.lineCount,
          reason:
            "Fetches data inside useEffect — lift initial fetch into async Server Component where possible.",
        });
      }
      continue;
    }

    if (normalized.includes("express-to-nestjs")) {
      const isTestFile = /(^|\/)tests?\//i.test(comp.file) || /\.(test|spec)\.[jt]sx?$/i.test(comp.file);
      if (!isTestFile && comp.frameworkPatterns.includes("express-routes") && comp.isOversized) {
        targets.push({
          file: comp.file,
          kind: "split-controller-service",
          lineCount: comp.lineCount,
          reason: `Long Express route module (${String(comp.lineCount)} lines) — split into NestJS Controller, Service, and DTOs.`,
        });
      }
      continue;
    }

    if (normalized.includes("fetch-to-tanstack-query") || normalized === "query") {
      if (
        comp.dataFetchingSignals.includes("useEffect-fetch") ||
        (comp.hasJsx &&
          (comp.dataFetchingSignals.includes("fetch") ||
            comp.dataFetchingSignals.includes("axios")))
      ) {
        targets.push({
          file: comp.file,
          kind: "extract-query-hook",
          lineCount: comp.lineCount,
          reason:
            "Imperative fetch/axios in component — extract into a typed useQuery/useMutation hook.",
        });
      }
      continue;
    }

    if (normalized.includes("redux-to-rtk") || normalized === "state") {
      if (comp.dataFetchingSignals.includes("redux") && comp.isOversized) {
        targets.push({
          file: comp.file,
          kind: "extract-rtk-slice",
          lineCount: comp.lineCount,
          reason: `Long Redux-connected module (${String(comp.lineCount)} lines) — migrate to RTK slices/hooks.`,
        });
      }
      continue;
    }

    if (normalized.includes("css-in-js-to-tailwind") || normalized === "tailwind") {
      if (comp.frameworkPatterns.includes("styled-components") && comp.isOversized) {
        targets.push({
          file: comp.file,
          kind: "extract-tailwind-component",
          lineCount: comp.lineCount,
          reason: `Long styled-components module (${String(comp.lineCount)} lines) — convert to Tailwind utility components.`,
        });
      }
      continue;
    }

    if (normalized.includes("react")) {
      if (
        comp.frameworkPatterns.includes("forwardRef") ||
        comp.frameworkPatterns.includes("class-component")
      ) {
        targets.push({
          file: comp.file,
          kind: "modernize-react19",
          lineCount: comp.lineCount,
          reason: `Uses ${comp.frameworkPatterns.filter((p) => p === "forwardRef" || p === "class-component").join(", ")} — modernize for React 18/19.`,
        });
      } else if (comp.hasJsx && comp.isOversized) {
        targets.push({
          file: comp.file,
          kind: "split-long-component",
          lineCount: comp.lineCount,
          reason: `Oversized React component (${String(comp.lineCount)} lines) — split into modular subcomponents.`,
        });
      }
      continue;
    }

    if (comp.splitCandidate) {
      targets.push({
        file: comp.file,
        kind: "split-long-component",
        lineCount: comp.lineCount,
        reason: `Long/multi-component file (${String(comp.lineCount)} lines) — split into smaller modules.`,
      });
    }
  }

  return targets;
}

function buildArchitectureInsights(arch: ProjectArchitectureSummary): string[] {
  const insights: string[] = [];
  if (arch.components.length > 0) {
    const jsxCount = arch.components.filter((c) => c.hasJsx).length;
    const oversized = arch.components.filter((c) => c.isOversized);
    const splitCandidates = arch.components.filter((c) => c.splitCandidate);
    insights.push(
      `Analyzed ${String(arch.components.length)} source module(s) (${String(jsxCount)} JSX component file(s), ${String(oversized.length)} oversized >=150 lines, ${String(splitCandidates.length)} split candidate(s)).`,
    );
  }
  if (arch.ssrRoutes.length > 0 || arch.csrRoutes.length > 0) {
    insights.push(
      `Routes: ${String(arch.ssrRoutes.length)} SSR route(s), ${String(arch.csrRoutes.length)} CSR route(s).`,
    );
  }
  if (arch.authGuards.length > 0) {
    insights.push(
      `Auth guards/redirects: ${String(arch.authGuards.length)} pattern(s) (${[...new Set(arch.authGuards.map((g) => g.kind))].join(", ")}).`,
    );
  }
  return insights;
}

export type NestTargetVersion = "10" | "11" | "12";

const NEST_CONFIG_VERSION_BY_MAJOR: Record<NestTargetVersion, string> = {
  "10": "^3.2.0",
  "11": "^4.0.0",
  "12": "^12.0.0",
};

function applyNestVersionOverrides(
  changes: DependencyChange[],
  nestVersion: NestTargetVersion,
): DependencyChange[] {
  const coreRange = `^${nestVersion}.0.0`;
  const configRange = NEST_CONFIG_VERSION_BY_MAJOR[nestVersion];
  return changes.map((dc) => {
    if (
      dc.name === "@nestjs/core" ||
      dc.name === "@nestjs/common" ||
      dc.name === "@nestjs/platform-express" ||
      dc.name === "@nestjs/testing"
    ) {
      return { ...dc, to: coreRange };
    }
    if (dc.name === "@nestjs/config") {
      return { ...dc, to: configRange };
    }
    if (nestVersion === "10" && dc.name === "@types/express") {
      return { ...dc, to: "^4.17.21" };
    }
    return dc;
  });
}

export interface RunPlanOptions {
  projectRoot: string;
  targets?: string[];
  all?: boolean;
  safeMajorsOnly?: boolean;
  ts?: boolean;
  nestVersion?: NestTargetVersion;
  packDirs?: string[];
  scanResult?: ScanResult;
  scanOptions?: Omit<RunScanOptions, "projectRoot">;
  dryRunResolve?: boolean;
  writePlan?: boolean;
  now?: Date;
}

export async function runPlan(options: RunPlanOptions): Promise<UpgradePlan> {
  const now = options.now ?? new Date();
  const root = resolve(options.projectRoot);
  const scan =
    options.scanResult ??
    (await runScan({
      projectRoot: root,
      allowMissingLockfile: Boolean(options.targets && options.targets.length > 0),
      ...options.scanOptions,
      now,
    }));

  const baseDir = typeof import.meta.dirname === "string" ? import.meta.dirname : process.cwd();
  const defaultPacksCandidates = [
    resolve(baseDir, "../packs"),
    resolve(baseDir, "../../../packs"),
    resolve(baseDir, "../../../../packs"),
  ];
  const defaultPacksDir =
    defaultPacksCandidates.find((p) => existsSync(p)) ??
    defaultPacksCandidates[0] ??
    resolve(root, "packs");
  const packDirs = options.packDirs ?? [defaultPacksDir];
  const packs = await loadPacksFromDirs(packDirs);

  const steps: UpgradeStep[] = [];
  const warnings: string[] = [...scan.warnings];
  const rawTargets = options.targets ?? [];
  const normalizedTargets = rawTargets.map((t) => TARGET_ALIASES[t] ?? t);
  const shouldPrependExpressTs =
    Boolean(options.ts) &&
    scan.project.language !== "ts" &&
    normalizedTargets.includes("express-to-nestjs") &&
    !normalizedTargets.includes("express-js-to-ts");
  const targets = shouldPrependExpressTs ? ["express-js-to-ts", ...rawTargets] : rawTargets;
  const arch = await analyzeProjectArchitecture(root);
  const architectureInsights = buildArchitectureInsights(arch);
  const syntaxIssues = await scanSourceSyntaxIssues(root);
  if (syntaxIssues.length > 0) {
    const preview = syntaxIssues
      .slice(0, 8)
      .map((i) => `${i.file}:${String(i.line)} (${i.message})`)
      .join("; ");
    warnings.push(
      `Pre-existing source syntax issue(s) detected (${String(syntaxIssues.length)}): ${preview}`,
    );
  }

  for (const rawInputTarget of targets) {
    const rawTarget = TARGET_ALIASES[rawInputTarget] ?? rawInputTarget;
    const migrationPack = packs.find(
      (p) => p.manifest.kind === "migration" && p.manifest.id === rawTarget,
    );
    if (migrationPack) {
      if (migrationPack.manifest.status === "draft") {
        warnings.push(`Pack "${migrationPack.manifest.id}" has status "draft" (unverified).`);
      }
      const { blockers, dependencyChanges: rawDependencyChanges } = evaluatePackBlockers(
        migrationPack,
        scan,
      );
      const isExpressToNest = migrationPack.manifest.id === "express-to-nestjs";
      const targetNestVersion = isExpressToNest ? options.nestVersion : undefined;
      const dependencyChanges = targetNestVersion
        ? applyNestVersionOverrides(rawDependencyChanges, targetNestVersion)
        : rawDependencyChanges;
      if (arch.entryPoints.length > 0) {
        warnings.push(`Detected entrypoints: ${arch.entryPoints.join(", ")}.`);
      }
      if (arch.ssrRoutes.length > 0 || arch.csrRoutes.length > 0) {
        warnings.push(
          `Detected ${String(arch.ssrRoutes.length)} SSR route(s) and ${String(arch.csrRoutes.length)} CSR route(s).`,
        );
      }
      const isNextTarget = migrationPack.manifest.id.toLowerCase().includes("next");
      if (isNextTarget && arch.authGuards.length > 0) {
        blockers.push(
          `Detected ${String(arch.authGuards.length)} auth guard/redirect pattern(s) (${[...new Set(arch.authGuards.map((g) => g.kind))].join(", ")}) — verify login/dashboard redirect parity in middleware or root layout.`,
        );
      }
      if (isNextTarget && arch.clientEnvVars.length > 0) {
        blockers.push(
          `Client code reads non-NEXT_PUBLIC_ env vars (${arch.clientEnvVars.slice(0, 8).join(", ")}) — expose via NEXT_PUBLIC_ or next.config.mjs env.`,
        );
      }
      const refactorTargets = buildRefactorTargetsForTarget(migrationPack.manifest.id, arch);
      const phases = migrationPack.manifest.phases;

      if (phases && phases.length > 0) {
        let prevPhaseStepId: string | undefined;
        for (let phaseIdx = 0; phaseIdx < phases.length; phaseIdx += 1) {
          const phase = phases[phaseIdx];
          if (!phase) continue;
          const isLastPhase = phaseIdx === phases.length - 1;
          const stepId = `s${String(steps.length + 1)}`;
          const phaseTransforms = migrationPack.manifest.transforms.filter((t) =>
            phase.transformIds.includes(t.id),
          );
          steps.push({
            id: stepId,
            title: `${migrationPack.manifest.title}: ${phase.title}`,
            packId: `${migrationPack.manifest.id}:${phase.id}`,
            from: migrationPack.manifest.from,
            to: migrationPack.manifest.to,
            dependencyChanges: phase.includeDeps ? dependencyChanges : [],
            transforms: phaseTransforms.map((t) => ({
              id: t.id,
              type: t.type,
              ...(t.path !== undefined ? { path: join(migrationPack.dir, t.path) } : {}),
              ...(t.command !== undefined ? { command: t.command } : {}),
              ...(t.appliesTo !== undefined ? { appliesTo: t.appliesTo } : {}),
              risk: t.risk,
            })),
            risk: migrationPack.manifest.confidence === "low" ? "high" : "medium",
            targetRationale:
              phase.rationale ??
              `Migration phase "${phase.title}" of ${migrationPack.manifest.id} (${migrationPack.manifest.status}).`,
            blockers: prevPhaseStepId ? [] : blockers,
            dependsOn: prevPhaseStepId ? [prevPhaseStepId] : [],
            ...(isLastPhase && refactorTargets.length > 0 ? { refactorTargets } : {}),
          });
          prevPhaseStepId = stepId;
        }
        continue;
      }

      const stepId = `s${String(steps.length + 1)}`;
      const expressTsDep =
        shouldPrependExpressTs && migrationPack.manifest.id === "express-to-nestjs"
          ? steps.find((s) => s.packId === "express-js-to-ts")?.id
          : undefined;
      steps.push({
        id: stepId,
        title: migrationPack.manifest.title,
        packId: migrationPack.manifest.id,
        from: migrationPack.manifest.from,
        to: targetNestVersion ? `nestjs-${targetNestVersion}` : migrationPack.manifest.to,
        dependencyChanges,
        transforms: migrationPack.manifest.transforms.map((t) => ({
          id: t.id,
          type: t.type,
          ...(t.path !== undefined ? { path: join(migrationPack.dir, t.path) } : {}),
          ...(t.command !== undefined ? { command: t.command } : {}),
          ...(t.appliesTo !== undefined ? { appliesTo: t.appliesTo } : {}),
          risk: t.risk,
        })),
        risk: migrationPack.manifest.confidence === "low" ? "high" : "medium",
        targetRationale: `Migration pack ${migrationPack.manifest.id} (${migrationPack.manifest.status}) selected for target "${rawTarget}".`,
        blockers,
        dependsOn: expressTsDep ? [expressTsDep] : [],
        ...(refactorTargets.length > 0 ? { refactorTargets } : {}),
      });
      continue;
    }

    const directVersionPack = packs.find(
      (p) => p.manifest.kind === "version-upgrade" && p.manifest.id === rawTarget,
    );

    let subject: string;
    let targetVersion: string;
    let chain: LoadedPack[];
    if (directVersionPack) {
      subject = directVersionPack.manifest.subject;
      targetVersion = directVersionPack.manifest.to;
      chain = [directVersionPack];
    } else {
      const parsed = parseTargetSpec(rawTarget);
      subject = parsed.subject;
      targetVersion = parsed.targetVersion;
      const currentVer = getCurrentSubjectVersion(scan, subject);
      if (!currentVer) {
        warnings.push(`Could not determine current version for target "${rawTarget}".`);
        continue;
      }

      chain = findPackChain(packs, subject, currentVer, targetVersion);
      if (chain.length === 0) {
        throw new NewLeafError({
          code: "E_PACK_NOT_FOUND",
          message: `No upgrade pack path found for ${subject} from ${currentVer} to ${targetVersion}.`,
          likelyCause: "Missing pack for this version hop or already at/above target.",
          nextStep: "Check available packs in packs/ or run newleaf scan --format md.",
        });
      }
    }

    const stepRefactorTargets = buildRefactorTargetsForTarget(rawTarget, arch);
    let prevStepId: string | undefined;
    for (let chainIdx = 0; chainIdx < chain.length; chainIdx += 1) {
      const pack = chain[chainIdx];
      if (!pack) continue;
      const isLastInChain = chainIdx === chain.length - 1;
      if (pack.manifest.status === "draft") {
        warnings.push(`Pack "${pack.manifest.id}" has status "draft" (unverified).`);
      }
      const stepId = `s${String(steps.length + 1)}`;
      const { blockers, dependencyChanges } = evaluatePackBlockers(pack, scan);
      steps.push({
        id: stepId,
        title: pack.manifest.title,
        packId: pack.manifest.id,
        from: pack.manifest.from,
        to: pack.manifest.to,
        dependencyChanges,
        transforms: pack.manifest.transforms.map((t) => ({
          id: t.id,
          type: t.type,
          ...(t.path !== undefined ? { path: join(pack.dir, t.path) } : {}),
          ...(t.command !== undefined ? { command: t.command } : {}),
          ...(t.appliesTo !== undefined ? { appliesTo: t.appliesTo } : {}),
          risk: t.risk,
        })),
        risk: pack.manifest.confidence === "low" ? "high" : "medium",
        targetRationale: `Pack ${pack.manifest.id} (${pack.manifest.status}) selected for ${subject} hop toward ${targetVersion}.`,
        blockers,
        dependsOn: prevStepId ? [prevStepId] : [],
        ...(isLastInChain && stepRefactorTargets.length > 0
          ? { refactorTargets: stepRefactorTargets }
          : {}),
      });
      prevStepId = stepId;
    }
  }

  const dependencyAudit: DependencyAuditItem[] = [];
  const targetPeerVersions = new Map<string, string>();
  for (const s of steps) {
    for (const dc of s.dependencyChanges) {
      if (dc.action !== "remove") {
        targetPeerVersions.set(dc.name, dc.to);
      }
    }
  }

  // Toolchain & transitive dependency audit (e.g., transitive eslint@6.8.0 in CRA/Next.js 15 migrations)
  const hasNextjsStep = steps.some(
    (s) => s.packId === "react-to-nextjs" || s.packId.startsWith("react-to-nextjs:"),
  );
  if (hasNextjsStep && steps[0]) {
    let detectedEslintVersion: string | undefined;
    const lockEslint = scan.dependencies.find((d) => d.name === "eslint");
    if (lockEslint) {
      detectedEslintVersion = lockEslint.current;
    } else {
      try {
        const nmEslintRaw = await readFile(
          join(root, "node_modules", "eslint", "package.json"),
          "utf8",
        );
        const nmEslint = JSON.parse(nmEslintRaw) as { version?: string };
        if (nmEslint.version) detectedEslintVersion = nmEslint.version;
      } catch {
        // node_modules/eslint not present
      }
    }

    const eslintCoerced = detectedEslintVersion ? semver.coerce(detectedEslintVersion) : null;
    if (eslintCoerced && semver.major(eslintCoerced) < 8) {
      const foundationStep = steps[0];
      if (!foundationStep.dependencyChanges.some((d) => d.name === "eslint")) {
        foundationStep.dependencyChanges.push(
          { name: "eslint", to: "^8.57.1", action: "add", section: "devDependencies" },
          { name: "eslint-config-next", to: "^15.5.0", action: "add", section: "devDependencies" },
        );
        targetPeerVersions.set("eslint", "^8.57.1");
        targetPeerVersions.set("eslint-config-next", "^15.5.0");
      }
      const alt = suggestAlternativePackage("eslint", eslintCoerced.version, packs);
      dependencyAudit.push({
        name: "eslint",
        current: eslintCoerced.version,
        target: "8.57.1",
        tier: "pack-backed",
        reason: `Next.js 15 requires ESLint >= 8 (detected ${lockEslint?.kind ?? "installed"} eslint@${eslintCoerced.version}).`,
        ...(alt ? { alternative: alt } : {}),
      });
    }

    // Ensure eslint-plugin-import >= 2.31.0 when using eslint-config-next@15.x with eslint@8.x
    // (legacy lockfiles/node_modules often hoist eslint-plugin-import@2.20.x, which crashes on eslint/lib/util/glob-util)
    let detectedImportPluginVersion: string | undefined;
    const lockImportPlugin = scan.dependencies.find((d) => d.name === "eslint-plugin-import");
    if (lockImportPlugin) {
      detectedImportPluginVersion = lockImportPlugin.current;
    } else {
      try {
        const nmImportRaw = await readFile(
          join(root, "node_modules", "eslint-plugin-import", "package.json"),
          "utf8",
        );
        const nmImport = JSON.parse(nmImportRaw) as { version?: string };
        if (nmImport.version) detectedImportPluginVersion = nmImport.version;
      } catch {
        // node_modules/eslint-plugin-import not present
      }
    }
    const importPluginCoerced = detectedImportPluginVersion
      ? semver.coerce(detectedImportPluginVersion)
      : null;
    if (
      (eslintCoerced && semver.major(eslintCoerced) < 8) ||
      (importPluginCoerced && semver.lt(importPluginCoerced, "2.31.0"))
    ) {
      const foundationStep = steps[0];
      if (!foundationStep.dependencyChanges.some((d) => d.name === "eslint-plugin-import")) {
        foundationStep.dependencyChanges.push({
          name: "eslint-plugin-import",
          to: "^2.31.0",
          action: "add",
          section: "devDependencies",
        });
        targetPeerVersions.set("eslint-plugin-import", "^2.31.0");
      }
    }

    const legacyEslintConfigs = [".eslintrc", ".eslintrc.js", ".eslintrc.json", ".eslintrc.yml"];
    const foundLegacyConfigs = legacyEslintConfigs.filter((f) => existsSync(join(root, f)));
    if (foundLegacyConfigs.length > 0) {
      warnings.push(
        `Legacy ESLint config detected (${foundLegacyConfigs.join(", ")}); verify compatibility with eslint@^8.57.1 and eslint-config-next.`,
      );
    }
  }

  // Reverse peer check against all planned target versions (catches legacy packages conflicting with pack/target upgrades)
  for (const existing of scan.dependencies) {
    if ((existing.kind !== "dep" && existing.kind !== "dev") || !existing.peers) continue;
    for (const [peerName, peerRange] of Object.entries(existing.peers)) {
      const targetVerRaw = targetPeerVersions.get(peerName);
      const targetVer = targetVerRaw ? semver.coerce(targetVerRaw) : null;
      if (targetVer && !semver.satisfies(targetVer, peerRange)) {
        const conflictMsg = `Potential ERESOLVE peer conflict: ${existing.name}@${existing.current} requires ${peerName}@${peerRange}, but plan targets ${peerName}@${targetVer.version}.`;
        warnings.push(conflictMsg);
        if (!dependencyAudit.some((d) => d.name === existing.name)) {
          dependencyAudit.push({
            name: existing.name,
            current: existing.current,
            target: existing.latest,
            tier: "peer-conflict",
            reason: conflictMsg,
          });
        }
      }
    }
  }

  if (options.all) {
    const policy = options.scanOptions?.config?.policy ?? {
      minReleaseAgeDays: 7,
      allowYoungIfSecurityFix: true,
      requireProvenance: false,
    };
    const allResult = buildAllPackageSteps(
      scan,
      packs,
      policy,
      now,
      steps.length + 1,
      targetPeerVersions,
      Boolean(options.safeMajorsOnly),
    );
    steps.push(...allResult.steps);
    warnings.push(...allResult.warnings);
    for (const item of allResult.dependencyAudit) {
      const idx = dependencyAudit.findIndex((d) => d.name === item.name);
      const existingItem = dependencyAudit[idx];
      if (!existingItem) {
        dependencyAudit.push(item);
      } else if (item.alternative && !existingItem.alternative) {
        dependencyAudit[idx] = { ...existingItem, alternative: item.alternative };
      }
    }
  }

  if (options.dryRunResolve && scan.project.packageManager === "npm") {
    const allPlannedChanges = steps.flatMap((s) => s.dependencyChanges);
    if (allPlannedChanges.length > 0 && existsSync(join(root, "package.json"))) {
      const tempDir = await mkdtemp(join(tmpdir(), "newleaf-dry-resolve-"));
      try {
        await cp(join(root, "package.json"), join(tempDir, "package.json"));
        if (existsSync(join(root, "package-lock.json"))) {
          await cp(join(root, "package-lock.json"), join(tempDir, "package-lock.json"));
        }
        await updatePackageJsonDeps(tempDir, allPlannedChanges);
        try {
          const dryRes = await runCommand("npm", ["install", "--package-lock-only", "--dry-run"], {
            cwd: tempDir,
            timeoutMs: 300_000,
            throwOnNonZero: false,
          });
          if (dryRes.exitCode !== 0) {
            const errDetail = `${dryRes.stderr}\n${dryRes.stdout}`.trim().slice(0, 500);
            warnings.push(`Dry-run dependency resolution reported issues: ${errDetail}`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`Dry-run dependency resolution did not complete: ${msg}`);
        }
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  }

  const dedupedIssues = Array.from(
    new Map(syntaxIssues.map((i) => [`${i.file}:${String(i.line)}:${i.message}`, i])).values(),
  );

  const plan: UpgradePlan = {
    createdAt: now.toISOString(),
    targets: options.all ? [...targets, "--all"] : targets,
    steps,
    warnings,
    ...(architectureInsights.length > 0 ? { architectureInsights } : {}),
    ...(arch.tsReadiness ? { tsReadiness: arch.tsReadiness } : {}),
    ...(arch.migrationBreakages ? { migrationBreakages: arch.migrationBreakages } : {}),
    ...(dedupedIssues.length > 0 ? { preExistingIssues: dedupedIssues } : {}),
    ...(dependencyAudit.length > 0 ? { dependencyAudit } : {}),
  };
  UpgradePlanSchema.parse(plan);

  if (options.writePlan !== false) {
    const planPath = join(root, ".newleaf", "plan.json");
    const planMdPath = join(root, ".newleaf", "plan.md");
    const statePath = join(root, ".newleaf", "state.json");
    await mkdir(dirname(planPath), { recursive: true });
    await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    await writeFile(planMdPath, renderUpgradePlanMarkdown(plan), "utf8");
    await rm(statePath, { force: true });
  }

  return plan;
}

export function renderPlanTerminal(plan: UpgradePlan): string {
  const lines: string[] = [];
  lines.push(`Upgrade Plan (${plan.targets.join(", ") || "none"})`);
  lines.push(`Steps: ${String(plan.steps.length)}`);
  lines.push("");

  for (const step of plan.steps) {
    const deps = step.dependsOn.length > 0 ? ` (after ${step.dependsOn.join(", ")})` : "";
    lines.push(`  [${step.id}] ${step.title} [${step.packId}]${deps}`);
    lines.push(`       Rationale: ${step.targetRationale}`);
    if (step.dependencyChanges.length > 0) {
      lines.push(
        `       Deps: ${step.dependencyChanges.map((d) => `${d.name}@${d.to}`).join(", ")}`,
      );
    }
    for (const blocker of step.blockers) {
      lines.push(`       BLOCKER: ${blocker}`);
    }
    if (step.refactorTargets && step.refactorTargets.length > 0) {
      lines.push(`       Refactor Targets (${String(step.refactorTargets.length)}):`);
      for (const rt of step.refactorTargets.slice(0, 10)) {
        lines.push(
          `         - [${rt.kind}] ${rt.file} (${String(rt.lineCount)} lines): ${rt.reason}`,
        );
      }
    }
  }

  if (plan.tsReadiness) {
    const ts = plan.tsReadiness;
    const fc = ts.fileCounts;
    const isBackendOnlyPlan = plan.targets.some((t) =>
      /^(express-|nestjs-)/i.test(t),
    );
    lines.push("");
    lines.push("TypeScript Readiness Inventory:");
    lines.push(
      `  * Source files: ${String(fc.js)} .js, ${String(fc.jsx)} .jsx, ${String(fc.ts)} .ts, ${String(fc.tsx)} .tsx, ${String(fc.cjs)} .cjs, ${String(fc.mjs)} .mjs`,
    );
    if (!isBackendOnlyPlan && ts.cjsFiles.length > 0) {
      lines.push(`  * CommonJS modules to convert to ESM: ${String(ts.cjsFiles.length)}`);
    }
    if (!isBackendOnlyPlan && ts.propTypesFiles.length > 0) {
      lines.push(
        `  * PropTypes/defaultProps -> interface targets: ${String(ts.propTypesFiles.length)}`,
      );
    }
    if (!isBackendOnlyPlan && ts.classComponentFiles.length > 0) {
      lines.push(
        `  * Class components needing Props/State interfaces: ${String(ts.classComponentFiles.length)}`,
      );
    }
    if (!isBackendOnlyPlan && ts.untypedHookHotspots.length > 0) {
      lines.push(
        `  * Untyped hook/event hotspots: ${String(ts.untypedHookHotspots.length)} file(s)`,
      );
    }
    if (ts.missingTypesPackages.length > 0) {
      lines.push(`  * Missing @types/* packages: ${ts.missingTypesPackages.join(", ")}`);
    }
    if (!isBackendOnlyPlan && ts.windowGlobals.length > 0) {
      lines.push(`  * Window/SDK globals needing global.d.ts: ${ts.windowGlobals.join(", ")}`);
    }
  }

  if (plan.migrationBreakages) {
    const mb = plan.migrationBreakages;
    const hasBreakages =
      mb.routeGroups.length > 0 ||
      mb.monolithicSplits.length > 0 ||
      mb.suspenseRouterFiles.length > 0 ||
      mb.navLinkActiveFiles.length > 0 ||
      mb.connectHocFiles.length > 0 ||
      mb.envKeyRenameNeeded.length > 0 ||
      mb.browserOnlyDynamicFiles.length > 0 ||
      mb.legacyBundlerPatterns.length > 0;
    if (hasBreakages) {
      lines.push("");
      lines.push("Next.js Architecture & Breakage Map:");
      if (mb.routeGroups.length > 0) {
        lines.push(
          `  * Route groups: ${mb.routeGroups.map((g) => `${g.group} (${String(g.routes.length)})`).join(", ")}`,
        );
      }
      if (mb.monolithicSplits.length > 0) {
        lines.push(
          `  * Monolithic components (>=300 lines) to split: ${String(mb.monolithicSplits.length)}`,
        );
      }
      if (mb.suspenseRouterFiles.length > 0) {
        lines.push(
          `  * useSearchParams/useLocation needing <Suspense>: ${String(mb.suspenseRouterFiles.length)} file(s)`,
        );
      }
      if (mb.navLinkActiveFiles.length > 0) {
        lines.push(
          `  * NavLink activeClassName/isActive needing usePathname(): ${String(mb.navLinkActiveFiles.length)} file(s)`,
        );
      }
      if (mb.connectHocFiles.length > 0) {
        lines.push(
          `  * Redux connect() HOCs needing "use client": ${String(mb.connectHocFiles.length)} file(s)`,
        );
      }
      if (mb.envKeyRenameNeeded.length > 0) {
        lines.push(
          `  * .env keys needing NEXT_PUBLIC_ rename: ${mb.envKeyRenameNeeded.join(", ")}`,
        );
      }
      if (mb.browserOnlyDynamicFiles.length > 0) {
        lines.push(
          `  * Browser-only libs needing next/dynamic({ ssr: false }): ${String(mb.browserOnlyDynamicFiles.length)} file(s)`,
        );
      }
      if (mb.legacyBundlerPatterns.length > 0) {
        lines.push(
          `  * Legacy bundler patterns: ${String(mb.legacyBundlerPatterns.length)} occurrence(s)`,
        );
      }
      if (mb.authAndMiddleware) {
        const am = mb.authAndMiddleware;
        if (am.protectedRoutes.length > 0 || am.authStorageKeys.length > 0) {
          lines.push(
            `  * Auth & Middleware: ${String(am.protectedRoutes.length)} protected route(s), ${String(am.authStorageKeys.length)} storage/cookie key(s), ${String(am.loginRedirects.length)} redirect target(s)`,
          );
        }
      }
      if (mb.serverAndApi && mb.serverAndApi.entryFiles.length > 0) {
        const sa = mb.serverAndApi;
        lines.push(
          `  * Server & API: ${sa.entryFiles.join(", ")} (${String(sa.expressRoutes.length)} route(s), ${String(sa.proxyTargets.length)} proxy target(s))`,
        );
      }
      if (mb.htmlScriptsAndHead?.htmlFile) {
        const hs = mb.htmlScriptsAndHead;
        const htmlFile = hs.htmlFile ?? "";
        lines.push(
          `  * HTML Scripts & Head (${htmlFile}): ${String(hs.externalScripts.length)} external script(s), ${String(hs.inlineScriptCount)} inline, ${String(hs.fontLinks.length)} font link(s)`,
        );
      }
      if (mb.ssrStateRisks) {
        const sr = mb.ssrStateRisks;
        if (sr.storeSingletons.length > 0 || sr.topLevelBrowserReads.length > 0) {
          lines.push(
            `  * SSR State Risks: ${String(sr.storeSingletons.length)} store singleton(s), ${String(sr.topLevelBrowserReads.length)} top-level browser global read(s)`,
          );
        }
      }
      if (mb.cssAndAssets) {
        const ca = mb.cssAndAssets;
        if (
          ca.nonLayoutGlobalCss.length > 0 ||
          ca.webpackTildeImports.length > 0 ||
          ca.requireAssetCalls.length > 0 ||
          ca.rawImgTagFiles.length > 0
        ) {
          lines.push(
            `  * CSS & Assets: ${String(ca.nonLayoutGlobalCss.length)} non-layout CSS import(s), ${String(ca.webpackTildeImports.length)} ~ tilde import(s), ${String(ca.requireAssetCalls.length)} require(asset), ${String(ca.rawImgTagFiles.length)} file(s) with <img>`,
          );
        }
      }
    }
  }

  if (plan.dependencyAudit && plan.dependencyAudit.length > 0) {
    const counts = { "pack-backed": 0, "safe-minor": 0, "major-gated": 0, "peer-conflict": 0 };
    for (const item of plan.dependencyAudit) counts[item.tier] += 1;
    lines.push("");
    lines.push("Dependency Upgrade Audit:");
    lines.push(
      `  * ${String(counts["pack-backed"])} pack-backed, ${String(counts["safe-minor"])} safe-minor, ${String(counts["major-gated"])} major-gated (no codemod), ${String(counts["peer-conflict"])} peer-conflict/deprecated`,
    );
  }

  if (plan.architectureInsights && plan.architectureInsights.length > 0) {
    lines.push("");
    lines.push("Architecture Insights:");
    for (const insight of plan.architectureInsights) {
      lines.push(`  * ${insight}`);
    }
  }

  if (plan.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const w of plan.warnings) {
      lines.push(`  ! ${w}`);
    }
  }

  lines.push("");
  lines.push("Full per-file plan written to .newleaf/plan.md");

  return `${lines.join("\n")}\n`;
}

export function renderUpgradePlanMarkdown(plan: UpgradePlan): string {
  const md: string[] = [];
  md.push(`# Upgrade Plan (${plan.targets.join(", ") || "none"})`);
  md.push("");
  md.push(`- **Generated:** ${plan.createdAt}`);
  md.push(`- **Steps:** ${String(plan.steps.length)}`);
  md.push("");

  md.push("## Execution Steps");
  md.push("");
  for (const step of plan.steps) {
    const deps = step.dependsOn.length > 0 ? ` _(after ${step.dependsOn.join(", ")})_` : "";
    md.push(`### [${step.id}] ${step.title} (\`${step.packId}\`)${deps}`);
    md.push(`- **Rationale:** ${step.targetRationale}`);
    if (step.dependencyChanges.length > 0) {
      md.push(
        `- **Dependencies:** ${step.dependencyChanges.map((d) => `\`${d.name}@${d.to}\``).join(", ")}`,
      );
    }
    if (step.blockers.length > 0) {
      for (const blocker of step.blockers) {
        md.push(`- **Blocker:** ${blocker}`);
      }
    }
    if (step.refactorTargets && step.refactorTargets.length > 0) {
      md.push("");
      md.push(`#### Refactor Targets (${String(step.refactorTargets.length)})`);
      md.push("");
      md.push("| Kind | File | Lines | Reason |");
      md.push("|------|------|------:|--------|");
      for (const rt of step.refactorTargets) {
        md.push(`| \`${rt.kind}\` | \`${rt.file}\` | ${String(rt.lineCount)} | ${rt.reason} |`);
      }
    }
    md.push("");
  }

  if (plan.tsReadiness) {
    const ts = plan.tsReadiness;
    const fc = ts.fileCounts;
    md.push("## TypeScript Readiness Inventory");
    md.push("");
    md.push(
      `- **Source files:** ${String(fc.js)} \`.js\`, ${String(fc.jsx)} \`.jsx\`, ${String(fc.ts)} \`.ts\`, ${String(fc.tsx)} \`.tsx\`, ${String(fc.cjs)} \`.cjs\`, ${String(fc.mjs)} \`.mjs\``,
    );
    if (ts.missingTypesPackages.length > 0) {
      md.push(
        `- **Missing \`@types/*\` packages:** ${ts.missingTypesPackages.map((p) => `\`${p}\``).join(", ")}`,
      );
    }
    if (ts.windowGlobals.length > 0) {
      md.push(
        `- **Window/SDK globals (\`global.d.ts\`):** ${ts.windowGlobals.map((g) => `\`${g}\``).join(", ")}`,
      );
    }
    if (ts.cjsFiles.length > 0) {
      md.push(
        `- **CommonJS modules (${String(ts.cjsFiles.length)}):** ${ts.cjsFiles
          .slice(0, 50)
          .map((f) => `\`${f}\``)
          .join(", ")}`,
      );
    }
    if (ts.classComponentFiles.length > 0) {
      md.push(
        `- **Class components (${String(ts.classComponentFiles.length)}):** ${ts.classComponentFiles
          .slice(0, 50)
          .map((f) => `\`${f}\``)
          .join(", ")}`,
      );
    }
    md.push("");
  }

  if (plan.migrationBreakages) {
    const mb = plan.migrationBreakages;
    md.push("## Next.js Architecture & Breakage Map");
    md.push("");
    if (mb.routeGroups.length > 0) {
      for (const rg of mb.routeGroups) {
        md.push(
          `- **Route group \`${rg.group}\` (${String(rg.routes.length)}):** ${rg.routes.map((r) => `\`${r}\``).join(", ")}`,
        );
      }
    }
    if (mb.authAndMiddleware) {
      const am = mb.authAndMiddleware;
      md.push(
        `- **Auth & Middleware:** ${String(am.protectedRoutes.length)} protected route(s), storage/cookie keys: ${am.authStorageKeys.map((k) => `\`${k}\``).join(", ") || "none"}, redirects: ${am.loginRedirects.map((r) => `\`${r}\``).join(", ") || "none"}`,
      );
    }
    if (mb.serverAndApi && mb.serverAndApi.entryFiles.length > 0) {
      const sa = mb.serverAndApi;
      md.push(
        `- **Server & API (${sa.entryFiles.map((f) => `\`${f}\``).join(", ")}):** ${String(sa.expressRoutes.length)} route(s), proxies: ${sa.proxyTargets.map((p) => `\`${p}\``).join(", ") || "none"}`,
      );
    }
    if (mb.htmlScriptsAndHead?.htmlFile) {
      const hs = mb.htmlScriptsAndHead;
      const htmlFile = hs.htmlFile ?? "";
      md.push(
        `- **HTML Head & Scripts (\`${htmlFile}\`):** ${String(hs.externalScripts.length)} external script(s), ${String(hs.inlineScriptCount)} inline script(s), ${String(hs.fontLinks.length)} font link(s), ${String(hs.metaTagsCount)} meta tag(s)`,
      );
      for (const s of hs.externalScripts) {
        md.push(`  - \`${s.src}\` (${s.asyncOrDefer ? "async/defer" : "blocking"})`);
      }
    }
    if (mb.ssrStateRisks) {
      const sr = mb.ssrStateRisks;
      if (sr.storeSingletons.length > 0) {
        md.push(
          `- **Redux/Store singletons:** ${sr.storeSingletons.map((f) => `\`${f}\``).join(", ")}`,
        );
      }
      if (sr.topLevelBrowserReads.length > 0) {
        md.push(
          `- **Top-level browser global reads (${String(sr.topLevelBrowserReads.length)}):**`,
        );
        for (const hit of sr.topLevelBrowserReads) {
          md.push(`  - \`${hit.file}:${String(hit.line)}\` (\`${hit.symbol}\`)`);
        }
      }
    }
    if (mb.cssAndAssets) {
      const ca = mb.cssAndAssets;
      md.push(
        `- **CSS & Assets:** ${String(ca.nonLayoutGlobalCss.length)} non-layout CSS import(s), ${String(ca.webpackTildeImports.length)} \`~\` import(s), ${String(ca.requireAssetCalls.length)} \`require(asset)\` call(s), ${String(ca.rawImgTagFiles.length)} file(s) with \`<img>\`, aliases: ${ca.pathAliases.map((a) => `\`${a}\``).join(", ") || "none"}`,
      );
    }
    if (mb.envKeyRenameNeeded.length > 0) {
      md.push(
        `- **Env keys needing \`NEXT_PUBLIC_\`:** ${mb.envKeyRenameNeeded.map((k) => `\`${k}\``).join(", ")}`,
      );
    }
    if (mb.browserOnlyDynamicFiles.length > 0) {
      md.push(
        `- **Browser-only libs (\`next/dynamic\`):** ${mb.browserOnlyDynamicFiles.map((f) => `\`${f}\``).join(", ")}`,
      );
    }
    md.push("");
  }

  if (plan.dependencyAudit && plan.dependencyAudit.length > 0) {
    md.push(`## Dependency Upgrade Audit (${String(plan.dependencyAudit.length)})`);
    md.push("");
    md.push("| Package | Current | Target | Tier | Reason | Alternative |");
    md.push("|---------|---------|--------|------|--------|-------------|");
    for (const dep of plan.dependencyAudit) {
      const altText = dep.alternative ? dep.alternative.replace(/\|/g, "\\|") : "—";
      md.push(
        `| \`${dep.name}\` | \`${dep.current}\` | \`${dep.target}\` | \`${dep.tier}\` | ${dep.reason.replace(/\|/g, "\\|")} | ${altText} |`,
      );
    }
    md.push("");
  }

  if (plan.preExistingIssues && plan.preExistingIssues.length > 0) {
    md.push(`## Pre-Existing Source Issues (${String(plan.preExistingIssues.length)})`);
    md.push("");
    md.push("| File | Line | Issue |");
    md.push("|------|-----:|-------|");
    for (const issue of plan.preExistingIssues) {
      md.push(
        `| \`${issue.file}\` | ${String(issue.line)} | ${issue.message.replace(/\|/g, "\\|")} |`,
      );
    }
    md.push("");
  }

  if (plan.warnings.length > 0) {
    md.push("## Warnings");
    md.push("");
    for (const w of plan.warnings) {
      md.push(`- ${w}`);
    }
    md.push("");
  }

  return `${md.join("\n")}\n`;
}
