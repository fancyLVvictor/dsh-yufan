/**
 * Read-only fold from committed SessionEvents into normalized UsageAggregator state.
 *
 * Only event facts are inspected. This module never mutates a Session, never
 * appends events and never registers an interceptor. Inherited fork seeds are
 * excluded through Session.isOwnSeq / inheritedEventCount and the inherited
 * session/end-seed marker. Event sequence dedupe makes replay + live callbacks
 * safe across a batch publication.
 */

import {
  UsageAggregator,
  type AttemptOutcome,
  type SessionUsage,
  type StepUsageRecord,
} from './aggregator.js'
import { normalizeUsage } from './normalizer.js'

export interface SessionEventLike {
  type: string
  seq: number
  time: number
  data?: unknown
}

export interface SessionLike {
  readonly id: string
  readonly inheritedEventCount?: number
  isOwnSeq?: (seq: number) => boolean
  snapshotEvents?: () => readonly SessionEventLike[]
}

export interface CollectorOptions {
  /** Called synchronously after a new assistant/message commits to the aggregate (never for duplicates). */
  onStepBooked?: (step: StepUsageRecord) => void
}

interface CollectionState {
  maxAppliedSeq: number
  readonly stepStarts: Map<string, number>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function readTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function stepKey(turn: number, step: number): string {
  return `${turn}:${step}`
}

/**
 * Read the terminal finish chunk from an assistant/attempt stream.
 * A missing or unrecognized terminal reason is reported as "other", never as success.
 */
export function attemptOutcomeFromStream(stream: unknown): AttemptOutcome {
  if (!Array.isArray(stream)) return 'other'
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (!isRecord(record) || record.type !== 'chunk' || !isRecord(record.chunk)) continue
    if (record.chunk.type !== 'finish' || !isRecord(record.chunk.reason)) continue
    const kind = record.chunk.reason.kind
    if (kind === 'error') return 'error'
    if (kind === 'aborted') return 'aborted'
    return 'other'
  }
  return 'other'
}

export class UsageCollector {
  private readonly states = new Map<string, CollectionState>()

  constructor(
    readonly aggregator: UsageAggregator = new UsageAggregator(),
    private readonly options: CollectorOptions = {},
  ) {}

  /** Replay the child-owned durable history of every currently live Session once. */
  seed(sessions: readonly SessionLike[]): void {
    for (const session of sessions) this.ingestSession(session)
  }

  getSessionUsage(sessionId: string): SessionUsage | undefined {
    return this.aggregator.getSession(sessionId)
  }

  /**
   * Rebuild one Session's own history from its durable snapshot if not seen yet.
   * Safe to call from a read path or the first live event for that Session.
   */
  ingestSession(session: SessionLike): void {
    const id = String(session.id)
    if (this.states.has(id)) return

    const state: CollectionState = { maxAppliedSeq: -1, stepStarts: new Map() }
    this.states.set(id, state)
    try {
      const snapshot = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      for (const event of snapshot) {
        if (!this.isOwnEvent(session, event)) continue
        this.applyEvent(session, state, event)
        if (event.seq > state.maxAppliedSeq) state.maxAppliedSeq = event.seq
      }
    } catch (error) {
      this.states.delete(id)
      throw error
    }
  }

  /** Handle one post-commit Cordis session/event callback. */
  handleEvent(session: SessionLike, event: SessionEventLike): void {
    const id = String(session.id)
    if (!this.states.has(id)) this.ingestSession(session)
    const state = this.states.get(id)
    if (state === undefined) return
    if (!this.isOwnEvent(session, event)) return
    if (event.seq <= state.maxAppliedSeq) return
    this.applyEvent(session, state, event)
    if (event.seq > state.maxAppliedSeq) state.maxAppliedSeq = event.seq
  }

