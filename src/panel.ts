// The panel: the current session as its subject — its measured per-step rates, the
// In/Out/Think/Cache/TTFT/Cost totals, the session's steps and every other agent.
//
// It is an HTML panel: Orca injects its theme as --orca-* variables and a light/dark class on
// <html>, so the page styles from those and follows the app theme.
//
// What is shown is what the agent itself reported: the per-step rates, the token totals, the
// timings, the cost. There is no live curve — the agent stores only write a step's tokens
// once the step finishes (opencode's streaming text never reaches the store), so a curve
// between the steps would be drawn from an estimate rather than a measurement.
//
// The page is built once and then updated in place: rebuilding it on every poll made the
// lists jump (new markup, lost scroll). What changes on every snapshot is patched in.
import type { OrcaFrameApi } from 'orca/frame'
import { PRICE_BOOK_RETRIEVED } from './price-book'
import { formatCost, formatDuration, formatRate, formatTokens, headlineRate, modelUsage, stepTokens, tierOf } from './stats'
import {
  BUNDLED_PRICE_BOOK,
  apiValue,
  parsePriceBook,
  searchPrices,
  toPriceBook,
  type PriceBook,
  type PriceRates
} from './pricing'
import { PRICE_SNAPSHOT_KEY, parsePriceBookSnapshot, type PriceBookSnapshot } from './models-dev'
import {
  priceBookSummary,
  priceCoverageNote,
  priceSnapshotSummary,
  priceSyncButtonLabel,
  priceSyncErrorText,
  priceSyncResultText
} from './panel-pricing'
import type { AgentSessionStat, AgentSummary, MonitorSnapshot, StepStat } from './protocol'
import { stepsHtml } from './panel-steps'

declare const orca: OrcaFrameApi

const PRICES_KEY = 'prices.v1'

let latest: MonitorSnapshot | null = null
/** The person's own rates; they win over the official book. */
let overrides: Record<string, PriceRates> = {}
/** The active first-party book: a validated stored snapshot, or the bundled fallback. */
let officialBook: PriceBook = BUNDLED_PRICE_BOOK
let officialSnapshot: PriceBookSnapshot | null = null
/** Changes when a fresh snapshot wins, so a late cache read cannot overwrite it. */
let officialRevision = 0
let priceSyncing = false
/** While the price form is open the page stops rebuilding itself, so typing survives. */
let pricesOpen = false
/** The shell that is on screen; it is rebuilt only when the subject changes. */
let shellKey: string | null = null
/** The width the charts were laid out for. */
let chartWidth = 320
/** What the step list showed, so it is only rebuilt when a step lands. */
let stepsSignature = ''
/** What the totals showed, so they are only rebuilt when the numbers change. */
let totalsSignature = ''
/** The models and agents lists, so an open <details> is not closed by every poll. */
let modelsSignature = ''
let agentsSignature = ''
/** The session picker's contents, so it is only rebuilt when the list of sessions changes. */
let pickerSignature = ''

// ---------------------------------------------------------------------------------------
// Formatting

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function displayAgent(agent: string): string {
  const names: Record<string, string> = {
    opencode: 'OpenCode',
    pi: 'pi',
    omp: 'omp',
    'prime-agent': 'prime-agent',
    claude: 'Claude Code',
    'claude-code': 'Claude Code',
    codex: 'Codex',
    gemini: 'Gemini',
    cursor: 'Cursor',
    'cursor-agent': 'Cursor Agent'
  }
  return names[agent.toLowerCase()] ?? agent.charAt(0).toUpperCase() + agent.slice(1)
}

const STATE_LABEL: Record<AgentSessionStat['state'], string> = {
  working: 'streaming',
  blocked: 'blocked',
  waiting: 'waiting',
  done: 'done',
  idle: 'idle'
}

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

// ---------------------------------------------------------------------------------------
// The page

function statCell(label: string, value: string, note?: string | null): string {
  return `<div class="atm-cell">
      <span class="atm-cell-label">${esc(label)}</span>
      <span class="atm-cell-value">${esc(value)}</span>
      ${note ? `<span class="atm-cell-note">${esc(note)}</span>` : ''}
    </div>`
}

function detailCell(label: string, value: string, title: string): string {
  return `<div class="atm-detail-cell" title="${esc(title)}">
      <span class="atm-detail-label">${esc(label)}</span>
      <span class="atm-detail-value">${esc(value)}</span>
    </div>`
}

