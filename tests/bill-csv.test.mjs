/**
 * Pure parser checks for the browser-only official CSV bill reconciliation.
 * All CSV payloads are inline fake exports; no real account data or files are used.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const hostPlugin = await import(pathToFileURL(path.join(process.cwd(), 'dist/index.js')).href)
const { parseBillCsvFiles, compareBillDayMicros } = hostPlugin

const AMOUNT_HEADER = 'user_id,start_time_iso,end_time_iso,model,name,api_key_name,api_key,type,price,amount,project_id,project_name'
const COST_HEADER = 'user_id,start_time_iso,end_time_iso,model,name,wallet_type,cost,currency'

function csv(header, ...rows) {
  return `${header}\r\n${rows.join('\r\n')}\r\n`
}

test('amount 长表聚合五类 type，并处理 BOM、CRLF、引号、工具名、模型名与 Key 去重', () => {
  const rows = [
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,key-alpha,sk-test-yufan-fake-a,input_cache_hit_tokens,0.000001,1000,p-test,"p-test, ""quoted""\nproject"',
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,key-alpha,sk-test-yufan-fake-a,input_cache_miss_tokens,0.000002,200,p-test,p-test-app',
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,key-alpha,sk-test-yufan-fake-a,output_tokens,0.000003,50,p-test,p-test-app',
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,key-alpha,sk-test-yufan-fake-a,request_count,,2,p-test,p-test-app',
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,,server-tool-search,key-alpha,sk-test-yufan-fake-a,function_call,,3,p-test,p-test-app',
    'u-test,2026-12-25T01:00:00+08:00,2026-12-25T02:00:00+08:00,deepseek-reasoner,,key-beta,sk-test-yufan-fake-b,input_cache_hit_tokens,0.000001,500,p-test,p-test-app',
    'u-test,2026-12-25T01:00:00+08:00,2026-12-25T02:00:00+08:00,deepseek-chat,code-runner,key-beta,sk-test-yufan-fake-b,function_call,,4,p-test,p-test-app',
  ]
  const amountText = `\uFEFF${[AMOUNT_HEADER, ...rows].join('\r\n')}\r\n`
  const result = parseBillCsvFiles([{ name: 'amount-2026-12.csv', text: amountText }])
  assert.equal(result.ok, true)
  const report = result.report

  assert.equal(report.cacheHitTokens, 1500)
  assert.equal(report.cacheMissTokens, 200)
  assert.equal(report.outputTokens, 50)
  assert.equal(report.requestCount, 2)
  assert.equal(report.toolCallCount, 7)
  assert.deepEqual(report.toolNames, ['code-runner', 'server-tool-search'])
  assert.deepEqual(report.modelNames, ['deepseek-chat', 'deepseek-reasoner'])
  assert.equal(report.keyCount, 2)
  assert.equal(report.rangeStart, '2026-12-24')
  assert.equal(report.rangeEnd, '2026-12-25')
  assert.equal(report.totalCostMicros, null)
  assert.equal(report.paidCostMicros, null)
  assert.equal(report.grantedCostMicros, null)
  assert.equal(report.otherWalletCostMicros, null)
  assert.deepEqual(report.byDay, [])
  assert.ok(report.warnings.some(warning => warning.includes('缺少 cost 文件，官方金额不可用，仅展示用量')))
})

test('cost 按 Paid/Granted/其他钱包及北京日聚合，超过 6 位小数四舍五入到微元', () => {
  const header = ' user_id , start_time_iso , end_time_iso , model , name , wallet_type , cost , currency '
  const rows = [
    'u-test,2026-12-24T23:30:00+08:00,2026-12-24T23:59:00+08:00,deepseek-chat,,Paid,1.2345675,CNY',
    'u-test,2026-12-24T16:30:00Z,2026-12-24T17:00:00Z,deepseek-chat,,Granted,0.5000004,CNY',
    'u-test,2026-12-25T08:00:00+08:00,2026-12-25T09:00:00+08:00,deepseek-chat,,Promo,0.1234567,CNY',
    'u-test,2026-12-25T09:00:00+08:00,2026-12-25T10:00:00+08:00,deepseek-reasoner,,Paid,0.1,CNY',
  ]
  const result = parseBillCsvFiles([{ name: 'cost-2026-12.csv', text: [header, ...rows].join('\n') }])
  assert.equal(result.ok, true)
  const report = result.report

  assert.equal(report.currency, 'CNY')
  assert.equal(report.paidCostMicros, '1334568')
  assert.equal(report.grantedCostMicros, '500000')
  assert.equal(report.otherWalletCostMicros, '123457')
  assert.equal(report.totalCostMicros, '1958025')
  assert.equal(
    BigInt(report.totalCostMicros),
    BigInt(report.paidCostMicros) + BigInt(report.grantedCostMicros) + BigInt(report.otherWalletCostMicros),
  )
  assert.deepEqual(report.byDay, [
    { date: '2026-12-24', costMicros: '1234568' },
    { date: '2026-12-25', costMicros: '723457' },
  ])
  assert.equal(report.rangeStart, '2026-12-24')
  assert.equal(report.rangeEnd, '2026-12-25')
  assert.ok(report.warnings.some(warning => warning.includes('Promo') && warning.includes('otherWalletCostMicros')))
  assert.ok(report.warnings.some(warning => warning.includes('缺少 amount 文件')))
})

test('金额只来自 cost；缺少 cost 时金额为 null、缺少 amount 时用量为 0 且都有警告', () => {
  const amountText = csv(
    AMOUNT_HEADER,
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,key-main,sk-test-yufan-fake-main,input_cache_hit_tokens,999,1000000,p-test,p-test-app',
  )
  const costText = csv(
    COST_HEADER,
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,Paid,0.01,CNY',
  )
  const both = parseBillCsvFiles([
    { name: 'amount-2026-12.csv', text: amountText },
    { name: 'cost-2026-12.csv', text: costText },
  ])
  assert.equal(both.ok, true)
  assert.equal(both.report.totalCostMicros, '10000')
  assert.equal(both.report.paidCostMicros, '10000')
  assert.equal(both.report.grantedCostMicros, '0')
  assert.equal(both.report.otherWalletCostMicros, '0')
  assert.equal(both.report.cacheHitTokens, 1000000)
  assert.deepEqual(both.report.warnings, [])

  const amountOnly = parseBillCsvFiles([{ name: 'amount-2026-12.csv', text: amountText }])
  assert.equal(amountOnly.ok, true)
  assert.equal(amountOnly.report.totalCostMicros, null)
  assert.equal(amountOnly.report.cacheHitTokens, 1000000)
  assert.ok(amountOnly.report.warnings.some(warning => warning.includes('缺少 cost 文件')))

  const costOnly = parseBillCsvFiles([{ name: 'cost-2026-12.csv', text: costText }])
  assert.equal(costOnly.ok, true)
  assert.equal(costOnly.report.totalCostMicros, '10000')
  assert.equal(costOnly.report.cacheHitTokens, 0)
  assert.equal(costOnly.report.cacheMissTokens, 0)
  assert.equal(costOnly.report.outputTokens, 0)
  assert.equal(costOnly.report.requestCount, 0)
  assert.equal(costOnly.report.toolCallCount, 0)
  assert.deepEqual(costOnly.report.toolNames, [])
  assert.deepEqual(costOnly.report.modelNames, [])
  assert.equal(costOnly.report.keyCount, 0)
  assert.ok(costOnly.report.warnings.some(warning => warning.includes('缺少 amount 文件')))
})

test('start_time_iso 按时刻加固定 8 小时取北京日，不直接截取字符串', () => {
  const costText = csv(
    COST_HEADER,
    'u-test,2026-12-24T17:00:00Z,2026-12-24T18:00:00Z,deepseek-chat,,Paid,1,CNY',
    'u-test,2026-12-24T12:00:00+08:00,2026-12-24T13:00:00+08:00,deepseek-chat,,Granted,2,CNY',
    'u-test,2026-12-25T09:00:00+08:00,2026-12-25T10:00:00+08:00,deepseek-chat,,Paid,4,CNY',
  )
  const result = parseBillCsvFiles([{ name: 'cost-dates.csv', text: costText }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.report.byDay, [
    { date: '2026-12-24', costMicros: '2000000' },
    { date: '2026-12-25', costMicros: '5000000' },
  ])
  assert.equal(result.report.rangeStart, '2026-12-24')
  assert.equal(result.report.rangeEnd, '2026-12-25')
})

test('缺必需列、空文本、只有表头、无法识别、引号未闭合与空选择都返回明确错误', () => {
  const noFiles = parseBillCsvFiles([])
  assert.equal(noFiles.ok, false)
  assert.match(noFiles.error, /未选择 CSV 文件/)

  const empty = parseBillCsvFiles([{ name: 'empty-file.csv', text: '' }])
  assert.equal(empty.ok, false)
  assert.match(empty.error, /empty-file\.csv/)
  assert.match(empty.error, /文件为空/)

  const unrecognized = parseBillCsvFiles([{ name: 'random.csv', text: 'alpha,beta\n1,2' }])
  assert.equal(unrecognized.ok, false)
  assert.match(unrecognized.error, /random\.csv/)
  assert.match(unrecognized.error, /无法识别/)

  const missingAmountColumn = parseBillCsvFiles([{
    name: 'amount-missing.csv',
    text: 'start_time_iso,type\n2026-12-25T09:00:00+08:00,input_cache_hit_tokens',
  }])
  assert.equal(missingAmountColumn.ok, false)
  assert.match(missingAmountColumn.error, /amount-missing\.csv/)
  assert.match(missingAmountColumn.error, /amount/)

  const missingCostColumn = parseBillCsvFiles([{
    name: 'cost-missing.csv',
    text: 'start_time_iso,wallet_type,cost\n2026-12-25T09:00:00+08:00,Paid,1.00',
  }])
  assert.equal(missingCostColumn.ok, false)
  assert.match(missingCostColumn.error, /cost-missing\.csv/)
  assert.match(missingCostColumn.error, /currency/)

  const headerOnly = parseBillCsvFiles([{ name: 'header-only.csv', text: 'start_time_iso,type,amount\n' }])
  assert.equal(headerOnly.ok, false)
  assert.match(headerOnly.error, /header-only\.csv/)
  assert.match(headerOnly.error, /没有数据行/)

  const brokenQuote = parseBillCsvFiles([{
    name: 'broken.csv',
    text: 'start_time_iso,type,amount\n"2026-12-25T09:00:00+08:00,input_cache_hit_tokens,1',
  }])
  assert.equal(brokenQuote.ok, false)
  assert.match(brokenQuote.error, /broken\.csv/)
  assert.match(brokenQuote.error, /引号未闭合/)

  const validAmount = csv(
    AMOUNT_HEADER,
    'u-test,2026-12-25T09:00:00+08:00,2026-12-25T10:00:00+08:00,deepseek-chat,,key-a,sk-test-yufan-fake-a,output_tokens,0.000001,8,p-test,p-test-app',
  )
  const withUnrecognized = parseBillCsvFiles([
    { name: 'amount-valid.csv', text: validAmount },
    { name: 'notes.csv', text: 'alpha,beta\n1,2' },
  ])
  assert.equal(withUnrecognized.ok, true)
  assert.equal(withUnrecognized.report.outputTokens, 8)
  assert.ok(withUnrecognized.report.warnings.some(warning => warning.includes('notes.csv') && warning.includes('无法识别')))
})

test('隐私：report JSON 只保留聚合字段，不包含 api_key、user_id、project 或 api_key_name', () => {
  const amountText = csv(
    AMOUNT_HEADER,
    'u-test-privacy,2026-12-25T10:00:00+08:00,2026-12-25T11:00:00+08:00,deepseek-chat,,private-key-name-alpha,sk-test-yufan-fake-privacy-001,input_cache_hit_tokens,0.000001,123,p-test-privacy,p-test-privacy-project',
  )
  const costText = csv(
    COST_HEADER,
    'u-test-privacy,2026-12-25T10:00:00+08:00,2026-12-25T11:00:00+08:00,deepseek-chat,,Paid,0.123456,CNY',
  )
  const result = parseBillCsvFiles([
    { name: 'amount-privacy.csv', text: amountText },
    { name: 'cost-privacy.csv', text: costText },
  ])
  assert.equal(result.ok, true)
  const serialized = JSON.stringify(result.report)
  for (const privateValue of [
    'sk-test-yufan-fake-privacy-001',
    'u-test-privacy',
    'p-test-privacy',
    'p-test-privacy-project',
    'private-key-name-alpha',
  ]) {
    assert.equal(serialized.includes(privateValue), false, `report leaked ${privateValue}`)
  }
  assert.deepEqual(Object.keys(result.report).sort(), [
    'byDay',
    'cacheHitTokens',
    'cacheMissTokens',
    'currency',
    'fileNames',
    'grantedCostMicros',
    'keyCount',
    'modelNames',
    'otherWalletCostMicros',
    'outputTokens',
    'paidCostMicros',
    'rangeEnd',
    'rangeStart',
    'requestCount',
    'toolCallCount',
    'toolNames',
    'totalCostMicros',
    'warnings',
  ])
  assert.equal(result.report.keyCount, 1)
  assert.equal(result.report.cacheHitTokens, 123)
  assert.equal(result.report.totalCostMicros, '123456')
})

test('相同文本内容按指纹去重只聚合一次，不同月份文件合并，首次文件名保留', () => {
  const amountDec = csv(
    AMOUNT_HEADER,
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,key-dec,sk-test-yufan-fake-dec,input_cache_hit_tokens,0.000001,100,p-test,p-test-app',
  )
  const amountJan = csv(
    AMOUNT_HEADER,
    'u-test,2027-01-05T09:00:00+08:00,2027-01-05T10:00:00+08:00,deepseek-reasoner,,key-jan,sk-test-yufan-fake-jan,output_tokens,0.000001,200,p-test,p-test-app',
  )
  const costDec = csv(
    COST_HEADER,
    'u-test,2026-12-24T09:00:00+08:00,2026-12-24T10:00:00+08:00,deepseek-chat,,Paid,1.00,CNY',
  )
  const costJan = csv(
    COST_HEADER,
    'u-test,2027-01-05T09:00:00+08:00,2027-01-05T10:00:00+08:00,deepseek-chat,,Granted,2.50,CNY',
  )
  const result = parseBillCsvFiles([
    { name: 'amount-2026-12.csv', text: amountDec },
    { name: 'amount-2026-12-copy.csv', text: amountDec },
    { name: 'cost-2026-12.csv', text: costDec },
    { name: 'amount-2027-01.csv', text: amountJan },
    { name: 'cost-2027-01.csv', text: costJan },
    { name: 'cost-2027-01-copy.csv', text: costJan },
  ])
  assert.equal(result.ok, true)
  const report = result.report
  assert.deepEqual(report.fileNames, ['amount-2026-12.csv', 'cost-2026-12.csv', 'amount-2027-01.csv', 'cost-2027-01.csv'])
  assert.equal(report.cacheHitTokens, 100)
  assert.equal(report.outputTokens, 200)
  assert.equal(report.totalCostMicros, '3500000')
  assert.equal(report.paidCostMicros, '1000000')
  assert.equal(report.grantedCostMicros, '2500000')
  assert.equal(report.keyCount, 2)
  assert.deepEqual(report.modelNames, ['deepseek-chat', 'deepseek-reasoner'])
  assert.deepEqual(report.byDay, [
    { date: '2026-12-24', costMicros: '1000000' },
    { date: '2027-01-05', costMicros: '2500000' },
  ])
  assert.equal(report.rangeStart, '2026-12-24')
  assert.equal(report.rangeEnd, '2027-01-05')
  assert.deepEqual(report.warnings, [])
})

test('compareBillDayMicros 返回正差、负差与零的有符号微元字符串', () => {
  assert.equal(compareBillDayMicros('2500000', '1000000'), '1500000')
  assert.equal(compareBillDayMicros('1000000', '2500000'), '-1500000')
  assert.equal(compareBillDayMicros('1234567', '1234567'), '0')
  assert.equal(compareBillDayMicros('9007199254740993000000', '1'), '9007199254740992999999')
})

test('未知 type 保留类型名与行数，未知钱包与非 CNY 金额给警告且不伪装成 CNY', () => {
  const unknownAmount = csv(
    AMOUNT_HEADER,
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,key-a,sk-test-yufan-fake-a,input_cache_hit_tokens,0.000001,11,p-test,p-test-app',
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,key-a,sk-test-yufan-fake-a,mystery_tokens,0.000001,7,p-test,p-test-app',
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,key-a,sk-test-yufan-fake-a,mystery_tokens,0.000001,9,p-test,p-test-app',
  )
  const unknown = parseBillCsvFiles([{ name: 'amount-unknown.csv', text: unknownAmount }])
  assert.equal(unknown.ok, true)
  assert.equal(unknown.report.cacheHitTokens, 11)
  assert.equal(unknown.report.cacheMissTokens, 0)
  assert.equal(unknown.report.outputTokens, 0)
  assert.equal(unknown.report.requestCount, 0)
  assert.equal(unknown.report.toolCallCount, 0)
  assert.equal(unknown.report.keyCount, 1)
  const unknownWarnings = unknown.report.warnings.filter(warning => warning.includes('mystery_tokens'))
  assert.equal(unknownWarnings.length, 1)
  assert.match(unknownWarnings[0], /2 行/)

  const usdCost = csv(
    COST_HEADER,
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,Paid,1.00,USD',
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,Granted,2.00,USD',
  )
  const usd = parseBillCsvFiles([{ name: 'cost-usd.csv', text: usdCost }])
  assert.equal(usd.ok, true)
  assert.equal(usd.report.currency, 'USD')
  assert.equal(usd.report.totalCostMicros, '3000000')
  assert.ok(usd.report.warnings.some(warning => warning.includes('USD') && warning.includes('CNY')))

  const mixedCost = csv(
    COST_HEADER,
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,Paid,1.00,CNY',
    'u-test,2026-12-25T10:00:00+08:00,2026-12-25T10:01:00+08:00,deepseek-chat,,Granted,1.00,USD',
  )
  const mixed = parseBillCsvFiles([{ name: 'cost-mixed.csv', text: mixedCost }])
  assert.equal(mixed.ok, true)
  assert.equal(mixed.report.currency, 'MIXED')
  assert.ok(mixed.report.warnings.some(warning => warning.includes('账单币种不一致')))
})

test('无法解析的 start_time_iso 仍计入金额与用量，但不进入 byDay 和日期区间并产生警告', () => {
  const amountText = csv(
    AMOUNT_HEADER,
    'u-test,2026-12-25T09:00:00+08:00,2026-12-25T10:00:00+08:00,deepseek-chat,,key-a,sk-test-yufan-fake-a,input_cache_hit_tokens,0.000001,10,p-test,p-test-app',
    'u-test,not-a-timestamp,not-a-timestamp,deepseek-reasoner,,key-b,sk-test-yufan-fake-b,input_cache_hit_tokens,0.000001,20,p-test,p-test-app',
  )
  const costText = csv(
    COST_HEADER,
    'u-test,2026-12-25T09:00:00+08:00,2026-12-25T10:00:00+08:00,deepseek-chat,,Paid,1.00,CNY',
    'u-test,2026-13-40T99:99:99Z,2026-13-40T99:99:99Z,deepseek-chat,,Granted,2.00,CNY',
  )
  const result = parseBillCsvFiles([
    { name: 'amount-bad-time.csv', text: amountText },
    { name: 'cost-bad-time.csv', text: costText },
  ])
  assert.equal(result.ok, true)
  const report = result.report
  assert.equal(report.cacheHitTokens, 30)
  assert.equal(report.totalCostMicros, '3000000')
  assert.equal(report.paidCostMicros, '1000000')
  assert.equal(report.grantedCostMicros, '2000000')
  assert.deepEqual(report.byDay, [{ date: '2026-12-25', costMicros: '1000000' }])
  assert.equal(report.rangeStart, '2026-12-25')
  assert.equal(report.rangeEnd, '2026-12-25')
  const timeWarnings = report.warnings.filter(warning => warning.includes('start_time_iso'))
  assert.equal(timeWarnings.length, 2)
  assert.ok(timeWarnings.some(warning => warning.includes('amount-bad-time.csv')))
  assert.ok(timeWarnings.some(warning => warning.includes('cost-bad-time.csv')))
})
