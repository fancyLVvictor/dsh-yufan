/**
 * Client snapshot-channel resilience checks. No real browser or network is
 * needed: stubs only supply fetch responses and EventSource callbacks.
 *
 * Run: npm run build && npm test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

const require = createRequire(path.join(process.cwd(), 'package.json'))
const React = require('react')
let captured
new Function('window', readFileSync(path.join(process.cwd(), 'dist/client.js'), 'utf8'))({
  __ModuleLoader__: { load(spec) { captured = spec } },
})
const plugin = captured.factory(id => {
  if (id === 'react') return React
  if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return { HoverCard: () => null }
  throw new Error(`unexpected client require: ${id}`)
})
const { YufanClient } = plugin
assert.equal(typeof YufanClient, 'function')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(sessionId, generatedAt, totalTokens = 100) {
  return {
    schemaVersion: 1,
    generatedAt,
    sessionId,
    panel: { displayCurrency: 'CNY', panelPosition: '右下', collapsed: false },
    session: {
      sessionId,
      currentTurn: null,
      updatedAt: generatedAt,
      usage: {
        inputTokens: totalTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0,
        totalTokens, requestCount: 0, unreportedUsageCount: 0, failedAttemptCount: 0,
        abortedAttemptCount: 0, otherAttemptCount: 0, durationMs: 0, averageTokensPerSecond: null,
      },
      cost: {
        status: 'empty', currency: 'CNY', amountMicros: null, cacheReadMicros: null,
        cacheMissInputMicros: null, outputMicros: null, pricedRequestCount: 0, unpricedRequestCount: 0,
      },
      turns: [],
      stepsByMessageId: {},
      ledgerHealthy: true,
    },
    balance: { status: 'disabled' },
    ark: { status: 'disabled', targets: [] },
  }
}

class FakeEventSource {
  static instances = []
  constructor(url, options) {
    this.url = url
    this.options = options
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.closed = false
    this.closeCalls = 0
    FakeEventSource.instances.push(this)
  }
  open() { this.onopen?.({ type: 'open' }) }
  message(payload) { this.onmessage?.({ data: JSON.stringify(payload) }) }
  fail() { this.onerror?.({ type: 'error' }) }
  close() { this.closeCalls += 1; this.closed = true }
}

function newSnapshotFetch() {
  let generatedAt = 0
  const calls = []
  const fetchImpl = async url => {
    calls.push(String(url))
    generatedAt += 1
    return new Response(JSON.stringify(fixture('s1', generatedAt * 10, 100 + generatedAt)), { status: 200 })
  }
  return { calls, fetchImpl }
}

test('SSE reconnect waits for backoff, reopens, and refreshes the full snapshot on open', async () => {
  FakeEventSource.instances = []
  const { calls, fetchImpl } = newSnapshotFetch()
  const client = new YufanClient({
    fetchImpl,
    EventSourceImpl: FakeEventSource,
    reconnectBaseMs: 15,
    reconnectMaxDelayMs: 60,
    maxReconnectAttempts: 2,
  })
  const unsubscribe = client.subscribe('s1', () => {})
  try {
    await sleep(25)
    let state = client.getSnapshot('s1')
    assert.equal(state.phase, 'ready')
    assert.equal(state.snapshot.generatedAt, 10)
    assert.equal(calls.length, 1)
    assert.equal(FakeEventSource.instances.length, 1)
    const first = FakeEventSource.instances[0]
    assert.match(first.url, /\/yufan\/api\/events\?sessionId=s1$/)

    first.open()
    await sleep(25)
    state = client.getSnapshot('s1')
    assert.equal(state.live, true)
    assert.equal(state.error, null)
    assert.equal(calls.length, 2, 'onopen must perform a full snapshot GET')
    assert.equal(state.snapshot.generatedAt, 20)

    first.fail()
    state = client.getSnapshot('s1')
    assert.equal(state.live, false)
    assert.equal(state.error, 'realtime-disconnected')
    assert.equal(first.closed, true)
    assert.equal(FakeEventSource.instances.length, 1, 'reconnect must not be immediate')
    await sleep(5)
    assert.equal(FakeEventSource.instances.length, 1, 'reconnect must wait the base delay')
    await sleep(30)
    assert.equal(FakeEventSource.instances.length, 2)
    assert.equal(calls.length, 3)

    const second = FakeEventSource.instances[1]
    second.open()
    await sleep(25)
    state = client.getSnapshot('s1')
    assert.equal(state.live, true)
    assert.equal(state.error, null)
    assert.equal(calls.length, 4, 'the reconnected stream must refresh the full snapshot again')
    assert.equal(state.snapshot.generatedAt, 40)
    assert.equal(state.snapshot.session.usage.totalTokens, 104)
  } finally {
    unsubscribe()
    client.dispose()
  }
})

test('bounded exponential reconnect stops and reports realtime-unavailable instead of retrying forever', async () => {
  FakeEventSource.instances = []
  const { calls, fetchImpl } = newSnapshotFetch()
  const client = new YufanClient({
    fetchImpl,
    EventSourceImpl: FakeEventSource,
    reconnectBaseMs: 10,
    reconnectMaxDelayMs: 20,
    maxReconnectAttempts: 2,
  })
  const unsubscribe = client.subscribe('s1', () => {})
  try {
    await sleep(25)
    assert.equal(FakeEventSource.instances.length, 1)
    FakeEventSource.instances[0].fail()
    assert.equal(client.getSnapshot('s1').error, 'realtime-disconnected')
    await sleep(25)
    assert.equal(FakeEventSource.instances.length, 2)
    FakeEventSource.instances[1].fail()
    assert.equal(client.getSnapshot('s1').error, 'realtime-disconnected')
    await sleep(35)
    assert.equal(FakeEventSource.instances.length, 3)
    assert.equal(calls.length, 3, 'one full snapshot refresh per reconnect attempt')
    FakeEventSource.instances[2].fail()
    let state = client.getSnapshot('s1')
    assert.equal(state.live, false)
    assert.equal(state.error, 'realtime-unavailable')
    const countAtExhaustion = FakeEventSource.instances.length
    const callsAtExhaustion = calls.length
    await sleep(70)
    state = client.getSnapshot('s1')
    assert.equal(state.error, 'realtime-unavailable')
    assert.equal(FakeEventSource.instances.length, countAtExhaustion, 'no retry timer may remain after exhaustion')
    assert.equal(calls.length, callsAtExhaustion)
  } finally {
    unsubscribe()
    client.dispose()
  }
})

test('newer SSE payload is not overwritten by an older reconnect snapshot, and subscription cleanup clears timers', async () => {
  FakeEventSource.instances = []
  let generatedAt = 0
  let gate = null
  const fetchImpl = async () => {
    generatedAt += 1
    if (generatedAt === 1) return new Response(JSON.stringify(fixture('s1', 10, 100)), { status: 200 })
    if (generatedAt === 2) {
      gate = Promise.withResolvers()
      await gate.promise
      return new Response(JSON.stringify(fixture('s1', 30, 130)), { status: 200 })
    }
    return new Response(JSON.stringify(fixture('s1', 20, 120)), { status: 200 })
  }
  const client = new YufanClient({
    fetchImpl,
    EventSourceImpl: FakeEventSource,
    reconnectBaseMs: 10,
    reconnectMaxDelayMs: 10,
    maxReconnectAttempts: 2,
  })
  const unsubscribe = client.subscribe('s1', () => {})
  try {
    await sleep(20)
    const first = FakeEventSource.instances[0]
    first.open()
    await sleep(5)
    // The reconnect refresh is now pending; deliver a newer SSE payload.
    first.message(fixture('s1', 40, 140))
    assert.equal(client.getSnapshot('s1').snapshot.generatedAt, 40)
    gate.resolve()
    await sleep(15)
    assert.equal(client.getSnapshot('s1').snapshot.generatedAt, 40, 'the stale HTTP snapshot must not overwrite newer SSE data')
    first.fail()
    assert.equal(client.getSnapshot('s1').error, 'realtime-disconnected')
    unsubscribe()
    await sleep(35)
    assert.equal(FakeEventSource.instances.length, 1, 'unsubscribe must cancel the scheduled reconnect timer')
  } finally {
    client.dispose()
  }
})
