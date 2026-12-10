# NewLeaf (working name)

Safe, verified upgrades and migrations for legacy JavaScript and TypeScript projects.

> **Status:** Milestone M0 scaffold complete. `scan`, `plan`, `apply`, and pack runners are upcoming in M1–M4.

## Packages

- `packages/core` (`newleaf-core`): Core engine (types, config, logger, command runner, and scan/plan/apply/verify/repair pipeline).
- `packages/cli` (`@kalpesh05/newleaf`): Thin CLI over `newleaf-core`.
- `packages/mcp` (`newleaf-mcp`): MCP server.
- `packages/action` (`newleaf-action`): GitHub Action wrapper.
- `packs/`: Community upgrade & migration packs.
- `fixtures/`: Sample projects for integration testing.

## Quickstart

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan node@22
npx @kalpesh05/newleaf apply --step s1 --dry-run
```

## Development

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```
