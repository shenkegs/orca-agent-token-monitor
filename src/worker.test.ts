// Runs src/worker.ts's activate(orca) against a mock host that answers the history and pane
// reads, like `orca plugin test .` does in Node with Orca's own runtime.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const NOW = Date.now()

/** Keep the real agent stores out of these tests: every source points at nothing. */
const NO_SOURCES = {
  opencodeDbPath: 'C:/nonexistent/opencode.db',
  piSessionsDir: 'C:/nonexistent/pi-sessions',
  ompSessionsDir: 'C:/nonexistent/omp-sessions',
  orcaSessionDbPath: 'C:/nonexistent/agent-session-domain.db'
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'ses_a',
    agent: 'opencode',
    title: 'Fix the login form',
    workspaceId: 'ws_1',
    hostId: 'local',
    branch: 'main',
    createdAt: NOW - 600_000,
    updatedAt: NOW,
    messageCount: 3,
    totalTokens: 1200,
    running: true,
    ...overrides
  }
}

function history(sessions: unknown[], truncated = false) {
  return { sessions, truncated }
}

function writeOrcaDb(
  dbPath: string,
  records: readonly { sessionId: string; recordJson: string }[]
): void {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)')
    const insert = db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)')
    for (const record of records) {
      insert.run(record.sessionId, record.recordJson)
    }
  } finally {
    db.close()
  }
}

test('reads Agent Session History, groups by agent and reports a live status bar', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([session()]),
      'agents.list': {
        agents: [
          {
            terminalId: 't1',
            title: 'opencode',
            agent: 'opencode',
            state: 'working',
            stateStartedAt: NOW,
            sessionId: 'ses_a'
          }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  // Always stop the worker, even when an assertion fails: its poll timer would keep the
  // test process alive and hide the failure.
  try {
    const first = (await worker.request('monitor.refresh')).snapshot
    assert.equal(first?.sessionCount, 1)
    assert.equal(first?.agents[0]?.agent, 'opencode')
    assert.equal(first?.agents[0]?.workingCount, 1)
    assert.equal(first?.agents[0]?.sessions[0]?.state, 'working')
    assert.equal(first?.focused?.sessionId, 'ses_a', 'the pane session is the subject')
    assert.equal(first?.focusSource, 'pane')

    // More messages and tokens on the next read become a positive speed.
    host.respond('agent.listSessions', history([session({ totalTokens: 5200, messageCount: 6 })]))
    await new Promise((resolve) => setTimeout(resolve, 30))
    const second = (await worker.request('monitor.refresh')).snapshot
    assert.ok(second !== null && second.totalSpeed > 0, 'a token delta over time is a speed')
    assert.equal(second?.agents[0]?.sessions[0]?.messageCount, 6)
    assert.ok(host.callsOf('statusBar.update').length > 0, 'the status bar heard the poll')
  } finally {
    await worker.deactivate()
  }
})

test('an agent status event flips the session state', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([session({ running: false })]),
      'agents.list': { agents: [] }
    }
  })
  const worker = await mountWorker(main, { host, events: ['agent.status.changed'] })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.agents[0]?.sessions[0]?.state, 'idle')
    assert.equal(before?.focused?.state, 'idle')

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      paneKey: 'pane_1',
      sessionId: 'ses_a',
      state: 'working',
      receivedAt: NOW + 1000
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.agents[0]?.sessions[0]?.state, 'working')
    assert.equal(after?.focused?.state, 'working')
  } finally {
    await worker.deactivate()
  }
})

test('several agents share one snapshot', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([
        session(),
        session({ sessionId: 'ses_b', agent: 'omp', title: 'Refactor the parser', totalTokens: 18400 }),
        session({ sessionId: 'ses_c', agent: 'pi', title: 'Write release notes', totalTokens: 900, running: false })
      ]),
      'agents.list': { agents: [] }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    const agents = snap?.agents.map((group) => group.agent).sort() ?? []
    assert.deepEqual(agents, ['omp', 'opencode', 'pi'])
    assert.equal(snap?.sessionCount, 3)
    assert.equal(snap?.agents.find((group) => group.agent === 'omp')?.totalTokens, 18400)
    assert.equal(snap?.focused?.agent, 'opencode', 'the most recent session is the subject')
  } finally {
    await worker.deactivate()
  }
})

