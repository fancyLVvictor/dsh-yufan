/**
 * Browser-only official bill reconciliation from user-selected DeepSeek CSV exports.
 * Files are read with the native File.text() API and parsed in memory; nothing is
 * uploaded, persisted, or sent to the Host.
 */

import * as React from 'react'
import { compareBillDayMicros, parseBillCsvFiles } from '../src/bill-csv.js'
import type { BillParseResult, BillReport } from '../src/bill-csv.js'
import { formatMicrosAsMoney, formatMicrosAsMoneyFixed, formatTokens } from './store.js'
import type { DailyLedgerSummary } from './store.js'

export interface BillReconcileSectionProps {
  today?: DailyLedgerSummary | null
  currency: string
}

const sectionStyle: React.CSSProperties = {
  background: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '10px',
  padding: '9px',
  minWidth: 0,
  fontSize: '12px',
  color: 'var(--dsw-alias-label-primary)',
}

const toggleStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: '8px',
  width: '100%',
  minWidth: 0,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
}

const toggleHeadingStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  minWidth: 0,
}

const toggleTitleStyle: React.CSSProperties = {
  fontSize: '12px',
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const toggleSubtitleStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
  lineHeight: 1.45,
}

const toggleHintStyle: React.CSSProperties = {
  flex: 'none',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
}

const bodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  marginTop: '8px',
  minWidth: 0,
}

const mutedStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
  lineHeight: 1.45,
}

const warnStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: '11px',
  lineHeight: 1.45,
}

const fileRowStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
}

const fileInputStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
  maxWidth: '100%',
  minWidth: 0,
}

const smallButtonStyle: React.CSSProperties = {
  flex: 'none',
  padding: '2px 8px',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '7px',
  background: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  font: 'inherit',
  cursor: 'pointer',
}

const reportStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '7px',
  minWidth: 0,
  fontVariantNumeric: 'tabular-nums',
}

const groupStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '3px',
  paddingTop: '7px',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  minWidth: 0,
}

const groupHeadingStyle: React.CSSProperties = {
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const reportRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: '10px',
  minWidth: 0,
}

const reportLabelStyle: React.CSSProperties = {
  flex: 'none',
  color: 'var(--dsw-alias-label-secondary)',
}

const reportValueStyle: React.CSSProperties = {
  minWidth: 0,
  textAlign: 'right',
  fontWeight: 500,
  color: 'var(--dsw-alias-label-primary)',
  overflowWrap: 'anywhere',
}

const tableWrapStyle: React.CSSProperties = {
  maxHeight: '180px',
  overflowY: 'auto',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '7px',
  minWidth: 0,
}

const tableStyle: React.CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: '11px',
}

const tableCellStyle: React.CSSProperties = {
  padding: '4px 7px',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  textAlign: 'left',
  whiteSpace: 'nowrap',
}

const tableAmountCellStyle: React.CSSProperties = {
  ...tableCellStyle,
  textAlign: 'right',
}

function ReportRow({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div style={reportRowStyle}>
      <span style={reportLabelStyle}>{label}</span>
      <span style={reportValueStyle}>{children}</span>
    </div>
  )
}

function CompactMoney({ micros, currency }: { micros: string; currency: string }): React.ReactElement {
  return (
    <span title={formatMicrosAsMoney(micros, currency)}>
      {formatMicrosAsMoneyFixed(micros, currency)}
    </span>
  )
}

