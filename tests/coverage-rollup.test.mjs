/**
 * Host-side scope checks for the optional coverage fields:
 * - only origin=subagent children roll up into their parent;
 * - today totals read all persisted price locks for the current Beijing date;
 * - auxiliary search/title events are counted but never fabricated into usage.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const hostPlugin = await import(pathToFileURL(path.join(process.cwd(), 'dist/index.js')).href)
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
const time = Date.parse(`${day}T00:10:00+08:00`)

function usage(uncachedInput, cacheRead, output) {
  return {
    inputTokens: uncachedInput,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: 0,
    outputTokens: output,
    totalTokens: uncachedInput + cacheRead + output,
  }
}

function assistantEvents(sessionId, model, rawUsage) {
  return [
    { type: 'step/start', seq: 1, time, data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      seq: 2,
      time: time + 1000,
      data: {
        turn: 1,
        step: 1,
        usage: rawUsage,
        message: { id: `message-${sessionId}`, source: { provider: 'deepseek-account', model } },
      },
    },
  ]
}

function makeSession(id, header, events) {
  return {
    id,
    header: { id, createdAt: time, isSeeded: false, delegationDepth: 0, ...header },
    inheritedEventCount: 0,
    isOwnSeq: () => true,
    snapshotEvents: () => events,
  }
}

function makeConfig() {
  return {
    displayCurrency: 'CNY',
    balancePollingMs: 300000,
    enableBalance: false,
    deepseekApiKey: '',
    enableArkReconcile: false,
    arkAccessKeyId: '',
    arkSecretAccessKey: '',
    arkReconcileDelayMs: 300000,
    arkMaxRetry: 0,
    customPriceTables: [],
    panelPosition: '右下',
    collapsed: false,
  }
}

test('snapshot coverage: subagent rollup, today totals, and auxiliary counts are additive and scope-correct', async () => {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'yufan-coverage-'))
  const previousLedgerPath = process.env.DSH_YUFAN_LEDGER_PATH
  process.env.DSH_YUFAN_LEDGER_PATH = path.join(tempDir, 'ledger.json')
  const routes = []
  const cleanups = []
  const parentEvents = [
    ...assistantEvents('parent', 'deepseek-flash', usage(100000, 0, 10000)),
    { type: 'web/deepseek-search-llm-request', seq: 3, time, data: {} },
    { type: 'web/deepseek-search-llm-request', seq: 4, time, data: {} },
    { type: 'session/title-llm-request', seq: 5, time, data: {} },
  ]
  const childEvents = [
    ...assistantEvents('child', 'deepseek-flash', usage(50000, 100000, 5000)),
    { type: 'web/deepseek-search-llm-request', seq: 3, time, data: {} },
    { type: 'web/deepseek-search-llm-request', seq: 4, time, data: {} },
    { type: 'web/deepseek-search-llm-request', seq: 5, time, data: {} },
  ]
  const sideEvents = assistantEvents('side', 'deepseek-flash', usage(100000, 0, 0))
  const sessions = [
    makeSession('parent', {}, parentEvents),
    makeSession('child', { origin: 'subagent', parentSession: 'parent', delegationDepth: 1 }, childEvents),
    // parentSession alone is not a subagent; DSH documents origin as the classification.
    makeSession('side', { origin: 'side', parentSession: 'parent' }, sideEvents),
  ]
  const ctx = {
    sessions: { list: () => sessions, get: id => sessions.find(session => session.id === id) },
    on() { return () => {} },
    webServer: { register(route) { routes.push(route); return () => {} } },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
    provide() { return () => {} },
    get() { return undefined },
  }
  try {
    hostPlugin.apply(ctx, makeConfig())
    const snapshotRoute = routes.find(route => route.path === '/yufan/api/snapshot')
    const response = await snapshotRoute.resource(new Request('http://localhost/yufan/api/snapshot?sessionId=parent'))
    assert.equal(response.status, 200)
    const snapshot = await response.json()

    assert.equal(snapshot.session.cost.amountMicros, '140000')
    assert.equal(snapshot.session.usage.totalTokens, 110000)
    assert.equal(snapshot.related.subagentCount, 1, 'origin=side must not be rolled into subagents')
    assert.equal(snapshot.related.usage.totalTokens, 265000)
    assert.equal(snapshot.related.usage.requestCount, 2)
    assert.equal(snapshot.related.cost.amountMicros, '212000')
    assert.equal(snapshot.today.beijingDate, day)
    assert.equal(snapshot.today.sessionCount, 3)
    assert.equal(snapshot.today.requestCount, 3)
    assert.equal(snapshot.today.cost.amountMicros, '312000')
    assert.deepEqual(snapshot.auxiliary.session, { searchLlmRequests: 2, titleLlmRequests: 1 })
    assert.deepEqual(snapshot.auxiliary.today, { searchLlmRequests: 5, titleLlmRequests: 1 })
  } finally {
    while (cleanups.length > 0) {
      try { await cleanups.pop()() } catch { /* best effort for failed assertions */ }
    }
    if (previousLedgerPath === undefined) delete process.env.DSH_YUFAN_LEDGER_PATH
    else process.env.DSH_YUFAN_LEDGER_PATH = previousLedgerPath
    rmSync(tempDir, { recursive: true, force: true })
  }
})
