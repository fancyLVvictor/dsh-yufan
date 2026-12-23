/**
 * Optional, host-only Volcengine Ark reconciliation.
 *
 * Security boundary: the Access Key ID / Secret Access Key are read only from
 * host config. HMAC-SHA256 signing happens here with node:crypto and the
 * secret never enters URLs, state, errors, logs, client code, or files.
 *
 * API contract references (inspected while implementing):
 * - GetInferenceUsage (2024-01-01): QueryInterval, StartTime, EndTime, Filters[].Key/Values
 *   Result.Fields[{Name,Type}] + Result.Data[][]; default columns include
 *   InputTokens, OutputTokens, TotalTokens, ReqCnt.
 * - GetInferenceRequestUsage (2024-01-01): QueryHour "YYYY-MM-DD HH:00:00" + RequestID.
 *   Result.Records[]; token records carry InputTokens, OutputTokens, CacheHitTokens.
 * - Signing: HMAC-SHA256 credential scope yyyyMMdd/cn-beijing/ark/request.
 */

import { createHash, createHmac } from 'node:crypto'
import type { StepUsageRecord } from './aggregator.js'
import { getBeijingClock } from './calendar.js'
import type { YufanConfig } from './config.js'

const ARK_HOST = 'ark.cn-beijing.volcengineapi.com'
const ARK_REGION = 'cn-beijing'
const ARK_SERVICE = 'ark'
const ARK_VERSION = '2024-01-01'
const MAX_TIMER_MS = 2_147_483_647
const MAX_BACKOFF_EXPONENT = 30
const SIGNED_HEADERS = 'content-type;host;x-content-sha256;x-date'
const CONTENT_TYPE = 'application/json'

export interface ArkTotals {
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  /** Ark exposes CacheHitTokens on single-request records, not aggregate rows. */
  cacheHitTokens: number | null
  /** Ark exposes ReqCnt on aggregate rows; null means the endpoint did not report it. */
  requestCount: number | null
}

export type ArkTargetScope = 'request' | 'aggregate'
export type ArkTargetStatus = 'waiting' | 'querying' | 'calibrated' | 'mismatch' | 'error'
export type ArkOverallStatus = 'disabled' | 'unconfigured' | 'idle' | 'pending' | 'calibrated' | 'mismatch' | 'error'

export interface ArkTargetState {
  key: string
  scope: ArkTargetScope
  model: string
  /** Beijing date for aggregate targets, or the request ID for single-request targets. */
  periodKey: string
  stepKeys: string[]
  local: ArkTotals
  official: ArkTotals | null
  status: ArkTargetStatus
  attempts: number
  maxAttempts: number
  nextAttemptAt: number | null
  error: string | null
  updatedAt: number | null
}

export interface ArkState {
  status: ArkOverallStatus
  targets: ArkTargetState[]
}

interface ArkRequestSpec {
  url: string
  headers: Record<string, string>
  body: string
  xDate: string
  contentSha256: string
  canonicalRequest: string
  stringToSign: string
}

export interface SignArkRequestOptions {
  host?: string
  action: string
  body: string
  accessKeyId: string
  secretAccessKey: string
  now?: Date
}

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

interface InternalTarget {
  key: string
  scope: ArkTargetScope
  model: string
  periodKey: string
  steps: Map<string, StepUsageRecord>
  local: ArkTotals
  official: ArkTotals | null
  status: ArkTargetStatus
  attempts: number
  nextAttemptAt: number | null
  error: string | null
  updatedAt: number | null
  revision: number
}

class ArkRequestError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'ArkRequestError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function formatXDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/**
 * Build and sign one Ark POST request. The returned headers are the exact
 * signed header set accepted by the documented Volcengine HMAC-SHA256 scheme.
 */
