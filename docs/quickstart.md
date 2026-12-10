# Quickstart

NewLeaf helps you safely audit, plan, and apply upgrades and migrations in JavaScript and TypeScript projects.

## 1. Scan & Audit

```bash
npx newleaf scan --format md
npx newleaf scan --badge newleaf-badge.svg
```

`scan` is strictly read-only. It inspects your lockfile, Node version declarations, OSV advisories, end-of-life status, and supply-chain signals, and suggests valid upgrade and migration paths.

## 2. Plan

```bash
npx newleaf plan node@22
npx newleaf plan --all
npx newleaf plan --suggest
```

## 3. Apply & Verify

```bash
npx newleaf apply --step s1 --dry-run
npx newleaf apply --step s1
npx newleaf status
npx newleaf rollback --step s1
```
