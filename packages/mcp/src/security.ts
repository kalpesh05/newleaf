import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { NewLeafError } from "newleaf-core";

const STEP_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const TARGET_PATTERN = /^[a-zA-Z0-9@][a-zA-Z0-9@._/-]{0,127}$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isWithinRoot(candidatePath: string, rootPath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function resolveRealPathWithNonExistentLeaf(targetPath: string): string {
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync(abs);
  }
  const missingSegments: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    missingSegments.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ""));
    cursor = parent;
  }
  return join(realpathSync(cursor), ...missingSegments);
}

export function getConfiguredAllowedRoots(): string[] | undefined {
  const raw = process.env.NEWLEAF_MCP_ALLOWED_ROOTS;
  if (!raw || raw.trim() === "") {
    return undefined;
  }
  const roots = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => resolveRealPathWithNonExistentLeaf(entry));
  return roots.length > 0 ? roots : undefined;
}

/**
 * Validates and canonicalizes a workspace path for MCP tools,
 * blocking null bytes, filesystem roots, and symlink escapes outside allowed roots.
 */
export function assertSafeWorkspacePath(
  rawPath: string,
  options: {
    label?: string;
    mustExist?: boolean;
    allowedRoots?: readonly string[];
  } = {},
): string {
  const label = options.label ?? "projectRoot";
  if (typeof rawPath !== "string" || rawPath.trim() === "" || hasControlChars(rawPath)) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid ${label}: path must be a non-empty string without control characters.`,
      likelyCause: "Malformed or injected path parameter.",
      nextStep: `Provide a valid directory path for ${label}.`,
    });
  }

  const resolved = resolve(rawPath);
  if (resolved === parse(resolved).root) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Refusing to operate on filesystem root for ${label}: ${resolved}`,
      likelyCause: "Filesystem root is not a valid project workspace.",
      nextStep: `Provide a specific project subdirectory for ${label}.`,
    });
  }

  if (options.mustExist && !existsSync(resolved)) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `${label} does not exist: ${resolved}`,
      likelyCause: "The specified directory could not be found.",
      nextStep: `Verify the ${label} path exists and try again.`,
    });
  }

  const canonical = resolveRealPathWithNonExistentLeaf(resolved);
  if (canonical === parse(canonical).root) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Refusing to operate on filesystem root for ${label}: ${canonical}`,
      likelyCause: "Path resolves to filesystem root.",
      nextStep: `Provide a specific project subdirectory for ${label}.`,
    });
  }

  const allowedRoots = options.allowedRoots ?? getConfiguredAllowedRoots();
  if (allowedRoots && allowedRoots.length > 0) {
    const allowed = allowedRoots.some((root) => isWithinRoot(canonical, root));
    if (!allowed) {
      throw new NewLeafError({
        code: "E_CONFIG_INVALID",
        message: `Access denied for ${label} (${canonical}): outside NEWLEAF_MCP_ALLOWED_ROOTS.`,
        likelyCause: "Path traversal or symlink escape outside configured workspace boundaries.",
        nextStep: "Use a path inside NEWLEAF_MCP_ALLOWED_ROOTS.",
      });
    }
  }

  return canonical;
}

/**
 * Ensures outDir and sourceRoot do not overlap in either direction.
 */
export function assertDisjointOutDir(sourceRoot: string, outDir: string): void {
  if (isWithinRoot(outDir, sourceRoot) || isWithinRoot(sourceRoot, outDir)) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `outDir (${outDir}) and sourceRoot (${sourceRoot}) must not overlap or nest inside each other.`,
      likelyCause: "Overlapping directories would corrupt or recursively copy workspace files.",
      nextStep: "Choose a sibling or separate directory for outDir.",
    });
  }
}

export function assertSafeStepId(stepId: string): string {
  if (!STEP_ID_PATTERN.test(stepId)) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: `Invalid stepId: "${stepId}".`,
      likelyCause: "stepId contains disallowed characters or path segments.",
      nextStep: "Pass a valid step ID such as 's1' or 'step-1'.",
    });
  }
  return stepId;
}

export function assertSafeTargets(targets: readonly string[] | undefined): string[] | undefined {
  if (targets === undefined) return undefined;
  for (const target of targets) {
    if (!TARGET_PATTERN.test(target) || target.includes("..")) {
      throw new NewLeafError({
        code: "E_CONFIG_INVALID",
        message: `Invalid upgrade target: "${target}".`,
        likelyCause: "Target contains disallowed characters, leading '-', or '..'.",
        nextStep: "Pass valid target identifiers such as 'react-to-nextjs' or 'node@22'.",
      });
    }
  }
  return [...targets];
}
