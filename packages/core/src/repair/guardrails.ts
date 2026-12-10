import { isAbsolute, normalize } from "node:path";

export interface GuardrailLimits {
  maxFiles: number;
  maxChangedLines: number;
}

export interface GuardrailVerdict {
  allowed: boolean;
  reasons: string[];
  touchedFiles: string[];
  changedLines: number;
}

const FORBIDDEN_FILE_PATTERNS: RegExp[] = [
  /^\.github\/workflows\//,
  /^\.gitlab-ci\.yml$/,
  /(?:^|\/)package-lock\.json$/,
  /(?:^|\/)pnpm-lock\.yaml$/,
  /(?:^|\/)yarn\.lock$/,
  /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/,
  /(?:^|\/)eslint\.config\.[cm]?[jt]s$/,
  /(?:^|\/)\.eslintrc(?:\.[^/]+)?$/,
  /(?:^|\/)vitest\.config\.[cm]?[jt]s$/,
  /(?:^|\/)jest\.config\.[cm]?[jt]s$/,
];

const FORBIDDEN_ADDED_LINE_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /@ts-ignore\b/, reason: "Adds @ts-ignore" },
  { pattern: /@ts-nocheck\b/, reason: "Adds @ts-nocheck" },
  { pattern: /@ts-expect-error\b/, reason: "Adds @ts-expect-error" },
  { pattern: /eslint-disable/, reason: "Adds eslint-disable" },
  { pattern: /\bas\s+any\b/, reason: "Adds 'as any' type cast" },
  { pattern: /:\s*any\b/, reason: "Adds ': any' type annotation" },
  { pattern: /\b(?:it|test|describe)\.(?:skip|only)\s*\(/, reason: "Skips or isolates tests" },
  { pattern: /\b(?:xit|xtest|xdescribe)\s*\(/, reason: "Skips tests (xit/xtest/xdescribe)" },
];

const TEST_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function cleanDiffPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, "");
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function isUnsafePath(filePath: string): boolean {
  if (isAbsolute(filePath)) return true;
  const normalized = normalize(filePath);
  return normalized === ".." || normalized.startsWith("../") || normalized.startsWith("..\\");
}

export function evaluatePatchGuardrails(
  diffText: string,
  limits: GuardrailLimits,
): GuardrailVerdict {
  const reasons: string[] = [];
  const touchedFilesSet = new Set<string>();
  let changedLines = 0;
  let currentFile = "";
  let deletedTestAssertions = 0;
  let addedTestAssertions = 0;

  const lines = diffText.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("--- ")) {
      const p = line.slice(4).trim();
      if (p !== "/dev/null") {
        const cleaned = cleanDiffPath(p);
        currentFile = cleaned;
        touchedFilesSet.add(cleaned);
      }
      continue;
    }

    if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      if (p === "/dev/null" && TEST_FILE_PATTERN.test(currentFile)) {
        reasons.push(`Deletes test file ${currentFile}`);
      } else if (p !== "/dev/null") {
        const cleaned = cleanDiffPath(p);
        currentFile = cleaned;
        touchedFilesSet.add(cleaned);
      }
      continue;
    }

    if (line.startsWith("+") && !line.startsWith("+++")) {
      changedLines += 1;
      const content = line.slice(1);
      for (const rule of FORBIDDEN_ADDED_LINE_PATTERNS) {
        if (rule.pattern.test(content)) {
          reasons.push(`${rule.reason} in ${currentFile || "patch"}`);
        }
      }
      if (TEST_FILE_PATTERN.test(currentFile) && /\b(?:it|test|expect)\s*\(/.test(content)) {
        addedTestAssertions += 1;
      }
      continue;
    }

    if (line.startsWith("-") && !line.startsWith("---")) {
      changedLines += 1;
      const content = line.slice(1);
      if (TEST_FILE_PATTERN.test(currentFile) && /\b(?:it|test|expect)\s*\(/.test(content)) {
        deletedTestAssertions += 1;
      }
    }
  }

  const touchedFiles = [...touchedFilesSet];
  if (touchedFiles.length === 0 || changedLines === 0) {
    reasons.push("Patch is not a valid non-empty unified diff.");
  }

  for (const file of touchedFiles) {
    if (isUnsafePath(file)) {
      reasons.push(`Path escapes project root: ${file}`);
    }
    for (const forbidden of FORBIDDEN_FILE_PATTERNS) {
      if (forbidden.test(file)) {
        reasons.push(`Modifies protected config or lockfile: ${file}`);
      }
    }
  }

  if (deletedTestAssertions > addedTestAssertions) {
    reasons.push("Deletes test cases or assertions without replacement.");
  }

  if (touchedFiles.length > limits.maxFiles) {
    reasons.push(
      `Touches ${String(touchedFiles.length)} files, exceeding maxFiles (${String(limits.maxFiles)}).`,
    );
  }

  if (changedLines > limits.maxChangedLines) {
    reasons.push(
      `Changes ${String(changedLines)} lines, exceeding maxChangedLines (${String(limits.maxChangedLines)}).`,
    );
  }

  return {
    allowed: reasons.length === 0,
    reasons: [...new Set(reasons)],
    touchedFiles,
    changedLines,
  };
}
