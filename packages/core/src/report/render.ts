import type { ScanResult, Severity, UpgradePlan } from "../types.js";

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export function renderScanTerminal(
  result: ScanResult,
  options: { verbose?: boolean } = {},
): string {
  const verbose = options.verbose ?? false;
  const lines: string[] = [];
  const nodeLabel =
    result.project.nodeVersionSources.length > 0
      ? result.project.nodeVersionSources.map((s) => `${s.source}=${s.value}`).join(", ")
      : "unspecified";

  lines.push(
    `Project: ${result.project.root} (${result.project.packageManager}, ${result.project.language}, Node: ${nodeLabel})`,
  );
  lines.push(
    `Scanned ${String(result.exposure.totalPackages)} packages (${String(result.exposure.directPackages)} direct, ${String(result.exposure.transitivePackages)} transitive) | Grade: ${result.exposure.overallGrade} — ${result.exposure.gradeReason}`,
  );
  lines.push("");

  if (result.findings.length === 0) {
    lines.push("No issues found.");
  } else {
    lines.push("Findings:");
    const sorted = [...result.findings].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
    );
    let hiddenInfoCount = 0;
    for (const f of sorted) {
      if (!verbose && f.severity === "info") {
        hiddenInfoCount += 1;
        continue;
      }
      lines.push(`  ${f.severity.toUpperCase().padEnd(8)} ${f.subject.padEnd(24)} ${f.message}`);
    }
    if (hiddenInfoCount > 0) {
      lines.push(
        `  INFO     (+${String(hiddenInfoCount)} supply-chain/info notices hidden; pass --verbose or see .newleaf/reports/scan.md)`,
      );
    }
  }

  if (result.suggestedPaths.length > 0) {
    lines.push("");
    lines.push("Suggested Upgrade & Migration Paths:");
    for (const path of result.suggestedPaths) {
      lines.push(`  - [${path.kind}] ${path.title} -> ${path.command}`);
    }
  }

  if (result.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const warning of result.warnings) {
      lines.push(`  ! ${warning}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

export function renderScanMarkdown(result: ScanResult): string {
  const lines: string[] = [];
  lines.push("# NewLeaf Scan & Security Audit Report");
  lines.push("");
  lines.push(`- **Scanned at:** ${result.scannedAt}`);
  lines.push(`- **Package manager:** ${result.project.packageManager}`);
  lines.push(`- **Language:** ${result.project.language}`);
  lines.push(
    `- **Upgrade health grade:** **${result.exposure.overallGrade}** (${result.exposure.gradeReason})`,
  );
  lines.push(
    `- **Packages:** ${String(result.exposure.totalPackages)} total (${String(result.exposure.directPackages)} direct, ${String(result.exposure.transitivePackages)} transitive)`,
  );
  lines.push("");

  lines.push("## Detected Stacks");
  lines.push("");
  for (const s of result.stacks) {
    lines.push(`- **${s.name}** (${s.kind})${s.version ? ` \`${s.version}\`` : ""}`);
  }
  lines.push("");

  lines.push("## Priority Findings (Critical / High / Medium / Low)");
  lines.push("");
  const nonInfo = result.findings.filter((f) => f.severity !== "info");
  if (nonInfo.length === 0) {
    lines.push("No critical/high/medium/low issues detected.");
  } else {
    lines.push("| Severity | Kind | Subject | Details |");
    lines.push("|---|---|---|---|");
    const sorted = [...nonInfo].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
    );
    for (const f of sorted) {
      lines.push(`| ${f.severity.toUpperCase()} | ${f.kind} | \`${f.subject}\` | ${f.message} |`);
    }
  }
  lines.push("");

  lines.push("## Suggested Upgrade & Migration Paths");
  lines.push("");
  for (const p of result.suggestedPaths) {
    lines.push(
      `- **${p.title}** (\`npx @kalpesh05/newleaf ${p.command.replace(/^newleaf\s+/, "")}\`): ${p.reason}`,
    );
  }
  lines.push("");

  const directItems = result.inventory.filter((i) => i.kind === "dep" || i.kind === "dev");
  const transitiveItems = result.inventory.filter((i) => i.kind !== "dep" && i.kind !== "dev");

  const renderInvTable = (items: typeof result.inventory) => {
    lines.push("| Package | Kind | Current | Wanted | Latest | Advisories | Flags |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const item of items) {
      const adv = item.advisories.length > 0 ? item.advisories.join(", ") : "-";
      const flags = [
        ...(item.deprecated ? ["deprecated"] : []),
        ...(item.hasNativeBuild ? ["native"] : []),
        ...item.supplyChainFlags,
      ];
      lines.push(
        `| \`${item.name}\` | ${item.kind} | \`${item.currentVersion}\` | \`${item.wantedRange}\` | \`${item.latestVersion}\` | ${adv} | ${flags.length > 0 ? flags.join("; ") : "-"} |`,
      );
    }
  };

  lines.push(`## Direct & Dev Dependencies (${String(directItems.length)})`);
  lines.push("");
  renderInvTable(directItems);
  lines.push("");

  lines.push(`## Transitive Dependencies (${String(transitiveItems.length)})`);
  lines.push("");
  renderInvTable(transitiveItems);
  lines.push("");

  return lines.join("\n");
}