function totalsHtml(session: AgentSessionStat, steps: readonly StepStat[]): string {
  const input = session.inputTokens ?? 0
  const output = session.outputTokens ?? 0
  const think = session.reasoningTokens ?? 0
  const cacheRead = session.cacheReadTokens ?? 0
  const cacheWrite = session.cacheWriteTokens ?? 0
  const hit = input + cacheRead > 0 ? Math.round((cacheRead / (input + cacheRead)) * 100) : null
  const ttfts = steps.map((step) => step.ttftMs).filter((value): value is number => value !== null && value > 0)
  const ttft = ttfts.length > 0 ? ttfts.reduce((a, b) => a + b, 0) / ttfts.length : null
  const stepCost = steps.reduce((sum, step) => sum + (step.cost ?? 0), 0)
  const billed = session.cost ?? (stepCost > 0 ? stepCost : null)
  // Price the session's whole usage per model when the source knows it, and fall back to
  // the steps we kept when it does not.
  const usage = session.modelUsage ?? []
  const value = apiValue(usage.length > 0 ? usage : steps, overrides, officialBook)
  const notes = [
    hit !== null ? `cache hit ${hit}%` : null,
    cacheWrite > 0 ? `cache write ${formatTokens(cacheWrite)}` : null,
    `${session.messageCount} msgs`,
    value.complete ? null : `${value.missing.length} unpriced`,
    billed === null ? 'billed not reported' : 'billed recorded'
  ].filter((note): note is string => note !== null)
  return `<div class="atm-details-grid">
      ${detailCell('IN', formatTokens(input), 'Input')}
      ${detailCell('OUT', formatTokens(output), 'Output')}
      ${detailCell('THINK', formatTokens(think), 'Thinking')}
      ${detailCell('CACHE', formatTokens(cacheRead), 'Cache read')}
      ${detailCell('TOTAL', formatTokens(session.totalTokens), 'Consumed')}
      ${detailCell('TTFT', formatDuration(ttft), 'TTFT average')}
      ${detailCell('API', `${value.complete ? '' : '≥ '}${formatCost(value.value)}`, 'API value')}
      ${detailCell('BILLED', billed === null ? '—' : formatCost(billed), 'Billed')}
    </div>
    <div class="atm-details-note">${esc(notes.join(' · '))}</div>`
}

function modelsHtml(session: AgentSessionStat, steps: readonly StepStat[]): string {
  const usage = session.modelUsage ?? []
  if (usage.length < 2) {
    return ''
  }
  const rows = modelUsage(
    usage.map((entry) => {
      const rated = steps
        .filter((step) => (step.model ?? 'unknown') === entry.model)
        .map((step) => step.rate)
        .filter((rate): rate is number => rate !== null && rate > 0)
      return {
        ...entry,
        rate: rated.length > 0 ? rated.reduce((sum, rate) => sum + rate, 0) / rated.length : null
      }
    })
  )
  const body = rows
    .map((row) => {
      const hit = row.cacheHit === null ? '—' : `${row.cacheHit}%`
      const avg = row.avgRate === null ? '—' : `${formatRate(row.avgRate)} t/s`
      const value = apiValue(
        usage.filter((entry) => entry.model === row.model),
        overrides,
        officialBook
      )
      return `<tr>
          <td title="${esc(row.model)}">${esc(row.model)}</td>
          <td>${row.steps}</td>
          <td>${row.stepShare}% / ${row.tokenShare}%</td>
          <td>${hit}</td>
          <td>${avg}</td>
          <td>${formatTokens(row.consumed)}</td>
          <td>${value.complete ? '' : '≥ '}${formatCost(value.value)}</td>
        </tr>`
    })
    .join('')
  return `<details class="atm-models">
      <summary>${rows.length} models</summary>
      <table class="atm-model-table">
        <thead><tr><th>Model</th><th>Steps</th><th>Share</th><th>Cache</th><th>Avg</th><th>Used</th><th>Value</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </details>`
}

function agentRowsHtml(agents: readonly AgentSummary[]): string {
  return agents
    .map((group) => {
      const busy = group.workingCount > 0
      return `<div class="atm-agent-row">
          <span class="atm-agent-name">
            <span class="atm-agent-pill" data-busy="${busy}">${esc(displayAgent(group.agent))}</span>
            <span>${group.workingCount}/${group.sessions.length} working</span>
          </span>
          <span>${group.speed > 0 ? `${formatRate(group.speed)} t/s` : 'idle'} · ${formatTokens(group.totalTokens)}</span>
        </div>`
    })
    .join('')
}

function agentsHtml(agents: readonly AgentSummary[]): string {
  if (agents.length === 0) {
    return ''
  }
  return `<details class="atm-agents">
      <summary>All agents (${agents.length})</summary>
      ${agentRowsHtml(agents)}
    </details>`
}

function overridesHtml(): string {
  const rows = Object.entries(overrides)
    .map(
      ([id, rates]) => `<div class="atm-override-row">
          <span class="atm-override-id" title="${esc(id)}">${esc(id)}</span>
          <span class="atm-override-rates">${rates.input} / ${rates.output} / ${rates.cacheRead} / ${rates.cacheWrite}
            <button class="atm-refresh" data-remove="${esc(id)}" type="button">Remove</button></span>
        </div>`
    )
    .join('')
  return rows === '' ? '<div class="atm-note">None yet.</div>' : rows
}

