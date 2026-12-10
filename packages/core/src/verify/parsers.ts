import type { VerifyFailure } from "../types.js";

export function parseVerifyFailures(verifier: string, output: string): VerifyFailure[] {
  const failures: VerifyFailure[] = [];
  const lines = output.split(/\r?\n/);

  if (verifier === "typecheck" || verifier === "build") {
    // Matches tsc format: src/foo.ts(12,5): error TS2322: ...
    const tscPattern = /^([^\s(]+)\((\d+),\d+\):\s*error\s+(TS\d+:.*)$/;
    for (const line of lines) {
      const match = tscPattern.exec(line.trim());
      if (match?.[1] && match[2] && match[3]) {
        failures.push({
          file: match[1],
          line: Number(match[2]),
          message: match[3],
        });
      }
    }
  }

  if (verifier === "lint") {
    // Matches eslint unix/stylish lines like /path/file.ts:12:5: error ...
    const eslintColon = /^([^\s:]+):(\d+):\d+:\s*(error\s+.*)$/;
    for (const line of lines) {
      const match = eslintColon.exec(line.trim());
      if (match?.[1] && match[2] && match[3]) {
        failures.push({
          file: match[1],
          line: Number(match[2]),
          message: match[3],
        });
      }
    }
  }

  if (verifier === "test") {
    // Matches vitest/jest FAIL lines: FAIL tests/foo.test.ts > ...
    const testFail = /^\s*(?:FAIL|✕|×)\s+([^\s]+\.(?:test|spec)\.[jt]sx?)(.*)$/;
    for (const line of lines) {
      const match = testFail.exec(line);
      if (match?.[1]) {
        failures.push({
          file: match[1],
          message: match[2]?.trim() || "Test failed",
        });
      }
    }
  }

  if (failures.length === 0 && output.trim().length > 0) {
    const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim() ?? "Check failed";
    failures.push({ message: firstNonEmpty.slice(0, 300) });
  }

  return failures;
}
