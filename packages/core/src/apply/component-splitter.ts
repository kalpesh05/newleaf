import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, relative, resolve } from "node:path";
import ts from "typescript";
import { z } from "zod";
import type { LlmProvider } from "../llm/provider.js";
import type { Logger } from "../logger.js";
import type { RefactorTarget, UpgradeStep } from "../types.js";

const CLIENT_SIGNALS =
  /\b(?:useState|useEffect|useLayoutEffect|useRef|useContext|useReducer|useMemo|useCallback|useImperativeHandle|useTransition|useDeferredValue|useId|useNavigate|useRouter|usePathname|useSearchParams|useSelector|useDispatch|createContext|createRef|connect\(|window\.|document\.|localStorage\.|sessionStorage\.|navigator\.)|extends\s+(?:React\.)?(?:Component|PureComponent)\b|\bon(?:Click|Change|Submit|KeyDown|KeyUp|MouseEnter|MouseLeave|Focus|Blur)=\s*\{/;

const FORBIDDEN_WRITE_FILES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

const LlmRefactorOutputSchema = z.object({
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string(),
      }),
    )
    .min(1),
});

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isSafeRelativePath(projectRoot: string, relPath: string): boolean {
  if (!relPath || relPath.startsWith("/") || relPath.startsWith("\\")) return false;
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.includes("..")) return false;
  if (
    normalized.startsWith(".git/") ||
    normalized.startsWith(".newleaf/") ||
    normalized.startsWith("node_modules/")
  ) {
    return false;
  }
  const base = basename(normalized);
  if (FORBIDDEN_WRITE_FILES.has(base) || base.startsWith(".env")) return false;
  const abs = resolve(projectRoot, normalized);
  return abs.startsWith(resolve(projectRoot));
}

function getScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".ts")) return ts.ScriptKind.TS;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function hasDefaultExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  if (!modifiers) return false;
  return modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  if (!modifiers) return false;
  return modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
}

function isTopLevelComponentStatement(
  stmt: ts.Statement,
): { name: string; isDefault: boolean; isExported: boolean } | null {
  if (ts.isFunctionDeclaration(stmt) && stmt.name && /^[A-Z]/.test(stmt.name.text)) {
    return {
      name: stmt.name.text,
      isDefault: hasDefaultExportModifier(stmt),
      isExported: hasExportModifier(stmt),
    };
  }
  if (ts.isVariableStatement(stmt)) {
    const isExported = hasExportModifier(stmt);
    for (const decl of stmt.declarationList.declarations) {
      if (
        ts.isIdentifier(decl.name) &&
        /^[A-Z]/.test(decl.name.text) &&
        decl.initializer &&
        (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
      ) {
        return { name: decl.name.text, isDefault: false, isExported };
      }
    }
  }
  return null;
}

function getModuleHelperDeclNames(
  stmt: ts.Statement,
): { names: string[]; isExported: boolean } | null {
  if (ts.isFunctionDeclaration(stmt) && stmt.name && !/^[A-Z]/.test(stmt.name.text)) {
    return { names: [stmt.name.text], isExported: hasExportModifier(stmt) };
  }
  if (ts.isVariableStatement(stmt)) {
    const names: string[] = [];
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) {
        names.push(decl.name.text);
      }
    }
    if (names.length > 0) {
      return { names, isExported: hasExportModifier(stmt) };
    }
  }
  return null;
}

function collectReferencedIdentifiers(node: ts.Node): Set<string> {
  const refs = new Set<string>();
  function visit(n: ts.Node): void {
    if (ts.isIdentifier(n)) {
      const parent = n.parent;
      const isPropAccessName = ts.isPropertyAccessExpression(parent) && parent.name === n;
      const isDeclName =
        (ts.isVariableDeclaration(parent) && parent.name === n) ||
        (ts.isFunctionDeclaration(parent) && parent.name === n) ||
        (ts.isParameter(parent) && parent.name === n) ||
        (ts.isPropertyAssignment(parent) && parent.name === n);
      if (!isPropAccessName && !isDeclName) {
        refs.add(n.text);
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return refs;
}

function hasZeroParseDiagnostics(filePath: string, content: string): boolean {
  const sf = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath),
  );
  const sfDiag = sf as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] };
  return (sfDiag.parseDiagnostics ?? []).length === 0;
}

