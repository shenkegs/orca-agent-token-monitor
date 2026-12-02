# Agent Token Monitor

> English | [中文](README.zh-CN.md)

![Agent Token Monitor](assets/cover.png)

An Orca plugin that shows the **token speed and usage of the session you are in** — opencode, pi, omp, Claude Code, or any agent Orca tracks, in one panel. The interface follows the token meter of [openchamber-token-meter](https://github.com/shenkegs/openchamber-token-meter): a large t/s headline, **per-step statistics** (a rate bar chart plus step rows), IN/OUT/THINK/CACHE/TTFT/API/BILLED tiles, a per-model breakdown, and pricing you can configure.

> The panel only shows **confirmed numbers** — the ones the agent reported itself. There is no live curve: an agent's store only writes tokens when a step completes, and the plugin cannot reach the streaming data, so a curve could only ever be an estimate (see [Why there is no live curve](#why-there-is-no-live-curve)).

## Screenshots

![Live session](assets/screenshot-live.png)

| Per-step rates | Per-model breakdown |
| --- | --- |
| ![Per-step rates](assets/screenshot-steps.png) | ![Per-model breakdown](assets/screenshot-models.png) |

| Pricing configuration | Light theme |
| --- | --- |
| ![Pricing configuration](assets/screenshot-pricing.png) | ![Light theme](assets/screenshot-light.png) |

> These are real captures from Orca (`orca plugin shot`), not mock-ups: the numbers come from sessions that were running at the time.

## What the panel looks like

```
┌──────────────────────────────────────────────┐
│ OPENCODE · minimax-cn/MiniMax-M3.1-Flash  ●  │ ← agent + model + status dot (breathing halo)
│                                              │
│ 7.35  t/s                        ← headline   │
│ Orca plugin docs                              │
│ last completed step · 7.35 t/s · 5.4s ·      │ ← the newest step, in full
│ in 443 · out 247 · think 31 · cache 128k     │
│                                              │
│ Steps                   381 · avg 39.4 t/s    │ ← the four newest steps
│ ▂▃▅▂▇▃▁▄▆▂▃▅▇▂▁▃▅  ← rate bar per step      │   (the newest bar wears the headline's colour)
│ 19:29:10  39.7 t/s  in 443 · out 247 · 6.2s  │   hover a bar for that step's details
│ 19:28:59  40.8 t/s  in 295 · out 273 · 6.7s  │
│ ──────────────────────────────────────────── │
│ Session details                              │
│ IN 1.65M   OUT 229k   THINK 174k   CACHE 132.77M │
│ TOTAL 134.82M   TTFT 6.7s   API ≥$2.82   BILLED $2.82 │
│ cache hit 99% · 280 msgs · billed recorded    │
│ ──────────────────────────────────────────── │
│ ▸ 3 models                     ← per-model   │
│ Pricing        models.dev 2026-11-30          │ ← official list prices
│ API value ≥ $2.82        billed $2.82         │
│ [Configure prices]                            │
│ ──────────────────────────────────────────── │
│ ▸ All agents (2)               ← other sessions │
└──────────────────────────────────────────────┘
```

- **The headline is the newest step**: it shows the **measured rate of the last completed step** (tokens ÷ streaming duration) and spells that step out underneath — rate · duration · in·out·think·cache tokens. When no step has a rate yet, it falls back to a live estimate derived from token deltas.
- **Steps sit at the top**: a rate bar chart of the last 40 steps plus the **four newest steps** (time / measured rate / in·out·think·cache tokens / duration). The tokens and the durations are the agent's own fields; the rate is the full generated token count divided by the duration.
  - The list **leaves out the newest step** — it is already in the headline above, repeating it adds nothing.
  - The **newest bar is marked in the headline's rate colour** (green = steady, blue = fast, gold = blazing, …), so the step the headline refers to is easy to find.
  - **Hover any bar** for that step in full: time, measured rate, in·out·think·cache tokens, duration and model. The hovered bar **pops out of the baseline** and lights up while its tip is open, and every step owns a whole column, so the pointer does not have to hit the thin bar.
- **Focus** (`focusSource`): the panel always follows **the session you are currently in**. Orca has no API for "which pane is focused", so the plugin combines the two signals it can get: `agents.list` (which returns the agents of the **focused workspace** only, newest activity first) narrows the scope, and the `agent.status.changed` event marks the pane that was just touched. The two are merged by timestamp and the most recently active one wins — a session that is still working in another workspace cannot take the panel away from the one you just switched to.
  - Switching workspace: the members of `agents.list` change, the panel follows, and a pane in the old workspace stops holding on.
  - A session named by `agents.list` is **queried by id separately** (`opencodeSessions(db, extraIds)` and friends), even if it is older than "the 40 most recent sessions" — otherwise an old session would be cut off by the LIMIT.
  - The Orca Host API may return an agent's native id, and Pi's `agents.list` may return a transcript path; the worker normalises a Pi path to its filename UUID. If the Host API returns an Orca id, the worker reads the read-only mapping from the current Orca profile's `agent-session-domain.db`. The extra query, the merge and the focus choice all match on the session id **and** the `nativeSessionId`.
- **Manual choice**: the session dropdown under the header picks which session the panel shows (it lists all of them, like `OpenCode · current work`). Once picked, that session stays the subject of the panel and **overrides Orca's automatic choice**; "Auto" hands it back.
  - The protocol grew a `monitor.select` request: `{ sessionId: string | null }`; the worker remembers it as `pinnedSessionId`.
  - A manually picked session is also queried by id and **is not filtered out when idle** (otherwise picking it would silently drop it).
- **Status dot**: green while streaming (breathing), orange while blocked or waiting (broken pulse), grey when idle.

## Why there is no live curve

We tried; it cannot be done — not for lack of wanting. An agent's store only writes tokens **when a step completes**:

| Attempt | Result |
| --- | --- |
| opencode v2 `session_part` streaming text | while a message is in flight only tool parts exist; the text is written when it completes |
| opencode's `event` table (the event stream) | 0 rows, nothing is flushed to disk |
| `~/.local/share/opencode/storage` live session files | none (v2 uses the DB only) |
| `http://127.0.0.1:28894/api/event` (SSE) | 401, that is a different instance; Orca's opencode2 runs `serve --stdio` (ACP over stdio) |

The reference project (OpenChamber) can draw a curve that updates every 250ms because it is **connected to opencode's event stream** and can count the streaming characters. A plugin inside Orca cannot reach that stream, so anything drawn *between* steps would be an estimate — and a made-up curve is worse than no curve.

So: **the curve is gone, and per-step statistics moved to the top.** The headline carries the measured rate of the last completed step (the newest confirmed number), the bar chart and the step rows give every step's measured rate, duration and tokens, and the session totals, TTFT and cost are the agent's own. Where there is no data source, there is no curve.

## Why an HTML panel

A component panel (`ui: "components"`) only offers semantic components such as Box and Text. An HTML panel can draw the step bar chart in SVG and follows the theme completely. Orca injects the theme as `--orca-*` CSS variables into the frame and puts a `light`/`dark` class on `<html>` (see `src/panel.html`).

> Two things to keep in mind: ① every class name and id is prefixed with `atm-` — the frame also carries Orca's own base stylesheet, and short names (`.title`, `.grid`) collide; ② the page background is explicitly `var(--orca-background)`, otherwise the panel floats on white when it is screenshotted or embedded.

## Why it does not stutter

The panel **builds its shell once** and then updates only the nodes that changed: the DOM is rebuilt only when the subject session changes; the step list and the stat tiles are compared by signature and left alone when the content is unchanged. The first version rebuilt the whole page with `innerHTML` every 1.5s, which threw away the scroll position and the animations and looked choppy — that is gone.

### The fastPoll switch

**Fast sampling** in the settings makes the worker sample every **250ms** instead of the default 750ms, so a new step or a new number shows up within 250ms. The price is reading four times as often: opencode's SQLite aggregation takes 3–6ms per round, and pi/omp only read the bytes that were appended.

## Data sources

```
opencode/opencode2  ~/.local/share/opencode/opencode.db (SQLite)
  session_message(assistant): per-step tokens{input,output,reasoning,cache} + model + time{created,firstToken,streamed,completed}
  session_v2: session title/model/cost; its token columns are only updated when opencode flushes, so it is a fallback for sessions without messages
pi                  ~/.pi/agent/sessions/**/*.jsonl
  every assistant message carries usage{input,output,cacheRead,cacheWrite,cost}, model, timestamp
omp                 ~/.omp/agent/sessions/*/*.jsonl
  the filename UUID is the session id; assistant messages carry usage/cost/model/provider/durationMs
  toolResult and background model_usage are skipped; the lagging stats.db is not read
Orca Host API       session history for every other agent (claude/codex/gemini…) plus workspace/branch/running state
Orca session DB     $ORCA_USER_DATA_PATH/agent-session-domain.db (read-only)
  agent_session_records: Orca session_id → the last nativeId/sessionId/threadId of the providerHandleChain
```

- **How the totals are counted**: opencode's totals are aggregated **live from the message rows** (SQL `json_extract` sums, 2–6ms), so the numbers keep moving during a conversation; the session table's columns are only a fallback for sessions without messages. pi and omp are summed from the `usage` of the assistant messages in the JSONL; omp reads incrementally and re-reads the fixed-width header.
- **Speed**: the difference of each source's native cumulative generated tokens (output+reasoning for opencode/pi, output for omp) inside the `speedWindowMs` window. pi/omp update their `usage` only when a message is written, so the last measured rate is held between two writes and only drops to zero when no new token arrives within `speedWindowMs`; the headline prefers the measured rate of the last completed step and falls back to that live estimate, labelled `live estimate`. pi's per-step rate uses the agent's own `durationMs` and the full generated token count; omp's per-step rate follows OMP itself: `output * 1000 / duration`, without taking TTFT out of the denominator.
- **Per-step**: only the focused session is read for it (opencode message level, pi usage entries, omp assistant messages); when the source has none, the panel says so.
- **Per-model breakdown**: every step carries a model name → the panel offers an "N models" table (steps, share of steps/tokens, cache hit rate, average rate, consumed). It is hidden when there is only one model. omp's bare model ids are completed with their provider.
- **TTFT / cache hit**: opencode uses the message level `firstToken - created`, omp uses the message's `ttft`; pi has no timings and shows —.
- **Cost**: taken from the source's own cost (opencode session column, pi `usage.cost`, omp `usage.cost.total`); without one it is summed per step or shown as —.
- **Merging rules**: the Orca Host API's session id may be an Orca id or an agent's native id, and a Pi pane may return a transcript path. The worker first normalises a Pi path to its filename UUID, then reads the read-only mapping from the Orca session DB when needed and merges the native usage into the Host session row; the panel, the selection and resume use the Host API's session id, while opencode's step and model queries use the retained `nativeSessionId`. The focus and the pane state match on the session id **and** the `nativeSessionId`; when the mapping is unavailable the plugin falls back to merging equal ids, and a session that only one side knows about is shown on its own instead of swallowing the other.
- **Always on**: the manifest declares a status bar item, so the worker starts as soon as the plugin is enabled; the status bar shows "focused agent + rate", e.g. `OpenCode 142 t/s`.

## Pricing: official list prices by default, yours on top

The **Pricing** block at the bottom of the panel:

- **API value**: what this batch of tokens would cost at the official list price (a counterfactual number, not a bill)
- **billed**: what the agent recorded as actually paid (usually $0.0000 on a subscription)
- "Configure prices" opens the configuration form

### The default prices: only the model's own maker

`src/price-book.ts` is a snapshot of the official list prices from models.dev (MIT), generated by `node scripts/sync-prices.mjs` and committed with the plugin as an offline fallback. The release script and the panel's manual sync share the same first-party filter; the runtime never reaches the network on its own — only clicking **Sync models.dev** pulls the latest prices.

**Only the maker's own API prices are included** — OpenAI, Anthropic, Google, Moonshot/Kimi, DeepSeek, Mistral, Zhipu, MiniMax, StepFun, xAI, Meta, Cohere, Alibaba Qwen, ByteDance and 20 makers in total. Third-party clouds and resellers (OpenRouter, Bedrock, Vertex, Azure, the various coding/token plans) are **left out**: they sell other people's models at their own price, and "the price of a token" should be the price its maker publishes. Third-party model entries that a platform hangs on its own list are dropped by brand word as well (`alibaba-cn/deepseek-r1` is not a price you want — it falls back to the maker price of `deepseek/deepseek-r1`).

Current snapshot: **219 models / 20 makers / 26 KB** (the date is shown next to the Pricing block).

### How a price is matched

1. Your own override
2. An exact `provider/model` match in the official book
3. The bare id without the maker prefix (`minimax-cn/MiniMax-M3.1-Flash` → `minimax/MiniMax-M3.1-Flash`)
4. The family name (`claude-sonnet` → the newest model of that family)

When nothing matches, the panel says "no published rate" and the session's API value gets a `≥` prefix (it is a floor, not the full price).

### What you can configure (in the panel)

| Capability | What it does |
| --- | --- |
| Sync official prices | **Sync models.dev** pulls the latest first-party prices on demand; on success it immediately recomputes the API value, the per-model breakdown and the search, and on failure it keeps the current book and shows the error |
| Search official prices | type a model or family name, get the four official rates, click one to fill the form |
| Manual rates | model id + input/output/cache read/cache write (dollars per 1M tokens) |
| Overrides | the list of saved overrides, each one removable |
| Import | paste or pick a JSON file; both shapes are accepted: `{"p/m":[in,out,cr,cw]}` or `{"p/m":{"input":1,…}}` |
| Export | copy your overrides as JSON to the clipboard |

The overrides live in the plugin's own storage (`storage:own`), so they survive sessions and restarts; the official book is never modified by an override.

A successful manual sync also stores the official snapshot in `storage:own` under `prices.official.v1`, so the next open uses it directly; when that cache is missing or corrupt the plugin falls back to the committed `src/price-book.ts`. A failed sync does not wipe the old cache, your personal overrides always win over the official prices, and importing and exporting behave as before.

> While the form is open the panel pauses its live refresh (so typing is not interrupted); closing it resumes.

## File layout

```
orca-plugin.json          manifest: worker + HTML panel + events + status bar + 11 settings
assets/                   images for the plugin page and the README: icon / cover / five real captures
src/worker.ts             polling schedule, merging, speed differencing, focus choice, status bar
src/protocol.ts           panel ↔ worker contract (MonitorSnapshot / StepStat / ModelUsage)
src/panel.html            panel page: themed CSS + the step chart's skeleton
src/panel.ts              panel controller: fetching, in-place updates, pricing config, theme following
src/stats.ts              formatting + rate tiers + per-model grouping, unit-testable
src/speed.ts              speed sampling, hold across write gaps, zero on timeout, unit-testable
src/panel-steps.ts        step chart (newest bar marked, every step its own hoverable column) + the four newest steps + the hover tip, unit-testable
src/pricing.ts            price resolution (official book + overrides) and API value, unit-testable
src/price-book.ts         generated: the models.dev first-party snapshot (do not edit by hand)
scripts/sync-prices.mjs   regenerates the price book: node scripts/sync-prices.mjs
src/sources/types.ts      the shared RawSession / ModelUsage row model + normalizeAgent
src/sources/opencode.ts   opencode.db sessions + the focused session's steps/modelUsage
src/sources/pi.ts         pi JSONL parsing (mtime/size cache) + steps/modelUsage
src/sources/omp.ts        incremental omp JSONL reading + session aggregation/steps/modelUsage
src/sources/orca.ts       read-only Orca session DB, maps Orca ids → native agent ids
src/stats.test.ts         tests for formatting/tiers/model grouping
src/speed.test.ts         tests for speed sampling, the write-gap hold and the timeout
src/panel-steps.test.ts   tests for the step chart and the step list
src/pricing.test.ts       tests for price resolution and the API value
src/sources/sources.test.ts  fixture tests for the Orca mapping and the three agent sources (with steps)
src/node-builtins.d.ts    a minimal declaration of Node's builtins (for tsc)
```

## Settings

| key | default | What it does |
| --- | --- | --- |
| `pollIntervalMs` | 750 | polling interval (500–60000ms; smaller updates faster and costs more CPU) |
| `fastPoll` | false | when on, a fixed 250ms sample (fresher updates, more frequent reads) |
| `speedWindowMs` | 15000 | the window the speed is computed over |
| `maxSessions` | 50 | how many sessions the Host API history is read for |
| `idleAfterMs` | 600000 | how long a session without updates stays in the list (0 = never removed) |
| `showIdle` | true | show idle sessions (anything updated in the last minute is always shown) |
| `showStatusBar` | true | the status bar readout |
| `opencodeDbPath` / `piSessionsDir` / `ompSessionsDir` | empty = the default location | custom data source paths (also used to isolate tests); omp points at the sessions directory |
| `orcaSessionDbPath` | empty = the current Orca profile | a custom path for Orca's `agent-session-domain.db`; read-only, used for the Orca id → native id mapping |

## Development

```powershell
orca plugin dev load .        # load as a dev plugin (one approval)
orca plugin dev watch .       # reload on change + logs
orca plugin test .            # 60 tests in 8 test files (worker, pricing, panel, stats, speed, sources)
orca plugin check .           # validate the manifest and the permissions
npx --yes --package typescript tsc -p .
orca plugin shot local.agent-token-monitor --panel monitor --theme dark --out shot.png
```

> Redirect the output of `orca plugin test` to a file before reading it (a PowerShell pipe buffers until the process ends).
> After changing the plugin source Orca reloads it; if the status bar or a request reports `plugin is not enabled with current consent`,
> run `orca plugin enable local.agent-token-monitor` or `orca plugin restart local.agent-token-monitor`.

## The plugin page images

`icon`, `cover` and `screenshots` in `orca-plugin.json` point at `assets/`:

| File | Size | Content |
| --- | --- | --- |
| `assets/icon.png` | 256×256 | the plugin icon: a meter and its rate bars |
| `assets/cover.png` | 1600×1000 | the plugin page cover: one line of positioning plus a real capture |
| `assets/screenshot-live.png` | 1280×800 | a live session (following the current pane) |
| `assets/screenshot-steps.png` | 1280×800 | the rate bar chart and the four newest steps |
| `assets/screenshot-models.png` | 1280×800 | the per-model breakdown and all agents |
| `assets/screenshot-pricing.png` | 1280×800 | the pricing configuration (official prices / manual rates / import & export) |
| `assets/screenshot-light.png` | 1280×800 | the light theme |

The sizes are a hard requirement of the catalog: icon ≥128×128, cover ≥800×500, screenshots ≥1280×800, all screenshots together ≤8MB and each ≤1.5MB. Run `orca plugin validate .` again after changing an image. Every screenshot is a **real capture** from Orca (`orca plugin shot`), not a mock-up — how to retake them is in [CONTRIBUTING.md](./CONTRIBUTING.md).

## Extending it

**Adding an agent**: create `src/sources/<agent>.ts` and export `xxxSessions(): Promise<RawSession[]>` plus, optionally, `xxxSteps(session, limit): Promise<StepStat[]>`, then add a branch to `collectNative()` and `stepsFor()` in `worker.ts`. Differencing, the focus choice, the stat tiles, the per-step chart and the per-model breakdown are inherited automatically.

**Other directions**: the sub-agent tree (opencode's `session.parent_id`), exporting a snapshot, pricing per time band or per tier.

## Changelog and development rules

- Version changes: [CHANGELOG.md](./CHANGELOG.md) · [中文](./CHANGELOG.zh-CN.md)
- Conventions and the release process: [CONTRIBUTING.md](./CONTRIBUTING.md) · [中文](./CONTRIBUTING.zh-CN.md)
