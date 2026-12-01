# Manual models.dev price sync — design

## Goal

Keep the bundled first-party price snapshot as an offline fallback, but let the person refresh official list prices from the Pricing area without waiting for a plugin release. Personal overrides remain higher priority than every official snapshot.

## Chosen approach

Add a **Sync models.dev** button to the Pricing configuration area. The panel asks the worker to fetch `https://models.dev/api.json`; the worker applies the same first-party provider/brand filter as the release script, stores the resulting snapshot in the plugin's private `storage:own`, and returns it. The panel immediately reprices the current session with the new official book and shows the snapshot date and model count. A failed fetch or malformed response leaves the previous book active and shows an error.

Rejected alternatives: rewriting `src/price-book.ts` at runtime (installed plugins may not have writable source) and importing models.dev entries as personal overrides (pollutes override precedence and export).

## Shared filtering

Extract the existing release-script filter into `src/models-dev.ts` so the script and runtime cannot drift. The module exposes:

```ts
export interface PriceBookSnapshot {
  version: 1
  source: string
  retrievedAt: string
  models: Record<string, Prices>
  families: Record<string, string>
  bare: Record<string, string>
}

export function buildPriceBook(api: unknown, retrievedAt?: string): PriceBookSnapshot
export function parsePriceBookSnapshot(value: unknown): PriceBookSnapshot | null
export async function fetchPriceBookSnapshot(): Promise<PriceBookSnapshot>
```

`Prices` remains the compact `[input, output, cacheRead, cacheWrite]` tuple from `src/price-book.ts`. The filter keeps only the existing first-party providers, drops resold/other-brand models, computes family and bare-id maps, rounds rates to six decimals, and rejects malformed/non-finite data.

## Storage and protocol

- Storage key: `prices.official.v1`.
- New request: `prices.sync` → `{ snapshot: PriceBookSnapshot; count: number; persisted: boolean }`.
- The worker writes the snapshot before returning when storage succeeds. If storage fails, it still returns the fresh snapshot for the current panel session and reports `persisted:false`.
- The panel loads `prices.official.v1` on startup, validates it, and otherwise uses the bundled `PRICE_BOOK` / `PRICE_FAMILIES` / `PRICE_BARE` snapshot.

## Pricing behavior

`resolvePrice`, `apiValue`, `searchPrices`, and `searchFamilies` gain an optional official book argument defaulting to the bundled snapshot. Resolution order stays: personal override → exact official model → bare-id official model → family → none. The panel passes its active snapshot to every pricing call, so API values, model rows, and official-price search all update together.

## UI

In the expanded Pricing form, show a sync row with:

- current official snapshot date and model count;
- **Sync models.dev** button;
- transient status/error text.

While syncing, disable the button and show `Syncing…`. On success, show `Synced N models from models.dev (YYYY-MM-DD).` On failure, keep the old snapshot and show a concise error. Personal override import/export is unchanged.

## Compatibility and safety

- No new capability: `storage:own` is already declared.
- No runtime network activity until the person presses the button.
- Missing/old/corrupt stored snapshots fall back to the bundled book.
- The release script remains `node scripts/sync-prices.mjs` and writes the same generated `src/price-book.ts` format, now using the shared filter.
