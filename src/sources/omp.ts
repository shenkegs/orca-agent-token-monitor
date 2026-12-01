// omp keeps one JSONL transcript per session under ~/.omp/agent/sessions/<workspace>/,
// the same layout pi uses. Every finished model turn is appended to the transcript with its
// own usage, cost and stream timings, so the transcript is the live source of truth.
//
// omp also keeps a stats.db index of the same transcripts, but that index lags badly: it
// stops hours behind the running session, so the running session is not in it at all, and
// it keys sessions by file path while Orca's host reports them by session id. The panel
// reads the transcripts directly instead, keyed by the session id from the file name, so a
// transcript row and a host row merge into one session.
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StepStat } from '../protocol'
import type { ModelUsage, RawSession } from './types'

const MAX_FILES = 40
const MAX_LINE = 512 * 1024
const RECENT_MS = 15_000
/** Steps kept per session: the panel draws the last 40 bars and the last 8 rows. */
const STEP_LIMIT = 200
/** The title slot sits at the head of the file and is rewritten in place. */
const HEAD_BYTES = 512
/** Bytes compared on every poll to notice a transcript that was rewritten, not appended. */
const ANCHOR_BYTES = 64

export function defaultOmpSessionsDir(): string {
  // omp resolves its own agent directory the same way: PI_CODING_AGENT_DIR, else
  // ~/.omp/agent. The transcripts live in its sessions directory.
  const agentDir = process.env.PI_CODING_AGENT_DIR?.trim()
  return agentDir ? join(agentDir, 'sessions') : join(homedir(), '.omp', 'agent', 'sessions')
}

interface UsageBlock {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  totalTokens?: number
  reasoningTokens?: number
  cost?: { total?: number }
}

interface TranscriptMessage {
  role?: string
  provider?: string
  model?: string
  usage?: UsageBlock
  /** The request's wall time in ms. */
  duration?: number
  /** The time to the first token in ms. */
  ttft?: number
  timestamp?: number
  completedAt?: number
  content?: { type?: string; text?: string }[]
}

interface TranscriptLine {
  type?: string
  timestamp?: string
  title?: string
  id?: string
  cwd?: string
  model?: string
  message?: TranscriptMessage
}

interface FileState {
  path: string
  size: number
  mtimeMs: number
  /** Byte offset where the body starts, behind the title slot. */
  headerEnd: number
  /** Byte offset already consumed. */
  offset: number
  /** The bytes just before `offset`, to notice a rewritten transcript. */
  anchor: Buffer
  /** Bytes of a line that was still being written. */
  pending: Buffer
  title: string
  firstUserText: string | null
  sessionId: string | null
  cwd: string | null
  model: string | null
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  cost: number
  messages: number
  updatedAt: number
  steps: StepStat[]
  models: Map<string, ModelUsage>
}

// One parse per file, kept between polls: a transcript only grows, so a poll reads the new
// bytes instead of the whole file again.
const states = new Map<string, FileState>()

function freshState(path: string): FileState {
  return {
    path,
    size: 0,
    mtimeMs: 0,
    headerEnd: 0,
    offset: 0,
    anchor: Buffer.alloc(0),
    pending: Buffer.alloc(0),
    title: '',
    firstUserText: null,
    sessionId: null,
    cwd: null,
    model: null,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    messages: 0,
    updatedAt: 0,
    steps: [],
    models: new Map()
  }
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function messageModel(message: TranscriptMessage): string | null {
  const model = typeof message.model === 'string' && message.model !== '' ? message.model : null
  const provider = typeof message.provider === 'string' && message.provider !== '' ? message.provider : null
  // Some omp providers report a bare model id, others already include the provider. Keep the
  // qualified form when it exists; it is what the pricing book and omp's model picker use.
  return model !== null && provider !== null && !model.includes('/') ? `${provider}/${model}` : model
}

function readRange(path: string, start: number, end: number): Buffer {
  const length = Math.max(0, end - start)
  if (length === 0) {
    return Buffer.alloc(0)
  }
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(length)
    const read = readSync(fd, buffer, 0, length, start)
    return buffer.subarray(0, read)
  } finally {
    closeSync(fd)
  }
}

function parseLine(line: string): TranscriptLine | null {
  if (line.length === 0 || line.length > MAX_LINE) {
    return null
  }
  try {
    return JSON.parse(line) as TranscriptLine
  } catch {
    // A half-written line, or garbage from a crashed write.
    return null
  }
}

