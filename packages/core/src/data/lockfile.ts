import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import semver from "semver";
import { z } from "zod";
import { NewLeafError } from "../errors.js";
import type { PackageJson } from "../project/detect.js";
import type { DependencyInfo } from "../types.js";

const NpmLockV2PackageSchema = z
  .object({
    version: z.string().optional(),
    dev: z.boolean().optional(),
    optional: z.boolean().optional(),
    peer: z.boolean().optional(),
    hasInstallScript: z.boolean().optional(),
    engines: z.union([z.record(z.string()), z.array(z.string())]).optional(),
    peerDependencies: z.record(z.string()).optional(),
    dependencies: z.record(z.string()).optional(),
  })
  .passthrough();

interface NpmLockV1Dep {
  version?: string | undefined;
  dev?: boolean | undefined;
  optional?: boolean | undefined;
  requires?: Record<string, string> | undefined;
  dependencies?: Record<string, unknown> | undefined;
}

const NpmLockV1DepSchema: z.ZodType<NpmLockV1Dep> = z.lazy(() =>
  z
    .object({
      version: z.string().optional(),
      dev: z.boolean().optional(),
      optional: z.boolean().optional(),
      requires: z.record(z.string()).optional(),
      dependencies: z.record(NpmLockV1DepSchema).optional(),
    })
    .passthrough(),
);

const NpmLockSchema = z
  .object({
    lockfileVersion: z.number().optional(),
    packages: z.record(NpmLockV2PackageSchema).optional(),
    dependencies: z.record(NpmLockV1DepSchema).optional(),
  })
  .passthrough();

const NATIVE_DEP_MARKERS = new Set([
  "node-gyp",
  "prebuild",
  "prebuild-install",
  "node-pre-gyp",
  "bindings",
  "nan",
]);

function resolveKind(
  name: string,
  pkg: PackageJson,
  _flags: { dev?: boolean; optional?: boolean; peer?: boolean },
): DependencyInfo["kind"] {
  if (pkg.dependencies?.[name]) return "dep";
  if (pkg.devDependencies?.[name]) return "dev";
  if (pkg.peerDependencies?.[name]) return "peer";
  if (pkg.optionalDependencies?.[name]) return "optional";
  return "transitive";
}

function resolveDeclaredRange(name: string, pkg: PackageJson): string {
  return (
    pkg.dependencies?.[name] ??
    pkg.devDependencies?.[name] ??
    pkg.peerDependencies?.[name] ??
    pkg.optionalDependencies?.[name] ??
    "*"
  );
}

function extractPkgNameFromNodeModulesPath(lockKey: string): string | undefined {
  const marker = "node_modules/";
  const idx = lockKey.lastIndexOf(marker);
  if (idx === -1) return undefined;
  const name = lockKey.slice(idx + marker.length);
  return name.length > 0 ? name : undefined;
}

