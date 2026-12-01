// What the tokens would cost at published list prices, and what the agent recorded.
//
// The official book is models.dev's snapshot (MIT, see src/price-book.ts): list prices per
// 1M tokens, committed with the plugin as the offline fallback. A manual sync can replace
// it with a newer plugin-local snapshot. The person can add their own rates for models the
// book does not carry (or whose vendor publishes elsewhere), and import a book from
// elsewhere; those overrides win over the official rates.
import { PRICE_BARE, PRICE_BOOK, PRICE_FAMILIES, type Prices } from './price-book'

export interface PriceBook {
  models: Record<string, Prices>
  families: Record<string, string>
  bare: Record<string, string>
}

export const BUNDLED_PRICE_BOOK: PriceBook = {
  models: PRICE_BOOK,
  families: PRICE_FAMILIES,
  bare: PRICE_BARE
}

// A type alias, not an interface: the frame's storage takes a JsonValue, and only type
// aliases carry an implicit index signature.
export type PriceRates = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type PriceSource = 'override' | 'official' | 'family' | 'none'

export interface ResolvedPrice {
  rates: PriceRates | null
  source: PriceSource
  /** The book key the rates came from. */
  key: string | null
  /** The model id the rates were resolved for. */
  model: string
}

/** The tokens of one step or session. */
export interface TokenUsage {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

/** A step, or anything else that carries its tokens and its model. */
export interface PricedUsage extends TokenUsage {
  model?: string | null
}

function toRates(prices: Prices): PriceRates {
  return { input: prices[0], output: prices[1], cacheRead: prices[2], cacheWrite: prices[3] }
}

/** The id without its provider path, e.g. "openai/gpt-5" -> "gpt-5". */
function bareId(model: string): string {
  const slash = model.indexOf('/')
  return slash >= 0 ? model.slice(slash + 1) : model
}

/**
 * The rates for a model: a person's override first, then the official book (exact, then the
 * id without its provider, then the family), then nothing.
 */
export function resolvePrice(
  model: string | null | undefined,
  overrides: Record<string, PriceRates> = {},
  book: PriceBook = BUNDLED_PRICE_BOOK
): ResolvedPrice {
  const id = (model ?? '').trim()
  if (id === '') {
    return { rates: null, source: 'none', key: null, model: '' }
  }
  const override = overrides[id]
  if (override !== undefined) {
    return { rates: override, source: 'override', key: id, model: id }
  }
  const official = book.models[id]
  if (official !== undefined) {
    return { rates: toRates(official), source: 'official', key: id, model: id }
  }
  const bare = bareId(id)
  const byBare = book.bare[bare]
  if (byBare !== undefined) {
    const prices = book.models[byBare]
    if (prices !== undefined) {
      return { rates: toRates(prices), source: 'official', key: byBare, model: id }
    }
  }
  const family = book.families[bare] ?? book.families[id]
  if (family !== undefined) {
    const prices = book.models[family]
    if (prices !== undefined) {
      return { rates: toRates(prices), source: 'family', key: family, model: id }
    }
  }
  return { rates: null, source: 'none', key: null, model: id }
}

/** What a set of tokens costs at the given rates, in dollars. */
export function valueOf(tokens: TokenUsage, rates: PriceRates | null): number | null {
  if (rates === null) {
    return null
  }
  const generated = tokens.output + tokens.reasoning
  return (
    (tokens.input * rates.input +
      generated * rates.output +
      tokens.cacheRead * rates.cacheRead +
      tokens.cacheWrite * rates.cacheWrite) /
    1_000_000
  )
}

export interface ApiValue {
  /** The dollars the tokens would cost at list prices. */
  value: number
  /** Models that had no rate: the value is a floor, not a full price. */
  missing: string[]
  /** True when every model had a rate. */
  complete: boolean
  /** The models that were priced, with what each cost. */
  byModel: Map<string, number>
}

/** What a session's steps would cost at list prices. */
export function apiValue(
  usages: readonly PricedUsage[],
  overrides: Record<string, PriceRates> = {},
  book: PriceBook = BUNDLED_PRICE_BOOK
): ApiValue {
  let value = 0
  const missing = new Set<string>()
  const byModel = new Map<string, number>()
  for (const usage of usages) {
    const resolved = resolvePrice(usage.model, overrides, book)
    if (resolved.rates === null) {
      if (usage.model !== null && usage.model !== undefined && usage.model !== '') {
        missing.add(usage.model)
      }
      continue
    }
    const step = valueOf(usage, resolved.rates)
    if (step === null) {
      continue
    }
    value += step
    byModel.set(resolved.model, (byModel.get(resolved.model) ?? 0) + step)
  }
  return {
    value,
    missing: [...missing],
    complete: missing.size === 0,
    byModel
  }
}

/** The price book's own entries, for the search box: id -> rates. */
export function searchPrices(
  query: string,
  limit = 8,
  book: PriceBook = BUNDLED_PRICE_BOOK
): { id: string; rates: PriceRates }[] {
  const needle = query.trim().toLowerCase()
  const hits: { id: string; rates: PriceRates }[] = []
  if (needle === '') {
    return hits
  }
  for (const [id, prices] of Object.entries(book.models)) {
    if (id.toLowerCase().includes(needle)) {
      hits.push({ id, rates: toRates(prices) })
      if (hits.length >= limit) {
        break
      }
    }
  }
  return hits
}

/** The family names the book knows, for the search box's second suggestion. */
export function searchFamilies(query: string, limit = 5, book: PriceBook = BUNDLED_PRICE_BOOK): string[] {
  const needle = query.trim().toLowerCase()
  const hits: string[] = []
  for (const family of Object.keys(book.families)) {
    if (family.toLowerCase().includes(needle)) {
      hits.push(family)
      if (hits.length >= limit) {
        break
      }
    }
  }
  return hits
}

/** Read a price book someone pasted or exported: both the compact and the named shapes work. */
export function parsePriceBook(text: string): Record<string, PriceRates> {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('the price book is not an object')
  }
  const source = parsed as Record<string, unknown>
  const inner =
    typeof source.models === 'object' && source.models !== null
      ? (source.models as Record<string, unknown>)
      : source
  const book: Record<string, PriceRates> = {}
  for (const [id, value] of Object.entries(inner)) {
    if (id === 'source' || id === 'retrievedAt' || id === 'families') {
      continue
    }
    if (Array.isArray(value)) {
      const [input, output, cacheRead, cacheWrite] = value as number[]
      if ([input, output, cacheRead, cacheWrite].every((rate) => typeof rate === 'number' && Number.isFinite(rate))) {
        book[id] = { input, output, cacheRead: cacheRead ?? 0, cacheWrite: cacheWrite ?? 0 }
      }
      continue
    }
    if (typeof value === 'object' && value !== null) {
      const entry = value as Record<string, unknown>
      const input = Number(entry.input ?? entry.in ?? 0)
      const output = Number(entry.output ?? entry.out ?? 0)
      const cacheRead = Number(entry.cacheRead ?? entry.cache_read ?? 0)
      const cacheWrite = Number(entry.cacheWrite ?? entry.cache_write ?? 0)
      if ([input, output, cacheRead, cacheWrite].every((rate) => Number.isFinite(rate))) {
        book[id] = { input, output, cacheRead, cacheWrite }
      }
    }
  }
  return book
}

/** The rates as the compact shape, for exporting and pasting. */
export function toPriceBook(book: Record<string, PriceRates>): Record<string, [number, number, number, number]> {
  const out: Record<string, [number, number, number, number]> = {}
  for (const [id, rates] of Object.entries(book)) {
    out[id] = [rates.input, rates.output, rates.cacheRead, rates.cacheWrite]
  }
  return out
}
