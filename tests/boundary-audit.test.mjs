/**
 * Read-only / zero-proxy boundary audit for dsh-yufan.
 *
 * Behavioral checks use stub fetch + a recording mock plugin context. The
 * static AST check supplements them for framework APIs that are hard to mock;
 * it is not a substitute for the behavioral assertions below.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

const require = createRequire(path.join(process.cwd(), 'package.json'))
const { parse: parseAst } = require('@babel/parser')

function loadTsModule(relativePath) {
  const output = buildSync({
    entryPoints: [path.join(process.cwd(), relativePath)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    write: false,
    logLevel: 'silent',
  }).outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`)
}

const { BalanceMonitor } = await loadTsModule('src/api-balance.ts')
const { ArkReconciler } = await loadTsModule('src/api-ark.ts')
const hostPlugin = await import(pathToFileURL(path.join(process.cwd(), 'dist/index.js')).href)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate, message) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return
    await sleep(5)
  }
  assert.fail(message)
}

const FAKE_DEEPSEEK_KEY = 'sk-test-balance-audit-not-a-real-key'
const FAKE_AK = 'AKTEST_YUFAN_AUDIT_DO_NOT_USE'
const FAKE_SK = 'SKTEST_YUFAN_AUDIT_DO_NOT_USE'
const ALL_SECRETS = [FAKE_DEEPSEEK_KEY, FAKE_AK, FAKE_SK]
const SECRET_HEADER_MARKERS = ['Authorization', 'Signature=', 'X-Date', 'X-Content-Sha256', 'Bearer ']

function assertNoSecretMaterial(value, secrets = ALL_SECRETS) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'credential material leaked into state/payload')
  for (const marker of SECRET_HEADER_MARKERS) assert.equal(text.includes(marker), false, `header material leaked: ${marker}`)
}

function balanceSuccess() {
  return new Response(JSON.stringify({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '10.00', granted_balance: '1.00', topped_up_balance: '9.00' }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

function stepFixture(overrides = {}) {
  return {
    key: 'session-boundary:assistant:1',
    seq: 1,
    messageId: 'message-boundary-1',
    turn: 1,
    step: 1,
    time: Date.UTC(2026, 11, 18, 2, 0, 0), // 10:00 Asia/Shanghai, inside the peak window
    provider: 'deepseek',
    model: 'deepseek-flash',
    usage: {
      inputTokens: 100,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
      outputTokens: 30,
      totalTokens: 150,
      reportedTotalTokens: 150,
    },
    durationMs: 1000,
    interrupted: false,
    requestId: null,
    ...overrides,
  }
}

test('network whitelist: DeepSeek balance is only an enabled GET to the exact official endpoint and secrets stay out of state', async () => {
  const calls = []
  const monitor = new BalanceMonitor(
    { enableBalance: true, balancePollingMs: 60000, deepseekApiKey: FAKE_DEEPSEEK_KEY },
    {},
    async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: { ...init.headers }, body: init.body })
      return balanceSuccess()
    },
  )
  await monitor.start()
  try {
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.deepseek.com/user/balance')
    assert.equal(calls[0].method, 'GET')
    assert.equal(calls[0].headers.Authorization, `Bearer ${FAKE_DEEPSEEK_KEY}`)
    assert.equal(calls[0].body, undefined)
    const state = monitor.getState()
    assert.equal(state.status, 'ready')
    assert.equal(state.balances[0].totalBalance, '10.00')
    assertNoSecretMaterial(state)
  } finally {
    monitor.dispose()
  }
})

test('network whitelist: balance disabled makes no balance request', async () => {
  let calls = 0
  const monitor = new BalanceMonitor(
    { enableBalance: false, balancePollingMs: 1000, deepseekApiKey: FAKE_DEEPSEEK_KEY },
    {},
    async () => { calls += 1; return balanceSuccess() },
  )
  await monitor.start()
  try {
    assert.equal(calls, 0)
    assert.equal(monitor.getState().status, 'disabled')
  } finally {
    monitor.dispose()
  }
})

test('network whitelist: Ark disabled makes no request even with credentials present', async () => {
  const calls = []
  const reconciler = new ArkReconciler({
    enableArkReconcile: false,
    arkAccessKeyId: FAKE_AK,
    arkSecretAccessKey: FAKE_SK,
    arkReconcileDelayMs: 0,
    arkMaxRetry: 0,
  }, async (url, init) => {
    calls.push([String(url), init?.method])
    return new Response('{}', { status: 200 })
  })
  try {
    reconciler.track(stepFixture({ requestId: 'req-test-disabled' }))
    await sleep(40)
    assert.equal(calls.length, 0)
    assert.deepEqual(reconciler.getState(), { status: 'disabled', targets: [] })
  } finally {
    reconciler.dispose()
  }
})

test('network whitelist: Ark enabled sends only read-only Action values to the exact official host, and headers stay out of state', async () => {
  const calls = []
  const reconciler = new ArkReconciler({
    enableArkReconcile: true,
    arkAccessKeyId: FAKE_AK,
    arkSecretAccessKey: FAKE_SK,
    arkReconcileDelayMs: 0,
    arkMaxRetry: 0,
  }, async (url, init) => {
    const parsed = new URL(String(url))
    calls.push({
      url: String(url), protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port,
      pathname: parsed.pathname, action: parsed.searchParams.get('Action'), version: parsed.searchParams.get('Version'),
      method: init.method, headers: { ...init.headers }, body: init.body,
    })
    // A minimal 200 envelope intentionally causes a sanitized parser error;
    // maxRetry=0 makes this terminal, so only the two tracked requests occur.
    return new Response(JSON.stringify({ Result: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  try {
    reconciler.track(stepFixture({ key: 'session-boundary:request-id', seq: 1, requestId: 'req-test-0001' }))
    await waitFor(() => calls.length === 1, 'request-id reconciliation did not fire')
    reconciler.track(stepFixture({ key: 'session-boundary:aggregate', seq: 2, requestId: null }))
    await waitFor(() => calls.length === 2, 'aggregate reconciliation did not fire')

    assert.deepEqual(calls.map(call => call.action).sort(), ['GetInferenceRequestUsage', 'GetInferenceUsage'])
    for (const call of calls) {
      assert.equal(call.protocol, 'https:')
      assert.equal(call.hostname, 'ark.cn-beijing.volcengineapi.com')
      assert.equal(call.port, '')
      assert.equal(call.pathname, '/')
      assert.equal(call.version, '2024-01-01')
      assert.equal(call.method, 'POST')
      assert.match(call.headers.Authorization, /^HMAC-SHA256 Credential=AKTEST_YUFAN_AUDIT_DO_NOT_USE\//)
      assert.match(call.headers.Authorization, /SignedHeaders=content-type;host;x-content-sha256;x-date/)
      assert.match(call.headers['X-Content-Sha256'], /^[0-9a-f]{64}$/)
      assert.match(call.headers['X-Date'], /^\d{8}T\d{6}Z$/)
    }
    const requestById = calls.find(call => call.action === 'GetInferenceRequestUsage')
    assert.deepEqual(Object.keys(JSON.parse(requestById.body)).sort(), ['QueryHour', 'RequestID'])
    assert.equal(JSON.parse(requestById.body).RequestID, 'req-test-0001')
    const aggregate = calls.find(call => call.action === 'GetInferenceUsage')
    assert.deepEqual(JSON.parse(aggregate.body), {
      QueryInterval: 'Hour', StartTime: '2026-12-18', EndTime: '2026-12-18',
      Filters: [{ Key: 'ModelName', Values: ['deepseek-flash'] }],
    })
    const state = reconciler.getState()
    assertNoSecretMaterial(state)
    assert.equal(JSON.stringify(state).includes('req-test-0001'), true, 'the read-only request ID can remain in reconciliation state')
  } finally {
    reconciler.dispose()
  }
})

test('zero-proxy plugin boundary: apply/unload uses only read-only sessions, events, snapshot routes, and the yufan service', async () => {
  const plugin = hostPlugin
  assert.equal(typeof plugin.apply, 'function')
  const previousLedgerPath = process.env.DSH_YUFAN_LEDGER_PATH
  const tempDir = mkdtempSync(path.join(tmpdir(), 'yufan-boundary-'))
  process.env.DSH_YUFAN_LEDGER_PATH = path.join(tempDir, 'ledger.json')
  const topAccesses = new Map()
  const serviceLookups = []
  const sessionLookups = []
  const events = []
  const routes = []
  const provides = []
  const cleanups = []
  let sessionListCalls = 0
  const session = { id: 'session-boundary', inheritedEventCount: 0, isOwnSeq: () => true, snapshotEvents: () => [] }
  const target = {
    sessions: {
      list() { sessionListCalls += 1; return [] },
      get(id) { sessionLookups.push(String(id)); return id === 'session-boundary' ? session : undefined },
    },
    on(event, _listener) { events.push(String(event)); return () => {} },
    webServer: {
      register(route) { routes.push(route); return () => {} },
    },
    effect(callback, label) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push({ label, cleanup })
      return () => {}
    },
    provide(name, api) { provides.push({ name: String(name), api }); return () => {} },
    get(name) { serviceLookups.push(String(name)); return undefined },
  }
  const ctx = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'string') topAccesses.set(property, (topAccesses.get(property) ?? 0) + 1)
      return Reflect.get(object, property, receiver)
    },
  })
  const config = {
    displayCurrency: 'CNY', balancePollingMs: 300000, enableBalance: false,
    deepseekApiKey: FAKE_DEEPSEEK_KEY, enableArkReconcile: false,
    arkAccessKeyId: FAKE_AK, arkSecretAccessKey: FAKE_SK,
    arkReconcileDelayMs: 300000, arkMaxRetry: 0, customPriceTables: [], panelPosition: '右下', collapsed: false,
  }
  try {
    plugin.apply(ctx, config)
    assert.equal(sessionListCalls, 1)
    assert.deepEqual(events, ['session/event'])
    assert.deepEqual(routes.map(route => route.path).sort(), ['/yufan/api/events', '/yufan/api/snapshot'])
    assert.ok(routes.every(route => route.kind === 'exact'))
    assert.equal(provides.length, 1)
    assert.equal(provides[0].name, 'yufan')
    const apiKeys = Object.keys(provides[0].api).sort()
    assert.deepEqual(apiKeys, ['ensureSession', 'getArkState', 'getBalanceState', 'getPriceLock', 'getSessionUsage', 'isLedgerHealthy', 'version'])
    assert.equal(provides[0].api.version, plugin.VERSION)

    const allowedTop = new Set(['sessions', 'on', 'webServer', 'effect', 'provide', 'get'])
    assert.deepEqual([...topAccesses.keys()].filter(key => !allowedTop.has(key)), [])
    assert.equal(topAccesses.has('get') && serviceLookups.length > 0, false, 'disabled config must not resolve any external service')
    assert.equal(topAccesses.has('llm') || topAccesses.has('agents') || topAccesses.has('tools') || topAccesses.has('subagents') || topAccesses.has('http'), false)

    const snapshotRoute = routes.find(route => route.path === '/yufan/api/snapshot')
    const snapshotResponse = await snapshotRoute.resource(new Request('http://localhost/yufan/api/snapshot?sessionId=session-boundary'))
    assert.equal(snapshotResponse.status, 200)
    const snapshotText = await snapshotResponse.text()
    const snapshot = JSON.parse(snapshotText)
    assert.equal(snapshot.schemaVersion, 1)
    assert.equal(snapshot.sessionId, 'session-boundary')
    assertNoSecretMaterial(snapshotText)

    const eventsRoute = routes.find(route => route.path === '/yufan/api/events')
    const chunks = []
    const fakeResponse = {
      headers: null,
      writeHead(_status, headers) { this.headers = headers },
      flushHeaders() {},
      write(chunk) { chunks.push(String(chunk)); return true },
      end() {},
      on() {},
    }
    eventsRoute.handler({ url: '/yufan/api/events?sessionId=session-boundary', on() {} }, fakeResponse)
    const sseData = chunks.find(chunk => chunk.startsWith('data: '))
    assert.ok(sseData, 'SSE route must emit the snapshot payload')
    const sseSnapshot = JSON.parse(sseData.slice('data: '.length))
    assert.equal(sseSnapshot.sessionId, 'session-boundary')
    assertNoSecretMaterial(sseData)

    while (cleanups.length > 0) {
      const entry = cleanups.pop()
      entry.cleanup()
    }
    assert.deepEqual(events, ['session/event'])
    assert.equal(routes.length, 2)
    assert.equal(sessionLookups.includes('session-boundary'), true)
    assert.deepEqual([...topAccesses.keys()].filter(key => !allowedTop.has(key)), [])
  } finally {
    while (cleanups.length > 0) {
      try { cleanups.pop().cleanup() } catch { /* best effort for failed assertions */ }
    }
    if (previousLedgerPath === undefined) delete process.env.DSH_YUFAN_LEDGER_PATH
    else process.env.DSH_YUFAN_LEDGER_PATH = previousLedgerPath
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('static AST audit: imports, ctx capabilities, actions, and outbound primitives stay within the read-only allowlist', () => {
  const root = process.cwd()
  const files = []
  for (const dir of ['src', 'client']) {
    const stack = [path.join(root, dir)]
    while (stack.length > 0) {
      const current = stack.pop()
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) stack.push(full)
        else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(full)
      }
    }
  }
  assert.ok(files.length >= 15)

  const allowedRuntimeModules = new Set([
    'react', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-client-ui-primitives/client',
    'node:crypto', 'node:fs', 'node:os', 'node:path',
  ])
  const allowedTypeOnlyModules = new Set(['node:http'])
  const allowedCtxProps = new Set(['sessions', 'on', 'effect', 'webServer', 'provide', 'get', 'slots', 'inject'])
  const allowedFetchFiles = new Set(['src/api-balance.ts', 'src/api-ark.ts', 'client/store.ts'])
  const fetchFiles = new Set()
  const ctxProps = new Set()
  const calledSignArkActions = []
  const dynamicImports = []
  const runtimeRequireCalls = []
  const forbiddenIdentifiers = new Set([
    'eval', 'Function', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'importScripts', 'Worker', 'SharedWorker',
    'localStorage', 'sessionStorage', 'indexedDB', 'createServer', 'listen',
    'execFile', 'execFileSync', 'execSync', 'spawn', 'spawnSync', 'fork',
  ])
  const visit = (node, callback) => {
    if (node === null || node === undefined) return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, callback)
      return
    }
    if (typeof node.type !== 'string') return
    callback(node)
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue
      if (value !== null && typeof value === 'object') visit(value, callback)
    }
  }

  for (const file of files) {
    const relative = path.relative(root, file).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    const ast = parseAst(text, {
      sourceType: 'module',
      plugins: file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
    })
    visit(ast, node => {
      if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
        const specifier = node.source?.type === 'StringLiteral' ? node.source.value : null
        if (specifier !== null && !specifier.startsWith('.')) {
          const typeOnly = node.importKind === 'type' || node.exportKind === 'type'
          if (typeOnly) {
            assert.ok(allowedRuntimeModules.has(specifier) || allowedTypeOnlyModules.has(specifier), `${relative}: unexpected type-only import ${specifier}`)
          } else {
            assert.ok(allowedRuntimeModules.has(specifier), `${relative}: runtime import outside allowlist: ${specifier}`)
          }
          if (node.type === 'ImportDeclaration' && specifier === 'node:crypto') {
            assert.equal(relative, 'src/api-ark.ts')
            const names = node.specifiers.map(specifierNode => specifierNode.imported?.name).filter(Boolean).sort()
            assert.deepEqual(names, ['createHash', 'createHmac'])
          }
          if (node.type === 'ImportDeclaration' && specifier === 'node:fs') {
            assert.equal(relative, 'src/ledger-store.ts')
            const names = node.specifiers.map(specifierNode => specifierNode.imported?.name).filter(Boolean).sort()
            assert.deepEqual(names, ['mkdirSync', 'readFileSync', 'renameSync', 'rmSync', 'writeFileSync'])
          }
        }
      }
      if (node.type === 'Identifier') {
        if (node.name === 'fetch') fetchFiles.add(relative)
        if (forbiddenIdentifiers.has(node.name)) assert.fail(`${relative}: forbidden identifier ${node.name}`)
      }
      if (node.type === 'CallExpression' || node.type === 'NewExpression') {
        if (node.callee?.type === 'Import') dynamicImports.push(relative)
        if (node.callee?.type === 'Identifier' && node.callee.name === 'require') runtimeRequireCalls.push(relative)
        if (node.callee?.type === 'Identifier' && node.callee.name === 'signArkRequest') {
          const options = node.arguments?.[0]
          assert.ok(options && options.type === 'ObjectExpression', `${relative}: signArkRequest options must be an object literal`)
          const actionProperty = options.properties.find(property => property.type === 'ObjectProperty' && property.key?.type === 'Identifier' && property.key.name === 'action')
          assert.ok(actionProperty && actionProperty.value?.type === 'StringLiteral', `${relative}: Ark action must be a static string literal`)
          calledSignArkActions.push(actionProperty.value.value)
        }
      }
      if (node.type === 'MemberExpression' && !node.computed
        && node.object?.type === 'Identifier' && node.object.name === 'ctx'
        && node.property?.type === 'Identifier') {
        ctxProps.add(node.property.name)
      }
    })
  }
  assert.deepEqual([...fetchFiles].filter(file => !allowedFetchFiles.has(file)), [], `unexpected fetch usage: ${[...fetchFiles].join(', ')}`)
  assert.deepEqual([...fetchFiles].sort(), [...allowedFetchFiles].sort())
  assert.deepEqual([...ctxProps].filter(prop => !allowedCtxProps.has(prop)), [])
  assert.deepEqual(dynamicImports, [])
  assert.deepEqual(runtimeRequireCalls, [])
  assert.deepEqual([...calledSignArkActions].sort(), ['GetInferenceRequestUsage', 'GetInferenceUsage'])
  assert.equal(files.some(file => /child_process/.test(path.relative(root, file))), false)
})
