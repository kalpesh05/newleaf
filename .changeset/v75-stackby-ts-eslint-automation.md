---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Automate additional Stackby-derived TypeScript and ESLint fixes in `react-to-nextjs`:
- Pin `overrides["@types/react"]` in `package.json` under `--ts` to prevent nested `@types/react` conflicts (`TS2786`).
- Augment `src/types/global.d.ts` with legacy DOM/Date/HTMLAttributes/moment-duration-format types.
- Normalize SVG attributes, boolean/numeric JSX props, valueless `style`/`title`/`placeholder`/etc., and unescaped JSX text entities (`react/no-unescaped-entities`).
- Annotate untyped `useState([]/{}/null)`, empty `{}`/`[]` variable declarations, `new Promise<any | void>` + `resolve(undefined)`, `window.location.href`, duplicate object keys (`TS1117`), `UNSAFE_componentWillReceiveProps`, and `semantic-ui-react` `Tab.Pane`.
