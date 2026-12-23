/** Host entry for 鱼饭: read-only session metering, price locks, and authenticated snapshot/SSE routes. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  CostView,
  DailyLedgerSummary,
  RelatedSessionSummary,
  SessionView,
  StepView,
  TurnView,
  UsageView,
  YufanSnapshot,
} from '../client/store.js'
import {
  UsageAggregator,
  averageTokensPerSecond,
  emptyUsageMetrics,
  mergeUsageMetrics,
  type SessionUsage,
  type StepUsageRecord,
  type UsageMetrics,
} from './aggregator.js'
import { ArkReconciler, type ArkState } from './api-ark.js'
import { BalanceMonitor, type BalanceState } from './api-balance.js'
import { classifyBeijingPeak, getBeijingClock } from './calendar.js'
import { UsageCollector, emptyAuxiliaryRequestCounts, type SessionEventLike, type SessionLike } from './collector.js'
import { Config, type YufanConfig } from './config.js'
import { PriceLockStore, quoteToStored, resolveLedgerPath, type StoredStepPrice } from './ledger-store.js'
import { priceUsage } from './pricing.js'

export { Config }
export type { YufanConfig } from './config.js'
export type { SessionUsage, TurnUsage, StepUsageRecord, UsageMetrics } from './aggregator.js'
export type { NormalizedUsage, UsageTotals } from './normalizer.js'
export type { BalanceState, BalanceInfo, BalanceStatus } from './api-balance.js'
export type { ArkState, ArkTargetState, ArkTargetStatus, ArkOverallStatus, ArkTotals } from './api-ark.js'

export const name = 'yufan'
export const inject = ['sessions', 'webServer']
export const VERSION = '0.1.3'

const SNAPSHOT_ROUTE = '/yufan/api/snapshot'
const EVENTS_ROUTE = '/yufan/api/events'

interface SessionsLike {
  list(): readonly SessionLike[]
  get(sessionId: string): SessionLike | undefined
}

interface WebRouteLike {
  kind: 'exact'
  path: string
  resource?: (request: Request) => Promise<Response>
  handler?: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
}

interface WebServerLike {
  register(route: WebRouteLike): () => void
}

interface HostContext {
  sessions: SessionsLike
  webServer: WebServerLike
  on(event: 'session/event', listener: (session: SessionLike, event: SessionEventLike) => void): () => unknown
  provide(name: string, value: YufanApi): () => unknown
  effect(callback: () => void | (() => void), label?: string): () => unknown
  get?(name: string): unknown
}

interface SseClient {
  sessionId: string
  res: ServerResponse
}

export interface YufanApi {
  readonly version: string
  /** Replay child-owned history for one Session if needed, then return its aggregate. */
  ensureSession(sessionId: string): SessionUsage | undefined
  /** Read the already collected aggregate without triggering history replay. */
  getSessionUsage(sessionId: string): SessionUsage | undefined
  /** Read the persisted price decision locked for one booked step, if a lock exists. */
  getPriceLock(stepKey: string): StoredStepPrice | undefined
  /** Whether the host-local price-lock ledger loaded normally and is writable by policy. */
  isLedgerHealthy(): boolean
  /** Host-local balance snapshot; never contains the API key. */
  getBalanceState(): BalanceState
  /** Host-local official reconciliation snapshot; never contains AK/SK. */
  getArkState(): ArkState
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function usageView(metrics: UsageMetrics): UsageView {
  return {
    inputTokens: metrics.inputTokens,
    cacheReadTokens: metrics.cacheReadTokens,
    cacheWriteTokens: metrics.cacheWriteTokens,
    outputTokens: metrics.outputTokens,
    totalTokens: metrics.totalTokens,
    requestCount: metrics.requestCount,
    unreportedUsageCount: metrics.unreportedUsageCount,
    failedAttemptCount: metrics.failedAttemptCount,
    abortedAttemptCount: metrics.abortedAttemptCount,
    otherAttemptCount: metrics.otherAttemptCount,
    durationMs: metrics.durationMs,
    averageTokensPerSecond: averageTokensPerSecond(metrics),
  }
}