export function signArkRequest(options: SignArkRequestOptions): ArkRequestSpec {
  const host = options.host ?? ARK_HOST
  const now = options.now ?? new Date()
  const xDate = formatXDate(now)
  const shortDate = xDate.slice(0, 8)
  const contentSha256 = sha256Hex(options.body)
  const query = `Action=${encodeRfc3986(options.action)}&Version=${encodeRfc3986(ARK_VERSION)}`
  const canonicalHeaders = [
    `content-type:${CONTENT_TYPE}`,
    `host:${host}`,
    `x-content-sha256:${contentSha256}`,
    `x-date:${xDate}`,
    '',
  ].join('\n')
  const canonicalRequest = ['POST', '/', query, canonicalHeaders, SIGNED_HEADERS, contentSha256].join('\n')
  const credentialScope = `${shortDate}/${ARK_REGION}/${ARK_SERVICE}/request`
  const stringToSign = ['HMAC-SHA256', xDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmacSha256(options.secretAccessKey, shortDate)
  const kRegion = hmacSha256(kDate, ARK_REGION)
  const kService = hmacSha256(kRegion, ARK_SERVICE)
  const kSigning = hmacSha256(kService, 'request')
  const signature = hmacSha256(kSigning, stringToSign).toString('hex')
  const authorization = `HMAC-SHA256 Credential=${options.accessKeyId}/${credentialScope}, SignedHeaders=${SIGNED_HEADERS}, Signature=${signature}`

  return {
    url: `https://${host}/?${query}`,
    headers: {
      'Content-Type': CONTENT_TYPE,
      'X-Date': xDate,
      'X-Content-Sha256': contentSha256,
      'Authorization': authorization,
      'Accept': CONTENT_TYPE,
    },
    body: options.body,
    xDate,
    contentSha256,
    canonicalRequest,
    stringToSign,
  }
}

function readCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null
  if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  return null
}

function safeSum(values: readonly number[]): number | null {
  let total = 0
  for (const value of values) {
    total += value
    if (!Number.isSafeInteger(total)) return null
  }
  return total
}

function extractResult(raw: unknown): ParseResult<Record<string, unknown>> {
  if (!isRecord(raw)) return { ok: false, error: 'invalid-response' }
  if (isRecord(raw.ResponseMetadata) && isRecord(raw.ResponseMetadata.Error)) {
    const code = raw.ResponseMetadata.Error.Code
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code)) return { ok: false, error: `ark:${code}` }
    return { ok: false, error: 'ark-api-error' }
  }
  if (!isRecord(raw.Result)) return { ok: false, error: 'invalid-response' }
  return { ok: true, value: raw.Result }
}

/**
 * Parse GetInferenceUsage Result.Fields + Result.Data. Rows are matched by
 * column name, never by a guessed position. Empty data means "not ready yet"
 * and is retried rather than treated as a zero calibrated total.
 */
export function parseArkAggregateUsage(raw: unknown, model: string): ParseResult<ArkTotals> {
  const envelope = extractResult(raw)
  if (!envelope.ok) return envelope
  const result = envelope.value
  if (!Array.isArray(result.Fields) || !Array.isArray(result.Data)) return { ok: false, error: 'invalid-response' }

  const columns = new Map<string, number>()
  for (const [index, field] of result.Fields.entries()) {
    if (isRecord(field) && typeof field.Name === 'string') columns.set(field.Name, index)
  }
  const inputIndex = columns.get('InputTokens')
  const outputIndex = columns.get('OutputTokens')
  if (inputIndex === undefined || outputIndex === undefined) return { ok: false, error: 'invalid-response' }
  const totalIndex = columns.get('TotalTokens')
  const countIndex = columns.get('ReqCnt')
  const modelIndex = columns.get('ModelName')
  if (result.Data.length === 0) return { ok: false, error: 'empty-result' }

  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let requestCount = 0
  let rows = 0
  for (const row of result.Data) {
    if (!Array.isArray(row)) return { ok: false, error: 'invalid-response' }
    if (modelIndex !== undefined && row[modelIndex] !== undefined && String(row[modelIndex]) !== model) continue
    const input = readCount(row[inputIndex])
    const output = readCount(row[outputIndex])
    const total = totalIndex === undefined ? (input === null || output === null ? null : input + output) : readCount(row[totalIndex])
    const count = countIndex === undefined ? null : readCount(row[countIndex])
    if (input === null || output === null || total === null || (countIndex !== undefined && count === null)) {
      return { ok: false, error: 'invalid-response' }
    }
    const nextInput = safeSum([inputTokens, input])
    const nextOutput = safeSum([outputTokens, output])
    const nextTotal = safeSum([totalTokens, total])
    const nextCount = count === null ? requestCount : safeSum([requestCount, count])
    if (nextInput === null || nextOutput === null || nextTotal === null || nextCount === null) {
      return { ok: false, error: 'invalid-response' }
    }
    inputTokens = nextInput
    outputTokens = nextOutput
    totalTokens = nextTotal
    requestCount = nextCount
    rows += 1
  }
  if (rows === 0) return { ok: false, error: 'empty-result' }
  return {
    ok: true,
    value: {
      inputTokens,
      outputTokens,
      totalTokens,
      cacheHitTokens: null,
      requestCount: countIndex === undefined ? null : requestCount,
    },
  }
}

