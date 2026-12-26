/**
 * 鱼饭的嵌入组件：
 * - YufanDock：常驻 conversation.composer.dock 的紧凑入口，完全参与输入区布局。
 * - YufanSidePanel：注册到官方 sidebar.right.pane.tab 的详情正文，宽高和滚动
 *   由右侧栏宿主容器管理，不使用 Portal、fixed 定位或自定义拖拽。
 */

import * as React from 'react'
import {
  ESTIMATE_LABEL,
  formatCacheHitRate,
  formatMicrosAsMoney,
  formatMicrosAsMoneyFixed,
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
import { BillReconcileSection } from './BillReconcileSection.js'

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

const panelCss = `
.yufan-panel-icon-btn {
  height: 28px;
  padding: 0 10px;
  border: none;
  background: transparent;
  border-radius: var(--dsw-radius-sm, 8px);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
}
.yufan-panel-icon-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.yufan-panel-icon-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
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
}

const sidePanelBodyStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  padding: '12px',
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

const auxiliaryNoteStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '3px',
  gridColumn: '1 / -1',
  boxSizing: 'border-box',
  padding: '8px 10px',
  borderRadius: '10px',
  background: 'var(--dsw-alias-bg-layer-1)',
  borderLeft: '3px solid var(--dsw-alias-state-warn-primary)',
}

const auxiliaryTitleStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: '11px',
  fontWeight: 600,
}

const auxiliaryBodyStyle: React.CSSProperties = {
  ...smallMutedStyle,
  lineHeight: 1.45,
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
  padding: '12px',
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
  padding: '12px',
  minWidth: 0,
}

const sectionTitleStyle: React.CSSProperties = {
  fontWeight: 600,
  marginBottom: '8px',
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
  return <span style={estimateStyle} title={ESTIMATE_LABEL}>估算</span>
}

function CostValue({ cost, currency }: { cost: CostView; currency: string }): React.ReactElement {
  if (cost.status === 'empty') return <span style={mutedStyle}>—</span>
  if (cost.status === 'unpriced' || cost.amountMicros === null) {
    return <span style={mutedStyle}>待配置 <EstimateTag /></span>
  }
  const fullMoney = formatMicrosAsMoney(cost.amountMicros, currency)
  const compactMoney = formatMicrosAsMoneyFixed(cost.amountMicros, currency)
  return (
    <span style={amountStyle} title={fullMoney}>
      {compactMoney}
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
  const validMicros = typeof micros === 'string' && /^(?:0|[1-9]\d*)$/.test(micros) ? micros : null
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: '10px', rowGap: '2px', alignItems: 'baseline' }}>
      <span style={{ ...mutedStyle, minWidth: 0 }}>{label}</span>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px', minWidth: 0 }}>
        <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>
          {formatTokens(tokens)} token
        </span>
        <span
          style={{ ...amountStyle, textAlign: 'right' }}
          title={validMicros === null ? undefined : formatMicrosAsMoney(validMicros, currency)}
        >
          {validMicros === null ? '待配置' : formatMicrosAsMoneyFixed(validMicros, currency)}
        </span>
      </div>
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
  const cacheHitRate = formatCacheHitRate(usage.cacheReadTokens, usage.inputTokens)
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
        总输入 {formatTokens(usage.inputTokens)} token{cacheHitRate !== null ? ` · 缓存命中率 ${cacheHitRate}` : ''}{usage.cacheWriteTokens > 0 ? ` · 缓存写入 ${formatTokens(usage.cacheWriteTokens)} token（已含在总输入内，不单独计价）` : ''}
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
  const regularCardCount = (showRelated ? 1 : 0) + (showToday ? 1 : 0)
  const singleCardColumn = regularCardCount === 1 ? '1 / -1' : undefined
  const sessionAux = auxiliary?.session === undefined ? '' : auxiliaryText(auxiliary.session)
  const todayAux = auxiliary?.today === undefined ? '' : auxiliaryText(auxiliary.today)
  const auxiliaryParts: string[] = []
  if (sessionAux.length > 0) auxiliaryParts.push(`本会话累计 ${sessionAux}`)
  if (todayAux.length > 0) auxiliaryParts.push(`今日全部会话 ${todayAux}`)
  if (!showRelated && !showToday && auxiliaryParts.length === 0) return null

  return (
    <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '12px', alignItems: 'stretch' }} data-yufan-section="coverage">
      {showRelated ? (
        <div style={{ ...cardStyle, gridColumn: singleCardColumn }} data-yufan-card="含子代理合计">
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
        <div style={{ ...cardStyle, gridColumn: singleCardColumn }} data-yufan-card="今日已计量">
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px' }}>
            <strong style={{ fontSize: '13px' }}>今日已计量（全部会话）</strong>
            <span style={smallMutedStyle}>{today.beijingDate} · 北京时间</span>
          </div>
          <div style={smallMutedStyle}>
            覆盖 {formatTokens(today.sessionCount)} 个会话 · {formatTokens(today.requestCount)} 条价格锁
            {today.cost.unpricedRequestCount > 0 ? `（${formatTokens(today.cost.unpricedRequestCount)} 条待配置）` : ''}
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 8px', paddingTop: '2px', borderTop: '1px solid var(--dsw-alias-border-l1)' }}>
            <span style={{ fontWeight: 600 }}>金额合计</span>
            <CostValue cost={today.cost} currency={today.currency} />
          </div>
        </div>
      ) : null}

      {auxiliaryParts.length > 0 ? (
        <div data-yufan-auxiliary-note="" style={auxiliaryNoteStyle}>
          <div data-yufan-auxiliary-title="" style={auxiliaryTitleStyle}>
            未计入金额的辅助调用
          </div>
          <div style={auxiliaryBodyStyle}>
            {auxiliaryParts.join('；')}。这些调用没有响应 usage，鱼饭无法按 token 估价，实际账单可能包含其费用。
          </div>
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
                padding: '8px 0',
                borderTop: '1px solid var(--dsw-alias-border-l1)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 12px', justifyContent: 'space-between' }}>
                <span style={{ minWidth: 0 }}>
                  <strong>第 {turn.turn} 轮</strong>
                  <span style={smallMutedStyle}>
                    {' '}· {modelText(turn.steps)} · <span style={{ color: periodColor(turn.steps) }}>{periodText(turn.steps)}</span> · {turnStatusSummary(turn)}
                  </span>
                </span>
                <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap', textAlign: 'right', fontVariantNumeric: 'tabular-nums', marginLeft: 'auto' }}>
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
      <style>{panelCss}</style>
      <div style={sidePanelHeaderStyle}>
        <span style={sidePanelTitleStyle}>鱼饭</span>
        <span style={sidePanelLiveStyle} data-live={live} data-error={hasError && !live}>{liveText}</span>
        <span style={{ display: 'inline-flex', gap: '6px', marginLeft: 'auto' }}>
          {onCollapse === undefined ? null : (
            <button
              type="button"
              className="yufan-panel-icon-btn"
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
            className="yufan-panel-icon-btn"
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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '12px', alignItems: 'stretch' }}>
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

          <div style={sectionStyle}><TurnList session={snapshot.session} currency={currency} /></div>

          <BillReconcileSection today={snapshot.today} currency={currency} />

          <div style={smallMutedStyle}>
            金额均为本地估算，以官方账单为准；token 来自实时官方 usage，未覆盖或改写原始会话。
            <details>
              <summary style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', cursor: 'pointer' }}>查看完整覆盖范围</summary>
              <span style={{ display: 'block' }} data-yufan-coverage-note="">
                覆盖范围：以下金额与估算只统计已报告 usage 的 assistant/message；含子代理合计按 DSH 的 subagent 父子关系汇总，今日已计量按北京时间读取全部价格锁。服务端搜索、标题生成等无 usage 的辅助调用及失败尝试不计入 token，实际账单可能更高。
              </span>
            </details>
          </div>
        </div>
      )}
    </div>
  )
}
