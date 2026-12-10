import type { ScanResult, Severity } from "../types.js";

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

  lines.push("## Findings");
  lines.push("");
  if (result.findings.length === 0) {
    lines.push("No issues detected.");
  } else {
    lines.push("| Severity | Kind | Subject | Details |");
    lines.push("|---|---|---|---|");
    const sorted = [...result.findings].sort(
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
    lines.push(`- **${p.title}** (\`${p.command}\`): ${p.reason}`);
  }
  lines.push("");

  lines.push("## Full Dependency & Security Inventory");
  lines.push("");
  lines.push("| Package | Kind | Current | Wanted | Latest | Advisories | Flags |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const item of result.inventory) {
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
  lines.push("");

  return lines.join("\n");
}