/** Parse GetInferenceRequestUsage Result.Records and sum every token-bearing record. */
export function parseArkRequestUsage(raw: unknown): ParseResult<ArkTotals> {
  const envelope = extractResult(raw)
  if (!envelope.ok) return envelope
  const records = envelope.value.Records
  if (!Array.isArray(records)) return { ok: false, error: 'invalid-response' }
  if (records.length === 0) return { ok: false, error: 'empty-result' }

  let inputTokens = 0
  let outputTokens = 0
  let cacheHitTokens = 0
  let hasCacheHit = false
  let tokenRecords = 0
  for (const record of records) {
    if (!isRecord(record)) return { ok: false, error: 'invalid-response' }
    const input = readCount(record.InputTokens)
    const output = readCount(record.OutputTokens)
    if (input === null && output === null) continue
    if (input === null || output === null) return { ok: false, error: 'invalid-response' }
    const cache = readCount(record.CacheHitTokens)
    const nextInput = safeSum([inputTokens, input])
    const nextOutput = safeSum([outputTokens, output])
    const nextCache = cache === null ? cacheHitTokens : safeSum([cacheHitTokens, cache])
    if (nextInput === null || nextOutput === null || nextCache === null) return { ok: false, error: 'invalid-response' }
    inputTokens = nextInput
    outputTokens = nextOutput
    if (cache !== null) {
      cacheHitTokens = nextCache
      hasCacheHit = true
    }
    tokenRecords += 1
  }
  if (tokenRecords === 0) return { ok: false, error: 'empty-result' }
  const totalTokens = safeSum([inputTokens, outputTokens])
  if (totalTokens === null) return { ok: false, error: 'invalid-response' }
  return {
    ok: true,
    value: {
      inputTokens,
      outputTokens,
      totalTokens,
      cacheHitTokens: hasCacheHit ? cacheHitTokens : null,
      requestCount: null,
    },
  }
}

/** Equality uses only fields the relevant official endpoint actually provided. */
export function compareArkTotals(local: ArkTotals, official: ArkTotals): boolean {
  if (official.inputTokens === null || official.outputTokens === null || official.totalTokens === null) return false
  if (local.inputTokens !== official.inputTokens) return false
  if (local.outputTokens !== official.outputTokens) return false
  if (local.totalTokens !== official.totalTokens) return false
  if (official.cacheHitTokens !== null && local.cacheHitTokens !== official.cacheHitTokens) return false
  if (official.requestCount !== null && local.requestCount !== official.requestCount) return false
  return true
}

function retryDelayMs(baseDelayMs: number, failedAttempts: number): number {
  if (baseDelayMs <= 0) return 0
  const multiplier = 2 ** Math.min(Math.max(0, failedAttempts), MAX_BACKOFF_EXPONENT)
  return Math.min(Number.MAX_SAFE_INTEGER, baseDelayMs * multiplier)
}

function failureCode(error: unknown): string {
  if (error instanceof ArkRequestError) return error.code
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'timeout'
  return 'network-error'
}

function localTotals(usage: StepUsageRecord['usage']): ArkTotals {
  if (usage === null) {
    return { inputTokens: null, outputTokens: null, totalTokens: null, cacheHitTokens: null, requestCount: null }
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cacheHitTokens: usage.cacheReadTokens,
    requestCount: 1,
  }
}

function addLocalTotals(base: ArkTotals, extra: ArkTotals): ArkTotals {
  return {
    inputTokens: (base.inputTokens ?? 0) + (extra.inputTokens ?? 0),
    outputTokens: (base.outputTokens ?? 0) + (extra.outputTokens ?? 0),
    totalTokens: (base.totalTokens ?? 0) + (extra.totalTokens ?? 0),
    cacheHitTokens: (base.cacheHitTokens ?? 0) + (extra.cacheHitTokens ?? 0),
    requestCount: (base.requestCount ?? 0) + (extra.requestCount ?? 0),
  }
}

