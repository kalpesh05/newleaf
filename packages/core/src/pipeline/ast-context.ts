import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import ts from "typescript";
import type { FileChange, PlannedMove, TransformDiagnostic } from "./plugin-api.js";

const DEFAULT_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "coverage",
]);

const DEFAULT_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);

export interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

export interface AstFileEntry {
  path: string;
  absPath: string;
  originalContent: string;
  currentContent: string;
  created: boolean;
  deleted: boolean;
  isIgnored: boolean;
  sourceFile: ts.SourceFile;
}

export interface AstContextOptions {
  skipDirs?: string[];
  extensions?: string[];
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".ts":
      return ts.ScriptKind.TS;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.Unknown;
  }
}

/**
 * Returns true if the file has a top-of-file `@migrate-ignore` directive
 * in leading comments before the first statement.
 */
export function hasFileIgnoreDirective(sourceText: string): boolean {
  const lines = sourceText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (/^\/\/\s*@migrate-ignore\b/.test(trimmed)) return true;
    if (/^\/\*\s*@migrate-ignore\b/.test(trimmed)) return true;
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      if (/@migrate-ignore\b/.test(trimmed)) return true;
      continue;
    }
    break;
  }
  return false;
}

/**
 * Returns true if an AST node has a leading `// @migrate-ignore` or `/* @migrate-ignore * /` comment.
 */
export function hasNodeIgnoreDirective(sourceFile: ts.SourceFile, node: ts.Node): boolean {
  const ranges = ts.getLeadingCommentRanges(sourceFile.text, node.getFullStart());
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((range) => {
    const comment = sourceFile.text.slice(range.pos, range.end);
    return /@migrate-ignore\b/.test(comment);
  });
}

/**
 * Formats a standardized migration TODO comment for non-deterministic fallbacks.
 */
export function formatMigrateTodo(reason: string): string {
  return `// TODO(migrate): ${reason}`;
}

async function walkDirectory(
  rootDir: string,
  currentDir: string,
  skipDirs: Set<string>,
  extensions: Set<string>,
  out: string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (skipDirs.has(entry.name)) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await walkDirectory(rootDir, full, skipDirs, extensions, out);
    } else if (extensions.has(extname(entry.name).toLowerCase())) {
      out.push(relative(rootDir, full).replace(/\\/g, "/"));
    }
  }
}

/**
 * Shared TypeScript Compiler API AST context for 3-stage migration plugins.
 * Holds all file edits and moves in memory so Stage 3 can preview diffs or write safely.
 */
export class AstContext {
  readonly projectRoot: string;
  private readonly files = new Map<string, AstFileEntry>();
  private readonly moves: PlannedMove[] = [];
  private readonly diagnostics: TransformDiagnostic[] = [];

  private constructor(projectRoot: string, entries: AstFileEntry[]) {
    this.projectRoot = projectRoot;
    for (const entry of entries) {
      this.files.set(entry.path, entry);
    }
  }

  static async fromProject(
    projectRoot: string,
    options: AstContextOptions = {},
  ): Promise<AstContext> {
    const root = resolve(projectRoot);
    const skipDirs = new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS);
    const extensions = new Set(options.extensions ?? DEFAULT_EXTENSIONS);

    const relPaths: string[] = [];
    await walkDirectory(root, root, skipDirs, extensions, relPaths);
    relPaths.sort();

    const entries: AstFileEntry[] = [];
    for (const relPath of relPaths) {
      const absPath = join(root, relPath);
      const content = await readFile(absPath, "utf8");
      const sourceFile = ts.createSourceFile(
        absPath,
        content,
        ts.ScriptTarget.Latest,
        true,
        getScriptKind(relPath),
      );
      entries.push({
        path: relPath,
        absPath,
        originalContent: content,
        currentContent: content,
        created: false,
        deleted: false,
        isIgnored: hasFileIgnoreDirective(content),
        sourceFile,
      });
    }

