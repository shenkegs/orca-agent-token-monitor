# Manual models.dev price sync implementation plan

**Goal:** Add a Pricing-area button that refreshes the official first-party models.dev snapshot through the worker, caches it in plugin storage, reprices immediately, and keeps personal overrides authoritative.

**Architecture:** Extract the release script's provider/brand filter into `src/models-dev.ts`; add a `prices.sync` worker request; let pricing functions accept an optional official book; load/sync the cached book from the HTML panel.

**Stack:** TypeScript, Orca worker/frame APIs, existing `orca/testing` test runner.

## Scope

- In: shared models.dev filtering, snapshot validation/storage, worker request, dynamic pricing book, Pricing UI button/status, docs.
- Out: automatic background sync, rewriting source files at runtime, changing override precedence, new capabilities.

## Design

`docs/superpowers/specs/2026-12-02-manual-models-dev-sync-design.md`

---

### Task 1: Shared models.dev snapshot builder and tests

**Files:**
- Create: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/models-dev.ts`
- Create: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/models-dev.test.ts`

**Interfaces:**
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

- [ ] Write tests for first-party filtering, other-brand/reseller rejection, finite rates, family/bare maps, snapshot round-trip validation, and malformed snapshot rejection.
- [ ] Run `orca plugin test .` and confirm the new tests fail because the module is missing.
- [ ] Implement `src/models-dev.ts` by moving the existing script filter into pure functions.
- [ ] Run the source tests and confirm green.

### Task 2: Dynamic official book in pricing functions

**Files:**
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/pricing.ts`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/pricing.test.ts`

**Interfaces:**
```ts
export interface PriceBook {
  models: Record<string, Prices>
  families: Record<string, string>
  bare: Record<string, string>
}
export const BUNDLED_PRICE_BOOK: PriceBook
resolvePrice(model, overrides?, book?)
apiValue(usages, overrides?, book?)
searchPrices(query, limit?, book?)
searchFamilies(query, limit?, book?)
```

- [ ] Add a regression proving a supplied official book changes exact/bare/family resolution and search while personal overrides still win.
- [ ] Run tests and confirm RED.
- [ ] Add optional book parameters defaulting to the bundled snapshot; update all pricing lookups to use the supplied book.
- [ ] Run pricing tests and confirm green.

### Task 3: Worker `prices.sync` request and storage

**Files:**
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/protocol.ts`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/worker.ts`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/worker.test.ts` if harness supports request calls; otherwise cover the shared fetch/storage helper directly.

**Interfaces:**
```ts
'prices.sync': {
  output: { snapshot: PriceBookSnapshot; count: number; persisted: boolean }
}
```

- [ ] Add a test for the sync helper using an injected fetch and storage double: success persists and returns count; fetch failure does not overwrite prior state; storage failure still returns fresh snapshot with `persisted:false`.
- [ ] Run tests and confirm RED.
- [ ] Add `PRICE_SNAPSHOT_KEY = 'prices.official.v1'` and worker handler that fetches, validates, stores, and returns the snapshot.
- [ ] Run tests/typecheck and confirm green.

### Task 4: Panel sync button, cached snapshot, and immediate repricing

**Files:**
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/panel.ts`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/src/panel-steps.test.ts` only if a shared panel helper is extracted; otherwise add a small `src/panel-pricing.test.ts` for pure status/format helpers.

**Behavior:**
- Load and validate `prices.official.v1` on startup; fall back to bundled book.
- Pass the active book to every `apiValue` / `searchPrices` call.
- Show current snapshot date/count and a `Sync models.dev` button in the Pricing form.
- Disable while syncing; success updates book, date/count, totals/model values/search; failure preserves old book and shows error.
- Keep override storage/import/export unchanged.

- [ ] Add pure helper tests for sync status text and snapshot summary formatting.
- [ ] Run tests and confirm RED.
- [ ] Implement panel state, storage load, request wiring, and UI updates.
- [ ] Run panel/source tests and confirm green.

### Task 5: Release script uses shared filter; docs and validation

**Files:**
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/scripts/sync-prices.mjs`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/README.md`
- Modify: `P:/My_Workspace/orca_plugin/agent-token-monitor/CHANGELOG.md`

- [ ] Refactor `scripts/sync-prices.mjs` to import the shared builder (or a small JS bridge) and preserve generated `src/price-book.ts` output.
- [ ] Run `node scripts/sync-prices.mjs` and confirm it regenerates the same shape without unrelated churn.
- [ ] Document the manual sync button, cache key/fallback, and override precedence; update test counts.
- [ ] Run full verification: `npx --yes --package typescript tsc -p .`, `orca plugin test .`, `orca plugin check .`, `orca plugin validate .`, `git diff --check`.
- [ ] Reload the development plugin and manually verify: open Pricing, sync, see date/count update, API value recompute, override still wins, failed network keeps previous prices.

## Completion criteria

- Pricing area has a working manual sync button.
- Worker fetches only on demand and stores the validated first-party snapshot in `storage:own`.
- Panel uses cached snapshot immediately on later opens and falls back to bundled prices when absent/corrupt.
- Personal overrides still win; import/export unchanged.
- Release-time sync and runtime sync use the same filtering rules.
- All tests, typecheck, plugin checks, and manual runtime verification pass.
