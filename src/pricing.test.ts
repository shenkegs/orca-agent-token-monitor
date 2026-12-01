// Pricing: the official book, the person's overrides, and what a session's tokens cost.
import { assert, test } from 'orca/testing'
import {
  apiValue,
  parsePriceBook,
  resolvePrice,
  searchFamilies,
  searchPrices,
  toPriceBook,
  valueOf,
  type PriceBook
} from './pricing'

test('the official book prices the makers own models', () => {
  const claude = resolvePrice('anthropic/claude-sonnet-4-6')
  assert.equal(claude.source, 'official')
  assert.equal(claude.rates?.input, 3)
  assert.equal(claude.rates?.output, 15)
  assert.equal(claude.rates?.cacheRead, 0.3)
  assert.equal(claude.rates?.cacheWrite, 3.75)

  const gpt = resolvePrice('openai/gpt-5')
  assert.equal(gpt.source, 'official')
  assert.equal(gpt.rates?.input, 1.25)

  // A model id without its provider still finds its maker's price.
  const bare = resolvePrice('gpt-5')
  assert.equal(bare.source, 'official')
  assert.equal(bare.rates?.output, 10)
  assert.equal(bare.key, 'openai/gpt-5')

  // A family name resolves to its newest member.
  const family = resolvePrice('claude-sonnet')
  assert.equal(family.source, 'family')
  assert.ok(family.rates !== null)
})

test('a supplied official book drives exact, bare, family, and search lookups', () => {
  const book: PriceBook = {
    models: {
      'vendor/fresh': [1, 2, 3, 4],
      'vendor/family-new': [5, 6, 7, 8]
    },
    families: { family: 'vendor/family-new' },
    bare: { fresh: 'vendor/fresh' }
  }
  assert.deepEqual(resolvePrice('vendor/fresh', {}, book).rates, { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })
  assert.equal(resolvePrice('fresh', {}, book).key, 'vendor/fresh')
  assert.equal(resolvePrice('family', {}, book).key, 'vendor/family-new')
  assert.equal(resolvePrice('family', {}, book).source, 'family')
  assert.deepEqual(searchPrices('fresh', 5, book), [
    { id: 'vendor/fresh', rates: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }
  ])
  assert.deepEqual(searchFamilies('family', 5, book), ['family'])
  const override = { input: 9, output: 9, cacheRead: 9, cacheWrite: 9 }
  assert.equal(resolvePrice('vendor/fresh', { 'vendor/fresh': override }, book).source, 'override')
  const value = apiValue(
    [{ model: 'fresh', input: 1_000_000, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }],
    {},
    book
  )
  assert.equal(value.value, 1)
})

test('a model nobody publishes a rate for has no price', () => {
  const unknown = resolvePrice('some-vendor/unknown-model-9000')
  assert.equal(unknown.source, 'none')
  assert.equal(unknown.rates, null)
})

test('a model id without its provider finds its maker price', () => {
  // The maker publishes it under its international name; the CN id still resolves.
  const resolved = resolvePrice('minimax-cn/MiniMax-M3.1-Flash')
  assert.equal(resolved.source, 'official')
  assert.equal(resolved.key, 'minimax/MiniMax-M3.1-Flash')
  assert.equal(resolved.rates?.output, 0.6)
})

test('the CN StepFun id resolves to the maker published rate', () => {
  const resolved = resolvePrice('stepfun-cn/step-5')
  assert.equal(resolved.source, 'official')
  assert.equal(resolved.key, 'stepfun/step-5')
  assert.equal(resolved.rates?.input, 1.05043)
  assert.equal(resolved.rates?.output, 3.00124)
  assert.equal(resolved.rates?.cacheRead, 0.10504)
  assert.equal(resolved.rates?.cacheWrite, 0)
})

test('the person own rates win over the official ones', () => {
  const overrides = {
    'minimax-cn/MiniMax-M3.1-Flash': { input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0 }
  }
  const resolved = resolvePrice('minimax-cn/MiniMax-M3.1-Flash', overrides)
  assert.equal(resolved.source, 'override')
  assert.equal(resolved.rates?.output, 2)
  // The official entry is untouched.
  assert.equal(resolvePrice('anthropic/claude-sonnet-4-6', overrides).source, 'official')
})

test('tokens are priced per 1M', () => {
  const rates = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  const value = valueOf(
    { input: 1_000_000, output: 1_000_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    rates
  )
  assert.ok(value !== null)
  assert.equal(Math.round((value ?? 0) * 1000) / 1000, 18)
  assert.equal(valueOf({ input: 1, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, null), null)
})

test('a session is priced step by step, and unpriced models are named', () => {
  const value = apiValue([
    {
      model: 'anthropic/claude-sonnet-4-6',
      input: 1_000_000,
      output: 100_000,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0
    },
    {
      model: 'some-vendor/unknown-model-9000',
      input: 1_000_000,
      output: 100_000,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0
    }
  ])
  assert.equal(value.complete, false)
  assert.deepEqual(value.missing, ['some-vendor/unknown-model-9000'])
  // 3 $/1M input plus 15 $/1M output on the priced step.
  assert.equal(Math.round(value.value * 1000) / 1000, 4.5)

  const withOverride = apiValue(
    [
      {
        model: 'anthropic/claude-sonnet-4-6',
        input: 1_000_000,
        output: 100_000,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0
      },
      {
        model: 'some-vendor/unknown-model-9000',
        input: 1_000_000,
        output: 100_000,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0
      }
    ],
    { 'some-vendor/unknown-model-9000': { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }
  )
  assert.equal(withOverride.complete, true)
  // 4.5 for the Claude step plus 1.2 for the overridden one (1 $/1M in, 2 $/1M out).
  assert.equal(Math.round(withOverride.value * 1000) / 1000, 5.7)
})

test('a price book can be imported in either shape', () => {
  const compact = parsePriceBook('{"provider/model": [1, 2, 0.5, 3]}')
  assert.deepEqual(compact['provider/model'], { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 3 })

  const named = parsePriceBook(
    '{"provider/model": {"input": 1, "output": 2, "cache_read": 0.5, "cache_write": 3}}'
  )
  assert.deepEqual(named['provider/model'], { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 3 })

  // A whole book with its metadata is read, too.
  const book = parsePriceBook(
    '{"source": "https://models.dev/api.json", "models": {"a/b": [1, 2, 3, 4]}}'
  )
  assert.deepEqual(book['a/b'], { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })
  assert.equal(book.source, undefined)

  const exported = toPriceBook(compact)
  assert.deepEqual(exported['provider/model'], [1, 2, 0.5, 3])
})

test('the official prices can be searched', () => {
  const hits = searchPrices('claude-sonnet-4-6', 5)
  assert.ok(hits.length > 0)
  assert.ok(hits.every((hit) => hit.id.includes('claude-sonnet-4-6')))
  assert.deepEqual(searchPrices('', 5), [])
})