/** The price configuration: the official book, and the person's own rates on top of it. */
function pricesFormHtml(): string {
  return `<div class="atm-price-form">
      <div class="atm-field">
        <label>Official prices</label>
        <div class="atm-note" id="atm-official-summary">${esc(officialSummary())}</div>
        <div class="atm-price-actions">
          <button class="atm-refresh" id="atm-price-sync" type="button"${priceSyncing ? ' disabled' : ''}>${priceSyncButtonLabel(priceSyncing)}</button>
        </div>
      </div>
      <div class="atm-field">
        <label>Search the official prices</label>
        <input id="atm-price-search" type="search" placeholder="claude-sonnet-4-5, gpt-5, gemini…" autocomplete="off" />
        <div class="atm-price-hits" id="atm-price-hits"></div>
      </div>
      <div class="atm-field">
        <label>Manual rates · dollars per 1M tokens</label>
        <input id="atm-model-id" type="text" placeholder="provider/model" autocomplete="off" />
        <div class="atm-rate-grid">
          <label>input<input id="atm-rate-in" type="number" step="any" min="0" /></label>
          <label>output<input id="atm-rate-out" type="number" step="any" min="0" /></label>
          <label>cache read<input id="atm-rate-cr" type="number" step="any" min="0" /></label>
          <label>cache write<input id="atm-rate-cw" type="number" step="any" min="0" /></label>
        </div>
        <div class="atm-price-actions">
          <button class="atm-refresh" id="atm-price-save" type="button">Save override</button>
          <button class="atm-refresh" id="atm-price-clear" type="button">Clear</button>
        </div>
      </div>
      <div class="atm-field">
        <label>Your overrides</label>
        <div id="atm-overrides">${overridesHtml()}</div>
      </div>
      <div class="atm-field">
        <label>Import or export a price book</label>
        <textarea id="atm-price-import" placeholder='{"provider/model": [input, output, cacheRead, cacheWrite]}'></textarea>
        <div class="atm-price-actions">
          <button class="atm-refresh" id="atm-price-import-btn" type="button">Import</button>
          <button class="atm-refresh" id="atm-price-export" type="button">Copy to clipboard</button>
          <input type="file" id="atm-price-file" accept="application/json,.json" />
        </div>
        <div class="atm-note">Import merges into your overrides; the official book stays untouched.</div>
        <div class="atm-note" id="atm-price-error"></div>
      </div>
    </div>`
}

function pricingSummaryHtml(snapshot: MonitorSnapshot | null): string {
  const steps = snapshot?.steps ?? []
  const usage = snapshot?.focused?.modelUsage ?? []
  const value = apiValue(usage.length > 0 ? usage : steps, overrides, officialBook)
  const billed = snapshot?.focused?.cost ?? null
  const note = priceCoverageNote(value.missing.length)
  return `<div class="atm-block-head">
          <span>Pricing</span>
          <span class="atm-block-meta" id="atm-price-source">official list prices · ${esc(officialSummary())}</span>
        </div>
        <dl class="atm-price-summary">
          <dt>API value</dt>
          <dd id="atm-api-value" class="${value.complete ? '' : 'atm-incomplete'}">${value.complete ? '' : '≥ '}${esc(formatCost(value.value))}</dd>
          <dt>billed</dt>
          <dd id="atm-billed">${billed === null ? '—' : esc(formatCost(billed))}</dd>
        </dl>
        <div class="atm-note"><span id="atm-price-coverage">${esc(note)}</span>. Live updates pause while the form is open.</div>
        <div class="atm-price-actions">
          <button class="atm-refresh" id="atm-prices" type="button">${pricesOpen ? 'Close pricing' : 'Configure prices'}</button>
        </div>`
}

/**
 * The session picker: the panel's subject can be chosen by hand, for when Orca's own choice is
 * not the session the person wants to watch. "Auto" hands the choice back to Orca.
 */
function sessionPickerHtml(snapshot: MonitorSnapshot): string {
  const sessions = snapshot.agents.flatMap((group) => group.sessions)
  if (sessions.length === 0) {
    return ''
  }
  const options = sessions
    .map((session) => {
      const label = `${displayAgent(session.agent)} · ${session.title}`
      const selected = snapshot.pinnedSessionId === session.sessionId ? ' selected' : ''
      return `<option value="${esc(session.sessionId)}"${selected}>${esc(label)}</option>`
    })
    .join('')
  const autoSelected = snapshot.pinnedSessionId === null ? ' selected' : ''
  const pinned = snapshot.pinnedSessionId !== null
  return `<section class="atm-picker" id="atm-picker">
        <div class="atm-picker-row">
          <select id="atm-session-select" aria-label="Session to show">
            <option value=""${autoSelected}>Auto (follow Orca)</option>
            ${options}
          </select>
          ${pinned ? '<button class="atm-refresh" id="atm-unpin" type="button">Auto</button>' : ''}
        </div>
        <div class="atm-picker-note">${
          pinned
            ? 'Showing the session you picked. Auto follows Orca again.'
            : 'Following Orca. Pick a session to watch it instead.'
        }</div>
      </section>`
}