    return new AstContext(root, entries);
  }

  /**
   * Lists all active (non-deleted) relative file paths.
   * By default excludes files marked with `// @migrate-ignore` at the top.
   */
  getFilePaths(options: { includeIgnored?: boolean } = {}): string[] {
    const includeIgnored = options.includeIgnored ?? false;
    const out: string[] = [];
    for (const entry of this.files.values()) {
      if (entry.deleted) continue;
      if (!includeIgnored && entry.isIgnored) continue;
      out.push(entry.path);
    }
    return out;
  }

  getFileContent(relPath: string): string | undefined {
    const entry = this.files.get(relPath);
    if (!entry || entry.deleted) return undefined;
    return entry.currentContent;
  }

  isFileIgnored(relPath: string): boolean {
    return this.files.get(relPath)?.isIgnored ?? false;
  }

  getSourceFile(relPath: string): ts.SourceFile | undefined {
    const entry = this.files.get(relPath);
    if (!entry || entry.deleted) return undefined;
    return entry.sourceFile;
  }

  /**
   * Traverses a SourceFile's AST and collects nodes matching `guard`,
   * skipping any node (and its subtree) annotated with `@migrate-ignore`.
   */
  findNodes<T extends ts.Node>(
    relPath: string,
    guard: (node: ts.Node) => node is T,
    options: { respectIgnore?: boolean } = {},
  ): T[] {
    const entry = this.files.get(relPath);
    if (!entry || entry.deleted) return [];
    if ((options.respectIgnore ?? true) && entry.isIgnored) return [];

    const sf = entry.sourceFile;
    const respectIgnore = options.respectIgnore ?? true;
    const results: T[] = [];

    const visit = (node: ts.Node): void => {
      if (respectIgnore && node !== sf && hasNodeIgnoreDirective(sf, node)) {
        return;
      }
      if (guard(node)) {
        results.push(node);
      }
      ts.forEachChild(node, visit);
    };

    ts.forEachChild(sf, visit);
    return results;
  }

  /**
   * Applies non-overlapping span edits to a file in memory and refreshes its AST.
   */
  applyTextEdits(relPath: string, edits: TextEdit[]): boolean {
    const entry = this.files.get(relPath);
    if (!entry || entry.deleted || entry.isIgnored || edits.length === 0) {
      return false;
    }

    const sorted = [...edits].sort((a, b) => b.start - a.start);
    let next = entry.currentContent;
    for (const edit of sorted) {
      next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
    }

    if (next === entry.currentContent) return false;
    this.updateEntryContent(entry, next);
    return true;
  }

  /**
   * Rewrites or removes import module specifiers in a file using AST ImportDeclaration nodes.
   * Respects file-level and node-level `@migrate-ignore` directives.
   * Return a new specifier string to rewrite, `null` to delete the import statement,
   * or `undefined` to leave it unchanged.
   */
  rewriteImports(
    relPath: string,
    rewriter: (specifier: string, decl: ts.ImportDeclaration) => string | null | undefined,
  ): boolean {
    const entry = this.files.get(relPath);
    if (!entry || entry.deleted || entry.isIgnored) return false;

    const sf = entry.sourceFile;
    const edits: TextEdit[] = [];

    for (const stmt of sf.statements) {
      if (!ts.isImportDeclaration(stmt)) continue;
      if (hasNodeIgnoreDirective(sf, stmt)) continue;
      if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;

      const currentSpecifier = stmt.moduleSpecifier.text;
      const nextSpecifier = rewriter(currentSpecifier, stmt);
      if (nextSpecifier === undefined || nextSpecifier === currentSpecifier) continue;

      if (nextSpecifier === null) {
        let end = stmt.getEnd();
        const text = entry.currentContent;
        if (text[end] === "\r" && text[end + 1] === "\n") {
          end += 2;
        } else if (text[end] === "\n") {
          end += 1;
        }
        edits.push({
          start: stmt.getStart(sf),
          end,
          replacement: "",
        });
      } else {
        const rawLiteral = stmt.moduleSpecifier.getText(sf);
        const quote = rawLiteral.startsWith("'") ? "'" : '"';
        edits.push({
          start: stmt.moduleSpecifier.getStart(sf),
          end: stmt.moduleSpecifier.getEnd(),
          replacement: `${quote}${nextSpecifier}${quote}`,
        });
      }
    }

    return this.applyTextEdits(relPath, edits);
  }

  /**
   * Stages a full file write (creating a new in-memory file if it didn't exist).
   */
  stageFileWrite(relPath: string, content: string): void {
    const normalized = relPath.replace(/\\/g, "/");
    const existing = this.files.get(normalized);
    if (existing) {
      if (existing.isIgnored) return;
      existing.deleted = false;
      this.updateEntryContent(existing, content);
      return;
    }

    const absPath = join(this.projectRoot, normalized);
    const sourceFile = ts.createSourceFile(
      absPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(normalized),
    );
    this.files.set(normalized, {
      path: normalized,
      absPath,
      originalContent: "",
      currentContent: content,
      created: true,
      deleted: false,
      isIgnored: hasFileIgnoreDirective(content),
      sourceFile,
    });
  }

  /**
   * Stages a file move/rename for Stage 3 (Diff/Writer).
   */
  stageFileMove(from: string, to: string, reason?: string): void {
    const normFrom = from.replace(/\\/g, "/");
    const normTo = to.replace(/\\/g, "/");
    if (normFrom === normTo) return;
    if (this.isFileIgnored(normFrom)) return;

    this.moves.push({
      from: normFrom,
      to: normTo,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  addDiagnostic(diagnostic: TransformDiagnostic): void {
    this.diagnostics.push(diagnostic);
  }

  getChanges(): FileChange[] {
    const changes: FileChange[] = [];
    for (const entry of this.files.values()) {
      if (entry.created || entry.deleted || entry.currentContent !== entry.originalContent) {
        changes.push({
          path: entry.path,
          originalContent: entry.originalContent,
          newContent: entry.currentContent,
          ...(entry.created ? { created: true } : {}),
          ...(entry.deleted ? { deleted: true } : {}),
        });
      }
    }
    return changes.sort((a, b) => a.path.localeCompare(b.path));
  }

  getMoves(): PlannedMove[] {
    return [...this.moves];
  }

  getDiagnostics(): TransformDiagnostic[] {
    return [...this.diagnostics];
  }

  private updateEntryContent(entry: AstFileEntry, nextContent: string): void {
    entry.currentContent = nextContent;
    entry.sourceFile = ts.createSourceFile(
      entry.absPath,
      nextContent,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(entry.path),
    );
  }
}
