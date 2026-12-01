import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeAgent } from './types'

export interface OrcaSessionIdentity {
  sessionId: string
  agent: string
  nativeId: string
}

interface SqliteStatement {
  all(...params: string[]): unknown
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

interface SqliteModule {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDatabase
}

export function defaultOrcaSessionDbPath(): string | null {
  const configured = process.env.ORCA_USER_DATA_PATH?.trim()
  if (configured) return join(configured, 'agent-session-domain.db')
  const appData = process.env.APPDATA?.trim()
  return appData ? join(appData, 'orca', 'agent-session-domain.db') : null
}

async function openReadOnly(dbPath: string | null): Promise<SqliteDatabase | null> {
  if (!dbPath || !existsSync(dbPath)) return null
  try {
    const sqlite = (await import('node:sqlite')) as unknown as SqliteModule
    return new sqlite.DatabaseSync(dbPath, { readOnly: true })
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function piNativeId(value: string): string | null {
  const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(value)
  if (match) return match[1]
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null
}

function identityFromRecord(sessionId: string, recordJson: string): OrcaSessionIdentity | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(recordJson)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  const chain = Array.isArray(record?.providerHandleChain) ? record.providerHandleChain : []
  let handle: Record<string, unknown> | null = null
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const link = asRecord(chain[index])
    handle = asRecord(link?.handle)
    if (handle) break
  }
  if (!handle) return null
  const provider = text(record?.provider) ?? text(handle.agent)
  if (!provider) return null
  const nativeId =
    text(handle.nativeId) ?? text(handle.sessionId) ?? text(handle.threadId)
  if (!nativeId) return null
  const agent = normalizeAgent(provider)
  return {
    sessionId,
    agent,
    nativeId: agent === 'pi' ? piNativeId(nativeId) ?? '' : nativeId
  }
}

export async function orcaSessionIdentities(
  dbPath: string | null,
  sessionIds: readonly string[]
): Promise<OrcaSessionIdentity[]> {
  const ids = [...new Set(sessionIds.map((id) => id.trim()).filter(Boolean))]
  if (!dbPath || ids.length === 0) return []
  const db = await openReadOnly(dbPath)
  if (!db) return []
  try {
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_session_records'")
      .all() as unknown[]
    if (table.length === 0) return []
    const placeholders = ids.map(() => '?').join(', ')
    const rows = db
      .prepare(`SELECT session_id, record_json FROM agent_session_records WHERE session_id IN (${placeholders})`)
      .all(...ids) as { session_id: string; record_json: string }[]
    const identities: OrcaSessionIdentity[] = []
    for (const row of rows) {
      const identity = identityFromRecord(row.session_id, row.record_json)
      if (identity?.nativeId) identities.push(identity)
    }
    return identities
  } catch {
    return []
  } finally {
    db.close()
  }
}
