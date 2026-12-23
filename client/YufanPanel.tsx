/**
 * 鱼饭的嵌入组件：
 * - YufanDock：常驻 conversation.composer.dock 的紧凑入口，完全参与输入区布局。
 * - YufanSidePanel：注册到官方 sidebar.right.pane.tab 的详情正文，宽高和滚动
 *   由右侧栏宿主容器管理，不使用 Portal、fixed 定位或自定义拖拽。
 */

import * as React from 'react'
import type { ArkState, ArkTargetState } from '../src/api-ark.js'
import { balanceAuthDeniedText, type BalanceState } from '../src/api-balance.js'
import {
  ESTIMATE_LABEL,
  formatMicrosAsMoney,
  formatTokens,
  formatTokensPerSecond,
  useYufanSession,
  type AuxiliaryRequestCounts,
  type CostView,
  type DailyLedgerSummary,
  type RelatedSessionSummary,
  type SessionView,
  type StepView,
  type TurnView,
  type UsageView,
  type YufanClient,
} from './store.js'

export interface ActiveSessionSource {
  getSnapshot(): string | null
  subscribe(listener: () => void): () => void
}

export interface YufanDockProps {
  client: YufanClient
  activeSession: ActiveSessionSource
  /** conversation.composer.dock 直接提供的会话 ID；缺失时回退到 uiSession。 */
  sessionId?: string
  /** 打开官方右侧栏里的鱼饭标签页。 */
  onOpenPanel: () => void
  /** 将入口按钮交给外层保存，以便详情关闭后把焦点还回入口。 */
  onTriggerElement?: (element: HTMLButtonElement | null) => void
}

export interface YufanSidePanelProps {
  client: YufanClient
  activeSession: ActiveSessionSource
  /** sidebar.right.pane.tab 标准注入的当前会话 ID。 */
  sessionId?: string
  /** 关闭本标签并把焦点交回 composer dock 入口。 */
  onClose: () => void
  /** 收起右侧栏但保留标签；再次打开时沿用官方侧栏记录。 */
  onCollapse?: () => void
  /** 标签处于前台可见状态；仅此时响应 Esc。 */
  visible?: boolean
}

const dockCss = `
.yufan-dock {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.yufan-dock-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.yufan-dock-trigger:hover {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.yufan-dock-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.yufan-dock-brand {
  flex: none;
  color: var(--dsw-alias-brand-primary);
  font-weight: 700;
}
.yufan-dock-live {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-label-secondary);
}
.yufan-dock-live[data-live="true"] {
  background: var(--dsw-alias-state-success-primary);
}
.yufan-dock-live[data-error="true"] {
  background: var(--dsw-alias-state-warn-primary);
}
.yufan-dock-chevron {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
`

const sidePanelRootStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  minHeight: 0,
  minWidth: 0,
  height: '100%',
  width: '100%',
  boxSizing: 'border-box',
  overflow: 'hidden',
  background: 'var(--dsw-alias-bg-base)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
  fontSize: '12px',
  lineHeight: 1.45,
  textAlign: 'left',
}

const sidePanelHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flex: '0 0 auto',
  padding: '9px 11px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  background: 'var(--dsw-alias-bg-layer-1)',
}

const sidePanelTitleStyle: React.CSSProperties = {
  fontSize: '13px',
  fontWeight: 700,
  color: 'var(--dsw-alias-brand-primary)',
}

const sidePanelLiveStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
}

const sidePanelCloseStyle: React.CSSProperties = {
  flex: 'none',
  marginLeft: 'auto',
  minWidth: '28px',
  height: '26px',
  padding: '0 7px',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '7px',
  background: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  font: 'inherit',
  cursor: 'pointer',
}

const sidePanelBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '10px',
  flex: '1 1 auto',
  minHeight: 0,
  minWidth: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
}

const sidePanelWaitingStyle: React.CSSProperties = {
  padding: '12px 10px',
  color: 'var(--dsw-alias-label-secondary)',
}

const mutedStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
}

const smallMutedStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
}

const estimateStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '10px',
  fontWeight: 400,
}

const amountStyle: React.CSSProperties = {
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  color: 'var(--dsw-alias-label-primary)',
}

const cardStyle: React.CSSProperties = {
  background: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '10px',
  padding: '9px',
  minWidth: 0,
  flex: '1 1 240px',
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
}

const sectionStyle: React.CSSProperties = {
  background: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: '10px',
  padding: '9px',
  minWidth: 0,
}

const sectionTitleStyle: React.CSSProperties = {
  fontWeight: 600,
  marginBottom: '5px',
  color: 'var(--dsw-alias-label-primary)',
}

function emptyUsage(): UsageView {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    requestCount: 0,
    unreportedUsageCount: 0,
    failedAttemptCount: 0,
    abortedAttemptCount: 0,
    otherAttemptCount: 0,
    durationMs: 0,
    averageTokensPerSecond: null,
  }
}

function emptyCost(currency: string): CostView {
  return {
    status: 'empty',
    currency,
    amountMicros: null,
    cacheReadMicros: null,
    cacheMissInputMicros: null,
    outputMicros: null,
    pricedRequestCount: 0,
    unpricedRequestCount: 0,
  }
}

function useActiveSessionId(source: ActiveSessionSource): string | null {
  return React.useSyncExternalStore(
    React.useCallback((listener: () => void) => source.subscribe(listener), [source]),
    React.useCallback(() => source.getSnapshot(), [source]),
    React.useCallback(() => source.getSnapshot(), [source]),
  )
}

function EstimateTag(): React.ReactElement {
  return <span style={estimateStyle}>（{ESTIMATE_LABEL}）</span>
}

function CostValue({ cost, currency }: { cost: CostView; currency: string }): React.ReactElement {
  if (cost.status === 'empty') return <span style={mutedStyle}>—</span>
  if (cost.status === 'unpriced' || cost.amountMicros === null) {
    return <span style={mutedStyle}>待配置 <EstimateTag /></span>
  }
  const money = formatMicrosAsMoney(cost.amountMicros, currency)
  return (
    <span style={amountStyle}>
      {money}
      {cost.status === 'partial' ? '（部分待配置）' : ''}
      <EstimateTag />
    </span>
  )
}

function modelText(steps: readonly StepView[]): string {
  const models = [...new Set(steps.map(step => step.model.trim()).filter(Boolean))]
  return models.length === 0 ? '未报告' : models.join(' / ')
}

function periodText(steps: readonly StepView[]): string {
  const periods = new Set(steps.map(step => step.period).filter((period): period is 'peak' | 'offPeak' => period !== null))
  if (periods.has('peak') && periods.has('offPeak')) return '高峰 / 空闲'
  if (periods.has('peak')) return '高峰'
  if (periods.has('offPeak')) return '空闲'
  return '—'
}

function periodColor(steps: readonly StepView[]): string {
  const text = periodText(steps)
  if (text === '高峰') return 'var(--dsw-alias-state-warn-primary)'
  if (text === '空闲') return 'var(--dsw-alias-brand-primary)'
  return 'var(--dsw-alias-label-secondary)'
}

function Meta({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 }}>
      <span style={smallMutedStyle}>{label}</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{children}</span>
    </div>
  )
}

function TokenAmountRow({
  label,
  tokens,
  micros,
  currency,
}: {
  label: string
  tokens: number
  micros: string | null
  currency: string
}): React.ReactElement {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', justifyContent: 'space-between' }}>
      <span style={{ ...mutedStyle, flex: '1 1 150px', minWidth: 0 }}>{label}</span>
      <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{formatTokens(tokens)} token</span>
      <span style={{ ...amountStyle, textAlign: 'right' }}>
        {typeof micros === 'string' ? formatMicrosAsMoney(micros, currency) : '待配置'}
        <EstimateTag />
      </span>
    </div>
  )
}

