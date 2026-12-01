// The monitor worker: collects sessions from each agent's own store, merges them with Orca's
// host view, turns token deltas into a live tokens/second figure and pushes one snapshot to
// every open panel. The panel's subject is the current session — the focused workspace's
// running agent pane, or the most recently active session.
//
// Sources (each covers one agent family; see src/sources/):
//   - opencode / opencode2: ~/.local/share/opencode/opencode.db (SQLite: sessions with live
//     token columns, messages with per-message usage and stream timings).
//   - pi: ~/.pi/agent/sessions/**/*.jsonl (assistant messages carry usage blocks).
//   - omp: ~/.omp/agent/sessions/**/*.jsonl (assistant messages carry usage blocks, costs and
//     stream timings; the session id is the uuid in the file name).
//   - Orca host API: every other agent Orca tracks (claude, codex, gemini, ...), plus the
//     workspace, branch and running-pane state for the sessions above.
//
// Adding an agent family means one new src/sources/<name>.ts returning RawSession rows (and
// a steps helper for the per-step block); nothing else in this file changes.
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import type { AgentSessionStat, AgentSummary, MonitorSnapshot, SessionState, StepStat } from './protocol'
import { ompSessions, ompSteps, ompModelUsage, defaultOmpSessionsDir } from './sources/omp'
import { orcaSessionIdentities, defaultOrcaSessionDbPath } from './sources/orca'
import { opencodeSessions, opencodeSteps, opencodeModelUsage, defaultOpencodeDbPath } from './sources/opencode'
import { piSessions, piSteps, piModelUsage, defaultPiSessionsDir, canonicalPiSessionId } from './sources/pi'
import type { ModelUsage, RawSession } from './sources/types'
import { normalizeAgent } from './sources/types'
import { headlineRate } from './stats'
import { syncPriceBookSnapshot } from './models-dev'
import { createSpeedTracker, pushSample, type SpeedTracker } from './speed'

const SPARKS = ' ▁▂▃▄▅▆▇█'
const SPARK_SAMPLES = 24
const SPARK_FLOOR = 4 // tokens/second under which the sparkline stays at its lowest glyph
const IDLE_RECENT_MS = 60_000
const STATUS_BAR_ID = 'live'
const NATIVE_AGENTS = new Set(['opencode', 'pi', 'omp'])

interface Track {
  speed: SpeedTracker
  sparks: number[]
}

interface Settings {
  pollIntervalMs: number
  fastPoll: boolean
  speedWindowMs: number
  maxSessions: number
  idleAfterMs: number
  showIdle: boolean
  showStatusBar: boolean
  opencodeDbPath: string
  piSessionsDir: string
  ompSessionsDir: string
  orcaSessionDbPath: string
}

interface PaneState {
  state: Exclude<SessionState, 'idle'>
  stateStartedAt: number
}

interface HostSession {
  sessionId: string
  agent: string
  title: string
  workspaceId: string | null
  branch: string | null
  messageCount: number
  totalTokens: number
  updatedAt: number
  running: boolean
}

const DEFAULTS: Settings = {
  pollIntervalMs: 750,
  fastPoll: false,
  speedWindowMs: 15_000,
  maxSessions: 50,
  idleAfterMs: 600_000,
  showIdle: true,
  showStatusBar: true,
  opencodeDbPath: '',
  piSessionsDir: '',
  ompSessionsDir: '',
  orcaSessionDbPath: ''
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const next = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(next)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.round(next)))
}

