# React CSR to SSR

1. Ensure React is at 18+ (`hydrateRoot`, `renderToPipeableStream`).
2. Guard all `window`, `document`, and `localStorage` calls so server rendering succeeds.
3. Verify hydration without mismatch warnings.