/** Only priced locks in the current display currency join the amount; never relabel old currency values. */
function costView(steps: readonly StepUsageRecord[], ledger: PriceLockStore, currency: string): CostView {
  let priced = 0
  let unpriced = 0
  let amount = 0n
  let cacheRead = 0n
  let cacheMissInput = 0n
  let output = 0n
  for (const step of steps) {
    if (step.usage === null) continue
    const lock = ledger.get(step.key)
    if (lock?.status === 'priced' && lock.currency === currency) {
      priced += 1
      amount += BigInt(lock.amountMicros)
      cacheRead += BigInt(lock.breakdown.cacheRead.amountMicros)
      cacheMissInput += BigInt(lock.breakdown.cacheMissInput.amountMicros)
      output += BigInt(lock.breakdown.output.amountMicros)
    } else {
      unpriced += 1
    }
  }
  const status: CostView['status'] = priced === 0 && unpriced === 0
    ? 'empty'
    : priced === 0
      ? 'unpriced'
      : unpriced === 0
        ? 'priced'
        : 'partial'
  return {
    status,
    currency,
    amountMicros: priced > 0 ? amount.toString() : null,
    cacheReadMicros: priced > 0 ? cacheRead.toString() : null,
    cacheMissInputMicros: priced > 0 ? cacheMissInput.toString() : null,
    outputMicros: priced > 0 ? output.toString() : null,
    pricedRequestCount: priced,
    unpricedRequestCount: unpriced,
  }
}

/** Same currency rules as costView, for persisted locks aggregated by Beijing date. */
function costViewFromPrices(prices: readonly StoredStepPrice[], currency: string): CostView {
  let priced = 0
  let unpriced = 0
  let amount = 0n
  let cacheRead = 0n
  let cacheMissInput = 0n
  let output = 0n
  for (const lock of prices) {
    if (lock.status === 'priced' && lock.currency === currency) {
      priced += 1
      amount += BigInt(lock.amountMicros)
      cacheRead += BigInt(lock.breakdown.cacheRead.amountMicros)
      cacheMissInput += BigInt(lock.breakdown.cacheMissInput.amountMicros)
      output += BigInt(lock.breakdown.output.amountMicros)
    } else {
      unpriced += 1
    }
  }
  const status: CostView['status'] = priced === 0 && unpriced === 0
    ? 'empty'
    : priced === 0
      ? 'unpriced'
      : unpriced === 0
        ? 'priced'
        : 'partial'
  return {
    status,
    currency,
    amountMicros: priced > 0 ? amount.toString() : null,
    cacheReadMicros: priced > 0 ? cacheRead.toString() : null,
    cacheMissInputMicros: priced > 0 ? cacheMissInput.toString() : null,
    outputMicros: priced > 0 ? output.toString() : null,
    pricedRequestCount: priced,
    unpricedRequestCount: unpriced,
  }
}

function stepView(
  step: StepUsageRecord,
  ledger: PriceLockStore,
  currency: string,
  ledgerHealthy: boolean,
): StepView {
  const base = {
    key: step.key,
    seq: step.seq,
    messageId: step.messageId,
    turn: step.turn,
    step: step.step,
    time: step.time,
    durationMs: step.durationMs,
    provider: step.provider,
    model: step.model,
    interrupted: step.interrupted,
    usage: step.usage,
  }
  const lock = ledger.get(step.key)
  if (lock?.status === 'priced' && lock.currency === currency) {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: lock.priceVersion.effectiveDate,
      priceStatus: 'priced',
      priceReason: null,
      amountMicros: lock.amountMicros,
      breakdown: {
        cacheReadMicros: lock.breakdown.cacheRead.amountMicros,
        cacheMissInputMicros: lock.breakdown.cacheMissInput.amountMicros,
        outputMicros: lock.breakdown.output.amountMicros,
      },
    }
  }
  if (lock?.status === 'unpriced') {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: null,
      priceStatus: 'unpriced',
      priceReason: lock.reason,
      amountMicros: null,
      breakdown: null,
    }
  }
  if (lock?.status === 'priced') {
    return {
      ...base,
      period: lock.period,
      beijingDate: lock.beijingDate,
      effectiveDate: null,
      priceStatus: 'unpriced',
      priceReason: 'currency-mismatch',
      amountMicros: null,
      breakdown: null,
    }
  }
  const classification = classifyBeijingPeak(step.time)
  return {
    ...base,
    period: classification?.period ?? null,
    beijingDate: classification?.beijingDate ?? null,
    effectiveDate: null,
    priceStatus: 'unpriced',
    priceReason: step.usage === null ? 'unreported-usage' : ledgerHealthy ? 'missing-lock' : 'ledger-unavailable',
    amountMicros: null,
    breakdown: null,
  }
}

