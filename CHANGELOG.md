# Changelog

> English | [中文](CHANGELOG.zh-CN.md)

All notable changes to Agent Token Monitor are recorded here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow [Semantic Versioning](https://semver.org/lang/en/).

## [0.8.0] - 2026-12-02

### Added

- **The hovered step lights up**: hovering a bar in the step chart now pops it out of the baseline (it grows, takes the panel's foreground colour and gets a column of light behind it) at the same moment its tip appears. The highlight follows the pointer along the bars and is handed over to the right bar when the chart is rebuilt by a new step.
- **A bigger hover target**: every step owns its whole column in the chart, not just the thin bar, so the details are easier to reach.

### Changed

- The hover highlight uses the **neutral foreground colour**, not the rate tier's colour: the tier colour means "the rate tier" and marks the newest step, so the pointer must not be mistaken for it. The newest bar keeps its tier colour even while the pointer rests on it.

## [0.7.2] - 2026-12-02

### Changed

- **Every document is bilingual now**: `README.md`, `CONTRIBUTING.md` and `CHANGELOG.md` are the English originals, and each has a Chinese twin (`README.zh-CN.md`, `CONTRIBUTING.zh-CN.md`, `CHANGELOG.zh-CN.md`). Each pair links to the other at the top and keeps the same sections in the same order.

## [0.7.1] - 2026-12-02

### Changed

- **Bilingual README**: `README.md` is now the English document (the catalog page's "Read the README" points at it) and the Chinese one moved to `README.zh-CN.md`. The two link to each other and their sections match one for one.
- **Corrected the publishing note**: a new version passes the catalog's machine check and then still has to **wait for an Orca maintainer's review**; until that happens the plugin page shows "Under review", while the versions already listed keep working. CONTRIBUTING §8 used to claim the listing was automatic and un-reviewed.

## [0.7.0] - 2026-12-01

### Added

- **Images for the plugin page**: the manifest gained an `icon` (256×256), a `cover` (1600×1000) and five `screenshots` (1280×800), so the Orca plugin page no longer shows a single thin sentence and a generic placeholder. The cover and the screenshots are **real captures** from Orca: a live session, the per-step rates, the per-model breakdown, the pricing configuration and the light theme.
- **An images folder in the repository**: `assets/` holds the icon, the cover and the five screenshots; the README now leads with the cover and the screenshots, and `shot.png` is a real capture of the panel.
- **A rewritten plugin page description**: the manifest's `description` is now two full sentences (what is measured, where the numbers come from, how they are priced, which agents are covered); `author`, `repository` and `homepage` were added as well.
- **Per-step hover details**: hovering any bar in the step chart opens a tip with that step in full — time, measured rate, in·out·think·cache tokens, duration and model. The tip is rendered from the fields the agent reported itself; nothing is estimated.

### Changed

- **The step list keeps four rows**: the headline at the top of the panel *is* the newest step (rate + duration + the token counts), so the list below it no longer repeats it and shows only **the four steps before it**. The newest bar in the chart wears the headline's rate colour, so the step the headline refers to is easy to spot.
- The screenshot sizes are now fixed: icon ≥128×128, cover ≥800×500, screenshots ≥1280×800, all screenshots together ≤8MB and each ≤1.5MB — these are the catalog's hard limits, so `orca plugin validate .` has to stay green after every image change.

## [0.6.0] - 2026-12-01

### Added

- **Manual sync of the official prices**: the Pricing configuration gained a **Sync models.dev** button that reaches the network only when it is clicked, pulling the latest first-party list prices from models.dev. On success it immediately updates the snapshot date, the model count, the API value, the per-model breakdown and the official price search; on failure it keeps the current book and shows the error.
- **A runtime cache for the official prices**: the result of a manual sync is stored under `prices.official.v1` in `storage:own` and reused on the next open; when the cache is missing or corrupt the plugin falls back to the committed `src/price-book.ts`. Personal overrides still win over the official prices, importing and exporting behave as before, and the release script and the runtime sync share the same first-party filter.

### Fixed

- **A race between the cached and the synced official prices**: loading the cache now refreshes the snapshot date, the model count, the session stats, the per-model breakdown and the search in one go; when a manual sync finishes first, a late cache cannot overwrite the new prices.
- **Validation of the official price data**: an empty book, an invalid date, negative rates and non-numeric rates are rejected, so a successful sync can no longer be undone by a restart that falls back to the built-in prices.
- **Pricing overrides refresh immediately**: after saving or deleting one of your own rates, the session stats and the per-model breakdown are recomputed with the new rate instead of waiting for the next snapshot or for the pricing form to be closed.
- **Merging Orca and native sessions**: the plugin reads the current Orca profile's `agent-session-domain.db` (read-only) and maps the session ids Orca assigns to pi, omp and opencode2 onto the agents' native ids. The panel, the manual selection and resume keep using the Host API's session id while the native usage, models, costs and steps merge correctly, so a session no longer shows up twice and the focus no longer lands on a lagging Host row; the current pane, the manual pin and the recent history all use the same mapping.
- **Recognising omp status events**: when `agent.status.changed` returns an Orca session id it is normalised to the agent's native id first, so the automatic focus can follow an omp pane; a newer status event is never overwritten by an old snapshot or an out-of-order event.
- **Recognising the current Pi pane**: `agents.list` and the status events may return a Pi transcript path; it is now normalised to the filename UUID, and the focus and the pane state match the Host session id and the `nativeSessionId` at the same time, so the current Pi session is no longer taken over by an old omp pane.
- **Looking up older Pi sessions**: the `extraIds` of `piSessions` now match the UUID at the end of the JSONL filename, so a session that Orca names but that is not among the 40 most recent files is still read.
- **The speed for Pi**: without a measured per-step rate the headline and the status bar use the live estimated speed instead of showing 0; pi and omp hold the last measured rate across the gap between two writes and only drop to zero when no new token arrives inside the speed window.
- **Completeness of the steps**: pi, opencode and omp return all of their steps by default, for the totals and the rate chart; the panel's list went back to the most recent 8 steps while the chart keeps the last 40. Pi's reasoning is split out of the output and shown as its own THINK count, and Pi's per-step rate uses the agent's reported `durationMs` and the full generated token count.

### Changed

- New `orcaSessionDbPath` setting (defaults to the current Orca profile); it falls back safely when the database is missing, Orca is too old or the record is malformed.
- Refreshed the models.dev first-party snapshot (219 models / 20 makers) and added `stepfun/step-5`, so `stepfun-cn/step-5` also hits an official price by its bare model id; the release script and the runtime's manual sync share one filter.
- **Session details**: the session stats changed from "Session totals" to a compact matrix of four columns and two rows, the labels are abbreviated to `IN / OUT / THINK / CACHE / TOTAL / TTFT / API / BILLED`, and the secondary notes are merged into one line; a narrow sidebar falls back to two columns.

## [0.5.0] - 2026-12-01

The first public release.

### Added

- **A panel for the current session** (HTML, in the sidebar): a large t/s headline (the measured rate of the last completed step), a per-step rate bar chart plus the most recent 8 steps (time / rate / in·out tokens / duration), In / Out / Think / Cache / TTFT / Cost tiles, and a per-model breakdown that opens when more than one model is involved.
- **Three native data sources**: opencode (`~/.local/share/opencode/opencode.db`, aggregated live from the `session_message` rows, about 2–6ms per poll), pi (`~/.pi/agent/sessions/**/*.jsonl`) and omp (`~/.omp/agent/sessions/**/*.jsonl`, read incrementally by the UUID in the filename; the lagging `stats.db` is not used). Every other agent (Claude Code, Codex, Gemini, …) goes through the Orca Host API and the local session history.
- **Focus selection**: `agents.list` (the focused workspace) and the `agent.status.changed` event are combined by timestamp and the most recently active session becomes the subject of the panel; the new `monitor.select` protocol pins a session by hand (`pinnedSessionId`), which overrides the automatic choice, and "Auto" hands it back.
- **A status bar item**: it shows the focused agent and the live rate (e.g. `OpenCode 142 t/s`), and the worker starts as soon as the plugin is enabled.
- **Pricing**: an offline, built-in snapshot of the models.dev first-party list prices (221 models / 20 makers / 25KB, no network at runtime); in the panel you can search the official prices, enter the four rates by hand, keep a table of overrides and import / export them as JSON. The overrides live in `storage:own`; the official book is read-only and never changes.
- **10 settings**: the polling interval, Fast sampling (250ms), the speed window, the maximum number of sessions, the idle removal delay, whether idle sessions are shown, the status bar switch and custom paths for the three data sources.
- **A tool**: `scripts/sync-prices.mjs` regenerates `src/price-book.ts` from models.dev (a generated file, do not edit it by hand).

### Known limitations

- **No live curve**: an agent's store only writes tokens when a step completes, and a plugin inside Orca cannot reach opencode's event stream (ACP over stdio), so anything drawn between steps could only be an estimate. The panel shows only the confirmed numbers the agent reported itself — the reason is in the README's "Why there is no live curve".
- For pi messages without timing information, the TTFT and the per-step duration show `—`.
- omp only counts the assistant messages; the tool results and the background model_usage metering are left out.

### Upgrade notes

- 0.5.0 was the first published version, so there is nothing to upgrade from.
