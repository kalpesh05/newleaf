import type {
  DependencyInfo,
  Finding,
  ProjectContext,
  StackSignal,
  SuggestedPath,
} from "../types.js";

export function discoverPaths(
  project: ProjectContext,
  stacks: StackSignal[],
  dependencies: DependencyInfo[],
  findings: Finding[],
): SuggestedPath[] {
  const paths: SuggestedPath[] = [];
  const stackIds = new Set(stacks.map((s) => s.id));
  const hasEolNode = findings.some((f) => f.kind === "eol");
  const hasOutdated = findings.some((f) => f.kind === "outdated" || f.kind === "vulnerable");

  paths.push({
    id: "audit-inventory",
    title: "Full Security Audit & Dependency Inventory",
    kind: "audit",
    target: "audit",
    command: "newleaf scan --format md",
    reason: `Audited ${String(dependencies.length)} resolved packages and ${String(project.nodeVersionSources.length)} runtime declarations.`,
    priority: findings.some((f) => f.severity === "critical" || f.severity === "high")
      ? "high"
      : "info",
  });

  if (hasEolNode || stackIds.has("node")) {
    paths.push({
      id: "upgrade-node-lts",
      title: "Upgrade Node.js Runtime to Active LTS",
      kind: "version-upgrade",
      target: "node@24",
      command: "newleaf plan node@24",
      reason: hasEolNode
        ? "Detected an end-of-life Node.js version."
        : "Keep Node.js runtime aligned with active LTS releases.",
      priority: hasEolNode ? "critical" : "medium",
    });
  }

  if (hasOutdated) {
    paths.push({
      id: "upgrade-all-packages",
      title: "Upgrade All Outdated Packages Safely",
      kind: "version-upgrade",
      target: "all",
      command: "newleaf plan --all",
      reason:
        "Plan safe patch/minor batches and sequenced major upgrades respecting cooldown and compatibility.",
      priority: "medium",
    });
  }

  const expressProdDep = dependencies.some((d) => d.name === "express" && d.kind === "dep");
  const isFrontendApp = stackIds.has("react") || stackIds.has("nextjs");

  if (stackIds.has("express") && expressProdDep && !isFrontendApp && project.language !== "ts") {
    paths.push({
      id: "migrate-express-ts",
      title: "Migrate Express JavaScript Server to TypeScript",
      kind: "migration",
      target: "express-ts",
      command: "newleaf plan --target express-js-to-ts",
      reason:
        "Detected Express with JavaScript/mixed files; gradual TypeScript migration is available.",
      priority: "medium",
    });
  }

  if (stackIds.has("express") && expressProdDep && !isFrontendApp && !stackIds.has("nestjs")) {
    paths.push({
      id: "migrate-express-nestjs",
      title: "Migrate Express Backend to NestJS (Guided Slices)",
      kind: "migration",
      target: "nestjs",
      command: "newleaf plan --target express-to-nestjs",
      reason: "Detected Express backend; strangler-pattern NestJS migration is available.",
      priority: "low",
    });
  }

  if (stackIds.has("nestjs")) {
    paths.push({
      id: "upgrade-nestjs",
      title: "Upgrade NestJS Framework & Companions",
      kind: "version-upgrade",
      target: "nestjs@11",
      command: "newleaf plan nestjs@11",
      reason: "Detected NestJS (@nestjs/core); step-by-step major upgrade path is available.",
      priority: "medium",
    });
  }

  if (stackIds.has("react") && !stackIds.has("nextjs")) {
    if (stackIds.has("cra")) {
      paths.push({
        id: "migrate-cra-vite",
        title: "Migrate Create React App to Vite",
        kind: "migration",
        target: "cra-to-vite",
        command: "newleaf plan --target cra-to-vite",
        reason:
          "Detected Create React App (react-scripts), which is sunset; migrate to Vite for active maintenance and fast builds.",
        priority: "high",
      });
    }
    paths.push({
      id: "upgrade-react",
      title: "Upgrade React & Companion Libraries",
      kind: "version-upgrade",
      target: "react@19",
      command: "newleaf plan react@19",
      reason: "Detected React; step-by-step major upgrade path is available.",
      priority: "medium",
    });
    paths.push({
      id: "migrate-react-ssr",
      title: "Convert React CSR App to SSR",
      kind: "migration",
      target: "react-ssr",
      command: "newleaf plan --target react-csr-to-ssr",
      reason: "Detected client-rendered React app without Next.js.",
      priority: "low",
    });
    paths.push({
      id: "migrate-react-nextjs",
      title: "Migrate React App to Next.js",
      kind: "migration",
      target: "nextjs",
      command: "newleaf plan --target react-to-nextjs",
      reason: "Detected React app; guided route-by-route Next.js migration is available.",
      priority: "low",
    });
  }

  if (stackIds.has("nextjs")) {
    paths.push({
      id: "upgrade-nextjs",
      title: "Upgrade Next.js & React Companions",
      kind: "version-upgrade",
      target: "next@16",
      command: "newleaf plan next@16",
      reason:
        "Detected Next.js; step-by-step major upgrade path with codemod integration is available.",
      priority: "medium",
    });
  }

  return paths;
}
