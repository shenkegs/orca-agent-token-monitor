// opencode's own SQLite store: the session tables carry live token columns, and each
// assistant message carries its own usage and stream timings. Also serves opencode2,
// which writes the same database.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StepStat } from '../protocol'
import type { ModelUsage, RawSession } from './types'

const LIMIT = 40
/** A streaming assistant message older than this is stale (agent died mid-write). */
const STREAM_STALE_MS = 5 * 60_000

export function defaultOpencodeDbPath(): string {
  return join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
}

interface SqliteLike {
  prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown }
  close(): void
}

async function openSqlite(dbPath: string): Promise<SqliteLike | null> {
  try {
    const sqlite = await import('node:sqlite')
    return new sqlite.DatabaseSync(dbPath, { readOnly: true }) as unknown as SqliteLike
  } catch {
    return null
  }
}

interface SessionRow {
  id: string
  title: string
  model: string | null
  cost: number | null
  tokens_input: number | null
  tokens_output: number | null
  tokens_reasoning: number | null
  tokens_cache_read: number | null
  tokens_cache_write: number | null
  time_updated: number
}

interface MessageRow {
  sid: string
  t: string
  d: string
  n: number
}

interface MessageData {
  time?: {
    created?: number
    firstToken?: number
    streamed?: number
    completed?: number | null
  }
  tokens?: {
    input?: number
    output?: number
    reasoning?: number
    cache?: { read?: number; write?: number }
  }
  model?: { id?: string } | string
  cost?: number
}

function toMs(value: number): number {
  // opencode stores epoch milliseconds; guard against a seconds value from older builds.
  return value > 0 && value < 10_000_000_000 ? value * 1000 : value
}

function modelName(raw: string | null): string | null {
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as { id?: string }
    return typeof parsed.id === 'string' ? parsed.id : raw
  } catch {
    return raw
  }
}