/**
 * Register the Host-only collector, service, persistence, optional pollers, and
 * the two authenticated same-origin read-only Web routes.
 */
export function apply(ctx: HostContext, config: YufanConfig): void {
  const ledger = new PriceLockStore(resolveLedgerPath())
  const ark = new ArkReconciler(config)
  const collector = new UsageCollector(new UsageAggregator(), {
    onStepBooked(step) {
      try {
        // An existing lock always wins: neither config edits nor restarted replay can reprice history.
        if (ledger.get(step.key) !== undefined) return
        const quote = priceUsage({
          usage: step.usage,
          requestTimeMs: step.time,
          model: step.model,
          currency: config.displayCurrency,
          customPriceTables: config.customPriceTables,
        })
        ledger.lock(step.key, quoteToStored(quote))
      } catch {
        // Leave this step unpriced (待配置) rather than guessing a price after a bookkeeping failure.
      }
      try {
        ark.track(step)
      } catch {
        // Reconciliation is optional and must never disturb the read-only event feed.
      }
    },
  })
  collector.seed(ctx.sessions.list())

  const balance = new BalanceMonitor(config, ctx)
  const currency = config.displayCurrency

  const buildSnapshot = (sessionId: string): YufanSnapshot | null => {
    const liveSession = ctx.sessions.get(sessionId)
    if (liveSession !== undefined) collector.ingestSession(liveSession)
    const usage = collector.getSessionUsage(sessionId)
    if (liveSession === undefined && usage === undefined) return null

    const now = Date.now()
    const stepsByMessageId: Record<string, StepView> = {}
    const turnByMessageId: Record<string, number | null> = {}
    const turns: TurnView[] = []
    for (const turn of usage?.turns ?? []) {
      const views = turn.steps.map(step => stepView(step, ledger, currency, ledger.healthy))
      for (const view of views) {
        // Keep the legacy last-wins field for old readers, but record duplicate
        // ownership explicitly so an action row never silently summarizes the
        // wrong turn. Aggregator dedupe normally prevents this case.
        if (Object.prototype.hasOwnProperty.call(turnByMessageId, view.messageId)) turnByMessageId[view.messageId] = null
        else turnByMessageId[view.messageId] = turn.turn
        stepsByMessageId[view.messageId] = view
      }
      turns.push({
        turn: turn.turn,
        openedAt: turn.openedAt,
        closedAt: turn.closedAt,
        usage: usageView(turn),
        cost: costView(turn.steps, ledger, currency),
        steps: views,
      })
    }
    const allSteps = usage?.turns.flatMap(turn => turn.steps) ?? []
    const session: SessionView = {
      sessionId,
      currentTurn: usage?.currentTurn ?? null,
      updatedAt: now,
      usage: usageView(usage ?? emptyUsageMetrics()),
      cost: costView(allSteps, ledger, currency),
      turns,
      stepsByMessageId,
      turnByMessageId,
      ledgerHealthy: ledger.healthy,
    }
    const subagentIds = collector.getSubagentSessionIds(sessionId)
    let related: RelatedSessionSummary | null = null
    if (subagentIds.length > 0) {
      const members = [usage, ...subagentIds.map(id => collector.getSessionUsage(id))]
        .filter((item): item is SessionUsage => item !== undefined)
      const memberSteps = members.flatMap(item => item.turns.flatMap(turn => turn.steps))
      related = {
        subagentCount: subagentIds.length,
        usage: usageView(mergeUsageMetrics(members)),
        cost: costView(memberSteps, ledger, currency),
      }
    }

    const todayDate = getBeijingClock(now)?.beijingDate ?? null
    let today: DailyLedgerSummary | null = null
    if (todayDate !== null) {
      const locks = ledger.entriesForDate(todayDate)
      const sessionIds = new Set<string>()
      for (const [key] of locks) {
        const marker = key.lastIndexOf(':assistant:')
        if (marker > 0) sessionIds.add(key.slice(0, marker))
      }
      today = {
        beijingDate: todayDate,
        currency,
        cost: costViewFromPrices(locks.map(([, lock]) => lock), currency),
        requestCount: locks.length,
        sessionCount: sessionIds.size,
      }
    }
    const auxiliary = {
      session: collector.getAuxiliaryCounts(sessionId),
      today: todayDate === null
        ? emptyAuxiliaryRequestCounts()
        : collector.getAuxiliaryCountsForDate(todayDate),
    }

    return {
      schemaVersion: 1,
      generatedAt: now,
      sessionId,
      panel: {
        displayCurrency: currency,
        panelPosition: config.panelPosition,
        collapsed: config.collapsed,
      },
      session,
      related,
      today,
      auxiliary,
      balance: balance.getState(),
      ark: ark.getState(),
    }
  }

  const sseClients = new Set<SseClient>()
  let broadcastScheduled = false

  const writeSnapshot = (res: ServerResponse, snapshot: YufanSnapshot): boolean => {
    try {
      res.write(`data: ${JSON.stringify(snapshot)}\n\n`)
      return true
    } catch {
      return false
    }
  }

  const broadcast = (): void => {
    if (sseClients.size === 0) return
    const bySession = new Map<string, YufanSnapshot | null>()
    for (const client of [...sseClients]) {
      if (!bySession.has(client.sessionId)) bySession.set(client.sessionId, buildSnapshot(client.sessionId))
      const snapshot = bySession.get(client.sessionId)
      if (snapshot === null || snapshot === undefined) continue
      if (!writeSnapshot(client.res, snapshot)) {
        sseClients.delete(client)
        try { client.res.end() } catch { /* already gone */ }
      }
    }
  }

  const scheduleBroadcast = (): void => {
    if (sseClients.size === 0 || broadcastScheduled) return
    broadcastScheduled = true
    queueMicrotask(() => {
      broadcastScheduled = false
      broadcast()
    })
  }

  ctx.on('session/event', (session, event) => {
    collector.handleEvent(session, event)
    scheduleBroadcast()
  })

  const unsubscribeBalance = balance.subscribe(scheduleBroadcast)
  const unsubscribeArk = ark.subscribe(scheduleBroadcast)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SNAPSHOT_ROUTE,
    resource: async (request: Request): Promise<Response> => {
      const sessionId = new URL(request.url).searchParams.get('sessionId')?.trim() ?? ''
      if (sessionId.length === 0) return jsonResponse({ error: 'missing-session-id' }, 400)
      const snapshot = buildSnapshot(sessionId)
      if (snapshot === null) return jsonResponse({ error: 'session-not-found' }, 404)
      return jsonResponse(snapshot)
    },
  }), 'yufan: snapshot route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: EVENTS_ROUTE,
    handler: (request: IncomingMessage, response: ServerResponse): void => {
      const sessionId = new URL(request.url ?? '/', 'http://localhost').searchParams.get('sessionId')?.trim() ?? ''
      if (sessionId.length === 0) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('missing sessionId')
        return
      }
      const snapshot = buildSnapshot(sessionId)
      if (snapshot === null) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('session-not-found')
        return
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      response.flushHeaders()
      response.write(': connected\n\n')
      const client: SseClient = { sessionId, res: response }
      sseClients.add(client)
      let closed = false
      const cleanup = (): void => {
        if (closed) return
        closed = true
        sseClients.delete(client)
        try { response.end() } catch { /* already closed */ }
      }
      request.on('close', cleanup)
      response.on('close', cleanup)
      response.on('error', cleanup)
      if (!writeSnapshot(response, snapshot)) cleanup()
    },
  }), 'yufan: snapshot SSE route')

  ctx.effect(() => () => {
    unsubscribeBalance()
    unsubscribeArk()
    balance.dispose()
    ark.dispose()
    for (const client of [...sseClients]) {
      sseClients.delete(client)
      try { client.res.end() } catch { /* already closed */ }
    }
  }, 'yufan: background read-only services and SSE clients')

  void balance.start()

  const api: YufanApi = {
    version: VERSION,
    ensureSession(sessionId) {
      const session = ctx.sessions.get(sessionId)
      if (session !== undefined) collector.ingestSession(session)
      return collector.getSessionUsage(sessionId)
    },
    getSessionUsage(sessionId) {
      return collector.getSessionUsage(sessionId)
    },
    getPriceLock(stepKey) {
      return ledger.get(stepKey)
    },
    isLedgerHealthy() {
      return ledger.healthy
    },
    getBalanceState() {
      return balance.getState()
    },
    getArkState() {
      return ark.getState()
    },
  }
  ctx.provide('yufan', api)
}
