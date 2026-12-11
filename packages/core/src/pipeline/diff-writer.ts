import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { FileChange, PlannedMove } from "./plugin-api.js";

const ANSI = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  red: "\u001b[31m",
  green: "\u001b[32m",
  cyan: "\u001b[36m",
  yellow: "\u001b[33m",
};

interface DiffOp {
  type: "equal" | "add" | "del";
  line: string;
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const m = oldLines.length;
  const n = newLines.length;

  // Guard against quadratic memory on huge generated files
  if (m * n > 2_000_000) {
    return [
      ...oldLines.map((line): DiffOp => ({ type: "del", line })),
      ...newLines.map((line): DiffOp => ({ type: "add", line })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: "equal", line: oldLines[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      ops.push({ type: "del", line: oldLines[i] ?? "" });
      i += 1;
    } else {
      ops.push({ type: "add", line: newLines[j] ?? "" });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ type: "del", line: oldLines[i] ?? "" });
    i += 1;
  }
  while (j < n) {
    ops.push({ type: "add", line: newLines[j] ?? "" });
    j += 1;
  }
  return ops;
}

function splitLines(content: string): string[] {
  if (content === "") return [];
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/**
 * Generates a unified diff for a single file change.
 */
export function createUnifiedDiff(
  filePath: string,
  oldContent: string,
  newContent: string,
  options: { color?: boolean; contextLines?: number } = {},
): string {
  if (oldContent === newContent) return "";
  const color = options.color ?? false;
  const ctx = options.contextLines ?? 3;

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const ops = computeLineOps(oldLines, newLines);

  const changeIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]?.type !== "equal") {
      changeIndices.push(idx);
    }
  }
  if (changeIndices.length === 0) return "";

  const hunks: { start: number; end: number }[] = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - ctx);
    const end = Math.min(ops.length - 1, idx + ctx);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      hunks.push({ start, end });
    }
  }

  const paint = (code: string, text: string): string =>
    color ? `${code}${text}${ANSI.reset}` : text;

  const out: string[] = [
    paint(ANSI.bold, `--- a/${filePath}`),
    paint(ANSI.bold, `+++ b/${filePath}`),
  ];

  for (const hunk of hunks) {
    let oldStart = 1;
    let newStart = 1;
    for (let k = 0; k < hunk.start; k += 1) {
      const op = ops[k];
      if (!op) continue;
      if (op.type !== "add") oldStart += 1;
      if (op.type !== "del") newStart += 1;
    }

    let oldCount = 0;
    let newCount = 0;
    const body: string[] = [];
    for (let k = hunk.start; k <= hunk.end; k += 1) {
      const op = ops[k];
      if (!op) continue;
      if (op.type === "equal") {
        oldCount += 1;
        newCount += 1;
        body.push(` ${op.line}`);
      } else if (op.type === "del") {
        oldCount += 1;
        body.push(paint(ANSI.red, `-${op.line}`));
      } else {
        newCount += 1;
        body.push(paint(ANSI.green, `+${op.line}`));
      }
    }

    out.push(
      paint(
        ANSI.cyan,
        `@@ -${String(oldStart)},${String(oldCount)} +${String(newStart)},${String(newCount)} @@`,
      ),
    );
    out.push(...body);
  }

  return `${out.join("\n")}\n`;
}

/**
 * Formats planned file moves and unified diffs for `--dry-run` preview.
 */
export function formatDryRunPreview(
  changes: FileChange[],
  moves: PlannedMove[],
  options: { color?: boolean } = {},
): string {
  const color = options.color ?? false;
  const paint = (code: string, text: string): string =>
    color ? `${code}${text}${ANSI.reset}` : text;

  const sections: string[] = [];

  if (moves.length > 0) {
    const moveLines = [paint(ANSI.bold, "Planned file moves:")];
    for (const move of moves) {
      const suffix = move.reason ? ` (${move.reason})` : "";
      moveLines.push(paint(ANSI.yellow, `  ${move.from} -> ${move.to}${suffix}`));
    }
    sections.push(moveLines.join("\n"));
  }

  for (const change of changes) {
    const diff = createUnifiedDiff(change.path, change.originalContent, change.newContent, {
      color,
    });
    if (diff) {
      sections.push(diff.trimEnd());
    }
  }

  if (sections.length === 0) {
    return "No file changes or moves planned.\n";
  }

  return `${sections.join("\n\n")}\n`;
}

export interface CommitChangesOptions {
  dryRun?: boolean;
  color?: boolean;
}

export interface DiffWriteResult {
  dryRun: boolean;
  writtenFiles: string[];
  executedMoves: PlannedMove[];
  diffs: { path: string; diff: string }[];
  preview: string;
}

/**
 * Stage 3 (Safe Writer / Diff): either generates a `--dry-run` preview without touching disk,
 * or writes all staged changes and executes planned file moves.
 */
export async function commitChanges(
  projectRoot: string,
  changes: FileChange[],
  moves: PlannedMove[],
  options: CommitChangesOptions = {},
): Promise<DiffWriteResult> {
  const dryRun = options.dryRun ?? false;
  const color = options.color ?? false;
  const root = resolve(projectRoot);

  const diffs = changes
    .map((change) => ({
      path: change.path,
      diff: createUnifiedDiff(change.path, change.originalContent, change.newContent, { color }),
    }))
    .filter((d) => d.diff.length > 0);

  const preview = formatDryRunPreview(changes, moves, { color });

  if (dryRun) {
    return {
      dryRun: true,
      writtenFiles: [],
      executedMoves: [],
      diffs,
      preview,
    };
  }

  const writtenFiles: string[] = [];
  for (const change of changes) {
    const targetPath = join(root, change.path);
    if (change.deleted) {
      await rm(targetPath, { force: true });
      writtenFiles.push(change.path);
      continue;
    }
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, change.newContent, "utf8");
    writtenFiles.push(change.path);
  }

  const executedMoves: PlannedMove[] = [];
  for (const move of moves) {
    const fromPath = join(root, move.from);
    const toPath = join(root, move.to);
    await mkdir(dirname(toPath), { recursive: true });
    await rename(fromPath, toPath);
    executedMoves.push(move);
  }

  return {
    dryRun: false,
    writtenFiles,
    executedMoves,
    diffs,
    preview,
  };
}