export async function opencodeSessions(dbPath: string, extraIds: readonly string[] = []): Promise<RawSession[]> {
  if (!existsSync(dbPath)) {
    return []
  }
  const db = await openSqlite(dbPath)
  if (db === null) {
    return []
  }
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
        (row) => row.name
      )
    )
    // v2 tables are the current layout; the v1 pair still backs older sessions.
    const sessionSql = tables.has('session_v2')
      ? `SELECT id, title, model, cost, tokens_input, tokens_output, tokens_reasoning,
                tokens_cache_read, tokens_cache_write, time_updated
         FROM session_v2 ORDER BY time_updated DESC LIMIT ${LIMIT}`
      : null
    const legacySql = tables.has('session')
      ? `SELECT id, title, model, cost, tokens_input, tokens_output, tokens_reasoning,
                tokens_cache_read, tokens_cache_write, time_updated
         FROM session ORDER BY time_updated DESC LIMIT ${LIMIT}`
      : null
    const sessions: SessionRow[] = []
    if (sessionSql !== null) {
      sessions.push(...(db.prepare(sessionSql).all() as SessionRow[]))
    }
    if (legacySql !== null) {
      sessions.push(...(db.prepare(legacySql).all() as SessionRow[]))
    }
    // The newest sessions only: an older one can still be the one the person is looking at,
    // so the ones Orca names are read again by id.
    for (const id of extraIds) {
      if (sessions.some((session) => session.id === id)) {
        continue
      }
      const extra =
        (sessionSql === null
          ? null
          : (db.prepare(`SELECT id, title, model, cost, tokens_input, tokens_output, tokens_reasoning,
                                   tokens_cache_read, tokens_cache_write, time_updated
                            FROM session_v2 WHERE id = ?`).get(id) as SessionRow | undefined)) ??
        (legacySql === null
          ? null
          : (db.prepare(`SELECT id, title, model, cost, tokens_input, tokens_output, tokens_reasoning,
                                   tokens_cache_read, tokens_cache_write, time_updated
                            FROM session WHERE id = ?`).get(id) as SessionRow | undefined))
      if (extra !== undefined && extra !== null) {
        sessions.push(extra)
      }
    }
    if (sessions.length === 0) {
      return []
    }

    const ids = sessions.map((session) => session.id)
    const placeholders = ids.map(() => '?').join(',')
    const counts = new Map<string, number>()
    const last = new Map<string, MessageRow>()
    // Per-session token totals, summed from the message rows: the session table's token
    // columns only catch up when opencode flushes them, so the sums are what make the
    // live rate move while a turn streams.
    const usage = new Map<
      string,
      { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number }
    >()
    if (tables.has('session_message')) {
      const rows = db
        .prepare(
          `SELECT m.session_id sid, m.type t, m.data d,
                  (SELECT COUNT(*) FROM session_message x WHERE x.session_id = m.session_id) n
           FROM session_message m
           WHERE m.session_id IN (${placeholders})
             AND m.seq = (SELECT MAX(seq) FROM session_message x WHERE x.session_id = m.session_id)`
        )
        .all(...ids) as MessageRow[]
      for (const row of rows) {
        counts.set(row.sid, Number(row.n))
        last.set(row.sid, row)
      }
      const totals = db
        .prepare(
          `SELECT session_id sid,
                  SUM(COALESCE(json_extract(data,'$.tokens.input'),0)) input,
                  SUM(COALESCE(json_extract(data,'$.tokens.output'),0)) output,
                  SUM(COALESCE(json_extract(data,'$.tokens.reasoning'),0)) reasoning,
                  SUM(COALESCE(json_extract(data,'$.tokens.cache.read'),0)) cache_read,
                  SUM(COALESCE(json_extract(data,'$.tokens.cache.write'),0)) cache_write
           FROM session_message
           WHERE session_id IN (${placeholders}) AND type = 'assistant'
           GROUP BY session_id`
        )
        .all(...ids) as {
        sid: string
        input: number
        output: number
        reasoning: number
        cache_read: number
        cache_write: number
      }[]
      for (const row of totals) {
        usage.set(row.sid, {
          input: Number(row.input ?? 0),
          output: Number(row.output ?? 0),
          reasoning: Number(row.reasoning ?? 0),
          cacheRead: Number(row.cache_read ?? 0),
          cacheWrite: Number(row.cache_write ?? 0)
        })
      }
    }

    const now = Date.now()
    const out: RawSession[] = []
    for (const session of sessions) {
      const summed = usage.get(session.id)
      const input = summed?.input ?? Number(session.tokens_input ?? 0)
      const output = summed?.output ?? Number(session.tokens_output ?? 0)
      const reasoning = summed?.reasoning ?? Number(session.tokens_reasoning ?? 0)
      const cacheRead = summed?.cacheRead ?? Number(session.tokens_cache_read ?? 0)
      const cacheWrite = summed?.cacheWrite ?? Number(session.tokens_cache_write ?? 0)
      let streaming = false
      const tail = last.get(session.id)
      if (tail !== undefined && tail.t === 'assistant') {
        try {
          const data = JSON.parse(tail.d) as MessageData
          const completed = data.time?.completed ?? null
          const updatedAt = toMs(Number(session.time_updated) || now)
          streaming = completed === null && now - updatedAt < STREAM_STALE_MS
        } catch {
          // No timing block: a message without usage cannot still be streaming.
        }
      }
      out.push({
        sessionId: session.id,
        agent: 'opencode',
        title: session.title?.trim() || '(untitled session)',
        model: modelName(session.model),
        inputTokens: input,
        outputTokens: output,
        reasoningTokens: reasoning,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        totalTokens: input + output + reasoning + cacheRead + cacheWrite,
        generatedTokens: output + reasoning,
        messages: counts.get(session.id) ?? 0,
        updatedAt: toMs(Number(session.time_updated) || now),
        cost: typeof session.cost === 'number' ? session.cost : null,
        streaming
      })
    }
    return out
  } finally {
    db.close()
  }
}

