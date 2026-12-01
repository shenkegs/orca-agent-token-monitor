# Orca / Native Session Identity Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge Orca and native agent sessions by Orca's stored native identity, preserving Orca session IDs for focus/resume, and refresh official pricing so `stepfun-cn/step-5` resolves.

**Architecture:** Add a read-only `src/sources/orca.ts` identity source that reads `ORCA_USER_DATA_PATH/agent-session-domain.db`, then use its mappings in the worker before native collection and during merge. Native rows keep their source ID in `nativeSessionId` while the merged row uses Orca's session ID. Regenerate `src/price-book.ts` through the existing models.dev script.

**Tech Stack:** TypeScript, Node `node:sqlite`, Orca plugin worker/test runtime, models.dev public API snapshot.

**Spec:** `docs/superpowers/specs/2026-12-01-orca-native-session-identity-design.md`

## Global Constraints

- Agent and Orca databases are read-only; never write, lock, vacuum, or change mtime.
- Plugin runtime and tests do not access the network; only the price-sync script fetches models.dev.
- Keep the existing four capabilities; no new permission or execution profile.
- Protocol and settings are additive only; existing fields and keys remain compatible.
- Official prices are first-party only; never hand-edit `src/price-book.ts`.
- Optional JSON values use `null`, not `undefined`.
- Source failures must not prevent other sources from loading.

## Review Focus

- Orca DB/table missing or unreadable: worker retains current exact-ID behavior and still shows host/native rows without crashing.
- Pi `nativeId` is a Windows path with backslashes: UUID extraction yields the same ID as the Pi parser.
- A mapped native session is older than the source's newest-file window: mapped native ID is passed through `extraIds` and loaded.
- Opencode steps/model usage after canonicalizing to Orca ID: reads use `nativeSessionId`, not the Orca UUID.
- Price refresh changes unrelated rates: generated snapshot remains first-party-only and `stepfun-cn/step-5` resolves to `stepfun/step-5`.

---

### Task 1: Orca identity source

**Files:**
- Create: `src/sources/orca.ts`
- Test: `src/sources/sources.test.ts`
- Modify: `src/node-builtins.d.ts` only if the existing `node:sqlite` declaration is insufficient.

**Interfaces:**
- Consumes: `node:fs`, `node:path`, `node:sqlite`, `normalizeAgent` from `src/sources/types.ts`.
- Produces: `OrcaSessionIdentity`, `defaultOrcaSessionDbPath(): string | null`, `orcaSessionIdentities(dbPath: string | null, sessionIds: readonly string[]): Promise<OrcaSessionIdentity[]>`.

- [x] **Step 1: Write failing source tests**

Add tests that create a temporary SQLite DB with `agent_session_records(session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)` and assert:

- Pi record with `providerHandleChain[#-1].handle.nativeId = "C:\\Users\\demo\\.pi\\agent\\sessions\\--P--Work--\\2026-12-01T00-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl"` returns `nativeId = "11111111-1111-4111-8111-111111111111"`.
- `provider: "opencode2"` with native ID `ses_demo` returns `agent: "opencode"`.
- `provider: "omp"` with handle `sessionId` returns that UUID.
- malformed JSON, null/empty handles, and records without a usable native ID are skipped.
- missing DB path and a DB without `agent_session_records` both return `[]`.
- `piSessions(dir, [olderNativeId])` still loads an explicitly requested transcript older than the newest-file window.

- [x] **Step 2: Run the focused test and verify failure**

Run `orca plugin test .` and confirm the new test fails because `./orca` does not exist.

- [x] **Step 3: Implement `src/sources/orca.ts`**

Use a read-only `DatabaseSync`; query requested IDs with placeholders; parse `record_json`; read the last provider handle; normalize agent and Pi native ID; return `[]` on every expected failure.

- [x] **Step 4: Run tests and verify pass**

Run `orca plugin test .`; all source tests pass.

- [x] **Step 5: Commit**

```bash
git add src/sources/orca.ts src/sources/sources.test.ts
git commit -m "feat: read Orca native session identities"
```

### Task 2: Worker merge and focus regression

**Files:**
- Modify: `src/protocol.ts`
- Modify: `src/worker.ts`
- Modify: `src/worker.test.ts`
- Modify: `orca-plugin.json`
- Modify: `README.md`

**Interfaces:**
- Consumes: `OrcaSessionIdentity`, `defaultOrcaSessionDbPath`, `orcaSessionIdentities` from Task 1.
- Produces: `AgentSessionStat.nativeSessionId?: string | null`; setting `orcaSessionDbPath`.

- [x] **Step 1: Write failing worker regression test**

