import { realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { runInteractiveWizard } from "./interactive.js";
import {
  NewLeafError,
  buildVerifyReceipt,
  createLlmProvider,
  createLogger,
  detectProject,
  getStatus,
  listNestModules,
  loadApplyState,
  loadConfig,
  loadPacksFromDirs,
  portAllNestModules,
  portNestModule,
  prepareOutDirWorkspace,
  renderAnalyzeMarkdown,
  renderAnalyzeTerminal,
  renderLlmsTxt,
  renderPackGuideMarkdown,
  renderPlanHtml,
  renderPlanMarkdown,
  renderPlanTerminal,
  renderScanHtml,
  renderScanMarkdown,
  renderScanTerminal,
  renderUpgradeHealthBadgeSvg,
  runAnalyze,
  runApply,
  runApplyAll,
  runApplyNext,
  runPackTest,
  runPlan,
  runRollback,
  runScan,
  runVerifiers,
  scaffoldPack,
  writeVerifyReceipt,
  type LlmProvider,
  type UpgradePlan,
} from "newleaf-core";

export const CLI_VERSION = "0.0.76";

export function createProgram(): Command {
  const program = new Command();

  program
    .name("newleaf")
    .description("Safe, verified upgrades and migrations for JS/TS projects")
    .version(CLI_VERSION)
    .option("--json", "Output machine-readable JSON", false)
    .option("--verbose", "Print detailed logs", false);

  program
    .command("interactive")
    .description("Auto-detect stack and interactively pick migration targets")
    .option("--dir <path>", "Target project directory", ".")
    .option("--offline", "Use cached data only without network requests", false)
    .action(async (opts: { dir: string; offline: boolean }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const projectRoot = resolve(opts.dir);
      try {
        const res = await runInteractiveWizard({
          projectRoot,
          offline: opts.offline,
        });
        if (globals.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        }
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  program
    .command("analyze")
    .description("Run pre-migration readiness audit and generate migration-audit.md")
    .option("--dir <path>", "Target project directory", ".")
    .action(async (opts: { dir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const projectRoot = resolve(opts.dir);
      try {
        const report = await runAnalyze({ projectRoot });
        if (globals.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          const auditPath = join(projectRoot, "migration-audit.md");
          await writeFile(auditPath, renderAnalyzeMarkdown(report), "utf8");
          process.stdout.write(renderAnalyzeTerminal(report));
          process.stderr.write(`[newleaf] Readiness audit report: ${auditPath}\n`);
        }
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  program
    .command("scan")
    .description("Scan project dependencies, Node EOL, advisories, and upgrade paths")
    .option("--dir <path>", "Target project directory", ".")
    .option("--format <format>", "Output format (terminal, md, html, json)", "terminal")
    .option("--offline", "Use cached data only without network requests", false)
    .option("--badge <file>", "Write an upgrade-health SVG badge to the given path")
    .option("--analyze", "Run pre-migration readiness audit and generate migration-audit.md", false)
    .action(
      async (
        opts: { dir: string; format: string; offline: boolean; badge?: string; analyze: boolean },
        cmd: Command,
      ) => {
        const globals = cmd.optsWithGlobals<{ json?: boolean; verbose?: boolean }>();
        const logger = createLogger({ level: globals.verbose ? "debug" : "silent" });
        const projectRoot = resolve(opts.dir);
        const outputFormat = globals.json ? "json" : opts.format;

        if (opts.analyze) {
          try {
            const report = await runAnalyze({ projectRoot });
            if (outputFormat === "json") {
              process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
            } else if (outputFormat === "md") {
              process.stdout.write(renderAnalyzeMarkdown(report));
            } else {
              const auditPath = join(projectRoot, "migration-audit.md");
              await writeFile(auditPath, renderAnalyzeMarkdown(report), "utf8");
              process.stdout.write(renderAnalyzeTerminal(report));
              process.stderr.write(`[newleaf] Readiness audit report: ${auditPath}\n`);
            }
          } catch (error) {
            if (error instanceof NewLeafError) {
              process.stderr.write(`${error.format()}\n`);
              process.exitCode = 2;
              return;
            }
            throw error;
          }
          return;
        }

        const onProgress = globals.json
          ? undefined
          : (msg: string) => {
              process.stderr.write(`[newleaf] ${msg}\n`);
            };

        try {
          logger.debug(`Scanning project at ${projectRoot}`);
          const result = await runScan({
            projectRoot,
            offline: opts.offline,
            ...(onProgress !== undefined ? { onProgress } : {}),
          });

          if (opts.badge) {
            const svg = renderUpgradeHealthBadgeSvg(result);
            await writeFile(resolve(opts.badge), svg, "utf8");
          }

          if (outputFormat === "json") {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else if (outputFormat === "md") {
            process.stdout.write(renderScanMarkdown(result));
          } else if (outputFormat === "html") {
            process.stdout.write(renderScanHtml(result));
          } else {
            const reportsDir = join(projectRoot, ".newleaf", "reports");
            const autoMdPath = join(reportsDir, "scan.md");
            const autoHtmlPath = join(reportsDir, "scan.html");
            await mkdir(reportsDir, { recursive: true });
            await writeFile(autoMdPath, renderScanMarkdown(result), "utf8");
            await writeFile(autoHtmlPath, renderScanHtml(result), "utf8");
            process.stdout.write(renderScanTerminal(result, { verbose: Boolean(globals.verbose) }));
            process.stderr.write(`[newleaf] Markdown report: ${autoMdPath}\n`);
            process.stderr.write(`[newleaf] Visual HTML report: ${autoHtmlPath}\n`);
          }

          const hasCriticalOrHigh = result.findings.some(
            (f) => f.severity === "critical" || f.severity === "high",
          );
          process.exitCode = hasCriticalOrHigh ? 1 : 0;
        } catch (error) {
          if (error instanceof NewLeafError) {
            process.stderr.write(`${error.format()}\n`);
            process.exitCode = 2;
            return;
          }
          throw error;
        }
      },
    );

  program
    .command("plan")
    .description("Generate an ordered, safe upgrade or migration plan")
    .argument("[targets...]", "Optional targets (e.g. node@22 react@19)")
    .option("--dir <path>", "Target project directory", ".")
    .option("--target <id>", "Specific upgrade or migration pack target")
    .option("--all", "Plan upgrades for all outdated packages", false)
    .option(
      "--safe-majors",
      "Gate unbacked cross-major upgrades out of --all steps (only schedule safe-minor and pack-backed)",
      false,
    )
    .option("--suggest", "Suggest possible upgrade and migration paths", false)
    .option("--offline", "Use cached data only without network requests", false)
    .option(
      "--dry-run-resolve",
      "Run npm --dry-run dependency resolution on planned dependencies",
      false,
    )
    .option(
      "--ts",
      "Chain JS-to-TS conversion before NestJS scaffolding when applicable",
      false,
    )
    .option(
      "--nest-version <version>",
      "Target NestJS major version for express-to-nestjs (10, 11, or 12)",
    )
    .option("--no-write", "Do not write .newleaf/plan.json")
    .action(
      async (
        targets: string[],
        opts: {
          dir: string;
          target?: string;
          all: boolean;
          safeMajors: boolean;
          suggest: boolean;
          offline: boolean;
          dryRunResolve: boolean;
          ts: boolean;
          nestVersion?: string;
          write: boolean;
        },
        cmd: Command,
      ) => {
        const globals = cmd.optsWithGlobals<{ json?: boolean; verbose?: boolean }>();
        const projectRoot = resolve(opts.dir);

        const onProgress = globals.json
          ? undefined
          : (msg: string) => {
              process.stderr.write(`[newleaf] ${msg}\n`);
            };

        try {
          if (opts.suggest) {
            const scan = await runScan({
              projectRoot,
              offline: opts.offline,
              ...(onProgress !== undefined ? { onProgress } : {}),
            });
            if (globals.json) {
              process.stdout.write(`${JSON.stringify(scan.suggestedPaths, null, 2)}\n`);
            } else {
              for (const p of scan.suggestedPaths) {
                process.stdout.write(`- [${p.kind}] ${p.title} -> ${p.command}\n`);
              }
            }
            return;
          }

          const allTargets = opts.target ? [...targets, opts.target] : targets;
          let nestVersion: "10" | "11" | "12" | undefined;
          if (opts.nestVersion !== undefined) {
            if (
              opts.nestVersion !== "10" &&
              opts.nestVersion !== "11" &&
              opts.nestVersion !== "12"
            ) {
              throw new NewLeafError({
                code: "E_CONFIG_INVALID",
                message: `Invalid --nest-version "${opts.nestVersion}".`,
                likelyCause: "Unsupported NestJS major version.",
                nextStep: "Use --nest-version 10, 11, or 12.",
              });
            }
            nestVersion = opts.nestVersion;
          }
          const plan = await runPlan({
            projectRoot,
            targets: allTargets,
            all: opts.all,
            safeMajorsOnly: opts.safeMajors,
            ts: opts.ts,
            ...(nestVersion !== undefined ? { nestVersion } : {}),
            dryRunResolve: opts.dryRunResolve,
            scanOptions: {
              offline: opts.offline,
              ...(onProgress !== undefined ? { onProgress } : {}),
            },
            writePlan: opts.write,
          });

          if (globals.json) {
            process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
          } else {
            if (opts.write) {
              const reportsDir = join(projectRoot, ".newleaf", "reports");
              const planMdPath = join(reportsDir, "plan.md");
              const planHtmlPath = join(reportsDir, "plan.html");
              await mkdir(reportsDir, { recursive: true });
              await writeFile(planMdPath, renderPlanMarkdown(plan), "utf8");
              await writeFile(planHtmlPath, renderPlanHtml(plan), "utf8");
              process.stderr.write(
                `[newleaf] Implementation plan (Markdown/Agent): ${planMdPath}\n`,
              );
              process.stderr.write(
                `[newleaf] Implementation plan (Visual HTML): ${planHtmlPath}\n`,
              );
            }
            process.stdout.write(renderPlanTerminal(plan));
          }
        } catch (error) {
          if (error instanceof NewLeafError) {
            process.stderr.write(`${error.format()}\n`);
            process.exitCode = 2;
            return;
          }
          throw error;
        }
      },
    );

  program
    .command("apply")
    .description("Apply planned upgrade steps on isolated git branches")
    .option("--step <id>", "Step ID to apply")
    .option("--next", "Apply the next pending step in the plan", false)
    .option("--all", "Apply all pending steps sequentially, stopping on first failure", false)
    .option("--out-dir <path>", "Copy project into a new folder and apply changes there")
    .option("--dir <path>", "Target project directory", ".")
    .option("--dry-run", "Preview changes without modifying files", false)
    .option(
      "--auto-branch",
      "Auto-create chore/react-modernize branch if working tree is dirty",
      false,
    )
    .option("--skip-install", "Skip package manager install", false)
    .option(
      "--safeguard",
      "Opt-in: wire react-safeguard error boundary & dev inspector into migrated React/Next.js apps",
      false,
    )
    .option(
      "--ts",
      "Convert JS/JSX source and generated Next.js files to TypeScript (.ts/.tsx)",
      false,
    )
    .action(
      async (
        opts: {
          step?: string;
          next: boolean;
          all: boolean;
          outDir?: string;
          dir: string;
          dryRun: boolean;
          autoBranch: boolean;
          skipInstall: boolean;
          safeguard: boolean;
          ts: boolean;
        },
        cmd: Command,
      ) => {
        const globals = cmd.optsWithGlobals<{ json?: boolean; verbose?: boolean }>();
        const logger = createLogger({ level: globals.verbose ? "debug" : "silent" });
        const sourceRoot = resolve(opts.dir);

        if (!opts.step && !opts.next && !opts.all) {
          process.stderr.write("Usage error: pass --step <id>, --next, or --all.\n");
          process.exitCode = 3;
          return;
        }

        try {
          const projectRoot = opts.outDir
            ? await prepareOutDirWorkspace({
                sourceRoot,
                outDir: resolve(opts.outDir),
                logger,
              })
            : sourceRoot;

          if (opts.outDir && !globals.json) {
            process.stderr.write(`[newleaf] Created new project workspace at ${projectRoot}\n`);
          }

          const config = await loadConfig(projectRoot);
          let llmProvider: LlmProvider | undefined;
          if (config.repair.enabled && config.llm) {
            llmProvider = createLlmProvider(config);
          }

          if (opts.all) {
            const results = await runApplyAll({
              projectRoot,
              dryRun: opts.dryRun,
              skipInstall: opts.skipInstall,
              safeguard: opts.safeguard,
              ts: opts.ts,
              config,
              ...(llmProvider !== undefined ? { llmProvider } : {}),
              logger,
              onStepComplete: (r) => {
                if (!globals.json) {
                  process.stderr.write(
                    `[newleaf] Step ${r.stepId} (${r.branch}): ${r.status} | unresolved=${String(r.unresolved.length)}\n`,
                  );
                }
              },
            });
            if (!opts.dryRun && results.length > 0) {
              let parsedPlan: UpgradePlan | undefined;
              try {
                parsedPlan = JSON.parse(
                  await readFile(join(projectRoot, ".newleaf", "plan.json"), "utf8"),
                ) as UpgradePlan;
              } catch {
                // Ignore missing/unreadable plan.json
              }
              const receipt = buildVerifyReceipt({
                stepResults: results,
                ...(parsedPlan !== undefined ? { plan: parsedPlan } : {}),
              });
              const { mdPath } = await writeVerifyReceipt(projectRoot, receipt);
              if (!globals.json) {
                process.stderr.write(`[newleaf] Verification receipt: ${mdPath}\n`);
                if (parsedPlan?.steps.some((s) => s.packId === "express-to-nestjs")) {
                  process.stderr.write(
                    "[newleaf] Next: export GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, or GROQ_API_KEY and run `newleaf port --all` to AI-port scaffolded modules into native NestJS services & DTOs.\n",
                  );
                }
              }
            }
            if (globals.json) {
              process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
            } else {
              for (const r of results) {
                if (opts.dryRun && r.dryRunPreview) {
                  process.stdout.write(`\n=== Dry-Run Diff (${r.stepId}) ===\n${r.dryRunPreview}`);
                }
              }
              process.stdout.write(`Applied ${String(results.length)} step(s).\n`);
            }
            const allOk = results.every((r) => r.status === "success");
            process.exitCode = allOk ? 0 : 1;
            return;
          }

          const result = opts.next
            ? await runApplyNext({
                projectRoot,
                dryRun: opts.dryRun,
                skipInstall: opts.skipInstall,
                safeguard: opts.safeguard,
                ts: opts.ts,
                config,
                ...(llmProvider !== undefined ? { llmProvider } : {}),
                logger,
              })
            : await runApply({
                projectRoot,
                stepId: opts.step ?? "",
                dryRun: opts.dryRun,
                autoBranch: opts.autoBranch,
                skipInstall: opts.skipInstall,
                safeguard: opts.safeguard,
                ts: opts.ts,
                config,
                ...(llmProvider !== undefined ? { llmProvider } : {}),
                logger,
              });

          if (!result) {
            if (globals.json) {
              process.stdout.write(
                `${JSON.stringify({ ok: true, message: "No pending steps" })}\n`,
              );
            } else {
              process.stdout.write("All planned steps are already complete.\n");
            }
            return;
          }

          if (globals.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            if (opts.dryRun && result.dryRunPreview) {
              process.stdout.write(result.dryRunPreview);
            }
            process.stdout.write(
              `Step ${result.stepId} (${result.branch}): ${result.status} | commits=${String(result.commits.length)} | unresolved=${String(result.unresolved.length)}\n`,
            );
            for (const item of result.unresolved) {
              process.stdout.write(`  - ${item}\n`);
            }
          }
          process.exitCode = result.status === "success" ? 0 : 1;
        } catch (error) {
          if (error instanceof NewLeafError) {
            process.stderr.write(`${error.format()}\n`);
            process.exitCode = 2;
            return;
          }
          throw error;
        }
      },
    );

  program
    .command("status")
    .description("Show progress of the current upgrade plan")
    .option("--dir <path>", "Target project directory", ".")
    .action(async (opts: { dir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const projectRoot = resolve(opts.dir);

      try {
        const entries = await getStatus(projectRoot);
        if (globals.json) {
          process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
        } else {
          for (const e of entries) {
            process.stdout.write(
              `[${e.stepId}] ${e.status.padEnd(11)} ${e.title}${e.branch ? ` (${e.branch})` : ""}\n`,
            );
          }
        }
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  program
    .command("rollback")
    .description("Roll back an applied upgrade step")
    .requiredOption("--step <id>", "Step ID to roll back")
    .option("--dir <path>", "Target project directory", ".")
    .action(async (opts: { step: string; dir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const projectRoot = resolve(opts.dir);

      try {
        const res = await runRollback({ projectRoot, stepId: opts.step });
        if (globals.json) {
          process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
        } else {
          process.stdout.write(
            `Rolled back ${res.stepId} -> ${res.restoredBranch} (${res.restoredCommit})\n`,
          );
        }
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  program
    .command("report")
    .description("Render scan or upgrade results")
    .option("--dir <path>", "Target project directory", ".")
    .option("--format <format>", "Output format (terminal, md, json)", "terminal")
    .action(async (opts: { dir: string; format: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const projectRoot = resolve(opts.dir);
      const state = await loadApplyState(projectRoot);

      if (globals.json || opts.format === "json") {
        process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
        return;
      }

      const steps = Object.values(state.steps);
      if (steps.length === 0) {
        process.stdout.write("No applied steps recorded yet.\n");
        return;
      }

      for (const s of steps) {
        process.stdout.write(
          `${opts.format === "md" ? "## " : ""}${s.stepId} (${s.branch}) — ${s.status}\n`,
        );
        for (const u of s.unresolved) {
          process.stdout.write(`- Unresolved: ${u}\n`);
        }
      }
    });

  const packCmd = program.command("pack").description("Author and test upgrade packs");

  packCmd
    .command("new")
    .description("Scaffold a new upgrade pack")
    .argument("<id>", "Pack ID (e.g. react-17-to-18)")
    .option("--packs-dir <path>", "Packs root directory", "packs")
    .action(async (id: string, opts: { packsDir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      try {
        const packDir = await scaffoldPack(resolve(opts.packsDir), id);
        if (globals.json) {
          process.stdout.write(`${JSON.stringify({ ok: true, packId: id, packDir }, null, 2)}\n`);
        } else {
          process.stdout.write(`Scaffolded pack ${id} at ${packDir}\n`);
        }
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  packCmd
    .command("test")
    .description("Run fixture and idempotency tests for a pack")
    .argument("<id>", "Pack ID")
    .option("--packs-dir <path>", "Packs root directory", "packs")
    .action(async (id: string, opts: { packsDir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      try {
        const result = await runPackTest(resolve(opts.packsDir, id));
        if (globals.json) {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        } else {
          process.stdout.write(
            `Pack ${result.packId}: ${result.passed ? "PASS" : "FAIL"} (idempotent=${String(result.idempotent)})\n`,
          );
          for (const diff of result.diffs) {
            process.stdout.write(`  - ${diff}\n`);
          }
        }
        process.exitCode = result.passed ? 0 : 1;
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  packCmd
    .command("guides")
    .description("Render public Markdown guides and llms.txt from packs")
    .option("--packs-dir <path>", "Packs root directory", "packs")
    .option("--out <dir>", "Output docs directory", "docs")
    .action(async (opts: { packsDir: string; out: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean }>();
      const outDir = resolve(opts.out);
      const guidesDir = join(outDir, "guides");
      await mkdir(guidesDir, { recursive: true });

      const packs = await loadPacksFromDirs([resolve(opts.packsDir)]);
      for (const pack of packs) {
        await writeFile(
          join(guidesDir, `${pack.manifest.id}.md`),
          renderPackGuideMarkdown(pack),
          "utf8",
        );
      }
      await writeFile(join(outDir, "llms.txt"), renderLlmsTxt(packs), "utf8");

      if (globals.json) {
        process.stdout.write(
          `${JSON.stringify({ ok: true, count: packs.length, outDir }, null, 2)}\n`,
        );
      } else {
        process.stdout.write(
          `Generated ${String(packs.length)} guides and llms.txt in ${outDir}\n`,
        );
      }
    });

  program
    .command("verify")
    .description("Run build, typecheck, lint, and test verifiers and write .newleaf/verify.json")
    .option("--dir <path>", "Target project directory", ".")
    .action(async (opts: { dir: string }, cmd: Command) => {
      const globals = cmd.optsWithGlobals<{ json?: boolean; verbose?: boolean }>();
      const projectRoot = resolve(opts.dir);
      const logger = createLogger({
        level: globals.verbose ? "debug" : "silent",
      });
      try {
        const { context } = await detectProject(projectRoot);
        const config = await loadConfig(projectRoot);
        const onProgress = globals.json
          ? undefined
          : (msg: string) => {
              process.stderr.write(`[newleaf] ${msg}\n`);
            };
        const results = await runVerifiers({
          project: context,
          stepId: "verify",
          config: config.verify,
          ...(onProgress !== undefined ? { onProgress } : {}),
          logger,
        });
        const receipt = buildVerifyReceipt({
          stepResults: [
            {
              stepId: "verify",
              branch: "current",
              status: results.every((r) => r.status !== "fail") ? "success" : "failed",
              commits: [],
              verify: results,
              repairAttempts: 0,
              unresolved: [],
            },
          ],
        });
        const { jsonPath, mdPath } = await writeVerifyReceipt(projectRoot, receipt);
        if (globals.json) {
          process.stdout.write(`${JSON.stringify({ receipt, results }, null, 2)}\n`);
        } else {
          for (const r of results) {
            const logNote = r.status === "fail" && r.logPath ? ` (log: ${r.logPath})` : "";
            process.stdout.write(`[${r.status.toUpperCase()}] ${r.verifier}${logNote}\n`);
          }
          process.stdout.write(`Receipt: ${jsonPath} / ${mdPath}\n`);
        }
        process.exitCode = receipt.overallStatus === "fail" ? 1 : 0;
      } catch (error) {
        if (error instanceof NewLeafError) {
          process.stderr.write(`${error.format()}\n`);
          process.exitCode = 2;
          return;
        }
        throw error;
      }
    });

  program
    .command("port")
    .description(
      "AI-assisted porting of scaffolded NestJS modules from legacy Express handlers (supports GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, or newleaf.config.json)",
    )
    .option("--module <slug>", "NestJS module slug under src/nest/modules/ (e.g. v1-app-tables)")
    .option("--all", "Port all NestJS modules under src/nest/modules/ sequentially", false)
    .option("--stop-on-error", "With --all, stop on the first module failure", false)
    .option("--list", "List available NestJS module slugs", false)
    .option("--dir <path>", "Target project directory", ".")
    .option("--dry-run", "Preview ported files without writing to disk", false)
    .option("--skip-verify", "Skip running nest:build and nest:test", false)
    .option("--replay-url <url>", "Optional base URL to replay recorded HTTP exchanges against")
    .option("--exchanges <path>", "Optional JSON file of recorded HTTP exchanges")
    .action(
      async (
        opts: {
          module?: string;
          all: boolean;
          stopOnError: boolean;
          list: boolean;
          dir: string;
          dryRun: boolean;
          skipVerify: boolean;
          replayUrl?: string;
          exchanges?: string;
        },
        cmd: Command,
      ) => {
        const globals = cmd.optsWithGlobals<{ json?: boolean; verbose?: boolean }>();
        const logger = createLogger({ level: globals.verbose ? "debug" : "silent" });
        const projectRoot = resolve(opts.dir);

        try {
          if (opts.list || (!opts.module && !opts.all)) {
            const modules = await listNestModules(projectRoot);
            if (globals.json) {
              process.stdout.write(`${JSON.stringify({ modules }, null, 2)}\n`);
            } else if (modules.length === 0) {
              process.stdout.write("No NestJS modules found under src/nest/modules/.\n");
            } else {
              process.stdout.write(`Available NestJS modules (${String(modules.length)}):\n`);
              for (const m of modules) {
                process.stdout.write(`  - ${m}\n`);
              }
            }
            if (!opts.list && !opts.module && !opts.all) {
              process.exitCode = 2;
            }
            return;
          }

          if (opts.all) {
            const batch = await portAllNestModules({
              projectRoot,
              dryRun: opts.dryRun,
              skipVerify: opts.skipVerify,
              stopOnError: opts.stopOnError,
              ...(opts.replayUrl !== undefined ? { replayBaseUrl: opts.replayUrl } : {}),
              ...(opts.exchanges !== undefined ? { exchangesFile: opts.exchanges } : {}),
              logger,
              ...(globals.json
                ? {}
                : {
                    onProgress: (ev) => {
                      if (ev.phase === "start") {
                        process.stderr.write(
                          `[newleaf] [${String(ev.index)}/${String(ev.total)}] Porting ${ev.moduleSlug}...\n`,
                        );
                      } else if (ev.phase === "done") {
                        const tokNote =
                          ev.totalTokens !== undefined
                            ? ` (${ev.totalTokens.toLocaleString()} tokens)`
                            : "";
                        process.stderr.write(
                          `[newleaf] [${String(ev.index)}/${String(ev.total)}] ${ev.moduleSlug}: ${ev.verified ? "ok" : "failed"}${tokNote}\n`,
                        );
                      } else {
                        process.stderr.write(
                          `[newleaf] [${String(ev.index)}/${String(ev.total)}] ${ev.moduleSlug}: error (${ev.error ?? "unknown"})\n`,
                        );
                      }
                    },
                  }),
            });

            if (globals.json) {
              process.stdout.write(`${JSON.stringify(batch, null, 2)}\n`);
            } else {
              process.stdout.write(
                `[newleaf] Ported ${String(batch.succeeded)}/${String(batch.total)} module(s) (${String(batch.failed)} failed).\n`,
              );
              process.stdout.write(
                `[newleaf] AI token usage (${batch.tokenUsage.provider}): input=${batch.tokenUsage.inputTokens.toLocaleString()} output=${batch.tokenUsage.outputTokens.toLocaleString()} total=${batch.tokenUsage.totalTokens.toLocaleString()}\n`,
              );
              for (const err of batch.errors) {
                process.stderr.write(`[newleaf] Failed ${err.moduleSlug}: ${err.message}\n`);
              }
            }
            process.exitCode = batch.failed > 0 ? 1 : 0;
            return;
          }

          const result = await portNestModule({
            projectRoot,
            moduleSlug: opts.module ?? "",
            dryRun: opts.dryRun,
            skipVerify: opts.skipVerify,
            ...(opts.replayUrl !== undefined ? { replayBaseUrl: opts.replayUrl } : {}),
            ...(opts.exchanges !== undefined ? { exchangesFile: opts.exchanges } : {}),
            logger,
          });

          if (globals.json) {
            process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
          } else {
            process.stdout.write(`[newleaf] Ported module "${result.moduleSlug}": ${result.summary}\n`);
            if (result.referencedLegacyFiles.length > 0) {
              process.stdout.write(
                `[newleaf] Legacy context: ${result.referencedLegacyFiles.join(", ")}\n`,
              );
            }
            if (result.dryRun) {
              process.stdout.write("[newleaf] Dry run: no files written.\n");
            } else {
              process.stdout.write(
                `[newleaf] Updated ${String(result.updatedFiles.length)} file(s): ${result.updatedFiles.join(", ")}\n`,
              );
              process.stdout.write(
                `[newleaf] Verified: ${result.verified ? "pass" : "fail"} (attempts=${String(result.attempts)})\n`,
              );
              process.stdout.write(
                `[newleaf] AI token usage (${result.tokenUsage.provider}): input=${result.tokenUsage.inputTokens.toLocaleString()} output=${result.tokenUsage.outputTokens.toLocaleString()} total=${result.tokenUsage.totalTokens.toLocaleString()}\n`,
              );
            }
          }
          process.exitCode = result.dryRun || result.verified ? 0 : 1;
        } catch (error) {
          if (error instanceof NewLeafError) {
            process.stderr.write(`${error.format()}\n`);
            process.exitCode = 2;
            return;
          }
          throw error;
        }
      },
    );

  return program;
}

function isCliEntrypoint(): boolean {
  if (typeof process === "undefined" || !Array.isArray(process.argv) || !process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes("--interactive") || (rawArgs.length === 0 && process.stdin.isTTY)) {
    void runInteractiveWizard({ projectRoot: resolve(".") });
  } else {
    void createProgram().parseAsync();
  }
}
