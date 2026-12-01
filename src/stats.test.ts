// The numbers the panel shows: how they read, which tier a rate is in, and how a session's
// usage splits per model.
import { assert, test } from 'orca/testing'
import {
  formatCost,
  formatDuration,
  formatRate,
  formatTokens,
  headlineRate,
  modelUsage,
  stepTokens,
  tierOf
} from './stats'

test('tiers follow the meter scale', () => {
  assert.equal(tierOf(0), 'slow')
  assert.equal(tierOf(9.9), 'slow')
  assert.equal(tierOf(10), 'steady')
  assert.equal(tierOf(99), 'steady')
  assert.equal(tierOf(100), 'fast')
  assert.equal(tierOf(299), 'fast')
  assert.equal(tierOf(300), 'blazing')
  assert.equal(tierOf(799), 'blazing')
  assert.equal(tierOf(800), 'ultra')
})

test('numbers read the way a meter reads them', () => {
  assert.equal(formatTokens(999), '999')
  assert.equal(formatTokens(1500), '1.5k')
  assert.equal(formatTokens(123456), '123k')
  assert.equal(formatTokens(2_500_000), '2.50M')
  assert.equal(formatRate(0), '0')
  assert.equal(formatRate(4.2), '4.20')
  assert.equal(formatRate(42.5), '42.5')
  assert.equal(formatRate(420), '420')
  assert.equal(formatRate(4200), '4.2k')
  assert.equal(formatCost(0), '$0')
  assert.equal(formatCost(0.0012), '$0.0012')
  assert.equal(formatCost(0.1234), '$0.123')
  assert.equal(formatCost(4.5), '$4.50')
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(850), '850ms')
  assert.equal(formatDuration(4200), '4.2s')
  assert.equal(formatDuration(90_000), '1.5m')
})

test('a step reads its own token counts', () => {
  assert.equal(stepTokens({ input: 767, output: 700, reasoning: 56, cacheRead: 94200 }), 'in 767 · out 756 · think 56 · cache 94.2k')
  assert.equal(stepTokens({ input: 10, output: 15, reasoning: 5, cacheRead: 0 }), 'in 10 · out 20 · think 5')
  assert.equal(stepTokens({ input: 10, output: 15, reasoning: 0, cacheRead: 0 }), 'in 10 · out 15')
})

test('the headline uses the live speed when no completed step rate exists', () => {
  assert.equal(headlineRate({ lastStepRate: null, speed: 42.5 }), 42.5)
  assert.equal(headlineRate({ lastStepRate: 30, speed: 42.5 }), 30)
  assert.equal(headlineRate({ lastStepRate: 0, speed: 42.5 }), 0)
})

test('steps are grouped per model with their share, cache hit and rate', () => {
  const rows = modelUsage([
    { model: 'model-a', input: 100, output: 50, reasoning: 0, cacheRead: 900, cacheWrite: 0, rate: 20 },
    { model: 'model-a', input: 100, output: 50, reasoning: 0, cacheRead: 900, cacheWrite: 0, rate: 40 },
    { model: 'model-b', input: 400, output: 200, reasoning: 0, cacheRead: 200, cacheWrite: 0, rate: null }
  ])
  assert.equal(rows.length, 2)
  const a = rows.find((row) => row.model === 'model-a')
  const b = rows.find((row) => row.model === 'model-b')
  assert.equal(a?.steps, 2)
  assert.equal(a?.stepShare, 67)
  assert.equal(a?.cacheHit, 90)
  assert.equal(a?.avgRate, 30)
  assert.equal(b?.steps, 1)
  assert.equal(b?.stepShare, 33)
  assert.equal(b?.cacheHit, 33)
  assert.equal(b?.avgRate, null, 'a step without a rate leaves the average empty')
  // The bigger consumer comes first: model-a used 2100 tokens, model-b 800.
  assert.equal(rows[0]?.model, 'model-a')
  assert.equal(rows[0]?.tokenShare, 72)
  assert.equal(rows[1]?.tokenShare, 28)
})

test('a session whole usage per model counts its steps once', () => {
  const rows = modelUsage([
    { model: 'a', input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, steps: 12 }
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.steps, 12, 'the source already counted the steps')
  assert.equal(rows[0]?.stepShare, 100)
})