  /** Fork-inherited prefix never contributes to this plugin's ledger. */
  private isOwnEvent(session: SessionLike, event: SessionEventLike): boolean {
    if (typeof session.isOwnSeq === 'function') return session.isOwnSeq(event.seq)
    const inherited = typeof session.inheritedEventCount === 'number' ? session.inheritedEventCount : 0
    return event.seq >= inherited
  }

  private applyEvent(session: SessionLike, state: CollectionState, event: SessionEventLike): void {
    if (typeof event.type !== 'string' || !Number.isFinite(event.time)) return
    const id = String(session.id)
    const data = isRecord(event.data) ? event.data : null

    switch (event.type) {
      case 'session/end-seed':
        if (data?.inherited === true) state.stepStarts.clear()
        return
      case 'turn/start': {
        const turn = data === null ? null : readIndex(data.turn)
        if (turn !== null) this.aggregator.recordTurnStart(id, turn, event.time)
        return
      }
      case 'turn/end': {
        const turn = data === null ? null : readIndex(data.turn)
        if (turn === null) return
        this.aggregator.recordTurnEnd(id, turn, event.time)
        const prefix = `${turn}:`
        for (const key of state.stepStarts.keys()) {
          if (key.startsWith(prefix)) state.stepStarts.delete(key)
        }
        return
      }
      case 'step/start': {
        const turn = data === null ? null : readIndex(data.turn)
        const step = data === null ? null : readIndex(data.step)
        if (turn !== null && step !== null) state.stepStarts.set(stepKey(turn, step), event.time)
        return
      }
      case 'step/end': {
        const turn = data === null ? null : readIndex(data.turn)
        const step = data === null ? null : readIndex(data.step)
        if (turn !== null && step !== null) state.stepStarts.delete(stepKey(turn, step))
        return
      }
      case 'assistant/message':
        this.bookAssistantMessage(session, state, event, data)
        return
      case 'assistant/attempt': {
        if (data === null) return
        const turn = readIndex(data.turn)
        const step = readIndex(data.step)
        if (turn === null || step === null) return
        this.aggregator.recordAttempt(id, {
          turn,
          step,
          time: event.time,
          outcome: attemptOutcomeFromStream(data.stream),
        })
        return
      }
      default:
        return
    }
  }

  private bookAssistantMessage(
    session: SessionLike,
    state: CollectionState,
    event: SessionEventLike,
    data: Record<string, unknown> | null,
  ): void {
    if (data === null) return
    const turn = readIndex(data.turn)
    const step = readIndex(data.step)
    if (turn === null || step === null) return

    const id = String(session.id)
    const message = isRecord(data.message) ? data.message : null
    const source = message !== null && isRecord(message.source) ? message.source : null
    const messageId = message === null ? null : readText(message.id)
    const model = source === null ? null : readText(source.model)
    const provider = source === null ? null : readText(source.provider)
    const startTime = state.stepStarts.get(stepKey(turn, step))
    const durationMs = startTime !== undefined && event.time >= startTime ? event.time - startTime : null
    // Use step/start as the request occurrence time; fall back to settlement time if absent.
    const requestTimeMs = startTime ?? event.time

    const result = this.aggregator.bookStep(id, {
      key: `${id}:assistant:${event.seq}`,
      seq: event.seq,
      messageId: messageId ?? `event:${event.seq}`,
      turn,
      step,
      time: requestTimeMs,
      provider: provider ?? '',
      model: model ?? '',
      usage: normalizeUsage(data.usage),
      durationMs,
      interrupted: data.interrupted === true,
      // Successful sessions currently do not persist provider headers. Never guess one.
      requestId: readText(data.requestId),
    })
    if (result.added) {
      state.stepStarts.delete(stepKey(turn, step))
      const bookedTurn = this.aggregator.getTurn(id, turn)
      const booked = bookedTurn?.steps[bookedTurn.steps.length - 1]
      if (booked !== undefined) this.options.onStepBooked?.(booked)
    }
  }
}
