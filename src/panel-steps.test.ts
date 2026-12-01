import { assert, test } from 'orca/testing'
import type { StepStat } from './protocol'
import { stepsHtml } from './panel-steps'

function step(index: number): StepStat {
  return {
    at: Date.parse('2026-11-20T10:00:00.000Z') + index * 1000,
    input: 10,
    output: 15,
    reasoning: 5,
    cacheRead: 0,
    cacheWrite: 0,
    model: 'u-plan/u2-flash',
    rate: 25,
    durationMs: 1000,
    ttftMs: null,
    cost: null
  }
}

test('steps: renders the latest eight rows while the chart keeps the latest forty', () => {
  const html = stepsHtml(Array.from({ length: 45 }, (_, index) => step(index)), 320)
  assert.equal((html.match(/class="atm-step-row"/g) ?? []).length, 8)
  assert.equal((html.match(/<rect /g) ?? []).length, 40)
  assert.ok(html.includes('45 ·'), 'the header reports the complete step count')
  assert.ok(html.includes('think 5'), 'each row keeps the actual reasoning token count')
  assert.ok(html.includes('atm-rate">25.0 t/s'), 'each row shows its measured rate')
})
