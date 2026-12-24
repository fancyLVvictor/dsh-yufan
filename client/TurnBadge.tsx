/**
 * Per-turn token annotation registered in conversation.chat.assistant-actions.
 *
 * DSH 0.3.0-rc.4 mounts this slot once from TurnTailNodeView for the durable
 * `closing.finalNode.messageId` of a finalized turn. The badge resolves
 * messageId → step.turn → TurnView and shows the turn aggregate. A single-step
 * fallback remains for old/incomplete snapshots and is explicitly labelled.
 *
 * Display compression lives here; token aggregation, price locks, SSE payloads
 * and schemaVersion are untouched. Hover/focus details use the official DSH
 * HoverCard (baseline client module) so its portal handles host clipping.
 */

import * as React from 'react'
import { HoverCard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  formatMicrosAsMoney,
  formatMicrosAsMoneyShort,
  formatTokens,
  useYufanSession,
  type StepView,
  type TurnView,
  type UsageView,
  type YufanClient,
} from './store.js'

export interface TurnBadgeProps {
  client: YufanClient
  sessionId?: string
  messageId?: string
}

const DETAIL_NOTE = '金额为本地价格锁估算，以官方账单为准。'

const badgeStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  maxWidth: '100%',
  minWidth: 0,
  verticalAlign: 'middle',
}

const badgeAnchorStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  minWidth: 0,
  maxWidth: '100%',
  verticalAlign: 'middle',
}

const srOnlyStyle: React.CSSProperties = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

const badgeCss = `
.yufan-badge-trigger {
  box-sizing: border-box;
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  gap: 4px;
  cursor: default;
}
.yufan-badge-trigger:hover,
.yufan-badge-trigger:focus-visible {
  background: var(--dsw-alias-interactive-bg-hover);
}
.yufan-badge-trigger:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
`

function BadgeStyleTag(): React.ReactElement {
  return <style>{badgeCss}</style>
}

const detailCardStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  width: '280px',
  maxWidth: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: '12px',
  lineHeight: '18px',
  textAlign: 'left',
  whiteSpace: 'normal',
  fontVariantNumeric: 'tabular-nums',
}

const detailHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: '8px',
}

const detailSectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '3px',
  paddingTop: '7px',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  minWidth: 0,
}

const detailHeadingStyle: React.CSSProperties = {
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const detailRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  justifyContent: 'space-between',
  gap: '10px',
  minWidth: 0,
}

const detailLabelStyle: React.CSSProperties = {
  flex: 'none',
  color: 'var(--dsw-alias-label-secondary)',
}

const detailValueStyle: React.CSSProperties = {
  minWidth: 0,
  textAlign: 'right',
  fontWeight: 500,
  color: 'var(--dsw-alias-label-primary)',
  overflowWrap: 'anywhere',
}

const detailMutedStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
  lineHeight: '17px',
}

const detailDisclaimerStyle: React.CSSProperties = {
  paddingTop: '7px',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: '11px',
  lineHeight: '17px',
}

interface TokenCounts {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
}

function tokenBreakdown(usage: TokenCounts): { uncached: number; cacheRead: number; cacheWrite: number; output: number } {
  return {
    uncached: Math.max(0, usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens),
    cacheRead: usage.cacheReadTokens,
    cacheWrite: usage.cacheWriteTokens,
    output: usage.outputTokens,
  }
}

function allUsageUnreported(usage: UsageView): boolean {
  return usage.requestCount > 0 && usage.unreportedUsageCount >= usage.requestCount
}

function turnAmountShort(turn: TurnView, currency: string): string {
  const cost = turn.cost
  if (cost.status === 'priced' && cost.amountMicros !== null) {
    return `${formatMicrosAsMoneyShort(cost.amountMicros, currency)} 估算`
  }
  if (cost.status === 'partial' && cost.amountMicros !== null) {
    return `已计 ${formatMicrosAsMoneyShort(cost.amountMicros, currency)} 估算（部分）`
  }
  if (cost.status === 'empty' && allUsageUnreported(turn.usage)) return '未报告 usage'
  return '待配置'
}

