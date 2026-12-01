// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
// The snapshot is the whole data model; a new source only has to produce rows
// (src/sources/types.ts) and a steps() helper if it can report per-step usage.
import type { PriceBookSnapshot } from './models-dev'

export type SessionState = 'working' | 'blocked' | 'waiting' | 'done' | 'idle'

/** One finished model step (assistant message / request) of a session. */
export interface StepStat {
  at: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  /** The model that answered this step, when the source reports one. */
  model?: string | null
  /** output+reasoning tokens per streamed second; null when the source has no timing. */
  rate: number | null
  durationMs: number | null
  ttftMs: number | null
  cost: number | null
}

/** One model's share of a session's tokens. */
export interface ModelUsage {
  model: string
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  steps: number
}

export interface AgentSessionStat {
  sessionId: string
  /** The native source id when Orca's session id differs (pi, omp, opencode2). */
  nativeSessionId?: string | null
  /** Agent kind exactly as Orca reports it, e.g. "opencode", "omp", "pi". */
  agent: string
  title: string
  workspaceId: string | null
  branch: string | null
  model?: string | null
  /** The session's own file when its source records one; lets the worker read its steps. */
  file?: string | null
  /** Token breakdown when the source reports one; `totalTokens` always covers it. */
  inputTokens?: number | null
  outputTokens?: number | null
  reasoningTokens?: number | null
  cacheReadTokens?: number | null
  cacheWriteTokens?: number | null
  /** The session's whole usage per model, so the cost can be priced model by model. */
  modelUsage?: ModelUsage[] | null
  /** Session cost when the agent reports it (opencode, omp, pi). */
  cost?: number | null
  /** Session state: Orca's own when a pane runs it, else the source's streaming signal. */
  state: SessionState
  running: boolean
  messageCount: number
  totalTokens: number
  updatedAt: number
  /** Tokens per second over the worker's rolling speed window; 0 until two polls moved it. */
  speed: number
  /** The last finished step's own rate, measured: tokens per streamed second. */
  lastStepRate?: number | null
  /** When that step finished. */
  lastStepAt?: number | null
  /** One glyph per recent poll, oldest first, for an inline sparkline. */
  spark: string
}

export interface AgentSummary {
  agent: string
  speed: number
  totalTokens: number
  cost: number
  workingCount: number
  sessions: AgentSessionStat[]
}

export interface MonitorSnapshot {
  updatedAt: number
  agents: AgentSummary[]
  totalSpeed: number
  sessionCount: number
  workingCount: number
  /** The session the panel takes as its subject, or null before any session exists. */
  focused: AgentSessionStat | null
  /** How `focused` was chosen: the focused workspace's running pane, or the most recent session. */
  focusSource: 'pane' | 'recent' | null
  /** The session the person pinned by hand, or null when the panel follows Orca on its own. */
  pinnedSessionId: string | null
  /** Finished steps of the focused session, oldest first, for the step list. */
  steps: StepStat[]
}

declare module 'orca' {
  interface PluginRequests {
    /** The latest snapshot; polls first when the worker has not yet. */
    'monitor.snapshot': { output: { snapshot: MonitorSnapshot | null } }
    /** Polls right now and answers with the fresh snapshot. */
    'monitor.refresh': { output: { snapshot: MonitorSnapshot | null } }
    /** Pins the panel to one session, or releases it back to following Orca. */
    'monitor.select': {
      input: { sessionId: string | null }
      output: { snapshot: MonitorSnapshot | null }
    }
    /** Fetches a fresh first-party models.dev snapshot and stores it for the panel. */
    'prices.sync': {
      output: { snapshot: PriceBookSnapshot; count: number; persisted: boolean }
    }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after each poll. */
    'monitor.snapshot': { snapshot: MonitorSnapshot }
  }
}