function handleRecord(state: FileState, parsed: TranscriptLine): void {
  if (typeof parsed.timestamp === 'string') {
    const at = Date.parse(parsed.timestamp)
    if (Number.isFinite(at) && at > state.updatedAt) {
      state.updatedAt = at
    }
  }
  if (parsed.type === 'session') {
    if (typeof parsed.id === 'string') {
      state.sessionId = parsed.id
    }
    if (typeof parsed.cwd === 'string') {
      state.cwd = parsed.cwd
    }
    return
  }
  if (parsed.type === 'model_change') {
    if (typeof parsed.model === 'string' && state.model === null) {
      state.model = parsed.model
    }
    return
  }
  if (parsed.type !== 'message') {
    // model_usage lines are omp's own background calls (titles, recaps), not conversation
    // turns: Orca's session list leaves them out of the token total too.
    return
  }
  const message = parsed.message
  if (message === undefined) {
    return
  }
  if (message.role === 'user') {
    state.messages += 1
    if (state.firstUserText === null) {
      for (const part of message.content ?? []) {
        if (part.type !== 'text' || typeof part.text !== 'string' || part.text.trim() === '') {
          continue
        }
        const trimmed = part.text.trim().replace(/\s+/g, ' ')
        state.firstUserText = trimmed.length > 80 ? `${trimmed.slice(0, 80)}…` : trimmed
        break
      }
    }
    return
  }
  if (message.role !== 'assistant') {
    // toolResult records are the tools' answers, not the agent's own turns.
    return
  }
  const usage = message.usage
  if (usage === undefined) {
    return
  }
  state.messages += 1
  const input = num(usage.input)
  const output = num(usage.output)
  const reasoning = num(usage.reasoningTokens)
  const cacheRead = num(usage.cacheRead)
  const cacheWrite = num(usage.cacheWrite)
  const cost = num(usage.cost?.total)
  state.input += input
  state.output += output
  state.reasoning += reasoning
  state.cacheRead += cacheRead
  state.cacheWrite += cacheWrite
  state.cost += cost
  const model = messageModel(message)
  if (model !== null) {
    state.model = model
  }
  const at = num(message.completedAt) || num(message.timestamp)
  if (at > state.updatedAt) {
    state.updatedAt = at
  }
  const duration = num(message.duration)
  // omp's own tokens/second: the tokens the model produced over the request's wall time.
  state.steps.push({
    at,
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    model,
    rate: duration > 0 && output > 0 ? (output * 1000) / duration : null,
    durationMs: duration > 0 ? duration : null,
    ttftMs: num(message.ttft) > 0 ? num(message.ttft) : null,
    cost: cost > 0 ? cost : null
  })
  if (state.steps.length > STEP_LIMIT) {
    state.steps.splice(0, state.steps.length - STEP_LIMIT)
  }
  const key = model ?? 'unknown'
  let row = state.models.get(key)
  if (row === undefined) {
    row = { model: key, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, steps: 0 }
    state.models.set(key, row)
  }
  row.input += input
  row.output += output
  row.reasoning += reasoning
  row.cacheRead += cacheRead
  row.cacheWrite += cacheWrite
  row.steps += 1
}

/**
 * Reads what the transcript gained since the last poll. The title slot at the head is
 * rewritten in place, so it is read again every time; the body is append-only and read from
 * the last consumed byte. The bytes just before that offset are compared, so a transcript
 * that was rewritten rather than appended is read again from the start.
 */
