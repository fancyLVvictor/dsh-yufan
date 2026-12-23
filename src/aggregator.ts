/**
 * Pure in-memory usage aggregation: step → turn → session.
 * Every level owns the same four normalized token buckets and total tokens.
 */

import type { NormalizedUsage, UsageTotals } from './normalizer.js'

export interface UsageMetrics extends UsageTotals {
  /** Committed assistant/message records, including interrupted ones and ones without usage. */
  requestCount: number
  /** Committed assistant/message records whose nullable native usage was absent or malformed. */
  unreportedUsageCount: number
  failedAttemptCount: number
  abortedAttemptCount: number
  otherAttemptCount: number
  /** Summed wall time of usage-bearing, positively timed successful steps. */
  durationMs: number
  /** Output tokens belonging to the same steps that contributed to durationMs. */
  timedOutputTokens: number
}

export type AttemptOutcome = 'error' | 'aborted' | 'other'

export interface StepUsageInput {
  /** Stable host dedupe key, such as `${sessionId}:${seq}`. */
  key: string
  seq: number
  messageId: string
  turn: number
  step: number
  /** Event timestamp in epoch milliseconds; this is the request occurrence time. */
  time: number
  provider: string
  model: string
  /** Null means the event committed without usable usage; never coerce that to reported zero. */
  usage: NormalizedUsage | null
  /** Step start to successful message settlement, in milliseconds, when both timestamps were observed. */
  durationMs: number | null
  interrupted: boolean
  /** Present only when a real provider identifier was recorded. */
  requestId: string | null
}

export interface StepUsageRecord extends StepUsageInput {
  sessionId: string
}

export interface TurnUsage extends UsageMetrics {
  turn: number
  openedAt: number | null
  closedAt: number | null
  steps: StepUsageRecord[]
}

export interface SessionUsage extends UsageMetrics {
  sessionId: string
  /** Latest turn observed for this session; null before any turn/step/attempt event. */
  currentTurn: number | null
  turns: TurnUsage[]
}

export interface AttemptInput {
  turn: number
  step: number
  time: number
  outcome: AttemptOutcome
}

export interface BookResult {
  added: boolean
  duplicate?: 'key' | 'message'
  state: SessionUsage
}

export function emptyUsageMetrics(): UsageMetrics {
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
    timedOutputTokens: 0,
  }
}

/** Merge already-booked session metrics (for example a parent and its subagents) without changing any source state. */
export function mergeUsageMetrics(metricsList: readonly UsageMetrics[]): UsageMetrics {
  const merged = emptyUsageMetrics()
  for (const metrics of metricsList) {
    merged.inputTokens += metrics.inputTokens
    merged.cacheReadTokens += metrics.cacheReadTokens
    merged.cacheWriteTokens += metrics.cacheWriteTokens
    merged.outputTokens += metrics.outputTokens
    merged.totalTokens += metrics.totalTokens
    merged.requestCount += metrics.requestCount
    merged.unreportedUsageCount += metrics.unreportedUsageCount
    merged.failedAttemptCount += metrics.failedAttemptCount
    merged.abortedAttemptCount += metrics.abortedAttemptCount
    merged.otherAttemptCount += metrics.otherAttemptCount
    merged.durationMs += metrics.durationMs
    merged.timedOutputTokens += metrics.timedOutputTokens
  }
  return merged
}

/** Accumulate one committed assistant/message into a metrics object. */
function accumulate(metrics: UsageMetrics, usage: NormalizedUsage | null, durationMs: number | null): void {
  metrics.requestCount += 1
  if (usage === null) {
    metrics.unreportedUsageCount += 1
    return
  }

  metrics.inputTokens += usage.inputTokens
  metrics.cacheReadTokens += usage.cacheReadTokens
  metrics.cacheWriteTokens += usage.cacheWriteTokens
  metrics.outputTokens += usage.outputTokens
  metrics.totalTokens += usage.totalTokens

  if (durationMs !== null && Number.isFinite(durationMs) && durationMs > 0) {
    metrics.durationMs += Math.round(durationMs)
    metrics.timedOutputTokens += usage.outputTokens
  }
}

export function attemptTotal(metrics: UsageMetrics): number {
  return metrics.requestCount + metrics.failedAttemptCount + metrics.abortedAttemptCount + metrics.otherAttemptCount
}

