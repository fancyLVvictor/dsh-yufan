/**
 * Normalize DSH's disjoint native TokenUsage buckets into the billing view
 * used by the rest of 鱼饭. No pricing data belongs in this module.
 */

/** Canonical billing view: inputTokens already includes both cache buckets. */
export interface UsageTotals {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  totalTokens: number
}

export interface NormalizedUsage extends UsageTotals {
  /** Original optional provider total, kept only for reference and never used for pricing. */
  reportedTotalTokens: number | null
}

type CountResult =
  | { ok: true; value: number }
  | { ok: false }

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalCount(raw: Record<string, unknown>, key: string): CountResult {
  const value = raw[key]
  if (value === undefined || value === null) return { ok: true, value: 0 }
  return isCount(value) ? { ok: true, value } : { ok: false }
}

/**
 * Convert one native DSH TokenUsage record into the inclusive billing view.
 *
 * Native contract (DSH 0.3.0-rc.4): inputTokens is uncached input only, while
 * cacheReadTokens and cacheWriteTokens are disjoint sibling buckets. The
 * normalized input is therefore their sum. Returns null for missing required
 * fields or malformed counts so callers can show "未报告 usage" instead of
 * inventing data.
 */
export function normalizeUsage(raw: unknown): NormalizedUsage | null {
  if (!isRecord(raw)) return null

  const uncachedInput = raw.inputTokens
  const output = raw.outputTokens
  if (!isCount(uncachedInput) || !isCount(output)) return null

  const cacheRead = optionalCount(raw, 'cacheReadTokens')
  const cacheWrite = optionalCount(raw, 'cacheWriteTokens')
  if (!cacheRead.ok || !cacheWrite.ok) return null

  const inputTokens = uncachedInput + cacheRead.value + cacheWrite.value
  const totalTokens = inputTokens + output
  if (!Number.isSafeInteger(inputTokens) || !Number.isSafeInteger(totalTokens)) return null

  return {
    inputTokens,
    cacheReadTokens: cacheRead.value,
    cacheWriteTokens: cacheWrite.value,
    outputTokens: output,
    totalTokens,
    reportedTotalTokens: isCount(raw.totalTokens) ? raw.totalTokens : null,
  }
}
