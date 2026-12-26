/**
 * Browser-side read-only snapshot client for 鱼饭.
 * It only issues same-origin authenticated GET/EventSource requests to the
 * host routes under /yufan/api; no secrets or Harness Client packages exist here.
 */

import * as React from 'react'
import type { NormalizedUsage } from '../src/normalizer.js'

export const SNAPSHOT_SCHEMA_VERSION = 1 as const
export const ESTIMATE_LABEL = '估算，以官方账单为准'

export interface UsageView {
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  totalTokens: number
  requestCount: number
  unreportedUsageCount: number
  failedAttemptCount: number
  abortedAttemptCount: number
  otherAttemptCount: number
  durationMs: number
  averageTokensPerSecond: number | null
}

export type CostStatus = 'priced' | 'partial' | 'unpriced' | 'empty'

export interface CostView {
  status: CostStatus
  currency: string
  /** Sum of priced locks only; null when nothing is priced or no usage exists. */
  amountMicros: string | null
  cacheReadMicros: string | null
  cacheMissInputMicros: string | null
  outputMicros: string | null
  pricedRequestCount: number
  unpricedRequestCount: number
}

export interface StepPriceBreakdown {
  cacheReadMicros: string | null
  cacheMissInputMicros: string | null
  outputMicros: string | null
}

export interface StepView {
  key: string
  seq: number
  messageId: string
  turn: number
  step: number
  time: number
  durationMs: number | null
  provider: string
  model: string
  interrupted: boolean
  usage: NormalizedUsage | null
  period: 'peak' | 'offPeak' | null
  beijingDate: string | null
  effectiveDate: string | null
  priceStatus: 'priced' | 'unpriced'
  priceReason: string | null
  amountMicros: string | null
  breakdown: StepPriceBreakdown | null
}

export interface TurnView {
  turn: number
  openedAt: number | null
  closedAt: number | null
  usage: UsageView
  cost: CostView
  steps: StepView[]
}

export interface SessionView {
  sessionId: string
  currentTurn: number | null
  updatedAt: number
  usage: UsageView
  cost: CostView
  /** Chronological turn order; presentational components reverse for detail lists. */
  turns: TurnView[]
  stepsByMessageId: Record<string, StepView>
  /**
   * Host-derived message → turn number mapping for action rows. Optional for
   * snapshots cached before this field existed. `null` means a duplicate
   * messageId mapped to conflicting turns and must not be summarized.
   */
  turnByMessageId?: Record<string, number | null>
  ledgerHealthy: boolean
}

export interface PublicPanelConfig {
  displayCurrency: string
  panelPosition: string
  collapsed: boolean
}

/** DSH auxiliary model calls that are logged without a response usage record. */
export interface AuxiliaryRequestCounts {
  searchLlmRequests: number
  titleLlmRequests: number
}

/** Current Session plus every descendant subagent Session known to this plugin instance. */
export interface RelatedSessionSummary {
  subagentCount: number
  usage: UsageView
  cost: CostView
}

/** Local estimates for all price-lock records on one Beijing calendar day. */
export interface DailyLedgerSummary {
  beijingDate: string
  currency: string
  cost: CostView
  requestCount: number
  sessionCount: number
}

export interface YufanSnapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION
  generatedAt: number
  sessionId: string
  panel: PublicPanelConfig
  session: SessionView
  /** Added after 0.1.3; optional so older cached fixtures and older hosts remain readable. */
  related?: RelatedSessionSummary | null
  today?: DailyLedgerSummary | null
  auxiliary?: {
    session: AuxiliaryRequestCounts
    today: AuxiliaryRequestCounts
  } | null
}

export type ClientPhase = 'idle' | 'loading' | 'ready' | 'error'

export interface YufanClientState {
  phase: ClientPhase
  snapshot: YufanSnapshot | null
  live: boolean
  error: string | null
}

export interface YufanClientOptions {
  /** Defaults to the host plugin's same-origin route prefix. */
  basePath?: string
  fetchImpl?: typeof fetch
  EventSourceImpl?: typeof EventSource
  /** Delay before the first snapshot SSE reconnect attempt. Defaults to 1000 ms. */
  reconnectBaseMs?: number
  /** Maximum exponential reconnect delay. Defaults to 30000 ms. */
  reconnectMaxDelayMs?: number
  /** Maximum automatic reconnect attempts before reporting an exhausted state. Defaults to 6. */
  maxReconnectAttempts?: number
}

interface Channel {
  state: YufanClientState
  listeners: Set<() => void>
  eventSource: EventSource | null
  controller: AbortController | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempts: number
}

