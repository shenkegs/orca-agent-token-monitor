import { assert, test } from 'orca/testing'
import { buildPriceBook, fetchPriceBookSnapshot, parsePriceBookSnapshot } from './models-dev'

const api = {
  openrouter: {
    models: {
      'openai/gpt-5': { cost: { input: 99, output: 99 } }
    }
  },
  openai: {
    models: {
      'gpt-5': {
        cost: { input: 1.23456789, output: 10, cache_read: 0.125 },
        family: 'gpt',
        release_date: '2025-01-01'
      },
      'gpt-5-mini': {
        cost: { input: 0.25, output: 2, cache_read: 0.025, cache_write: 0.5 },
        family: 'gpt',
        release_date: '2025-02-01'
      },
      'claude-sonnet': { cost: { input: 3, output: 15 } },
      'broken-rate': { cost: { input: 'nope', output: 1 } }
    }
  },
  anthropic: {
    models: {
      'claude-sonnet-4-6': {
        cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
        family: 'claude-sonnet',
        release_date: '2025-03-01'
      }
    }
  }
}

test('models.dev sync keeps first-party brands and builds lookup maps', () => {
  const snapshot = buildPriceBook(api, '2026-12-02')
  assert.equal(snapshot.version, 1)
  assert.equal(snapshot.source, 'https://models.dev/api.json')
  assert.equal(snapshot.retrievedAt, '2026-12-02')
  assert.deepEqual(Object.keys(snapshot.models).sort(), [
    'anthropic/claude-sonnet-4-6',
    'openai/gpt-5',
    'openai/gpt-5-mini'
  ])
  assert.deepEqual(snapshot.models['openai/gpt-5'], [1.234568, 10, 0.125, 0])
  assert.deepEqual(snapshot.models['openai/gpt-5-mini'], [0.25, 2, 0.025, 0.5])
  assert.equal(snapshot.families.gpt, 'openai/gpt-5-mini')
  assert.equal(snapshot.families['claude-sonnet'], 'anthropic/claude-sonnet-4-6')
  assert.equal(snapshot.bare['gpt-5'], 'openai/gpt-5')
  assert.equal(snapshot.bare['claude-sonnet-4-6'], 'anthropic/claude-sonnet-4-6')
  assert.equal(snapshot.models['openai/claude-sonnet'], undefined)
  assert.equal(snapshot.models['openai/broken-rate'], undefined)
  assert.equal(snapshot.models['openrouter/openai/gpt-5'], undefined)
})

test('a stored models.dev snapshot round-trips and corrupt values are rejected', () => {
  const snapshot = buildPriceBook(api, '2026-12-02')
  assert.deepEqual(parsePriceBookSnapshot(JSON.parse(JSON.stringify(snapshot))), snapshot)
  assert.equal(parsePriceBookSnapshot(null), null)
  assert.equal(parsePriceBookSnapshot({ ...snapshot, version: 2 }), null)
  assert.equal(
    parsePriceBookSnapshot({ ...snapshot, models: { 'openai/gpt-5': [1, 2, 3] } }),
    null
  )
  assert.equal(
    parsePriceBookSnapshot({ ...snapshot, models: { 'openai/gpt-5': [1, 2, 3, 'bad'] } }),
    null
  )
})

test('models.dev fetch checks the response and builds a snapshot', async () => {
  const snapshot = await fetchPriceBookSnapshot(
    async () => new Response(JSON.stringify(api), { status: 200 }),
    '2026-12-02'
  )
  assert.equal(snapshot.retrievedAt, '2026-12-02')
  assert.equal(snapshot.models['openai/gpt-5'][0], 1.234568)

  let failed = false
  try {
    await fetchPriceBookSnapshot(async () => new Response('no', { status: 503 }), '2026-12-02')
  } catch (error) {
    failed = true
    assert.equal(String(error), 'Error: models.dev answered 503')
  }
  assert.equal(failed, true)
})