function pathSetting(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function readSettings(orca: OrcaWorkerApi): Promise<Settings> {
  const [poll, fast, window, max, idle, showIdle, showBar, opencodeDb, piDir, ompDir, orcaDb] = await Promise.all([
    orca.settings.get('pollIntervalMs'),
    orca.settings.get('fastPoll'),
    orca.settings.get('speedWindowMs'),
    orca.settings.get('maxSessions'),
    orca.settings.get('idleAfterMs'),
    orca.settings.get('showIdle'),
    orca.settings.get('showStatusBar'),
    orca.settings.get('opencodeDbPath'),
    orca.settings.get('piSessionsDir'),
    orca.settings.get('ompSessionsDir'),
    orca.settings.get('orcaSessionDbPath')
  ])
  return {
    pollIntervalMs: clampInt(poll, DEFAULTS.pollIntervalMs, 500, 60_000),
    fastPoll: fast === true,
    speedWindowMs: clampInt(window, DEFAULTS.speedWindowMs, 2_000, 600_000),
    maxSessions: clampInt(max, DEFAULTS.maxSessions, 5, 200),
    idleAfterMs: clampInt(idle, DEFAULTS.idleAfterMs, 0, 24 * 3_600_000),
    showIdle: typeof showIdle === 'boolean' ? showIdle : DEFAULTS.showIdle,
    showStatusBar: typeof showBar === 'boolean' ? showBar : DEFAULTS.showStatusBar,
    opencodeDbPath: pathSetting(opencodeDb),
    piSessionsDir: pathSetting(piDir),
    ompSessionsDir: pathSetting(ompDir),
    orcaSessionDbPath: pathSetting(orcaDb)
  }
}

function sparkline(sparks: readonly number[]): string {
  const peak = sparks.reduce((top, value) => Math.max(top, value), 0)
  let text = ''
  for (const value of sparks) {
    if (value <= 0) {
      text += ' '
      continue
    }
    const glyph = peak <= SPARK_FLOOR ? 1 : Math.max(1, Math.min(8, Math.round((value / peak) * 8)))
    text += SPARKS[glyph] ?? '▁'
  }
  return text
}

function formatSpeed(value: number): string {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)}k t/s`
  }
  if (value >= 10) {
    return `${Math.round(value)} t/s`
  }
  if (value > 0) {
    return `${value.toFixed(1)} t/s`
  }
  return '0 t/s'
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

/** Rows in, per-agent groups out: working agents first, then faster ones. */
function groupStats(rows: readonly AgentSessionStat[]): AgentSummary[] {
  const byAgent = new Map<string, AgentSessionStat[]>()
  for (const row of rows) {
    const list = byAgent.get(row.agent)
    if (list === undefined) {
      byAgent.set(row.agent, [row])
    } else {
      list.push(row)
    }
  }
  const groups: AgentSummary[] = []
  for (const [agent, sessions] of byAgent) {
    sessions.sort(
      (a, b) =>
        Number(b.state === 'working') - Number(a.state === 'working') ||
        b.speed - a.speed ||
        b.updatedAt - a.updatedAt
    )
    groups.push({
      agent,
      sessions,
      speed: sessions.reduce((sum, session) => sum + session.speed, 0),
      totalTokens: sessions.reduce((sum, session) => sum + session.totalTokens, 0),
      cost: sessions.reduce((sum, session) => sum + (session.cost ?? 0), 0),
      workingCount: sessions.filter((session) => session.state === 'working').length
    })
  }
  groups.sort(
    (a, b) =>
      Number(b.workingCount > 0) - Number(a.workingCount > 0) ||
      b.speed - a.speed ||
      a.agent.localeCompare(b.agent)
  )
  return groups
}

/**
 * The panel's subject: the session the person is looking at.
 *
 * A session the person pinned by hand wins over everything. Otherwise Orca's host API has no
 * "which pane is focused" method, but `agents.list` answers with the focused workspace's agents
 * newest-state-first, and `agent.status.changed` fires for the pane that just changed. So the
 * current session is the pane of that workspace whose activity is newest: a pane that is still
 * working does not outrank a pane the person just switched to.
 */
function pickFocus(
  rows: readonly AgentSessionStat[],
  listed: ReadonlySet<string>,
  activity: ReadonlyMap<string, number>,
  pinnedSessionId: string | null
): { row: AgentSessionStat; source: 'pane' | 'recent' } | null {
  const isListed = (row: AgentSessionStat): boolean =>
    listed.has(row.sessionId) || (row.nativeSessionId != null && listed.has(row.nativeSessionId))
  const activityFor = (row: AgentSessionStat): number =>
    Math.max(activity.get(row.sessionId) ?? 0, row.nativeSessionId == null ? 0 : activity.get(row.nativeSessionId) ?? 0)
  if (rows.length === 0) {
    return null
  }
  // The session the person picked by hand.
  if (pinnedSessionId !== null) {
    const pinned = rows.find((row) => row.sessionId === pinnedSessionId || row.nativeSessionId === pinnedSessionId)
    if (pinned !== undefined) {
      return { row: pinned, source: 'pane' }
    }
  }
  // The panes of the focused workspace, the one with the newest activity first.
  const paneRows = rows.filter(isListed)
  if (paneRows.length > 0) {
    const newest = paneRows.reduce((a, b) => (activityFor(b) > activityFor(a) ? b : a))
    return { row: newest, source: 'pane' }
  }
  const streaming = rows.filter((row) => row.state === 'working')
  if (streaming.length > 0) {
    return { row: streaming.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)), source: 'recent' }
  }
  return { row: rows.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)), source: 'recent' }
}

async function stepsFor(row: AgentSessionStat, settings: Settings): Promise<StepStat[]> {
  try {
    switch (row.agent) {
      case 'opencode':
        return await opencodeSteps(settings.opencodeDbPath || defaultOpencodeDbPath(), row.nativeSessionId ?? row.sessionId)
      case 'pi':
        return row.file ? await piSteps(row.file) : []
      case 'omp':
        return row.file ? await ompSteps(row.file) : []
      default:
        return []
    }
  } catch {
    return []
  }
}

/** The focused session's whole usage per model: what the price book is applied to. */
async function modelUsageFor(row: AgentSessionStat, settings: Settings): Promise<ModelUsage[]> {
  try {
    switch (row.agent) {
      case 'opencode':
        return await opencodeModelUsage(
          settings.opencodeDbPath || defaultOpencodeDbPath(),
          row.nativeSessionId ?? row.sessionId
        )
      case 'pi':
        return row.file ? await piModelUsage(row.file) : []
      case 'omp':
        return row.file ? await ompModelUsage(row.file) : []
      default:
        return []
    }
  } catch {
    return []
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const tracks = new Map<string, Track>()
  const panes = new Map<string, PaneState>()
  // The sessions `agents.list` names: the focused workspace's agents. A pane outside it cannot
  // keep the panel.
  const listed = new Set<string>()
  // When each session was last seen active: the pane's state entry time, refreshed by the
  // status events. The newest one is the session the person is on.
  const activity = new Map<string, number>()
  // The session the person pinned by hand; null while the panel follows Orca on its own.
  let pinnedSessionId: string | null = null
  const disposables: Disposable[] = []
  let settings: Settings = { ...DEFAULTS }
  // The first poll waits for the settings, so it never reads the real agent stores by
  // accident when the settings point somewhere else (tests, other installs).
  let settingsReady: Promise<void> | null = null
  let snapshot: MonitorSnapshot | null = null
  // Every poll runs after the previous one, so requests and the timer never overlap.
  let pending: Promise<MonitorSnapshot | null> = Promise.resolve(null)
  let timer: ReturnType<typeof setInterval> | null = null
  let due: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  async function collectNative(config: Settings, extraIds: readonly string[]): Promise<RawSession[]> {
    const [opencode, pi, omp] = await Promise.allSettled([
      opencodeSessions(config.opencodeDbPath || defaultOpencodeDbPath(), extraIds),
      piSessions(config.piSessionsDir || defaultPiSessionsDir(), extraIds),
      ompSessions(config.ompSessionsDir || defaultOmpSessionsDir(), extraIds, config.idleAfterMs)
    ])
    const rows: RawSession[] = []
    for (const settled of [opencode, pi, omp]) {
      if (settled.status === 'fulfilled') {
        rows.push(...settled.value)
      } else {
        orca.log(`agent-token-monitor: source failed: ${String(settled.reason)}`)
      }
    }
    return rows
  }

  async function collectHost(): Promise<HostSession[]> {
    // Pane states are finer than the history's `running` and arrive from events too.
    try {
      const { agents } = await orca.host.call('agents.list')
      // `agents.list` answers with the focused workspace's agents, newest state first. It is
      // the authority on which panes the person can see, and its first entry is the one whose
      // state changed last: the session the person is on.
      listed.clear()
      for (const agent of agents) {
        if (!agent.sessionId) {
          continue
        }
        const sessionId = canonicalPiSessionId(agent.sessionId)
        listed.add(sessionId)
        const current = panes.get(sessionId)
        // A status event can be newer than the next `agents.list` snapshot; do not let the
        // poll overwrite that newer pane state with an older one.
        if (current === undefined || agent.stateStartedAt >= current.stateStartedAt) {
          panes.set(sessionId, { state: agent.state, stateStartedAt: agent.stateStartedAt })
        }
        // The pane's state entry time is when the person last worked in it; a status event
        // moves it forward.
        const seen = activity.get(sessionId) ?? 0
        if (agent.stateStartedAt > seen) {
          activity.set(sessionId, agent.stateStartedAt)
        }
      }
    } catch {
      // No focused workspace: the history still lists every session.
    }
    try {
      const { sessions } = await orca.host.call('agent.listSessions', { limit: settings.maxSessions })
      return sessions.map((session) => ({
        sessionId: canonicalPiSessionId(session.sessionId),
        agent: session.agent,
        title: session.title.trim() === '' ? '(untitled session)' : session.title,
        workspaceId: session.workspaceId,
        branch: session.branch,
        messageCount: session.messageCount,
        totalTokens: session.totalTokens,
        updatedAt: session.updatedAt,
        running: session.running
      }))
    } catch (error) {
      // An Orca without host API 1.9 answers nothing here; do not hammer it every poll.
      orca.log(`agent-token-monitor: Agent Session History unavailable: ${String(error)}`)
      return []
    }
  }

  async function pollOnce(): Promise<MonitorSnapshot | null> {
    if (disposed) {
      return snapshot
    }
    if (settingsReady !== null) {
      await settingsReady
    }
    const now = Date.now()
    // The panes of the focused workspace come first: their session ids tell the sources which
    // sessions to read even when they are older than the newest ones.
    const host = await collectHost()
    const wanted = [...listed]
    if (pinnedSessionId !== null && !wanted.includes(pinnedSessionId)) {
      wanted.push(pinnedSessionId)
    }
    const nativeHostIds = host
      .filter((session) => NATIVE_AGENTS.has(normalizeAgent(session.agent)))
      .map((session) => session.sessionId)
    const identityIds = [...new Set([...nativeHostIds, ...wanted])]
    const identities = await orcaSessionIdentities(
      settings.orcaSessionDbPath || defaultOrcaSessionDbPath(),
      identityIds
    )
    const identityByKey = new Map(
      identities.map((identity) => [`${normalizeAgent(identity.agent)}:${identity.sessionId}`, identity])
    )
    const wantedSet = new Set(wanted)
    const nativeWanted = [
      ...wanted,
      ...identities
        .filter((identity) => wantedSet.has(identity.sessionId))
        .map((identity) => identity.nativeId)
    ]
    const native = await collectNative(settings, nativeWanted)

    // Native rows first, keyed by family and native id. Orca's own ids are different for pi,
    // omp and opencode2; the read-only Orca session database supplies the translation.
    const merged = new Map<string, RawSession>()
    for (const row of native) {
      merged.set(`${normalizeAgent(row.agent)}:${row.sessionId}`, { ...row })
    }
    for (const row of host) {
      const family = normalizeAgent(row.agent)
      const exactKey = `${family}:${row.sessionId}`
      const identity = identityByKey.get(`${family}:${row.sessionId}`)
      const mappedKey = identity === undefined ? null : `${family}:${identity.nativeId}`
      const existingKey = mappedKey !== null && merged.has(mappedKey) ? mappedKey : exactKey
      const existing = merged.get(existingKey)
      if (existing !== undefined) {
        const nativeSessionId = existing.sessionId
        merged.delete(existingKey)
        // The panel, selection and resume all speak Orca ids; native source reads keep the id
        // they actually use.
        existing.sessionId = row.sessionId
        existing.nativeSessionId = nativeSessionId
        existing.workspaceId = row.workspaceId
        existing.branch = row.branch
        if (existing.title === '' || existing.title === '(untitled session)') {
          existing.title = row.title
        }
        existing.streaming = existing.streaming === true || row.running
        merged.set(exactKey, existing)
        continue
      }
      merged.set(exactKey, {
        sessionId: row.sessionId,
        agent: row.agent,
        title: row.title,
        totalTokens: row.totalTokens,
        generatedTokens: row.totalTokens,
        messages: row.messageCount,
        updatedAt: row.updatedAt,
        workspaceId: row.workspaceId,
        branch: row.branch,
        streaming: row.running
      })
    }

    const rows: AgentSessionStat[] = []
    for (const [key, row] of merged) {
      let track = tracks.get(key)
      if (track === undefined) {
        track = { speed: createSpeedTracker(), sparks: [] }
        tracks.set(key, track)
      }
      const speed = pushSample(track.speed, row.generatedTokens, now, settings.speedWindowMs)
      track.sparks.push(speed)
      if (track.sparks.length > SPARK_SAMPLES) {
        track.sparks.shift()
      }
      const hostPane = panes.get(row.sessionId)
      const nativePane = row.nativeSessionId == null ? undefined : panes.get(row.nativeSessionId)
      const pane =
        hostPane === undefined
          ? nativePane
          : nativePane === undefined
            ? hostPane
            : nativePane.stateStartedAt > hostPane.stateStartedAt
              ? nativePane
              : hostPane
      const state: SessionState = pane?.state ?? (row.streaming === true ? 'working' : 'idle')
      if (state === 'idle' && row.sessionId !== pinnedSessionId) {
        if (!settings.showIdle && now - row.updatedAt > IDLE_RECENT_MS) {
          continue
        }
        if (settings.idleAfterMs > 0 && now - row.updatedAt > settings.idleAfterMs) {
          continue
        }
      }
      rows.push({
        sessionId: row.sessionId,
        nativeSessionId: row.nativeSessionId ?? null,
        agent: normalizeAgent(row.agent),
        title: row.title,
        workspaceId: row.workspaceId ?? null,
        branch: row.branch ?? null,
        model: row.model ?? null,
        file: row.file ?? null,
        inputTokens: row.inputTokens ?? null,
        outputTokens: row.outputTokens ?? null,
        reasoningTokens: row.reasoningTokens ?? null,
        cacheReadTokens: row.cacheReadTokens ?? null,
        cacheWriteTokens: row.cacheWriteTokens ?? null,
        modelUsage: null,
        cost: row.cost ?? null,
        state,
        running: row.streaming === true,
        messageCount: row.messages,
        totalTokens: row.totalTokens,
        updatedAt: row.updatedAt,
        speed,
        lastStepRate: null,
        lastStepAt: null,
        spark: sparkline(track.sparks)
      })
    }
    const seen = new Set([...merged.keys()])
    for (const key of tracks.keys()) {
      if (!seen.has(key)) {
        tracks.delete(key)
      }
    }
    // Keep pane state only while the session is visible; native ids and host ids may differ
    // per family, so prune against what the merge actually saw (idle filtering aside).
    const knownIds = new Set<string>()
    for (const row of merged.values()) {
      knownIds.add(row.sessionId)
      if (row.nativeSessionId != null) {
        knownIds.add(row.nativeSessionId)
      }
    }
    for (const sessionId of panes.keys()) {
      if (!knownIds.has(sessionId)) {
        panes.delete(sessionId)
        activity.delete(sessionId)
      }
    }

    const focusPick = pickFocus(rows, listed, activity, pinnedSessionId)
    const focused = focusPick?.row ?? null
    const steps = focused === null ? [] : await stepsFor(focused, settings)
    if (focused !== null) {
      // The session's whole usage per model: the price book is applied to this, not to the
      // last few steps.
      focused.modelUsage = await modelUsageFor(focused, settings)
      // The last finished step's own rate: a measured number, not an estimate. It is the
      // most recent thing the agent actually produced.
      const last = steps[steps.length - 1]
      focused.lastStepRate = last?.rate ?? null
      focused.lastStepAt = last?.at ?? null
    }

    const totalSpeed = Math.round(rows.reduce((sum, row) => sum + row.speed, 0) * 10) / 10

    const agents = groupStats(rows)
    snapshot = {
      updatedAt: now,
      agents,
      totalSpeed,
      sessionCount: rows.length,
      workingCount: rows.filter((row) => row.state === 'working').length,
      focused,
      focusSource: focusPick?.source ?? null,
      pinnedSessionId,
      steps
    }
    try {
      orca.panels.post('monitor.snapshot', { snapshot })
    } catch {
      // No panel open; the snapshot stays for the next request.
    }
    if (settings.showStatusBar) {
      const live = snapshot
      const focusedRate = focused === null ? 0 : headlineRate(focused)
      const headline = focused !== null && focusedRate > 0
        ? `${displayAgent(focused.agent)} ${formatSpeed(focusedRate)}`
        : null
      const text = headline ?? (live.totalSpeed > 0 ? formatSpeed(live.totalSpeed) : '0 t/s')
      const tooltip =
        agents.length === 0
          ? 'agent-token-monitor: no sessions yet'
          : agents
              .map(
                (group) =>
                  `${displayAgent(group.agent)}: ${formatSpeed(group.speed)} · ${group.workingCount}/${group.sessions.length} working`
              )
              .join('\n')
      try {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ID,
          text,
          tone: live.totalSpeed > 0 ? 'accent' : 'neutral',
          tooltip,
          visible: true
        })
      } catch (error) {
        orca.log(`agent-token-monitor: status bar update failed: ${String(error)}`)
      }
    }
    return snapshot
  }

  function pollNow(): Promise<MonitorSnapshot | null> {
    pending = pending.then(() => pollOnce())
    return pending
  }

  function restartTimer(): void {
    if (timer !== null) {
      clearInterval(timer)
    }
    // Fast sampling reads the agent stores four times a second: a denser curve, more I/O.
    const interval = settings.fastPoll ? 250 : settings.pollIntervalMs
    timer = setInterval(() => void pollNow(), interval)
  }

  /** A status event wants a fresh read quickly; collapse bursts into one poll. */
  function pollSoon(): void {
    if (disposed || due !== null) {
      return
    }
    due = setTimeout(() => {
      due = null
      void pollNow()
    }, 250)
  }

  orca.panels.handle('monitor.snapshot', async () => {
    // The first open triggers the very first poll, so a quiet worker still answers with data.
    if (snapshot === null) {
      await pollNow()
    }
    return { snapshot }
  })
  orca.panels.handle('monitor.refresh', async () => ({ snapshot: await pollNow() }))
  orca.panels.handle('monitor.select', async (input: { sessionId: string | null }) => {
    // A session the person picked by hand wins over Orca's own choice; null releases it.
    pinnedSessionId = input.sessionId === null ? null : canonicalPiSessionId(input.sessionId)
    return { snapshot: await pollNow() }
  })
  orca.panels.handle('prices.sync', async () => syncPriceBookSnapshot(orca.storage))

  disposables.push(
    orca.events.on('agent.status.changed', async (payload) => {
      if (payload.sessionId) {
        if (settingsReady !== null) {
          await settingsReady
        }
        if (disposed) {
          return
        }
        const rawId = canonicalPiSessionId(payload.sessionId)
        // Status events speak Orca session ids for agents such as omp, while the host lists and
        // native rows use the agent's own id. Resolve that one id through the same read-only map.
        const identities = await orcaSessionIdentities(
          settings.orcaSessionDbPath || defaultOrcaSessionDbPath(),
          [rawId]
        )
        const sessionId = identities[0]?.nativeId ?? rawId
        const current = panes.get(sessionId)
        if (current === undefined || payload.receivedAt >= current.stateStartedAt) {
          panes.set(sessionId, { state: payload.state, stateStartedAt: payload.receivedAt })
        }
        // The pane changed: it is the session the person just worked in, so the panel follows.
        const seen = activity.get(sessionId) ?? 0
        if (payload.receivedAt >= seen) {
          activity.set(sessionId, payload.receivedAt)
        }
      }
      pollSoon()
    })
  )
  disposables.push(
    orca.settings.onDidChange(() => {
      void readSettings(orca).then((next) => {
        if (disposed) {
          return
        }
        settings = next
        restartTimer()
        pollSoon()
      })
    })
  )

  // The settings decide which agent stores are read, so they come first; the first poll
  // waits for this promise (see pollOnce) and can therefore never read the wrong store.
  settingsReady = (async () => {
    settings = await readSettings(orca)
    orca.log(
      `agent-token-monitor: sources opencode=${settings.opencodeDbPath || defaultOpencodeDbPath()} pi=${
        settings.piSessionsDir || defaultPiSessionsDir()
      } omp=${settings.ompSessionsDir || defaultOmpSessionsDir()} orca=${
        settings.orcaSessionDbPath || defaultOrcaSessionDbPath() || 'unavailable'
      }`
    )
  })()
  void settingsReady.then(() => {
    if (disposed) {
      return
    }
    restartTimer()
    void pollNow()
  })

  cleanup = () => {
    disposed = true
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    if (due !== null) {
      clearTimeout(due)
      due = null
    }
    for (const disposable of disposables) {
      try {
        disposable.dispose()
      } catch {
        // Already gone with the worker.
      }
    }
  }
}

let cleanup: (() => void) | null = null

/** Orca awaits this before the worker stops, so timers never outlive it. */
export function deactivate(): void {
  cleanup?.()
  cleanup = null
}
