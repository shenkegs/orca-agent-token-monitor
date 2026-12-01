// pi stores one JSONL transcript per session under ~/.pi/agent/sessions/<folder>/.
// Every assistant message line carries its own usage; the session totals are their sum.
// (PI_CODING_AGENT_DIR moves the agent home, same as pi itself honours.)
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StepStat } from '../protocol'
import type { ModelUsage, RawSession } from './types'

const MAX_FILES = 40
const MAX_LINE = 512 * 1024

export function defaultPiSessionsDir(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR
  return agentDir ? join(agentDir, 'sessions') : join(homedir(), '.pi', 'agent', 'sessions')
}

export function piSessionIdFromPath(value: string): string | null {
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(value)?.[1] ?? null
}

export function canonicalPiSessionId(value: string): string {
  return piSessionIdFromPath(value) ?? value
}

interface Cached {
  mtimeMs: number
  size: number
  parsed: RawSession | null
}

// Parsing a full transcript is not free; reuse it while the file is unchanged.
const cache = new Map<string, Cached>()

interface UsageBlock {
  input?: number
  output?: number
  reasoning?: number
  cacheRead?: number
  cacheWrite?: number
  totalTokens?: number
  cost?: { total?: number }
}

interface TranscriptLine {
  type?: string
  timestamp?: string
  message?: {
    role?: string
    model?: string
    durationMs?: number
    usage?: UsageBlock
    content?: { type?: string; text?: string }[]
  }
}

function firstUserText(lines: TranscriptLine[]): string | null {
  for (const line of lines) {
    if (line.type === 'message' && line.message?.role === 'user') {
      for (const part of line.message.content ?? []) {
        if (part.type === 'text' && typeof part.text === 'string' && part.text.trim() !== '') {
          const text = part.text.trim().replace(/\s+/g, ' ')
          return text.length > 80 ? `${text.slice(0, 80)}…` : text
        }
      }
    }
  }
  return null
}

function parseLines(text: string): TranscriptLine[] {
  const lines: TranscriptLine[] = []
  for (const raw of text.split('\n')) {
    if (raw.length === 0 || raw.length > MAX_LINE) {
      continue
    }
    try {
      lines.push(JSON.parse(raw) as TranscriptLine)
    } catch {
      // A half-written final line, or garbage from a crashed write.
    }
  }
  return lines
}

function splitPiOutput(usage: UsageBlock): { output: number; reasoning: number } {
  const generated = Number(usage.output ?? 0)
  const reasoning = Math.min(generated, Math.max(0, Number(usage.reasoning ?? 0)))
  return { output: generated - reasoning, reasoning }
}

function parseTranscript(lines: TranscriptLine[], filePath: string, mtimeMs: number): RawSession | null {
  const sessionId = piSessionIdFromPath(filePath)
  if (sessionId === null) {
    return null
  }
  if (lines.length === 0) {
    return null
  }
  let input = 0
  let output = 0
  let reasoning = 0
  let cacheRead = 0
  let cacheWrite = 0
  let messages = 0
  let updatedAt = 0
  let model: string | null = null
  let cost = 0
  for (const line of lines) {
    if (line.type !== 'message') {
      continue
    }
    messages += 1
    if (typeof line.timestamp === 'string') {
      const at = Date.parse(line.timestamp)
      if (Number.isFinite(at) && at > updatedAt) {
        updatedAt = at
      }
    }
    const message = line.message
    if (message?.role === 'assistant') {
      const usage = message.usage
      if (usage !== undefined) {
        const split = splitPiOutput(usage)
        input += Number(usage.input ?? 0)
        output += split.output
        reasoning += split.reasoning
        cacheRead += Number(usage.cacheRead ?? 0)
        cacheWrite += Number(usage.cacheWrite ?? 0)
        cost += Number(usage.cost?.total ?? 0)
      }
      if (typeof message.model === 'string') {
        model = message.model
      }
    }
  }
  if (updatedAt === 0) {
    updatedAt = mtimeMs
  }
  return {
    sessionId,
    agent: 'pi',
    title: firstUserText(lines) ?? `pi ${sessionId.slice(0, 8)}`,
    model,
    inputTokens: input,
    outputTokens: output,
    reasoningTokens: reasoning,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens: input + output + reasoning + cacheRead + cacheWrite,
    generatedTokens: output + reasoning,
    messages,
    updatedAt,
    cost: cost > 0 ? cost : null,
    file: filePath
  }
}