function BillReportView({
  report,
  today,
  currency,
}: {
  report: BillReport
  today?: DailyLedgerSummary | null
  currency: string
}): React.ReactElement {
  const officialToday = today === undefined || today === null
    ? undefined
    : report.byDay.find(day => day.date === today.beijingDate)
  let todayBlock: React.ReactElement | null = null
  if (today !== undefined && today !== null && officialToday !== undefined
    && report.currency === 'CNY' && today.currency === 'CNY') {
    const localMicros = today.cost.amountMicros
    let fullDifference: string | null = null
    let compactDifference: string | null = null
    if (localMicros !== null) {
      const difference = compareBillDayMicros(officialToday.costMicros, localMicros)
      const negative = difference.startsWith('-')
      const absMicros = negative ? difference.slice(1) : difference
      const sign = negative ? '-' : ''
      fullDifference = `${sign}${formatMicrosAsMoney(absMicros, currency)}`
      compactDifference = `${sign}${formatMicrosAsMoneyFixed(absMicros, currency)}`
    }
    todayBlock = (
      <div data-yufan-bill-compare="" style={groupStyle}>
        <div style={groupHeadingStyle}>今日对照（{today.beijingDate}）</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 8px', minWidth: 0 }}>
          <span>官方今日金额 <strong><CompactMoney micros={officialToday.costMicros} currency="CNY" /></strong></span>
          <span aria-hidden="true" style={mutedStyle}>/</span>
          {localMicros === null ? (
            <span>鱼饭今日暂无可计价金额</span>
          ) : (
            <>
              <span>鱼饭今日估算 <strong><CompactMoney micros={localMicros} currency={currency} /></strong></span>
              <span aria-hidden="true" style={mutedStyle}>/</span>
              <span>差额（官方−估算） <strong title={fullDifference ?? undefined}>{compactDifference}</strong></span>
            </>
          )}
        </div>
        <div style={mutedStyle}>
          官方金额包含该账单内全部 Key 与客户端的实际扣费及无 usage 调用；鱼饭仅汇总已报告 usage 的价格锁，差额不会回写或校正本地数据。
        </div>
      </div>
    )
  }

  return (
    <div data-yufan-bill-report="" style={reportStyle}>
      {report.fileNames.length > 0 ? (
        <div style={mutedStyle}>已解析文件：{report.fileNames.join('、')}</div>
      ) : null}
      {report.warnings.length > 0 ? (
        <div data-yufan-bill-warnings="" style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
          {report.warnings.map((warning, index) => (
            <div key={`${index}:${warning}`} style={mutedStyle}>{warning}</div>
          ))}
        </div>
      ) : null}

      <div style={groupStyle}>
        <div style={groupHeadingStyle}>官方账单</div>
        <ReportRow label="账单日期区间">
          {report.rangeStart === null || report.rangeEnd === null ? '—' : `${report.rangeStart} ~ ${report.rangeEnd}`}
        </ReportRow>
        <ReportRow label={`总消费（${report.currency}）`}>
          {report.totalCostMicros === null ? '—' : <CompactMoney micros={report.totalCostMicros} currency={report.currency} />}
        </ReportRow>
        <ReportRow label="其中充值 Paid">
          {report.paidCostMicros === null ? '—' : <CompactMoney micros={report.paidCostMicros} currency={report.currency} />}
        </ReportRow>
        <ReportRow label="赠送 Granted">
          {report.grantedCostMicros === null ? '—' : <CompactMoney micros={report.grantedCostMicros} currency={report.currency} />}
        </ReportRow>
        {report.otherWalletCostMicros !== null && report.otherWalletCostMicros !== '0' ? (
          <ReportRow label="其他钱包">
            <CompactMoney micros={report.otherWalletCostMicros} currency={report.currency} />
          </ReportRow>
        ) : null}
      </div>

      <div style={groupStyle}>
        <div style={groupHeadingStyle}>官方用量</div>
        <ReportRow label="缓存命中">{`${formatTokens(report.cacheHitTokens)} token`}</ReportRow>
        <ReportRow label="未命中输入">{`${formatTokens(report.cacheMissTokens)} token`}</ReportRow>
        <ReportRow label="输出">{`${formatTokens(report.outputTokens)} token`}</ReportRow>
        <ReportRow label="请求数">{formatTokens(report.requestCount)}</ReportRow>
        <ReportRow label="工具调用次数">{formatTokens(report.toolCallCount)}</ReportRow>
        {report.toolNames.length > 0 ? <ReportRow label="工具名称">{report.toolNames.join('、')}</ReportRow> : null}
        {report.modelNames.length > 0 ? <ReportRow label="模型">{report.modelNames.join('、')}</ReportRow> : null}
        <ReportRow label="Key 数量">{formatTokens(report.keyCount)}</ReportRow>
      </div>

      <div style={groupStyle}>
        <div style={groupHeadingStyle}>按日消费（{report.currency}）</div>
        {report.byDay.length === 0 ? (
          <div style={mutedStyle}>没有可用的按日金额。</div>
        ) : (
          <div style={tableWrapStyle}>
            <table style={tableStyle}>
              <thead>
                <tr>
                  <th scope="col" style={tableCellStyle}>日期</th>
                  <th scope="col" style={tableAmountCellStyle}>金额</th>
                </tr>
              </thead>
              <tbody>
                {report.byDay.map(day => (
                  <tr key={day.date}>
                    <td style={tableCellStyle}>{day.date}</td>
                    <td style={tableAmountCellStyle}><CompactMoney micros={day.costMicros} currency={report.currency} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {todayBlock}
    </div>
  )
}

export function BillReconcileSection({ today, currency }: BillReconcileSectionProps): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false)
  const [result, setResult] = React.useState<BillParseResult | null>(null)
  const [readError, setReadError] = React.useState<string | null>(null)
  const [reading, setReading] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const requestIdRef = React.useRef(0)
  const bodyId = `yufan-bill-body-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = event.currentTarget.files === null ? [] : Array.from(event.currentTarget.files)
    if (files.length === 0) return
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setReading(true)
    setReadError(null)
    setResult(null)
    try {
      const entries = await Promise.all(files.map(async file => ({ name: file.name, text: await file.text() })))
      if (requestIdRef.current !== requestId) return
      setResult(parseBillCsvFiles(entries))
    } catch (error) {
      if (requestIdRef.current !== requestId) return
      setResult(null)
      setReadError(error instanceof Error ? `读取 CSV 失败：${error.message}` : '读取 CSV 失败：未知错误')
    } finally {
      if (requestIdRef.current === requestId) setReading(false)
    }
  }

  const clearFiles = (): void => {
    requestIdRef.current += 1
    setResult(null)
    setReadError(null)
    setReading(false)
    if (inputRef.current !== null) inputRef.current.value = ''
  }

  return (
    <section data-yufan-bill-reconcile="" style={sectionStyle}>
      <button
        type="button"
        data-yufan-bill-toggle=""
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setExpanded(value => !value)}
        style={toggleStyle}
      >
        <span style={toggleHeadingStyle}>
          <strong style={toggleTitleStyle}>官方账单对账（CSV）</strong>
          <span style={toggleSubtitleStyle}>仅在本机浏览器临时解析，刷新即清空</span>
        </span>
        <span style={toggleHintStyle}>{expanded ? '收起' : '展开'}</span>
      </button>

      {expanded ? (
        <div id={bodyId} data-yufan-bill-body="" style={bodyStyle}>
          <div style={mutedStyle}>
            从 DeepSeek 开放平台「用量信息 → 导出」下载 ZIP 并解压，选择其中 amount-*.csv 与 cost-*.csv，可一次多选；本期不支持 ZIP。
          </div>
          <div style={fileRowStyle}>
            <input
              ref={inputRef}
              data-yufan-bill-input=""
              type="file"
              accept=".csv,text/csv"
              multiple
              onChange={event => { void handleFileChange(event) }}
              aria-label="选择官方账单 CSV 文件"
              style={fileInputStyle}
            />
            <button type="button" data-yufan-bill-clear="" onClick={clearFiles} style={smallButtonStyle}>清除</button>
            {reading ? <span style={mutedStyle}>正在读取并解析…</span> : null}
          </div>
          {readError === null ? null : <div role="alert" data-yufan-bill-error="" style={warnStyle}>{readError}</div>}
          {result !== null && !result.ok ? (
            <div role="alert" data-yufan-bill-error="" style={warnStyle}>{result.error}</div>
          ) : null}
          {result !== null && result.ok ? <BillReportView report={result.report} today={today} currency={currency} /> : null}
        </div>
      ) : null}
    </section>
  )
}
