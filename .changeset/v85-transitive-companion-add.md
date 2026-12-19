---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Ensure migration pack `companions` (e.g. `rxjs@^7.8.1` for `express-to-nestjs`) are added to `package.json` (`action: "add"`) even when an older version was already present as a transitive dependency in the lockfile.
