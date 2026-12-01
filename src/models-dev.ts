// The models.dev price list, reduced to the model makers' own first-party APIs.
//
// The release script and the runtime sync button share this filter so a manual refresh
// cannot quietly start including clouds, resellers, or another maker's model.
import type { Prices } from './price-book'

export const MODELS_DEV_SOURCE = 'https://models.dev/api.json'
export const PRICE_SNAPSHOT_KEY = 'prices.official.v1'

export type PriceBookSnapshot = {
  version: 1
  source: string
  retrievedAt: string
  models: Record<string, Prices>
  families: Record<string, string>
  bare: Record<string, string>
}

export interface PriceSnapshotStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: PriceBookSnapshot): Promise<unknown>
}

/** The model makers whose own API prices are the default. */
const FIRST_PARTY = [
  'openai',
  'anthropic',
  'google',
  'moonshotai',
  'deepseek',
  'mistral',
  'zhipuai',
  'minimax',
  'minimax-cn',
  'stepfun',
  'xai',
  'meta',
  'cohere',
  'alibaba',
  'ai21',
  'perplexity',
  'upstage',
  'xiaomi',
  'sakana',
  'poolside'
]

/** The model makers' own brands; platforms selling other makers' models are excluded. */
const BRAND: Record<string, string[]> = {
  openai: ['gpt', 'o1', 'o3', 'o4', 'chatgpt', 'codex', 'dall-e', 'text-embedding', 'davinci', 'babbage'],
  anthropic: ['claude'],
  google: ['gemini', 'gemma', 'imagen', 'veo', 'chirp'],
  moonshotai: ['kimi', 'moonshot'],
  deepseek: ['deepseek'],
  mistral: ['mistral', 'codestral', 'magistral', 'ministral', 'devstral', 'pixtral'],
  zhipuai: ['glm', 'chatglm'],
  minimax: ['minimax'],
  'minimax-cn': ['minimax'],
  stepfun: ['step'],
  xai: ['grok'],
  meta: ['llama'],
  cohere: ['command', 'cohere', 'embed'],
  alibaba: ['qwen', 'tongyi', 'wanx'],
  ai21: ['jamba', 'ai21'],
  perplexity: ['sonar', 'perplexity'],
  upstage: ['solar', 'upstage'],
  xiaomi: ['mimo', 'xiaomi'],
  sakana: ['sakana', 'eureka'],
  poolside: ['poolside']
}

