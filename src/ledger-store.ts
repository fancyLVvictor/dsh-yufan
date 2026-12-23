/**
 * Host-local persistent price locks. Each newly observed assistant/message
 * keeps the price decision made at its request time; later price edits never
 * reprice it. The ledger contains no keys, prompts, or message content.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { PriceRateTable } from './config.js'
import type { PricedQuote, PriceResult, UnpricedQuote } from './pricing.js'

const LEDGER_VERSION = 1
const PERIODS = new Set(['peak', 'offPeak'])
const UNPRICED_REASONS = new Set([
  'invalid-time',
  'invalid-usage',
  'unknown-model',
  'currency-mismatch',
  'no-effective-price',
  'invalid-price',
  'calendar-uncovered',
])

export interface StoredPricedTokenGroup {
  tokens: number
  amountMicros: string
}

export interface StoredPricedQuote {
  status: 'priced'
  model: string
  currency: string
  period: 'peak' | 'offPeak'
  beijingDate: string
  calendarCovered: true
  priceVersion: PricedQuote['priceVersion']
  unitRates: PriceRateTable
  amountMicros: string
  breakdown: {
    cacheRead: StoredPricedTokenGroup
    cacheMissInput: StoredPricedTokenGroup
    output: StoredPricedTokenGroup
  }
}

export type StoredUnpricedQuote = UnpricedQuote
export type StoredStepPrice = StoredPricedQuote | StoredUnpricedQuote

interface LedgerDocument {
  version: typeof LEDGER_VERSION
  entries: Record<string, StoredStepPrice>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isAmountString(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)
}

function isRateTable(value: unknown): value is PriceRateTable {
  return isRecord(value)
    && typeof value.cacheHit === 'string'
    && typeof value.cacheMiss === 'string'
    && typeof value.output === 'string'
}

function parseAmount(value: unknown): bigint | null {
  return isAmountString(value) ? BigInt(value) : null
}

/** Project a live price result into the JSON-safe persisted representation. */
export function quoteToStored(quote: PriceResult): StoredStepPrice {
  if (quote.status === 'unpriced') {
    return {
      status: 'unpriced',
      model: quote.model,
      currency: quote.currency,
      reason: quote.reason,
      period: quote.period,
      beijingDate: quote.beijingDate,
      calendarCovered: quote.calendarCovered,
    }
  }
  return {
    status: 'priced',
    model: quote.model,
    currency: quote.currency,
    period: quote.period,
    beijingDate: quote.beijingDate,
    calendarCovered: true,
    priceVersion: { ...quote.priceVersion },
    unitRates: { ...quote.unitRates },
    amountMicros: quote.amountMicros.toString(),
    breakdown: {
      cacheRead: {
        tokens: quote.breakdown.cacheRead.tokens,
        amountMicros: quote.breakdown.cacheRead.amountMicros.toString(),
      },
      cacheMissInput: {
        tokens: quote.breakdown.cacheMissInput.tokens,
        amountMicros: quote.breakdown.cacheMissInput.amountMicros.toString(),
      },
      output: {
        tokens: quote.breakdown.output.tokens,
        amountMicros: quote.breakdown.output.amountMicros.toString(),
      },
    },
  }
}

/** Validate untrusted stored JSON and convert its integer strings back to BigInt quotes. */
export function storedToQuote(raw: unknown): PriceResult | null {
  if (!isRecord(raw)) return null
  if (raw.status === 'unpriced') {
    if (typeof raw.model !== 'string' || typeof raw.currency !== 'string') return null
    if (typeof raw.reason !== 'string' || !UNPRICED_REASONS.has(raw.reason)) return null
    if (raw.period !== null && !(typeof raw.period === 'string' && PERIODS.has(raw.period))) return null
    if (raw.beijingDate !== null && typeof raw.beijingDate !== 'string') return null
    if (raw.calendarCovered !== null && typeof raw.calendarCovered !== 'boolean') return null
    return {
      status: 'unpriced',
      model: raw.model,
      currency: raw.currency,
      reason: raw.reason as UnpricedQuote['reason'],
      period: raw.period as UnpricedQuote['period'],
      beijingDate: raw.beijingDate as string | null,
      calendarCovered: raw.calendarCovered as boolean | null,
    }
  }
  if (raw.status !== 'priced') return null
  if (typeof raw.model !== 'string' || typeof raw.currency !== 'string' || typeof raw.beijingDate !== 'string') return null
  if (typeof raw.period !== 'string' || !PERIODS.has(raw.period) || raw.calendarCovered !== true) return null
  if (!isRecord(raw.priceVersion)) return null
  if (raw.priceVersion.source !== 'builtin' && raw.priceVersion.source !== 'custom') return null
  if (typeof raw.priceVersion.model !== 'string' || typeof raw.priceVersion.currency !== 'string' || typeof raw.priceVersion.effectiveDate !== 'string') return null
  if (!isRateTable(raw.unitRates) || !isRecord(raw.breakdown)) return null

  const amountMicros = parseAmount(raw.amountMicros)
  if (amountMicros === null) return null

  const parseGroup = (value: unknown): { tokens: number; amountMicros: bigint } | null => {
    if (!isRecord(value) || !isNonNegativeInteger(value.tokens)) return null
    const amount = parseAmount(value.amountMicros)
    return amount === null ? null : { tokens: value.tokens, amountMicros: amount }
  }
  const cacheRead = parseGroup(raw.breakdown.cacheRead)
  const cacheMissInput = parseGroup(raw.breakdown.cacheMissInput)
  const output = parseGroup(raw.breakdown.output)
  if (cacheRead === null || cacheMissInput === null || output === null) return null

  return {
    status: 'priced',
    model: raw.model,
    currency: raw.currency,
    period: raw.period as PricedQuote['period'],
    beijingDate: raw.beijingDate,
    calendarCovered: true,
    priceVersion: {
      source: raw.priceVersion.source,
      model: raw.priceVersion.model,
      currency: raw.priceVersion.currency,
      effectiveDate: raw.priceVersion.effectiveDate,
    },
    unitRates: {
      cacheHit: raw.unitRates.cacheHit,
      cacheMiss: raw.unitRates.cacheMiss,
      output: raw.unitRates.output,
    },
    amountMicros,
    breakdown: { cacheRead, cacheMissInput, output },
  }
}

function errorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === 'string') return error.code
  if (error instanceof Error) return error.message === 'invalid-ledger-format' ? error.message : 'ledger-io-error'
  return 'ledger-error'
}

/** Resolve the host-local ledger path. Explicit env override is intended for tests/advanced hosts. */
export function resolveLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.DSH_YUFAN_LEDGER_PATH?.trim()
  if (explicit) return explicit
  const profile = env.DSH_PROFILE_DIR?.trim()
  if (profile) return join(profile, 'yufan', 'ledger.json')
  const home = env.DSH_HOME?.trim()
  if (home) return join(home, 'yufan', 'ledger.json')
  return join(homedir(), '.dsh', 'yufan', 'ledger.json')
}

/**
 * Small synchronous JSON store keyed by stable step key (`sessionId:assistant:seq`).
 * It never overwrites an unreadable or unknown-version ledger, because doing so
 * would destroy historical locks. Such a store becomes read-only and reports
 * healthy=false for degraded display.
 */
export class PriceLockStore {
  private readonly entries = new Map<string, StoredStepPrice>()
  private readOnly = false
  private lastFailure: string | null = null

  constructor(readonly filePath: string) {
    this.load()
  }

  get healthy(): boolean {
    return !this.readOnly
  }

  get lastError(): string | null {
    return this.lastFailure
  }

  get size(): number {
    return this.entries.size
  }

  get(stepKey: string): StoredStepPrice | undefined {
    return this.entries.get(stepKey)
  }

  /** Read-only price locks whose request occurred on one Beijing calendar date. */
  entriesForDate(beijingDate: string): Array<readonly [string, StoredStepPrice]> {
    const result: Array<readonly [string, StoredStepPrice]> = []
    for (const entry of this.entries) {
      if (entry[1].beijingDate === beijingDate) result.push(entry)
    }
    return result
  }

  /**
   * Persist one new price decision. On a write failure the in-memory entry is
   * rolled back so callers cannot show a lock that did not survive restart.
   */
  lock(stepKey: string, price: StoredStepPrice): boolean {
    if (this.readOnly) return false
    const previous = this.entries.get(stepKey)
    this.entries.set(stepKey, price)
    try {
      this.flush()
      this.lastFailure = null
      return true
    } catch (error) {
      if (previous === undefined) this.entries.delete(stepKey)
      else this.entries.set(stepKey, previous)
      this.lastFailure = errorCode(error)
      return false
    }
  }

  private load(): void {
    let text: string
    try {
      text = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return
      this.readOnly = true
      this.lastFailure = errorCode(error)
      return
    }
    try {
      const parsed: unknown = JSON.parse(text)
      if (!isRecord(parsed) || parsed.version !== LEDGER_VERSION || !isRecord(parsed.entries)) {
        throw new Error('invalid-ledger-format')
      }
      const entries = new Map<string, StoredStepPrice>()
      for (const [key, raw] of Object.entries(parsed.entries)) {
        const quote = storedToQuote(raw)
        if (quote === null) throw new Error('invalid-ledger-format')
        entries.set(key, quoteToStored(quote))
      }
      for (const [key, value] of entries) this.entries.set(key, value)
    } catch (error) {
      this.entries.clear()
      this.readOnly = true
      this.lastFailure = errorCode(error)
    }
  }

  private flush(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const document: LedgerDocument = {
      version: LEDGER_VERSION,
      entries: Object.fromEntries(this.entries),
    }
    const temp = `${this.filePath}.${process.pid}.tmp`
    try {
      writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
      renameSync(temp, this.filePath)
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // Preserve the original persistence failure.
      }
      throw error
    }
  }
}