function turnAmountExact(turn: TurnView, currency: string): string {
  const cost = turn.cost
  if (cost.status === 'priced' && cost.amountMicros !== null) return formatMicrosAsMoney(cost.amountMicros, currency)
  if (cost.status === 'partial' && cost.amountMicros !== null) {
    return `已计 ${formatMicrosAsMoney(cost.amountMicros, currency)}（部分待配置）`
  }
  if (cost.status === 'empty' && allUsageUnreported(turn.usage)) return '未报告 usage'
  return '待配置'
}

function turnCostNote(turn: TurnView): string | null {
  const cost = turn.cost
  if (cost.status === 'partial') {
    return `部分待配置：已计价 ${formatTokens(cost.pricedRequestCount)} 次，待配置 ${formatTokens(cost.unpricedRequestCount)} 次。`
  }
  if (cost.status === 'unpriced') {
    return `待配置：${formatTokens(cost.unpricedRequestCount)} 次请求没有可用价格。`
  }
  if (cost.status === 'empty') {
    return allUsageUnreported(turn.usage)
      ? '未报告 usage：没有可用于计价的 usage。'
      : '待配置：本轮尚无可用 usage。'
  }
  return null
}

function anomalyItems(usage: UsageView, steps: readonly StepView[]): string[] {
  const items: string[] = []
  if (usage.unreportedUsageCount > 0) items.push(`未报告 usage：${formatTokens(usage.unreportedUsageCount)} 次`)
  if (usage.failedAttemptCount > 0) items.push(`失败尝试：${formatTokens(usage.failedAttemptCount)} 次`)
  if (usage.abortedAttemptCount > 0) items.push(`取消/中断尝试：${formatTokens(usage.abortedAttemptCount)} 次`)
  if (usage.otherAttemptCount > 0) items.push(`其他异常尝试：${formatTokens(usage.otherAttemptCount)} 次`)
  const interrupted = steps.filter(step => step.interrupted).length
  if (interrupted > 0) items.push(`已提交但被中断的请求：${formatTokens(interrupted)} 次`)
  return items
}

function lastRequest(turn: TurnView): StepView | undefined {
  return turn.steps.length > 0 ? turn.steps[turn.steps.length - 1] : undefined
}

function lastRequestExactAmount(step: StepView, currency: string): string {
  if (step.usage !== null && step.priceStatus === 'priced' && step.amountMicros !== null) {
    return formatMicrosAsMoney(step.amountMicros, currency)
  }
  return '待配置'
}

function lastRequestSummary(turn: TurnView, currency: string): string {
  const last = lastRequest(turn)
  if (last === undefined) return '暂无已记录的请求。'
  const tokenText = last.usage === null ? '未报告 usage' : `${formatTokens(last.usage.totalTokens)} token`
  return `第 ${formatTokens(last.step)} 步：${tokenText} · ${lastRequestExactAmount(last, currency)}。`
}

function turnDetailText(turn: TurnView, currency: string): string {
  const usage = turn.usage
  const parts: string[] = [
    `第 ${formatTokens(turn.turn)} 轮，共 ${formatTokens(usage.requestCount)} 次模型请求。`,
    `本轮总 token：${formatTokens(usage.totalTokens)} token。`,
    `精确估算金额：${turnAmountExact(turn, currency)}。`,
  ]
  const costNote = turnCostNote(turn)
  if (costNote !== null) parts.push(costNote)
  if (allUsageUnreported(usage)) {
    parts.push('未报告 usage，无法拆分 token 构成。')
  } else {
    const buckets = tokenBreakdown(usage)
    parts.push(`token 构成：未命中输入 ${formatTokens(buckets.uncached)} token；缓存读取 ${formatTokens(buckets.cacheRead)} token；缓存写入 ${formatTokens(buckets.cacheWrite)} token；输出 ${formatTokens(buckets.output)} token。`)
    if (usage.unreportedUsageCount > 0) parts.push(`另有 ${formatTokens(usage.unreportedUsageCount)} 次未报告 usage 未计入以上 token。`)
  }
  const anomalies = anomalyItems(usage, turn.steps)
  if (anomalies.length > 0) parts.push(`异常与覆盖：${anomalies.join('；')}。`)
  const last = lastRequest(turn)
  if (last !== undefined && last.usage !== null && last.priceStatus !== 'priced' && last.priceReason === 'unknown-model') {
    parts.push(`未识别模型：${last.model}，金额待配置。`)
  }
  parts.push(`最后一次请求 ${lastRequestSummary(turn, currency)}`)
  parts.push(DETAIL_NOTE)
  return parts.join('\n')
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }): React.ReactElement {
  return (
    <div style={detailRowStyle}>
      <span style={detailLabelStyle}>{label}</span>
      <span style={detailValueStyle}>{value}</span>
    </div>
  )
}