function UsageCard({
  title,
  subtitle,
  usage,
  cost,
  steps,
  currency,
}: {
  title: string
  subtitle?: string
  usage: UsageView
  cost: CostView
  steps: readonly StepView[]
  currency: string
}): React.ReactElement {
  const missTokens = Math.max(0, usage.inputTokens - usage.cacheReadTokens)
  const attempts = []
  if (usage.failedAttemptCount > 0) attempts.push(`失败 ${formatTokens(usage.failedAttemptCount)}`)
  if (usage.abortedAttemptCount > 0) attempts.push(`取消 ${formatTokens(usage.abortedAttemptCount)}`)
  if (usage.otherAttemptCount > 0) attempts.push(`其他 ${formatTokens(usage.otherAttemptCount)}`)
  const periods = periodText(steps)
  const partialNote = cost.status === 'partial'
    ? `仅合计已定价请求，另有 ${formatTokens(cost.unpricedRequestCount)} 笔待配置。`
    : cost.status === 'unpriced'
      ? `金额待配置（${formatTokens(cost.unpricedRequestCount)} 笔）。`
      : null

  return (
    <div style={cardStyle} data-yufan-card={title}>
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px' }}>
        <strong style={{ fontSize: '13px' }}>{title}</strong>
        {subtitle === undefined ? null : <span style={smallMutedStyle}>{subtitle}</span>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '5px 10px' }}>
        <Meta label="模型">{modelText(steps)}</Meta>
        <Meta label="峰谷"><span style={{ color: periodColor(steps), fontWeight: 600 }}>{periods}</span></Meta>
        <Meta label="请求数">{formatTokens(usage.requestCount)}{attempts.length === 0 ? '' : `（${attempts.join(' / ')}）`}</Meta>
        <Meta label="平均 tok/s">{formatTokensPerSecond(usage.averageTokensPerSecond)}</Meta>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', paddingTop: '2px' }}>
        <TokenAmountRow label="输入（未命中，含缓存写入）" tokens={missTokens} micros={cost.cacheMissInputMicros} currency={currency} />
        <TokenAmountRow label="缓存命中" tokens={usage.cacheReadTokens} micros={cost.cacheReadMicros} currency={currency} />
        <TokenAmountRow label="输出" tokens={usage.outputTokens} micros={cost.outputMicros} currency={currency} />
      </div>
      <div style={smallMutedStyle}>
        总输入 {formatTokens(usage.inputTokens)} token · 缓存写入 {formatTokens(usage.cacheWriteTokens)} token（已含在总输入内，不单独计价）
      </div>
      {usage.unreportedUsageCount > 0 ? (
        <div data-yufan-unreported-note="" style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' }}>
          {formatTokens(usage.unreportedUsageCount)} 次请求未返回用量（常见于标题生成、上下文压缩或被中断的请求），未计入合计；不影响已统计请求的准确性。
        </div>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', paddingTop: '2px', borderTop: '1px solid var(--dsw-alias-border-l1)' }}>
        <span style={{ fontWeight: 600 }}>金额合计</span>
        <CostValue cost={cost} currency={currency} />
      </div>
      {partialNote === null ? null : <div style={smallMutedStyle}>{partialNote}</div>}
    </div>
  )
}

function auxiliaryText(counts: AuxiliaryRequestCounts): string {
  const parts: string[] = []
  if (counts.searchLlmRequests > 0) parts.push(`${formatTokens(counts.searchLlmRequests)} 次服务端联网搜索`)
  if (counts.titleLlmRequests > 0) parts.push(`${formatTokens(counts.titleLlmRequests)} 次标题生成`)
  return parts.join('、')
}

/**
 * Optional additive snapshot fields:
 * - related: current Session plus descendants explicitly marked origin=subagent;
 * - today: all persisted price locks on the current Beijing date;
 * - auxiliary: non-assistant model calls logged without response usage.
 * Older hosts omit these fields, so the whole section degrades to nothing.
 */
function CoverageSummary({
  related,
  today,
  auxiliary,
  currency,
}: {
  related?: RelatedSessionSummary | null
  today?: DailyLedgerSummary | null
  auxiliary?: { session: AuxiliaryRequestCounts; today: AuxiliaryRequestCounts } | null
  currency: string
}): React.ReactElement | null {
  const showRelated = related !== undefined && related !== null && related.subagentCount > 0
  const showToday = today !== undefined && today !== null
  const sessionAux = auxiliary?.session === undefined ? '' : auxiliaryText(auxiliary.session)
  const todayAux = auxiliary?.today === undefined ? '' : auxiliaryText(auxiliary.today)
  const auxiliaryParts: string[] = []
  if (sessionAux.length > 0) auxiliaryParts.push(`本会话累计 ${sessionAux}`)
  if (todayAux.length > 0) auxiliaryParts.push(`今日全部会话 ${todayAux}`)
  if (!showRelated && !showToday && auxiliaryParts.length === 0) return null

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: '6px' }} data-yufan-section="coverage">
      {showRelated ? (
        <div style={cardStyle} data-yufan-card="含子代理合计">
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px' }}>
            <strong style={{ fontSize: '13px' }}>含子代理合计</strong>
            <span style={smallMutedStyle}>主会话 + {formatTokens(related.subagentCount)} 个子代理</span>
          </div>
          <div style={smallMutedStyle}>
            总 {formatTokens(related.usage.totalTokens)} token（输入 {formatTokens(related.usage.inputTokens)} · 输出 {formatTokens(related.usage.outputTokens)}）
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', paddingTop: '2px', borderTop: '1px solid var(--dsw-alias-border-l1)' }}>
            <span style={{ fontWeight: 600 }}>金额合计</span>
            <CostValue cost={related.cost} currency={currency} />
          </div>
        </div>
      ) : null}

      {showToday ? (
        <div style={cardStyle} data-yufan-card="今日已计量">
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px' }}>
            <strong style={{ fontSize: '13px' }}>今日已计量（全部会话）</strong>
            <span style={smallMutedStyle}>{today.beijingDate} · 北京时间</span>
          </div>
          <div style={smallMutedStyle}>
            覆盖 {formatTokens(today.sessionCount)} 个会话 · {formatTokens(today.requestCount)} 条价格锁
            {today.cost.unpricedRequestCount > 0 ? `（${formatTokens(today.cost.unpricedRequestCount)} 条待配置）` : ''}
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', paddingTop: '2px', borderTop: '1px solid var(--dsw-alias-border-l1)' }}>
            <span style={{ fontWeight: 600 }}>金额合计（本地估算）</span>
            <CostValue cost={today.cost} currency={today.currency} />
          </div>
        </div>
      ) : null}

      {auxiliaryParts.length > 0 ? (
        <div data-yufan-auxiliary-note="" style={{ ...smallMutedStyle, color: 'var(--dsw-alias-state-warn-primary)' }}>
          未计入金额的辅助调用：{auxiliaryParts.join('；')}。这些调用没有响应 usage，鱼饭无法按 token 估价，实际账单可能包含其费用。
        </div>
      ) : null}
    </section>
  )
}

