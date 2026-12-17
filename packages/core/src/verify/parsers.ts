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
    // Matches Next.js TypeScript check format: ./path/file.tsx:156:69 followed by Type error: ...
    for (let i = 0; i < lines.length; i++) {
      const trimmed = (lines[i] ?? "").trim();
      const nextLoc = /^\.\/([^\s:]+):(\d+):(\d+)$/.exec(trimmed);
      if (nextLoc?.[1] && nextLoc[2]) {
        const nextLine = (lines[i + 1] ?? "").trim();
        if (nextLine.startsWith("Type error:")) {
          failures.push({
            file: nextLoc[1],
            line: Number(nextLoc[2]),
            message: nextLine,
          });
        }
      }
    }
  }

  if (verifier === "build") {
    // Matches bundler module errors: ./src/foo.js followed by Attempted import error / Module not found
    for (let i = 0; i < lines.length; i++) {
      const trimmed = (lines[i] ?? "").trim();
      const modMatch = /^\.\/([^\s:]+\.[jt]sx?(?:\?.*)?)$/.exec(trimmed);
      if (modMatch?.[1]) {
        for (let j = i + 1; j <= Math.min(i + 3, lines.length - 1); j++) {
          const nextLine = (lines[j] ?? "").trim();
          if (/^(?:Attempted import error|Module not found):/.test(nextLine)) {
            failures.push({ file: modMatch[1], message: nextLine });
            break;
          }
        }
      }
      // Matches SSR/runtime ReferenceError/TypeError with stack trace file/line
      const errMatch = /^(?:\[?\s*⨯\s*)?((?:ReferenceError|TypeError|SyntaxError):\s+.+)$/.exec(
        trimmed,
      );
      if (errMatch?.[1]) {
        const nextFrame = (lines[i + 1] ?? "").trim();
        const frameMatch =
          /\((?:\(ssr\)\/)?(?:\.\/)?([^():\s]+\.[jt]sx?):(\d+):\d+\)/.exec(nextFrame) ??
          /at\s+.*?\(([^():\s]+\.[jt]sx?):(\d+):\d+\)/.exec(nextFrame);
        if (frameMatch?.[1]) {
          failures.push({
            file: frameMatch[1],
            ...(frameMatch[2] ? { line: Number(frameMatch[2]) } : {}),
            message: errMatch[1],
          });
        } else {
          failures.push({ message: errMatch[1] });
        }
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
