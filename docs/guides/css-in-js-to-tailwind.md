# CSS-in-JS (styled-components) to Tailwind CSS

> **Status: DRAFT** — This guide was generated from an unverified draft pack (2026-12-11). Review against official sources before applying.

- **Kind:** migration
- **Subject:** `styled-components` (`>=5.0.0 <7.0.0` -> `tailwindcss-4`)

## Run with NewLeaf

```bash
npx @kalpesh05/newleaf scan
npx @kalpesh05/newleaf plan --target css-in-js-to-tailwind
npx @kalpesh05/newleaf apply --step s1
```

## Dependency Updates

- Companion `tailwindcss` (^4.0.0): Tailwind CSS replaces runtime styled-components.

## Known Blockers & Replacements

- **Replace:** `styled-components` -> tailwindcss@^4.0.0 (Runtime CSS-in-JS blocks React Server Components; migrate to Tailwind CSS.)

## Breaking Changes

### styled-components runtime incompatible with Server Components (MEDIUM)

Static styled.<tag> components are converted to Tailwind CSS utility classes; dynamic interpolations are flagged with TODO(migrate).

**Manual steps:**

- Ensure Tailwind CSS is configured in your bundler/PostCSS setup.

Sources: https://tailwindcss.com/docs

## Official Sources

- [Tailwind CSS Documentation](https://tailwindcss.com/docs)