function balanceFailureText(error: string | null): string {
  switch (error) {
    case 'timeout':
      return '查询超时'
    case 'network-error':
      return '网络错误'
    case 'invalid-response':
      return '响应格式异常'
    default:
      return error ?? '未知错误'
  }
}

function BalanceSection({ balance }: { balance: BalanceState }): React.ReactElement {
  const authDenied = balance.status === 'auth-denied' || balance.error === 'auth-denied'
  const hasPreviousResult = balance.balances.length > 0
  const errorColor = authDenied || balance.status === 'unconfigured'
    ? 'var(--dsw-alias-label-secondary)'
    : 'var(--dsw-alias-state-warn-primary)'
  let content: React.ReactNode
  if (balance.status === 'disabled') {
    content = <span style={mutedStyle}>余额查询未启用。</span>
  } else if (balance.status === 'unconfigured') {
    content = <span style={mutedStyle}>余额待配置：没有可用的 DeepSeek API Key。</span>
  } else if (balance.status === 'waiting') {
    content = <span style={mutedStyle}>余额查询中…</span>
  } else if (authDenied && !hasPreviousResult) {
    content = (
      <div data-yufan-balance-auth-error="true" style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' }}>
        {balanceAuthDeniedText(balance.keySource)}
      </div>
    )
  } else {
    const statusText = balance.isAvailable === true ? '余额可用' : balance.isAvailable === false ? '余额不可用' : '可用状态未知'
    content = (
      <>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'baseline' }}>
          <span>{statusText}</span>
          {balance.keySource === null ? null : (
            <span style={smallMutedStyle}>
              {balance.keySource === 'host-credential' ? '使用宿主凭据' : '使用插件配置 Key'}
            </span>
          )}
        </div>
        {balance.balances.length === 0 ? (
          <div style={mutedStyle}>未返回 balance_infos。</div>
        ) : (
          balance.balances.map((item, index) => (
            <div key={`${item.currency}-${index}`} style={{ fontVariantNumeric: 'tabular-nums' }}>
              {item.currency} {item.totalBalance} <span style={smallMutedStyle}>（赠送 {item.grantedBalance} / 充值 {item.toppedUpBalance}）</span>
            </div>
          ))
        )}
        {balance.error !== null ? (
          <div data-yufan-balance-error={balance.status} style={{ color: errorColor, fontSize: '11px' }}>
            {authDenied ? balanceAuthDeniedText(balance.keySource) : `查询失败：${balanceFailureText(balance.error)}`}
            {hasPreviousResult ? '；上方为上次成功结果。' : ''}
          </div>
        ) : null}
      </>
    )
  }
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: '3px' }} data-yufan-section="balance">
      <div style={sectionTitleStyle}>账户余额</div>
      {content}
      <div style={smallMutedStyle}>币种分开展示，不相加、不换汇。</div>
    </section>
  )
}

