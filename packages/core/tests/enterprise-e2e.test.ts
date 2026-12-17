import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { runCommand } from "../src/index.js";

const PACKS_DIR = resolve(import.meta.dirname, "../../../packs");
const ENTERPRISE_FIXTURE = join(PACKS_DIR, "react-to-nextjs", "fixtures", "enterprise-cra");

async function collectAllTsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectAllTsFiles(full)));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Milestone 4: enterprise-cra Stackby-shaped E2E compiler gate", () => {
  it("migrates enterprise-cra to Next.js + TS and compiles with zero TypeScript diagnostics", async () => {
    const dir = await mkdtemp(join(tmpdir(), "newleaf-enterprise-e2e-"));
    try {
      await cp(ENTERPRISE_FIXTURE, dir, { recursive: true });
      const env = { ...process.env, NEWLEAF_TS: "1" };

      for (const script of [
        "phase1-foundation.mjs",
        "phase2-client-and-env.mjs",
        "phase3-routes-and-nav.mjs",
        "phase4-optimize-and-parity.mjs",
      ]) {
        const res = await runCommand(
          "node",
          [join(PACKS_DIR, "react-to-nextjs", "transforms", script), dir],
          { cwd: dir, env },
        );
        expect(res.exitCode).toBe(0);
      }

      // Verify tsconfig.json includes both src/ and account/ and newleaf-legacy.d.ts
      const tsconfig = JSON.parse(await readFile(join(dir, "tsconfig.json"), "utf8")) as {
        include: string[];
        compilerOptions: { moduleResolution?: string };
      };
      expect(tsconfig.compilerOptions.moduleResolution).toBe("bundler");
      expect(tsconfig.include).toContain("account/**/*.tsx");
      expect(tsconfig.include).toContain("src/**/*.tsx");
      expect(tsconfig.include).toContain("newleaf-legacy.d.ts");

      // Write offline ambient stubs matching strict react-toastify ToastOptions + React + Next
      await writeFile(
        join(dir, "offline-stubs.d.ts"),
        [
          'declare module "react" {',
          "  export type ReactNode = any;",
          "  export class Component<P = any, S = any> {",
          "    props: P;",
          "    state: S;",
          "    constructor(props: P);",
          "    setState(partial: Partial<S> | ((prev: S) => Partial<S>)): void;",
          "    render(): any;",
          "  }",
          "  const React: { Component: typeof Component };",
          "  export default React;",
          "}",
          'declare module "react/jsx-runtime" { export function jsx(type: any, props: any): any; export function jsxs(type: any, props: any): any; }',
          'declare module "react-toastify" {',
          "  export interface ToastOptions<TData = unknown> {",
          '    position?: "top-left" | "top-right" | "top-center" | "bottom-left" | "bottom-right" | "bottom-center";',
          "    autoClose?: number | false;",
          "    closeButton?: boolean;",
          "    data?: TData;",
          "  }",
          "  export const toast: {",
          "    error(msg: string, opts?: ToastOptions): void;",
          "    info(msg: string, opts?: ToastOptions): void;",
          "    success(msg: string, opts?: ToastOptions): void;",
          "  };",
          "}",
          'declare module "next" { export interface Metadata { [key: string]: any; } }',
          'declare module "next/navigation" { export function useRouter(): any; export function usePathname(): string; export function useSearchParams(): URLSearchParams; }',
          'declare module "next/link" { const Link: any; export default Link; }',
          'declare module "react-router-dom" { export const BrowserRouter: any; export const Route: any; export const Switch: any; }',
          "declare namespace JSX { interface IntrinsicElements { [elemName: string]: any; } }",
        ].join("\n"),
        "utf8",
      );

      // Verify CJS->ESM default+named export parity on crypt.ts & const.ts
      const cryptTs = await readFile(join(dir, "src", "helpers", "crypt.ts"), "utf8");
      expect(cryptTs).toContain("export const decrypt");
      expect(cryptTs).toContain("export default { decrypt }");

      const appTsx = await readFile(join(dir, "src", "App.tsx"), "utf8");
      expect(appTsx).not.toContain('aiDatabaseCreator/index.js"');

      const tsFiles = await collectAllTsFiles(dir);
      const program = ts.createProgram(tsFiles, {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.ReactJSX,
        allowJs: true,
        skipLibCheck: true,
        noEmit: true,
        esModuleInterop: true,
        strict: false,
      });

      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .filter((d) => d.file && !d.file.fileName.endsWith("offline-stubs.d.ts"));
      const formatted = diagnostics.map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
        return `${d.file?.fileName ?? "unknown"}: TS${String(d.code)} ${msg}`;
      });
      expect(formatted).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
