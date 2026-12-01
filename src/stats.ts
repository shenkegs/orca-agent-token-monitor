// Numbers the panel shows, kept apart from the DOM so they can be unit-tested: how a
// quantity reads, which rate tier it is in, and how a session's usage splits per model.
//
// Nothing here estimates. The per-step rates, token totals, timings and costs are what the
// agent itself reported; the meter's tiers only colour them.
export type Tier = 'slow' | 'steady' | 'fast' | 'blazing' | 'ultra'

export const TIER_LABEL: Record<Tier, string> = {
  slow: 'slow',
  steady: 'steady',
  fast: 'fast',
  blazing: 'blazing',
  ultra: 'ultra'
}

/** The meter's tiers: slow matte red, steady green, fast blue, blazing gold, ultra violet. */
export function tierOf(rate: number): Tier {
  if (rate >= 800) {
    return 'ultra'
  }
  if (rate >= 300) {
    return 'blazing'
  }
  if (rate >= 100) {
    return 'fast'
  }
  if (rate >= 10) {
    return 'steady'
  }
  return 'slow'
}

export function formatTokens(value: number | null | undefined): string {
  const n = value ?? 0
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(2)}M`
  }
  if (n >= 100_000) {
    return `${Math.round(n / 1000)}k`
  }
  if (n >= 1_000) {
    return `${(n / 1000).toFixed(1)}k`
  }
  return String(n)
}

export function formatRate(value: number | null | undefined): string {
  const n = value ?? 0
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}k`
  }
  if (n >= 100) {
    return String(Math.round(n))
  }
  if (n >= 10) {
    return n.toFixed(1)
  }
  if (n > 0) {
    return n.toFixed(2)
  }
  return '0'
}

/** The rate for the headline: a measured step rate when present, otherwise the live speed. */
export function headlineRate(session: { lastStepRate?: number | null; speed: number }): number {
  return session.lastStepRate ?? session.speed
}

export function formatCost(value: number | null | undefined): string {
  const n = value ?? 0
  if (n === 0) {
    return '$0'
  }
  if (n >= 1) {
    return `$${n.toFixed(2)}`
  }
  if (n >= 0.01) {
    return `$${n.toFixed(3)}`
  }
  return `$${n.toFixed(4)}`
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return '—'
  }
  if (ms >= 60_000) {
    return `${(ms / 60_000).toFixed(1)}m`
  }
  if (ms >= 1_000) {
    return `${(ms / 1000).toFixed(1)}s`
  }
  return `${Math.round(ms)}ms`
}

/** One step's token counts, as the panel reads them: `in 767 · out 756 · think 449 · cache 94.2k`. */
export function stepTokens(step: {
  input: number
  output: number
  reasoning: number
  cacheRead: number
}): string {
  const out = step.output + step.reasoning
  const parts = [`in ${formatTokens(step.input)}`, `out ${formatTokens(out)}`]
  if (step.reasoning > 0) {
    parts.push(`think ${formatTokens(step.reasoning)}`)
  }
  if (step.cacheRead > 0) {
    parts.push(`cache ${formatTokens(step.cacheRead)}`)
  }
  return parts.join(' · ')
}

/** One model's share of a session's tokens. */
export interface ModelUsage {
  model: string
  steps: number
  /** Share of the session's steps, 0–100. */
  stepShare: number
  /** Share of the session's tokens, 0–100. */
  tokenShare: number
  /** Cache hits over all input, 0–100, or null when there was no input. */
  cacheHit: number | null
  /** Mean tokens/second over the steps that report a rate. */
  avgRate: number | null
  consumed: number
}

/** What a model grouping entry may carry: a step, or a session's whole usage of one model. */
export interface ModelUsageInput {
  model?: string | null
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  /** How many steps this entry stands for (one by default). */
  steps?: number
  /** The step's rate, when it has one. */
  rate?: number | null
}

/** Group a session's usage by the model that answered it. */
export function modelUsage(entries: readonly ModelUsageInput[]): ModelUsage[] {
  const groups = new Map<
    string,
    { steps: number; input: number; cacheRead: number; consumed: number; rateSum: number; rated: number }
  >()
  for (const entry of entries) {
    const model = entry.model ?? 'unknown'
    let row = groups.get(model)
    if (row === undefined) {
      row = { steps: 0, input: 0, cacheRead: 0, consumed: 0, rateSum: 0, rated: 0 }
      groups.set(model, row)
    }
    row.steps += entry.steps ?? 1
    row.input += entry.input
    row.cacheRead += entry.cacheRead
    row.consumed += entry.input + entry.output + entry.reasoning + entry.cacheRead + entry.cacheWrite
    if (entry.rate !== undefined && entry.rate !== null && entry.rate > 0) {
      row.rateSum += entry.rate
      row.rated += 1
    }
  }
  const totalSteps = [...groups.values()].reduce((sum, row) => sum + row.steps, 0)
  const totalTokens = [...groups.values()].reduce((sum, row) => sum + row.consumed, 0)
  return [...groups.entries()]
    .map(([model, row]) => ({
      model,
      steps: row.steps,
      stepShare: totalSteps > 0 ? Math.round((row.steps / totalSteps) * 100) : 0,
      tokenShare: totalTokens > 0 ? Math.round((row.consumed / totalTokens) * 100) : 0,
      cacheHit: row.input + row.cacheRead > 0 ? Math.round((row.cacheRead / (row.input + row.cacheRead)) * 100) : null,
      avgRate: row.rated > 0 ? row.rateSum / row.rated : null,
      consumed: row.consumed
    }))
    .sort((a, b) => b.consumed - a.consumed)
}