/** Aggregate tok/s over steps that have both a positive duration and reported usage. */
export function averageTokensPerSecond(metrics: UsageMetrics): number | null {
  if (metrics.durationMs <= 0) return null
  return metrics.timedOutputTokens / (metrics.durationMs / 1000)
}

/**
 * Host-owned fold. It never removes or rewrites a booked step. Duplicate event
 * keys or duplicate message ids are refused before any metric is changed.
 */
export class UsageAggregator {
  private readonly sessions = new Map<string, SessionUsage>()
  private readonly seenStepKeys = new Set<string>()
  private readonly seenMessageIds = new Map<string, Set<string>>()

  getSession(sessionId: string): SessionUsage | undefined {
    return this.sessions.get(sessionId)
  }

  listSessions(): SessionUsage[] {
    return [...this.sessions.values()]
  }

  getTurn(sessionId: string, turn: number): TurnUsage | undefined {
    return this.sessions.get(sessionId)?.turns.find(item => item.turn === turn)
  }

  recordTurnStart(sessionId: string, turn: number, time: number): SessionUsage {
    const session = this.ensureSession(sessionId)
    const item = this.ensureTurn(session, turn, time)
    session.currentTurn = session.currentTurn === null ? turn : Math.max(session.currentTurn, turn)
    item.openedAt = item.openedAt === null ? time : Math.min(item.openedAt, time)
    if (item.closedAt !== null && item.closedAt < time) item.closedAt = null
    return session
  }

  recordTurnEnd(sessionId: string, turn: number, time: number): SessionUsage {
    const session = this.ensureSession(sessionId)
    const item = this.ensureTurn(session, turn, time)
    if (item.openedAt === null || time < item.openedAt) item.openedAt = time
    item.closedAt = time
    return session
  }

  /**
   * Record a failed, retried, cancelled, or otherwise message-less attempt.
   * It contributes zero token buckets and does not increment requestCount.
   */
  recordAttempt(sessionId: string, input: AttemptInput): SessionUsage {
    const session = this.ensureSession(sessionId)
    const item = this.ensureTurn(session, input.turn, input.time)
    session.currentTurn = session.currentTurn === null ? input.turn : Math.max(session.currentTurn, input.turn)
    const field = input.outcome === 'error'
      ? 'failedAttemptCount'
      : input.outcome === 'aborted'
        ? 'abortedAttemptCount'
        : 'otherAttemptCount'
    session[field] += 1
    item[field] += 1
    return session
  }

  /**
   * Book one committed assistant/message exactly once. A null usage still
   * increments requestCount/unreportedUsageCount, but contributes no tokens.
   */
  bookStep(sessionId: string, input: StepUsageInput): BookResult {
    const session = this.ensureSession(sessionId)
    if (this.seenStepKeys.has(input.key)) return { added: false, duplicate: 'key', state: session }
    const ids = this.seenMessageIds.get(sessionId) ?? new Set<string>()
    if (ids.has(input.messageId)) return { added: false, duplicate: 'message', state: session }

    const turn = this.ensureTurn(session, input.turn, input.time)
    if (session.currentTurn === null || input.turn > session.currentTurn) session.currentTurn = input.turn

    const durationMs = input.durationMs !== null && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? input.durationMs
      : null
    const record: StepUsageRecord = {
      ...input,
      sessionId,
      usage: input.usage === null ? null : { ...input.usage },
      durationMs,
    }
    accumulate(session, record.usage, record.durationMs)
    accumulate(turn, record.usage, record.durationMs)
    turn.steps.push(record)
    this.seenStepKeys.add(input.key)
    ids.add(input.messageId)
    this.seenMessageIds.set(sessionId, ids)
    return { added: true, state: session }
  }

  private ensureSession(sessionId: string): SessionUsage {
    let session = this.sessions.get(sessionId)
    if (session === undefined) {
      session = { ...emptyUsageMetrics(), sessionId, currentTurn: null, turns: [] }
      this.sessions.set(sessionId, session)
    }
    return session
  }

  private ensureTurn(session: SessionUsage, turn: number, time: number): TurnUsage {
    let item = session.turns.find(candidate => candidate.turn === turn)
    if (item === undefined) {
      item = {
        ...emptyUsageMetrics(),
        turn,
        openedAt: Number.isFinite(time) ? time : null,
        closedAt: null,
        steps: [],
      }
      session.turns.push(item)
    }
    return item
  }
}
