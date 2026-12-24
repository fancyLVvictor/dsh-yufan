/**
 * Pure, isomorphic parser for DeepSeek official CSV billing exports.
 *
 * amount-*.csv rows describe token/request/tool usage; cost-*.csv rows are the
 * authoritative charged amount. Everything here runs in memory and returns
 * only aggregate values. No row-level data, API key, user id, or project
 * fields are retained in the report.
 */

export type BillParseStatus = 'ok' | 'error'

export interface BillDayCost {
  date: string
  costMicros: string
}

export interface BillReport {
  fileNames: string[]
  rangeStart: string | null
  rangeEnd: string | null
  currency: string
  totalCostMicros: string | null
  paidCostMicros: string | null
  grantedCostMicros: string | null
  otherWalletCostMicros: string | null
  cacheHitTokens: number
  cacheMissTokens: number
  outputTokens: number
  requestCount: number
  toolCallCount: number
  toolNames: string[]
  modelNames: string[]
  keyCount: number
  byDay: BillDayCost[]
  warnings: string[]
}

export type BillParseResult =
  | { ok: true; report: BillReport }
  | { ok: false; error: string }

interface RecognizedCsv {
  name: string
  kind: 'cost' | 'amount'
  header: string[]
  rows: string[][]
}

const COST_REQUIRED_COLUMNS = ['start_time_iso', 'wallet_type', 'cost', 'currency'] as const
const AMOUNT_REQUIRED_COLUMNS = ['start_time_iso', 'type', 'amount'] as const

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  if (inQuotes) throw new Error('CSV 引号未闭合')
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function fingerprintText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${text.length}:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function columnValue(header: readonly string[], row: readonly string[], column: string): string {
  const index = header.indexOf(column)
  if (index < 0) return ''
  const value = row[index]
  return value === undefined ? '' : value.trim()
}

function decimalToMicros(raw: string): bigint | null {
  const text = raw.trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null
  let sign = 1n
  let unsigned = text
  if (unsigned[0] === '+' || unsigned[0] === '-') {
    if (unsigned[0] === '-') sign = -1n
    unsigned = unsigned.slice(1)
  }
  const [wholePart, fractionPart = ''] = unsigned.split('.')
  const whole = wholePart === '' ? '0' : wholePart
  const paddedFraction = (fractionPart + '000000').slice(0, 6)
  let micros = BigInt(whole + paddedFraction)
  const discarded = fractionPart.slice(6)
  if (discarded.length > 0 && discarded.charCodeAt(0) >= 53) micros += 1n
  return sign * micros
}

function beijingDateFromIso(raw: string): string | null {
  const text = raw.trim()
  if (text === '') return null
  const instant = Date.parse(text)
  if (!Number.isFinite(instant)) return null
  const shifted = new Date(instant + 8 * 60 * 60 * 1000)
  if (Number.isNaN(shifted.getTime())) return null
  return shifted.toISOString().slice(0, 10)
}

