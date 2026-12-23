/**
 * Optional host-only DeepSeek balance polling.
 * The API key is resolved per poll, used only in the Authorization header, and
 * never copied into state, client payloads, ledger files, or error messages.
 */

import type { YufanConfig } from './config.js'

const BALANCE_ENDPOINT = 'https://api.deepseek.com/user/balance'
const HOST_KEY_REFERENCE = 'DEEPSEEK_API_KEY'

export type BalanceKeySource = 'host-credential' | 'plugin-settings'
export type BalanceStatus = 'disabled' | 'waiting' | 'unconfigured' | 'ready' | 'error' | 'auth-denied'

export interface BalanceInfo {
  currency: string
  totalBalance: string
  grantedBalance: string
  toppedUpBalance: string
}

export interface BalanceState {
  status: BalanceStatus
  isAvailable: boolean | null
  balances: BalanceInfo[]
  lastUpdatedAt: number | null
  lastAttemptAt: number | null
  error: string | null
  keySource: BalanceKeySource | null
}

export interface BalanceHost {
  /** Cordis context service lookup; credentials is treated as an optional service. */
  get?(name: string): unknown
}

/** Actionable, non-secret UI copy for a terminal 401/403 balance failure. */
export function balanceAuthDeniedText(keySource: BalanceKeySource | null): string {
  if (keySource === 'host-credential') {
    return '当前为 DSH 应用托管凭据，DeepSeek 余额接口拒绝该凭据；Token 统计不受影响。如需余额，请在插件配置填写独立的 DeepSeek API Key（sk- 开头），保存后自动重试。'
  }
  if (keySource === 'plugin-settings') {
    return '配置的 DeepSeek API Key 无效或已过期（401/403），请更新后重试。'
  }
  return 'DeepSeek 余额接口鉴权失败（401/403），请检查当前凭据后重试。'
}

interface CredentialsLike {
  resolve(reference: string): Promise<unknown>
}

interface ResolvedKey {
  key: string
  source: BalanceKeySource
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || !/^[\x21-\x7E]+$/.test(trimmed)) return null
  return trimmed
}

function readDecimalText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length === 0 ? null : trimmed
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

/**
 * Parse the official balance response shape. CNY/USD entries stay separate as
 * returned; this function never adds, converts, or deduplicates balances.
 */
export function parseBalanceResponse(raw: unknown): { isAvailable: boolean; balances: BalanceInfo[] } | null {
  if (!isRecord(raw)) return null
  if (typeof raw.is_available !== 'boolean' || !Array.isArray(raw.balance_infos)) return null
  const balances: BalanceInfo[] = []
  for (const item of raw.balance_infos) {
    if (!isRecord(item)) return null
    const currency = typeof item.currency === 'string' ? item.currency.trim().toUpperCase() : ''
    const totalBalance = readDecimalText(item.total_balance)
    const grantedBalance = readDecimalText(item.granted_balance)
    const toppedUpBalance = readDecimalText(item.topped_up_balance)
    if (currency.length === 0 || totalBalance === null || grantedBalance === null || toppedUpBalance === null) return null
    balances.push({ currency, totalBalance, grantedBalance, toppedUpBalance })
  }
  return { isAvailable: raw.is_available, balances }
}

function emptyState(status: BalanceStatus, lastAttemptAt: number | null = null): BalanceState {
  return {
    status,
    isAvailable: null,
    balances: [],
    lastUpdatedAt: null,
    lastAttemptAt,
    error: null,
    keySource: null,
  }
}

async function resolveBalanceKey(
  config: Pick<YufanConfig, 'enableBalance' | 'balancePollingMs' | 'deepseekApiKey'>,
  host: BalanceHost,
): Promise<ResolvedKey | null> {
  const configuredPluginKey = normalizeKey(config.deepseekApiKey)
  if (typeof config.deepseekApiKey === 'string' && config.deepseekApiKey.trim().length > 0) {
    // A non-empty explicit plugin setting always wins, even when it is
    // malformed; never fall back to the ambient host credential.
    return configuredPluginKey === null ? null : { key: configuredPluginKey, source: 'plugin-settings' }
  }
  const credentials = typeof host.get === 'function' ? host.get('credentials') : undefined
  if (isRecord(credentials) && typeof credentials.resolve === 'function') {
    try {
      const resolve = credentials.resolve.bind(credentials) as CredentialsLike['resolve']
      const resolved = await resolve(HOST_KEY_REFERENCE)
      const rawValue = typeof resolved === 'string'
        ? resolved
        : isRecord(resolved) && typeof resolved.value === 'string'
          ? resolved.value
          : undefined
      const key = normalizeKey(rawValue)
      if (key !== null) return { key, source: 'host-credential' }
    } catch {
      // Fall through to the explicitly configured plugin key without logging secrets.
    }
  }
  return null
}

