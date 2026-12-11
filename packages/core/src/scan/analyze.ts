import { extname, resolve } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { AstContext } from "../pipeline/ast-context.js";
import { readPackageJson, type PackageJson } from "../project/detect.js";

const SSR_GLOBALS = new Set(["window", "document", "localStorage", "navigator"]);
const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect"]);

export const BlockerHitSchema = z.object({
  file: z.string(),
  line: z.number().int().positive(),
  symbol: z.string(),
});
export type BlockerHit = z.infer<typeof BlockerHitSchema>;

export const ReadinessReportSchema = z.object({
  analyzedAt: z.string(),
  projectRoot: z.string(),
  stack: z.object({
    reactVersion: z.string().nullable(),
    bundler: z.enum(["vite", "react-scripts", "webpack", "next", "unknown"]),
    routerVersion: z.string().nullable(),
  }),
  files: z.object({
    jsFiles: z.number().int().nonnegative(),
    tsFiles: z.number().int().nonnegative(),
    totalFiles: z.number().int().nonnegative(),
    tsRatioPercent: z.number().int().min(0).max(100),
    ignoredFiles: z.number().int().nonnegative(),
  }),
  ssrBlockers: z.object({
    fileCount: z.number().int().nonnegative(),
    hitCount: z.number().int().nonnegative(),
    hits: z.array(BlockerHitSchema),
  }),
  legacyBlockers: z.object({
    reactDomRender: z.array(BlockerHitSchema),
    classComponents: z.array(BlockerHitSchema),
    commonjsRequire: z.array(BlockerHitSchema),
    enzymeImports: z.array(BlockerHitSchema),
  }),
  confidence: z.object({
    deterministicCoveragePercent: z.number().int().min(0).max(100),
    flaggedFileCount: z.number().int().nonnegative(),
    flaggedFiles: z.array(z.string()),
    summary: z.string(),
  }),
});
export type ReadinessReport = z.infer<typeof ReadinessReportSchema>;

function collectAllDeps(pkg: PackageJson): Record<string, string> {
  return {
    ...(pkg.devDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.dependencies ?? {}),
  };
}

function detectBundler(deps: Record<string, string>): ReadinessReport["stack"]["bundler"] {
  if ("next" in deps) return "next";
  if ("vite" in deps) return "vite";
  if ("react-scripts" in deps) return "react-scripts";
  if ("webpack" in deps) return "webpack";
  return "unknown";
}

function isUseEffectCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  if (ts.isIdentifier(node.expression)) {
    return EFFECT_HOOKS.has(node.expression.text);
  }
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "React"
  ) {
    return EFFECT_HOOKS.has(node.expression.name.text);
  }
  return false;
}

function isTypeofCheck(node: ts.Identifier): boolean {
  return ts.isTypeOfExpression(node.parent) && node.parent.expression === node;
}

function isPropertyNameOfAccess(node: ts.Identifier): boolean {
  return ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return true;
  if (ts.isParameter(parent) && parent.name === node) return true;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return true;
  return false;
}

function isTypeofWindowGuard(node: ts.Node): boolean {
  if (!ts.isIfStatement(node) && !ts.isConditionalExpression(node)) return false;
  const condNode = ts.isIfStatement(node) ? node.expression : node.condition;
  const condText = condNode.getText();
  return /typeof\s+(?:window|document|localStorage|navigator)\s*!==?\s*["']undefined["']/.test(
    condText,
  );
}

function isReactComponentBase(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) {
    return expr.text === "Component" || expr.text === "PureComponent";
  }
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "React"
  ) {
    return expr.name.text === "Component" || expr.name.text === "PureComponent";
  }
  return false;
}

function isReactDomRenderCall(node: ts.CallExpression): boolean {
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "ReactDOM" &&
    node.expression.name.text === "render"
  ) {
    return true;
  }
  return false;
}

