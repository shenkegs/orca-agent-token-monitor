# Development rules

> English | [中文](CONTRIBUTING.zh-CN.md)

This file holds the development conventions of Agent Token Monitor: the red lines, the panel rules, how to add a feature, and the versioning and release process. New features, bug fixes and releases all follow it.

## 1. The project's red lines (no feature may break them)

1. **Only show numbers the agent confirmed.** A metric without a data source is not drawn, not estimated and not interpolated into a "live curve". The newest data that can actually be measured belongs in the most prominent place (by design that is what the per-step statistics carry).
2. **The data sources are read-only.** `opencode.db` and the pi / omp JSONL files are only ever SELECTed from or opened read-only: no writing, no locking, no vacuum, no change to the mtime semantics.
3. **Pricing uses only the model's own listed price.** Third-party clouds and resellers (OpenRouter, Bedrock, Vertex, Azure, the various plans) stay out of `price-book.ts`; third-party model entries that a platform hangs on its own list are dropped by brand word and fall back to the maker. `src/price-book.ts` is a generated file and is **never edited by hand** — change `scripts/sync-prices.mjs` and run it again.
4. **Keep the capabilities minimal.** Anything that can be solved inside the existing four capabilities (`settings:own`, `storage:own`, `agent:read`, `history:read`) and `trusted-worker` does not get a new permission — every added one makes **all installed users approve the plugin again**.
5. **No networking by default.** Neither the plugin at runtime nor the tests reach the network on their own or in the background; the single exception is the user explicitly clicking **Sync models.dev**, which pulls the official prices on demand. The price book still ships with the plugin as an offline fallback.

## 2. Panel UI rules (the quirks of the HTML frame — do not step on them again)

- Every class name and id carries the `atm-` prefix: the frame also carries Orca's own base stylesheet, and short names (`.title`, `.grid`) collide.
- The page background is explicitly `var(--orca-background)`; the `light` / `dark` class on `<html>` decides the theme.
- **The shell is built once** and the nodes are updated in place when a snapshot arrives; lists are compared by content signature and are not rebuilt when the signature did not change. Rebuilding the whole page with `innerHTML` is forbidden (it loses the scroll position, the CSS animations and the hover state, and looks choppy).
- If a chart is ever added: the x-axis uses a **fixed grid (the sample index)** and not a time span, otherwise every new sample rescales the whole curve horizontally; the peak of the y-axis is eased (a factor of about 0.1) so spikes do not make the axis twitch; between the old and the new value the points are interpolated one by one with `requestAnimationFrame`.
- The native expand behaviour of `<details>` / `<summary>` is unreliable: the `summary` must bind its own click handler that toggles `parent.open`; a dynamic list has to save the `open` state before it is redrawn and restore it afterwards, otherwise every snapshot folds the list the user opened back up.
- The scrollbar has to be written by hand (`::-webkit-scrollbar`: 8px, rounded, transparent track, no buttons) and `color-scheme` has to be set on `html.dark` / `html.light`, otherwise it is a thick white bar in the dark theme.
- While a form is open the live refresh **pauses** (so typing is not interrupted); closing it resumes.
- Optional numeric fields return `null` and not `undefined` (the JSON contract between the panel and the worker).

## 3. Protocol and compatibility

