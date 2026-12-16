# NewLeaf

Safe, verified upgrades and framework migrations for JavaScript and TypeScript projects.

NewLeaf scans your project, detects risks and architecture patterns, builds a step-by-step upgrade plan, applies deterministic transforms (optionally into a fresh `--out-dir` workspace so your original repository stays untouched), and generates parity/verification reports.

---

## How NewLeaf Works

NewLeaf runs a 4-stage pipeline:

1. **Scan & Analyze (`scan` / `analyze`)**
   - Audits `package.json`, lockfiles, Node.js EOL, OSV security advisories, deprecated packages, and pre-existing JSX/TS syntax issues.
   - Inspects entrypoints, SSR vs. CSR routes, environment variables, and auth guard/redirect patterns.
2. **Plan (`plan`)**
   - Builds an ordered, dependency-aware upgrade plan with rationale, blockers, and warnings.
   - Writes both a Markdown plan (`.newleaf/reports/plan.md`) and a visual HTML report (`.newleaf/reports/plan.html`).
3. **Apply (`apply`)**
   - Executes each planned step sequentially (in-place or cloned into a brand-new folder via `--out-dir`).
   - Rewrites configs, environment variables, client boundaries (`"use client"`), routes, navigation, and static assets.
   - Runs preflight checks and writes `.newleaf/migration-parity.md` and `.newleaf/migration-parity.json`.
4. **Verify (`verify`)**
   - Runs build, typecheck, lint, and test verifiers to confirm the migrated project compiles cleanly.

---

## Quickstart: Migrate React SPA → Next.js App Router

Run these commands inside your existing React project (your source directory will **not** be modified when using `--out-dir`):

```bash
# 1. (Optional) Run a pre-migration readiness audit
npx --yes --prefer-online @kalpesh05/newleaf@latest analyze

# 2. Generate the migration plan (.newleaf/reports/plan.md & plan.html)
npx --yes --prefer-online @kalpesh05/newleaf@latest plan --target react-to-nextjs

# 3. Apply all steps into a new directory (leaves your original repo untouched)
#    Optional: pass --ts for TypeScript (.ts/.tsx) and --safeguard for runtime dev error inspector
npx --yes --prefer-online @kalpesh05/newleaf@latest apply --all --out-dir ../my-app-nextjs --skip-install

# 4. Install dependencies, configure env vars, build, and run
cd ../my-app-nextjs
npm install --legacy-peer-deps
# If .env.local was scaffolded with empty keys, fill in your values (e.g. API_HOST, ENCRYPTION_KEY)
npx next build
npm start
```

### What `react-to-nextjs` Does Automatically

- **`s1` Foundation & Root Layout:** Updates `package.json` (`next`, scripts, `@types/*` when `--ts` is passed, removes legacy CRA/webpack loaders), scaffolds `next.config.mjs` (with `images: { unoptimized: true }`, `env`, and `/api/:path*` proxy rewrites), aligns `tsconfig.json`, scaffolds `next-env.d.ts`, `src/types/modules.d.ts`, and `src/types/global.d.ts` (`Window` augmentations), renames `REACT_APP_*` / `VITE_*` keys in `.env.local`, extracts global CSS, metadata, and external `<script>` tags into `app/layout.*`, and wraps Redux/Router providers cleanly.
- **`s2` Client Boundaries, Env Vars & TypeScript:** Rewrites `REACT_APP_*` / `VITE_*` to `NEXT_PUBLIC_*`, adds `"use client"` where hooks/Redux `connect()`/Router hooks/browser APIs are used, converts CommonJS to ESM, synthesizes `PropTypes` and class `Props`/`State` interfaces, annotates `useState(null)` / `useState([])` / `useRef(null)`, adds JSDoc headers, guards SSR-unsafe browser SDK globals, and repairs common pre-existing JSX/import issues.
- **`s3` App Router Pages, Boundaries & Monolithic Splitting:** Converts React Router `<Route>` definitions and Express/EJS SSR routes into `app/**/page.*` (with Next.js 15 async `PageProps` when `--ts` is set), wraps `useSearchParams()` / `useLocation()` pages in `<Suspense>`, strips invalid `NavLink` active props, isolates `ssr: false` imports into `_client.*` wrappers, scaffolds `app/not-found.*` and `app/error.*`, and deterministically decomposes monolithic >300-line components into `*.types.ts`, `*.constants.*`, and `*.utils.*` modules.
- **`s4` Optimizations & Parity Report:** Upgrades static raster `<img>` imports to `next/image`, auto-configures `images.remotePatterns` and `compiler.styledComponents` in `next.config.mjs`, warns on unset `.env.local` variables, and writes `.newleaf/migration-parity.md`.

---

## Other CLI Commands

```bash
# Interactive wizard (auto-detects stack and lets you pick targets)
npx @kalpesh05/newleaf interactive

# Scan dependencies, Node EOL, and advisories
npx @kalpesh05/newleaf scan

# Plan a Node.js or library upgrade
npx @kalpesh05/newleaf plan node@22

# Preview changes without writing to disk
npx @kalpesh05/newleaf apply --all --dry-run

# Run project verification checks
npx @kalpesh05/newleaf verify
```

---

## Supported Packs (`packs/`)

- **Framework & Architecture Migrations:** `react-to-nextjs`, `cra-to-vite`, `react-csr-to-ssr`, `express-to-nestjs`, `express-js-to-ts`
- **React Ecosystem:** `react-16-to-17`, `react-17-to-18`, `react-18-to-19`, `react-router-v5-to-v6`, `redux-to-rtk`, `fetch-to-tanstack-query`, `proptypes-to-ts`, `css-in-js-to-tailwind`, `enzyme-to-vitest`
- **Next.js / Express / NestJS / Node.js:** `next-13-to-14`, `next-14-to-15`, `next-15-to-16`, `express-4-to-5`, `nestjs-8-to-9`, `nestjs-9-to-10`, `nestjs-10-to-11`, `node-14-to-16`, `node-16-to-18`, `node-18-to-20`, `node-20-to-22`, `node-22-to-24`

---

## Monorepo Packages

- `packages/core` (`newleaf-core`): Core engine (scan, analyze, plan, apply, verify, repair pipeline).
- `packages/cli` (`@kalpesh05/newleaf`): CLI entrypoint (`newleaf`).
- `packages/mcp` (`newleaf-mcp`): MCP server.
- `packages/action` (`newleaf-action`): GitHub Action wrapper.
- `packs/`: Deterministic migration and upgrade packs.

---

## For AI Agents & MCP

- Use `--json` on `analyze`, `scan`, `plan`, `apply`, and `verify` for structured JSON output.
- See [llms.txt](llms.txt) and [docs/llms.txt](docs/llms.txt) for machine-readable documentation indexing.
- Use `packages/mcp` (`newleaf-mcp`) to expose scan, plan, apply, and verify tools over MCP.

---

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```
