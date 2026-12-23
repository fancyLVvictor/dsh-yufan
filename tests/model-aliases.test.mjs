/**
 * Model alias normalization for local pricing. Tests use synthetic usage only
 * and do not read sessions, credentials, or the real ledger.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { buildSync } from 'esbuild'
import { parse as parseAst } from '@babel/parser'

function loadTsModule(relativePath) {
  const output = buildSync({
    entryPoints: [path.join(process.cwd(), relativePath)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    write: false,
    logLevel: 'silent',
  }).outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`)
}

const aliasesModule = await loadTsModule('src/model-aliases.ts')
const pricingModule = await loadTsModule('src/pricing.ts')
const { OFFICIAL_MODEL_ALIASES, normalizeModelKey } = aliasesModule
const { priceUsage } = pricingModule

const USAGE = {
  inputTokens: 1000,
  cacheReadTokens: 200,
  cacheWriteTokens: 0,
  outputTokens: 100,
  totalTokens: 1100,
}

function input(model, overrides = {}) {
  return {
    usage: USAGE,
    // 2026-12-18 10:00 Asia/Shanghai (Friday, peak) with the built-in effective date.
    requestTimeMs: Date.UTC(2026, 11, 18, 2, 0, 0),
    model,
    currency: 'CNY',
    ...overrides,
  }
}

function customTable(model, rate, overrides = {}) {
  const rates = { cacheHit: rate, cacheMiss: rate, output: rate }
  return {
    model,
    currency: 'CNY',
    effectiveDate: '2026-12-18',
    peak: { ...rates },
    offPeak: { ...rates },
    ...overrides,
  }
}

test('model alias module exposes only the frozen two-entry explicit map and ASCII trim/lower case normalizer', () => {
  assert.deepEqual(Object.keys(aliasesModule).sort(), ['OFFICIAL_MODEL_ALIASES', 'normalizeModelKey'])
  assert.equal(Object.isFrozen(OFFICIAL_MODEL_ALIASES), true)
  assert.deepEqual(OFFICIAL_MODEL_ALIASES, {
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v4-flash-vision-exp': 'deepseek-flash',
  })
  assert.equal(normalizeModelKey('  DEEPSEEK-V4-FLASH  '), 'deepseek-v4-flash')
  assert.equal(normalizeModelKey('\tDeepSeek-Flash\n'), 'deepseek-flash')
  assert.equal(normalizeModelKey(' DeepSeek-V4-Pro '), 'deepseek-v4-pro')
})

test('both official aliases price identically to canonical deepseek-flash', () => {
  const canonical = priceUsage(input('deepseek-flash'))
  assert.equal(canonical.status, 'priced')
  for (const alias of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
    const quote = priceUsage(input(alias))
    assert.equal(quote.status, 'priced')
    assert.equal(quote.amountMicros, canonical.amountMicros)
    assert.equal(quote.period, canonical.period)
    assert.deepEqual(quote.breakdown, canonical.breakdown)
    assert.equal(quote.priceVersion.source, 'builtin')
    assert.equal(quote.priceVersion.model, 'deepseek-flash')
    assert.equal(quote.priceVersion.effectiveDate, canonical.priceVersion.effectiveDate)
    assert.equal(quote.model, alias)
  }
})

test('case and surrounding whitespace normalize for aliases and canonical built-in models', () => {
  for (const [raw, trimmedOriginal, canonicalModel] of [
    ['  DEEPSEEK-V4-FLASH  ', 'DEEPSEEK-V4-FLASH', 'deepseek-flash'],
    [' DeepSeek-Flash ', 'DeepSeek-Flash', 'deepseek-flash'],
    [' DeepSeek-V4-Pro ', 'DeepSeek-V4-Pro', 'deepseek-v4-pro'],
  ]) {
    const quote = priceUsage(input(raw))
    const canonical = priceUsage(input(canonicalModel))
    assert.equal(quote.status, 'priced')
    assert.equal(quote.amountMicros, canonical.amountMicros)
    assert.equal(quote.model, trimmedOriginal)
    assert.equal(quote.priceVersion.model, canonicalModel)
  }
})

test('unconfirmed lookalikes and display/version names remain unknown-model without fuzzy matching', () => {
  for (const model of [
    'deepseek-v4-flash-preview',
    'deepseek-v5-flash',
    'deepseek-chat',
    'DeepSeek-V4.1-Flash',
    'DeepSeek-V4.1-Flash-1214',
  ]) {
    const quote = priceUsage(input(model))
    assert.equal(quote.status, 'unpriced')
    assert.equal(quote.reason, 'unknown-model')
    assert.equal(quote.model, model.trim())
    assert.equal('amountMicros' in quote, false)
  }
})

test('custom price table for the old alias wins before canonical fallback', () => {
  const table = customTable('deepseek-v4-flash', '9.00')
  const quote = priceUsage(input('deepseek-v4-flash', { customPriceTables: [table] }))
  assert.equal(quote.status, 'priced')
  assert.equal(quote.priceVersion.source, 'custom')
  assert.equal(quote.priceVersion.model, 'deepseek-v4-flash')
  assert.equal(quote.amountMicros, 9900n)
  assert.notEqual(quote.amountMicros, priceUsage(input('deepseek-flash')).amountMicros)
  assert.equal(quote.model, 'deepseek-v4-flash')
})

test('custom canonical table is reached by alias fallback and preserves its original table model key', () => {
  const table = customTable('DeepSeek-Flash', '7.00')
  const quote = priceUsage(input('deepseek-v4-flash', { customPriceTables: [table] }))
  assert.equal(quote.status, 'priced')
  assert.equal(quote.priceVersion.source, 'custom')
  assert.equal(quote.priceVersion.model, 'DeepSeek-Flash')
  assert.equal(quote.amountMicros, 7700n)
  assert.equal(quote.model, 'deepseek-v4-flash')
  const direct = priceUsage(input('deepseek-flash', { customPriceTables: [table] }))
  assert.equal(quote.amountMicros, direct.amountMicros)
  assert.equal(quote.priceVersion.model, direct.priceVersion.model)
})

test('alias fallback does not hide currency-mismatch or no-effective-price failures', () => {
  const mismatch = priceUsage(input('deepseek-v4-flash', { currency: 'EUR' }))
  assert.equal(mismatch.status, 'unpriced')
  assert.equal(mismatch.reason, 'currency-mismatch')
  const tooEarly = priceUsage(input('deepseek-v4-flash', { requestTimeMs: Date.UTC(2026, 11, 17, 2, 0, 0) }))
  assert.equal(tooEarly.status, 'unpriced')
  assert.equal(tooEarly.reason, 'no-effective-price')
})

test('code structure: only pricing imports model-aliases; ledger-store has no alias migration or recalculation path', () => {
  const srcDir = path.join(process.cwd(), 'src')
  const files = readdirSync(srcDir).filter(name => name.endsWith('.ts'))
  const importsOf = file => {
    const source = readFileSync(path.join(srcDir, file), 'utf8')
    const ast = parseAst(source, { sourceType: 'module', plugins: ['typescript'] })
    const specifiers = []
    const visit = node => {
      if (node === null || node === undefined) return
      if (Array.isArray(node)) { for (const item of node) visit(item); return }
      if (typeof node.type !== 'string') return
      if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
        if (node.source?.type === 'StringLiteral') specifiers.push(node.source.value)
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra') continue
        if (value !== null && typeof value === 'object') visit(value)
      }
    }
    visit(ast)
    return specifiers
  }
  const importers = files.filter(file => importsOf(file).some(specifier => specifier === './model-aliases.js'))
  assert.deepEqual(importers, ['pricing.ts'])
  assert.equal(importsOf('ledger-store.ts').includes('./model-aliases.js'), false)
  assert.equal(importsOf('index.ts').includes('./model-aliases.js'), false)
  assert.equal(importsOf('model-aliases.ts').length, 0)
  const pricingImports = importsOf('pricing.ts')
  assert.equal(pricingImports.some(specifier => specifier.includes('ledger-store') || specifier === 'node:fs'), false)
})