- `src/protocol.ts` is the contract between the panel and the worker: **only additions**, no changes, no removals. Removing a field or changing its meaning is a breaking change (see §5).
- Setting keys are **only added**, never removed and never change their meaning (users' storage and older versions rely on them); the worker ignores unknown keys and falls back to the new defaults.
- Data sources and agent names are matched against the values the source files really contain; a new alias gets a new branch and the old branch stays as it is.

## 4. The standard flow for a new feature

### Adding a new agent

1. Create `src/sources/<agent>.ts` exporting `xxxSessions(): Promise<RawSession[]>` and, optionally, `xxxSteps(session, limit): Promise<StepStat[]>`. The data files are opened read-only and errors are not thrown out — **one failing source may not affect the others**.
2. Add a branch to `collectNative()` and to `stepsFor()` in `src/worker.ts`; the differencing, the focus choice, the stat tiles, the bar chart and the per-model breakdown are inherited automatically.
3. Add fixture tests to `src/sources/sources.test.ts` (follow the opencode / pi / omp examples): a missing path, a half-written file and a broken JSON all need assertions.
4. Update the "Data sources" table and the file layout in both READMEs; add a CHANGELOG entry in both languages.

### Adding a setting

1. Add an entry to `contributes.settings` in `orca-plugin.json`; the `default` has to be sensible (the plugin must work when nobody touches it).
2. The worker reads the value, both READMEs' settings tables get a row, and the default path is tested.
3. If it touches the polling rhythm, make sure the default does not drag the CPU up (see the trade-off written down for `fastPoll`).

### Adding something to the panel

1. **Define the protocol first** (a new snapshot field or a new request), then the worker, then the panel.
2. The logic on the worker side goes into pure functions that can be unit-tested (in the style of `src/stats.ts`); the panel side only renders.
3. A panel change has to satisfy every rule in §2 and follows "do not rebuild what did not change".

### Pricing

- Changing where the prices come from (adding or removing makers) only touches `scripts/sync-prices.mjs` and this document; regenerate `price-book.ts` and note the snapshot date in the CHANGELOG.
- The two shapes of the override JSON (`{"p/m":[in,out,cr,cw]}` and the object notation) are **user data**: they stay backwards compatible and are never changed.

## 5. Versioning (SemVer, while the project is at 0.x)

| Kind of change | Version | Example |
| --- | --- | --- |
| A feature, a new setting, a new data source, a change in what the user sees | minor (0.5 → 0.6) | reading Codex JSONL |
| A bug fix, a wording or style tweak | patch (0.5.0 → 0.5.1) | fixing the empty state |
| A breaking protocol change, a removed setting, a raised `engines.orca` | minor, and the CHANGELOG states "needs Orca X.Y.Z or later" | using a new host API |
| After 1.0: a breaking change | major | — |

- Every release bumps the `version` in `orca-plugin.json` and updates `CHANGELOG.md` **in the same commit** — in both languages.
- A release is a `vX.Y.Z` tag on that commit, pushed. The catalog locks onto "tag → commit → contentHash", so **a push without a new tag never reaches the users**.
- Raising `engines.orca` locks out the users of the older Orca versions: do not raise it unless a new API is really needed, and write it in the CHANGELOG when you do.

## 6. The checklist before a release (run all of it, everything green before tagging)

```powershell
npx --yes --package typescript tsc -p .
orca plugin test .
orca plugin check .
orca plugin validate .
orca plugin shot local.agent-token-monitor --panel monitor --theme dark --out shot.png
```

- Redirect the output of `orca plugin test` to a file before reading it (a PowerShell pipe buffers until the process ends).
- `orca plugin validate .` is the only gate for the Orca catalog; what it means is in §8.
- Manual regression: switch the panel through an opencode, a pi and an omp session; look at the light and the dark theme; open and close the pricing form; import and export once each.

## 7. Commits and documentation

- Commit message: `feat: …` / `fix: …` / `docs: …` / `chore: …`, one sentence about the change the user sees.
- When the behaviour changes, the READMEs (interface / data sources / settings / file layout) and the CHANGELOG are updated **together** — changing only the code is not allowed.
- **The documents are bilingual**: `README.md`, `CONTRIBUTING.md` and `CHANGELOG.md` are the English originals, and each has a Chinese twin (`README.zh-CN.md`, `CONTRIBUTING.zh-CN.md`, `CHANGELOG.zh-CN.md`). **All of them have to change**; changing only one of a pair means nothing changed. The pairs keep the same sections in the same order.
- The plans and design notes under `docs/superpowers/` are **historical records**: they stay in the language they were written in and are not translated.
- Every user-visible change gets an entry in the CHANGELOG, grouped by version into Added / Changed / Fixed / Known limitations; a long reason may link to the README instead of repeating it.
- When the number of tests changes, the number in the "Development" section of both READMEs (`orca plugin test`, currently 60) is updated as well.

## 8. The manifest and the catalog's limits (the hard gate for the Orca catalog)

- How to publish: **a public GitHub repository + the `orca-plugin` topic + a pushed `vX.Y.Z` tag**. After the catalog's **machine check** the version goes into a **human review**: the plugin page shows "Under review. An Orca maintainer is reviewing this version before it is listed" and the version is listed only once that review passes; the versions already listed keep working.
- What gets rejected: manifest format 1, no license, binary files (executables / native modules / archives / symlinks), a publisher that does not match the repository owner, a fork / an archived repository / no tag, a paid feature.
- Hard limits of the repository: ≤ 2,000 files / 50 MiB for the plugin, ≤ 10 MiB per panel entry, ≤ 1 MiB for a single `.ts` / `.tsx` that Orca has to transpile (split the file or bundle it when it is bigger).
- The `id` in `orca-plugin.json` may not start with `orca-` (that is reserved for the official catalog); the `publisher` field stays omitted (`engines.orca` ≥ 1.4.246 is legal, currently 1.4.259).
- **Every** committed file goes into the install's contentHash and is copied to the user: the development artefacts (`.orca/`, `.superpowers/`, `node_modules/`) have to be in `.gitignore`, and so has any new temporary file.
- A new capability or a higher execution profile makes all users approve the plugin again: the release notes have to say so, and the fewer of them the better.

## 9. The plugin page (the Orca catalog page): description and images

The catalog page has only three things: **the `description` in the manifest**, the **`icon` / `cover` / `screenshots`**, and the **README**. So:

- The `description` is two full sentences: **what is measured** (the per-step measured rate, the stat tiles, the cost), **where it is read from** (the agent's own store, no estimates) and **who is covered** (opencode / pi / omp / any agent Orca tracks). Do not write it as a title.
- The images may **only be real captures**: `orca plugin shot local.agent-token-monitor --panel monitor --theme dark|light --out <file>` takes the raw panel (for the light theme, minimise the window first, otherwise Orca does not actually switch the theme). **Drawing a mock-up, splicing data or using an empty panel (0 t/s, no steps) as a screenshot is forbidden.**
- The raw image has the panel's own size (about 400×716 in a narrow sidebar, about 1215×716 when it is wide). When it is composed into the final canvas it may **only be scaled down or kept 1:1** — scaling it up makes it blurry.
- Hard limits (`orca plugin validate .` rejects): icon ≥128×128 and ≤256KB, cover ≥800×500 and ≤1MB, every screenshot ≥1280×800 and ≤1.5MB with all of them together ≤8MB; the `alt` is required and ≤160 characters.
- When the panel's UI changes (a new block, a new layout, a new theme) **the screenshots have to be retaken** — an outdated screenshot on the catalog page is worse than no screenshot.

## Appendix: the commands you need

```powershell
orca plugin dev load .          # load it as a dev plugin (one approval)
orca plugin dev watch .         # reload on change + logs
orca plugin test .              # run every *.test.ts
orca plugin check .             # validate the manifest and the permissions
orca plugin validate .          # the catalog's gate (image sizes and alt texts included)
orca plugin shot local.agent-token-monitor --panel monitor --out shot.png
orca plugin enable local.agent-token-monitor   # when it says "not enabled with current consent"
orca plugin restart local.agent-token-monitor  # run the worker's startup logic again
```