function arkStatusText(status: ArkState['status'] | ArkTargetState['status']): string {
  switch (status) {
    case 'disabled':
      return '未启用（默认关闭）'
    case 'unconfigured':
      return '待配置（缺少 AK/SK）'
    case 'idle':
      return '暂无请求'
    case 'pending':
      return '待回查 / 查询中'
    case 'waiting':
      return '待回查'
    case 'querying':
      return '查询中'
    case 'calibrated':
      return '已校准'
    case 'mismatch':
      return '有差异（双值并列）'
    case 'error':
      return '对账失败'
  }
}

function arkStatusColor(status: ArkState['status'] | ArkTargetState['status']): string {
  switch (status) {
    case 'calibrated':
      return 'var(--dsw-alias-state-success-primary)'
    case 'mismatch':
      return 'var(--dsw-alias-state-warn-primary)'
    case 'error':
      return 'var(--dsw-alias-state-error-primary)'
    case 'pending':
    case 'querying':
      return 'var(--dsw-alias-brand-primary)'
    default:
      return 'var(--dsw-alias-label-secondary)'
  }
}

function totalsText(totals: ArkTargetState['local']): string {
  const parts = [
    `总 ${totals.totalTokens === null ? '—' : formatTokens(totals.totalTokens)} token`,
    `入 ${totals.inputTokens === null ? '—' : formatTokens(totals.inputTokens)}`,
    `出 ${totals.outputTokens === null ? '—' : formatTokens(totals.outputTokens)}`,
  ]
  if (totals.requestCount !== null) parts.push(`${formatTokens(totals.requestCount)} 请求`)
  if (totals.cacheHitTokens !== null) parts.push(`缓存命中 ${formatTokens(totals.cacheHitTokens)}`)
  return parts.join(' · ')
}

