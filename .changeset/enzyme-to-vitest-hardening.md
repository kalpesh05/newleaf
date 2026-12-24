---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Harden `enzyme-to-vitest` migration pack: remove Enzyme adapter imports and `Enzyme.configure()`, rewrite `@jest/globals` to `vitest` and `jest.requireActual` to `vi.importActual`, convert `.find('[data-testid=...]')` / `.find(...)` / `.text()` / `.html()` / `.debug()` to React Testing Library equivalents, update `package.json` dependencies and `test` script, and scaffold `vitest.config.*` with `jsdom` and `setupTests` detection.