function refresh(path: string): FileState | null {
  let stat
  try {
    stat = statSync(path)
  } catch {
    return null
  }
  const previous = states.get(path)
  if (previous !== undefined && previous.offset > 0) {
    const anchor = readRange(path, Math.max(0, previous.offset - ANCHOR_BYTES), previous.offset)
    if (!anchor.equals(previous.anchor)) {
      states.delete(path)
    }
  }
  let state = states.get(path)
  if (state === undefined) {
    state = freshState(path)
    states.set(path, state)
  }
  if (stat.size === state.size && stat.mtimeMs === state.mtimeMs) {
    return state
  }
  const head = readRange(path, 0, Math.min(stat.size, HEAD_BYTES))
  const newline = head.indexOf(0x0a)
  if (newline >= 0) {
    const headerEnd = newline + 1
    if (state.headerEnd !== headerEnd) {
      // The title slot changed width: the body moved, so start over.
      state = freshState(path)
      states.set(path, state)
    }
    state.headerEnd = headerEnd
    try {
      const record = JSON.parse(head.subarray(0, newline).toString('utf8')) as TranscriptLine
      if (record.type === 'title' && typeof record.title === 'string') {
        state.title = record.title.trim()
      }
    } catch {
      // The title slot is being rewritten; the next poll reads it again.
    }
  }
  if (stat.size > state.offset) {
    const chunk = readRange(path, state.offset, stat.size)
    const combined = state.pending.length > 0 ? Buffer.concat([state.pending, chunk]) : chunk
    const lastNewline = combined.lastIndexOf(0x0a)
    const completeEnd = lastNewline < 0 ? 0 : lastNewline
    const text = combined.subarray(0, completeEnd).toString('utf8')
    for (const line of text.split('\n')) {
      const parsed = parseLine(line)
      if (parsed !== null) {
        handleRecord(state, parsed)
      }
    }
    const rest = combined.subarray(lastNewline + 1)
    // A transcript's final line may be complete before its newline is written. Accept it
    // only when it parses; otherwise keep the bytes until the next poll completes the line.
    const parsed = rest.length > 0 ? parseLine(rest.toString('utf8')) : null
    if (rest.length > 0 && parsed === null) {
      state.pending = rest
    } else {
      if (parsed !== null) {
        handleRecord(state, parsed)
      }
      state.pending = Buffer.alloc(0)
    }
    state.offset = stat.size
    state.anchor = readRange(path, Math.max(0, state.offset - ANCHOR_BYTES), state.offset)
  }
  state.size = stat.size
  state.mtimeMs = stat.mtimeMs
  return state
}

function toRow(state: FileState, sessionId: string): RawSession {
  return {
    sessionId,
    agent: 'omp',
    title: state.title !== '' ? state.title : (state.firstUserText ?? `omp ${sessionId.slice(0, 8)}`),
    model: state.model,
    inputTokens: state.input,
    outputTokens: state.output,
    reasoningTokens: state.reasoning,
    cacheReadTokens: state.cacheRead,
    cacheWriteTokens: state.cacheWrite,
    totalTokens: state.input + state.output + state.reasoning + state.cacheRead + state.cacheWrite,
    generatedTokens: state.output,
    messages: state.messages,
    updatedAt: state.updatedAt > 0 ? state.updatedAt : state.mtimeMs,
    cost: state.cost > 0 ? state.cost : null,
    streaming: Date.now() - state.mtimeMs < RECENT_MS,
    file: state.path
  }
}

/**
 * The sessions omp knows about, newest transcripts first. A session Orca names is read
 * even when its transcript is old, so the panel can follow it.
 */
export async function ompSessions(
  sessionsDir: string,
  extraIds: readonly string[] = [],
  maxAgeMs = 0
): Promise<RawSession[]> {
  if (!existsSync(sessionsDir)) {
    return []
  }
  const files: { path: string; sessionId: string; mtimeMs: number }[] = []
  let folders: string[]
  try {
    folders = (readdirSync(sessionsDir, { withFileTypes: true }) as { isDirectory(): boolean; name: string }[])
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(sessionsDir, entry.name))
  } catch {
    return []
  }
  for (const folder of folders) {
    let names: string[]
    try {
      names = (readdirSync(folder) as string[]).filter((name) => name.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const name of names) {
      const sessionId = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(name)?.[1]
      if (sessionId === undefined) {
        continue
      }
      const path = join(folder, name)
      try {
        files.push({ path, sessionId, mtimeMs: statSync(path).mtimeMs })
      } catch {
        // Vanished between readdir and stat.
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const wanted = new Set(extraIds)
  const live = new Set<string>()
  const out: RawSession[] = []
  for (const file of files) {
    const named = wanted.has(file.sessionId)
    if (!named && out.length >= MAX_FILES) {
      continue
    }
    if (!named && maxAgeMs > 0 && Date.now() - file.mtimeMs > maxAgeMs) {
      // Older than the idle window: the panel would drop the session anyway.
      continue
    }
    const state = refresh(file.path)
    if (state === null) {
      continue
    }
    live.add(file.path)
    out.push(toRow(state, file.sessionId))
  }
  for (const key of states.keys()) {
    if (!live.has(key)) {
      states.delete(key)
    }
  }
  return out
}

/** A session's finished turns, oldest first. */
export async function ompSteps(filePath: string, limit = 30): Promise<StepStat[]> {
  const state = refresh(filePath)
  if (state === null) {
    return []
  }
  return state.steps.slice(-limit)
}

/** A session's whole usage, per model that answered it. */
export async function ompModelUsage(filePath: string): Promise<ModelUsage[]> {
  const state = refresh(filePath)
  if (state === null) {
    return []
  }
  return [...state.models.values()]
}