function ArkTargetRow({ target }: { target: ArkTargetState }): React.ReactElement {
  const color = arkStatusColor(target.status)
  return (
    <div style={{ borderTop: '1px solid var(--dsw-alias-border-l1)', paddingTop: '5px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'baseline' }}>
        <strong style={{ color }}>{arkStatusText(target.status)}</strong>
        <span style={smallMutedStyle}>
          {target.scope === 'request' ? `单请求 ${target.periodKey}` : `聚合 ${target.periodKey}`} · {target.model || '未报告模型'}
        </span>
      </div>
      <div style={{ fontVariantNumeric: 'tabular-nums' }}>本地：{totalsText(target.local)}</div>
      {target.official !== null ? (
        <div style={{ fontVariantNumeric: 'tabular-nums' }}>官方：{totalsText(target.official)}</div>
      ) : target.status === 'error' ? (
        <div style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: '11px' }}>
          官方值未取得：{target.attempts}/{target.maxAttempts} 次尝试失败（{target.error ?? '未知错误'}）。
        </div>
      ) : (
        <div style={smallMutedStyle}>
          官方值待回查：已尝试 {target.attempts}/{target.maxAttempts} 次。
        </div>
      )}
      {target.official !== null && target.official.cacheHitTokens !== null ? (
        <div style={smallMutedStyle}>官方缓存命中 {formatTokens(target.official.cacheHitTokens)} token。</div>
      ) : null}
    </div>
  )
}

function ArkSection({ ark }: { ark: ArkState }): React.ReactElement {
  const targets = [...ark.targets].reverse()
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: '4px' }} data-yufan-section="ark">
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px' }}>
        <span style={sectionTitleStyle}>官方对账</span>
        <span style={{ color: arkStatusColor(ark.status), fontWeight: 600 }}>{arkStatusText(ark.status)}</span>
      </div>
      {ark.status === 'disabled' ? <span style={mutedStyle}>在配置中开启 enableArkReconcile 后，才按上述官方端点回查。</span> : null}
      {ark.status === 'unconfigured' ? <span style={mutedStyle}>需要 Host 本地配置 arkAccessKeyId 与 arkSecretAccessKey。</span> : null}
      {ark.status === 'idle' ? <span style={mutedStyle}>尚无可对账的已提交 usage；对账不会改动本地账本与金额。</span> : null}
      {targets.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
          {targets.map(target => <ArkTargetRow key={target.key} target={target} />)}
        </div>
      ) : null}
      {targets.length > 0 ? (
        <div style={smallMutedStyle}>
          聚合接口的官方值为账号当日同模型全量口径，可能含其他调用；仅在字段一致时标记已校准，不覆盖本地值。
        </div>
      ) : null}
    </section>
  )
}

function turnStatusSummary(turn: TurnView): string {
  const bits = [`${formatTokens(turn.usage.requestCount)} 请求`]
  if (turn.usage.failedAttemptCount > 0) bits.push(`失败 ${formatTokens(turn.usage.failedAttemptCount)}`)
  if (turn.usage.abortedAttemptCount > 0) bits.push(`取消 ${formatTokens(turn.usage.abortedAttemptCount)}`)
  return bits.join(' · ')
}

function TurnList({ session, currency }: { session: SessionView; currency: string }): React.ReactElement {
  const turns = [...session.turns].reverse()
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: '4px' }} data-yufan-section="turns">
      <div style={sectionTitleStyle}>每轮明细（最新在前）</div>
      {turns.length === 0 ? (
        <span style={mutedStyle}>暂无已计量的轮次。</span>
      ) : (
        turns.map(turn => {
          const unknownModels = [...new Set(turn.steps
            .filter(step => step.priceStatus === 'unpriced' && step.priceReason === 'unknown-model')
            .map(step => step.model))]
          return (
            <div
              key={turn.turn}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '1px',
                padding: '5px 0',
                borderTop: '1px solid var(--dsw-alias-border-l1)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', justifyContent: 'space-between' }}>
                <span>
                  <strong>第 {turn.turn} 轮</strong>
                  <span style={smallMutedStyle}>
                    {' '}· {modelText(turn.steps)} · <span style={{ color: periodColor(turn.steps) }}>{periodText(turn.steps)}</span> · {turnStatusSummary(turn)}
                  </span>
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {formatTokens(turn.usage.totalTokens)} token · <CostValue cost={turn.cost} currency={currency} />
                </span>
              </div>
              {unknownModels.map(model => (
                <div key={model} style={smallMutedStyle} data-yufan-unknown-model="">
                  未识别模型：{model}，金额待配置
                </div>
              ))}
            </div>
          )
        })
      )}
    </section>
  )
}

