/**
 * Host balance monitor behavior: explicit sk-test- plugin-key precedence, terminal
 * 401/403 handling with cleared polling timer, non-auth retry continuity, and
 * the two actionable auth-denied copy variants. Network is always stubbed.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { buildSync } from 'esbuild'

const source = path.join(process.cwd(), 'src/api-balance.ts')
const bundled = buildSync({
  entryPoints: [source],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  write: false,
  logLevel: 'silent',
}).outputFiles[0].text
const balance = await import(`data:text/javascript;base64,${Buffer.from(bundled).toString('base64')}`)
const { BalanceMonitor, balanceAuthDeniedText } = balance

const flush = () => new Promise(resolve => setImmediate(resolve))
const config = overrides => ({ enableBalance: true, balancePollingMs: 1000, deepseekApiKey: 'sk-test-plugin-key', ...overrides })
const success = (overrides = {}) => new Response(JSON.stringify({
  is_available: true,
  balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '0.00', topped_up_balance: '12.34' }],
  ...overrides,
}), { status: 200, headers: { 'content-type': 'application/json' } })

test('non-empty plugin deepseekApiKey wins over host credential resolution', async () => {
  let resolveCalls = 0
  let authorization = null
  const host = {
    get(name) {
      if (name !== 'credentials') return undefined
      return { resolve: async () => { resolveCalls += 1; return 'sk-test-host-key' } }
    },
  }
  const monitor = new BalanceMonitor(config({ balancePollingMs: 60000 }), host, async (_url, init) => {
    authorization = init.headers.Authorization
    return success()
  })
  await monitor.start()
  try {
    assert.equal(authorization, 'Bearer sk-test-plugin-key')
    assert.equal(resolveCalls, 0, 'host credentials must not be consulted when plugin key is non-empty')
    assert.equal(monitor.getState().keySource, 'plugin-settings')
    assert.equal(monitor.getState().status, 'ready')
  } finally {
    monitor.dispose()
  }
})

test('empty plugin deepseekApiKey falls back to the host credential', async () => {
  let authorization = null
  const host = { get: name => name === 'credentials' ? { resolve: async () => 'sk-test-host-key' } : undefined }
  const monitor = new BalanceMonitor(config({ deepseekApiKey: '', balancePollingMs: 60000 }), host, async (_url, init) => {
    authorization = init.headers.Authorization
    return success()
  })
  await monitor.start()
  try {
    assert.equal(authorization, 'Bearer sk-test-host-key')
    assert.equal(monitor.getState().keySource, 'host-credential')
    assert.equal(monitor.getState().status, 'ready')
  } finally {
    monitor.dispose()
  }
})

for (const status of [401, 403]) {
  test(`HTTP ${status} enters auth-denied and clears the fixed polling timer`, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    let calls = 0
    const monitor = new BalanceMonitor(config({}), {}, async () => {
      calls += 1
      return new Response('{}', { status })
    })
    try {
      await monitor.start()
      let state = monitor.getState()
      assert.equal(calls, 1)
      assert.equal(state.status, 'auth-denied')
      assert.equal(state.error, 'auth-denied')
      assert.equal(state.keySource, 'plugin-settings')
      t.mock.timers.tick(5000)
      await flush()
      assert.equal(calls, 1, 'no second poll after an auth denial')
      state = monitor.getState()
      assert.equal(state.status, 'auth-denied')
    } finally {
      monitor.dispose()
      t.mock.timers.reset()
    }
  })
}

for (const [label, makeFetch] of [
  ['HTTP 429', () => async () => new Response('{}', { status: 429 })],
  ['HTTP 503', () => async () => new Response('{}', { status: 503 })],
  ['network error', () => async () => { throw new TypeError('fetch failed') }],
]) {
  test(`${label} is not terminal and keeps the polling timer active`, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] })
    let calls = 0
    const fetchImpl = makeFetch()
    const monitor = new BalanceMonitor(config({}), {}, async (...args) => {
      calls += 1
      return fetchImpl(...args)
    })
    try {
      await monitor.start()
      assert.equal(calls, 1)
      assert.equal(monitor.getState().status, 'error')
      assert.notEqual(monitor.getState().error, 'auth-denied')
      t.mock.timers.tick(1000)
      await flush()
      assert.equal(calls, 2, 'non-auth errors must remain pollable')
      monitor.dispose()
      t.mock.timers.tick(5000)
      await flush()
      assert.equal(calls, 2, 'dispose still stops polling')
    } finally {
      monitor.dispose()
      t.mock.timers.reset()
    }
  })
}

test('auth-denied keeps the last successful balance data for display', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let calls = 0
  const monitor = new BalanceMonitor(config({}), {}, async () => {
    calls += 1
    return calls === 1 ? success({ is_available: true }) : new Response('{}', { status: 401 })
  })
  try {
    await monitor.start()
    const before = monitor.getState()
    assert.equal(before.status, 'ready')
    assert.equal(before.balances.length, 1)
    assert.equal(before.balances[0].totalBalance, '12.34')
    const updatedAt = before.lastUpdatedAt
    t.mock.timers.tick(1000)
    await flush()
    const after = monitor.getState()
    assert.equal(calls, 2)
    assert.equal(after.status, 'auth-denied')
    assert.equal(after.error, 'auth-denied')
    assert.equal(after.balances.length, 1)
    assert.equal(after.balances[0].totalBalance, '12.34')
    assert.equal(after.lastUpdatedAt, updatedAt)
    t.mock.timers.tick(5000)
    await flush()
    assert.equal(calls, 2)
  } finally {
    monitor.dispose()
    t.mock.timers.reset()
  }
})

test('auth-denied copy is keySource-specific and actionable', () => {
  assert.equal(
    balanceAuthDeniedText('host-credential'),
    '当前为 DSH 应用托管凭据，DeepSeek 余额接口拒绝该凭据；Token 统计不受影响。如需余额，请在插件配置填写独立的 DeepSeek API Key（sk- 开头），保存后自动重试。',
  )
  assert.equal(
    balanceAuthDeniedText('plugin-settings'),
    '配置的 DeepSeek API Key 无效或已过期（401/403），请更新后重试。',
  )
  assert.notEqual(balanceAuthDeniedText('host-credential'), balanceAuthDeniedText('plugin-settings'))
})
