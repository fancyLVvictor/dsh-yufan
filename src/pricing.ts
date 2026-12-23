/**
 * Local estimate pricing engine. All money is BigInt integer micro-yuan
 * (1 micro-yuan = 1e-6 CNY). No floating-point money arithmetic is used.
 */

import { classifyBeijingPeak, type PeakClassification, type RatePeriod } from './calendar.js'
import type { CustomPriceTable, PriceRateTable } from './config.js'
import type { UsageTotals } from './normalizer.js'
import { BUILTIN_PRICE_TABLES } from './pricing.defaults.js'
import { OFFICIAL_MODEL_ALIASES, normalizeModelKey } from './model-aliases.js'

const MICRO_UNITS_PER_YUAN = 1_000_000n
const TOKENS_PER_MILLION = 1_000_000n
const HALF_MICRO_UNIT = 500_000n

export type PriceSource = 'builtin' | 'custom'

export type UnpricedReason =
  | 'invalid-time'
  | 'invalid-usage'
  | 'unknown-model'
  | 'currency-mismatch'
  | 'no-effective-price'
  | 'invalid-price'
  | 'calendar-uncovered'

export interface PricedTokenGroup {
  tokens: number
  amountMicros: bigint
}

export interface PriceBreakdown {
  /** Cache-hit input tokens and their hit-price subtotal. */
  cacheRead: PricedTokenGroup
  /** Total input minus cacheRead: uncached input plus cache-write input, priced at cache-miss rate. */
  cacheMissInput: PricedTokenGroup
  /** Output tokens and their output-price subtotal. */
  output: PricedTokenGroup
}

export interface PriceVersionIdentity {
  source: PriceSource
  model: string
  currency: string
  effectiveDate: string
}

export interface PricedQuote {
  status: 'priced'
  model: string
  currency: string
  period: RatePeriod
  beijingDate: string
  calendarCovered: true
  priceVersion: PriceVersionIdentity
  /** Original decimal yuan-per-million-token strings selected for this request. */
  unitRates: PriceRateTable
  amountMicros: bigint
  breakdown: PriceBreakdown
}

export interface UnpricedQuote {
  status: 'unpriced'
  model: string
  currency: string
  reason: UnpricedReason
  period: RatePeriod | null
  beijingDate: string | null
  calendarCovered: boolean | null
}

export type PriceResult = PricedQuote | UnpricedQuote

export interface PriceUsageInput {
  /** Normalized billing buckets; null means usage was not reported. */
  usage: UsageTotals | null
  /** Event timestamp in epoch milliseconds. */
  requestTimeMs: number
  model: string
  currency: string
  customPriceTables?: readonly CustomPriceTable[]
}

interface CatalogEntry {
  source: PriceSource
  /** Original price-table model string, retained as priceVersion.model. */
  model: string
  /** Normalized matching key only; never written over the original model. */
  modelKey: string
  currency: string
  effectiveDate: string
  peak: PriceRateTable
  offPeak: PriceRateTable
}

interface ParsedRates {
  cacheHit: bigint
  cacheMiss: bigint
  output: bigint
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return false
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

/** Parse a yuan-per-million-token decimal into integer micro-yuan-per-million-token units. */
function parseRate(value: unknown): bigint | null {
  if (typeof value !== 'string') return null
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value)
  if (match === null) return null
  const fraction = (match[2] ?? '').padEnd(6, '0')
  return BigInt(match[1]) * MICRO_UNITS_PER_YUAN + BigInt(fraction === '' ? '0' : fraction)
}

function parseRates(raw: unknown): ParsedRates | null {
  if (!isRecord(raw)) return null
  const cacheHit = parseRate(raw.cacheHit)
  const cacheMiss = parseRate(raw.cacheMiss)
  const output = parseRate(raw.output)
  if (cacheHit === null || cacheMiss === null || output === null) return null
  return { cacheHit, cacheMiss, output }
}

function buildCatalog(customTables: readonly CustomPriceTable[]): CatalogEntry[] {
  const byIdentity = new Map<string, CatalogEntry>()
  const groups: readonly { source: PriceSource; tables: readonly CustomPriceTable[] }[] = [
    { source: 'builtin', tables: BUILTIN_PRICE_TABLES },
    { source: 'custom', tables: customTables },
  ]
  for (const group of groups) {
    for (const table of group.tables) {
      if (!isRecord(table)) continue
      if (typeof table.model !== 'string' || table.model.length === 0) continue
      if (typeof table.currency !== 'string' || typeof table.effectiveDate !== 'string') continue
      if (!isValidDate(table.effectiveDate)) continue
      const currency = table.currency.toUpperCase()
      const modelKey = normalizeModelKey(table.model)
      if (modelKey.length === 0) continue
      const key = `${modelKey}\u0000${currency}\u0000${table.effectiveDate}`
      // Custom entries come second and therefore replace a same-key built-in entry.
      byIdentity.set(key, {
        source: group.source,
        model: table.model,
        modelKey,
        currency,
        effectiveDate: table.effectiveDate,
        peak: table.peak,
        offPeak: table.offPeak,
      })
    }
  }
  return [...byIdentity.values()]
}

