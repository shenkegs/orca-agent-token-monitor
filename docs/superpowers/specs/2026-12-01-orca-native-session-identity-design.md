# Orca / Native Session Identity Fix Design

**Date:** 2026-12-01  
**Status:** Approved approach A; implementation pending plan execution

## Goal

Make Agent Token Monitor merge Orca's session records with the correct native agent session even when Orca and the agent use different session IDs, and refresh the offline first-party price snapshot so `stepfun-cn/step-5` resolves to StepFun's official `stepfun/step-5` rate.

## Root Cause

Orca's `agent.listSessions` and `agents.list` expose Orca session UUIDs. Native sources expose their own IDs:

- Pi: UUID parsed from the transcript filename.
- omp: UUID parsed from the transcript filename.
- opencode/opencode2: native `ses_...` ID.

The worker currently merges only when `agent + sessionId` is identical. Orca's local `agent-session-domain.db` stores the missing relationship in `agent_session_records.record_json`, under the last `providerHandleChain` entry's `handle.nativeId` / `sessionId` / `threadId`. For Pi, `nativeId` is the transcript path, so the filename UUID must be extracted.

When IDs differ, the same real session appears twice. `pickFocus()` then selects the incomplete Orca row because its session ID is the one present in `agents.list`.

## Approach

Add a read-only Orca identity source and use it during collection and merging.

### New module: `src/sources/orca.ts`

Public interface:

```ts
export interface OrcaSessionIdentity {
  sessionId: string
  agent: string
  nativeId: string
}

export function defaultOrcaSessionDbPath(): string | null

export async function orcaSessionIdentities(
  dbPath: string | null,
  sessionIds: readonly string[]
): Promise<OrcaSessionIdentity[]>
```

Behavior:

- `defaultOrcaSessionDbPath()` uses `ORCA_USER_DATA_PATH/agent-session-domain.db`; returns `null` when the environment variable is absent.
- Open SQLite with `node:sqlite` in read-only mode.
- Query only requested Orca session IDs from `agent_session_records`.
- Read `record_json` directly rather than depending on the generated `adopted_native_id` column, so older Orca schemas remain usable when the table exists.
- Parse the last provider handle and accept `nativeId`, then `sessionId`, then `threadId`.
- Normalize `opencode2` to `opencode`.
- For Pi, extract the UUID from a `.jsonl` path; skip records without a usable native ID.
- Missing database, missing table, unsupported `node:sqlite`, malformed JSON, or query errors return an empty list. The source must never break other sources.

### Worker integration

- Add setting `orcaSessionDbPath` (default empty = `ORCA_USER_DATA_PATH/agent-session-domain.db`).
- After `collectHost()`, load identities for all host history IDs plus listed/pinned IDs so recent non-focused sessions also merge. Use only listed/pinned mappings to expand native-source `extraIds`, avoiding unnecessary history reads.
- Merge native rows into the Orca row when `agent + nativeId` matches an identity.
- Keep the Orca `sessionId` as the canonical panel/focus/resume key.
- Preserve the source ID in optional `nativeSessionId`; opencode step and model-usage reads use `nativeSessionId ?? sessionId`.
- If no identity is available, retain the current exact-ID merge behavior.

### Protocol addition

Add optional `nativeSessionId?: string | null` to `AgentSessionStat`. This is additive and does not change existing fields.

## Pricing Update

Run `node scripts/sync-prices.mjs` to regenerate `src/price-book.ts` from models.dev. The current official snapshot contains:

- `stepfun/step-5`
- input `1.05043`, output `3.00124`, cache read `0.10504`, cache write `0` USD per 1M tokens.

`resolvePrice('stepfun-cn/step-5')` should then resolve through the bare-ID table to `stepfun/step-5`. No reseller or third-party provider entries are added.

## Non-Goals

- No new Orca Host API method.
- No writes to Orca or agent databases.
- No heuristic title/time matching.
- No runtime network access.
- No panel redesign.

## Testing

- Unit-test the Orca identity source with a temporary SQLite database, including Pi path normalization, opencode2 normalization, malformed records, and missing table/database fallback.
- Add a worker regression test where the Orca session ID differs from the Pi native UUID. It must produce one focused row with the Orca ID, native UUID, native title/file/tokens/model usage, and host workspace/branch.
- Add a pricing regression test for `stepfun-cn/step-5` resolving to `stepfun/step-5`.
- Run the full test suite, TypeScript check, manifest check, and validation.

## Risks and Mitigations

- **Orca internal schema changes:** query `record_json` defensively and fail closed to existing exact-ID behavior.
- **Database lock/WAL contention:** read-only connection, small primary-key lookup, errors return no mappings.
- **Pi path format differences:** accept either slash style and require a UUID immediately before `.jsonl`.
- **Canonical ID breaks native step reads:** preserve `nativeSessionId` and use it for opencode step/model reads.
- **Price snapshot becomes stale:** regenerate through the existing script and record the snapshot date/count in docs.

## Success Criteria

- The current Pi session appears once, focused, with accurate native token/model/cost data and Orca workspace/branch metadata.
- omp and opencode2 sessions with different Orca/native IDs merge the same way.
- Missing or unreadable Orca DB does not crash the worker.
- `stepfun-cn/step-5` has an official API value without a manual override.
- All existing and new tests pass.

## Runtime Follow-up (2026-12-01)

Live Host API inspection showed that `agents.list` and `agent.listSessions` do not always use Orca DB IDs: Pi pane entries can use the transcript path while history uses the filename UUID, and omp/opencode2 commonly use native IDs directly. The worker therefore canonicalizes Pi paths to UUIDs and matches focus/pane state against both the Host session id and `nativeSessionId`. The Orca DB mapping remains a fallback for Host API versions that return Orca IDs.