function TurnDetailCard({ turn, currency }: { turn: TurnView; currency: string }): React.ReactElement {
  const usage = turn.usage
  const buckets = tokenBreakdown(usage)
  const unreported = allUsageUnreported(usage)
  const anomalies = anomalyItems(usage, turn.steps)
  const costNote = turnCostNote(turn)
  const last = lastRequest(turn)

  return (
    <div data-yufan-detail-card="turn" data-yufan-turn-detail={turn.turn} role="tooltip" style={detailCardStyle}>
      <div style={detailHeaderStyle}>
        <strong>鱼饭 · 第 {formatTokens(turn.turn)} 轮</strong>
        <span style={detailMutedStyle}>共 {formatTokens(usage.requestCount)} 次模型请求</span>
      </div>

      <div style={detailSectionStyle}>
        <DetailRow label="本轮总 token" value={`${formatTokens(usage.totalTokens)} token`} />
        <DetailRow label="精确估算金额" value={turnAmountExact(turn, currency)} />
        {costNote === null ? null : <div data-yufan-detail-status="" style={detailMutedStyle}>{costNote}</div>}
      </div>

      <div style={detailSectionStyle}>
        <div style={detailHeadingStyle}>token 构成</div>
        {unreported ? (
          <div style={detailMutedStyle}>未报告 usage，无法拆分 token 构成。</div>
        ) : (
          <>
            <DetailRow label="未命中输入" value={`${formatTokens(buckets.uncached)} token`} />
            <DetailRow label="缓存读取" value={`${formatTokens(buckets.cacheRead)} token`} />
            <DetailRow label="缓存写入" value={`${formatTokens(buckets.cacheWrite)} token`} />
            <DetailRow label="输出" value={`${formatTokens(buckets.output)} token`} />
          </>
        )}
        {usage.unreportedUsageCount > 0 && !unreported ? (
          <div style={detailMutedStyle}>另有 {formatTokens(usage.unreportedUsageCount)} 次未报告 usage，未计入以上 token。</div>
        ) : null}
      </div>

      {anomalies.length > 0 ? (
        <div style={detailSectionStyle} data-yufan-detail-anomalies="">
          <div style={detailHeadingStyle}>异常与覆盖</div>
          {anomalies.map(item => <div key={item} style={detailMutedStyle}>{item}</div>)}
        </div>
      ) : null}

      <div style={detailSectionStyle}>
        <div style={detailHeadingStyle}>最后一次请求</div>
        {last === undefined ? (
          <div style={detailMutedStyle}>暂无已记录的请求。</div>
        ) : (
          <>
            <DetailRow label="请求" value={`第 ${formatTokens(last.step)} 步`} />
            <DetailRow label="token" value={last.usage === null ? '未报告 usage' : `${formatTokens(last.usage.totalTokens)} token`} />
            <DetailRow label="精确金额" value={lastRequestExactAmount(last, currency)} />
            {last.usage === null ? <div style={detailMutedStyle}>该请求未报告 usage，无法计算金额。</div> : null}
            {last.usage !== null && last.priceStatus !== 'priced' ? (
              last.priceReason === 'unknown-model'
                ? <div style={detailMutedStyle} data-yufan-unknown-model="">未识别模型：{last.model}，金额待配置</div>
                : <div style={detailMutedStyle}>该请求没有可用价格，金额待配置。</div>
            ) : null}
            {last.interrupted ? <div style={detailMutedStyle}>该请求已提交但被中断。</div> : null}
          </>
        )}
      </div>

      <div style={detailDisclaimerStyle}>{DETAIL_NOTE}</div>
    </div>
  )
}