/** The focused session's finished steps, oldest first (assistant messages with usage). */
export async function opencodeSteps(
  dbPath: string,
  sessionId: string,
  limit = Number.POSITIVE_INFINITY
): Promise<StepStat[]> {
  if (!existsSync(dbPath)) {
    return []
  }
  const db = await openSqlite(dbPath)
  if (db === null) {
    return []
  }
  const maxSteps = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : null
  const sqlLimit = maxSteps === null ? '' : `LIMIT ${Math.min(200, maxSteps * 2)}`
  try {
    const rows = db
      .prepare(
        `SELECT data FROM session_message
         WHERE session_id = ? AND type = 'assistant'
         ORDER BY seq DESC ${sqlLimit}`
      )
      .all(sessionId) as { data: string }[]
    const steps: StepStat[] = []
    for (const row of rows) {
      let data: MessageData
      try {
        data = JSON.parse(row.data) as MessageData
      } catch {
        continue
      }
      const time = data.time
      const tokens = data.tokens
      const output = Number(tokens?.output ?? 0)
      const reasoning = Number(tokens?.reasoning ?? 0)
      const completed = time?.completed ?? null
      if (tokens === undefined || completed === null) {
        continue
      }
      const streamed = time?.streamed ?? completed
      const created = time?.created ?? streamed
      const durationMs = streamed - created > 0 ? streamed - created : null
      const model =
        typeof data.model === 'string' ? data.model : (data.model?.id ?? null)
      steps.push({
        at: completed,
        input: Number(tokens.input ?? 0),
        output,
        reasoning,
        cacheRead: Number(tokens.cache?.read ?? 0),
        cacheWrite: Number(tokens.cache?.write ?? 0),
        model,
        rate: durationMs !== null && output + reasoning > 0 ? ((output + reasoning) * 1000) / durationMs : null,
        durationMs,
        ttftMs: time?.firstToken !== undefined ? time.firstToken - created : null,
        cost: typeof data.cost === 'number' ? data.cost : null
      })
      if (maxSteps !== null && steps.length >= maxSteps) {
        break
      }
    }
    return steps.reverse()
  } finally {
    db.close()
  }
}

/** A session's whole token usage, per model that answered it. */
export async function opencodeModelUsage(
  dbPath: string,
  sessionId: string
): Promise<ModelUsage[]> {
  if (!existsSync(dbPath)) {
    return []
  }
  const db = await openSqlite(dbPath)
  if (db === null) {
    return []
  }
  try {
    const rows = db
      .prepare(
        `SELECT COALESCE(json_extract(data,'$.model.id'), 'unknown') model,
                SUM(COALESCE(json_extract(data,'$.tokens.input'),0)) input,
                SUM(COALESCE(json_extract(data,'$.tokens.output'),0)) output,
                SUM(COALESCE(json_extract(data,'$.tokens.reasoning'),0)) reasoning,
                SUM(COALESCE(json_extract(data,'$.tokens.cache.read'),0)) cache_read,
                SUM(COALESCE(json_extract(data,'$.tokens.cache.write'),0)) cache_write,
                COUNT(*) steps
         FROM session_message
         WHERE session_id = ? AND type = 'assistant'
         GROUP BY model`
      )
      .all(sessionId) as {
      model: string
      input: number
      output: number
      reasoning: number
      cache_read: number
      cache_write: number
      steps: number
    }[]
    return rows.map((row) => ({
      model: row.model ?? 'unknown',
      input: Number(row.input ?? 0),
      output: Number(row.output ?? 0),
      reasoning: Number(row.reasoning ?? 0),
      cacheRead: Number(row.cache_read ?? 0),
      cacheWrite: Number(row.cache_write ?? 0),
      steps: Number(row.steps ?? 0)
    }))
  } finally {
    db.close()
  }
}