function liveStatusText(live: boolean, error: string | null): string {
  if (live) return '实时连接'
  if (error === 'realtime-unavailable') return '重连已停止'
  if (error === 'realtime-disconnected') return '快照异常 / 重连中'
  if (error !== null) return '快照异常 / 离线'
  return '离线快照'
}

function connectionNotice(error: string): string {
  if (error === 'realtime-unavailable') {
    return '实时连接自动重连已达上限，已停止重试；下方显示最近一次快照。请确认 Host 已恢复后刷新页面重试。'
  }
  if (error === 'realtime-disconnected') return '实时连接已断开，正在自动重连；下方显示最近一次快照。'
  return '最近一次刷新失败，下方可能为稍早快照。'
}

function snapshotWaitingText(error: string | null): string {
  if (error === 'realtime-unavailable') {
    return '实时连接自动重连已达上限，计量快照暂不可用；请确认 Host 已恢复后刷新页面重试。'
  }
  if (error === 'realtime-disconnected') return '计量快照暂不可用，正在自动重试连接…'
  return '计量快照暂不可用；请确认 Host 只读接口已启用。'
}

export function YufanDock({
  client,
  activeSession,
  sessionId,
  onOpenPanel,
  onTriggerElement,
}: YufanDockProps): React.ReactElement {
  const activeSessionId = useActiveSessionId(activeSession)
  const resolvedSessionId = sessionId !== undefined && sessionId.length > 0 ? sessionId : activeSessionId
  const clientState = useYufanSession(client, resolvedSessionId)
  const triggerRef = React.useRef<HTMLButtonElement | null>(null)

  React.useEffect(() => {
    onTriggerElement?.(triggerRef.current)
    return () => { onTriggerElement?.(null) }
  }, [onTriggerElement])

  const snapshot = clientState.snapshot
  const session = snapshot?.session ?? null
  const currentTurn = session?.currentTurn === null || session === null
    ? undefined
    : session.turns.find(turn => turn.turn === session.currentTurn)
  const live = clientState.live
  const hasError = clientState.error !== null
  const liveText = liveStatusText(live, clientState.error)
  const statusText = resolvedSessionId === null
    ? '等待会话'
    : snapshot === null
      ? clientState.phase === 'error'
        ? clientState.error === 'realtime-unavailable' ? '重连已达上限' : '计量暂不可用'
        : '计量中…'
      : `${liveText}；本轮 ${formatTokens(currentTurn?.usage.totalTokens ?? 0)} token；会话 ${formatTokens(session?.usage.totalTokens ?? 0)} token`

  return (
    <span className="yufan-dock" data-yufan-dock="root" data-yufan-dock-root="">
      <style>{dockCss}</style>
      <button
        ref={triggerRef}
        type="button"
        className="yufan-dock-trigger"
        data-yufan-dock-trigger=""
        title="在右侧栏打开鱼饭计量详情"
        aria-label={`鱼饭：${statusText}；打开右侧明细`}
        onClick={onOpenPanel}
      >
        <span className="yufan-dock-brand">鱼饭</span>
        <span
          className="yufan-dock-live"
          data-live={live}
          data-error={hasError && !live}
          title={liveText}
          aria-label={liveText}
        />
        <span className="yufan-dock-chevron" aria-hidden="true">明细</span>
      </button>
    </span>
  )
}