const IDLE_STATE: YufanClientState = { phase: 'idle', snapshot: null, live: false, error: null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isYufanSnapshotFor(value: unknown, sessionId: string): value is YufanSnapshot {
  if (!isRecord(value) || value.schemaVersion !== SNAPSHOT_SCHEMA_VERSION || value.sessionId !== sessionId) return false
  if (!isRecord(value.panel)) return false
  if (!isRecord(value.session) || value.session.sessionId !== sessionId) return false
  const session = value.session
  return isRecord(session.usage)
    && isRecord(session.cost)
    && Array.isArray(session.turns)
    && isRecord(session.stepsByMessageId)
    && (session.turnByMessageId === undefined || isRecord(session.turnByMessageId))
}

/**
 * One shared snapshot client per plugin activation. Channels are ref-counted:
 * the panel and all turn badges for the same active Session share one GET and
 * one EventSource; closing the last subscriber cleans both up.
 */
export class YufanClient {
  private readonly basePath: string
  private readonly fetchImpl: typeof fetch
  private readonly EventSourceImpl: typeof EventSource | undefined
  private readonly reconnectBaseMs: number
  private readonly reconnectMaxDelayMs: number
  private readonly maxReconnectAttempts: number
  private readonly channels = new Map<string, Channel>()

  constructor(options: YufanClientOptions = {}) {
    this.basePath = (options.basePath ?? '/yufan/api').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.EventSourceImpl = options.EventSourceImpl ?? (typeof EventSource === 'undefined' ? undefined : EventSource)
    this.reconnectBaseMs = typeof options.reconnectBaseMs === 'number'
      && Number.isFinite(options.reconnectBaseMs) && options.reconnectBaseMs > 0
      ? options.reconnectBaseMs
      : 1000
    this.reconnectMaxDelayMs = typeof options.reconnectMaxDelayMs === 'number'
      && Number.isFinite(options.reconnectMaxDelayMs) && options.reconnectMaxDelayMs > 0
      ? options.reconnectMaxDelayMs
      : 30000
    this.maxReconnectAttempts = typeof options.maxReconnectAttempts === 'number'
      && Number.isFinite(options.maxReconnectAttempts) && options.maxReconnectAttempts >= 0
      ? Math.floor(options.maxReconnectAttempts)
      : 6
  }

  getSnapshot(sessionId: string): YufanClientState {
    return this.channels.get(sessionId)?.state ?? IDLE_STATE
  }

  subscribe(sessionId: string, listener: () => void): () => void {
    let channel = this.channels.get(sessionId)
    if (channel === undefined) {
      channel = {
        state: { phase: 'idle', snapshot: null, live: false, error: null },
        listeners: new Set(),
        eventSource: null,
        controller: null,
        reconnectTimer: null,
        reconnectAttempts: 0,
      }
      this.channels.set(sessionId, channel)
    }
    channel.listeners.add(listener)
    if (channel.listeners.size === 1) this.startChannel(sessionId, channel)
    let active = true
    return () => {
      if (!active) return
      active = false
      const current = this.channels.get(sessionId)
      if (current !== channel) return
      current.listeners.delete(listener)
      if (current.listeners.size === 0) this.stopChannel(sessionId, current)
    }
  }

  dispose(): void {
    for (const [sessionId, channel] of [...this.channels]) this.stopChannel(sessionId, channel)
  }

  private emit(channel: Channel): void {
    for (const listener of [...channel.listeners]) {
      try {
        listener()
      } catch {
        // One component listener must not prevent other badges from updating.
      }
    }
  }

  private update(sessionId: string, channel: Channel, patch: Partial<YufanClientState>): void {
    if (this.channels.get(sessionId) !== channel) return
    channel.state = { ...channel.state, ...patch }
    this.emit(channel)
  }

  private startChannel(sessionId: string, channel: Channel): void {
    this.update(sessionId, channel, { phase: channel.state.snapshot === null ? 'loading' : channel.state.phase })
    void this.refresh(sessionId, channel)
    this.connectEvents(sessionId, channel)
  }

  private stopChannel(sessionId: string, channel: Channel): void {
    this.channels.delete(sessionId)
    channel.listeners.clear()
    if (channel.reconnectTimer !== null) {
      clearTimeout(channel.reconnectTimer)
      channel.reconnectTimer = null
    }
    channel.controller?.abort()
    channel.controller = null
    if (channel.eventSource !== null) {
      channel.eventSource.onopen = null
      channel.eventSource.onmessage = null
      channel.eventSource.onerror = null
      channel.eventSource.close()
      channel.eventSource = null
    }
  }

  private query(sessionId: string): string {
    return `sessionId=${encodeURIComponent(sessionId)}`
  }

  private async refresh(sessionId: string, channel: Channel): Promise<void> {
    const controller = new AbortController()
    const previous = channel.controller
    channel.controller = controller
    if (previous !== null && previous !== controller) previous.abort()
    try {
      const response = await this.fetchImpl(`${this.basePath}/snapshot?${this.query(sessionId)}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      let raw: unknown
      try {
        raw = await response.json()
      } catch {
        throw new Error('invalid-snapshot')
      }
      if (!isYufanSnapshotFor(raw, sessionId)) throw new Error('invalid-snapshot')
      // A reconnect refresh can race an SSE message. Never let an older full
      // snapshot overwrite a newer live payload.
      if (channel.state.snapshot !== null && raw.generatedAt < channel.state.snapshot.generatedAt) return
      const realtimeError = channel.state.error === 'realtime-disconnected'
        || channel.state.error === 'realtime-unavailable'
        ? channel.state.error
        : null
      this.update(sessionId, channel, { phase: 'ready', snapshot: raw, error: realtimeError })
    } catch (error) {
      if (controller.signal.aborted) return
      const current = this.channels.get(sessionId)
      if (current !== channel) return
      const failed = error instanceof Error && error.message === 'invalid-snapshot'
        ? 'invalid-snapshot'
        : error instanceof Error && error.message.startsWith('HTTP ')
          ? 'snapshot-unavailable'
          : 'snapshot-failed'
      const realtimeError = channel.state.error === 'realtime-disconnected'
        || channel.state.error === 'realtime-unavailable'
        ? channel.state.error
        : null
      this.update(sessionId, channel, {
        phase: channel.state.snapshot === null ? 'error' : 'ready',
        error: realtimeError ?? failed,
      })
    }
  }

  private connectEvents(sessionId: string, channel: Channel): void {
    const EventSourceImpl = this.EventSourceImpl
    if (EventSourceImpl === undefined) return
    let source: EventSource
    try {
      source = new EventSourceImpl(`${this.basePath}/events?${this.query(sessionId)}`, { withCredentials: true })
    } catch {
      this.scheduleReconnect(sessionId, channel)
      return
    }
    channel.eventSource = source
    source.onopen = () => {
      if (channel.eventSource !== source) return
      channel.reconnectAttempts = 0
      this.update(sessionId, channel, { live: true, error: null })
      // Every successful (re)connect refreshes the complete snapshot before
      // relying on incremental SSE frames again.
      void this.refresh(sessionId, channel)
    }
    source.onmessage = (event) => {
      if (channel.eventSource !== source) return
      let raw: unknown
      try {
        raw = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (!isYufanSnapshotFor(raw, sessionId)) return
      this.update(sessionId, channel, { phase: 'ready', snapshot: raw, live: true, error: null })
    }
    source.onerror = () => {
      if (channel.eventSource !== source) return
      try {
        source.close()
      } catch {
        // The browser may already have torn down the failed source.
      }
      channel.eventSource = null
      this.scheduleReconnect(sessionId, channel)
    }
  }

  /**
   * Retry the SSE connection with bounded exponential backoff. Every attempt
   * also refreshes the full snapshot; onopen resets the counter and refreshes
   * again after recovery. Once the attempt budget is spent the state is
   * explicitly "realtime-unavailable" instead of retrying forever.
   */
  private scheduleReconnect(sessionId: string, channel: Channel): void {
    if (this.channels.get(sessionId) !== channel || channel.reconnectTimer !== null) return
    if (channel.reconnectAttempts >= this.maxReconnectAttempts) {
      this.update(sessionId, channel, { live: false, error: 'realtime-unavailable' })
      return
    }
    channel.reconnectAttempts += 1
    const delay = Math.min(
      this.reconnectBaseMs * 2 ** (channel.reconnectAttempts - 1),
      this.reconnectMaxDelayMs,
    )
    this.update(sessionId, channel, { live: false, error: 'realtime-disconnected' })
    channel.reconnectTimer = setTimeout(() => {
      channel.reconnectTimer = null
      if (this.channels.get(sessionId) !== channel) return
      void this.refresh(sessionId, channel)
      this.connectEvents(sessionId, channel)
    }, delay)
  }
}

/** Subscribe a component to one Session channel through React's external-store hook. */
export function useYufanSession(client: YufanClient, sessionId: string | null | undefined): YufanClientState {
  const subscribe = React.useCallback((onStoreChange: () => void) => {
    return sessionId === null || sessionId === undefined || sessionId.length === 0
      ? () => {}
      : client.subscribe(sessionId, onStoreChange)
  }, [client, sessionId])
  const getSnapshot = React.useCallback(() => {
    return sessionId === null || sessionId === undefined || sessionId.length === 0
      ? IDLE_STATE
      : client.getSnapshot(sessionId)
  }, [client, sessionId])
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** Format an integer token count without inventing precision. */
export function formatTokens(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('zh-CN').format(value)
}

/** Format the cache-read share of input tokens; invalid inputs yield null. */
export function formatCacheHitRate(
  cacheReadTokens: number | null | undefined,
  inputTokens: number | null | undefined,
): string | null {
  if (typeof cacheReadTokens !== 'number' || !Number.isFinite(cacheReadTokens) || cacheReadTokens < 0) return null
  if (typeof inputTokens !== 'number' || !Number.isFinite(inputTokens) || inputTokens <= 0) return null
  return (cacheReadTokens / inputTokens * 100).toFixed(1) + '%'
}

/**
 * Convert integer micro-yuan string to display money using BigInt only.
 * Invalid or missing micros returns "待配置"; no currency conversion happens.
 */
export function formatMicrosAsMoney(micros: string | null | undefined, currency: string): string {
  if (typeof micros !== 'string' || !/^(?:0|[1-9]\d*)$/.test(micros)) return '待配置'
  const amount = BigInt(micros)
  const whole = amount / 1_000_000n
  let fraction = (amount % 1_000_000n).toString().padStart(6, '0')
  fraction = fraction.replace(/0+$/, '')
  if (fraction.length < 2) fraction = fraction.padEnd(2, '0')
  const code = currency.toUpperCase()
  const prefix = code === 'CNY' ? '¥' : code === 'USD' ? '$' : `${code} `
  return `${prefix}${whole.toString()}.${fraction}`
}

/**
 * Fixed four-decimal display for right-sidebar amounts only; the full-precision
 * value stays available via the hover title. Uses BigInt integer arithmetic.
 */
export function formatMicrosAsMoneyFixed(
  micros: string | null | undefined,
  currency: string,
): string {
  if (typeof micros !== 'string' || !/^(?:0|[1-9]\d*)$/.test(micros)) return '待配置'
  const amount = BigInt(micros)
  // 100 micros = 0.0001 元；加 50n 后整除，实现四舍五入到 4 位小数。
  const units = (amount + 50n) / 100n
  const whole = units / 10000n
  const fraction = (units % 10000n).toString().padStart(4, '0')
  const code = currency.toUpperCase()
  const prefix = code === 'CNY' ? '¥' : code === 'USD' ? '$' : `${code} `
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (amount > 0n && units === 0n) return `<${prefix}0.0001`
  return `${prefix}${wholeText}.${fraction}`
}

/**
 * Compact display-only token formatting for action-row badges.
 * Values >= 10,000 use 万 with two decimals, rounded half-up using integer
 * hundredths of 万 (100 tokens = 0.01万); smaller values keep exact digits.
 * Returns the number without a trailing unit so callers can append " token".
 */
export function formatTokensInWan(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value < 10000) return formatTokens(value)
  if (!Number.isSafeInteger(value)) return formatTokens(value)
  const hundredthsOfWan = Math.floor((value + 50) / 100)
  const whole = Math.floor(hundredthsOfWan / 100)
  const fraction = String(hundredthsOfWan % 100).padStart(2, '0')
  return `${new Intl.NumberFormat('zh-CN').format(whole)}.${fraction}万`
}

/**
 * Compact two-decimal money formatting from integer micros, using BigInt
 * half-up to the nearest cent. Positive amounts that round to zero cents
 * display "<¥0.01" (or the matching currency prefix); nothing is rounded
 * away silently. Exact six-decimal `formatMicrosAsMoney` stays available
 * for the hover details.
 */
export function formatMicrosAsMoneyShort(micros: string | null | undefined, currency: string): string {
  if (typeof micros !== 'string' || !/^(?:0|[1-9]\d*)$/.test(micros)) return '待配置'
  const amount = BigInt(micros)
  const cents = (amount + 5000n) / 10000n
  const code = currency.toUpperCase()
  const prefix = code === 'CNY' ? '¥' : code === 'USD' ? '$' : `${code} `
  if (amount > 0n && cents === 0n) return `<${prefix}0.01`
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const fraction = (cents % 100n).toString().padStart(2, '0')
  return `${prefix}${whole}.${fraction}`
}

export function formatTokensPerSecond(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—'
  return value.toFixed(1)
}
