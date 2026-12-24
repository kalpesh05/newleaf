import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import ts from "typescript";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".newleaf"]);

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walk(dir) {
  const files = [];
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
      files.push(...(await walk(full)));
    } else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function hasFileIgnoreDirective(source) {
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:\/\/|\/\*)\s*@migrate-ignore\b/.test(trimmed)) return true;
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      if (/@migrate-ignore\b/.test(trimmed)) return true;
      continue;
    }
    break;
  }
  return false;
}

function hasNodeIgnoreDirective(sf, node) {
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart());
  if (!ranges || ranges.length === 0) return false;
  return ranges.some((r) => /@migrate-ignore\b/.test(sf.text.slice(r.pos, r.end)));
}

function getScriptKind(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx" || ext === ".js") return ts.ScriptKind.JSX;
  if (ext === ".ts") return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function isEnzymeAdapterModule(specifier) {
  return (
    specifier === "enzyme-adapter-react-16" ||
    specifier === "enzyme-adapter-react-15" ||
    specifier.startsWith("@wojtekmaj/enzyme-adapter-react-") ||
    specifier.startsWith("@cfaester/enzyme-adapter-react-")
  );
}

function transformVitestAst(filePath, source) {
  if (hasFileIgnoreDirective(source)) return source;

  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const edits = [];
  let usesFireEvent = false;
  let usesScreen = false;
  let usesRender = false;
  let usesVi = false;
  const hasViImport = /from\s+["']vitest["']/.test(source) && /\bvi\b/.test(source);
  let enzymeImportNode = null;

  const visit = (node) => {
    if (node !== sf && hasNodeIgnoreDirective(sf, node)) return;

    // 1. Track `import ... from "enzyme"` and remove enzyme-adapter imports
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const mod = node.moduleSpecifier.text;
      if (mod === "enzyme") {
        enzymeImportNode = node;
        return;
      }
      if (isEnzymeAdapterModule(mod)) {
        edits.push({
          start: node.getFullStart(),
          end: node.getEnd(),
          replacement: "",
        });
        return;
      }
      if (mod === "@jest/globals") {
        edits.push({
          start: node.moduleSpecifier.getStart(sf),
          end: node.moduleSpecifier.getEnd(),
          replacement: '"vitest"',
        });
        return;
      }
    }

    // 1b. Remove Enzyme.configure(...) or configure(...) statements
    if (
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      ((ts.isPropertyAccessExpression(node.expression.expression) &&
        node.expression.expression.name.text === "configure" &&
        ts.isIdentifier(node.expression.expression.expression) &&
        node.expression.expression.expression.text === "Enzyme") ||
        (ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === "configure" &&
          enzymeImportNode !== null))
    ) {
      edits.push({
        start: node.getFullStart(),
        end: node.getEnd(),
        replacement: "",
      });
      return;
    }

    // 2. shallow(...) / mount(...) -> render(...)
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "shallow" || node.expression.text === "mount")
    ) {
      usesRender = true;
      edits.push({
        start: node.expression.getStart(sf),
        end: node.expression.getEnd(),
        replacement: "render",
      });
    }

    // 3. target.simulate("click", ...) -> fireEvent.click(target, ...)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "simulate" &&
      node.arguments.length >= 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const targetText = node.expression.expression.getText(sf);
      const eventName = node.arguments[0].text;
      const extraArgs = node.arguments.slice(1).map((a) => a.getText(sf));
      const callArgs = [targetText, ...extraArgs].join(", ");
      usesFireEvent = true;
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        replacement: `fireEvent.${eventName}(${callArgs})`,
      });
      return;
    }

    // 3b. wrapper.find('[data-testid="x"]') -> screen.getByTestId("x"), wrapper.find("sel") -> wrapper.container.querySelector("sel")
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "find" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]) &&
      enzymeImportNode !== null
    ) {
      const selector = node.arguments[0].text;
      const testIdMatch = /^\[data-testid=["']?([^"'\]]+)["']?\]$/.exec(selector);
      if (testIdMatch) {
        usesScreen = true;
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `screen.getByTestId(${JSON.stringify(testIdMatch[1])})`,
        });
      } else {
        const targetText = node.expression.expression.getText(sf);
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `${targetText}.container.querySelector(${JSON.stringify(selector)})`,
        });
      }
      return;
    }

    // 3c. wrapper.text() -> (wrapper.container.textContent ?? ""), wrapper.html() -> wrapper.container.innerHTML, wrapper.debug() -> screen.debug()
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.arguments.length === 0 &&
      enzymeImportNode !== null
    ) {
      const method = node.expression.name.text;
      const targetText = node.expression.expression.getText(sf);
      if (method === "text") {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `(${targetText}.container.textContent ?? "")`,
        });
        return;
      }
      if (method === "html") {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: `${targetText}.container.innerHTML`,
        });
        return;
      }
      if (method === "debug") {
        usesScreen = true;
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: "screen.debug()",
        });
        return;
      }
    }

    // 4. jest.requireActual(...) -> vi.importActual(...), jest.* -> vi.*
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "jest"
    ) {
      usesVi = true;
      if (node.name.text === "requireActual") {
        edits.push({
          start: node.getStart(sf),
          end: node.getEnd(),
          replacement: "vi.importActual",
        });
      } else {
        edits.push({
          start: node.expression.getStart(sf),
          end: node.expression.getEnd(),
          replacement: "vi",
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  ts.forEachChild(sf, visit);

  if (enzymeImportNode) {
    const rtlImports = [];
    if (usesRender || (!usesFireEvent && !usesScreen)) rtlImports.push("render");
    if (usesFireEvent) rtlImports.push("fireEvent");
    if (usesScreen) rtlImports.push("screen");
    edits.push({
      start: enzymeImportNode.getStart(sf),
      end: enzymeImportNode.getEnd(),
      replacement: `import { ${rtlImports.join(", ")} } from "@testing-library/react";`,
    });
  }

  if (edits.length === 0) return source;

  edits.sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of edits) {
    next = `${next.slice(0, edit.start)}${edit.replacement}${next.slice(edit.end)}`;
  }

  if (usesVi && !hasViImport) {
    next = `import { vi } from "vitest";\n${next}`;
  }

  return next.replace(/^\s+/, "");
}

async function detectSetupFile(projectRoot) {
  for (const candidate of ["src/setupTests.ts", "src/setupTests.tsx", "src/setupTests.js", "src/setupTests.jsx"]) {
    if (await exists(join(projectRoot, candidate))) {
      return `./${candidate}`;
    }
  }
  return null;
}

const projectRoot = resolve(process.argv[2] ?? process.cwd());
const files = await walk(projectRoot);
for (const file of files) {
  const original = await readFile(file, "utf8");
  const next = transformVitestAst(file, original);
  if (next !== original) {
    await writeFile(file, next, "utf8");
  }
}

// Sync package.json test scripts and Enzyme -> Vitest/RTL dependencies
const pkgPath = join(projectRoot, "package.json");
if (await exists(pkgPath)) {
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    let pkgChanged = false;
    const hasEnzyme =
      Boolean(pkg.dependencies?.enzyme || pkg.devDependencies?.enzyme) ||
      Object.keys(pkg.dependencies ?? {}).some(isEnzymeAdapterModule) ||
      Object.keys(pkg.devDependencies ?? {}).some(isEnzymeAdapterModule);
    const hasJest =
      Boolean(pkg.dependencies?.jest || pkg.devDependencies?.jest) ||
      (typeof pkg.scripts?.test === "string" && /\bjest\b|\breact-scripts\s+test\b/.test(pkg.scripts.test));

    if (hasEnzyme || hasJest) {
      for (const section of ["dependencies", "devDependencies"]) {
        if (!pkg[section]) continue;
        for (const dep of Object.keys(pkg[section])) {
          if (dep === "enzyme" || isEnzymeAdapterModule(dep)) {
            delete pkg[section][dep];
            pkgChanged = true;
          }
        }
      }
      pkg.devDependencies = pkg.devDependencies ?? {};
      if (!pkg.devDependencies.vitest && !pkg.dependencies?.vitest) {
        pkg.devDependencies.vitest = "^2.1.8";
        pkgChanged = true;
      }
      if (!pkg.devDependencies["@testing-library/react"] && !pkg.dependencies?.["@testing-library/react"]) {
        pkg.devDependencies["@testing-library/react"] = "^16.1.0";
        pkgChanged = true;
      }
      if (typeof pkg.scripts?.test === "string" && /\bjest\b|\breact-scripts\s+test\b/.test(pkg.scripts.test)) {
        pkg.scripts.test = "vitest run";
        pkg.scripts["test:watch"] = pkg.scripts["test:watch"] ?? "vitest";
        pkgChanged = true;
      }
      if (pkgChanged) {
        await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
      }
    }
  } catch {
    // ignore malformed package.json
  }
}

// Scaffold vitest.config.* if none exists and project has package.json
if (await exists(pkgPath)) {
  const hasVitestConfig =
    (await exists(join(projectRoot, "vitest.config.ts"))) ||
    (await exists(join(projectRoot, "vitest.config.js"))) ||
    (await exists(join(projectRoot, "vitest.config.mjs")));
  if (!hasVitestConfig) {
    const isTs = await exists(join(projectRoot, "tsconfig.json"));
    const configFile = isTs ? "vitest.config.ts" : "vitest.config.mjs";
    const setupFile = await detectSetupFile(projectRoot);
    const testLines = ['    environment: "jsdom",', "    globals: true,"];
    if (setupFile) {
      testLines.push(`    setupFiles: [${JSON.stringify(setupFile)}],`);
    }
    await writeFile(
      join(projectRoot, configFile),
      `import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  test: {\n${testLines.join("\n")}\n  },\n});\n`,
      "utf8",
    );
  }
}
