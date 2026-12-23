/**
 * Explicit official model-name aliases for local pricing fallback only.
 *
 * Keys are normalized complete model names; no prefix, pattern, version-number
 * or display-name inference is allowed here. Add an entry only with official
 * evidence that the exact string can appear as DSH's event model value.
 */

export const OFFICIAL_MODEL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
})

/** The sole normalization for model matching: trim surrounding whitespace and ASCII-lowercase. */
export function normalizeModelKey(model: unknown): string {
  return String(model).trim().toLowerCase()
}
