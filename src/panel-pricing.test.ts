import { assert, test } from 'orca/testing'
import type { PriceBookSnapshot } from './models-dev'
import {
  priceBookSummary,
  priceCoverageNote,
  priceSnapshotSummary,
  priceSyncButtonLabel,
  priceSyncErrorText,
  priceSyncResultText
} from './panel-pricing'

const snapshot: PriceBookSnapshot = {
  version: 1,
  source: 'https://models.dev/api.json',
  retrievedAt: '2026-12-02',
  models: {
    'openai/gpt-5': [1, 2, 3, 4],
    'anthropic/claude': [1, 2, 3, 4],
    'google/gemini': [1, 2, 3, 4]
  },
  families: {},
  bare: {}
}

test('price snapshot summaries show the date and model count', () => {
  assert.equal(priceBookSummary('2026-12-02', 1), 'models.dev 2026-12-02 · 1 model')
  assert.equal(priceBookSummary('2026-12-02', 3), 'models.dev 2026-12-02 · 3 models')
  assert.equal(priceSnapshotSummary(snapshot), 'models.dev 2026-12-02 · 3 models')
})

test('price coverage text reflects missing official rates', () => {
  assert.equal(priceCoverageNote(0), 'every model has a rate')
  assert.equal(priceCoverageNote(1), '1 model without a published rate, so the value is a floor')
  assert.equal(priceCoverageNote(2), '2 models without a published rate, so the value is a floor')
})

test('price sync status text reflects progress and persistence', () => {
  assert.equal(priceSyncButtonLabel(false), 'Sync models.dev')
  assert.equal(priceSyncButtonLabel(true), 'Syncing…')
  assert.equal(priceSyncResultText(3, true), 'Synced 3 models from models.dev.')
  assert.equal(
    priceSyncResultText(3, false),
    'Synced 3 models for this session; the snapshot could not be saved.'
  )
  assert.equal(priceSyncErrorText(new Error('offline')), 'Could not sync models.dev: offline')
})