function validUsage(usage: UsageTotals | null | undefined): usage is UsageTotals {
  if (!isRecord(usage)) return false
  const fields = ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'totalTokens'] as const
  for (const field of fields) {
    const value = usage[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return false
  }
  if (!Number.isSafeInteger(usage.cacheReadTokens + usage.cacheWriteTokens)) return false
  if (usage.cacheReadTokens + usage.cacheWriteTokens > usage.inputTokens) return false
  return true
}

function unpriced(
  model: string,
  currency: string,
  reason: UnpricedReason,
  classification: PeakClassification | null,
): UnpricedQuote {
  return {
    status: 'unpriced',
    model,
    currency,
    reason,
    period: classification?.period ?? null,
    beijingDate: classification?.beijingDate ?? null,
    calendarCovered: classification?.calendarCovered ?? null,
  }
}

/**
 * Multiply tokens by a micro-yuan-per-million-token rate and round half-up to
 * an integer micro-yuan subtotal. The rounding is applied to each priced
 * component before summing, so displayed subtotals always add up exactly.
 */
function tokenCostMicros(tokens: number, rateMicrosPerMillion: bigint): bigint {
  return (BigInt(tokens) * rateMicrosPerMillion + HALF_MICRO_UNIT) / TOKENS_PER_MILLION
}

/**
 * Price one normalized usage record at its request occurrence time.
 *
 * Unknown models, mismatched currencies, dates before the first effective
 * table, invalid inputs, and years without a verified holiday calendar all
 * return an unpriced result. The function never guesses a price or converts currency.
 */
export function priceUsage(input: PriceUsageInput): PriceResult {
  const model = typeof input.model === 'string' ? input.model.trim() : ''
  const modelKey = normalizeModelKey(model)
  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : ''
  const classification = classifyBeijingPeak(input.requestTimeMs)
  if (classification === null) return unpriced(model, currency, 'invalid-time', null)
  if (!validUsage(input.usage)) return unpriced(model, currency, 'invalid-usage', classification)

  const catalog = buildCatalog(input.customPriceTables ?? [])
  let modelEntries = catalog.filter(entry => entry.modelKey === modelKey)
  // Alias fallback is only allowed when the model stage matched nothing at
  // all. Currency/effective-date/calendar failures below must not retry via
  // an alias and hide the real unpriced reason.
  if (modelEntries.length === 0 && Object.hasOwn(OFFICIAL_MODEL_ALIASES, modelKey)) {
    const canonicalKey = normalizeModelKey(OFFICIAL_MODEL_ALIASES[modelKey])
    modelEntries = catalog.filter(entry => entry.modelKey === canonicalKey)
  }
  if (modelEntries.length === 0) return unpriced(model, currency, 'unknown-model', classification)

  const currencyEntries = modelEntries.filter(entry => entry.currency === currency)
  if (currencyEntries.length === 0) return unpriced(model, currency, 'currency-mismatch', classification)

  const eligible = currencyEntries
    .filter(entry => entry.effectiveDate <= classification.beijingDate)
    .sort((left, right) => right.effectiveDate.localeCompare(left.effectiveDate))
  const selected = eligible[0]
  if (selected === undefined) return unpriced(model, currency, 'no-effective-price', classification)

  const rates = parseRates(classification.period === 'peak' ? selected.peak : selected.offPeak)
  if (rates === null) return unpriced(model, currency, 'invalid-price', classification)
  if (!classification.calendarCovered) return unpriced(model, currency, 'calendar-uncovered', classification)

  const cacheReadTokens = input.usage.cacheReadTokens
  const cacheMissInputTokens = input.usage.inputTokens - cacheReadTokens
  const cacheReadAmount = tokenCostMicros(cacheReadTokens, rates.cacheHit)
  const cacheMissAmount = tokenCostMicros(cacheMissInputTokens, rates.cacheMiss)
  const outputAmount = tokenCostMicros(input.usage.outputTokens, rates.output)
  const unitRates = classification.period === 'peak' ? selected.peak : selected.offPeak

  return {
    status: 'priced',
    model,
    currency,
    period: classification.period,
    beijingDate: classification.beijingDate,
    calendarCovered: true,
    priceVersion: {
      source: selected.source,
      model: selected.model,
      currency: selected.currency,
      effectiveDate: selected.effectiveDate,
    },
    unitRates: {
      cacheHit: unitRates.cacheHit,
      cacheMiss: unitRates.cacheMiss,
      output: unitRates.output,
    },
    amountMicros: cacheReadAmount + cacheMissAmount + outputAmount,
    breakdown: {
      cacheRead: { tokens: cacheReadTokens, amountMicros: cacheReadAmount },
      cacheMissInput: { tokens: cacheMissInputTokens, amountMicros: cacheMissAmount },
      output: { tokens: input.usage.outputTokens, amountMicros: outputAmount },
    },
  }
}
