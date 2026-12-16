import type { ScanResult, Severity, UpgradePlan } from "../types.js";

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const GRADE_COLORS: Record<ScanResult["exposure"]["overallGrade"], string> = {
  A: "#16a34a",
  B: "#65a30d",
  C: "#ca8a04",
  D: "#ea580c",
  F: "#dc2626",
};

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const BASE_CSS = `
  :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --text: #f8fafc; --muted: #94a3b8; --accent: #38bdf8; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
  .wrap { max-width: 1200px; margin: 0 auto; padding: 28px 20px 60px; }
  h1, h2, h3 { margin: 0 0 12px; }
  .header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 16px; margin-bottom: 24px; padding-bottom: 18px; border-bottom: 1px solid var(--border); }
  .meta { color: var(--muted); font-size: 14px; }
  .grade-pill { display: inline-flex; align-items: center; gap: 10px; padding: 10px 18px; border-radius: 12px; font-weight: 700; font-size: 20px; color: #fff; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px; margin-bottom: 28px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
  .kpi .label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; }
  .kpi .val { font-size: 26px; font-weight: 700; margin-top: 4px; }
  .section { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px; margin-bottom: 22px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; }
  .sev-critical { background: #7f1d1d; color: #fecaca; }
  .sev-high { background: #7c2d12; color: #fed7aa; }
  .sev-medium { background: #713f12; color: #fef08a; }
  .sev-low { background: #1e3a8a; color: #bfdbfe; }
  .sev-info { background: #334155; color: #cbd5e1; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; position: sticky; top: 0; background: var(--card); }
  code { background: #0f172a; padding: 2px 6px; border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #7dd3fc; }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; }
  input, select { background: #0f172a; color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; font-size: 13px; }
  .path-card { border: 1px solid var(--border); border-radius: 10px; padding: 14px; margin-bottom: 10px; background: #0f172a; }
  .step-card { border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 12px; background: #0f172a; }
`;