export function renderPlanMarkdown(plan: UpgradePlan): string {
  const lines: string[] = [];
  lines.push("# NewLeaf Implementation Plan");
  lines.push("");
  lines.push(`- **Generated at:** ${plan.createdAt}`);
  lines.push(`- **Targets:** ${plan.targets.join(", ") || "none"}`);
  lines.push(`- **Total steps:** ${String(plan.steps.length)}`);
  lines.push("");

  lines.push("## How to Execute (Human or AI Coding Agent)");
  lines.push("");
  lines.push("1. Ensure a clean git working tree before starting.");
  lines.push(
    "2. Execute **one step at a time** in order (`--dry-run` first, then `apply`, then verify build/typecheck/lint/tests).",
  );
  lines.push("3. Never skip tests or weaken `tsconfig` / `eslint` rules to make a step pass.");
  lines.push(
    "4. If a step fails verification and cannot be fixed cleanly, run `npx @kalpesh05/newleaf rollback --step <id>`.",
  );
  lines.push("");

  lines.push("## Step-by-Step Checklist");
  lines.push("");
  for (const step of plan.steps) {
    const deps = step.dependsOn.length > 0 ? ` (depends on: ${step.dependsOn.join(", ")})` : "";
    lines.push(`### [ ] ${step.id}: ${step.title}${deps}`);
    lines.push("");
    lines.push(`- **Pack:** \`${step.packId}\` (\`${step.from}\` -> \`${step.to}\`)`);
    lines.push(`- **Risk:** ${step.risk.toUpperCase()}`);
    lines.push(`- **Rationale:** ${step.targetRationale}`);
    if (step.dependencyChanges.length > 0) {
      lines.push(
        `- **Dependency updates:** ${step.dependencyChanges.map((d) => `\`${d.name}@${d.to}\``).join(", ")}`,
      );
    }
    if (step.transforms.length > 0) {
      lines.push(
        `- **Automated transforms:** ${step.transforms.map((t) => `\`${t.id}\``).join(", ")}`,
      );
    }
    if (step.blockers.length > 0) {
      lines.push("- **Blockers to address:**");
      for (const b of step.blockers) {
        lines.push(`  - ${b}`);
      }
    }
    lines.push("- **Commands:**");
    lines.push("  ```bash");
    lines.push(`  npx @kalpesh05/newleaf apply --step ${step.id} --dry-run`);
    lines.push(`  npx @kalpesh05/newleaf apply --step ${step.id}`);
    lines.push("  ```");
    lines.push("");
  }

  if (plan.tsReadiness) {
    const ts = plan.tsReadiness;
    const fc = ts.fileCounts;
    lines.push("## TypeScript Readiness Inventory");
    lines.push("");
    lines.push(
      `- **Source files:** ${String(fc.js)} \`.js\`, ${String(fc.jsx)} \`.jsx\`, ${String(fc.ts)} \`.ts\`, ${String(fc.tsx)} \`.tsx\`, ${String(fc.cjs)} \`.cjs\`, ${String(fc.mjs)} \`.mjs\``,
    );
    if (ts.cjsFiles.length > 0) {
      lines.push(`- **CommonJS → ESM modules:** ${String(ts.cjsFiles.length)}`);
    }
    if (ts.propTypesFiles.length > 0) {
      lines.push(
        `- **PropTypes/defaultProps → \`interface\` targets:** ${String(ts.propTypesFiles.length)}`,
      );
    }
    if (ts.classComponentFiles.length > 0) {
      lines.push(
        `- **Class components needing \`Props\`/\`State\` interfaces:** ${String(ts.classComponentFiles.length)}`,
      );
    }
    if (ts.untypedHookHotspots.length > 0) {
      lines.push(
        `- **Untyped hook/event hotspots:** ${String(ts.untypedHookHotspots.length)} file(s)`,
      );
    }
    if (ts.missingTypesPackages.length > 0) {
      lines.push(
        `- **Missing \`@types/*\` packages:** ${ts.missingTypesPackages.map((p) => `\`${p}\``).join(", ")}`,
      );
    }
    if (ts.windowGlobals.length > 0) {
      lines.push(
        `- **Window/SDK globals (\`global.d.ts\`):** ${ts.windowGlobals.map((g) => `\`${g}\``).join(", ")}`,
      );
    }
    lines.push("");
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
      lines.push("## Next.js Architecture & Breakage Map");
      lines.push("");
      if (mb.routeGroups.length > 0) {
        lines.push(
          `- **Route groups:** ${mb.routeGroups.map((g) => `\`${g.group}\` (${String(g.routes.length)})`).join(", ")}`,
        );
      }
      if (mb.monolithicSplits.length > 0) {
        lines.push(
          `- **Monolithic components (>=300 lines) to split:** ${String(mb.monolithicSplits.length)}`,
        );
        for (const split of mb.monolithicSplits.slice(0, 15)) {
          lines.push(
            `  - \`${split.file}\` (${String(split.lineCount)} lines, ${split.kind}) → ${split.suggestedOutputs.map((o) => `\`${o}\``).join(", ")}`,
          );
        }
      }
      if (mb.suspenseRouterFiles.length > 0) {
        lines.push(
          `- **\`useSearchParams\`/\`useLocation\` needing \`<Suspense>\`:** ${String(mb.suspenseRouterFiles.length)} file(s)`,
        );
      }
      if (mb.navLinkActiveFiles.length > 0) {
        lines.push(
          `- **\`NavLink\` active props needing \`usePathname()\`:** ${String(mb.navLinkActiveFiles.length)} file(s)`,
        );
      }
      if (mb.connectHocFiles.length > 0) {
        lines.push(
          `- **Redux \`connect()\` HOCs needing \`"use client"\`:** ${String(mb.connectHocFiles.length)} file(s)`,
        );
      }
      if (mb.envKeyRenameNeeded.length > 0) {
        lines.push(
          `- **\`.env\` keys needing \`NEXT_PUBLIC_\` rename:** ${mb.envKeyRenameNeeded.map((k) => `\`${k}\``).join(", ")}`,
        );
      }
      if (mb.browserOnlyDynamicFiles.length > 0) {
        lines.push(
          `- **Browser-only libs needing \`next/dynamic({ ssr: false })\`:** ${String(mb.browserOnlyDynamicFiles.length)} file(s)`,
        );
      }
      if (mb.legacyBundlerPatterns.length > 0) {
        lines.push(
          `- **Legacy bundler patterns:** ${String(mb.legacyBundlerPatterns.length)} occurrence(s)`,
        );
      }
      lines.push("");
    }
  }

  if (plan.warnings.length > 0) {
    lines.push("## Warnings");
    lines.push("");
    for (const w of plan.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push("");
  }

  lines.push("## Copy-Paste Prompt for AI Coding Agent");
  lines.push("");
  lines.push("```text");
  lines.push("Execute the NewLeaf implementation plan in .newleaf/plan.json one step at a time.");
  lines.push("Rules:");
  lines.push("1. Start with step s1. Do not skip dependencies or merge multiple major steps.");
  lines.push("2. Run `npx @kalpesh05/newleaf apply --step <id> --dry-run` before applying.");
  lines.push("3. Verify build, typecheck, lint, and tests after each step.");
  lines.push("4. Never delete/skip tests or add @ts-ignore / eslint-disable / any casts.");
  lines.push("5. Report what changed, command outputs, and any unresolved blockers.");
  lines.push("```");
  lines.push("");

  return lines.join("\n");
}