function parseNpmLock(rawText: string, pkg: PackageJson): DependencyInfo[] {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (error) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: "Invalid JSON in package-lock.json",
      likelyCause: "Corrupted or partially merged package-lock.json.",
      nextStep: "Regenerate package-lock.json or fix the JSON syntax.",
      cause: error,
    });
  }

  const validated = NpmLockSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new NewLeafError({
      code: "E_CONFIG_INVALID",
      message: "Unsupported package-lock.json structure",
      likelyCause: validated.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; "),
      nextStep: "Regenerate package-lock.json with npm.",
      cause: validated.error,
    });
  }

  const byName = new Map<string, DependencyInfo>();
  const lock = validated.data;

  if (lock.packages) {
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (key === "" || !entry.version) continue;
      const name = extractPkgNameFromNodeModulesPath(key);
      if (!name) continue;
      if (byName.has(name) && !key.startsWith("node_modules/")) continue;

      const depKeys = Object.keys(entry.dependencies ?? {});
      const hasNativeBuild =
        NATIVE_DEP_MARKERS.has(name) || depKeys.some((dep) => NATIVE_DEP_MARKERS.has(dep));

      const kind = resolveKind(name, pkg, {
        ...(entry.dev !== undefined ? { dev: entry.dev } : {}),
        ...(entry.optional !== undefined ? { optional: entry.optional } : {}),
        ...(entry.peer !== undefined ? { peer: entry.peer } : {}),
      });

      const engineNode = Array.isArray(entry.engines)
        ? entry.engines.find((e) => e.toLowerCase().includes("node"))
        : entry.engines?.node;

      const info: DependencyInfo = {
        name,
        current: entry.version,
        range: resolveDeclaredRange(name, pkg),
        latest: entry.version,
        kind,
        hasNativeBuild,
        ...(engineNode !== undefined ? { engines: engineNode } : {}),
        ...(entry.peerDependencies !== undefined ? { peers: entry.peerDependencies } : {}),
        ...(entry.hasInstallScript ? { installScripts: ["install"] } : {}),
      };
      byName.set(name, info);
    }
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  if (lock.dependencies) {
    const visit = (deps: Record<string, unknown>) => {
      for (const [name, rawEntry] of Object.entries(deps)) {
        const entry = NpmLockV1DepSchema.safeParse(rawEntry);
        if (!entry.success || !entry.data.version) continue;
        if (!byName.has(name)) {
          const reqKeys = Object.keys(entry.data.requires ?? {});
          const hasNativeBuild =
            NATIVE_DEP_MARKERS.has(name) || reqKeys.some((dep) => NATIVE_DEP_MARKERS.has(dep));
          byName.set(name, {
            name,
            current: entry.data.version,
            range: resolveDeclaredRange(name, pkg),
            latest: entry.data.version,
            kind: resolveKind(name, pkg, {
              ...(entry.data.dev !== undefined ? { dev: entry.data.dev } : {}),
              ...(entry.data.optional !== undefined ? { optional: entry.data.optional } : {}),
            }),
            hasNativeBuild,
          });
        }
        if (entry.data.dependencies) {
          visit(entry.data.dependencies);
        }
      }
    };
    visit(lock.dependencies);
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function parsePnpmLock(rawText: string, pkg: PackageJson): DependencyInfo[] {
  const byName = new Map<string, DependencyInfo>();
  const lines = rawText.split(/\r?\n/);
  let inPackages = false;

  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^[^\s]/.test(line)) {
      inPackages = false;
      continue;
    }
    if (!inPackages) continue;

    // Matches pnpm v6/v9 keys like "  /lodash@4.17.21:" or "  lodash@4.17.21:" or "  '@scope/pkg@1.2.3':"
    const match = /^\s{2}['"]?\/?((?:@[^/@]+\/)?[^/@]+)@([0-9]+\.[0-9]+\.[0-9]+[^:('"\s]*)/.exec(
      line,
    );
    if (!match?.[1] || !match[2]) continue;
    const name = match[1];
    const version = match[2];
    if (!byName.has(name)) {
      byName.set(name, {
        name,
        current: version,
        range: resolveDeclaredRange(name, pkg),
        latest: version,
        kind: resolveKind(name, pkg, {}),
        hasNativeBuild: NATIVE_DEP_MARKERS.has(name),
      });
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function parseYarnLock(rawText: string, pkg: PackageJson): DependencyInfo[] {
  const byName = new Map<string, DependencyInfo>();
  const lines = rawText.split(/\r?\n/);
  let currentNames: string[] = [];

  for (const line of lines) {
    if (!line.startsWith(" ") && line.endsWith(":")) {
      const header = line.slice(0, -1).replace(/["']/g, "");
      currentNames = header
        .split(",")
        .map((part) => {
          const trimmed = part.trim();
          const atIdx = trimmed.lastIndexOf("@");
          return atIdx > 0 ? trimmed.slice(0, atIdx) : "";
        })
        .filter((n) => n.length > 0);
      continue;
    }
    const verMatch = /^\s+version\s+["']?([^"'\s]+)["']?/.exec(line);
    if (verMatch?.[1] && currentNames.length > 0) {
      for (const name of currentNames) {
        if (!byName.has(name)) {
          byName.set(name, {
            name,
            current: verMatch[1],
            range: resolveDeclaredRange(name, pkg),
            latest: verMatch[1],
            kind: resolveKind(name, pkg, {}),
            hasNativeBuild: NATIVE_DEP_MARKERS.has(name),
          });
        }
      }
      currentNames = [];
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function synthesizeDepsFromPackageJson(pkg: PackageJson): DependencyInfo[] {
  const byName = new Map<string, DependencyInfo>();
  const sections: Array<[Record<string, string> | undefined, DependencyInfo["kind"]]> = [
    [pkg.dependencies, "dep"],
    [pkg.devDependencies, "dev"],
    [pkg.peerDependencies, "peer"],
    [pkg.optionalDependencies, "optional"],
  ];

  for (const [record, kind] of sections) {
    if (!record) continue;
    for (const [name, range] of Object.entries(record)) {
      if (byName.has(name)) continue;
      const coerced = semver.coerce(range);
      const current = coerced ? coerced.version : range.replace(/^[\^~>=<\s]+/, "") || "0.0.0";
      byName.set(name, {
        name,
        current,
        range,
        latest: current,
        kind,
        hasNativeBuild: NATIVE_DEP_MARKERS.has(name),
      });
    }
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function parseLockfile(
  projectRoot: string,
  packageManager: "npm" | "yarn" | "pnpm",
  pkg: PackageJson,
  options?: { allowMissingLockfile?: boolean },
): Promise<DependencyInfo[]> {
  const fileName =
    packageManager === "pnpm"
      ? "pnpm-lock.yaml"
      : packageManager === "yarn"
        ? "yarn.lock"
        : "package-lock.json";
  const lockPath = resolve(projectRoot, fileName);

  let rawText: string;
  try {
    rawText = await readFile(lockPath, "utf8");
  } catch (error) {
    if (options?.allowMissingLockfile) {
      return synthesizeDepsFromPackageJson(pkg);
    }
    throw new NewLeafError({
      code: "E_NO_LOCKFILE",
      message: `No lockfile found at ${lockPath}`,
      likelyCause: "Dependencies have not been installed or the lockfile is missing.",
      nextStep: `Run '${packageManager} install' to generate ${fileName}, then re-run newleaf scan.`,
      cause: error,
    });
  }

  if (packageManager === "pnpm") {
    return parsePnpmLock(rawText, pkg);
  }
  if (packageManager === "yarn") {
    return parseYarnLock(rawText, pkg);
  }
  return parseNpmLock(rawText, pkg);
}
