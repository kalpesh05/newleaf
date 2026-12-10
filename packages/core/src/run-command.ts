import { execa } from "execa";
import { NewLeafError } from "./errors.js";
import { createLogger, type Logger } from "./logger.js";
import type { CommandResult } from "./types.js";

export interface RunCommandOptions {
  cwd: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  logger?: Logger;
  throwOnNonZero?: boolean;
}

export async function runCommand(
  command: string,
  args: string[],
  options: RunCommandOptions,
): Promise<CommandResult> {
  const logger = options.logger ?? createLogger({ level: "silent" });
  const timeoutMs = options.timeoutMs ?? 120_000;
  const startedAt = Date.now();

  logger.debug(`Running command: ${command} ${args.join(" ")}`, {
    cwd: options.cwd,
    timeoutMs,
  });

  const result = await execa(command, args, {
    cwd: options.cwd,
    timeout: timeoutMs,
    reject: false,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });

  const durationMs = Date.now() - startedAt;
  const timedOut = result.timedOut;
  const exitCode = result.exitCode ?? (timedOut ? 124 : 1);

  logger.debug(`Command finished: ${command} ${args.join(" ")}`, {
    exitCode,
    durationMs,
    timedOut,
  });

  if (timedOut) {
    throw new NewLeafError({
      code: "E_COMMAND_TIMEOUT",
      message: `Command timed out after ${String(timeoutMs)}ms: ${command} ${args.join(" ")}`,
      likelyCause: "The subprocess hung or exceeded the configured timeout.",
      nextStep: "Inspect the command output or increase timeoutMs.",
    });
  }

  if (options.throwOnNonZero && exitCode !== 0) {
    throw new NewLeafError({
      code: "E_COMMAND_FAILED",
      message: `Command exited with code ${String(exitCode)}: ${command} ${args.join(" ")}`,
      likelyCause: result.stderr.trim() || "The subprocess returned a non-zero exit code.",
      nextStep: "Review stderr and re-run with --verbose.",
    });
  }

  return {
    command,
    args,
    cwd: options.cwd,
    exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs,
    timedOut,
  };
}
