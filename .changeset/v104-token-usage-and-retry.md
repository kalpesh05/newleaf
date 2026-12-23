---
"newleaf-core": patch
"@kalpesh05/newleaf": patch
---

Track and display AI token usage (`provider`, `inputTokens`, `outputTokens`, `totalTokens`) per module and across `newleaf port --all`, and add automatic exponential backoff retries on transient HTTP 429/503/529 provider responses.
