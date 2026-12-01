import type { PriceBookSnapshot } from './models-dev'

export function priceBookSummary(retrievedAt: string, count: number): string {
  return `models.dev ${retrievedAt} · ${count} model${count === 1 ? '' : 's'}`
}

export function priceSnapshotSummary(snapshot: PriceBookSnapshot): string {
  return priceBookSummary(snapshot.retrievedAt, Object.keys(snapshot.models).length)
}

export function priceCoverageNote(missing: number): string {
  if (missing === 0) {
    return 'every model has a rate'
  }
  return `${missing} model${missing === 1 ? '' : 's'} without a published rate, so the value is a floor`
}

export function priceSyncButtonLabel(syncing: boolean): string {
  return syncing ? 'Syncing…' : 'Sync models.dev'
}

export function priceSyncResultText(count: number, persisted: boolean): string {
  if (!persisted) {
    return `Synced ${count} model${count === 1 ? '' : 's'} for this session; the snapshot could not be saved.`
  }
  return `Synced ${count} model${count === 1 ? '' : 's'} from models.dev.`
}

export function priceSyncErrorText(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  return `Could not sync models.dev: ${detail.slice(0, 120)}`
}
