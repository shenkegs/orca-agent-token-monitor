import type { StepStat } from './protocol'
import { formatDuration, formatRate, formatTokens } from './stats'

const STEP_CHART_HEIGHT = 36

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function shortClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** The session's steps: the latest rate bars, then the latest eight step rows. */
export function stepsHtml(steps: readonly StepStat[], width: number): string {
  if (steps.length === 0) {
    return `<div class="atm-block-head"><span>Steps</span></div>
      <div class="atm-empty">This agent does not report per-step usage; only session totals are known.</div>`
  }
  const rated = steps.map((step) => step.rate).filter((value): value is number => value !== null && value > 0)
  const avg = rated.length > 0 ? rated.reduce((a, b) => a + b, 0) / rated.length : null
  const peak = rated.length > 0 ? rated.reduce((a, b) => Math.max(a, b), 0) : null
  const shown = steps.slice(-40)
  const rates = shown.map((step) => step.rate ?? 0)
  const stepPeak = rates.reduce((top, value) => Math.max(top, value), 0)
  const slot = width / Math.max(1, shown.length)
  const barWidth = Math.max(2, slot * 0.6)
  const bars = shown
    .map((step, index) => {
      const height = stepPeak > 0 ? Math.max(2, ((step.rate ?? 0) / stepPeak) * STEP_CHART_HEIGHT) : 2
      const x = index * slot + (slot - barWidth) / 2
      return `<rect x="${Math.round(x * 100) / 100}" y="${Math.round((STEP_CHART_HEIGHT - height) * 100) / 100}" width="${Math.round(barWidth * 100) / 100}" height="${Math.round(height * 100) / 100}" rx="1" />`
    })
    .join('')
  const rows = steps
    .slice(-8)
    .reverse()
    .map((step) => {
      const out = step.output + step.reasoning
      const tokens = `in ${formatTokens(step.input)} · out ${formatTokens(out)}${step.reasoning > 0 ? ` · think ${formatTokens(step.reasoning)}` : ''}${step.cacheRead > 0 ? ` · cache ${formatTokens(step.cacheRead)}` : ''}`
      return `<div class="atm-step-row">
          <span class="atm-step-time">${esc(shortClock(step.at))}</span>
          <span class="atm-rate">${step.rate !== null ? `${formatRate(step.rate)} t/s` : '—'}</span>
          <span class="atm-tokens">${esc(tokens)}</span>
          <span class="atm-step-duration">${esc(formatDuration(step.durationMs))}</span>
        </div>`
    })
    .join('')
  return `<div class="atm-block-head">
        <span>Steps</span>
        <span class="atm-block-meta">${steps.length} · avg ${avg !== null ? `${formatRate(avg)} t/s` : '—'} · peak ${peak !== null ? `${formatRate(peak)} t/s` : '—'}</span>
      </div>
      <svg class="atm-steps-chart" width="${width}" height="${STEP_CHART_HEIGHT}" viewBox="0 0 ${width} ${STEP_CHART_HEIGHT}">${bars}</svg>
      <div class="atm-step-list">${rows}</div>`
}
