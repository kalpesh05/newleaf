import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { VerifyResult } from "../types.js";

export interface DeterministicRepairResult {
  fixedFiles: string[];
}

/**
 * Applies safe, deterministic fixes for common post-upgrade compiler diagnostics
 * (stale `.js`/`.jsx` import specifiers when `.ts`/`.tsx` exists, `autoClose: true` -> `5000`).
 */
export async function applyDeterministicCompileFixes(
  projectRoot: string,
  regressions: VerifyResult[],
): Promise<DeterministicRepairResult> {
  const root = resolve(projectRoot);
  const fixedFiles = new Set<string>();
  const failuresByFile = new Map<string, { line?: number; message: string }[]>();

  for (const reg of regressions) {
    for (const f of reg.failures) {
      if (!f.file) continue;
      const list = failuresByFile.get(f.file) ?? [];
      list.push({ ...(f.line !== undefined ? { line: f.line } : {}), message: f.message });
      failuresByFile.set(f.file, list);
    }
  }

  for (const [relFile, failures] of failuresByFile.entries()) {
    const absFile = resolve(root, relFile);
    if (!absFile.startsWith(root) || !existsSync(absFile)) continue;

    let src: string;
    try {
      src = await readFile(absFile, "utf8");
    } catch {
      continue;
    }
    const lines = src.split("\n");
    let changed = false;

    for (const f of failures) {
      const lineIdx = f.line !== undefined ? f.line - 1 : -1;
      // 1. Fix autoClose: true -> autoClose: 5000 (react-toastify ToastOptions)
      if (/Type 'true' is not assignable to type 'number \| false'/.test(f.message)) {
        if (lineIdx >= 0 && lineIdx < lines.length && lines[lineIdx]?.includes("autoClose: true")) {
          lines[lineIdx] = lines[lineIdx].replace(/\bautoClose\s*:\s*true\b/g, "autoClose: 5000");
          changed = true;
        }
      }

      // 1b. Fix ToastOptions position string -> as const
      if (/ToastOptions/.test(f.message) && /Types of property 'position'/.test(f.message)) {
        for (
          let i = Math.max(0, lineIdx - 3);
          i < Math.min(lines.length, (lineIdx >= 0 ? lineIdx : 0) + 5);
          i += 1
        ) {
          const curLine = lines[i];
          if (curLine && /\bposition\s*:\s*(['"][^'"]+['"])(?!\s*as\s+const)/.test(curLine)) {
            lines[i] = curLine.replace(
              /\bposition\s*:\s*(['"][^'"]+['"])/,
              "position: $1 as const",
            );
            changed = true;
            break;
          }
        }
      }

      // 2. Fix stale .js/.jsx specifier when .ts/.tsx exists on disk (single or double quotes)
      const modMatch =
        /Cannot find module ['"](\.[^'"]+)\.(jsx?)['"]|Can't resolve ['"](\.[^'"]+)\.(jsx?)['"]/.exec(
          f.message,
        );
      const specBase = modMatch?.[1] ?? modMatch?.[3];
      const staleExt = modMatch?.[2] ?? modMatch?.[4];
      if (specBase && staleExt) {
        const targetBase = resolve(dirname(absFile), specBase);
        if (
          existsSync(`${targetBase}.ts`) ||
          existsSync(`${targetBase}.tsx`) ||
          existsSync(join(targetBase, "index.ts")) ||
          existsSync(join(targetBase, "index.tsx"))
        ) {
          const fullSpec = `${specBase}.${staleExt}`;
          if (src.includes(fullSpec)) {
            for (let i = 0; i < lines.length; i += 1) {
              const curLine = lines[i];
              if (curLine && curLine.includes(fullSpec)) {
                lines[i] = curLine.replaceAll(fullSpec, specBase);
                changed = true;
              }
            }
          }
        }
      }
    }

    if (changed) {
      await writeFile(absFile, lines.join("\n"), "utf8");
      fixedFiles.add(relFile);
    }
  }

  return { fixedFiles: [...fixedFiles] };
}
