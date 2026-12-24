# NewLeaf

**The deterministic migration engine for AI coding agents and large JS/TS codebases.**

Don't burn tokens having an LLM guess how to migrate 300+ React files by hand. NewLeaf runs a deterministic 4-stage pipeline (`analyze` → `plan` → `apply` → `verify`) to handle the **mechanical 80%** in seconds (into a fresh `--out-dir` workspace so your original repo stays untouched), then hands your AI agent a structured **`aiHandoff`** task list and parity report for the remaining 20%.

---

## Use with AI Coding Agents (MCP + Skill)

Give Cursor, Claude Code, Antigravity, or Codex deterministic migration tools via [`newleaf-mcp`](packages/mcp/README.md):

```json
{
  "mcpServers": {
    "newleaf": {
      "command": "npx",
      "args": ["-y", "newleaf-mcp"]
    }
  }
}
```

- **MCP Tools:** `analyze`, `scan`, `plan`, `apply_all` (with `outDir` isolation + `aiHandoff` output), `apply_step`, `verify`, and `report` (`status`, `state`, `scan-md`, `verify-receipt`, `ai-handoff`).
- **Agent Skill:** See [packages/mcp/SKILL.md](packages/mcp/SKILL.md) for the recommended agent workflow.
- **CLI JSON / Docs:** Pass `--json` to any CLI command, or see [llms.txt](llms.txt) and [docs/llms.txt](docs/llms.txt).

### Real-World Benchmark (`gothinkster/react-redux-realworld-example-app`)

Measured offline with `--skip-install --ts` on a 38-file legacy CRA + Redux + React Router v4 app (12 class components, 3 SSR-blocker files, `ReactDOM.render`):

| Stage                        | Result                                                    | Wall-Clock Time |
| ---------------------------- | --------------------------------------------------------- | --------------- |
| `analyze`                    | 66% deterministic coverage, 13 files flagged, 4 SSR hits  | **28 ms**       |
| `plan` (`react-to-nextjs`)   | 4 ordered migration steps                                 | **83 ms**       |
| `apply_all` (`--out-dir`)    | All 4 steps (`s1`–`s4`) applied, 0 unresolved items       | **1,058 ms**    |
| **Total deterministic pass** | **Original repo untouched; Next.js + TS workspace ready** | **~1.2 s**      |

And migrating the same repo with **`cra-to-vite`** (`--offline --skip-install`):

| Stage                        | Result                                                         | Wall-Clock Time |
| ---------------------------- | -------------------------------------------------------------- | --------------- |
| `analyze`                    | 38 files scanned, `react-scripts` detected                     | **284 ms**      |
| `plan` (`cra-to-vite`)       | 1 ordered migration step (`s1`)                                | **258 ms**      |
| `apply` (`--out-dir`)        | `s1` applied, 0 unresolved items; `vite build` passes in 314ms | **747 ms**      |
| **Total deterministic pass** | **Original repo untouched; Vite 6 production build passes**    | **~1.3 s**      |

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

## Quickstart: Migrate Node/Express → TypeScript & NestJS

### Step 1 & 2: Deterministic Migration (No AI Key Needed)

```bash
cd /path/to/your-express-app

# 1. Plan JS -> TS + NestJS migration (optional: --nest-version 10 | 11 | 12, default 11)
npx --yes --prefer-online @kalpesh05/newleaf@latest plan --target express-to-nestjs --ts --nest-version 12

# 2. Apply into a fresh directory (leaves original repo untouched)
npx --yes --prefer-online @kalpesh05/newleaf@latest apply --all --ts --out-dir ../my-app-nest

# 3. Verify & run immediately
cd ../my-app-nest
npm run nest:build && npm run nest:test
npm run nest:start
```

**What you get without an AI key:**
- Full TypeScript conversion of your Express `.js` codebase (`tsconfig.json`, ambient types, `@types/*`).
- Complete NestJS 11 architecture (`src/nest/main.ts`, `AppModule`, `ConfigModule`, `DatabaseModule`, `RedisModule`, `AuthGuard`, `AllExceptionsFilter`, `LoggingInterceptor`, `ValidationPipe`, `nest-cli.json`, Jest `ts-jest` config, and generic domain-split modules under `src/nest/modules/<domain>/`).
- **Your app still works immediately** because `src/nest/main.ts` auto-mounts your legacy Express routers as a strangler fallback (`app.use(legacyRouter)`), while new features can be written directly in NestJS.

### Step 3: AI-Assisted Business Logic Porting (Optional, Uses Your AI Key)

When you want NewLeaf to rewrite the legacy Express route/controller handlers inside each scaffolded module into **native NestJS `@Injectable()` services + `class-validator` DTOs** (and uncomment the NestJS controller routes so they replace the Express fallback):

```bash
# Set any supported AI key (auto-detected)
export GEMINI_API_KEY="your-key"       # or GOOGLE_API_KEY
# OR: export ANTHROPIC_API_KEY="your-key"
# OR: export OPENAI_API_KEY="your-key"
# OR: export OPENROUTER_API_KEY="your-key"
# OR: export GROQ_API_KEY="your-key"

# Preview or port one module, or port all modules with live progress & token usage
npx @kalpesh05/newleaf@latest port --list
npx @kalpesh05/newleaf@latest port --module auth --dry-run
npx @kalpesh05/newleaf@latest port --all
```

If you skip Step 3 (no AI key), nothing breaks — all endpoints keep running via the NestJS strangler fallback, and you can port modules later either with `newleaf port` or manually.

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
- **Next.js / Express / NestJS / Node.js:** `next-13-to-14`, `next-14-to-15`, `next-15-to-16`, `express-4-to-5`, `nestjs-8-to-9`, `nestjs-9-to-10`, `nestjs-10-to-11`, `nestjs-11-to-12`, `node-14-to-16`, `node-16-to-18`, `node-18-to-20`, `node-20-to-22`, `node-22-to-24`

---

## Monorepo Packages

- `packages/core` (`newleaf-core`): Core engine (scan, analyze, plan, apply, verify, repair pipeline).
- `packages/cli` (`@kalpesh05/newleaf`): CLI entrypoint (`newleaf`).
- `packages/mcp` (`newleaf-mcp`): MCP server with `analyze`, `scan`, `plan`, `apply_all`, `apply_step`, `verify`, and `report` (`ai-handoff` / `verify-receipt`).
- `packages/action` (`newleaf-action`): GitHub Action wrapper.
- `packs/`: Deterministic migration and upgrade packs.

---

## For AI Agents & Machine-Readable Docs

- Use [`newleaf-mcp`](packages/mcp/README.md) and [packages/mcp/SKILL.md](packages/mcp/SKILL.md) for direct MCP tool integration (`analyze` → `plan` → `apply_all` → `aiHandoff` → `verify`).
- Use `--json` on `analyze`, `scan`, `plan`, `apply`, and `verify` for structured JSON output.
- See [llms.txt](llms.txt) and [docs/llms.txt](docs/llms.txt) for machine-readable documentation indexing.

---

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```
