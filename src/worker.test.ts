// Runs src/worker.ts's activate(orca) against a mock host that answers the history and pane
// reads, like `orca plugin test .` does in Node with Orca's own runtime.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const NOW = Date.now()

/** Keep the real agent stores out of these tests: every source points at nothing. */
const NO_SOURCES = {
  opencodeDbPath: 'C:/nonexistent/opencode.db',
  piSessionsDir: 'C:/nonexistent/pi-sessions',
  ompSessionsDir: 'C:/nonexistent/omp-sessions'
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
