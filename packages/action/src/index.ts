import { appendFile } from "node:fs/promises";
import { parse, resolve } from "node:path";
import {
  detectProject,
  loadConfig,
  renderAnalyzeMarkdown,
  renderPlanTerminal,
  renderScanMarkdown,
  runAnalyze,
  runApply,
  runPlan,
  runScan,
  runVerifiers,
} from "newleaf-core";

export type ActionMode = "analyze" | "scan" | "plan" | "apply" | "verify";

const VALID_MODES: ReadonlySet<string> = new Set(["analyze", "scan", "plan", "apply", "verify"]);

export interface ActionInputs {
  mode: ActionMode;
  directory: string;
  targets: string[];
  step?: string;
  offline: boolean;
  minConfidence?: number;
}

export interface ActionOutput {
  grade?: string;
  confidence?: number;
  passed?: boolean;
  reportMarkdown: string;
}

const STEP_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const TARGET_PATTERN = /^[a-zA-Z0-9@][a-zA-Z0-9@._/-]{0,127}$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validateActionInputs(raw: ActionInputs): ActionInputs {
  if (!VALID_MODES.has(raw.mode)) {
    throw new Error(`Invalid action mode: ${raw.mode}`);
  }
  if (
    typeof raw.directory !== "string" ||
    raw.directory.trim() === "" ||
    hasControlChars(raw.directory)
  ) {
    throw new Error("Action directory must be a non-empty string without control characters.");
  }
  const resolvedDir = resolve(raw.directory);
  if (resolvedDir === parse(resolvedDir).root) {
    throw new Error(`Refusing to run action on filesystem root: ${resolvedDir}`);
  }
  if (raw.step !== undefined && !STEP_ID_PATTERN.test(raw.step)) {
    throw new Error(`Invalid step ID: "${raw.step}"`);
  }
  for (const target of raw.targets) {
    if (!TARGET_PATTERN.test(target) || target.includes("..")) {
      throw new Error(`Invalid upgrade target: "${target}"`);
    }
  }
  if (
    raw.minConfidence !== undefined &&
    (!Number.isFinite(raw.minConfidence) || raw.minConfidence < 0 || raw.minConfidence > 100)
  ) {
    throw new Error(`minConfidence must be between 0 and 100, got ${String(raw.minConfidence)}`);
  }
  return raw;
}

export async function runAction(rawInputs: ActionInputs): Promise<ActionOutput> {
  const inputs = validateActionInputs(rawInputs);
  const projectRoot = resolve(inputs.directory);

  if (inputs.mode === "analyze") {
    const report = await runAnalyze({ projectRoot });
    const confidence = report.confidence.deterministicCoveragePercent;
    const passed = inputs.minConfidence !== undefined ? confidence >= inputs.minConfidence : true;
    const gateNote =
      inputs.minConfidence !== undefined
        ? `\n\n> **Readiness Gate:** ${passed ? "PASS" : "FAIL"} (confidence ${String(confidence)}% vs min ${String(inputs.minConfidence)}%)\n`
        : "";
    return {
      confidence,
      passed,
      reportMarkdown: `${renderAnalyzeMarkdown(report)}${gateNote}`,
    };
  }

  if (inputs.mode === "verify") {
    const { context } = await detectProject(projectRoot);
    const config = await loadConfig(projectRoot);
    const results = await runVerifiers({
      project: context,
      stepId: "verify",
      config: config.verify,
    });
    const passed = results.every((r) => r.status !== "fail");
    const lines = [
      "## NewLeaf Verification Report",
      "",
      "| Verifier | Status | Duration |",
      "| --- | --- | --- |",
      ...results.map((r) => `| \`${r.verifier}\` | ${r.status} | ${String(r.durationMs)}ms |`),
    ];
    return {
      passed,
      reportMarkdown: lines.join("\n"),
    };
  }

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
      passed: res.status === "success",
      reportMarkdown: `Step \`${res.stepId}\` on branch \`${res.branch}\`: **${res.status}** (unresolved: ${String(res.unresolved.length)})`,
    };
  }

  const scan = await runScan({
    projectRoot,
    offline: inputs.offline,
  });
  return {
    grade: scan.exposure.overallGrade,
    passed: true,
    reportMarkdown: renderScanMarkdown(scan),
  };
}

function parseMinConfidence(raw: string | undefined): number | undefined {
  if (!raw || raw.trim() === "") return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid INPUT_MIN_CONFIDENCE value: ${raw}`);
  }
  return num;
}

async function main(): Promise<void> {
  const modeRaw = process.env.INPUT_MODE ?? "scan";
  const mode: ActionMode = VALID_MODES.has(modeRaw) ? (modeRaw as ActionMode) : "scan";
  const directory = process.env.INPUT_DIRECTORY ?? ".";
  const targets = (process.env.INPUT_TARGETS ?? "")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const step = process.env.INPUT_STEP;
  const offline = process.env.INPUT_OFFLINE === "true";
  const minConfidence = parseMinConfidence(process.env.INPUT_MIN_CONFIDENCE);

  const output = await runAction({
    mode,
    directory,
    targets,
    ...(step ? { step } : {}),
    offline,
    ...(minConfidence !== undefined ? { minConfidence } : {}),
  });

  const githubOutputPath = process.env.GITHUB_OUTPUT;
  if (githubOutputPath) {
    const lines: string[] = [];
    if (output.grade) {
      lines.push(`grade=${output.grade}`);
    }
    if (output.confidence !== undefined) {
      lines.push(`confidence=${String(output.confidence)}`);
    }
    if (output.passed !== undefined) {
      lines.push(`passed=${String(output.passed)}`);
    }
    lines.push(`report-markdown<<NEWLEAF_EOF\n${output.reportMarkdown}\nNEWLEAF_EOF`);
    await appendFile(githubOutputPath, `${lines.join("\n")}\n`, "utf8");
  } else {
    process.stdout.write(`${output.reportMarkdown}\n`);
  }

  if (output.passed === false) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith("index.js");

if (isEntrypoint) {
  void main();
}