function getLine(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

export interface RunAnalyzeOptions {
  projectRoot: string;
}

/**
 * Inspects a target repository via AST without modifying any files
 * and returns a readiness report with SSR/legacy blocker counts and confidence score.
 */
export async function runAnalyze(options: RunAnalyzeOptions): Promise<ReadinessReport> {
  const root = resolve(options.projectRoot);
  const pkg = await readPackageJson(root);
  const allDeps = collectAllDeps(pkg);

  const reactVersion = allDeps["react"] ?? null;
  const bundler = detectBundler(allDeps);
  const routerVersion = allDeps["react-router-dom"] ?? allDeps["react-router"] ?? null;

  const ctx = await AstContext.fromProject(root);
  const allFilePaths = ctx.getFilePaths({ includeIgnored: true });

  let jsFiles = 0;
  let tsFiles = 0;
  let ignoredFiles = 0;

  const ssrHits: BlockerHit[] = [];
  const ssrFileSet = new Set<string>();
  const reactDomRender: BlockerHit[] = [];
  const classComponents: BlockerHit[] = [];
  const commonjsRequire: BlockerHit[] = [];
  const enzymeImports: BlockerHit[] = [];
  const flaggedFiles = new Set<string>();

  for (const relPath of allFilePaths) {
    const ext = extname(relPath).toLowerCase();
    if (ext === ".ts" || ext === ".tsx") {
      tsFiles += 1;
    } else {
      jsFiles += 1;
    }

    if (ctx.isFileIgnored(relPath)) {
      ignoredFiles += 1;
      flaggedFiles.add(relPath);
      continue;
    }

    const sf = ctx.getSourceFile(relPath);
    if (!sf) continue;

    const visit = (node: ts.Node, inSafeSsrScope: boolean): void => {
      const nextSafeScope = inSafeSsrScope || isUseEffectCall(node) || isTypeofWindowGuard(node);

      if (
        !nextSafeScope &&
        ts.isIdentifier(node) &&
        SSR_GLOBALS.has(node.text) &&
        !isTypeofCheck(node) &&
        !isPropertyNameOfAccess(node) &&
        !isDeclarationName(node)
      ) {
        ssrFileSet.add(relPath);
        flaggedFiles.add(relPath);
        ssrHits.push({
          file: relPath,
          line: getLine(sf, node.getStart(sf)),
          symbol: node.text,
        });
      }

      if (ts.isCallExpression(node)) {
        if (isReactDomRenderCall(node)) {
          flaggedFiles.add(relPath);
          reactDomRender.push({
            file: relPath,
            line: getLine(sf, node.getStart(sf)),
            symbol: "ReactDOM.render",
          });
        } else if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require" &&
          node.arguments.length >= 1
        ) {
          flaggedFiles.add(relPath);
          const firstArg = node.arguments[0];
          const mod = firstArg && ts.isStringLiteral(firstArg) ? firstArg.text : "require()";
          commonjsRequire.push({
            file: relPath,
            line: getLine(sf, node.getStart(sf)),
            symbol: `require("${mod}")`,
          });
          if (mod === "enzyme" || mod.startsWith("enzyme/")) {
            enzymeImports.push({
              file: relPath,
              line: getLine(sf, node.getStart(sf)),
              symbol: mod,
            });
          }
        }
      }

      if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses) {
        for (const clause of node.heritageClauses) {
          if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
          for (const typeNode of clause.types) {
            if (isReactComponentBase(typeNode.expression)) {
              flaggedFiles.add(relPath);
              classComponents.push({
                file: relPath,
                line: getLine(sf, node.getStart(sf)),
                symbol: node.name ? node.name.text : "AnonymousClassComponent",
              });
            }
          }
        }
      }

      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        (node.moduleSpecifier.text === "enzyme" || node.moduleSpecifier.text.startsWith("enzyme/"))
      ) {
        flaggedFiles.add(relPath);
        enzymeImports.push({
          file: relPath,
          line: getLine(sf, node.getStart(sf)),
          symbol: node.moduleSpecifier.text,
        });
      }

      ts.forEachChild(node, (child) => {
        visit(child, nextSafeScope);
      });
    };

    ts.forEachChild(sf, (child) => {
      visit(child, false);
    });
  }

  const totalFiles = jsFiles + tsFiles;
  const tsRatioPercent = totalFiles === 0 ? 0 : Math.round((tsFiles / totalFiles) * 100);
  const flaggedList = [...flaggedFiles].sort();
  const deterministicCoveragePercent =
    totalFiles === 0
      ? 100
      : Math.max(0, Math.round(((totalFiles - flaggedList.length) / totalFiles) * 100));

  const summary = `${String(deterministicCoveragePercent)}% deterministic AST coverage; ${String(flaggedList.length)} file(s) flagged for manual review`;

  return {
    analyzedAt: new Date().toISOString(),
    projectRoot: root,
    stack: {
      reactVersion,
      bundler,
      routerVersion,
    },
    files: {
      jsFiles,
      tsFiles,
      totalFiles,
      tsRatioPercent,
      ignoredFiles,
    },
    ssrBlockers: {
      fileCount: ssrFileSet.size,
      hitCount: ssrHits.length,
      hits: ssrHits,
    },
    legacyBlockers: {
      reactDomRender,
      classComponents,
      commonjsRequire,
      enzymeImports,
    },
    confidence: {
      deterministicCoveragePercent,
      flaggedFileCount: flaggedList.length,
      flaggedFiles: flaggedList,
      summary,
    },
  };
}
