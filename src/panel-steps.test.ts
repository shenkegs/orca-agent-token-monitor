import { assert, test } from 'orca/testing'
import type { StepStat } from './protocol'
import { STEP_ROWS, stepsHtml } from './panel-steps'

function step(index: number): StepStat {
  return {
    at: Date.parse('2026-11-20T10:00:00.000Z') + index * 1000,
    input: 10,
    output: 15,
    reasoning: 5,
    cacheRead: 0,
    cacheWrite: 0,
    model: 'u-plan/u2-flash',
    rate: 25 + index,
    durationMs: 1000,
    ttftMs: null,
    cost: null
  }
}

test('steps: the chart keeps the latest forty and marks the newest bar', () => {
  const html = stepsHtml(Array.from({ length: 45 }, (_, index) => step(index)), 320)
  assert.equal((html.match(/class="atm-step-bar/g) ?? []).length, 40)
  assert.equal((html.match(/atm-step-bar--last/g) ?? []).length, 1, 'one bar is the newest step')
  const bars = html.slice(html.indexOf('<svg'))
  const lastRect = bars.slice(bars.lastIndexOf('<rect '))
  assert.ok(lastRect.includes('atm-step-bar--last'), 'the newest bar is the last one')
  assert.ok(html.includes('45 ·'), 'the header reports the complete step count')
})

test('steps: the list shows the four steps before the newest, which the headline carries', () => {
  const html = stepsHtml(Array.from({ length: 45 }, (_, index) => step(index)), 320)
  const rows = html.slice(html.indexOf('<div class="atm-step-list">'))
  assert.equal((rows.match(/class="atm-step-row"/g) ?? []).length, STEP_ROWS)
  // The last step's rate is 69; the list starts one step earlier and keeps four.
  assert.ok(rows.includes('68.0 t/s'), 'the newest listed step is the one before the headline')
  assert.ok(rows.includes('65.0 t/s'), 'the list reaches four steps back')
  assert.ok(!rows.includes('69.0 t/s'), 'the newest step is left out: the headline shows it')
  assert.ok(!rows.includes('64.0 t/s'), 'the list stops at four steps')
  assert.ok(rows.includes('think 5'), 'each row keeps the actual reasoning token count')
})

test('steps: a short session lists what it has and says where the newest one is', () => {
  const html = stepsHtml([step(0), step(1)], 320)
  const rows = html.slice(html.indexOf('<div class="atm-step-list">'))
  assert.equal((rows.match(/class="atm-step-row"/g) ?? []).length, 1)
  const alone = stepsHtml([step(0)], 320)
  assert.ok(alone.includes('The newest step is the headline above.'))
})

test('steps: every bar carries the detail the hover tip shows', () => {
  const html = stepsHtml([step(0)], 320, 'fast')
  assert.ok(html.includes('data-tier="fast"'), 'the chart takes the tier of the headline')
  assert.ok(html.includes('data-rate="25.0 t/s"'))
  assert.ok(html.includes('data-tokens="in 10 · out 20 · think 5"'))
  assert.ok(html.includes('data-duration="1.0s"'))
  assert.ok(html.includes('data-model="u-plan/u2-flash"'))
  assert.ok(html.includes('id="atm-step-tip"'), 'the tip lives with the chart')
})

test('steps: every step is a group that can be highlighted and hovered as a whole', () => {
  const html = stepsHtml([step(0), step(1)], 320, 'fast')
  assert.equal((html.match(/<g class="atm-step"/g) ?? []).length, 2, 'one group per step')
  assert.equal((html.match(/class="atm-step-glow"/g) ?? []).length, 2, 'every step has a highlight')
  assert.equal((html.match(/class="atm-step-hit"/g) ?? []).length, 2, 'every step has a hit area')
  // The group carries the tip's data, so the tip and the highlight can never disagree.
  const group = html.slice(html.indexOf('<g class="atm-step"'))
  assert.ok(group.includes('data-rate="25.0 t/s"'), 'the group carries the step data')
})