export async function piSessions(
  sessionsDir: string,
  extraIds: readonly string[] = []
): Promise<RawSession[]> {
  if (!existsSync(sessionsDir)) {
    return []
  }
  const files: { path: string; mtimeMs: number; size: number }[] = []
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
      const path = join(folder, name)
      try {
        const stat = statSync(path)
        files.push({ path, mtimeMs: stat.mtimeMs, size: stat.size })
      } catch {
        // Vanished between readdir and stat.
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const live = new Set<string>()
  const out: RawSession[] = []
  // The newest transcripts only: an older one can still be the one the person is looking at,
  // so the ones Orca names are read again, whatever their age.
  const wanted = new Set(extraIds)
  const keep = files.filter((file, index) => {
    if (index < MAX_FILES) return true
    const stem = file.path.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') ?? ''
    const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(stem)?.[1]
    return wanted.has(stem) || (id !== undefined && wanted.has(id))
  })
  for (const file of keep) {
    live.add(file.path)
    const cached = cache.get(file.path)
    let parsed: RawSession | null
    if (cached !== undefined && cached.mtimeMs === file.mtimeMs && cached.size === file.size) {
      parsed = cached.parsed
    } else {
      try {
        parsed = parseTranscript(parseLines(readFileSync(file.path, 'utf8')), file.path, file.mtimeMs)
      } catch {
        parsed = null
      }
      cache.set(file.path, { mtimeMs: file.mtimeMs, size: file.size, parsed })
    }
    if (parsed !== null) {
      // A transcript written moments ago is the best likely-working signal this source has.
      out.push({ ...parsed, streaming: Date.now() - file.mtimeMs < 15_000 })
    }
  }
  for (const key of cache.keys()) {
    if (!live.has(key)) {
      cache.delete(key)
    }
  }
  return out
}

/** The focused transcript's finished steps, oldest first (assistant usage entries). */
export async function piSteps(filePath: string, limit = Number.POSITIVE_INFINITY): Promise<StepStat[]> {
  if (!existsSync(filePath)) {
    return []
  }
  let lines: TranscriptLine[]
  try {
    lines = parseLines(readFileSync(filePath, 'utf8'))
  } catch {
    return []
  }
  const steps: StepStat[] = []
  for (const line of lines) {
    if (line.type !== 'message' || line.message?.role !== 'assistant') {
      continue
    }
    const usage = line.message.usage
    if (usage === undefined) {
      continue
    }
    const at = typeof line.timestamp === 'string' ? Date.parse(line.timestamp) : Number.NaN
    const split = splitPiOutput(usage)
    const durationMs = Number(line.message.durationMs)
    const generatedTokens = split.output + split.reasoning
    steps.push({
      at: Number.isFinite(at) ? at : 0,
      input: Number(usage.input ?? 0),
      output: split.output,
      reasoning: split.reasoning,
      cacheRead: Number(usage.cacheRead ?? 0),
      cacheWrite: Number(usage.cacheWrite ?? 0),
      model: typeof line.message.model === 'string' ? line.message.model : null,
      rate: Number.isFinite(durationMs) && durationMs > 0 ? generatedTokens / (durationMs / 1000) : null,
      durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null,
      ttftMs: null,
      cost: typeof usage.cost?.total === 'number' ? usage.cost.total : null
    })
  }
  return Number.isFinite(limit) ? steps.slice(-limit) : steps
}

/** A transcript's whole token usage, per model that answered it. */
export async function piModelUsage(filePath: string): Promise<ModelUsage[]> {
  if (!existsSync(filePath)) {
    return []
  }
  let lines: TranscriptLine[]
  try {
    lines = parseLines(readFileSync(filePath, 'utf8'))
  } catch {
    return []
  }
  const groups = new Map<
    string,
    { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number; steps: number }
  >()
  for (const line of lines) {
    if (line.type !== 'message' || line.message?.role !== 'assistant') {
      continue
    }
    const usage = line.message.usage
    if (usage === undefined) {
      continue
    }
    const model = typeof line.message.model === 'string' ? line.message.model : 'unknown'
    let row = groups.get(model)
    if (row === undefined) {
      row = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, steps: 0 }
      groups.set(model, row)
    }
    row.input += Number(usage.input ?? 0)
    const split = splitPiOutput(usage)
    row.output += split.output
    row.reasoning += split.reasoning
    row.cacheRead += Number(usage.cacheRead ?? 0)
    row.cacheWrite += Number(usage.cacheWrite ?? 0)
    row.steps += 1
  }
  return [...groups.entries()].map(([model, row]) => ({ model, ...row }))
}