const PROVIDER_PRIORITY = FIRST_PARTY

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rateOf(value: unknown): number | null {
  if (value === undefined) {
    return 0
  }
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function ratesOf(model: Record<string, unknown>): Prices | null {
  if (!isRecord(model.cost)) {
    return null
  }
  const cost = model.cost
  const input = rateOf(cost.input)
  const output = rateOf(cost.output)
  const cacheRead = rateOf(cost.cache_read)
  const cacheWrite = rateOf(cost.cache_write)
  if ([input, output, cacheRead, cacheWrite].some((value) => value === null)) {
    return null
  }
  return [input, output, cacheRead, cacheWrite] as Prices
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** The model belongs to this provider, not to another maker sold through it. */
function isNative(provider: string, model: Record<string, unknown>): boolean {
  const canonical = typeof model.canonical_model_id === 'string' ? model.canonical_model_id : null
  return canonical === null || canonical.startsWith(`${provider}/`)
}

/** The model carries the maker's brand, so it is that maker's own model. */
function hasBrand(provider: string, id: string): boolean {
  const tokens = BRAND[provider]
  if (tokens === undefined) {
    return true
  }
  const bare = id.toLowerCase()
  return tokens.some((token) => bare.includes(token))
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

/** Reduce models.dev's public API payload to the plugin's official price snapshot. */
export function buildPriceBook(
  api: unknown,
  retrievedAt = new Date().toISOString().slice(0, 10)
): PriceBookSnapshot {
  if (!isRecord(api)) {
    throw new Error('models.dev returned an invalid price list')
  }
  if (!isCalendarDate(retrievedAt)) {
    throw new Error('models.dev returned an invalid snapshot date')
  }
  const models: Record<string, Prices> = {}
  const families: Record<string, string> = {}
  const familyReleases: Record<string, string> = {}
  const bare: Record<string, string> = {}
  const bareRank: Record<string, number> = {}

  for (const provider of FIRST_PARTY) {
    const entry = api[provider]
    if (!isRecord(entry) || !isRecord(entry.models)) {
      continue
    }
    const list = entry.models
    const all = Object.values(list)
    if (all.length === 0) {
      continue
    }
    const native = all.filter((model) => isRecord(model) && isNative(provider, model)).length
    if (native === 0) {
      continue
    }
    for (const [id, value] of Object.entries(list)) {
      if (!isRecord(value)) {
        continue
      }
      const prices = ratesOf(value)
      if (prices === null || !isNative(provider, value) || !hasBrand(provider, id)) {
        continue
      }
      const key = `${provider}/${id}`
      models[key] = prices.map(round) as Prices
      const family = typeof value.family === 'string' ? value.family : null
      if (family !== null) {
        const release = typeof value.release_date === 'string' ? value.release_date : ''
        const currentRelease = familyReleases[family]
        if (currentRelease === undefined || release > currentRelease) {
          families[family] = key
          familyReleases[family] = release
        }
      }
      const rank = PROVIDER_PRIORITY.indexOf(provider)
      const currentRank = bareRank[id]
      if (currentRank === undefined || (rank >= 0 && rank < currentRank)) {
        bare[id] = key
        bareRank[id] = rank >= 0 ? rank : 999
      }
    }
  }

  if (Object.keys(models).length === 0) {
    throw new Error('models.dev returned no first-party prices')
  }
  return { version: 1, source: MODELS_DEV_SOURCE, retrievedAt, models, families, bare }
}

function isPrices(value: unknown): value is Prices {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((rate) => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0)
  )
}

function isStringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string')
}

/** Validate a snapshot read from plugin storage before it can affect pricing. */
export function parsePriceBookSnapshot(value: unknown): PriceBookSnapshot | null {
  if (!isRecord(value) || value.version !== 1 || value.source !== MODELS_DEV_SOURCE) {
    return null
  }
  if (typeof value.retrievedAt !== 'string' || !isCalendarDate(value.retrievedAt)) {
    return null
  }
  if (!isRecord(value.models) || !isStringMap(value.families) || !isStringMap(value.bare)) {
    return null
  }
  if (Object.keys(value.models).length === 0) {
    return null
  }
  const entries: Array<[string, Prices]> = []
  for (const [id, rates] of Object.entries(value.models)) {
    if (!isPrices(rates)) {
      return null
    }
    entries.push([id, rates])
  }
  const models = Object.fromEntries(entries)
  if (Object.keys(models).length === 0) {
    return null
  }
  for (const [family, key] of Object.entries(value.families)) {
    if (!Object.prototype.hasOwnProperty.call(models, key)) {
      return null
    }
  }
  for (const [id, key] of Object.entries(value.bare)) {
    if (!Object.prototype.hasOwnProperty.call(models, key)) {
      return null
    }
  }
  return {
    version: 1,
    source: MODELS_DEV_SOURCE,
    retrievedAt: value.retrievedAt,
    models,
    families: value.families,
    bare: value.bare
  }
}

/** Fetch a fresh snapshot, then persist it without letting storage failures hide the data. */
export async function syncPriceBookSnapshot(
  storage: PriceSnapshotStorage,
  fetcher: typeof fetch = fetch,
  retrievedAt = new Date().toISOString().slice(0, 10)
): Promise<{ snapshot: PriceBookSnapshot; count: number; persisted: boolean }> {
  const snapshot = await fetchPriceBookSnapshot(fetcher, retrievedAt)
  try {
    await storage.set(PRICE_SNAPSHOT_KEY, snapshot)
    return { snapshot, count: Object.keys(snapshot.models).length, persisted: true }
  } catch {
    return { snapshot, count: Object.keys(snapshot.models).length, persisted: false }
  }
}

/** Fetch and validate a fresh official snapshot. The caller decides when to use the network. */
export async function fetchPriceBookSnapshot(
  fetcher: typeof fetch = fetch,
  retrievedAt = new Date().toISOString().slice(0, 10)
): Promise<PriceBookSnapshot> {
  const response = await fetcher(MODELS_DEV_SOURCE)
  if (!response.ok) {
    throw new Error(`models.dev answered ${response.status}`)
  }
  const api: unknown = await response.json()
  return buildPriceBook(api, retrievedAt)
}
