import type { StepStat } from './protocol'
import { formatDuration, formatRate, stepTokens } from './stats'

const STEP_CHART_HEIGHT = 36
/**
 * The headline at the top of the panel already shows the newest step, so the list under the
 * chart shows the steps before it: the last four, newest first.
 */
export const STEP_ROWS = 4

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

/** What the chart's hover tip knows about one bar. */
function tipAttrs(step: StepStat): string {
  const rate = step.rate !== null && step.rate !== undefined ? `${formatRate(step.rate)} t/s` : '—'
  return [
    `data-time="${esc(shortClock(step.at))}"`,
    `data-rate="${esc(rate)}"`,
    `data-tokens="${esc(stepTokens(step))}"`,
    `data-duration="${esc(formatDuration(step.durationMs))}"`,
    `data-model="${esc(step.model ?? 'unknown')}"`
  ].join(' ')
}

/**
 * The session's steps: the rate bars (the newest one marked), then the four steps before it.
 *
 * The newest step is the panel's headline, so the list below the chart deliberately leaves it
 * out — hovering a bar shows that step in full.
 */
export function stepsHtml(steps: readonly StepStat[], width: number, tier = ''): string {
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
      const y = STEP_CHART_HEIGHT - height
      const last = index === shown.length - 1
      const className = last ? 'atm-step-bar atm-step-bar--last' : 'atm-step-bar'
      const slotX = Math.round((index * slot) * 100) / 100
      const slotWidth = Math.round(slot * 100) / 100
      // One group per step: the column of light behind the bar, an invisible rect over the
      // whole slot (so the pointer does not have to hit the thin bar) and the bar itself.
      return `<g class="atm-step" ${tipAttrs(step)}>
        <rect class="atm-step-glow" x="${slotX}" y="${Math.round((y - 4) * 100) / 100}" width="${slotWidth}" height="${Math.round((height + 4) * 100) / 100}" rx="2" />
        <rect class="atm-step-hit" x="${slotX}" y="0" width="${slotWidth}" height="${STEP_CHART_HEIGHT}" />
        <rect class="${className}" x="${Math.round(x * 100) / 100}" y="${Math.round(y * 100) / 100}" width="${Math.round(barWidth * 100) / 100}" height="${Math.round(height * 100) / 100}" rx="1" />
      </g>`
    })
    .join('')
  // The newest step is the headline above, so the list starts one step further back.
  const older = steps.slice(-(STEP_ROWS + 1), -1)
  const rows = older
    .reverse()
    .map((step) => {
      return `<div class="atm-step-row">
          <span class="atm-step-time">${esc(shortClock(step.at))}</span>
          <span class="atm-rate">${step.rate !== null ? `${formatRate(step.rate)} t/s` : '—'}</span>
          <span class="atm-tokens">${esc(stepTokens(step))}</span>
          <span class="atm-step-duration">${esc(formatDuration(step.durationMs))}</span>
        </div>`
    })
    .join('')
  const list =
    rows === ''
      ? '<div class="atm-step-empty">The newest step is the headline above.</div>'
      : `<div class="atm-step-list">${rows}</div>`
  return `<div class="atm-block-head">
        <span>Steps</span>
        <span class="atm-block-meta">${steps.length} · avg ${avg !== null ? `${formatRate(avg)} t/s` : '—'} · peak ${peak !== null ? `${formatRate(peak)} t/s` : '—'}</span>
      </div>
      <div class="atm-steps-chart-wrap" id="atm-steps-chart-wrap" data-tier="${esc(tier)}">
        <svg class="atm-steps-chart" id="atm-steps-chart" width="${width}" height="${STEP_CHART_HEIGHT}" viewBox="0 0 ${width} ${STEP_CHART_HEIGHT}">${bars}</svg>
        <div class="atm-step-tip" id="atm-step-tip" hidden></div>
      </div>
      ${list}`
}