test('omp transcript usage merges with the host row by session uuid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-omp-'))
  const sessionId = '55555555-5555-4555-8555-555555555555'
  const folder = join(dir, '--P--My_Workspace-demo--')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `2026-11-30T10-00-00-000Z_${sessionId}.jsonl`)
  const now = Date.now()
  const lines = [
    { type: 'title', v: 1, title: 'Native omp title' },
    { type: 'session', version: 3, id: sessionId, cwd: 'P:/work' },
    {
      type: 'message',
      timestamp: new Date(now).toISOString(),
      message: {
        role: 'assistant',
        provider: 'acme',
        model: 'gpt-x',
        duration: 1000,
        ttft: 100,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.01 } }
      }
    }
  ]
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, ompSessionsDir: dir },
    results: {
      'agent.listSessions': history([
        session({ sessionId, agent: 'omp', title: 'Host omp title', totalTokens: 999, messageCount: 99 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'omp', agent: 'omp', state: 'working', stateStartedAt: now, sessionId }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    assert.equal(snap?.sessionCount, 1, 'native and host rows are one session')
    assert.equal(snap?.focused?.sessionId, sessionId)
    assert.equal(snap?.focused?.title, 'Native omp title')
    assert.equal(snap?.focused?.workspaceId, 'ws_1')
    assert.equal(snap?.focused?.branch, 'main')
    assert.equal(snap?.focused?.file, file)
    assert.equal(snap?.focused?.inputTokens, 10)
    assert.equal(snap?.focused?.outputTokens, 5)
    assert.equal(snap?.focused?.totalTokens, 15)
    assert.equal(snap?.focused?.lastStepRate, 5)
    assert.equal(snap?.focused?.modelUsage?.[0]?.model, 'acme/gpt-x')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pi transcript usage merges with the host row through the Orca id map', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-pi-map-'))
  const nativeId = '11111111-1111-4111-8111-111111111111'
  const orcaId = 'orca-pi-session'
  const sessionsDir = join(dir, 'sessions')
  const folder = join(sessionsDir, '--P--My_Workspace-demo--')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `2026-12-01T10-00-00-000Z_${nativeId}.jsonl`)
  const now = Date.now()
  const lines = [
    { type: 'session', version: 3, id: nativeId, cwd: 'P:/work' },
    {
      type: 'message',
      timestamp: new Date(now - 1000).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: 'Native Pi title' }] }
    },
    {
      type: 'message',
      timestamp: new Date(now).toISOString(),
      message: {
        role: 'assistant',
        model: 'stepfun-cn/step-5',
        usage: { input: 100, output: 40, cacheRead: 900, cacheWrite: 0, totalTokens: 1040, cost: { total: 0.01 } }
      }
    }
  ]
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  const orcaDb = join(dir, 'agent-session-domain.db')
  writeOrcaDb(orcaDb, [
    {
      sessionId: orcaId,
      recordJson: JSON.stringify({ provider: 'pi', providerHandleChain: [{ handle: { nativeId: file } }] })
    }
  ])
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, piSessionsDir: sessionsDir, orcaSessionDbPath: orcaDb },
    results: {
      'agent.listSessions': history([
        session({ sessionId: orcaId, agent: 'pi', title: 'Host Pi title', totalTokens: 999, messageCount: 99 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'pi', agent: 'pi', state: 'working', stateStartedAt: now, sessionId: file }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    assert.equal(snap?.sessionCount, 1, 'mapped native and host rows are one session')
    assert.equal(snap?.focused?.sessionId, orcaId, 'the panel keeps Orca id for selection and resume')
    assert.equal(snap?.focusSource, 'pane', 'the pi transcript path still identifies the mapped pane')
    assert.equal(snap?.focused?.nativeSessionId, nativeId, 'the native id stays available for source reads')
    assert.equal(snap?.focused?.title, 'Native Pi title')
    assert.equal(snap?.focused?.workspaceId, 'ws_1')
    assert.equal(snap?.focused?.branch, 'main')
    assert.equal(snap?.focused?.file, file)
    assert.equal(snap?.focused?.inputTokens, 100)
    assert.equal(snap?.focused?.outputTokens, 40)
    assert.equal(snap?.focused?.totalTokens, 1040)
    assert.equal(snap?.focused?.modelUsage?.[0]?.model, 'stepfun-cn/step-5')
    assert.equal(snap?.steps.length, 1)
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp status events resolve Orca ids to the native session id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-omp-event-map-'))
  const orcaDb = join(dir, 'agent-session-domain.db')
  const piId = '33333333-3333-4333-8333-333333333333'
  const ompId = '44444444-4444-4444-8444-444444444444'
  const orcaOmpId = '5cf1c4d6-c8c9-44d9-8009-a9958741d58d'
  const now = Date.now()
  writeOrcaDb(orcaDb, [
    {
      sessionId: orcaOmpId,
      recordJson: JSON.stringify({ provider: 'omp', providerHandleChain: [{ handle: { nativeId: ompId } }] })
    }
  ])
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, orcaSessionDbPath: orcaDb },
    results: {
      'agent.listSessions': history([
        session({ sessionId: piId, agent: 'pi', title: 'Pi history', updatedAt: now }),
        session({ sessionId: ompId, agent: 'omp', title: 'OMP history', updatedAt: now - 1000 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'pi', agent: 'pi', state: 'working', stateStartedAt: now, sessionId: piId },
          { terminalId: 't2', title: 'omp', agent: 'omp', state: 'done', stateStartedAt: now - 1000, sessionId: ompId }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host, events: ['agent.status.changed'] })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.focused?.sessionId, piId)

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      paneKey: 'pane_omp',
      sessionId: orcaOmpId,
      state: 'working',
      receivedAt: now + 1000
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.focused?.sessionId, ompId, 'the Orca event id follows the native omp row')
    assert.equal(after?.focused?.state, 'working')

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      paneKey: 'pane_omp',
      sessionId: orcaOmpId,
      state: 'done',
      receivedAt: now + 500
    })
    const stale = (await worker.request('monitor.refresh')).snapshot
    assert.equal(stale?.focused?.state, 'working', 'an older event cannot overwrite newer pane activity')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp event state survives when host rows keep Orca ids', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-omp-event-orca-row-'))
  const nativeId = '66666666-6666-4666-8666-666666666666'
  const orcaId = 'orca-omp-session'
  const folder = join(dir, '--P--My_Workspace-demo--')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `2026-12-01T12-00-00-000Z_${nativeId}.jsonl`)
  const now = Date.now()
  const lines = [
    { type: 'title', v: 1, title: 'Native omp title' },
    { type: 'session', version: 3, id: nativeId, cwd: 'P:/work' },
    {
      type: 'message',
      timestamp: new Date(now).toISOString(),
      message: {
        role: 'assistant',
        provider: 'acme',
        model: 'gpt-x',
        duration: 1000,
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.01 } }
      }
    }
  ]
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  const orcaDb = join(dir, 'agent-session-domain.db')
  writeOrcaDb(orcaDb, [
    {
      sessionId: orcaId,
      recordJson: JSON.stringify({ provider: 'omp', providerHandleChain: [{ handle: { nativeId } }] })
    }
  ])
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, ompSessionsDir: dir, orcaSessionDbPath: orcaDb },
    results: {
      'agent.listSessions': history([
        session({ sessionId: orcaId, agent: 'omp', title: 'Host omp title', totalTokens: 999, messageCount: 99 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'omp', agent: 'omp', state: 'done', stateStartedAt: now - 1000, sessionId: orcaId }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host, events: ['agent.status.changed'] })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.focused?.sessionId, orcaId)
    assert.equal(before?.focused?.nativeSessionId, nativeId)
    assert.equal(before?.focused?.state, 'done')

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      paneKey: 'pane_omp',
      sessionId: orcaId,
      state: 'working',
      receivedAt: now + 1000
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.focused?.sessionId, orcaId)
    assert.equal(after?.focused?.nativeSessionId, nativeId)
    assert.equal(after?.focused?.state, 'working', 'the newer native-keyed event state wins')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pi pane transcript paths focus the native pi session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-pi-pane-path-'))
  const nativeId = '33333333-3333-4333-8333-333333333333'
  const ompId = '44444444-4444-4444-8444-444444444444'
  const sessionsDir = join(dir, 'sessions')
  const folder = join(sessionsDir, '--P--My_Workspace-demo--')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `2026-12-01T12-00-00-000Z_${nativeId}.jsonl`)
  const now = Date.now()
  const lines = [
    { type: 'session', version: 3, id: nativeId, cwd: 'P:/work' },
    {
      type: 'message',
      timestamp: new Date(now - 1000).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: 'Current Pi title' }] }
    },
    {
      type: 'message',
      timestamp: new Date(now).toISOString(),
      message: {
        role: 'assistant',
        model: 'stepfun-cn/step-5',
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.001 } }
      }
    }
  ]
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, piSessionsDir: sessionsDir },
    results: {
      'agent.listSessions': history([
        session({ sessionId: nativeId, agent: 'pi', title: 'Pi history', updatedAt: now }),
        session({ sessionId: ompId, agent: 'omp', title: 'OMP history', updatedAt: now - 1000 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'pi', agent: 'pi', state: 'working', stateStartedAt: now, sessionId: file },
          { terminalId: 't2', title: 'omp', agent: 'omp', state: 'done', stateStartedAt: now - 1000, sessionId: ompId }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host, events: ['agent.status.changed'] })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    assert.equal(snap?.sessionCount, 2)
    assert.equal(snap?.focused?.sessionId, nativeId, 'the pi pane path resolves to the native pi id')
    assert.equal(snap?.focused?.title, 'Current Pi title')
    assert.equal(snap?.focusSource, 'pane')

    await worker.emit('agent.status.changed', {
      workspaceId: 'ws_1',
      paneKey: 'pane_1',
      sessionId: file,
      state: 'working',
      receivedAt: now + 1000
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.focused?.sessionId, nativeId, 'pi status events use the same canonical id')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('recent history rows merge through the Orca map even when no pane is listed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-pi-history-map-'))
  const nativeId = '22222222-2222-4222-8222-222222222222'
  const orcaId = 'orca-pi-history-session'
  const sessionsDir = join(dir, 'sessions')
  const folder = join(sessionsDir, '--P--My_Workspace-demo--')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `2026-12-01T11-00-00-000Z_${nativeId}.jsonl`)
  const now = Date.now()
  const lines = [
    { type: 'session', version: 3, id: nativeId, cwd: 'P:/work' },
    {
      type: 'message',
      timestamp: new Date(now - 1000).toISOString(),
      message: { role: 'user', content: [{ type: 'text', text: 'History Pi title' }] }
    },
    {
      type: 'message',
      timestamp: new Date(now).toISOString(),
      message: {
        role: 'assistant',
        model: 'stepfun-cn/step-5',
        usage: { input: 30, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 50, cost: { total: 0.001 } }
      }
    }
  ]
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  const orcaDb = join(dir, 'agent-session-domain.db')
  writeOrcaDb(orcaDb, [
    {
      sessionId: orcaId,
      recordJson: JSON.stringify({ provider: 'pi', providerHandleChain: [{ handle: { nativeId: file } }] })
    }
  ])
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, piSessionsDir: sessionsDir, orcaSessionDbPath: orcaDb },
    results: {
      'agent.listSessions': history([
        session({ sessionId: orcaId, agent: 'pi', title: 'Host history title', totalTokens: 999, messageCount: 99 })
      ]),
      'agents.list': { agents: [] }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    assert.equal(snap?.sessionCount, 1, 'history native and host rows are one session')
    assert.equal(snap?.focused?.sessionId, orcaId)
    assert.equal(snap?.focused?.nativeSessionId, nativeId)
    assert.equal(snap?.focused?.title, 'History Pi title')
    assert.equal(snap?.focused?.totalTokens, 50)
    assert.equal(snap?.focusSource, 'recent')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opencode steps merge by native id while the panel keeps the Orca id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'atm-worker-opencode-map-'))
  const nativeId = 'ses_native'
  const orcaId = 'orca-opencode-session'
  const opencodeDb = join(dir, 'opencode.db')
  const now = Date.now()
  const db = new DatabaseSync(opencodeDb)
  try {
    db.exec(`CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, title TEXT, model TEXT, cost REAL,
      tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0,
      tokens_reasoning INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
      tokens_cache_write INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL)`)
    db.exec(`CREATE TABLE session_message (
      id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
      time_created INTEGER, time_updated INTEGER, data TEXT)`)
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, 0, 100, 50, 10, 2000, 0, ?)').run(
      nativeId,
      'Native OpenCode title',
      'null',
      now
    )
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm1',
      nativeId,
      'assistant',
      1,
      now - 3000,
      now - 900,
      JSON.stringify({
        time: { created: now - 3000, firstToken: now - 2600, streamed: now - 1000, completed: now - 900 },
        tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 2000, write: 0 } },
        model: { id: 'u-plan/u2-flash' },
        cost: 0.002
      })
    )
  } finally {
    db.close()
  }
  const orcaDb = join(dir, 'agent-session-domain.db')
  writeOrcaDb(orcaDb, [
    {
      sessionId: orcaId,
      recordJson: JSON.stringify({ provider: 'opencode2', providerHandleChain: [{ handle: { nativeId } }] })
    }
  ])
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: { ...NO_SOURCES, opencodeDbPath: opencodeDb, orcaSessionDbPath: orcaDb },
    results: {
      'agent.listSessions': history([
        session({ sessionId: orcaId, agent: 'opencode2', title: 'Host OpenCode title', totalTokens: 999, messageCount: 99 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'opencode', agent: 'opencode2', state: 'working', stateStartedAt: now, sessionId: orcaId }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const snap = (await worker.request('monitor.refresh')).snapshot
    assert.equal(snap?.sessionCount, 1, 'mapped native and host rows are one session')
    assert.equal(snap?.focused?.sessionId, orcaId)
    assert.equal(snap?.focused?.nativeSessionId, nativeId)
    assert.equal(snap?.focused?.title, 'Native OpenCode title')
    assert.equal(snap?.focused?.totalTokens, 2160)
    assert.equal(snap?.focused?.modelUsage?.[0]?.model, 'u-plan/u2-flash')
    assert.equal(snap?.steps.length, 1)
    assert.equal(snap?.focused?.lastStepRate, 30, 'steps are read with the native id')
  } finally {
    await worker.deactivate()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('switching panes moves the panel to the session the person is on', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([
        session({ sessionId: 'ses_a', title: 'First', updatedAt: NOW }),
        session({ sessionId: 'ses_b', agent: 'omp', title: 'Second', updatedAt: NOW - 1000 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'one', agent: 'opencode', state: 'working', stateStartedAt: NOW, sessionId: 'ses_a' }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.focused?.sessionId, 'ses_a')

    // The person switches to the other session's pane. Orca now lists it first.
    host.respond('agents.list', {
      agents: [
        { terminalId: 't2', title: 'two', agent: 'omp', state: 'working', stateStartedAt: NOW + 1000, sessionId: 'ses_b' },
        { terminalId: 't1', title: 'one', agent: 'opencode', state: 'working', stateStartedAt: NOW, sessionId: 'ses_a' }
      ]
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.focused?.sessionId, 'ses_b', 'the panel followed the switch')
  } finally {
    await worker.deactivate()
  }
})

test('a pane of a workspace the person left cannot keep the panel', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([
        session({ sessionId: 'ses_a', title: 'Old workspace', updatedAt: NOW - 10_000 }),
        session({ sessionId: 'ses_b', agent: 'omp', title: 'New workspace', updatedAt: NOW })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'one', agent: 'opencode', state: 'working', stateStartedAt: NOW, sessionId: 'ses_a' }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.focused?.sessionId, 'ses_a')

    // The person switched workspaces: Orca lists the other workspace's agents only.
    host.respond('agents.list', {
      agents: [
        { terminalId: 't2', title: 'two', agent: 'omp', state: 'working', stateStartedAt: NOW, sessionId: 'ses_b' }
      ]
    })
    const after = (await worker.request('monitor.refresh')).snapshot
    assert.equal(after?.focused?.sessionId, 'ses_b', 'the old workspace let the panel go')
  } finally {
    await worker.deactivate()
  }
})

test('a session picked by hand is the panel subject until it is released', async () => {
  const host = mockHost({
    capabilities: ['history:read', 'agent:read', 'settings:own'],
    settings: NO_SOURCES,
    results: {
      'agent.listSessions': history([
        session({ sessionId: 'ses_a', title: 'First', updatedAt: NOW }),
        session({ sessionId: 'ses_b', agent: 'omp', title: 'Second', updatedAt: NOW - 1000 })
      ]),
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'one', agent: 'opencode', state: 'working', stateStartedAt: NOW, sessionId: 'ses_a' }
        ]
      }
    }
  })
  const worker = await mountWorker(main, { host })
  try {
    const before = (await worker.request('monitor.refresh')).snapshot
    assert.equal(before?.focused?.sessionId, 'ses_a')
    assert.equal(before?.pinnedSessionId, null, 'nothing is pinned at first')

    const pinned = (await worker.request('monitor.select', { sessionId: 'ses_b' })).snapshot
    assert.equal(pinned?.focused?.sessionId, 'ses_b', 'the picked session is the subject')
    assert.equal(pinned?.pinnedSessionId, 'ses_b')

    // Orca moves on; the pick still wins.
    host.respond('agents.list', {
      agents: [
        { terminalId: 't2', title: 'two', agent: 'omp', state: 'working', stateStartedAt: NOW + 1000, sessionId: 'ses_b' },
        { terminalId: 't1', title: 'one', agent: 'opencode', state: 'working', stateStartedAt: NOW, sessionId: 'ses_a' }
      ]
    })
    const still = (await worker.request('monitor.refresh')).snapshot
    assert.equal(still?.focused?.sessionId, 'ses_b', 'the pick outranks Orca')

    // Releasing it hands the choice back to Orca.
    const released = (await worker.request('monitor.select', { sessionId: null })).snapshot
    assert.equal(released?.pinnedSessionId, null)
    assert.equal(released?.focused?.sessionId, 'ses_b', 'Orca picks again')
  } finally {
    await worker.deactivate()
  }
})