function stripUseClientDirective(source: string): string {
  return source.replace(/^\s*["']use client["'];?\s*\r?\n+/m, "");
}

function ensureExportKeyword(stmtText: string): string {
  const trimmed = stmtText.trimStart();
  if (trimmed.startsWith("export ")) return stmtText;
  const leading = stmtText.slice(0, stmtText.length - trimmed.length);
  return `${leading}export ${trimmed}`;
}

export interface SplitFileResult {
  changed: boolean;
  writtenFiles: string[];
}

/**
 * Deterministically splits a multi-component React file into a clean parent component
 * (Server Component when it no longer uses client signals) and an extracted `.client`
 * island module containing interactive subcomponents.
 */
export async function splitMultiComponentFile(
  projectRoot: string,
  relFile: string,
  isNextTarget: boolean,
): Promise<SplitFileResult> {
  const normalizedRel = relFile.replace(/\\/g, "/");
  if (/\.client\.(js|jsx|ts|tsx)$/i.test(normalizedRel)) {
    return { changed: false, writtenFiles: [] };
  }

  const absFile = resolve(projectRoot, normalizedRel);
  if (!(await exists(absFile))) {
    return { changed: false, writtenFiles: [] };
  }

  const ext = extname(normalizedRel);
  const baseNoExt = normalizedRel.slice(0, normalizedRel.length - ext.length);
  const clientRel = `${baseNoExt}.client${ext}`;
  const clientAbs = resolve(projectRoot, clientRel);
  if (await exists(clientAbs)) {
    return { changed: false, writtenFiles: [] };
  }

  const source = await readFile(absFile, "utf8");
  const sf = ts.createSourceFile(
    normalizedRel,
    source,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedRel),
  );

  const importTexts: string[] = [];
  const typeTexts: string[] = [];
  const components: {
    stmt: ts.Statement;
    name: string;
    isDefault: boolean;
    isExported: boolean;
    text: string;
    hasClientSignals: boolean;
  }[] = [];
  const helperDecls: {
    stmt: ts.Statement;
    names: string[];
    isExported: boolean;
    text: string;
    refs: Set<string>;
  }[] = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      importTexts.push(source.slice(stmt.getStart(sf), stmt.getEnd()));
      continue;
    }
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      typeTexts.push(source.slice(stmt.getStart(sf), stmt.getEnd()));
      continue;
    }
    const compInfo = isTopLevelComponentStatement(stmt);
    if (compInfo) {
      const text = source.slice(stmt.getStart(sf), stmt.getEnd());
      components.push({
        stmt,
        name: compInfo.name,
        isDefault: compInfo.isDefault,
        isExported: compInfo.isExported,
        text,
        hasClientSignals: CLIENT_SIGNALS.test(text),
      });
      continue;
    }
    const helperInfo = getModuleHelperDeclNames(stmt);
    if (helperInfo) {
      helperDecls.push({
        stmt,
        names: helperInfo.names,
        isExported: helperInfo.isExported,
        text: source.slice(stmt.getStart(sf), stmt.getEnd()),
        refs: collectReferencedIdentifiers(stmt),
      });
    }
  }

  if (components.length < 2) {
    return { changed: false, writtenFiles: [] };
  }

  // Find default exported component (or last component) to keep in the parent file
  let defaultExportName: string | undefined;
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
      defaultExportName = stmt.expression.text;
    }
  }

  const primary =
    components.find((c) => c.isDefault || c.name === defaultExportName) ??
    components[components.length - 1];
  if (!primary) return { changed: false, writtenFiles: [] };

  const helpers = components.filter((c) => c.name !== primary.name);
  const extractable = isNextTarget ? helpers.filter((c) => c.hasClientSignals) : helpers;

  if (extractable.length === 0) {
    return { changed: false, writtenFiles: [] };
  }

  // Rule (3): AST free-variable analysis — transitively include module-level helpers/constants used by extracted components
  const movedHelperStmts = new Set<ts.Statement>();
  const neededRefs = new Set<string>();
  for (const comp of extractable) {
    for (const r of collectReferencedIdentifiers(comp.stmt)) {
      neededRefs.add(r);
    }
  }
  let added = true;
  while (added) {
    added = false;
    for (const h of helperDecls) {
      if (movedHelperStmts.has(h.stmt)) continue;
      if (h.names.some((n) => neededRefs.has(n))) {
        movedHelperStmts.add(h.stmt);
        added = true;
        for (const r of h.refs) neededRefs.add(r);
      }
    }
  }

  const extractSet = new Set([...extractable.map((c) => c.stmt), ...movedHelperStmts]);
  const extractedNames = extractable.map((c) => c.name);
  const movedHelpersList = helperDecls.filter((h) => movedHelperStmts.has(h.stmt));

  // Build parent file by removing extracted statements and adding import/export parity from ./<base>.client
  const chunks: string[] = [];
  let cursor = 0;
  for (const stmt of sf.statements) {
    if (extractSet.has(stmt)) {
      chunks.push(source.slice(cursor, stmt.getFullStart()));
      cursor = stmt.getEnd();
    }
  }
  chunks.push(source.slice(cursor));
  let parentOut = chunks
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trimStart();

  const remainingRefs = new Set<string>();
  const remainingSf = ts.createSourceFile(
    normalizedRel,
    parentOut,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedRel),
  );
  for (const r of collectReferencedIdentifiers(remainingSf)) {
    remainingRefs.add(r);
  }
  const sharedMovedHelperNames = movedHelpersList
    .flatMap((h) => h.names)
    .filter((n) => remainingRefs.has(n));

  const clientImportNames = [...new Set([...extractedNames, ...sharedMovedHelperNames])];
  const exportedExtractedNames = [
    ...extractable.filter((c) => c.isExported).map((c) => c.name),
    ...movedHelpersList.filter((h) => h.isExported).flatMap((h) => h.names),
  ];

  const clientImportSpec = `./${basename(baseNoExt)}.client`;
  const clientImportLine = `import { ${clientImportNames.join(", ")} } from "${clientImportSpec}";\n`;
  // Rule (2): Preserve export parity for any exported symbols moved into *.client
  const clientReexportLine =
    exportedExtractedNames.length > 0
      ? `export { ${exportedExtractedNames.join(", ")} } from "${clientImportSpec}";\n`
      : "";
  const clientLinkBlock = `${clientImportLine}${clientReexportLine}`;

  // Insert client import after existing imports
  const lastImport = [...sf.statements].filter((s) => ts.isImportDeclaration(s)).pop();
  if (lastImport) {
    const parentWithoutUseClient = stripUseClientDirective(parentOut);
    const parentSf = ts.createSourceFile(
      normalizedRel,
      parentWithoutUseClient,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(normalizedRel),
    );
    const parentLastImport = [...parentSf.statements]
      .filter((s) => ts.isImportDeclaration(s))
      .pop();
    if (parentLastImport) {
      const insertPos = parentLastImport.getEnd();
      parentOut = `${parentWithoutUseClient.slice(0, insertPos)}\n${clientLinkBlock}${parentWithoutUseClient.slice(insertPos)}`;
    } else {
      parentOut = `${clientLinkBlock}\n${parentWithoutUseClient}`;
    }
  } else {
    parentOut = `${clientLinkBlock}\n${stripUseClientDirective(parentOut)}`;
  }

  // Prune unused React hook imports from parent if they were only used by extracted components
  parentOut = parentOut.replace(
    /^(import\s+(?:React\s*,\s*)?\{)([^}]+)(\}\s+from\s+["']react["'];?)/gm,
    (full, prefix: string, specifiersRaw: string, suffix: string) => {
      const bodyWithoutImports = parentOut.replace(
        /^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm,
        "",
      );
      const kept = specifiersRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => {
          if (!s) return false;
          const localName = (s.split(/\s+as\s+/)[1] ?? s).trim();
          return new RegExp(`\\b${localName}\\b`).test(bodyWithoutImports);
        });
      if (kept.length === 0) {
        return prefix.includes("React") ? `import React from "react";` : "";
      }
      return `${prefix} ${kept.join(", ")} ${suffix}`;
    },
  );

  // Only keep "use client" on parent if parent body (excluding imports) still has client signals
  const parentBodyWithoutImports = stripUseClientDirective(parentOut).replace(
    /^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm,
    "",
  );
  const parentStillNeedsClient = CLIENT_SIGNALS.test(parentBodyWithoutImports);
  if (parentStillNeedsClient) {
    if (!/^\s*["']use client["'];?/m.test(parentOut)) {
      parentOut = `"use client";\n\n${parentOut}`;
    }
  } else {
    parentOut = stripUseClientDirective(parentOut);
  }

  // Build extracted .client file
  const clientHeader = extractable.some((c) => c.hasClientSignals) ? `"use client";\n\n` : "";
  const clientBodyParts: string[] = [];
  if (importTexts.length > 0) {
    clientBodyParts.push(importTexts.join("\n"));
  }
  if (typeTexts.length > 0) {
    clientBodyParts.push(typeTexts.join("\n\n"));
  }
  if (movedHelpersList.length > 0) {
    clientBodyParts.push(movedHelpersList.map((h) => ensureExportKeyword(h.text)).join("\n\n"));
  }
  clientBodyParts.push(extractable.map((c) => ensureExportKeyword(c.text)).join("\n\n"));
  const clientOut = `${clientHeader}${clientBodyParts.join("\n\n")}\n`;
  const finalParentOut = `${parentOut.trimEnd()}\n`;

  // Rule (4): Gate split on AST/JSX parse check before writing
  if (
    !hasZeroParseDiagnostics(normalizedRel, finalParentOut) ||
    !hasZeroParseDiagnostics(clientRel, clientOut)
  ) {
    return { changed: false, writtenFiles: [] };
  }

  await mkdir(dirname(clientAbs), { recursive: true });
  await writeFile(clientAbs, clientOut, "utf8");
  await writeFile(absFile, finalParentOut, "utf8");

  return {
    changed: true,
    writtenFiles: [normalizedRel, clientRel],
  };
}

