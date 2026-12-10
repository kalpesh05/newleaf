import { access, readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".newleaf",
  "public",
  "coverage",
]);

export interface ProjectArchitectureSummary {
  entryPoints: string[];
  ssrRoutes: { path: string; template: string; file: string }[];
  csrRoutes: { path: string; file: string }[];
  authGuards: { kind: string; file: string; detail: string }[];
  clientEnvVars: string[];
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function walkSourceFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkSourceFiles(full)));
    } else if (/\.(js|jsx|ts|tsx|mjs|cjs)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Inspects entrypoints, SSR vs CSR routes, auth guards/redirects, and client env vars
 * so migration plans reflect the real architecture of the repository.
 */
export async function analyzeProjectArchitecture(
  projectRoot: string,
): Promise<ProjectArchitectureSummary> {
  const root = resolve(projectRoot);
  const entryPoints: string[] = [];
  for (const candidate of [
    "webpack.config.js",
    "webpack.config.mjs",
    "vite.config.ts",
    "vite.config.js",
    "server.js",
    "src/index.tsx",
    "src/index.jsx",
    "src/index.ts",
    "src/index.js",
    "src/client/index.tsx",
    "src/client/index.jsx",
    "src/client/index.js",
    "src/main.tsx",
    "src/main.jsx",
    "src/App.tsx",
    "src/App.jsx",
    "src/App.js",
    "src/client/App.tsx",
    "src/client/App.jsx",
    "src/client/App.js",
  ]) {
    if (await exists(join(root, candidate))) {
      entryPoints.push(candidate);
    }
  }

  const files = (await walkSourceFiles(root)).sort();
  const ssrRoutes: ProjectArchitectureSummary["ssrRoutes"] = [];
  const csrRoutes: ProjectArchitectureSummary["csrRoutes"] = [];
  const authGuards: ProjectArchitectureSummary["authGuards"] = [];
  const clientEnvSet = new Set<string>();

  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (rel.startsWith("app/")) continue;
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }

    if (content.includes("res.render(")) {
      const ssrRegex =
        /\.(?:get|all)\(\s*["']([^"']+)["'][\s\S]{0,400}?res\.render\(\s*["']([^"']+)["']/g;
      for (const m of content.matchAll(ssrRegex)) {
        if (m[1] && m[2]) {
          ssrRoutes.push({ path: m[1], template: m[2], file: rel });
        }
      }
    }

    if (content.includes("react-router")) {
      const csrRegex = /<Route\b[^>]*\bpath=["']([^"']+)["']/g;
      for (const m of content.matchAll(csrRegex)) {
        if (m[1]) csrRoutes.push({ path: m[1], file: rel });
      }
      const objCsrRegex = /\{\s*path\s*:\s*["']([^"']+)["']\s*,\s*element\s*:/g;
      for (const m of content.matchAll(objCsrRegex)) {
        if (m[1]) csrRoutes.push({ path: m[1], file: rel });
      }
    }

    const guardMatch = /\b(PrivateRoute|ProtectedRoute|AuthRoute|RequireAuth)\b/.exec(content);
    if (guardMatch?.[1]) {
      authGuards.push({
        kind: guardMatch[1],
        file: rel,
        detail: `Uses ${guardMatch[1]} wrapper for protected navigation.`,
      });
    }
    const redirectMatch = /<(?:Redirect|Navigate)\b[^>]*\bto=["']([^"']+)["']/.exec(content);
    if (redirectMatch?.[1]) {
      authGuards.push({
        kind: "route-redirect",
        file: rel,
        detail: `Redirects to "${redirectMatch[1]}".`,
      });
    }

    if (rel.startsWith("src/") || /\.(jsx|tsx)$/.test(rel) || content.includes("react")) {
      for (const m of content.matchAll(/\bprocess\.env\.([A-Z0-9_]+)\b/g)) {
        const name = m[1];
        if (
          name &&
          name !== "NODE_ENV" &&
          !name.startsWith("NEXT_PUBLIC_") &&
          !name.startsWith("REACT_APP_")
        ) {
          clientEnvSet.add(name);
        }
      }
    }
  }

  return {
    entryPoints,
    ssrRoutes,
    csrRoutes,
    authGuards,
    clientEnvVars: [...clientEnvSet].sort(),
  };
}
