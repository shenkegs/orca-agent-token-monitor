// Regenerate src/price-book.ts from models.dev's public price list.
//
//   node scripts/sync-prices.mjs
//
// models.dev publishes every model's list price per 1M tokens under the MIT licence
// (https://models.dev/api.json). The snapshot is committed, so the plugin never asks the
// network at runtime: a price change arrives with a release, and the date under the rates
// says how fresh the snapshot is.
//
// Only the model makers' own APIs are in the book — OpenAI, Anthropic, Google, Moonshot,
// DeepSeek, Mistral, Zhipu, MiniMax, StepFun, xAI, Meta, Cohere, Alibaba and the like.
// Clouds and resellers (OpenRouter, Bedrock, Vertex, Azure, the coding and token plans)
// sell other makers' models at their own rates, so they are left out: a token is priced
// at the price its maker charges.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = 'https://models.dev/api.json'
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'price-book.ts')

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

/**
 * The models a maker's own API lists under that maker's brand. A platform that also sells
 * other makers' models (Alibaba's Model Studio, NVIDIA's catalogue) would price them at
 * their own rate, so those entries are left out: a token is priced at the price its maker
 * charges. A model id that carries no brand token is dropped.
 */
const BRAND = {
  openai: ['gpt', 'o1', 'o3', 'o4', 'chatgpt', 'codex', 'dall-e', 'text-embedding', 'davinci', 'babbage'],
  anthropic: ['claude'],
  google: ['gemini', 'gemma', 'imagen', 'veo', 'chirp'],
  moonshotai: ['kimi', 'moonshot'],
  deepseek: ['deepseek'],
  mistral: ['mistral', 'codestral', 'magistral', 'ministral', 'devstral', 'pixtral', 'magistral'],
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

/** When a model id carries no provider, this order decides whose price is used. */
const PROVIDER_PRIORITY = FIRST_PARTY

/**
 * A provider may carry a few models from another maker; those are dropped model by model
 * (see isNative). The provider itself only has to be a model maker's own API.
 */
const MIN_NATIVE = 0

function ratesOf(model) {
  const cost = model.cost
  if (!cost) {
    return null
  }
  const input = Number(cost.input ?? 0)
  const output = Number(cost.output ?? 0)
  const cacheRead = Number(cost.cache_read ?? 0)
  const cacheWrite = Number(cost.cache_write ?? 0)
  if (![input, output, cacheRead, cacheWrite].every((value) => Number.isFinite(value))) {
    return null
  }
  return [input, output, cacheRead, cacheWrite]
}

/** The model belongs to this provider, not to another maker sold through it. */
function isNative(provider, model) {
  const canonical = typeof model.canonical_model_id === 'string' ? model.canonical_model_id : null
  return canonical === null || canonical.startsWith(`${provider}/`)
}

/** The model carries the maker's brand, so it is that maker's own model. */
function hasBrand(provider, id) {
  const tokens = BRAND[provider]
  if (tokens === undefined) {
    return true
  }
  const bare = id.toLowerCase()
  return tokens.some((token) => bare.includes(token))
}

const response = await fetch(SOURCE)
if (!response.ok) {
  throw new Error(`models.dev answered ${response.status}`)
}
const api = await response.json()

const models = {}
const families = {}
const bare = {}
let skipped = 0

for (const provider of FIRST_PARTY) {
  const entry = api[provider]
  if (entry === undefined) {
    continue
  }
  const list = entry.models ?? {}
  const all = Object.values(list)
  if (all.length === 0) {
    continue
  }
  const native = all.filter((model) => isNative(provider, model)).length
  if (native / all.length < MIN_NATIVE) {
    skipped += 1
    continue
  }
  for (const [id, model] of Object.entries(list)) {
    const prices = ratesOf(model)
    if (prices === null || !isNative(provider, model) || !hasBrand(provider, id)) {
      continue
    }
    const key = `${provider}/${id}`
    models[key] = prices
    const family = typeof model.family === 'string' ? model.family : null
    if (family !== null) {
      const current = families[family]
      const currentDate = current === undefined ? '' : (current.release ?? '')
      if (current === undefined || (model.release_date ?? '') > currentDate) {
        families[family] = { key, release: model.release_date ?? '' }
      }
    }
    const short = id
    const rank = PROVIDER_PRIORITY.indexOf(provider)
    const existing = bare[short]
    if (
      existing === undefined ||
      (rank >= 0 && rank < existing.rank) ||
      (rank === existing.rank && existing.provider !== provider)
    ) {
      bare[short] = { key, rank: rank >= 0 ? rank : 999, provider }
    }
  }
}

const round = (value) => Math.round(value * 1e6) / 1e6
const entries = Object.entries(models)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([id, prices]) => `  '${id}': [${prices.map(round).join(', ')}]`)

const file = `// Generated by scripts/sync-prices.mjs — do not edit.
// Official list prices from ${SOURCE} (MIT), first-party APIs only.
// Rates are US dollars per 1M tokens: [input, output, cache read, cache write].
export const PRICE_BOOK_SOURCE = '${SOURCE}'
export const PRICE_BOOK_RETRIEVED = '${new Date().toISOString().slice(0, 10)}'

export type Prices = [input: number, output: number, cacheRead: number, cacheWrite: number]

export const PRICE_BOOK: Record<string, Prices> = {
${entries.join(',\n')}
}

/** A family name to its newest member, e.g. "claude-sonnet" -> the latest Sonnet. */
export const PRICE_FAMILIES: Record<string, string> = {
${Object.entries(families)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([family, entry]) => `  '${family}': '${entry.key}'`)
  .join(',\n')}
}

/** A model id without its provider to the price book's key for it. */
export const PRICE_BARE: Record<string, string> = {
${Object.entries(bare)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([id, entry]) => `  '${id}': '${entry.key}'`)
  .join(',\n')}
}
`

writeFileSync(OUT, file, 'utf8')
console.log(
  `wrote ${OUT}: ${entries.length} models from ${FIRST_PARTY.length} first-party providers, ` +
    `${Object.keys(families).length} families, ${Object.keys(bare).length} bare ids` +
    (skipped > 0 ? ` (${skipped} providers skipped as resellers)` : '')
)