function extractJsonFromText(raw: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced?.[1]) return fenced[1].trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) return raw.slice(start, end + 1);
  return raw.trim();
}

export async function splitMonolithicFile(
  projectRoot: string,
  relFile: string,
): Promise<SplitFileResult> {
  const normalizedRel = relFile.replace(/\\/g, "/");
  if (/\.client\.(js|jsx|ts|tsx)$/i.test(normalizedRel)) {
    return { changed: false, writtenFiles: [] };
  }

  const absFile = resolve(projectRoot, normalizedRel);
  if (!(await exists(absFile))) {
    return { changed: false, writtenFiles: [] };
  }

  const source = await readFile(absFile, "utf8");
  if (source.split(/\r?\n/).length < 300) {
    return { changed: false, writtenFiles: [] };
  }

  const ext = extname(normalizedRel);
  const baseNoExt = normalizedRel.slice(0, normalizedRel.length - ext.length);
  const nonJsxExt = ext === ".tsx" ? ".ts" : ext === ".jsx" ? ".js" : ext;
  const sf = ts.createSourceFile(
    normalizedRel,
    source,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedRel),
  );

  const importNames = new Set<string>();
  const topDeclNames = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.name) importNames.add(stmt.importClause.name.text);
      const nb = stmt.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb)) {
        for (const el of nb.elements) importNames.add(el.name.text);
      } else if (nb && ts.isNamespaceImport(nb)) {
        importNames.add(nb.name.text);
      }
    }
    if (ts.isFunctionDeclaration(stmt) && stmt.name) topDeclNames.add(stmt.name.text);
    if (ts.isClassDeclaration(stmt) && stmt.name) topDeclNames.add(stmt.name.text);
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) topDeclNames.add(d.name.text);
      }
    }
  }

  const typeStmts: { stmt: ts.Statement; name: string; isExported: boolean; text: string }[] = [];
  const constStmts: { stmt: ts.Statement; names: string[]; isExported: boolean; text: string }[] =
    [];
  const utilStmts: { stmt: ts.Statement; name: string; isExported: boolean; text: string }[] = [];
  const renderMethods: {
    method: ts.MethodDeclaration;
    origName: string;
    fnName: string;
    fnText: string;
  }[] = [];

  for (const stmt of sf.statements) {
    if (ts.isClassDeclaration(stmt)) {
      for (const member of stmt.members) {
        if (
          ts.isMethodDeclaration(member) &&
          ts.isIdentifier(member.name) &&
          /^_render[A-Z]/.test(member.name.text) &&
          member.body
        ) {
          const methodText = source.slice(member.getStart(sf), member.getEnd());
          if (CLIENT_SIGNALS.test(methodText) || /\bthis\b/.test(methodText)) continue;
          const refs = collectReferencedIdentifiers(member);
          const usesLocalOrImport = [...refs].some(
            (r) => importNames.has(r) || topDeclNames.has(r),
          );
          if (usesLocalOrImport) continue;
          const fnName = `render${member.name.text.slice("_render".length)}`;
          const paramsText = member.parameters
            .map((p) => source.slice(p.getStart(sf), p.getEnd()))
            .join(", ");
          const bodyText = source.slice(member.body.getStart(sf), member.body.getEnd());
          renderMethods.push({
            method: member,
            origName: member.name.text,
            fnName,
            fnText: `export function ${fnName}(${paramsText}) ${bodyText}`,
          });
        }
      }
    }
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      const text = source.slice(stmt.getStart(sf), stmt.getEnd());
      const refs = collectReferencedIdentifiers(stmt);
      const usesImportsOrRuntime = [...refs].some((r) => importNames.has(r) || topDeclNames.has(r));
      if (!usesImportsOrRuntime && nonJsxExt === ".ts") {
        const isExported = Boolean(
          ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
        );
        typeStmts.push({ stmt, name: stmt.name.text, isExported, text });
      }
      continue;
    }

    const helperInfo = getModuleHelperDeclNames(stmt);
    if (!helperInfo) continue;
    const text = source.slice(stmt.getStart(sf), stmt.getEnd());
    if (CLIENT_SIGNALS.test(text) || /<[A-Za-z]/.test(text) || /\bthis\b/.test(text)) continue;
    const refs = collectReferencedIdentifiers(stmt);
    const usesLocalOrImport = [...refs].some(
      (r) => !helperInfo.names.includes(r) && (importNames.has(r) || topDeclNames.has(r)),
    );
    if (usesLocalOrImport) continue;

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      utilStmts.push({ stmt, name: stmt.name.text, isExported: helperInfo.isExported, text });
    } else if (
      ts.isVariableStatement(stmt) &&
      helperInfo.names.every((n) => /^[A-Z0-9_]+$/.test(n))
    ) {
      constStmts.push({ stmt, names: helperInfo.names, isExported: helperInfo.isExported, text });
    }
  }

  if (
    typeStmts.length === 0 &&
    constStmts.length === 0 &&
    utilStmts.length === 0 &&
    renderMethods.length === 0
  ) {
    return { changed: false, writtenFiles: [] };
  }

  const removeSet = new Set<ts.Statement>([
    ...typeStmts.map((t) => t.stmt),
    ...constStmts.map((c) => c.stmt),
    ...utilStmts.map((u) => u.stmt),
  ]);

  const writtenFiles: string[] = [];
  const importBlocks: string[] = [];
  const baseFileName = basename(baseNoExt);

  if (typeStmts.length > 0) {
    const typesRel = `${baseNoExt}.types.ts`;
    const typesContent = `${typeStmts.map((t) => ensureExportKeyword(t.text)).join("\n\n")}\n`;
    if (hasZeroParseDiagnostics(typesRel, typesContent)) {
      await writeFile(resolve(projectRoot, typesRel), typesContent, "utf8");
      writtenFiles.push(typesRel);
      const names = typeStmts.map((t) => t.name);
      importBlocks.push(`import type { ${names.join(", ")} } from "./${baseFileName}.types";`);
      const exported = typeStmts.filter((t) => t.isExported).map((t) => t.name);
      if (exported.length > 0) {
        importBlocks.push(`export type { ${exported.join(", ")} } from "./${baseFileName}.types";`);
      }
    }
  }

  if (constStmts.length > 0) {
    const constRel = `${baseNoExt}.constants${nonJsxExt}`;
    const constContent = `${constStmts.map((c) => ensureExportKeyword(c.text)).join("\n\n")}\n`;
    if (hasZeroParseDiagnostics(constRel, constContent)) {
      await writeFile(resolve(projectRoot, constRel), constContent, "utf8");
      writtenFiles.push(constRel);
      const names = constStmts.flatMap((c) => c.names);
      importBlocks.push(`import { ${names.join(", ")} } from "./${baseFileName}.constants";`);
      const exported = constStmts.filter((c) => c.isExported).flatMap((c) => c.names);
      if (exported.length > 0) {
        importBlocks.push(`export { ${exported.join(", ")} } from "./${baseFileName}.constants";`);
      }
    }
  }

  if (utilStmts.length > 0) {
    const utilRel = `${baseNoExt}.utils${nonJsxExt}`;
    const utilContent = `${utilStmts.map((u) => ensureExportKeyword(u.text)).join("\n\n")}\n`;
    if (hasZeroParseDiagnostics(utilRel, utilContent)) {
      await writeFile(resolve(projectRoot, utilRel), utilContent, "utf8");
      writtenFiles.push(utilRel);
      const names = utilStmts.map((u) => u.name);
      importBlocks.push(`import { ${names.join(", ")} } from "./${baseFileName}.utils";`);
      const exported = utilStmts.filter((u) => u.isExported).map((u) => u.name);
      if (exported.length > 0) {
        importBlocks.push(`export { ${exported.join(", ")} } from "./${baseFileName}.utils";`);
      }
    }
  }

  if (renderMethods.length > 0) {
    const sectionsRel = `${baseNoExt}.sections${ext}`;
    const reactImport = ext === ".tsx" ? 'import React from "react";\n\n' : "";
    const sectionsContent = `${reactImport}${renderMethods.map((r) => r.fnText).join("\n\n")}\n`;
    if (hasZeroParseDiagnostics(sectionsRel, sectionsContent)) {
      await writeFile(resolve(projectRoot, sectionsRel), sectionsContent, "utf8");
      writtenFiles.push(sectionsRel);
      importBlocks.push(
        `import { ${renderMethods.map((r) => r.fnName).join(", ")} } from "./${baseFileName}.sections";`,
      );
    }
  }

  if (writtenFiles.length === 0) {
    return { changed: false, writtenFiles: [] };
  }

  const removeNodes = new Set<ts.Node>([...removeSet, ...renderMethods.map((r) => r.method)]);
  const chunks: string[] = [];
  let cursor = 0;
  function walkRemovals(node: ts.Node) {
    if (removeNodes.has(node)) {
      chunks.push(source.slice(cursor, node.getFullStart()));
      cursor = node.getEnd();
      return;
    }
    ts.forEachChild(node, walkRemovals);
  }
  walkRemovals(sf);
  chunks.push(source.slice(cursor));
  let parentOut = chunks
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trimStart();
  for (const rm of renderMethods) {
    parentOut = parentOut.replace(new RegExp(`\\bthis\\.${rm.origName}\\b`, "g"), rm.fnName);
  }

  const linkText = `${importBlocks.join("\n")}\n`;
  const parentSf = ts.createSourceFile(
    normalizedRel,
    parentOut,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedRel),
  );
  const lastImport = [...parentSf.statements].filter((s) => ts.isImportDeclaration(s)).pop();
  if (lastImport) {
    const pos = lastImport.getEnd();
    parentOut = `${parentOut.slice(0, pos)}\n${linkText}${parentOut.slice(pos)}`;
  } else {
    parentOut = `${linkText}\n${parentOut}`;
  }

  if (!hasZeroParseDiagnostics(normalizedRel, parentOut)) {
    return { changed: false, writtenFiles: [] };
  }

  await writeFile(absFile, parentOut, "utf8");
  writtenFiles.push(normalizedRel);
  return { changed: true, writtenFiles };
}