export class BalanceMonitor {
  private state: BalanceState
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<() => void>()
  private inFlight: Promise<void> | null = null
  private started = false
  private disposed = false

  constructor(
    private readonly config: Pick<YufanConfig, 'enableBalance' | 'balancePollingMs' | 'deepseekApiKey'>,
    private readonly host: BalanceHost = {},
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    this.state = emptyState(config.enableBalance ? 'waiting' : 'disabled')
  }

  getState(): BalanceState {
    return { ...this.state, balances: this.state.balances.map(item => ({ ...item })) }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Start the interval and perform one immediate poll (or resolve to unconfigured without network). */
  async start(): Promise<void> {
    if (this.started || this.disposed) return
    this.started = true
    if (!this.config.enableBalance) {
      this.setState(emptyState('disabled'))
      return
    }
    this.timer = setInterval(() => { void this.poll() }, Math.max(1, this.config.balancePollingMs))
    this.timer.unref?.()
    await this.poll()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    this.lifetime.abort()
    this.listeners.clear()
  }

  private setState(next: BalanceState): void {
    if (this.disposed) return
    this.state = next
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // A UI/subscriber failure must not break polling.
      }
    }
  }

  private async poll(): Promise<void> {
    if (this.disposed || !this.config.enableBalance) return
    if (this.inFlight !== null) {
      await this.inFlight
      return
    }
    const work = this.pollOnce()
    this.inFlight = work
    try {
      await work
    } finally {
      if (this.inFlight === work) this.inFlight = null
    }
  }

  private async pollOnce(): Promise<void> {
    const attemptAt = this.now()
    const resolved = await resolveBalanceKey(this.config, this.host)
    if (this.disposed) return
    if (resolved === null) {
      this.setState(emptyState('unconfigured', attemptAt))
      return
    }

    const timeoutMs = Math.max(1, this.config.balancePollingMs)
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = typeof AbortSignal.any === 'function'
      ? AbortSignal.any([this.lifetime.signal, timeoutSignal])
      : timeoutSignal
    try {
      const response = await this.fetchImpl(BALANCE_ENDPOINT, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${resolved.key}`,
          'Accept': 'application/json',
        },
        signal,
      })
      if (this.disposed) return
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          if (this.timer !== null) clearInterval(this.timer)
          this.timer = null
          this.setState({
            ...this.state,
            status: 'auth-denied',
            error: 'auth-denied',
            lastAttemptAt: attemptAt,
            keySource: resolved.source,
          })
          return
        }
        this.setState({
          ...this.state,
          status: 'error',
          error: `HTTP ${response.status}`,
          lastAttemptAt: attemptAt,
          keySource: resolved.source,
        })
        return
      }
      let raw: unknown
      try {
        raw = await response.json()
      } catch {
        if (this.disposed) return
        this.setState({ ...this.state, status: 'error', error: 'invalid-response', lastAttemptAt: attemptAt, keySource: resolved.source })
        return
      }
      if (this.disposed) return
      const parsed = parseBalanceResponse(raw)
      if (parsed === null) {
        this.setState({ ...this.state, status: 'error', error: 'invalid-response', lastAttemptAt: attemptAt, keySource: resolved.source })
        return
      }
      this.setState({
        status: 'ready',
        isAvailable: parsed.isAvailable,
        balances: parsed.balances,
        lastUpdatedAt: this.now(),
        lastAttemptAt: attemptAt,
        error: null,
        keySource: resolved.source,
      })
    } catch (error) {
      if (this.disposed) return
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      this.setState({
        ...this.state,
        status: 'error',
        error: timedOut ? 'timeout' : 'network-error',
        lastAttemptAt: attemptAt,
        keySource: resolved.source,
      })
    }
  }
}
