---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

fix(react-to-nextjs): convert multiline `module.exports = { ... }` object literals (properties + methods) into named ESM exports + default export, and annotate object literal variables with dynamic property assignments as `Record<string, any>`
