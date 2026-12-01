// One row per session, as any source reports it. The worker merges these into
// `AgentSessionStat` (src/protocol.ts), so a new source only has to produce these rows
// (and a steps() helper when per-step usage is readable).
import type { StepStat } from '../protocol'

export interface RawSession {
  sessionId: string
  /** The id the native source uses when Orca uses a different session id. */
  nativeSessionId?: string
  /** The agent family the row belongs to, e.g. "opencode", "pi", "omp". */
  agent: string
  title: string
  model?: string | null
  /** Token breakdown when the source can give it. */
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** Every token the session has processed or produced (for display). */
  totalTokens: number
  /** Output tokens (reasoning included): the speed basis. */
  generatedTokens: number
  messages: number
  /** Last activity, epoch milliseconds. */
  updatedAt: number
  cost?: number | null
  workspaceId?: string | null
  branch?: string | null
  /** The source itself saw a turn in flight (streaming message, fresh write). */
  streaming?: boolean
  /** The session's own file, when the source records one (pi transcripts, omp session_file). */
  file?: string | null
}

/** Host agents that are the same product under another name. */
export function normalizeAgent(agent: string): string {
  const key = agent.toLowerCase()
  if (key === 'opencode2') {
    return 'opencode'
  }
  return key
}

/** A session's token usage, per model that answered it. */
export interface ModelUsage {
  model: string
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  steps: number
}

export type { StepStat }
