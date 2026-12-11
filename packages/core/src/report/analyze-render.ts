import type { ReadinessReport } from "../scan/analyze.js";

/**
 * Renders a concise terminal summary for `newleaf --analyze`.
 */
export function renderAnalyzeTerminal(report: ReadinessReport): string {
  const lines: string[] = [
    "NewLeaf Pre-Migration Readiness Audit",
    `  Project:  ${report.projectRoot}`,
    `  React:    ${report.stack.reactVersion ?? "not detected"}`,
    `  Bundler:  ${report.stack.bundler}`,
    `  Router:   ${report.stack.routerVersion ?? "not detected"}`,
    `  JS / TS:  ${String(report.files.jsFiles)} JS, ${String(report.files.tsFiles)} TS (${String(report.files.tsRatioPercent)}% TS, ${String(report.files.ignoredFiles)} @migrate-ignore)`,
    "",
    "Blockers:",
    `  SSR blockers (window/document/localStorage/navigator outside useEffect): ${String(report.ssrBlockers.fileCount)} file(s), ${String(report.ssrBlockers.hitCount)} hit(s)`,
    `  ReactDOM.render:    ${String(report.legacyBlockers.reactDomRender.length)}`,
    `  Class Components:   ${String(report.legacyBlockers.classComponents.length)}`,
    `  CommonJS require(): ${String(report.legacyBlockers.commonjsRequire.length)}`,
    `  Enzyme imports:     ${String(report.legacyBlockers.enzymeImports.length)}`,
    "",
    `Confidence: ${report.confidence.summary}`,
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Renders the `migration-audit.md` readiness report.
 */
export function renderAnalyzeMarkdown(report: ReadinessReport): string {
  const lines: string[] = [
    "# Migration Readiness Audit",
    "",
    `- **Generated:** ${report.analyzedAt}`,
    `- **Project:** \`${report.projectRoot}\``,
    `- **Confidence:** ${report.confidence.summary}`,
    "",
    "## Detected Stack",
    "",
    "| Signal | Value |",
    "|---|---|",
    `| React | ${report.stack.reactVersion ?? "not detected"} |`,
    `| Bundler | ${report.stack.bundler} |`,
    `| Router | ${report.stack.routerVersion ?? "not detected"} |`,
    `| JS Files | ${String(report.files.jsFiles)} |`,
    `| TS Files | ${String(report.files.tsFiles)} (${String(report.files.tsRatioPercent)}%) |`,
    `| Ignored (\`@migrate-ignore\`) | ${String(report.files.ignoredFiles)} |`,
    "",
    "## SSR Blockers",
    "",
    `Files using \`window\`, \`document\`, \`localStorage\`, or \`navigator\` outside \`useEffect\` / \`typeof\` guards: **${String(report.ssrBlockers.fileCount)} file(s)** (${String(report.ssrBlockers.hitCount)} hit(s)).`,
    "",
  ];

  if (report.ssrBlockers.hits.length > 0) {
    lines.push("| File | Line | Global |", "|---|---|---|");
    for (const hit of report.ssrBlockers.hits) {
      lines.push(`| \`${hit.file}\` | ${String(hit.line)} | \`${hit.symbol}\` |`);
    }
    lines.push("");
  }

  lines.push(
    "## Legacy Blockers",
    "",
    `- \`ReactDOM.render\`: **${String(report.legacyBlockers.reactDomRender.length)}**`,
    `- Class Components: **${String(report.legacyBlockers.classComponents.length)}**`,
    `- CommonJS \`require()\`: **${String(report.legacyBlockers.commonjsRequire.length)}**`,
    `- Enzyme imports: **${String(report.legacyBlockers.enzymeImports.length)}**`,
    "",
  );

  if (report.confidence.flaggedFiles.length > 0) {
    lines.push("## Flagged Files for Manual Review", "");
    for (const file of report.confidence.flaggedFiles) {
      lines.push(`- \`${file}\``);
    }
    lines.push("");
  }

  return lines.join("\n");
}