function stepDetailText(step: StepView, currency: string): string {
  const parts: string[] = [
    `第 ${formatTokens(step.turn)} 轮 · 单次请求 · 第 ${formatTokens(step.step)} 步。`,
    `token：${step.usage === null ? '未报告 usage' : `${formatTokens(step.usage.totalTokens)} token`}。`,
    `精确估算金额：${step.usage !== null && step.priceStatus === 'priced' && step.amountMicros !== null ? formatMicrosAsMoney(step.amountMicros, currency) : '待配置'}。`,
  ]
  if (step.usage === null) {
    parts.push('该请求未报告 usage，无法拆分 token 构成或计算金额。')
  } else {
    const buckets = tokenBreakdown(step.usage)
    parts.push(`token 构成：未命中输入 ${formatTokens(buckets.uncached)} token；缓存读取 ${formatTokens(buckets.cacheRead)} token；缓存写入 ${formatTokens(buckets.cacheWrite)} token；输出 ${formatTokens(buckets.output)} token。`)
    if (step.priceStatus !== 'priced') {
      parts.push(step.priceReason === 'unknown-model'
        ? `未识别模型：${step.model}，金额待配置。`
        : '该请求没有可用价格，金额待配置。')
    }
  }
  if (step.interrupted) parts.push('该请求已提交但被中断。')
  parts.push('这是旧快照或缺失轮次归属时的单步回退，不代表本轮汇总。')
  parts.push(DETAIL_NOTE)
  return parts.join('\n')
}

function StepDetailCard({ step, currency }: { step: StepView; currency: string }): React.ReactElement {
  const buckets = step.usage === null ? null : tokenBreakdown(step.usage)
  const exactAmount = step.usage !== null && step.priceStatus === 'priced' && step.amountMicros !== null
    ? formatMicrosAsMoney(step.amountMicros, currency)
    : '待配置'
  return (
    <div data-yufan-detail-card="step" role="tooltip" style={detailCardStyle}>
      <div style={detailHeaderStyle}>
        <strong>鱼饭 · 单次请求</strong>
        <span style={detailMutedStyle}>第 {formatTokens(step.turn)} 轮 · 第 {formatTokens(step.step)} 步</span>
      </div>
      <div style={detailSectionStyle}>
        <DetailRow label="本次 token" value={step.usage === null ? '未报告 usage' : `${formatTokens(step.usage.totalTokens)} token`} />
        <DetailRow label="精确估算金额" value={exactAmount} />
      </div>
      <div style={detailSectionStyle}>
        <div style={detailHeadingStyle}>token 构成</div>
        {buckets === null ? (
          <div style={detailMutedStyle}>未报告 usage，无法拆分 token 构成。</div>
        ) : (
          <>
            <DetailRow label="未命中输入" value={`${formatTokens(buckets.uncached)} token`} />
            <DetailRow label="缓存读取" value={`${formatTokens(buckets.cacheRead)} token`} />
            <DetailRow label="缓存写入" value={`${formatTokens(buckets.cacheWrite)} token`} />
            <DetailRow label="输出" value={`${formatTokens(buckets.output)} token`} />
          </>
        )}
        {step.usage !== null && step.priceStatus !== 'priced' ? (
          step.priceReason === 'unknown-model'
            ? <div style={detailMutedStyle} data-yufan-unknown-model="">未识别模型：{step.model}，金额待配置</div>
            : <div style={detailMutedStyle}>该请求没有可用价格，金额待配置。</div>
        ) : null}
        {step.interrupted ? <div style={detailMutedStyle}>该请求已提交但被中断。</div> : null}
      </div>
      <div style={detailMutedStyle}>旧快照或缺失轮次归属时的单步回退，不代表本轮汇总。</div>
      <div style={detailDisclaimerStyle}>{DETAIL_NOTE}</div>
    </div>
  )
}

function BadgeWithHover({
  scope,
  turnNumber,
  visibleText,
  ariaLabel,
  descriptionText,
  detail,
  descriptionId,
}: {
  scope: 'turn' | 'step'
  turnNumber: number
  visibleText: string
  ariaLabel: string
  descriptionText: string
  detail: React.ReactElement
  descriptionId: string
}): React.ReactElement {
  return (
    <HoverCard
      inline
      fitContent
      openDelayMs={160}
      anchor={(
        <span style={badgeAnchorStyle}>
          <span
            className="yufan-badge-trigger"
            role="note"
            tabIndex={0}
            aria-label={ariaLabel}
            aria-describedby={descriptionId}
            data-yufan-badge="ready"
            data-yufan-scope={scope}
            data-yufan-turn={turnNumber}
            style={badgeStyle}
          >
            <span>{visibleText}</span>
          </span>
          <span id={descriptionId} style={srOnlyStyle}>{descriptionText}</span>
          <BadgeStyleTag />
        </span>
      )}
      content={detail}
    />
  )
}

