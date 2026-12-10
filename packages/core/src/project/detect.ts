import { access, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { NewLeafError } from "../errors.js";
import type { NodeVersionSource, ProjectContext, StackSignal } from "../types.js";

export const PackageJsonSchema = z
  .object({
    name: z.string().optional(),
    version: z.string().optional(),
    scripts: z.record(z.string()).optional(),
    dependencies: z.record(z.string()).optional(),
    devDependencies: z.record(z.string()).optional(),
    peerDependencies: z.record(z.string()).optional(),
    optionalDependencies: z.record(z.string()).optional(),
    engines: z.union([z.record(z.string()), z.array(z.string())]).optional(),
    workspaces: z
      .union([
        z.array(z.string()),
        z.object({ packages: z.array(z.string()).optional() }).passthrough(),
      ])
      .optional(),
  })
  .passthrough();

export type PackageJson = z.infer<typeof PackageJsonSchema>;

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

export async function readPackageJson(projectRoot: string): Promise<PackageJson> {
  const pkgPath = resolve(projectRoot, "package.json");
  const raw = await readTextIfExists(pkgPath);
  if (raw === undefined) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `No package.json found at ${pkgPath}`,
      likelyCause: "The target directory is not a Node/JS/TS project root.",
      nextStep: "Run newleaf from a directory containing package.json.",
    });
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid JSON in ${pkgPath}`,
      likelyCause: "Syntax error in package.json.",
      nextStep: "Fix package.json syntax and re-run.",
      cause: error,
    });
  }

  const validated = PackageJsonSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid package.json structure at ${pkgPath}`,
      likelyCause: validated.error.issues.map((i) => i.message).join("; "),
      nextStep: "Ensure package.json fields have valid types.",
      cause: validated.error,
    });
  }
  return validated.data;
}

export async function detectPackageManager(projectRoot: string): Promise<"npm" | "yarn" | "pnpm"> {
  if (await fileExists(resolve(projectRoot, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (await fileExists(resolve(projectRoot, "yarn.lock"))) {
    return "yarn";
  }
  if (await fileExists(resolve(projectRoot, "package-lock.json"))) {
    return "npm";
  }
  return "npm";
}

function parsePnpmWorkspaceYaml(content: string): string[] {
  const results: string[] = [];
  let inPackages = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("packages:")) {
      inPackages = true;
      continue;
    }
    if (inPackages) {
      if (!rawLine.startsWith(" ") && !rawLine.startsWith("\t") && !line.startsWith("-")) {
        inPackages = false;
        continue;
      }
      const match = /^-\s*["']?([^"']+)["']?$/.exec(line);
      if (match?.[1]) {
        results.push(match[1]);
      }
    }
  }
  return results;
}

export async function detectWorkspaces(projectRoot: string, pkg: PackageJson): Promise<string[]> {
  const pnpmWs = await readTextIfExists(resolve(projectRoot, "pnpm-workspace.yaml"));
  if (pnpmWs !== undefined) {
    return parsePnpmWorkspaceYaml(pnpmWs);
  }
  if (Array.isArray(pkg.workspaces)) {
    return pkg.workspaces;
  }
  if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) {
    return pkg.workspaces.packages;
  }
  return [];
}

export async function detectNodeVersionSources(
  projectRoot: string,
  pkg: PackageJson,
): Promise<NodeVersionSource[]> {
  const sources: NodeVersionSource[] = [];

  const nvmrc = await readTextIfExists(resolve(projectRoot, ".nvmrc"));
  if (nvmrc?.trim()) {
    sources.push({ source: ".nvmrc", value: nvmrc.trim() });
  }

  const nodeVersion = await readTextIfExists(resolve(projectRoot, ".node-version"));
  if (nodeVersion?.trim()) {
    sources.push({ source: ".node-version", value: nodeVersion.trim() });
  }

  if (pkg.engines && !Array.isArray(pkg.engines) && pkg.engines.node) {
    sources.push({ source: "package.json#engines.node", value: pkg.engines.node.trim() });
  } else if (Array.isArray(pkg.engines)) {
    const nodeEntry = pkg.engines.find((e) => e.toLowerCase().includes("node"));
    if (nodeEntry) {
      sources.push({ source: "package.json#engines", value: nodeEntry.trim() });
    }
  }

  const dockerfile = await readTextIfExists(resolve(projectRoot, "Dockerfile"));
  if (dockerfile) {
    for (const line of dockerfile.split(/\r?\n/)) {
      const match = /^\s*FROM\s+node:([^\s]+)/i.exec(line);
      if (match?.[1]) {
        sources.push({ source: "Dockerfile", value: match[1] });
      }
    }
  }

  const toolVersions = await readTextIfExists(resolve(projectRoot, ".tool-versions"));
  if (toolVersions) {
    for (const line of toolVersions.split(/\r?\n/)) {
      const match = /^\s*nodejs\s+([^\s#]+)/i.exec(line);
      if (match?.[1]) {
        sources.push({ source: ".tool-versions", value: match[1] });
      }
    }
  }

  const workflowsDir = resolve(projectRoot, ".github/workflows");
  try {
    const files = await readdir(workflowsDir);
    for (const file of files) {
      if (!file.endsWith(".yml") && !file.endsWith(".yaml")) {
        continue;
      }
      const content = await readTextIfExists(join(workflowsDir, file));
      if (!content) {
        continue;
      }
      const matches = content.matchAll(/node-version\s*:\s*["']?([0-9]+(?:\.[0-9x]+)*)["']?/g);
      for (const match of matches) {
        if (match[1]) {
          sources.push({ source: `.github/workflows/${file}`, value: match[1] });
        }
      }
    }
  } catch {
    // No .github/workflows directory
  }

  const gitlabCi = await readTextIfExists(resolve(projectRoot, ".gitlab-ci.yml"));
  if (gitlabCi) {
    const matches = gitlabCi.matchAll(/image\s*:\s*node:([^\s]+)/g);
    for (const match of matches) {
      if (match[1]) {
        sources.push({ source: ".gitlab-ci.yml", value: match[1] });
      }
    }
  }

  return sources;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".newleaf",
]);

async function collectCodeExtensions(
  dir: string,
  depth = 0,
): Promise<{ hasJs: boolean; hasTs: boolean }> {
  if (depth > 4) {
    return { hasJs: false, hasTs: false };
  }
  let hasJs = false;
  let hasTs = false;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { hasJs: false, hasTs: false };
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectCodeExtensions(fullPath, depth + 1);
      hasJs = hasJs || nested.hasJs;
      hasTs = hasTs || nested.hasTs;
    } else if (/\.(ts|tsx|mts|cts)$/.test(entry.name)) {
      hasTs = true;
    } else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name)) {
      hasJs = true;
    }
    if (hasJs && hasTs) {
      break;
    }
  }
  return { hasJs, hasTs };
}