/**
 * Host-only reconciliation scheduler and state store. It never edits local
 * usage or price locks: official values are stored beside the local values.
 */
export class ArkReconciler {
  private readonly targets = new Map<string, InternalTarget>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly listeners = new Set<() => void>()
  private readonly enabled: boolean
  private readonly configured: boolean
  private disposed = false

  constructor(
    private readonly config: Pick<
      YufanConfig,
      'enableArkReconcile' | 'arkAccessKeyId' | 'arkSecretAccessKey' | 'arkReconcileDelayMs' | 'arkMaxRetry'
    >,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.enabled = config.enableArkReconcile === true
    this.configured = config.arkAccessKeyId.trim().length > 0 && config.arkSecretAccessKey.trim().length > 0
  }

  getState(): ArkState {
    if (!this.enabled) return { status: 'disabled', targets: [] }
    if (!this.configured) return { status: 'unconfigured', targets: [] }
    const targets = [...this.targets.values()].map(target => ({
      key: target.key,
      scope: target.scope,
      model: target.model,
      periodKey: target.periodKey,
      stepKeys: [...target.steps.keys()],
      local: { ...target.local },
      official: target.official === null ? null : { ...target.official },
      status: target.status,
      attempts: target.attempts,
      maxAttempts: 1 + this.config.arkMaxRetry,
      nextAttemptAt: target.nextAttemptAt,
      error: target.error,
      updatedAt: target.updatedAt,
    }))
    if (targets.length === 0) return { status: 'idle', targets }
    const status: ArkOverallStatus = targets.some(target => target.status === 'waiting' || target.status === 'querying')
      ? 'pending'
      : targets.every(target => target.status === 'calibrated')
        ? 'calibrated'
        : targets.some(target => target.status === 'mismatch')
          ? 'mismatch'
          : 'error'
    return { status, targets }
  }

  /** Subscribe to state transitions for SSE/UI publication; never passes secrets. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A subscriber failure must not stop scheduling or other observers.
      }
    }
  }

  /**
   * Add one committed usage-bearing step to reconciliation.
   * Real requestId -> single-request endpoint; absent -> day+model aggregate endpoint.
   */
  track(step: StepUsageRecord): void {
    if (this.disposed || !this.enabled || !this.configured) return
    if (step.usage === null) return
    const model = step.model.trim()
    if (model.length === 0) return
    const requestTime = step.time
    const endTime = step.time + (step.durationMs ?? 0)
    if (!Number.isFinite(requestTime) || !Number.isFinite(endTime)) return
    const endClock = getBeijingClock(endTime)
    const startClock = getBeijingClock(requestTime)
    if (endClock === null || startClock === null) return
    const requestId = step.requestId?.trim() ?? ''

    const isRequest = requestId.length > 0
    const key = isRequest ? `request:${step.key}` : `aggregate:${startClock.beijingDate}:${model}`
    const dueAt = endTime + Math.max(0, this.config.arkReconcileDelayMs)
    const local = localTotals(step.usage)
    const existing = this.targets.get(key)
    if (existing !== undefined) {
      if (existing.steps.has(step.key)) return
      existing.steps.set(step.key, step)
      existing.local = isRequest ? local : addLocalTotals(existing.local, local)
      existing.revision += 1
      const wasWaiting = existing.status === 'waiting' && existing.nextAttemptAt !== null && existing.nextAttemptAt > this.now()
      this.cancelActivity(key)
      existing.attempts = 0
      existing.official = null
      existing.status = 'waiting'
      existing.error = null
      existing.nextAttemptAt = wasWaiting ? Math.max(existing.nextAttemptAt ?? 0, dueAt) : dueAt
      existing.updatedAt = null
      this.schedule(existing)
      this.notify()
      return
    }

    const target: InternalTarget = {
      key,
      scope: isRequest ? 'request' : 'aggregate',
      model,
      periodKey: isRequest ? requestId : startClock.beijingDate,
      steps: new Map([[step.key, step]]),
      local,
      official: null,
      status: 'waiting',
      attempts: 0,
      nextAttemptAt: dueAt,
      error: null,
      updatedAt: null,
      revision: 1,
    }
    this.targets.set(key, target)
    this.schedule(target)
    this.notify()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
    this.listeners.clear()
  }

