import { assert, test } from 'orca/testing'
import {
  buildPriceBook,
  fetchPriceBookSnapshot,
  parsePriceBookSnapshot,
  PRICE_SNAPSHOT_KEY,
  syncPriceBookSnapshot
} from './models-dev'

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
      'broken-rate': { cost: { input: 'nope', output: 1 } },
      'gpt-empty-rate': { cost: { input: '', output: 1 } },
      'gpt-boolean-rate': { cost: { input: true, output: 1 } },
      'gpt-array-rate': { cost: { input: [], output: 1 } },
      'gpt-negative-rate': { cost: { input: -1, output: 1 } }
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
  assert.equal(snapshot.models['openai/gpt-empty-rate'], undefined)
  assert.equal(snapshot.models['openai/gpt-boolean-rate'], undefined)
  assert.equal(snapshot.models['openai/gpt-array-rate'], undefined)
  assert.equal(snapshot.models['openai/gpt-negative-rate'], undefined)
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
  assert.equal(parsePriceBookSnapshot({ ...snapshot, models: {}, families: {}, bare: {} }), null)
  assert.equal(parsePriceBookSnapshot({ ...snapshot, retrievedAt: '2026-99-99' }), null)
  assert.equal(parsePriceBookSnapshot({ ...snapshot, retrievedAt: '2026-02-30' }), null)
  assert.equal(parsePriceBookSnapshot({ ...snapshot, families: { bad: 'toString' } }), null)
  assert.equal(parsePriceBookSnapshot({ ...snapshot, bare: { bad: 'toString' } }), null)

  const protoSnapshot = JSON.parse(
    JSON.stringify({ ...snapshot, models: { ['__proto__']: [1, 2, 3, 4] }, families: {}, bare: {} })
  )
  const parsedProto = parsePriceBookSnapshot(protoSnapshot)
  assert.notEqual(parsedProto, null)
  assert.equal(Object.keys(parsedProto?.models ?? {}).length, 1)
  assert.equal(Object.hasOwn(parsedProto?.models ?? {}, '__proto__'), true)
  assert.deepEqual(parsedProto?.models['__proto__'], [1, 2, 3, 4])
})

test('manual sync persists a fresh snapshot and reports its model count', async () => {
  let stored: unknown = null
  const writes: unknown[] = []
  const storage = {
    get: async () => stored,
    set: async (key: string, value: unknown) => {
      assert.equal(key, PRICE_SNAPSHOT_KEY)
      stored = value
      writes.push(value)
    }
  }
  const result = await syncPriceBookSnapshot(
    storage,
    async () => new Response(JSON.stringify(api), { status: 200 }),
    '2026-12-02'
  )
  assert.equal(result.persisted, true)
  assert.equal(result.count, 3)
  assert.equal(result.snapshot.retrievedAt, '2026-12-02')
  assert.equal(writes.length, 1)
  assert.deepEqual(parsePriceBookSnapshot(stored), result.snapshot)
})

test('a failed manual sync leaves the previous snapshot untouched', async () => {
  const previous = buildPriceBook(api, '2026-12-01')
  let stored: unknown = previous
  let writes = 0
  const storage = {
    get: async () => stored,
    set: async () => {
      writes += 1
    }
  }
  let failed = false
  try {
    await syncPriceBookSnapshot(storage, async () => new Response('no', { status: 503 }), '2026-12-02')
  } catch (error) {
    failed = true
    assert.equal(String(error), 'Error: models.dev answered 503')
  }
  assert.equal(failed, true)
  assert.equal(writes, 0)
  assert.equal(stored, previous)
})

test('a storage failure still returns the fresh snapshot as not persisted', async () => {
  const result = await syncPriceBookSnapshot(
    {
      get: async () => null,
      set: async () => {
        throw new Error('disk full')
      }
    },
    async () => new Response(JSON.stringify(api), { status: 200 }),
    '2026-12-02'
  )
  assert.equal(result.persisted, false)
  assert.equal(result.count, 3)
  assert.equal(result.snapshot.models['openai/gpt-5'][0], 1.234568)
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