export function renderScanHtml(result: ScanResult): string {
  const gradeColor = GRADE_COLORS[result.exposure.overallGrade];
  const sortedFindings = [...result.findings].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity],
  );

  const findingRows = sortedFindings
    .map(
      (f) => `<tr data-sev="${f.severity}">
        <td><span class="badge sev-${f.severity}">${escapeHtml(f.severity)}</span></td>
        <td>${escapeHtml(f.kind)}</td>
        <td><code>${escapeHtml(f.subject)}</code></td>
        <td>${escapeHtml(f.message)}</td>
      </tr>`,
    )
    .join("\n");

  const pathCards = result.suggestedPaths
    .map(
      (p) => `<div class="path-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
          <strong>${escapeHtml(p.title)}</strong>
          <span class="badge sev-${p.priority}">${escapeHtml(p.kind)}</span>
        </div>
        <div class="meta" style="margin-bottom:8px;">${escapeHtml(p.reason)}</div>
        <code>npx @kalpesh05/newleaf ${escapeHtml(p.command.replace(/^newleaf\s+/, ""))}</code>
      </div>`,
    )
    .join("\n");

  const inventoryRows = result.inventory
    .map((item) => {
      const adv = item.advisories.length > 0 ? item.advisories.join(", ") : "-";
      const flags = [
        ...(item.deprecated ? ["deprecated"] : []),
        ...(item.hasNativeBuild ? ["native"] : []),
        ...item.supplyChainFlags,
      ];
      return `<tr data-kind="${escapeHtml(item.kind)}">
        <td><code>${escapeHtml(item.name)}</code></td>
        <td>${escapeHtml(item.kind)}</td>
        <td><code>${escapeHtml(item.currentVersion)}</code></td>
        <td><code>${escapeHtml(item.wantedRange)}</code></td>
        <td><code>${escapeHtml(item.latestVersion)}</code></td>
        <td>${escapeHtml(adv)}</td>
        <td>${escapeHtml(flags.length > 0 ? flags.join("; ") : "-")}</td>
      </tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NewLeaf Scan & Security Audit</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <h1>NewLeaf Security & Upgrade Audit</h1>
        <div class="meta">Project: <code>${escapeHtml(result.project.root)}</code> · ${escapeHtml(result.project.packageManager)} · ${escapeHtml(result.project.language)} · Scanned ${escapeHtml(result.scannedAt)}</div>
      </div>
      <div class="grade-pill" style="background:${gradeColor}">
        Grade ${escapeHtml(result.exposure.overallGrade)}
      </div>
    </div>

    <div class="grid">
      <div class="kpi"><div class="label">Total Packages</div><div class="val">${String(result.exposure.totalPackages)}</div><div class="meta">${String(result.exposure.directPackages)} direct · ${String(result.exposure.transitivePackages)} transitive</div></div>
      <div class="kpi"><div class="label">Outdated / Major Behind</div><div class="val">${String(result.exposure.outdatedCount)}</div><div class="meta">${String(result.exposure.majorBehindCount)} major behind</div></div>
      <div class="kpi"><div class="label">Vulnerabilities</div><div class="val">${String(result.exposure.vulnerableCount)}</div><div class="meta">${String(result.exposure.criticalOrHighVulnerabilities)} critical/high</div></div>
      <div class="kpi"><div class="label">Deprecated</div><div class="val">${String(result.exposure.deprecatedCount)}</div><div class="meta">${String(result.exposure.nativeModuleCount)} native modules</div></div>
      <div class="kpi"><div class="label">Node EOL / Compat</div><div class="val">${String(result.exposure.eolNodeCount + result.exposure.incompatibleCount)}</div><div class="meta">${String(result.exposure.supplyChainFlagsCount)} supply-chain flags</div></div>
    </div>

    <div class="section">
      <h2>Suggested Upgrade & Migration Paths</h2>
      ${pathCards || '<div class="meta">No paths suggested.</div>'}
    </div>

    <div class="section">
      <h2>Findings (${String(sortedFindings.length)})</h2>
      <div class="controls">
        <select id="sevFilter" onchange="filterFindings()">
          <option value="all">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
          <option value="info">Info</option>
        </select>
      </div>
      <table>
        <thead><tr><th>Severity</th><th>Kind</th><th>Subject</th><th>Details</th></tr></thead>
        <tbody id="findingsBody">${findingRows || '<tr><td colspan="4">No findings.</td></tr>'}</tbody>
      </table>
    </div>

    <div class="section">
      <h2>Full Dependency & Security Inventory (${String(result.inventory.length)})</h2>
      <div class="controls">
        <input id="pkgSearch" type="search" placeholder="Filter package name..." oninput="filterInventory()" />
        <select id="kindFilter" onchange="filterInventory()">
          <option value="all">All kinds</option>
          <option value="dep">Direct (dep)</option>
          <option value="dev">Dev (dev)</option>
          <option value="transitive">Transitive</option>
        </select>
      </div>
      <table>
        <thead><tr><th>Package</th><th>Kind</th><th>Current</th><th>Wanted</th><th>Latest</th><th>Advisories</th><th>Flags</th></tr></thead>
        <tbody id="invBody">${inventoryRows}</tbody>
      </table>
    </div>
  </div>
  <script>
    function filterFindings() {
      const sev = document.getElementById("sevFilter").value;
      for (const row of document.querySelectorAll("#findingsBody tr[data-sev]")) {
        row.style.display = (sev === "all" || row.dataset.sev === sev) ? "" : "none";
      }
    }
    function filterInventory() {
      const q = document.getElementById("pkgSearch").value.toLowerCase();
      const kind = document.getElementById("kindFilter").value;
      for (const row of document.querySelectorAll("#invBody tr[data-kind]")) {
        const text = row.children[0].textContent.toLowerCase();
        const okKind = kind === "all" || row.dataset.kind === kind;
        const okText = !q || text.includes(q);
        row.style.display = (okKind && okText) ? "" : "none";
      }
    }
  </script>
</body>
</html>
`;
}

export function renderPlanHtml(plan: UpgradePlan): string {
  const stepCards = plan.steps
    .map(
      (s) => `<div class="step-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
          <strong>[${escapeHtml(s.id)}] ${escapeHtml(s.title)}</strong>
          <span class="badge sev-${s.risk}">${escapeHtml(s.packId)}</span>
        </div>
        <div class="meta" style="margin-bottom:8px;">${escapeHtml(s.targetRationale)}</div>
        ${s.dependencyChanges.length > 0 ? `<div style="margin-bottom:8px;">Deps: ${s.dependencyChanges.map((d) => `<code>${escapeHtml(d.name)}@${escapeHtml(d.to)}</code>`).join(" ")}</div>` : ""}
        ${s.blockers.length > 0 ? `<div style="color:#fca5a5;">Blockers: ${s.blockers.map((b) => escapeHtml(b)).join("; ")}</div>` : ""}
        <div style="margin-top:8px;"><code>npx @kalpesh05/newleaf apply --step ${escapeHtml(s.id)} --dry-run</code></div>
      </div>`,
    )
    .join("\n");

  const tsSection = plan.tsReadiness
    ? `<div class="section">
      <h2>TypeScript Readiness Inventory</h2>
      <ul>
        <li>Source files: <code>${String(plan.tsReadiness.fileCounts.js)} .js</code>, <code>${String(plan.tsReadiness.fileCounts.jsx)} .jsx</code>, <code>${String(plan.tsReadiness.fileCounts.ts)} .ts</code>, <code>${String(plan.tsReadiness.fileCounts.tsx)} .tsx</code></li>
        ${plan.tsReadiness.cjsFiles.length > 0 ? `<li>CommonJS → ESM modules: <strong>${String(plan.tsReadiness.cjsFiles.length)}</strong></li>` : ""}
        ${plan.tsReadiness.propTypesFiles.length > 0 ? `<li>PropTypes/defaultProps → interface targets: <strong>${String(plan.tsReadiness.propTypesFiles.length)}</strong></li>` : ""}
        ${plan.tsReadiness.classComponentFiles.length > 0 ? `<li>Class components needing Props/State interfaces: <strong>${String(plan.tsReadiness.classComponentFiles.length)}</strong></li>` : ""}
        ${plan.tsReadiness.untypedHookHotspots.length > 0 ? `<li>Untyped hook/event hotspots: <strong>${String(plan.tsReadiness.untypedHookHotspots.length)}</strong> file(s)</li>` : ""}
        ${plan.tsReadiness.missingTypesPackages.length > 0 ? `<li>Missing <code>@types/*</code>: ${plan.tsReadiness.missingTypesPackages.map((p) => `<code>${escapeHtml(p)}</code>`).join(" ")}</li>` : ""}
        ${plan.tsReadiness.windowGlobals.length > 0 ? `<li>Window/SDK globals (<code>global.d.ts</code>): ${plan.tsReadiness.windowGlobals.map((g) => `<code>${escapeHtml(g)}</code>`).join(" ")}</li>` : ""}
      </ul>
    </div>`
    : "";

  const mb = plan.migrationBreakages;
  const breakageSection =
    mb &&
    (mb.routeGroups.length > 0 ||
      mb.monolithicSplits.length > 0 ||
      mb.suspenseRouterFiles.length > 0 ||
      mb.navLinkActiveFiles.length > 0 ||
      mb.connectHocFiles.length > 0 ||
      mb.envKeyRenameNeeded.length > 0 ||
      mb.browserOnlyDynamicFiles.length > 0 ||
      mb.legacyBundlerPatterns.length > 0)
      ? `<div class="section">
      <h2>Next.js Architecture &amp; Breakage Map</h2>
      <ul>
        ${mb.routeGroups.length > 0 ? `<li>Route groups: ${mb.routeGroups.map((g) => `<code>${escapeHtml(g.group)}</code> (${String(g.routes.length)})`).join(", ")}</li>` : ""}
        ${mb.monolithicSplits.length > 0 ? `<li>Monolithic components (&gt;=300 lines) to split: <strong>${String(mb.monolithicSplits.length)}</strong></li>` : ""}
        ${mb.suspenseRouterFiles.length > 0 ? `<li><code>useSearchParams</code>/<code>useLocation</code> needing <code>&lt;Suspense&gt;</code>: <strong>${String(mb.suspenseRouterFiles.length)}</strong> file(s)</li>` : ""}
        ${mb.navLinkActiveFiles.length > 0 ? `<li><code>NavLink</code> active props needing <code>usePathname()</code>: <strong>${String(mb.navLinkActiveFiles.length)}</strong> file(s)</li>` : ""}
        ${mb.connectHocFiles.length > 0 ? `<li>Redux <code>connect()</code> HOCs needing <code>&quot;use client&quot;</code>: <strong>${String(mb.connectHocFiles.length)}</strong> file(s)</li>` : ""}
        ${mb.envKeyRenameNeeded.length > 0 ? `<li><code>.env</code> keys needing <code>NEXT_PUBLIC_</code> rename: ${mb.envKeyRenameNeeded.map((k) => `<code>${escapeHtml(k)}</code>`).join(" ")}</li>` : ""}
        ${mb.browserOnlyDynamicFiles.length > 0 ? `<li>Browser-only libs needing <code>next/dynamic({ ssr: false })</code>: <strong>${String(mb.browserOnlyDynamicFiles.length)}</strong> file(s)</li>` : ""}
        ${mb.legacyBundlerPatterns.length > 0 ? `<li>Legacy bundler patterns: <strong>${String(mb.legacyBundlerPatterns.length)}</strong></li>` : ""}
      </ul>
    </div>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NewLeaf Implementation Plan</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div>
        <h1>NewLeaf Implementation Plan</h1>
        <div class="meta">Targets: <code>${escapeHtml(plan.targets.join(", ") || "none")}</code> · Generated ${escapeHtml(plan.createdAt)} · ${String(plan.steps.length)} steps</div>
      </div>
    </div>
    <div class="section">
      <h2>Ordered Steps</h2>
      ${stepCards || '<div class="meta">No steps generated.</div>'}
    </div>
    ${tsSection}
    ${breakageSection}
  </div>
</body>
</html>
`;
}