export async function detectLanguage(
  projectRoot: string,
  pkg: PackageJson,
): Promise<"js" | "ts" | "mixed"> {
  const hasTsConfig = await fileExists(resolve(projectRoot, "tsconfig.json"));
  const hasTsDep = Boolean(pkg.devDependencies?.typescript ?? pkg.dependencies?.typescript);
  const { hasJs, hasTs } = await collectCodeExtensions(projectRoot);

  if (hasTs && hasJs) {
    return "mixed";
  }
  if (hasTs || hasTsConfig || hasTsDep) {
    return "ts";
  }
  return "js";
}

interface StackRule {
  id: string;
  name: string;
  kind: StackSignal["kind"];
  packageName: string;
}

const STACK_RULES: StackRule[] = [
  { id: "express", name: "Express", kind: "framework", packageName: "express" },
  { id: "nestjs", name: "NestJS", kind: "framework", packageName: "@nestjs/core" },
  { id: "react", name: "React", kind: "framework", packageName: "react" },
  { id: "nextjs", name: "Next.js", kind: "framework", packageName: "next" },
  { id: "vite", name: "Vite", kind: "bundler", packageName: "vite" },
  { id: "webpack", name: "webpack", kind: "bundler", packageName: "webpack" },
  { id: "cra", name: "Create React App", kind: "bundler", packageName: "react-scripts" },
  { id: "jest", name: "Jest", kind: "test", packageName: "jest" },
  { id: "vitest", name: "Vitest", kind: "test", packageName: "vitest" },
];

export function detectStacks(
  pkg: PackageJson,
  nodeSources: NodeVersionSource[],
  language: ProjectContext["language"],
): StackSignal[] {
  const signals: StackSignal[] = [];

  if (nodeSources.length > 0) {
    signals.push({
      id: "node",
      name: "Node.js",
      kind: "runtime",
      ...(nodeSources[0]?.value ? { version: nodeSources[0].value } : {}),
      evidence: nodeSources.map((s) => `${s.source}=${s.value}`),
    });
  }

  signals.push({
    id: `lang-${language}`,
    name: language === "ts" ? "TypeScript" : language === "mixed" ? "Mixed JS/TS" : "JavaScript",
    kind: "language",
    evidence: [`detected=${language}`],
  });

  const allDeps: Record<string, string> = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
  };

  for (const rule of STACK_RULES) {
    const versionRange = allDeps[rule.packageName];
    if (versionRange) {
      signals.push({
        id: rule.id,
        name: rule.name,
        kind: rule.kind,
        version: versionRange,
        evidence: [`package.json:${rule.packageName}@${versionRange}`],
      });
    }
  }

  return signals;
}

export async function detectProject(projectRoot: string): Promise<{
  context: ProjectContext;
  packageJson: PackageJson;
  stacks: StackSignal[];
}> {
  const root = resolve(projectRoot);
  const packageJson = await readPackageJson(root);
  const packageManager = await detectPackageManager(root);
  const workspaces = await detectWorkspaces(root, packageJson);
  const nodeVersionSources = await detectNodeVersionSources(root, packageJson);
  const language = await detectLanguage(root, packageJson);
  const stacks = detectStacks(packageJson, nodeVersionSources, language);

  return {
    context: {
      root,
      packageManager,
      workspaces,
      nodeVersionSources,
      scripts: packageJson.scripts ?? {},
      language,
    },
    packageJson,
    stacks,
  };
}