/**
 * Shows the compact estimated amount with the short "估算" mark while the
 * exact amount, full token totals, breakdown and disclaimer live in the
 * official HoverCard. If an old or incomplete snapshot cannot provide a turn,
 * the known step is explicitly labelled "单次" and uses the same short states.
 */
export function TurnBadge({ client, sessionId, messageId }: TurnBadgeProps): React.ReactElement | null {
  const state = useYufanSession(client, sessionId ?? null)
  const rawDescriptionId = React.useId()
  const descriptionId = `yufan-badge-detail-${rawDescriptionId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (sessionId === undefined || sessionId.length === 0 || messageId === undefined || messageId.length === 0) return null

  if (state.snapshot === null) {
    const waitingText = state.phase === 'error' ? '计量快照不可用' : '计量中…'
    return (
      <>
        <span
          className="yufan-badge-trigger"
          style={badgeStyle}
          data-yufan-badge="waiting"
          aria-label={`鱼饭：${waitingText}`}
        >
          <span>{waitingText}</span>
        </span>
        <BadgeStyleTag />
      </>
    )
  }

  const session = state.snapshot.session
  const currency = state.snapshot.panel.displayCurrency
  const step = Object.prototype.hasOwnProperty.call(session.stepsByMessageId, messageId)
    ? session.stepsByMessageId[messageId]
    : undefined
  const turnMap = session.turnByMessageId
  const mapped = turnMap !== undefined && Object.prototype.hasOwnProperty.call(turnMap, messageId)
    ? turnMap[messageId]
    : undefined

  // A host-reported duplicate mapping must never silently pick the last step.
  if (mapped === null) {
    return (
      <>
        <span
          className="yufan-badge-trigger"
          style={badgeStyle}
          data-yufan-badge="ambiguous"
          title="同一 messageId 对应了多个轮次记录；已停止轮次汇总，避免重复计入。"
          aria-label="鱼饭：计量归属不明确"
        >
          <span>计量归属不明确</span>
        </span>
        <BadgeStyleTag />
      </>
    )
  }

  const turnNumber = mapped !== undefined ? mapped : step?.turn
  const turn = turnNumber === undefined ? undefined : session.turns.find(candidate => candidate.turn === turnNumber)
  if (turn !== undefined) {
    const visibleText = turnAmountShort(turn, currency)
    const detailText = turnDetailText(turn, currency)
    return (
      <BadgeWithHover
        scope="turn"
        turnNumber={turn.turn}
        visibleText={visibleText}
        ariaLabel={`鱼饭 ${visibleText}。${detailText}`}
        descriptionText={detailText}
        detail={<TurnDetailCard turn={turn} currency={currency} />}
        descriptionId={descriptionId}
      />
    )
  }

  if (step !== undefined) {
    const visibleText = step.usage === null
      ? '单次 未报告 usage'
      : step.priceStatus === 'priced' && step.amountMicros !== null
        ? `单次 ${formatMicrosAsMoneyShort(step.amountMicros, currency)} 估算`
        : '单次 待配置'
    const detailText = stepDetailText(step, currency)
    return (
      <BadgeWithHover
        scope="step"
        turnNumber={step.turn}
        visibleText={visibleText}
        ariaLabel={`鱼饭 ${visibleText}。${detailText}`}
        descriptionText={detailText}
        detail={<StepDetailCard step={step} currency={currency} />}
        descriptionId={descriptionId}
      />
    )
  }

  const missingText = state.live ? '等待 usage' : '尚未计量'
  return (
    <>
      <span
        className="yufan-badge-trigger"
        style={badgeStyle}
        data-yufan-badge="missing"
        aria-label={`鱼饭：${missingText}`}
      >
        <span>{missingText}</span>
      </span>
      <BadgeStyleTag />
    </>
  )
}