function parseTokenCount(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

function fail(error: string): BillParseResult {
  return { ok: false, error }
}

export function parseBillCsvFiles(files: { name: string; text: string }[]): BillParseResult {
  try {
    if (!Array.isArray(files) || files.length === 0) return fail('未选择 CSV 文件。')

    const fileWarnings: string[] = []
    const fileErrors: string[] = []
    const seenFingerprints = new Set<string>()
    const uniqueFiles: { name: string; text: string }[] = []
    for (let index = 0; index < files.length; index++) {
      const entry = files[index]
      const name = typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : `未命名文件 ${index + 1}`
      const text = typeof entry.text === 'string' ? entry.text : ''
      const fingerprint = fingerprintText(text)
      if (seenFingerprints.has(fingerprint)) continue
      seenFingerprints.add(fingerprint)
      uniqueFiles.push({ name, text })
    }

    const parsedFiles: RecognizedCsv[] = []
    for (const file of uniqueFiles) {
      if (file.text.trim() === '') {
        fileWarnings.push(`${file.name}：文件为空，已跳过。`)
        continue
      }
      let rows: string[][]
      try {
        rows = parseCsvRows(file.text.charCodeAt(0) === 0xfeff ? file.text.slice(1) : file.text)
      } catch (error) {
        const message = error instanceof Error ? error.message : '未知错误'
        fileErrors.push(`${file.name}：CSV 解析失败（${message}）。`)
        continue
      }
      const nonEmpty = rows.filter(cells => cells.some(cell => cell.trim() !== ''))
      if (nonEmpty.length === 0) {
        fileWarnings.push(`${file.name}：文件为空，已跳过。`)
        continue
      }
      const header = nonEmpty[0].map(cell => cell.trim())
      const headerSet = new Set(header)
      const dataRows = nonEmpty.slice(1)
      let kind: 'cost' | 'amount' | null = null
      let requiredColumns: readonly string[] = []
      if (headerSet.has('cost')) {
        kind = 'cost'
        requiredColumns = COST_REQUIRED_COLUMNS
      } else if (headerSet.has('type') && headerSet.has('amount')) {
        kind = 'amount'
        requiredColumns = AMOUNT_REQUIRED_COLUMNS
      } else if (headerSet.has('amount') && !headerSet.has('type')) {
        fileErrors.push(`${file.name}：缺少必需列：type。`)
        continue
      } else if (headerSet.has('type') && !headerSet.has('amount')) {
        fileErrors.push(`${file.name}：缺少必需列：amount。`)
        continue
      } else {
        fileWarnings.push(`${file.name}：无法识别 CSV 表头（需要 cost 列，或同时包含 type 与 amount 列），已跳过。`)
        continue
      }
      const missing = requiredColumns.filter(column => !headerSet.has(column))
      if (missing.length > 0) {
        fileErrors.push(`${file.name}：缺少必需列：${missing.join('、')}。`)
        continue
      }
      if (dataRows.length === 0) {
        fileWarnings.push(`${file.name}：只有表头，没有数据行，已跳过。`)
        continue
      }
      parsedFiles.push({ name: file.name, kind, header, rows: dataRows })
    }

    if (fileErrors.length > 0) return fail(fileErrors.join(' '))
    if (parsedFiles.length === 0) {
      const reason = fileWarnings.length > 0 ? fileWarnings.join(' ') : '未找到可识别的 amount 或 cost CSV 文件。'
      return fail(`${reason} 没有可用的数据行。`)
    }

    const warnings: string[] = [...fileWarnings]
    const hasCostFile = parsedFiles.some(file => file.kind === 'cost')
    const hasAmountFile = parsedFiles.some(file => file.kind === 'amount')

    let totalCost = 0n
    let paidCost = 0n
    let grantedCost = 0n
    let otherWalletCost = 0n
    let costRowCount = 0
    let amountRowCount = 0
    let cacheHitTokens = 0
    let cacheMissTokens = 0
    let outputTokens = 0
    let requestCount = 0
    let toolCallCount = 0
    let validRows = 0
    let rangeStart: string | null = null
    let rangeEnd: string | null = null
    const byDayCost = new Map<string, bigint>()
    const currencies = new Set<string>()
    const modelNames = new Set<string>()
    const toolNames = new Set<string>()
    const apiKeyNames = new Set<string>()
    const unknownTypes = new Map<string, number>()
    const unknownWallets = new Map<string, number>()

    const includeDate = (date: string): void => {
      if (rangeStart === null || date < rangeStart) rangeStart = date
      if (rangeEnd === null || date > rangeEnd) rangeEnd = date
    }

    for (const file of parsedFiles) {
      for (let rowIndex = 0; rowIndex < file.rows.length; rowIndex++) {
        const row = file.rows[rowIndex]
        const rowLabel = `${file.name} 第 ${rowIndex + 1} 条数据`
        if (file.kind === 'cost') {
          const cost = decimalToMicros(columnValue(file.header, row, 'cost'))
          if (cost === null) {
            warnings.push(`${rowLabel}：cost 不是有效的十进制金额，已跳过。`)
            continue
          }
          const wallet = columnValue(file.header, row, 'wallet_type')
          const currency = columnValue(file.header, row, 'currency').toUpperCase()
          const date = beijingDateFromIso(columnValue(file.header, row, 'start_time_iso'))
          costRowCount += 1
          validRows += 1
          totalCost += cost
          if (wallet === 'Paid') {
            paidCost += cost
          } else if (wallet === 'Granted') {
            grantedCost += cost
          } else {
            const label = wallet === '' ? '（空）' : wallet
            otherWalletCost += cost
            unknownWallets.set(label, (unknownWallets.get(label) ?? 0) + 1)
          }
          currencies.add(currency === '' ? 'UNKNOWN' : currency)
          if (currency === '') warnings.push(`${rowLabel}：currency 为空，无法确认币种。`)
          if (date === null) {
            warnings.push(`${rowLabel}：无法解析 start_time_iso，cost 仍计入总额但不进入按日聚合。`)
          } else {
            byDayCost.set(date, (byDayCost.get(date) ?? 0n) + cost)
            includeDate(date)
          }
          continue
        }

        const count = parseTokenCount(columnValue(file.header, row, 'amount'))
        if (count === null) {
          warnings.push(`${rowLabel}：amount 不是有效的非负整数，已跳过。`)
          continue
        }
        const type = columnValue(file.header, row, 'type')
        const date = beijingDateFromIso(columnValue(file.header, row, 'start_time_iso'))
        const model = columnValue(file.header, row, 'model')
        const apiKeyName = columnValue(file.header, row, 'api_key_name')
        if (model !== '') modelNames.add(model)
        if (apiKeyName !== '') apiKeyNames.add(apiKeyName)
        if (date === null) {
          warnings.push(`${rowLabel}：无法解析 start_time_iso，用量仍计入统计，但不进入日期区间。`)
        } else {
          includeDate(date)
        }
        amountRowCount += 1
        validRows += 1
        switch (type) {
          case 'input_cache_hit_tokens':
            cacheHitTokens += count
            break
          case 'input_cache_miss_tokens':
            cacheMissTokens += count
            break
          case 'output_tokens':
            outputTokens += count
            break
          case 'request_count':
            requestCount += count
            break
          case 'function_call':
            toolCallCount += count
            if (columnValue(file.header, row, 'name') !== '') toolNames.add(columnValue(file.header, row, 'name'))
            break
          default: {
            const label = type === '' ? '（空）' : type
            unknownTypes.set(label, (unknownTypes.get(label) ?? 0) + 1)
          }
        }
      }
    }

    if (validRows === 0) {
      const detail = warnings.length > 0 ? ` ${warnings.join(' ')}` : ''
      return fail(`没有任何有效数据行。${detail}`)
    }

    if (!hasCostFile) warnings.push('缺少 cost 文件，官方金额不可用，仅展示用量。')
    if (!hasAmountFile) warnings.push('缺少 amount 文件，官方用量不可用，仅展示金额。')
    if (hasCostFile && costRowCount === 0) warnings.push('cost 文件没有有效的金额行，官方金额不可用。')
    if (hasAmountFile && amountRowCount === 0) warnings.push('amount 文件没有有效的用量行，官方用量不可用。')

    for (const [type, count] of [...unknownTypes.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      warnings.push(`未知计费类型 ${JSON.stringify(type)}：${count} 行，未计入任何用量统计。`)
    }
    for (const [wallet, count] of [...unknownWallets.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      warnings.push(`未知 wallet_type ${JSON.stringify(wallet)}：${count} 行，金额已计入其他钱包（otherWalletCostMicros）。`)
    }

    const currencyList = [...currencies].sort()
    let currency = 'CNY'
    if (currencyList.length === 1) currency = currencyList[0]
    else if (currencyList.length > 1) currency = 'MIXED'
    if (currencyList.length > 1) {
      warnings.push(`账单币种不一致（${currencyList.join('、')}），不计算与本地 CNY 的差额。`)
    } else if (currencyList.length === 1 && currency !== 'CNY') {
      warnings.push(`账单币种为 ${currency}，非 CNY，不计算与本地 CNY 的差额。`)
    }

    const costAvailable = hasCostFile && costRowCount > 0
    const report: BillReport = {
      fileNames: parsedFiles.map(file => file.name),
      rangeStart,
      rangeEnd,
      currency,
      totalCostMicros: costAvailable ? totalCost.toString() : null,
      paidCostMicros: costAvailable ? paidCost.toString() : null,
      grantedCostMicros: costAvailable ? grantedCost.toString() : null,
      otherWalletCostMicros: costAvailable ? otherWalletCost.toString() : null,
      cacheHitTokens,
      cacheMissTokens,
      outputTokens,
      requestCount,
      toolCallCount,
      toolNames: [...toolNames].sort(),
      modelNames: [...modelNames].sort(),
      keyCount: apiKeyNames.size,
      byDay: [...byDayCost.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([date, cost]) => ({ date, costMicros: cost.toString() })),
      warnings,
    }
    return { ok: true, report }
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误'
    return fail(`解析 CSV 时发生错误：${message}`)
  }
}

export function compareBillDayMicros(billMicros: string, localMicros: string): string {
  return (BigInt(billMicros) - BigInt(localMicros)).toString()
}