export function YufanSidePanel({
  client,
  activeSession,
  sessionId,
  onClose,
  onCollapse,
  visible = true,
}: YufanSidePanelProps): React.ReactElement {
  const activeSessionId = useActiveSessionId(activeSession)
  const resolvedSessionId = sessionId !== undefined && sessionId.length > 0 ? sessionId : activeSessionId
  const clientState = useYufanSession(client, resolvedSessionId)

  React.useEffect(() => {
    if (!visible) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [onClose, visible])

  const snapshot = clientState.snapshot
  const currency = snapshot?.panel.displayCurrency ?? 'CNY'
  const session = snapshot?.session ?? null
  const currentTurn = session?.currentTurn === null || session === null
    ? undefined
    : session.turns.find(turn => turn.turn === session.currentTurn)
  const currentUsage = currentTurn?.usage ?? emptyUsage()
  const currentCost = currentTurn?.cost ?? emptyCost(currency)
  const sessionUsage = session?.usage ?? emptyUsage()
  const sessionCost = session?.cost ?? emptyCost(currency)
  const live = clientState.live
  const hasError = clientState.error !== null
  const liveText = liveStatusText(live, clientState.error)

  return (
    <div
      style={sidePanelRootStyle}
      data-yufan-panel="sidepanel"
      data-yufan-session-id={resolvedSessionId ?? undefined}
      role="region"
      aria-label="鱼饭计量详情"
    >
      <div style={sidePanelHeaderStyle}>
        <span style={sidePanelTitleStyle}>鱼饭</span>
        <span style={sidePanelLiveStyle} data-live={live} data-error={hasError && !live}>{liveText}</span>
        <span style={{ display: 'inline-flex', gap: '6px', marginLeft: 'auto' }}>
          {onCollapse === undefined ? null : (
            <button
              type="button"
              style={{ ...sidePanelCloseStyle, marginLeft: 0 }}
              onClick={onCollapse}
              title="收起右侧栏，保留鱼饭标签"
              aria-label="收起鱼饭侧栏"
            >
              收起
            </button>
          )}
          <button
            type="button"
            style={{ ...sidePanelCloseStyle, marginLeft: 0 }}
            onClick={onClose}
            title="关闭鱼饭标签并返回输入区入口"
            aria-label="关闭鱼饭明细"
          >
            关闭
          </button>
        </span>
      </div>

      {resolvedSessionId === null ? (
        <div style={sidePanelWaitingStyle}>等待当前对话框会话。</div>
      ) : snapshot === null ? (
        <div style={sidePanelWaitingStyle}>
          {clientState.phase === 'error' ? snapshotWaitingText(clientState.error) : '正在读取计量快照…'}
        </div>
      ) : (
        <div style={sidePanelBodyStyle} data-yufan-sidepanel-body>
          {clientState.error !== null ? (
            <div style={{ color: 'var(--dsw-alias-state-warn-primary)', fontSize: '11px' }}>
              {connectionNotice(clientState.error)}
            </div>
          ) : null}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'stretch' }}>
            <UsageCard
              title={currentTurn === undefined ? '本轮' : `本轮 · 第 ${currentTurn.turn} 轮`}
              subtitle={currentTurn === undefined ? '尚无已计量请求' : undefined}
              usage={currentUsage}
              cost={currentCost}
              steps={currentTurn?.steps ?? []}
              currency={currency}
            />
            <UsageCard
              title="本会话"
              subtitle={`仅当前会话自身 · 共 ${formatTokens(session?.turns.length ?? 0)} 轮`}
              usage={sessionUsage}
              cost={sessionCost}
              steps={session?.turns.flatMap(turn => turn.steps) ?? []}
              currency={currency}
            />
          </div>

          <CoverageSummary
            related={snapshot.related}
            today={snapshot.today}
            auxiliary={snapshot.auxiliary}
            currency={currency}
          />

          <div style={sectionStyle}><BalanceSection balance={snapshot.balance} /></div>
          <div style={sectionStyle}><ArkSection ark={snapshot.ark} /></div>
          <div style={sectionStyle}><TurnList session={snapshot.session} currency={currency} /></div>

          <div style={smallMutedStyle}>
            金额均为本地估算，以官方账单为准；token 来自实时官方 usage，未覆盖或改写原始会话。
            <span style={{ display: 'block' }} data-yufan-coverage-note="">
              覆盖范围：以下金额与估算只统计已报告 usage 的 assistant/message；含子代理合计按 DSH 的 subagent 父子关系汇总，今日已计量按北京时间读取全部价格锁。服务端搜索、标题生成等无 usage 的辅助调用及失败尝试不计入 token，实际账单可能更高。
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