/** The page for the current session; the live parts are filled in by updateLive(). */
function sessionShellHtml(snapshot: MonitorSnapshot, width: number): string {
  const focused = snapshot.focused
  if (focused === null) {
    return overviewHtml(snapshot)
  }
  const tier = tierOf(headlineRate(focused))
  const subtitle = [focused.model, focused.branch].filter((part) => typeof part === 'string' && part !== '').join(' · ')
  const facts = [
    ['Model', focused.model ?? 'unknown'],
    ['Branch', focused.branch ?? '—'],
    ['Messages', String(focused.messageCount)],
    ['Focus', snapshot.focusSource === 'pane' ? 'focused pane' : 'most recent'],
    ['Updated', clockTime(focused.updatedAt)]
  ]
    .map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`)
    .join('')
  const tracked = snapshot.agents.reduce((sum, group) => sum + group.totalTokens, 0)
  return `<header class="atm-head" data-tier="${tier}" id="atm-head">
        <div class="atm-eyebrow" id="atm-eyebrow">${esc(displayAgent(focused.agent))}${subtitle === '' ? '' : ` · ${esc(subtitle)}`}</div>
        <div class="atm-status" id="atm-status"><i class="atm-dot" id="atm-dot" data-state="${esc(focused.state)}"></i>${esc(STATE_LABEL[focused.state])}</div>
      </header>
      <section class="atm-live" data-tier="${tier}" id="atm-live">
        <div class="atm-speed-value"><b id="atm-speed">${esc(formatRate(headlineRate(focused)))}</b><i>t/s</i></div>
        <div class="atm-title" id="atm-title">${esc(focused.title)}</div>
        <div class="atm-speed-note" id="atm-note"></div>
      </section>
      <div id="atm-picker-slot">${sessionPickerHtml(snapshot)}</div>
      <section class="atm-steps" id="atm-steps">${stepsHtml(snapshot.steps, width, tier)}</section>
      <div class="atm-block-head"><span>Session details</span></div>
      <div id="atm-totals">${totalsHtml(focused, snapshot.steps)}</div>
      <div id="atm-models">${modelsHtml(focused, snapshot.steps)}</div>
      <section class="atm-pricing" id="atm-pricing">
        ${pricingSummaryHtml(snapshot)}
        ${pricesOpen ? pricesFormHtml() : ''}
      </section>
      <section class="atm-block">
        <div class="atm-block-head"><span>Session</span></div>
        <dl class="atm-facts">${facts}</dl>
      </section>
      <div id="atm-agents">${agentsHtml(snapshot.agents)}</div>
      <footer class="atm-foot">
        <span id="atm-foot-total">${esc(formatTokens(tracked))} tracked across ${snapshot.agents.length} agents</span>
        <button class="atm-refresh" id="atm-refresh" type="button">Refresh</button>
      </footer>`
}

function overviewHtml(snapshot: MonitorSnapshot): string {
  const total = snapshot.agents.reduce((sum, group) => sum + group.totalTokens, 0)
  const rows = agentRowsHtml(snapshot.agents)
  return `<header class="atm-head">
        <div class="atm-eyebrow">Token monitor</div>
        <div class="atm-status"><i class="atm-dot"></i>no session running</div>
      </header>
      <div class="atm-grid">
        ${statCell('Live', `${formatRate(snapshot.totalSpeed)} t/s`, 'all sessions')}
        ${statCell('Sessions', String(snapshot.sessionCount), `${snapshot.workingCount} working`)}
        ${statCell('Tokens', formatTokens(total))}
        ${statCell('Agents', String(snapshot.agents.length))}
      </div>
      ${rows === '' ? '<div class="atm-empty">No agent sessions yet.</div>' : rows}`
}

// ---------------------------------------------------------------------------------------
// Rendering

function subjectKey(snapshot: MonitorSnapshot): string {
  const focused = snapshot.focused
  return focused === null ? 'overview' : `${focused.agent}:${focused.sessionId}`
}

function render(): void {
  const root = document.getElementById('atm-root')
  if (root === null) {
    return
  }
  if (latest === null) {
    root.innerHTML = '<div class="atm-empty">Waiting for the worker…</div>'
    shellKey = null
    return
  }
  const key = subjectKey(latest)
  if (shellKey !== key) {
    // A new subject: build the page once.
    chartWidth = Math.max(220, Math.floor(root.clientWidth || 320))
    root.innerHTML = sessionShellHtml(latest, chartWidth)
    shellKey = key
    stepsSignature = ''
    totalsSignature = ''
    modelsSignature = ''
    agentsSignature = ''
    pickerSignature = ''
  }
  if (pricesOpen) {
    // The form is open: rebuild nothing, so what is being typed survives.
    updatePriceSummary()
    return
  }
  updateLive()
}

/** The parts that change with every snapshot, updated in place. */
function updateLive(): void {
  const snapshot = latest
  if (snapshot === null || shellKey === null) {
    return
  }
  const focused = snapshot.focused
  if (focused === null) {
    return
  }
  const tier = tierOf(headlineRate(focused))
  document.getElementById('atm-live')?.setAttribute('data-tier', tier)
  document.getElementById('atm-head')?.setAttribute('data-tier', tier)

  const speed = document.getElementById('atm-speed')
  if (speed !== null) {
    speed.textContent = formatRate(headlineRate(focused))
  }
  const title = document.getElementById('atm-title')
  if (title !== null) {
    title.textContent = focused.title
  }
  const lastStep = snapshot.steps[snapshot.steps.length - 1] ?? null
  const subtitle = [focused.model, focused.branch].filter((part) => typeof part === 'string' && part !== '').join(' · ')
  const lastRate = lastStep?.rate ?? null
  const note = [
    lastRate !== null ? 'last completed step' : 'live estimate',
    lastRate !== null ? `${formatRate(lastRate)} t/s` : null,
    lastStep !== null && lastStep.durationMs != null ? formatDuration(lastStep.durationMs) : null,
    lastStep !== null ? stepTokens(lastStep) : null,
    focused.messageCount > 0 ? `${focused.messageCount} msgs` : null
  ]
    .filter((part): part is string => part !== null && part !== undefined)
    .join(' · ')
  const noteEl = document.getElementById('atm-note')
  if (noteEl !== null) {
    noteEl.textContent = note
  }
  const eyebrow = document.getElementById('atm-eyebrow')
  if (eyebrow !== null) {
    eyebrow.textContent = `${displayAgent(focused.agent)}${subtitle === '' ? '' : ` · ${subtitle}`}`
  }
  const status = document.getElementById('atm-status')
  if (status !== null) {
    status.innerHTML = `<i class="atm-dot" id="atm-dot" data-state="${esc(focused.state)}"></i>${esc(STATE_LABEL[focused.state])}`
  }

  const steps = document.getElementById('atm-steps')
  if (steps !== null) {
    const signature = snapshot.steps.map((step) => `${step.at}:${step.rate ?? ''}`).join('|')
    if (signature !== stepsSignature) {
      stepsSignature = signature
      steps.innerHTML = stepsHtml(snapshot.steps, chartWidth, tier)
      // The bars are new elements now, so the highlighted one is handed over.
      restoreStepHover()
    }
  }

  const totals = document.getElementById('atm-totals')
  if (totals !== null) {
    const signature = [
      focused.inputTokens,
      focused.outputTokens,
      focused.reasoningTokens,
      focused.cacheReadTokens,
      focused.cacheWriteTokens,
      focused.totalTokens,
      focused.messageCount,
      focused.cost,
      (focused.modelUsage ?? []).length
    ].join('|')
    if (signature !== totalsSignature) {
      totalsSignature = signature
      totals.innerHTML = totalsHtml(focused, snapshot.steps)
    }
  }

  const picker = document.getElementById('atm-picker-slot')
  if (picker !== null) {
    const signature = [
      snapshot.pinnedSessionId ?? '',
      snapshot.agents
        .flatMap((group) => group.sessions)
        .map((session) => `${session.sessionId}:${session.agent}:${session.title}`)
        .join('|')
    ].join('||')
    if (signature !== pickerSignature) {
      pickerSignature = signature
      picker.innerHTML = sessionPickerHtml(snapshot)
    } else {
      // The list is the same, but the choice may have changed on another surface.
      const select = document.getElementById('atm-session-select') as HTMLSelectElement | null
      const wanted = snapshot.pinnedSessionId ?? ''
      if (select !== null && select.value !== wanted) {
        select.value = wanted
      }
    }
  }

  const models = document.getElementById('atm-models')
  if (models !== null) {
    const signature = `${JSON.stringify(focused.modelUsage ?? [])}|${snapshot.steps.map((step) => `${step.at}:${step.rate ?? ''}`).join('|')}`
    if (signature !== modelsSignature) {
      const wasOpen = models.querySelector('details')?.open ?? false
      modelsSignature = signature
      models.innerHTML = modelsHtml(focused, snapshot.steps)
      const details = models.querySelector('details')
      if (details !== null) {
        details.open = wasOpen
      }
    }
  }
  const agents = document.getElementById('atm-agents')
  if (agents !== null) {
    const signature = snapshot.agents.map((group) => `${group.agent}:${group.speed}:${group.totalTokens}:${group.workingCount}:${group.sessions.length}`).join('|')
    if (signature !== agentsSignature) {
      const wasOpen = agents.querySelector('details')?.open ?? false
      agentsSignature = signature
      agents.innerHTML = agentsHtml(snapshot.agents)
      const details = agents.querySelector('details')
      if (details !== null) {
        details.open = wasOpen
      }
    }
  }
  const foot = document.getElementById('atm-foot-total')
  if (foot !== null) {
    const tracked = snapshot.agents.reduce((sum, group) => sum + group.totalTokens, 0)
    foot.textContent = `${formatTokens(tracked)} tracked across ${snapshot.agents.length} agents`
  }
  updatePriceSummary()
}

// ---------------------------------------------------------------------------------------
// Pricing: the official book, and the person's own rates on top of it

function element<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null
}

function showPriceNote(text: string): void {
  const note = element('atm-price-error')
  if (note !== null) {
    note.textContent = text
  }
}

async function loadOverrides(): Promise<void> {
  try {
    const stored = await orca.storage.get(PRICES_KEY)
    if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
      overrides = parsePriceBook(JSON.stringify(stored))
    }
  } catch {
    overrides = {}
  }
}

function officialSummary(): string {
  return officialSnapshot === null
    ? priceBookSummary(PRICE_BOOK_RETRIEVED, Object.keys(BUNDLED_PRICE_BOOK.models).length)
    : priceSnapshotSummary(officialSnapshot)
}

function applyOfficialSnapshot(snapshot: PriceBookSnapshot): void {
  officialSnapshot = snapshot
  officialBook = snapshot
  officialRevision += 1
  totalsSignature = ''
  modelsSignature = ''
  updateLive()
  updateOfficialSummaryUi()
  updatePriceHits()
}

async function loadOfficialBook(): Promise<void> {
  const revision = officialRevision
  try {
    const stored = await orca.storage.get(PRICE_SNAPSHOT_KEY)
    if (revision !== officialRevision) {
      return
    }
    const snapshot = parsePriceBookSnapshot(stored)
    if (snapshot !== null) {
      applyOfficialSnapshot(snapshot)
    }
  } catch {
    // A missing or unreadable snapshot leaves the bundled book active.
  }
}

function updateOfficialSummaryUi(): void {
  const summary = element('atm-official-summary')
  if (summary !== null) {
    summary.textContent = officialSummary()
  }
  const source = element('atm-price-source')
  if (source !== null) {
    source.textContent = `official list prices · ${officialSummary()}`
  }
}

function updatePriceSyncButton(): void {
  const button = element<HTMLButtonElement>('atm-price-sync')
  if (button !== null) {
    button.disabled = priceSyncing
    button.textContent = priceSyncButtonLabel(priceSyncing)
  }
}

async function syncOfficialPrices(): Promise<void> {
  if (priceSyncing) {
    return
  }
  priceSyncing = true
  updatePriceSyncButton()
  showPriceNote('Fetching the latest first-party prices from models.dev…')
  try {
    const result = await orca.plugin.request('prices.sync')
    applyOfficialSnapshot(result.snapshot)
    showPriceNote(priceSyncResultText(result.count, result.persisted))
  } catch (error) {
    showPriceNote(priceSyncErrorText(error))
  } finally {
    priceSyncing = false
    updatePriceSyncButton()
  }
}

async function persistOverrides(next: Record<string, PriceRates>): Promise<void> {
  overrides = next
  try {
    await orca.storage.set(PRICES_KEY, next)
  } catch {
    // Without the storage capability the rates live only as long as this panel does.
    showPriceNote('The rates could not be saved; they last until the panel closes.')
  }
  totalsSignature = ''
  modelsSignature = ''
  updateLive()
  const box = element('atm-overrides')
  if (box !== null) {
    box.innerHTML = overridesHtml()
  }
}

function updatePriceSummary(): void {
  const steps = latest?.steps ?? []
  const usage = latest?.focused?.modelUsage ?? []
  const value = apiValue(usage.length > 0 ? usage : steps, overrides, officialBook)
  const apiValueEl = element('atm-api-value')
  if (apiValueEl !== null) {
    apiValueEl.textContent = `${value.complete ? '' : '≥ '}${formatCost(value.value)}`
    apiValueEl.className = value.complete ? '' : 'atm-incomplete'
  }
  const coverageEl = element('atm-price-coverage')
  if (coverageEl !== null) {
    coverageEl.textContent = priceCoverageNote(value.missing.length)
  }
  const billed = latest?.focused?.cost ?? null
  const billedEl = element('atm-billed')
  if (billedEl !== null) {
    billedEl.textContent = billed === null ? '—' : formatCost(billed)
  }
}

function updatePriceHits(): void {
  const container = element('atm-price-hits')
  const input = element<HTMLInputElement>('atm-price-search')
  if (container === null || input === null) {
    return
  }
  const query = input.value
  if (query.trim() === '') {
    container.innerHTML = ''
    return
  }
  const hits = searchPrices(query, 8, officialBook)
  container.innerHTML = hits
    .map(
      (hit) => `<div class="atm-price-hit" data-use="${esc(hit.id)}" data-rates="${hit.rates.input},${hit.rates.output},${hit.rates.cacheRead},${hit.rates.cacheWrite}">
        <span class="atm-hit-id">${esc(hit.id)}</span>
        <span class="atm-hit-rates">${hit.rates.input} / ${hit.rates.output} / ${hit.rates.cacheRead} / ${hit.rates.cacheWrite}</span>
      </div>`
    )
    .join('')
}

function setInput(id: string, value: string): void {
  const input = element<HTMLInputElement>(id)
  if (input !== null) {
    input.value = value
  }
}

function fillFromHit(id: string, rates: string | null): void {
  setInput('atm-model-id', id)
  const parts = (rates ?? '').split(',').map((part) => Number(part))
  if (parts.length === 4 && parts.every((part) => Number.isFinite(part))) {
    setInput('atm-rate-in', String(parts[0]))
    setInput('atm-rate-out', String(parts[1]))
    setInput('atm-rate-cr', String(parts[2]))
    setInput('atm-rate-cw', String(parts[3]))
  }
  showPriceNote(`${id} filled in — edit and save to keep it as an override.`)
}

function saveOverrideFromForm(): void {
  const id = element<HTMLInputElement>('atm-model-id')?.value.trim() ?? ''
  if (id === '') {
    showPriceNote('Name the model first, e.g. provider/model.')
    return
  }
  const read = (elementId: string): number => {
    const raw = element<HTMLInputElement>(elementId)?.value ?? ''
    const value = Number(raw)
    return Number.isFinite(value) && value >= 0 ? value : 0
  }
  const next: Record<string, PriceRates> = {
    ...overrides,
    [id]: {
      input: read('atm-rate-in'),
      output: read('atm-rate-out'),
      cacheRead: read('atm-rate-cr'),
      cacheWrite: read('atm-rate-cw')
    }
  }
  void persistOverrides(next)
  showPriceNote(`Saved ${id}.`)
}

function clearPriceForm(): void {
  setInput('atm-model-id', '')
  setInput('atm-rate-in', '')
  setInput('atm-rate-out', '')
  setInput('atm-rate-cr', '')
  setInput('atm-rate-cw', '')
  showPriceNote('')
}

function importFromText(): void {
  const area = element<HTMLTextAreaElement>('atm-price-import')
  const text = area?.value ?? ''
  try {
    const book = parsePriceBook(text)
    const count = Object.keys(book).length
    void persistOverrides({ ...overrides, ...book })
    showPriceNote(`Imported ${count} model${count === 1 ? '' : 's'}.`)
  } catch (error) {
    showPriceNote(`That is not a price book: ${String(error).slice(0, 120)}`)
  }
}

async function importFromFile(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0]
  if (file === undefined) {
    return
  }
  try {
    const book = parsePriceBook(await file.text())
    const count = Object.keys(book).length
    await persistOverrides({ ...overrides, ...book })
    showPriceNote(`Imported ${count} model${count === 1 ? '' : 's'} from ${file.name}.`)
  } catch (error) {
    showPriceNote(`That file is not a price book: ${String(error).slice(0, 120)}`)
  }
}

async function exportPrices(): Promise<void> {
  const text = JSON.stringify(toPriceBook(overrides), null, 2)
  try {
    await navigator.clipboard.writeText(text)
    showPriceNote('Copied your rates to the clipboard.')
  } catch {
    const area = element<HTMLTextAreaElement>('atm-price-import')
    if (area !== null) {
      area.value = text
      showPriceNote('Copy the rates from the box below.')
    }
  }
}

/** Ask the worker to show one session (or null to follow Orca again). */
function selectSession(sessionId: string | null): Promise<void> {
  return orca.plugin
    .request('monitor.select', { sessionId })
    .then((answer) => {
      latest = answer.snapshot
      // The picker's own contents are rebuilt from the answer, so the list is right.
      pickerSignature = ''
      render()
    })
    .catch(() => undefined)
}

// ---------------------------------------------------------------------------------------
// The chart's hover tip: the step under the pointer, in full

/** The step the pointer is on: its bar is highlighted and its tip is open. */
let hoveredStep: Element | null = null
/** Where the pointer was last seen, so a rebuilt chart can find the step under it again. */
let pointerX = 0
let pointerY = 0
let pointerKnown = false

/**
 * The tip over the chart's bars: the step under the pointer, in full.
 *
 * The step is the group around the bar, so the tip and the highlight always describe the
 * same step and can never disagree.
 */
function showStepTip(step: Element | null): void {
  const tip = element('atm-step-tip')
  if (tip === null) {
    return
  }
  if (step === null) {
    if (!tip.hidden) {
      tip.hidden = true
    }
    hoveredStep?.classList.remove('atm-step--active')
    hoveredStep = null
    return
  }
  if (step === hoveredStep) {
    return
  }
  const time = step.getAttribute('data-time') ?? ''
  const rate = step.getAttribute('data-rate') ?? ''
  const tokens = step.getAttribute('data-tokens') ?? ''
  const duration = step.getAttribute('data-duration') ?? ''
  const model = step.getAttribute('data-model') ?? ''
  tip.innerHTML = `<span class="atm-tip-line atm-tip-head">${esc(time)} · ${esc(rate)}</span>
      <span class="atm-tip-line atm-tip-body">${esc(tokens)}</span>
      <span class="atm-tip-line atm-tip-body atm-tip-dim">${esc(duration)}${model === '' ? '' : ` · ${esc(model)}`}</span>`
  // Showing the tip again restarts its animation, so it pops in with the bar it belongs
  // to. While it stays visible, sliding along the bars only swaps its content.
  tip.hidden = false
  hoveredStep?.classList.remove('atm-step--active')
  hoveredStep = step
  step.classList.add('atm-step--active')
  const wrap = document.getElementById('atm-steps-chart-wrap')
  if (wrap === null) {
    return
  }
  const wrapBox = wrap.getBoundingClientRect()
  const barBox = (step.querySelector('.atm-step-bar') ?? step).getBoundingClientRect()
  const center = barBox.left - wrapBox.left + barBox.width / 2
  // The exact width, so the tip never hangs over the edge of the chart.
  const half = tip.getBoundingClientRect().width / 2
  const left = Math.min(Math.max(center, half), Math.max(half, wrapBox.width - half))
  tip.style.left = `${left}px`
}

/**
 * The step under the pointer, after the chart was rebuilt: the bars are new elements, so
 * the highlight has to be handed to the one that is under the pointer now.
 */
function restoreStepHover(): void {
  if (!pointerKnown) {
    return
  }
  const under = document.elementFromPoint(pointerX, pointerY)
  const step = under instanceof Element ? under.closest('.atm-step') : null
  showStepTip(step)
}

// ---------------------------------------------------------------------------------------
// Wiring

function start(): void {
  orca.plugin.on('monitor.snapshot', (payload) => {
    latest = payload.snapshot
    render()
  })
  orca.on('theme', () => {
    // The CSS variables change in place; the tier class may need another look.
    render()
  })
  void orca.plugin
    .request('monitor.snapshot')
    .then((answer) => {
      latest = answer.snapshot
      render()
    })
    .catch(() => {
      latest = null
      render()
    })
  document.addEventListener('change', (event) => {
    const target = event.target
    if (!(target instanceof HTMLSelectElement) || target.id !== 'atm-session-select') {
      return
    }
    void selectSession(target.value === '' ? null : target.value)
  })
  document.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) {
      return
    }
    // Orca's frame does not reliably run a <summary>'s native toggle, so the two lists
    // switch their <details> explicitly.
    const summary = target.closest('.atm-models summary, .atm-agents summary')
    if (summary !== null) {
      const details = summary.parentElement
      if (details instanceof HTMLDetailsElement) {
        event.preventDefault()
        details.open = !details.open
      }
      return
    }
    if (target.id === 'atm-unpin') {
      void selectSession(null)
      return
    }
    if (target.id === 'atm-refresh') {
      void orca.plugin
        .request('monitor.refresh')
        .then((answer) => {
          latest = answer.snapshot
          render()
        })
        .catch(() => undefined)
      return
    }
    if (target.id === 'atm-prices') {
      pricesOpen = !pricesOpen
      // The form lives inside the pricing section: rebuild that section only, so what is
      // being typed elsewhere on the page is untouched.
      const pricing = document.getElementById('atm-pricing')
      if (pricing !== null && latest !== null) {
        pricing.innerHTML = `${pricingSummaryHtml(latest)}${pricesOpen ? pricesFormHtml() : ''}`
      }
      return
    }
    if (target.id === 'atm-price-save') {
      saveOverrideFromForm()
      return
    }
    if (target.id === 'atm-price-sync') {
      void syncOfficialPrices()
      return
    }
    if (target.id === 'atm-price-clear') {
      clearPriceForm()
      return
    }
    if (target.id === 'atm-price-import-btn') {
      importFromText()
      return
    }
    if (target.id === 'atm-price-export') {
      void exportPrices()
      return
    }
    const remove = target.closest('[data-remove]')
    if (remove instanceof HTMLElement) {
      const id = remove.getAttribute('data-remove')
      if (id !== null) {
        const next = { ...overrides }
        delete next[id]
        void persistOverrides(next)
        showPriceNote(`Removed ${id}.`)
      }
      return
    }
    const use = target.closest('[data-use]')
    if (use instanceof HTMLElement) {
      const id = use.getAttribute('data-use')
      if (id !== null) {
        fillFromHit(id, use.getAttribute('data-rates'))
      }
    }
  })
  document.addEventListener('input', (event) => {
    const target = event.target
    if (target instanceof HTMLElement && target.id === 'atm-price-search') {
      updatePriceHits()
    }
  })
  // The chart's tip: one delegated listener, so a rebuilt chart needs no new wiring.
  document.addEventListener('mousemove', (event) => {
    const target = event.target
    if (!(target instanceof Element)) {
      return
    }
    pointerX = event.clientX
    pointerY = event.clientY
    pointerKnown = true
    showStepTip(target.closest('.atm-steps-chart .atm-step'))
  })
  document.addEventListener('change', (event) => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.id === 'atm-price-file') {
      void importFromFile(target)
    }
  })
  window.addEventListener('resize', () => {
    if (shellKey !== null) {
      shellKey = null
    }
    render()
  })
  // The sampling settings shape how fresh the panel's data is; a change rebuilds the shell.
  orca.settings.onDidChange(() => {
    shellKey = null
    render()
  })
}

void Promise.all([loadOverrides(), loadOfficialBook()]).then(() => render())

start()
