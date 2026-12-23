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

const require = createRequire(path.join(process.cwd(), 'package.json'))
const { parse: parseAst } = require('@babel/parser')

const hostPlugin = await import(pathToFileURL(path.join(process.cwd(), 'dist/index.js')).href)

const FAKE_SECRET = 'sk-test-yufan-audit-not-a-real-key'
const ALL_SECRETS = [FAKE_SECRET]
const SECRET_HEADER_MARKERS = ['Authorization', 'Signature=', 'X-Date', 'X-Content-Sha256', 'Bearer ']

function assertNoSecretMaterial(value, secrets = ALL_SECRETS) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secrets) assert.equal(text.includes(secret), false, 'credential material leaked into state/payload')
  for (const marker of SECRET_HEADER_MARKERS) assert.equal(text.includes(marker), false, `header material leaked: ${marker}`)
}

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
    displayCurrency: 'CNY', customPriceTables: [], panelPosition: '右下', collapsed: false,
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
    assert.deepEqual(apiKeys, ['ensureSession', 'getPriceLock', 'getSessionUsage', 'isLedgerHealthy', 'version'])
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
  assert.ok(files.length >= 14)

  const allowedRuntimeModules = new Set([
    'react', '@deepseek-ai/schemastery', '@deepseek-ai/dsh-client-ui-primitives/client',
    'node:fs', 'node:os', 'node:path',
  ])
  const allowedTypeOnlyModules = new Set(['node:http'])
  const allowedCtxProps = new Set(['sessions', 'on', 'effect', 'webServer', 'provide', 'get', 'slots', 'inject'])
  const allowedFetchFiles = new Set(['client/store.ts'])
  const fetchFiles = new Set()
  const ctxProps = new Set()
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
  assert.equal(files.some(file => /child_process/.test(path.relative(root, file))), false)
})
