# @kalpesh05/newleaf

CLI for safe, verified upgrades and framework migrations for JavaScript and TypeScript projects.

## Quickstart: Migrate React SPA → Next.js App Router

Run from your existing React project directory (`--out-dir` creates a new folder so your original repo is untouched):

```bash
# 1. Generate the migration plan
npx --yes --prefer-online @kalpesh05/newleaf@latest plan --target react-to-nextjs

# 2. Apply all migration steps into a new directory (optional: --ts for TypeScript, --safeguard for dev inspector)
npx --yes --prefer-online @kalpesh05/newleaf@latest apply --all --out-dir ../my-app-nextjs --skip-install

# 3. Install, configure .env.local, build, and start
cd ../my-app-nextjs
npm install --legacy-peer-deps
# Fill in any empty keys in .env.local (e.g. API_HOST, ENCRYPTION_KEY)
npx next build
npm start
```

## Quickstart: Migrate Node/Express → TypeScript & NestJS

```bash
# 1. Plan & apply JS -> TS + NestJS (no AI key needed; optional: --nest-version 10 | 11 | 12, default 11)
npx --yes --prefer-online @kalpesh05/newleaf@latest plan --target express-to-nestjs --ts --nest-version 12
npx --yes --prefer-online @kalpesh05/newleaf@latest apply --all --ts --out-dir ../my-app-nest

cd ../my-app-nest
npm run nest:build && npm run nest:test
npm run nest:start
```

- **Without an AI key:** Converts `.js` → `.ts`, scaffolds full NestJS 11 architecture (`ConfigModule`, `DatabaseModule`, `RedisModule`, `AuthGuard`, `ValidationPipe`, domain-split modules), and auto-mounts legacy Express routers so your app runs immediately.
- **With an AI key (`port --all`):** Rewrites legacy Express handlers into native NestJS services & `class-validator` DTOs, verifies with `nest:build` + `nest:test`, and reports live progress + token usage. Supports `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, or `newleaf.config.json`.

```bash
export GEMINI_API_KEY="your-key"
npx @kalpesh05/newleaf@latest port --all
```

## Common Commands

```bash
# Interactive wizard
npx @kalpesh05/newleaf interactive

# Pre-migration readiness audit (writes migration-audit.md)
npx @kalpesh05/newleaf analyze

# Scan dependencies, Node EOL, and advisories
npx @kalpesh05/newleaf scan

# Plan an upgrade (e.g. Node 22 or a migration pack)
npx @kalpesh05/newleaf plan node@22
npx @kalpesh05/newleaf plan --target react-to-nextjs

# Preview changes without modifying disk
npx @kalpesh05/newleaf apply --all --dry-run

# Verify build/typecheck/lint/tests
npx @kalpesh05/newleaf verify
```

## Reports Generated

- `.newleaf/reports/plan.md` — Markdown implementation plan
- `.newleaf/reports/plan.html` — Visual HTML plan report
- `.newleaf/migration-parity.md` & `.newleaf/migration-parity.json` — Post-migration parity & optimization checklist

## For AI Agents & MCP

NewLeaf supports machine-readable JSON output on all core commands and ships an MCP server (`newleaf-mcp`):

```bash
npx @kalpesh05/newleaf --json analyze
npx @kalpesh05/newleaf --json scan
npx @kalpesh05/newleaf --json plan --target react-to-nextjs
npx @kalpesh05/newleaf --json apply --all --out-dir ../my-app-nextjs --skip-install
npx @kalpesh05/newleaf --json verify
```

For full documentation and pack details, see the [NewLeaf repository](https://github.com/kalpesh05/newleaf) and [llms.txt](https://github.com/kalpesh05/newleaf/blob/main/llms.txt).
