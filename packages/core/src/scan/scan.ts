import { loadConfig, type NewLeafConfig } from "../config.js";
import { DiskCache } from "../data/cache.js";
import { HttpEndOfLifeClient, type EndOfLifeClient } from "../data/endoflife.js";
import { parseLockfile } from "../data/lockfile.js";
import { HttpOsvClient, type OsvClient } from "../data/osv.js";
import { HttpRegistryClient, type RegistryClient } from "../data/registry.js";
import { detectProject } from "../project/detect.js";
import { ensureNewLeafGitignored } from "../project/gitignore.js";
import type { AuditInventoryItem, DependencyInfo, ScanResult } from "../types.js";
import { discoverPaths } from "./paths.js";
import { buildExposureSummary, scoreFindings } from "./risk.js";
import { scanDependencies, scanNodeVersions } from "./scanners.js";

export interface RunScanOptions {
  projectRoot: string;
  config?: NewLeafConfig;
  offline?: boolean;
  allowMissingLockfile?: boolean;
  registryClient?: RegistryClient;
  osvClient?: OsvClient;
  eolClient?: EndOfLifeClient;
  onProgress?: (message: string) => void;
  now?: Date;
}

export async function runScan(options: RunScanOptions): Promise<ScanResult> {
  const now = options.now ?? new Date();
  const progress = options.onProgress;
  const config = options.config ?? (await loadConfig(options.projectRoot));
  const cache = new DiskCache(options.projectRoot);
  const offline = options.offline ?? false;

  const registryClient = options.registryClient ?? new HttpRegistryClient({ cache, offline });
  const osvClient = options.osvClient ?? new HttpOsvClient({ cache, offline });
  const eolClient = options.eolClient ?? new HttpEndOfLifeClient({ cache, offline });

  progress?.("Detecting project and lockfile...");
  await ensureNewLeafGitignored(options.projectRoot);
  const { context, packageJson, stacks } = await detectProject(options.projectRoot);
  const baseDeps = await parseLockfile(context.root, context.packageManager, packageJson, {
    ...(options.allowMissingLockfile !== undefined
      ? { allowMissingLockfile: options.allowMissingLockfile }
      : {}),
  });

  progress?.(`Scanning ${String(baseDeps.length)} packages (OSV, EOL, npm registry)...`);
  let completedMeta = 0;
  const totalDeps = baseDeps.length;

  const [nodeCycles, vulnsByPkg, enrichedDeps] = await Promise.all([
    eolClient.getNodeCycles(),
    osvClient.queryBatch(baseDeps.map((d) => ({ name: d.name, version: d.current }))),
    Promise.all(
      baseDeps.map(async (dep): Promise<DependencyInfo> => {
        const meta = await registryClient.getPackageSummary(dep.name, dep.current);
        completedMeta += 1;
        if (completedMeta % 50 === 0 || completedMeta === totalDeps) {
          progress?.(`Fetched npm metadata (${String(completedMeta)}/${String(totalDeps)})...`);
        }
        if (!meta) return dep;
        return {
          ...dep,
          latest: meta.latest,
          ...(meta.deprecated !== undefined ? { deprecated: meta.deprecated } : {}),
          ...(meta.lastPublish !== undefined ? { lastPublish: meta.lastPublish } : {}),
          ...(meta.latestPublishedAt !== undefined
            ? { latestPublishedAt: meta.latestPublishedAt }
            : {}),
          ...(meta.engines !== undefined ? { engines: meta.engines } : {}),
          ...(meta.peers !== undefined ? { peers: meta.peers } : {}),
          hasProvenance: meta.hasProvenance,
          ...(meta.installScripts.length > 0 ? { installScripts: meta.installScripts } : {}),
          maintainersChanged: meta.maintainersChanged,
        };
      }),
    ),
  ]);

  const primaryNodeHint = context.nodeVersionSources[0]?.value;
  const nodeFindings = scanNodeVersions(context, nodeCycles, now);
  const depFindings = scanDependencies(
    enrichedDeps,
    vulnsByPkg,
    config.policy,
    primaryNodeHint,
    now,
  );
  const findings = [...nodeFindings, ...depFindings];
  const riskScores = scoreFindings(findings);
  const exposure = buildExposureSummary(enrichedDeps, findings);
  const suggestedPaths = discoverPaths(context, stacks, enrichedDeps, findings);

  const inventory: AuditInventoryItem[] = enrichedDeps.map((dep) => {
    const vulns = vulnsByPkg.get(`${dep.name}@${dep.current}`) ?? [];
    const supplyFlags = findings
      .filter((f) => f.kind === "supply_chain" && f.subject === dep.name)
      .flatMap((f) => f.evidence);
    return {
      name: dep.name,
      kind: dep.kind,
      currentVersion: dep.current,
      wantedRange: dep.range,
      latestVersion: dep.latest,
      advisories: vulns.map((v) => v.id),
      ...(dep.deprecated !== undefined ? { deprecated: dep.deprecated } : {}),
      hasNativeBuild: dep.hasNativeBuild,
      supplyChainFlags: supplyFlags,
    };
  });

  const warnings: string[] = [];
  if (!context.scripts.test) {
    warnings.push(
      "No 'test' script found in package.json; upgrade verification confidence will be lower.",
    );
  }

  return {
    scannedAt: now.toISOString(),
    project: context,
    stacks,
    dependencies: enrichedDeps,
    inventory,
    findings,
    riskScores,
    exposure,
    suggestedPaths,
    warnings,
  };
}
