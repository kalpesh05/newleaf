import type { LoadedPack } from "../pack/schema.js";

export function renderPackGuideMarkdown(pack: LoadedPack): string {
  const { manifest, breakingChanges, rules } = pack;
  const lines: string[] = [];

  lines.push(`# ${manifest.title}`);
  lines.push("");
  if (manifest.status === "draft") {
    lines.push(
      `> **Status: DRAFT** — This guide was generated from an unverified draft pack (${manifest.lastVerified}). Review against official sources before applying.`,
    );
    lines.push("");
  } else {
    lines.push(
      `- **Status:** ${manifest.status} | **Confidence:** ${manifest.confidence} | **Last verified:** ${manifest.lastVerified}`,
    );
    lines.push("");
  }

  lines.push(`- **Kind:** ${manifest.kind}`);
  lines.push(`- **Subject:** \`${manifest.subject}\` (\`${manifest.from}\` -> \`${manifest.to}\`)`);
  if (manifest.requires) {
    lines.push(
      `- **Requirements:** ${Object.entries(manifest.requires)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")}`,
    );
  }
  lines.push("");

  lines.push("## Run with NewLeaf");
  lines.push("");
  lines.push("```bash");
  lines.push("npx @kalpesh05/newleaf scan");
  lines.push(
    manifest.kind === "migration"
      ? `npx @kalpesh05/newleaf plan --target ${manifest.id}`
      : `npx @kalpesh05/newleaf plan ${manifest.subject}@${manifest.to.replace(/\.x$/, "")}`,
  );
  lines.push("npx @kalpesh05/newleaf apply --step s1");
  lines.push("```");
  lines.push("");

  if (rules.dependencyMoves.length > 0 || rules.companions.length > 0) {
    lines.push("## Dependency Updates");
    lines.push("");
    for (const move of rules.dependencyMoves) {
      lines.push(`- \`${move.name}\` -> \`${move.to}\``);
    }
    for (const comp of rules.companions) {
      const target = comp.to ?? (comp.minForTarget ? `>=${comp.minForTarget}` : "compatible");
      lines.push(`- Companion \`${comp.name}\` (${target}): ${comp.reason}`);
    }
    lines.push("");
  }

  if (rules.incompatible.length > 0 || rules.replacements.length > 0) {
    lines.push("## Known Blockers & Replacements");
    lines.push("");
    for (const inc of rules.incompatible) {
      lines.push(
        `- **Incompatible:** \`${inc.name}\` — ${inc.reason}${inc.suggest.length > 0 ? ` (Suggest: ${inc.suggest.join(", ")})` : ""}`,
      );
    }
    for (const rep of rules.replacements) {
      lines.push(`- **Replace:** \`${rep.name}\` -> ${rep.suggest.join(" / ")} (${rep.reason})`);
    }
    lines.push("");
  }

  if (breakingChanges.length > 0) {
    lines.push("## Breaking Changes");
    lines.push("");
    for (const bc of breakingChanges) {
      lines.push(`### ${bc.title} (${bc.severity.toUpperCase()})`);
      lines.push("");
      lines.push(bc.description);
      if (bc.manualSteps.length > 0) {
        lines.push("");
        lines.push("**Manual steps:**");
        for (const step of bc.manualSteps) {
          lines.push(`- ${step}`);
        }
      }
      lines.push("");
      lines.push(`Sources: ${bc.sources.join(", ")}`);
      lines.push("");
    }
  }

  lines.push("## Official Sources");
  lines.push("");
  for (const src of manifest.sources) {
    lines.push(`- [${src.title}](${src.url})`);
  }
  lines.push("");

  return lines.join("\n");
}

export function renderLlmsTxt(packs: LoadedPack[]): string {
  const lines: string[] = [];
  lines.push("# NewLeaf");
  lines.push("");
  lines.push(
    "> Safe, verified upgrades and migrations for legacy JavaScript and TypeScript projects.",
  );
  lines.push("");
  lines.push("## Docs");
  lines.push("- [Quickstart](quickstart.md)");
  lines.push("- [Safety Model](safety-model.md)");
  lines.push("- [Writing a Pack](writing-a-pack.md)");
  lines.push("- [FAQ](faq.md)");
  lines.push("");
  lines.push("## Upgrade & Migration Guides");
  for (const pack of packs) {
    lines.push(
      `- [${pack.manifest.title}](guides/${pack.manifest.id}.md): ${pack.manifest.kind} (${pack.manifest.status})`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
