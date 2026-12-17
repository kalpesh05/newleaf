import { z } from "zod";

import type { MigrationBreakageSummary, TsReadinessSummary } from "./project/architecture.js";
import type { SourceSyntaxIssue } from "./scan/syntax-preflight.js";

export const SeveritySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export type Severity = z.infer<typeof SeveritySchema>;

export interface NodeVersionSource {
  source: string;
  value: string;
}

export interface ProjectContext {
  root: string;
  packageManager: "npm" | "yarn" | "pnpm";
  workspaces: string[];
  nodeVersionSources: NodeVersionSource[];
  scripts: Record<string, string>;
  language: "js" | "ts" | "mixed";
}

export interface DependencyInfo {
  name: string;
  current: string;
  range: string;
  latest: string;
  kind: "dep" | "dev" | "peer" | "optional" | "transitive";
  deprecated?: string;
  lastPublish?: string;
  hasNativeBuild: boolean;
  engines?: string;
  peers?: Record<string, string>;
  latestPublishedAt?: string;
  hasProvenance?: boolean;
  installScripts?: string[];
  maintainersChanged?: boolean;
}

export type FindingKind =
  "outdated" | "vulnerable" | "eol" | "deprecated" | "incompatible" | "supply_chain";

export interface Finding {
  id: string;
  kind: FindingKind;
  severity: Severity;
  subject: string;
  message: string;
  evidence: string[];
  suggestedStepIds: string[];
}

export interface TransformRef {
  id: string;
  type: "jscodeshift" | "ts-morph" | "external-cli" | "builtin";
  path?: string;
  command?: string;
  appliesTo?: string[];
  risk: Severity;
}

export type RefactorKind =
  | "split-server-client"
  | "split-long-component"
  | "split-controller-service"
  | "extract-query-hook"
  | "extract-rtk-slice"
  | "extract-tailwind-component"
  | "modernize-react19"
  | "next-image"
  | "next-metadata"
  | "server-data-fetch";

export interface RefactorTarget {
  file: string;
  kind: RefactorKind;
  lineCount: number;
  reason: string;
  suggestedOutputFiles?: string[];
}

export interface DependencyChange {
  name: string;
  to: string;
  action?: "add" | "update" | "remove" | undefined;
  section?: "dependencies" | "devDependencies" | undefined;
}

export interface UpgradeStep {
  id: string;
  title: string;
  packId: string;
  from: string;
  to: string;
  dependencyChanges: DependencyChange[];
  transforms: TransformRef[];
  risk: Severity;
  targetRationale: string;
  blockers: string[];
  dependsOn: string[];
  refactorTargets?: RefactorTarget[];
}

export interface DependencyAuditItem {
  name: string;
  current: string;
  target: string;
  tier: "pack-backed" | "safe-minor" | "major-gated" | "peer-conflict";
  reason: string;
  alternative?: string;
}

export interface UpgradePlan {
  createdAt: string;
  targets: string[];
  steps: UpgradeStep[];
  warnings: string[];
  architectureInsights?: string[];
  tsReadiness?: TsReadinessSummary;
  migrationBreakages?: MigrationBreakageSummary;
  preExistingIssues?: SourceSyntaxIssue[];
  dependencyAudit?: DependencyAuditItem[];
}

export interface VerifyFailure {
  file?: string;
  line?: number;
  message: string;
}

export interface VerifyResult {
  verifier: string;
  status: "pass" | "fail" | "skipped";
  command?: string | undefined;
  durationMs: number;
  logPath: string;
  failures: VerifyFailure[];
}

export interface StepResult {
  stepId: string;
  branch: string;
  status: "success" | "partial" | "failed" | "rolled_back";
  commits: string[];
  verify: VerifyResult[];
  repairAttempts: number;
  unresolved: string[];
  dryRunPreview?: string;
}

export interface CommandResult {
  command: string;
  args: string[];
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface StackSignal {
  id: string;
  name: string;
  kind: "runtime" | "framework" | "bundler" | "language" | "test";
  version?: string;
  evidence: string[];
}

export interface RiskBreakdown {
  findingId: string;
  score: number;
  reasons: string[];
}

export interface ExposureSummary {
  totalPackages: number;
  directPackages: number;
  transitivePackages: number;
  outdatedCount: number;
  majorBehindCount: number;
  vulnerableCount: number;
  criticalOrHighVulnerabilities: number;
  eolNodeCount: number;
  deprecatedCount: number;
  incompatibleCount: number;
  supplyChainFlagsCount: number;
  nativeModuleCount: number;
  overallGrade: "A" | "B" | "C" | "D" | "F";
  gradeReason: string;
}

export interface SuggestedPath {
  id: string;
  title: string;
  kind: "version-upgrade" | "migration" | "audit";
  target: string;
  command: string;
  reason: string;
  priority: Severity;
}

export interface AuditInventoryItem {
  name: string;
  kind: DependencyInfo["kind"] | "runtime";
  currentVersion: string;
  wantedRange: string;
  latestVersion: string;
  advisories: string[];
  deprecated?: string;
  hasNativeBuild: boolean;
  supplyChainFlags: string[];
}

export interface ScanResult {
  scannedAt: string;
  project: ProjectContext;
  stacks: StackSignal[];
  dependencies: DependencyInfo[];
  inventory: AuditInventoryItem[];
  findings: Finding[];
  riskScores: RiskBreakdown[];
  exposure: ExposureSummary;
  suggestedPaths: SuggestedPath[];
  warnings: string[];
}
