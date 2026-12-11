import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { renderAnalyzeTerminal, runAnalyze, runPlan, type ReadinessReport } from "newleaf-core";

export interface WizardTargetOption {
  id: string;
  label: string;
  recommended: boolean;
}

export interface InteractiveWizardOptions {
  projectRoot: string;
  offline?: boolean;
  ask?: (question: string) => Promise<string>;
  write?: (text: string) => void;
}

export interface InteractiveWizardResult {
  report: ReadinessReport;
  selectedTargets: string[];
  dryRun: boolean;
  autoBranch: boolean;
  stepCount: number;
}

export function suggestWizardTargets(report: ReadinessReport): WizardTargetOption[] {
  const isCraOrWebpack =
    report.stack.bundler === "react-scripts" || report.stack.bundler === "webpack";
  const isLegacyReact =
    report.stack.reactVersion !== null && !/^\D*19\./.test(report.stack.reactVersion);
  const isRouterV5 =
    report.stack.routerVersion !== null && /^\D*5\./.test(report.stack.routerVersion);
  const isNonNextReact = report.stack.reactVersion !== null && report.stack.bundler !== "next";

  return [
    {
      id: "cra-to-vite",
      label: "CRA / Webpack -> Vite (--target vite)",
      recommended: isCraOrWebpack,
    },
    {
      id: "react-18-to-19",
      label: "React 16/17/18 -> React 19 (--target react19)",
      recommended: isLegacyReact,
    },
    {
      id: "react-router-v5-to-v6",
      label: "React Router v5 -> v6 (--target router-v6)",
      recommended: isRouterV5,
    },
    {
      id: "react-to-nextjs",
      label: "React SPA -> Next.js App Router (--target nextjs)",
      recommended: false,
    },
    {
      id: "react-csr-to-ssr",
      label: "React CSR -> SSR",
      recommended: isNonNextReact && !isCraOrWebpack && !isRouterV5,
    },
  ];
}

export function parseTargetSelection(answer: string, options: WizardTargetOption[]): string[] {
  const trimmed = answer.trim();
  if (!trimmed) {
    const recommended = options.filter((o) => o.recommended).map((o) => o.id);
    if (recommended.length > 0) return recommended;
    const first = options[0];
    return first ? [first.id] : [];
  }

  const selected: string[] = [];
  for (const token of trimmed.split(/[,\s]+/).filter(Boolean)) {
    const num = Number(token);
    if (Number.isInteger(num) && num >= 1 && num <= options.length) {
      const opt = options[num - 1];
      if (opt && !selected.includes(opt.id)) selected.push(opt.id);
      continue;
    }
    const byId = options.find((o) => o.id === token);
    if (byId && !selected.includes(byId.id)) {
      selected.push(byId.id);
    }
  }
  return selected;
}

export async function runInteractiveWizard(
  opts: InteractiveWizardOptions,
): Promise<InteractiveWizardResult> {
  const write =
    opts.write ??
    ((text: string) => {
      process.stdout.write(text);
    });

  let rl: ReturnType<typeof createInterface> | undefined;
  const ask =
    opts.ask ??
    (async (question: string): Promise<string> => {
      if (!rl) {
        rl = createInterface({ input, output });
      }
      return rl.question(question);
    });

  try {
    const report = await runAnalyze({ projectRoot: opts.projectRoot });
    write(`\n${renderAnalyzeTerminal(report)}\n`);

    const targetOptions = suggestWizardTargets(report);
    const defaultIds = targetOptions.filter((o) => o.recommended).map((o) => o.id);

    write("Available migration targets:\n");
    targetOptions.forEach((opt, idx) => {
      const tag = opt.recommended ? " [recommended]" : "";
      write(`  ${String(idx + 1)}. ${opt.label}${tag}\n`);
    });

    const defaultHint =
      defaultIds.length > 0 ? defaultIds.join(", ") : (targetOptions[0]?.id ?? "");
    const targetAnswer = await ask(
      `\nSelect target number(s) or ID(s) [default: ${defaultHint}]: `,
    );
    const selectedTargets = parseTargetSelection(targetAnswer, targetOptions);

    const dryAnswer = await ask("Preview changes with --dry-run first? (Y/n): ");
    const dryRun = !/^n(o)?$/i.test(dryAnswer.trim());

    const branchAnswer = await ask(
      "Auto-create chore/react-modernize branch if working tree is dirty? (Y/n): ",
    );
    const autoBranch = !/^n(o)?$/i.test(branchAnswer.trim());

    let stepCount = 0;
    if (selectedTargets.length > 0) {
      const plan = await runPlan({
        projectRoot: opts.projectRoot,
        targets: selectedTargets,
        scanOptions: { offline: opts.offline ?? false },
        writePlan: true,
      });
      stepCount = plan.steps.length;
      write(
        `\nPlanned ${String(stepCount)} step(s) for [${selectedTargets.join(", ")}] -> .newleaf/plan.json\n`,
      );
      const flags = [
        "--all",
        ...(dryRun ? ["--dry-run"] : []),
        ...(autoBranch ? ["--auto-branch"] : []),
      ].join(" ");
      write(`Next: newleaf apply ${flags}\n`);
    }

    return {
      report,
      selectedTargets,
      dryRun,
      autoBranch,
      stepCount,
    };
  } finally {
    rl?.close();
  }
}