export async function refactorTargetsWithLlm(options: {
  projectRoot: string;
  step: UpgradeStep;
  targets: RefactorTarget[];
  llm: LlmProvider;
  logger?: Logger;
}): Promise<string[]> {
  const { projectRoot, step, targets, llm, logger } = options;
  const changedFiles: string[] = [];

  for (const target of targets) {
    if (!isSafeRelativePath(projectRoot, target.file)) continue;
    const absPath = resolve(projectRoot, target.file);
    if (!(await exists(absPath))) continue;

    const content = await readFile(absPath, "utf8");
    const system = [
      "You are a senior software architect performing an automated codebase upgrade.",
      `Target upgrade: ${step.title} (${step.packId}: ${step.from} -> ${step.to}).`,
      "Do NOT copy the file unchanged. Refactor and split long components/modules cleanly for the target framework.",
      'Respond with strict JSON only: {"files":[{"path":"relative/path.tsx","content":"..."}]}',
      "Only write relative paths inside the project. Never modify package.json or lockfiles.",
    ].join("\n");

    const userPrompt = [
      `Refactor task: ${target.kind}`,
      `Reason: ${target.reason}`,
      target.suggestedOutputFiles?.length
        ? `Suggested output files: ${target.suggestedOutputFiles.join(", ")}`
        : "",
      `Source file: ${target.file}`,
      "```",
      content,
      "```",
    ]
      .filter(Boolean)
      .join("\n");

    try {
      const response = await llm.propose({
        system,
        messages: [{ role: "user", content: userPrompt }],
        maxOutputTokens: 16384,
      });
      const jsonText = extractJsonFromText(response.text);
      const parsed = LlmRefactorOutputSchema.safeParse(JSON.parse(jsonText));
      if (!parsed.success) {
        logger?.warn(`LLM refactor output invalid for ${target.file}: ${parsed.error.message}`);
        continue;
      }
      for (const outFile of parsed.data.files) {
        const relOut = outFile.path.replace(/\\/g, "/");
        if (!isSafeRelativePath(projectRoot, relOut)) {
          logger?.warn(`Rejected unsafe LLM refactor path: ${outFile.path}`);
          continue;
        }
        const absOut = resolve(projectRoot, relOut);
        await mkdir(dirname(absOut), { recursive: true });
        await writeFile(absOut, outFile.content, "utf8");
        changedFiles.push(relative(projectRoot, absOut).replace(/\\/g, "/"));
      }
    } catch (error) {
      logger?.warn(
        `LLM refactor skipped for ${target.file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return [...new Set(changedFiles)];
}

export async function applyRefactorTargets(options: {
  projectRoot: string;
  step: UpgradeStep;
  llmProvider?: LlmProvider;
  logger?: Logger;
}): Promise<string[]> {
  const { projectRoot, step, llmProvider, logger } = options;
  const targets = step.refactorTargets ?? [];
  if (targets.length === 0) return [];

  const isNextTarget = step.packId.toLowerCase().includes("next");
  const changedFiles: string[] = [];
  const handledFiles = new Set<string>();

  for (const target of targets) {
    if (target.kind === "split-server-client" || target.kind === "split-long-component") {
      const splitRes = await splitMultiComponentFile(projectRoot, target.file, isNextTarget);
      if (splitRes.changed) {
        changedFiles.push(...splitRes.writtenFiles);
        handledFiles.add(target.file);
      } else if (target.kind === "split-long-component") {
        const monoRes = await splitMonolithicFile(projectRoot, target.file);
        if (monoRes.changed) {
          changedFiles.push(...monoRes.writtenFiles);
          handledFiles.add(target.file);
        }
      }
    }
  }

  if (llmProvider) {
    const remaining = targets.filter((t) => !handledFiles.has(t.file));
    if (remaining.length > 0) {
      const llmChanged = await refactorTargetsWithLlm({
        projectRoot,
        step,
        targets: remaining,
        llm: llmProvider,
        ...(logger !== undefined ? { logger } : {}),
      });
      changedFiles.push(...llmChanged);
    }
  }

  return [...new Set(changedFiles)];
}