  private cancelActivity(key: string): void {
    const timer = this.timers.get(key)
    if (timer !== undefined) clearTimeout(timer)
    this.timers.delete(key)
    const controller = this.controllers.get(key)
    if (controller !== undefined) controller.abort()
    this.controllers.delete(key)
  }

  private schedule(target: InternalTarget): void {
    const existing = this.timers.get(target.key)
    if (existing !== undefined) clearTimeout(existing)
    this.timers.delete(target.key)
    if (this.disposed || target.nextAttemptAt === null) return
    const wait = Math.min(MAX_TIMER_MS, Math.max(0, target.nextAttemptAt - this.now()))
    const revision = target.revision
    const timer = setTimeout(() => {
      this.timers.delete(target.key)
      const current = this.targets.get(target.key)
      if (this.disposed || current === undefined || current.revision !== revision) return
      if (current.nextAttemptAt !== null && this.now() < current.nextAttemptAt) {
        // Timers may fire a fraction early; always re-arm instead of losing the target.
        this.schedule(current)
        return
      }
      void this.execute(current.key, revision)
    }, wait)
    timer.unref?.()
    this.timers.set(target.key, timer)
  }

  private async execute(key: string, revision: number): Promise<void> {
    const target = this.targets.get(key)
    if (this.disposed || target === undefined || target.revision !== revision) return

    target.status = 'querying'
    target.attempts += 1
    target.error = null
    target.nextAttemptAt = null
    this.notify()
    const controller = new AbortController()
    this.controllers.set(key, controller)

    try {
      const request = this.buildRequest(target)
      const timeoutMs = Math.max(1, this.config.arkReconcileDelayMs)
      const signal = typeof AbortSignal.any === 'function'
        ? AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
        : controller.signal
      const response = await this.fetchImpl(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        signal,
      })
      if (this.disposed || target.revision !== revision) return
      if (!response.ok) throw new ArkRequestError(`HTTP ${response.status}`)
      let raw: unknown
      try {
        raw = await response.json()
      } catch {
        throw new ArkRequestError('invalid-response')
      }
      if (this.disposed || target.revision !== revision) return
      const parsed = target.scope === 'request'
        ? parseArkRequestUsage(raw)
        : parseArkAggregateUsage(raw, target.model)
      if (!parsed.ok) throw new ArkRequestError(parsed.error)
      target.official = parsed.value
      target.status = compareArkTotals(target.local, parsed.value) ? 'calibrated' : 'mismatch'
      target.error = null
      target.updatedAt = this.now()
      this.notify()
    } catch (error) {
      if (this.disposed || target.revision !== revision) return
      target.error = failureCode(error)
      if (target.attempts <= this.config.arkMaxRetry) {
        target.status = 'waiting'
        target.nextAttemptAt = this.now() + retryDelayMs(this.config.arkReconcileDelayMs, target.attempts)
        this.schedule(target)
        this.notify()
      } else {
        target.status = 'error'
        target.nextAttemptAt = null
        target.updatedAt = this.now()
        this.notify()
      }
    } finally {
      if (this.controllers.get(key) === controller) this.controllers.delete(key)
    }
  }

  private buildRequest(target: InternalTarget): ArkRequestSpec {
    if (target.scope === 'request') {
      const step = [...target.steps.values()][0]
      if (step === undefined) throw new ArkRequestError('invalid-request')
      const endTime = step.time + (step.durationMs ?? 0)
      const clock = getBeijingClock(endTime)
      if (clock === null) throw new ArkRequestError('invalid-request')
      const queryHour = `${clock.beijingDate} ${String(clock.hour).padStart(2, '0')}:00:00`
      const body = JSON.stringify({ QueryHour: queryHour, RequestID: target.periodKey })
      return signArkRequest({
        action: 'GetInferenceRequestUsage',
        body,
        accessKeyId: this.config.arkAccessKeyId.trim(),
        secretAccessKey: this.config.arkSecretAccessKey.trim(),
        now: new Date(this.now()),
      })
    }

    const date = target.periodKey
    const body = JSON.stringify({
      QueryInterval: 'Hour',
      StartTime: date,
      EndTime: date,
      Filters: [{ Key: 'ModelName', Values: [target.model] }],
    })
    return signArkRequest({
      action: 'GetInferenceUsage',
      body,
      accessKeyId: this.config.arkAccessKeyId.trim(),
      secretAccessKey: this.config.arkSecretAccessKey.trim(),
      now: new Date(this.now()),
    })
  }
}
