import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import ts from "typescript";

export interface SourceSyntaxIssue {
  file: string;
  line: number;
  message: string;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "public",
  "docs",
  "coverage",
  "boilerPlateDatabases",
]);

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

const REACT_HOOK_NAMES = new Set([
  "useState",
  "useEffect",
  "useLayoutEffect",
  "useMemo",
  "useCallback",
  "useRef",
  "useContext",
  "useReducer",
]);

function containsDirectReturn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true;
  if (ts.isFunctionLike(node)) return false;
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && containsDirectReturn(child)) found = true;
  });
  return found;
}

function findDirectHookCallName(node: ts.Node): string | undefined {
  if (ts.isFunctionLike(node)) return undefined;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text;
    if (REACT_HOOK_NAMES.has(name)) return name;
  }
  let found: string | undefined;
  ts.forEachChild(node, (child) => {
    if (!found) found = findDirectHookCallName(child);
  });
  return found;
}

function findSuspectReactPatterns(
  sf: ts.SourceFile,
  relPath: string,
  issues: SourceSyntaxIssue[],
): void {
  function visit(node: ts.Node): void {
    // 1. Detect ref={...Id} / ref={*.id} that likely passes a string ID instead of a React ref (#284)
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "ref" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression
    ) {
      const expr = node.initializer.expression;
      const tailName = ts.isIdentifier(expr)
        ? expr.text
        : ts.isPropertyAccessExpression(expr)
          ? expr.name.text
          : undefined;
      if (tailName && /(?:Id|_id)$|^id$/.test(tailName)) {
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        issues.push({
          file: relPath,
          line: pos.line + 1,
          message: `Suspect non-ref expression in 'ref={${expr.getText(sf)}}' (may throw React #284 at runtime)`,
        });
      }
    }

    // 2. Detect conditional early return before React hooks in function bodies (#300)
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)) &&
      node.body &&
      ts.isBlock(node.body)
    ) {
      let earlyReturnLine: number | undefined;
      for (const stmt of node.body.statements) {
        if (ts.isIfStatement(stmt) && earlyReturnLine === undefined) {
          if (
            containsDirectReturn(stmt.thenStatement) ||
            (stmt.elseStatement && containsDirectReturn(stmt.elseStatement))
          ) {
            earlyReturnLine = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
          }
          continue;
        }
        if (earlyReturnLine !== undefined) {
          const hookName = findDirectHookCallName(stmt);
          if (hookName) {
            const pos = sf.getLineAndCharacterOfPosition(stmt.getStart(sf));
            issues.push({
              file: relPath,
              line: pos.line + 1,
              message: `Conditional return (line ${String(earlyReturnLine)}) before React hook '${hookName}' (may throw React #300 at runtime)`,
            });
            earlyReturnLine = undefined;
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);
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
    findSuspectReactPatterns(sf, relPath, issues);
  }

  return issues;
}