Create a temporary Pi transcript whose native UUID differs from the Orca session ID. Create a temporary Orca DB mapping the Orca ID to the Pi transcript path. Mock `agent.listSessions` and `agents.list` with the Orca ID. Configure `piSessionsDir` and `orcaSessionDbPath`. Assert:

- `sessionCount === 1`.
- `focused.sessionId === orcaSessionId`.
- `focused.nativeSessionId === nativeSessionId`.
- `focused.title`, `focused.file`, token totals, and model usage come from the native transcript.
- `focused.workspaceId` and `focused.branch` come from the host row.
- `focusSource === "pane"`.

Add a second worker regression with an opencode fixture whose native `ses_...` ID differs from the Orca UUID. Assert one merged row, focus on the Orca UUID, and non-empty focused steps/model usage read through `nativeSessionId`. Add `orcaSessionDbPath: 'C:/nonexistent/orca.db'` to `NO_SOURCES` so existing tests never read the developer's real Orca database.

- [x] **Step 2: Run the focused test and verify failure**

Run `orca plugin test .`; the new test fails with two sessions or focus selecting the host-only row.

- [x] **Step 3: Implement identity-aware collection and merge**

Add `orcaSessionDbPath` to settings/defaults/manifest. Load identities after host collection for all host history IDs plus listed/pinned IDs; use only listed/pinned mappings to expand `extraIds`. Merge native rows into matching host rows by normalized `agent + nativeId`; set canonical `sessionId` to the Orca ID and preserve `nativeSessionId`. Keep exact-ID fallback when no mapping exists.

- [x] **Step 4: Use native ID for opencode detail reads**

Update `stepsFor()` and `modelUsageFor()` so opencode calls use `row.nativeSessionId ?? row.sessionId`; Pi/omp continue using `row.file`.

- [x] **Step 5: Run worker tests and verify pass**

Run `orca plugin test .`; the new regression and existing worker tests pass.

- [x] **Step 6: Update user-facing documentation**

Update README data-source/merge/settings/file-structure sections and test count. Add `orcaSessionDbPath` to the settings table and explain the Orca ID/native ID merge.

- [x] **Step 7: Commit**

```bash
git add src/protocol.ts src/worker.ts src/worker.test.ts orca-plugin.json README.md
git commit -m "fix: merge Orca sessions by native identity"
```

### Task 3: Refresh official price snapshot

**Files:**
- Modify: `scripts/sync-prices.mjs` only if the current first-party filter needs adjustment.
- Modify: `src/price-book.ts` generated by the script.
- Test: `src/pricing.test.ts`
- Modify: `README.md`
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: existing `resolvePrice(model, overrides)` and generated `PRICE_BOOK` / `PRICE_BARE`.
- Produces: refreshed offline snapshot including `stepfun/step-5`.

- [x] **Step 1: Write failing pricing regression test**

Add a test asserting `resolvePrice('stepfun-cn/step-5')` returns `source: 'official'`, `key: 'stepfun/step-5'`, and non-null rates.

- [x] **Step 2: Run the focused test and verify failure**

Run `orca plugin test .`; the test fails with `source: 'none'` because the committed snapshot lacks `stepfun/step-5`.

- [x] **Step 3: Regenerate the price book**

Run `node scripts/sync-prices.mjs`. Confirm output includes `stepfun/step-5` and no third-party providers.

- [x] **Step 4: Run pricing tests and verify pass**

Run `orca plugin test .`; the new test and existing pricing tests pass.

- [x] **Step 5: Update snapshot documentation and changelog**

Record the new snapshot date/model count in README and add an Unreleased changelog entry for the identity fix and price refresh.

- [x] **Step 6: Commit**

```bash
git add scripts/sync-prices.mjs src/price-book.ts src/pricing.test.ts README.md CHANGELOG.md
git commit -m "chore: refresh official model price snapshot"
```

### Task 4: Full verification

**Files:**
- Verify only; no planned source changes.

**Interfaces:**
- Consumes: all completed tasks.
- Produces: verified branch ready for review/release decision.

- [x] **Step 1: Run TypeScript check**

Run `npx --yes --package typescript tsc -p .`; exit 0 with no diagnostics.

- [x] **Step 2: Run full test suite**

Run `orca plugin test .`; all tests pass.

- [x] **Step 3: Run manifest and package validation**

Run `orca plugin check .` and `orca plugin validate .`; both exit 0.

- [x] **Step 4: Inspect final diff and repository status**

Run `git diff --check`, `git status --short`, and `git diff --stat`; no whitespace errors or unintended files.

- [x] **Step 5: Request independent review**

Use the requesting-code-review workflow and address any concrete findings before completion.
