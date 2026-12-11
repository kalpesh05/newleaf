import { NewLeafError } from "../errors.js";
import type { Logger } from "../logger.js";
import { runCommand } from "../run-command.js";

export async function hasUncommittedChanges(cwd: string, logger?: Logger): Promise<boolean> {
  const res = await runCommand("git", ["status", "--porcelain"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  return res.stdout.trim().length > 0;
}

export async function ensureModernizeBranch(
  cwd: string,
  branchName = "chore/react-modernize",
  logger?: Logger,
): Promise<{ branch: string; created: boolean; hadUncommittedChanges: boolean }> {
  const dirty = await hasUncommittedChanges(cwd, logger);
  const current = await getCurrentBranch(cwd, logger);
  if (current === branchName) {
    return { branch: current, created: false, hadUncommittedChanges: dirty };
  }
  await checkoutNewBranch(cwd, branchName, logger);
  return { branch: branchName, created: true, hadUncommittedChanges: dirty };
}

export async function ensureCleanTree(cwd: string, logger?: Logger): Promise<void> {
  const res = await runCommand("git", ["status", "--porcelain"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  if (res.stdout.trim().length > 0) {
    throw new NewLeafError({
      code: "E_DIRTY_TREE",
      message: "Working tree has uncommitted changes.",
      likelyCause: "Modified or untracked files exist in the repository.",
      nextStep: "Commit or stash your changes before running newleaf apply.",
    });
  }
}

export async function getCurrentBranch(cwd: string, logger?: Logger): Promise<string> {
  const res = await runCommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  return res.stdout.trim();
}

export async function getHeadCommit(cwd: string, logger?: Logger): Promise<string> {
  const res = await runCommand("git", ["rev-parse", "HEAD"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  return res.stdout.trim();
}

export async function checkoutNewBranch(
  cwd: string,
  branchName: string,
  logger?: Logger,
): Promise<void> {
  await runCommand("git", ["checkout", "-b", branchName], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
}

export async function checkoutBranch(
  cwd: string,
  branchName: string,
  logger?: Logger,
): Promise<void> {
  await runCommand("git", ["checkout", branchName], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
}

export async function commitAll(
  cwd: string,
  message: string,
  logger?: Logger,
): Promise<string | undefined> {
  const status = await runCommand("git", ["status", "--porcelain"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  if (status.stdout.trim().length === 0) {
    return undefined;
  }

  await runCommand("git", ["add", "-A"], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  await runCommand("git", ["commit", "-m", message], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
  return getHeadCommit(cwd, logger);
}

export async function resetHard(cwd: string, commitSha: string, logger?: Logger): Promise<void> {
  await runCommand("git", ["reset", "--hard", commitSha], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
}

export async function deleteBranch(
  cwd: string,
  branchName: string,
  logger?: Logger,
): Promise<void> {
  await runCommand("git", ["branch", "-D", branchName], {
    cwd,
    ...(logger !== undefined ? { logger } : {}),
    throwOnNonZero: true,
  });
}
