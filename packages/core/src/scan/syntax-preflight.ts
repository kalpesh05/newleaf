import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";

export interface SourceSyntaxIssue {
  file: string;
  line: number;
  message: string;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".newleaf", "public"]);

async function walkSourceFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkSourceFiles(full)));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".ts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

function findDuplicateImports(
  sf: ts.SourceFile,
  relPath: string,
  issues: SourceSyntaxIssue[],
): void {
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause?.namedBindings) continue;
    const bindings = stmt.importClause.namedBindings;
    if (!ts.isNamedImports(bindings)) continue;
    const seen = new Set<string>();
    for (const el of bindings.elements) {
      const localName = el.name.text;
      if (seen.has(localName)) {
        const pos = sf.getLineAndCharacterOfPosition(el.getStart(sf));
        issues.push({
          file: relPath,
          line: pos.line + 1,
          message: `Duplicate identifier '${localName}' in import`,
        });
      } else {
        seen.add(localName);
      }
    }
  }
}

/**
 * Parses JS/JSX/TS/TSX source files with the TypeScript compiler API to surface
 * pre-existing syntax errors and duplicate imports before migration transforms run.
 */
export async function scanSourceSyntaxIssues(projectRoot: string): Promise<SourceSyntaxIssue[]> {
  const files = (await walkSourceFiles(projectRoot)).sort();
  const issues: SourceSyntaxIssue[] = [];

  for (const absPath of files) {
    const relPath = relative(projectRoot, absPath).replace(/\\/g, "/");
    let content: string;
    try {
      content = await readFile(absPath, "utf8");
    } catch {
      continue;
    }

    const sf = ts.createSourceFile(
      absPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      scriptKindFor(absPath),
    );
    const sfWithDiagnostics = sf as ts.SourceFile & {
      parseDiagnostics?: readonly ts.Diagnostic[];
    };
    const parseDiagnostics = sfWithDiagnostics.parseDiagnostics ?? [];
    for (const diag of parseDiagnostics) {
      const start = diag.start ?? 0;
      const pos = sf.getLineAndCharacterOfPosition(start);
      issues.push({
        file: relPath,
        line: pos.line + 1,
        message: ts.flattenDiagnosticMessageText(diag.messageText, " "),
      });
    }
    findDuplicateImports(sf, relPath, issues);
  }

  return issues;
}
