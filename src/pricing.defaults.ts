/**
 * Built-in default price tables (CNY yuan per million tokens).
 * This is the only project file containing concrete price values.
 */

import type { CustomPriceTable } from './config.js'

export const BUILTIN_PRICE_TABLES: readonly CustomPriceTable[] = [
  {
    model: 'deepseek-flash',
    currency: 'CNY',
    effectiveDate: '2026-12-18',
    offPeak: {
      cacheHit: '0.02',
      cacheMiss: '1.00',
      output: '4.00',
    },
    peak: {
      cacheHit: '0.04',
      cacheMiss: '2.00',
      output: '8.00',
    },
  },
  {
    model: 'deepseek-v4-pro',
    currency: 'CNY',
    effectiveDate: '2026-12-18',
    offPeak: {
      cacheHit: '0.15',
      cacheMiss: '4.50',
      output: '13.50',
    },
    peak: {
      cacheHit: '0.30',
      cacheMiss: '9.00',
      output: '27.00',
    },
  },
]
