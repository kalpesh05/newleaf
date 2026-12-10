import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { renderPlanTerminal, renderScanMarkdown, runApply, runPlan, runScan } from "@newleaf/core";

export interface ActionInputs {
  mode: "scan" | "plan" | "apply";
  directory: string;
  targets: string[];
  step?: string;
  offline: boolean;
}

export interface ActionOutput {
  grade?: string;
  reportMarkdown: string;
}

export async function runAction(inputs: ActionInputs): Promise<ActionOutput> {
  const projectRoot = resolve(inputs.directory);

  if (inputs.mode === "plan") {
    const plan = await runPlan({
      projectRoot,
      targets: inputs.targets,
      scanOptions: { offline: inputs.offline },
    });
    return {
      reportMarkdown: `\`\`\`text\n${renderPlanTerminal(plan)}\`\`\``,
    };
  }

  if (inputs.mode === "apply") {
    if (!inputs.step) {
      throw new Error("INPUT_STEP is required when mode=apply");
    }
    const res = await runApply({
      projectRoot,
      stepId: inputs.step,
    });
    return {
      reportMarkdown: `Step \`${res.stepId}\` on branch \`${res.branch}\`: **${res.status}** (unresolved: ${String(res.unresolved.length)})`,
    };
  }

  const scan = await runScan({
    projectRoot,
    offline: inputs.offline,
  });
  return {
    grade: scan.exposure.overallGrade,
    reportMarkdown: renderScanMarkdown(scan),
  };
}

async function main(): Promise<void> {
  const modeRaw = process.env.INPUT_MODE ?? "scan";
  const mode = modeRaw === "plan" || modeRaw === "apply" ? modeRaw : "scan";
  const directory = process.env.INPUT_DIRECTORY ?? ".";
  const targets = (process.env.INPUT_TARGETS ?? "")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const step = process.env.INPUT_STEP;
  const offline = process.env.INPUT_OFFLINE === "true";

  const output = await runAction({
    mode,
    directory,
    targets,
    ...(step ? { step } : {}),
    offline,
  });

  const githubOutputPath = process.env.GITHUB_OUTPUT;
  if (githubOutputPath) {
    const lines: string[] = [];
    if (output.grade) {
      lines.push(`grade=${output.grade}`);
    }
    lines.push(`report-markdown<<NEWLEAF_EOF\n${output.reportMarkdown}\nNEWLEAF_EOF`);
    await appendFile(githubOutputPath, `${lines.join("\n")}\n`, "utf8");
  } else {
    process.stdout.write(`${output.reportMarkdown}\n`);
  }
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("index.js");

if (isEntrypoint) {
  void main();
}
