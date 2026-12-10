# Quickstart

NewLeaf helps you safely audit, plan, and apply upgrades and migrations in JavaScript and TypeScript projects.

## 1. Scan & Audit

```bash
npx @kalpesh05/newleaf scan --format md
npx @kalpeshbhad/newleaf scan --badge newleaf-badge.svg
```

`scan` is strictly read-only. It inspects your lockfile, Node version declarations, OSV advisories, end-of-life status, and supply-chain signals, and suggests valid upgrade and migration paths.

## 2. Plan

```bash
npx @kalpeshbhad/newleaf plan node@22
npx @kalpeshbhad/newleaf plan --all
npx @kalpeshbhad/newleaf plan --suggest
```

## 3. Apply & Verify

```bash
npx @kalpeshbhad/newleaf apply --step s1 --dry-run
npx @kalpeshbhad/newleaf apply --step s1
npx @kalpeshbhad/newleaf status
npx @kalpeshbhad/newleaf rollback --step s1
```
