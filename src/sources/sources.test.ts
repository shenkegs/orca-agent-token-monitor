// Unit tests for the native session sources: real fixture files and fixture SQLite
// databases, no Orca host involved.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, test } from 'orca/testing'
import { ompModelUsage, ompSessions, ompSteps } from './omp'
import { orcaSessionIdentities } from './orca'
import { opencodeSessions, opencodeSteps } from './opencode'
import { piSessions, piSteps, piModelUsage } from './pi'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'atm-sources-'))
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

test('pi: sums per-message usage from a transcript', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const lines = [
      {
        type: 'message',
        timestamp: '2026-11-20T10:00:00.000Z',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Fix the flaky test please' }]
        }
      },
      {
        type: 'message',
        timestamp: '2026-11-20T10:00:05.000Z',
        message: {
          role: 'assistant',
          model: 'u-plan/u2-flash',
          usage: { input: 100, output: 40, cacheRead: 900, cacheWrite: 0, totalTokens: 1040 }
        }
      },
      {
        type: 'message',
        timestamp: '2026-11-20T10:00:09.000Z',
        message: {
          role: 'assistant',
          model: 'u-plan/u2-flash',
          usage: { input: 50, output: 60, cacheRead: 1000, cacheWrite: 0, totalTokens: 1110 }
        }
      },
      { type: 'message', timestamp: '2026-11-20T10:00:09.100Z', message: { role: 'toolResult' } }
    ]
    writeFileSync(
      join(folder, '2026-11-20T10-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl'),
      lines.map((line) => JSON.stringify(line)).join('\n')
    )

    const rows = await piSessions(dir)
    assert.equal(rows.length, 1)
    const row = rows[0]!
    assert.equal(row.agent, 'pi')
    assert.equal(row.sessionId, '11111111-1111-4111-8111-111111111111')
    assert.equal(row.title, 'Fix the flaky test please')
    assert.equal(row.model, 'u-plan/u2-flash')
    assert.equal(row.totalTokens, 100 + 40 + 900 + 0 + 50 + 60 + 1000)
    assert.equal(row.generatedTokens, 100)
    assert.equal(row.messages, 4)
    assert.equal(typeof row.file, 'string', 'the transcript path is kept for step reads')

    const steps = await piSteps(row.file!)
    assert.equal(steps.length, 2)
    assert.equal(steps[0]!.input, 100)
    assert.equal(steps[1]!.output, 60)
    assert.equal(steps[0]!.model, 'u-plan/u2-flash')
    assert.equal(steps[1]!.rate, null, 'the transcript has no stream timing')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pi: keeps every step and separates reasoning from output', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const lines = [
      {
        type: 'message',
        timestamp: '2026-11-20T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'Many steps' }] }
      },
      ...Array.from({ length: 35 }, (_, index) => ({
        type: 'message',
        timestamp: new Date(Date.parse('2026-11-20T10:00:01.000Z') + index * 1000).toISOString(),
        message: {
          role: 'assistant',
          model: 'u-plan/u2-flash',
          durationMs: 1000,
          usage: {
            input: 10,
            output: 20,
            reasoning: 5,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 30
          }
        }
      }))
    ]
    writeFileSync(
      join(folder, '2026-11-20T10-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl'),
      lines.map((line) => JSON.stringify(line)).join('\n')
    )

    const rows = await piSessions(dir)
    const row = rows[0]!
    assert.equal(row.outputTokens, 35 * 15, 'reasoning is split out of pi output')
    assert.equal(row.reasoningTokens, 35 * 5)
    assert.equal(row.generatedTokens, 35 * 20, 'speed still counts all generated tokens')
    assert.equal(row.totalTokens, 35 * 30, 'splitting reasoning does not change consumed tokens')

    const steps = await piSteps(row.file!)
    assert.equal(steps.length, 35, 'the source keeps every assistant usage entry')
    assert.equal(steps[0]!.output, 15)
    assert.equal(steps[0]!.reasoning, 5)
    assert.equal(steps[0]!.rate, 20, 'pi speed counts all generated tokens over the reported duration')

    const models = await piModelUsage(row.file!)
    assert.equal(models[0]!.output, 35 * 15)
    assert.equal(models[0]!.reasoning, 35 * 5)
    assert.equal(models[0]!.steps, 35)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opencode: reads token columns and streaming state from the store', async () => {
  const dir = tempDir()
  try {
    const dbPath = join(dir, 'opencode.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec(`CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, title TEXT, model TEXT, cost REAL,
        tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0,
        tokens_reasoning INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
        tokens_cache_write INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL)`)
      db.exec(`CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
        time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)`)
      const now = Date.now()
      db.prepare(
        `INSERT INTO session_v2 VALUES ('ses_demo', 'Refactor the parser', '{"id":"u-plan/u2-flash"}', 0.25, 1000, 200, 100, 5000, 0, ?)`
      ).run(now)
      // A session without any message rows: the session table's columns are the only source.
      db.prepare(
        `INSERT INTO session_v2 VALUES ('ses_legacy', 'Older session', '{"id":"legacy-model"}', 0, 10, 5, 1, 0, 0, ?)`
      ).run(now - 1000)
      const insert = db.prepare(
        'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      insert.run('m1', 'ses_demo', 'user', 1, now - 1000, now - 1000, '{}')
      insert.run(
        'm2',
        'ses_demo',
        'assistant',
        2,
        now - 500,
        now,
        JSON.stringify({ time: { created: now - 500, completed: null } })
      )
      insert.run(
        'm3',
        'ses_demo',
        'assistant',
        3,
        now - 300,
        now - 200,
        JSON.stringify({
          time: { created: now - 3000, firstToken: now - 2600, streamed: now - 1000, completed: now - 900 },
          tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 2000, write: 0 } },
          model: { id: 'u-plan/u2-flash', providerID: 'magpie' },
          cost: 0.002
        })
      )
    } finally {
      db.close()
    }

    const rows = await opencodeSessions(dbPath)
    assert.equal(rows.length, 2)
    const row = rows[0]!
    assert.equal(row.sessionId, 'ses_demo')
    assert.equal(row.agent, 'opencode')
    assert.equal(row.title, 'Refactor the parser')
    assert.equal(row.model, 'u-plan/u2-flash')
    // Token totals come from the message rows, so they move while a turn streams.
    assert.equal(row.totalTokens, 100 + 50 + 10 + 2000)
    assert.equal(row.generatedTokens, 60)
    assert.equal(row.messages, 3)
    assert.equal(row.streaming, false, 'the newest message finished')
    assert.equal(row.cost, 0.25)

    const legacy = rows.find((item) => item.sessionId === 'ses_legacy')
    assert.equal(legacy?.totalTokens, 16, 'a session without messages falls back to its columns')
    assert.equal(legacy?.model, 'legacy-model')

    const steps = await opencodeSteps(dbPath, 'ses_demo')
    assert.equal(steps.length, 1, 'only finished steps make the list')
    const step = steps[0]!
    assert.equal(step.input, 100)
    assert.equal(step.output, 50)
    assert.equal(step.reasoning, 10)
    assert.equal(step.cacheRead, 2000)
    assert.equal(Math.round(step.rate ?? 0), Math.round((60 * 1000) / 2000))
    assert.equal(step.ttftMs, 400)
    assert.equal(step.cost, 0.002)
    assert.equal(step.model, 'u-plan/u2-flash', 'a step knows which model answered it')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opencode: a session outside the newest limit is still read when named', async () => {
  const dir = tempDir()
  const target = 'ses_old'
  try {
    const dbPath = join(dir, 'opencode.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec(`CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, title TEXT, model TEXT, cost REAL,
        tokens_input INTEGER NOT NULL DEFAULT 0, tokens_output INTEGER NOT NULL DEFAULT 0,
        tokens_reasoning INTEGER NOT NULL DEFAULT 0, tokens_cache_read INTEGER NOT NULL DEFAULT 0,
        tokens_cache_write INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL)`)
      const now = Date.now()
      // More sessions than the source reads in one poll, so the oldest one is outside it.
      const insert = db.prepare(
        'INSERT INTO session_v2 VALUES (?, ?, ?, 0, 10, 5, 1, 0, 0, ?)'
      )
      for (let index = 0; index < 45; index += 1) {
        insert.run(`ses_${index}`, `Session ${index}`, 'null', now - index * 1000)
      }
      insert.run(target, 'The session the person is on', 'null', now - 100_000)
    } finally {
      db.close()
    }

    const newest = await opencodeSessions(dbPath)
    assert.equal(newest.length, 40, 'only the newest sessions are read by default')
    assert.equal(
      newest.some((row) => row.sessionId === target),
      false,
      'the old session is outside the limit'
    )

    // Orca names the session the person is on, so it is read anyway.
    const named = await opencodeSessions(dbPath, [target])
    const found = named.find((row) => row.sessionId === target)
    assert.ok(found !== undefined, 'the named session is read even when it is old')
    assert.equal(found?.title, 'The session the person is on')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opencode: keeps every finished step', async () => {
  const dir = tempDir()
  try {
    const dbPath = join(dir, 'opencode.db')
    const db = new DatabaseSync(dbPath)
    try {
      db.exec(`CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
        seq INTEGER NOT NULL, data TEXT NOT NULL)`)
      const insert = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?)')
      for (let index = 0; index < 35; index += 1) {
        insert.run(
          `m${index}`,
          'ses_many',
          'assistant',
          index,
          JSON.stringify({
            time: { created: index * 1000, streamed: index * 1000 + 100, completed: index * 1000 + 200 },
            tokens: { input: 10, output: 20, reasoning: 5, cache: { read: 0, write: 0 } },
            model: { id: 'u-plan/u2-flash' }
          })
        )
      }
    } finally {
      db.close()
    }
    const steps = await opencodeSteps(dbPath, 'ses_many')
    assert.equal(steps.length, 35, 'the source keeps every finished assistant message')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp: reads a session transcript for usage, steps and models', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const path = join(
      folder,
      '2026-11-30T10-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl'
    )
    const title = 'Refactor the parser'
    const lines = [
      { type: 'title', v: 1, title, updatedAt: '2026-11-30T10:00:00.000Z' },
      { type: 'session', version: 3, id: '11111111-1111-4111-8111-111111111111', cwd: 'P:/work' },
      {
        type: 'message',
        timestamp: '2026-11-30T10:00:01.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'Refactor the parser' }] }
      },
      {
        type: 'message',
        timestamp: '2026-11-30T10:00:02.000Z',
        message: {
          role: 'assistant',
          provider: 'acme',
          model: 'gpt-x',
          duration: 2000,
          ttft: 500,
          usage: {
            input: 800,
            output: 120,
            reasoningTokens: 20,
            cacheRead: 4000,
            cacheWrite: 0,
            totalTokens: 4920,
            cost: { total: 0.02 }
          }
        }
      },
      {
        type: 'message',
        timestamp: '2026-11-30T10:00:03.000Z',
        message: { role: 'toolResult', content: [{ type: 'text', text: 'done' }] }
      },
      {
        type: 'model_usage',
        timestamp: '2026-11-30T10:00:04.000Z',
        usage: { input: 9999, output: 9999, totalTokens: 19998 }
      },
      {
        type: 'message',
        timestamp: '2026-11-30T10:00:05.000Z',
        message: {
          role: 'assistant',
          provider: 'acme',
          model: 'gpt-x',
          duration: 1000,
          ttft: 200,
          usage: {
            input: 300,
            output: 80,
            reasoningTokens: 10,
            cacheRead: 5000,
            cacheWrite: 0,
            totalTokens: 5380,
            cost: { total: 0.01 }
          }
        }
      }
    ]
    // No trailing newline: the last complete record must still be counted.
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n'))

    const rows = await ompSessions(dir)
    assert.equal(rows.length, 1)
    const row = rows[0]!
    assert.equal(row.agent, 'omp')
    assert.equal(row.sessionId, '11111111-1111-4111-8111-111111111111')
    assert.equal(row.title, title)
    assert.equal(row.model, 'acme/gpt-x')
    assert.equal(row.inputTokens, 1100)
    assert.equal(row.outputTokens, 200)
    assert.equal(row.reasoningTokens, 30)
    assert.equal(row.cacheReadTokens, 9000)
    assert.equal(row.totalTokens, 1100 + 200 + 30 + 9000)
    assert.equal(row.generatedTokens, 200, 'omp speed counts output, not reasoning')
    assert.equal(row.messages, 3, 'tool results and background model usage are excluded')
    assert.equal(row.updatedAt, Date.parse('2026-11-30T10:00:05.000Z'))
    assert.equal(Math.round((row.cost ?? 0) * 100), 3)
    assert.equal(row.file, path)

    const steps = await ompSteps(path)
    assert.equal(steps.length, 2)
    assert.equal(Math.round(steps[0]!.rate ?? 0), 60, '120 output tokens over 2 s')
    assert.equal(Math.round(steps[1]!.rate ?? 0), 80, '80 output tokens over 1 s')
    assert.equal(steps[1]!.cost, 0.01)
    assert.equal(steps[0]!.model, 'acme/gpt-x')
    assert.equal(steps[0]!.ttftMs, 500)

    const models = await ompModelUsage(path)
    assert.equal(models.length, 1)
    assert.equal(models[0]!.model, 'acme/gpt-x')
    assert.equal(models[0]!.output, 200)
    assert.equal(models[0]!.reasoning, 30)
    assert.equal(models[0]!.steps, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp: keeps every step', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, '2026-11-30T10-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl')
    const lines = [
      { type: 'title', v: 1, title: 'Many steps', updatedAt: '2026-11-30T10:00:00.000Z' },
      { type: 'session', version: 3, id: '11111111-1111-4111-8111-111111111111', cwd: 'P:/work' },
      ...Array.from({ length: 35 }, (_, index) => ({
        type: 'message',
        timestamp: new Date(Date.parse('2026-11-30T10:00:01.000Z') + index * 1000).toISOString(),
        message: {
          role: 'assistant',
          provider: 'acme',
          model: 'gpt-x',
          duration: 100,
          usage: {
            input: 10,
            output: 20,
            reasoningTokens: 5,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 35,
            cost: { total: 0.01 }
          }
        }
      }))
    ]
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n'))
    const steps = await ompSteps(path)
    assert.equal(steps.length, 35, 'the source keeps every assistant usage entry')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp: incremental reads keep partial lines and count completed appends once', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, '2026-11-30T10-00-00-000Z_44444444-4444-4444-8444-444444444444.jsonl')
    const first = {
      type: 'message',
      timestamp: '2026-11-30T10:00:01.000Z',
      message: {
        role: 'assistant',
        model: 'gpt-x',
        duration: 1000,
        usage: { input: 10, output: 5, totalTokens: 15 }
      }
    }
    writeFileSync(path, `${JSON.stringify(first)}\n`)
    assert.equal((await ompSessions(dir))[0]?.outputTokens, 5)

    const second = {
      type: 'message',
      timestamp: '2026-11-30T10:00:02.000Z',
      message: {
        role: 'assistant',
        model: 'gpt-x',
        duration: 1000,
        usage: { input: 20, output: 7, totalTokens: 27 }
      }
    }
    const encoded = JSON.stringify(second)
    appendFileSync(path, encoded.slice(0, -1))
    assert.equal((await ompSessions(dir))[0]?.outputTokens, 5, 'a partial line is not counted')

    appendFileSync(path, '}\n')
    assert.equal((await ompSessions(dir))[0]?.outputTokens, 12, 'the completed append is counted')
    assert.equal((await ompSessions(dir))[0]?.outputTokens, 12, 'an unchanged file is not counted twice')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('omp: a session outside the newest transcripts is still read when named', async () => {
  const dir = tempDir()
  try {
    const target = '22222222-2222-4222-8222-222222222222'
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const lines = [
      { type: 'session', version: 3, id: target, cwd: 'P:/work' },
      {
        type: 'message',
        timestamp: '2026-11-30T10:00:02.000Z',
        message: { role: 'assistant', model: 'gpt-x', duration: 1000, usage: { input: 10, output: 5, totalTokens: 15 } }
      }
    ]
    writeFileSync(
      join(folder, `2026-11-30T10-00-00-000Z_${target}.jsonl`),
      lines.map((line) => JSON.stringify(line)).join('\n')
    )
    // A newer session, so the old one is outside the newest-first window.
    const newer = join(dir, '--P--My_Workspace-other--')
    mkdirSync(newer, { recursive: true })
    writeFileSync(
      join(newer, '2026-11-30T11-00-00-000Z_33333333-3333-4333-8333-333333333333.jsonl'),
      JSON.stringify({ type: 'session', version: 3, id: '33333333-3333-4333-8333-333333333333' })
    )

    const rows = await ompSessions(dir, [target])
    const found = rows.find((row) => row.sessionId === target)
    assert.ok(found !== undefined, 'the named session is read even when it is old')
    assert.equal(found?.outputTokens, 5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('orca: maps Orca session ids to native agent ids', async () => {
  const dir = tempDir()
  try {
    const dbPath = join(dir, 'agent-session-domain.db')
    const piPath =
      'C:\\Users\\demo\\.pi\\agent\\sessions\\--P--Work--\\2026-12-01T00-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl'
    writeOrcaDb(dbPath, [
      {
        sessionId: 'orca-pi',
        recordJson: JSON.stringify({
          provider: 'pi',
          providerHandleChain: [{ handle: { nativeId: piPath } }]
        })
      },
      {
        sessionId: 'orca-opencode',
        recordJson: JSON.stringify({
          provider: 'opencode2',
          providerHandleChain: [{ handle: { nativeId: 'ses_demo' } }]
        })
      },
      {
        sessionId: 'orca-omp',
        recordJson: JSON.stringify({
          provider: 'omp',
          providerHandleChain: [{ handle: { sessionId: '22222222-2222-4222-8222-222222222222' } }]
        })
      },
      {
        sessionId: 'not-requested',
        recordJson: JSON.stringify({
          provider: 'pi',
          providerHandleChain: [{ handle: { nativeId: piPath } }]
        })
      }
    ])

    const rows = await orcaSessionIdentities(dbPath, ['orca-pi', 'orca-opencode', 'orca-omp'])
    assert.equal(rows.length, 3)
    const pi = rows.find((row) => row.sessionId === 'orca-pi')
    assert.equal(pi?.agent, 'pi')
    assert.equal(pi?.nativeId, '11111111-1111-4111-8111-111111111111')
    const opencode = rows.find((row) => row.sessionId === 'orca-opencode')
    assert.equal(opencode?.agent, 'opencode')
    assert.equal(opencode?.nativeId, 'ses_demo')
    const omp = rows.find((row) => row.sessionId === 'orca-omp')
    assert.equal(omp?.agent, 'omp')
    assert.equal(omp?.nativeId, '22222222-2222-4222-8222-222222222222')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('orca: skips malformed records and missing native ids', async () => {
  const dir = tempDir()
  try {
    const dbPath = join(dir, 'agent-session-domain.db')
    writeOrcaDb(dbPath, [
      { sessionId: 'bad-json', recordJson: '{' },
      { sessionId: 'null-handle', recordJson: JSON.stringify({ provider: 'pi', providerHandleChain: [{ handle: null }] }) },
      { sessionId: 'empty-handle', recordJson: JSON.stringify({ provider: 'pi', providerHandleChain: [{ handle: { nativeId: '' } }] }) },
      { sessionId: 'no-chain', recordJson: JSON.stringify({ provider: 'pi', providerHandleChain: [] }) }
    ])

    assert.deepEqual(
      await orcaSessionIdentities(dbPath, ['bad-json', 'null-handle', 'empty-handle', 'no-chain']),
      []
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('orca: missing database or table is an empty source', async () => {
  const dir = tempDir()
  try {
    assert.deepEqual(await orcaSessionIdentities(null, ['orca-pi']), [])
    assert.deepEqual(await orcaSessionIdentities(join(dir, 'missing.db'), ['orca-pi']), [])
    const dbPath = join(dir, 'empty.db')
    const db = new DatabaseSync(dbPath)
    db.close()
    assert.deepEqual(await orcaSessionIdentities(dbPath, ['orca-pi']), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pi: a session outside the newest transcripts is still read when named', async () => {
  const dir = tempDir()
  try {
    const folder = join(dir, '--P--My_Workspace-demo--')
    mkdirSync(folder, { recursive: true })
    const target = '11111111-1111-4111-8111-111111111111'
    const start = Date.parse('2026-11-01T00:00:00.000Z')
    for (let index = 0; index < 41; index += 1) {
      const id = index === 0 ? target : `33333333-3333-4333-8333-${String(index).padStart(12, '0')}`
      const path = join(folder, `2026-11-01T00-00-00-000Z_${id}.jsonl`)
      writeFileSync(path, JSON.stringify({ type: 'session', version: 3, id }))
      const at = new Date(start + index * 1000)
      utimesSync(path, at, at)
    }

    const newest = await piSessions(dir)
    assert.equal(newest.length, 40)
    assert.equal(newest.some((row) => row.sessionId === target), false)
    const named = await piSessions(dir, [target])
    assert.equal(named.some((row) => row.sessionId === target), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
