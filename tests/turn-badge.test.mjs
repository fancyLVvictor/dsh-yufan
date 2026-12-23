/**
 * Reproducible presentation checks for compact TurnBadge text and the official
 * HoverCard detail. Fixtures contain only identifiers and aggregate usage/cost
 * values supplied for verification; no message text or credentials are included.
 *
 * Run: npm run build && npm test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const require = createRequire(path.join(process.cwd(), 'package.json'))
const React = require('react')
const TestRenderer = require('react-test-renderer')
const act = TestRenderer.act
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let captured
new Function('window', readFileSync(path.join(process.cwd(), 'dist/client.js'), 'utf8'))({
  __ModuleLoader__: { load(spec) { captured = spec } },
})
assert.equal(captured.id, 'dsh-yufan')

// Test-only stand-in for the official shared-baseline component. The actual
// browser module is never bundled by this plugin; DSH supplies it at runtime.
const hoverCardCalls = []
let useDomHoverCard = false

// DOM test stand-in for official HoverCard inline: focus-visible opens,
// losing focus outside the wrapper closes, Escape closes. It deliberately
// does not read pointer coordinates. Real DSH supplies the actual component.
function HoverCardDomHarness({ anchor, content, inline }) {
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => {
    if (!open || !inline) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [open, inline])
  return React.createElement('span', {
    onFocus: inline
      ? (event) => { if (event.target.matches(':focus-visible')) setOpen(true) }
      : undefined,
    onBlur: inline
      ? (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }
      : undefined,
  }, anchor, open ? content : null)
}
const HoverCardStub = (props) => {
  hoverCardCalls.push(props)
  if (useDomHoverCard) return React.createElement(HoverCardDomHarness, props)
  return React.createElement(React.Fragment, null, props.anchor, props.content)
}
const plugin = captured.factory(id => {
  if (id === 'react') return React
  if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return { HoverCard: HoverCardStub }
  throw new Error(`unexpected client require: ${id}`)
})

const originalFetch = globalThis.fetch

function usageView(totalTokens, requestCount, overrides = {}) {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens,
    reportedTotalTokens: totalTokens,
    requestCount,
    unreportedUsageCount: 0,
    failedAttemptCount: 0,
    abortedAttemptCount: 0,
    otherAttemptCount: 0,
    durationMs: 0,
    averageTokensPerSecond: null,
    ...overrides,
  }
}

function costView(status, amountMicros, pricedRequestCount, unpricedRequestCount) {
  return {
    status,
    currency: 'CNY',
    amountMicros,
    cacheReadMicros: null,
    cacheMissInputMicros: null,
    outputMicros: null,
    pricedRequestCount,
    unpricedRequestCount,
  }
}

function stepView({ turn, step, messageId, usage, amountMicros = null, priceStatus = 'priced' }) {
  return {
    key: `s1:assistant:${messageId}`,
    seq: turn * 1000 + step,
    messageId,
    turn,
    step,
    time: 0,
    durationMs: null,
    provider: 'deepseek',
    model: 'deepseek-flash',
    interrupted: false,
    usage,
    period: 'peak',
    beijingDate: '2026-12-18',
    effectiveDate: null,
    priceStatus,
    priceReason: null,
    amountMicros,
    breakdown: null,
  }
}

function makeTurn({
  turn,
  totalTokens,
  requestCount,
  lastTokens,
  lastAmount,
  cost,
  lastUsage = true,
  unreportedUsageCount = 0,
  buckets = {},
  earlierUsage = usageView(0, 0),
}) {
  const finalMessageId = `msg-turn${turn}-final`
  const earlier = Array.from({ length: requestCount - 1 }, (_, index) => stepView({
    turn,
    step: index + 1,
    messageId: `msg-turn${turn}-${index + 1}`,
    usage: index === 0 ? earlierUsage : usageView(0, 0),
    priceStatus: 'unpriced',
  }))
  const finalUsage = lastUsage ? usageView(lastTokens, 1) : null
  const last = stepView({
    turn,
    step: requestCount,
    messageId: finalMessageId,
    usage: finalUsage,
    amountMicros: lastAmount,
    priceStatus: cost.status === 'priced' || cost.status === 'partial' ? 'priced' : 'unpriced',
  })
  return {
    view: {
      turn,
      openedAt: null,
      closedAt: null,
      usage: usageView(totalTokens, requestCount, { unreportedUsageCount, ...buckets }),
      cost,
      steps: [...earlier, last],
    },
    finalMessageId,
  }
}

// Raw buckets supplied for turn 7 and 18; NormalizedUsage.inputTokens is total
// input (uncached + cacheRead + cacheWrite), so keep that sum consistent.
const turn7Buckets = { inputTokens: 14295 + 3895680 + 0, cacheReadTokens: 3895680, cacheWriteTokens: 0, outputTokens: 25708 }
const turn18Buckets = { inputTokens: 619259 + 28609920 + 0, cacheReadTokens: 28609920, cacheWriteTokens: 0, outputTokens: 61719 }

const turn7 = makeTurn({
  turn: 7,
  totalTokens: 3935683,
  requestCount: 11,
  lastTokens: 371375,
  lastAmount: '11207',
  cost: costView('priced', '362034', 11, 0),
  buckets: turn7Buckets,
})
const turn18 = makeTurn({
  turn: 18,
  totalTokens: 29290898,
  requestCount: 47,
  lastTokens: 674792,
  lastAmount: '27492',
  cost: costView('priced', '1438335', 47, 0),
  buckets: turn18Buckets,
})
const turnBig = makeTurn({
  turn: 22,
  totalTokens: 17230859,
  requestCount: 4,
  lastTokens: 500000,
  lastAmount: '28346',
  cost: costView('priced', '976846', 4, 0),
  buckets: { inputTokens: 17100000, cacheReadTokens: 17000000, cacheWriteTokens: 30859, outputTokens: 130859 },
})
const turnPartial = makeTurn({
  turn: 19,
  totalTokens: 1000,
  requestCount: 2,
  lastTokens: 400,
  lastAmount: '300',
  cost: costView('partial', '500', 1, 1),
})
const turnUnpriced = makeTurn({
  turn: 20,
  totalTokens: 50,
  requestCount: 1,
  lastTokens: 50,
  lastAmount: null,
  cost: costView('unpriced', null, 0, 1),
})
const turnUnreported = makeTurn({
  turn: 21,
  totalTokens: 0,
  requestCount: 1,
  lastTokens: 0,
  lastAmount: null,
  lastUsage: false,
  unreportedUsageCount: 1,
  cost: costView('empty', null, 0, 0),
})

const fixtures = [turn7, turn18, turnBig, turnPartial, turnUnpriced, turnUnreported]
const turns = fixtures.map(fixture => fixture.view)
const stepsByMessageId = Object.fromEntries(turns.flatMap(turn => turn.steps.map(step => [step.messageId, step])))
const turnByMessageId = Object.fromEntries(turns.flatMap(turn => turn.steps.map(step => [step.messageId, turn.turn])))
turnByMessageId['msg-ambiguous'] = null

function snapshot(turnByMessageMap) {
  return {
    schemaVersion: 1,
    generatedAt: 1,
    sessionId: 's1',
    panel: { displayCurrency: 'CNY', panelPosition: '右下', collapsed: false },
    session: {
      sessionId: 's1',
      currentTurn: 22,
      updatedAt: 1,
      usage: usageView(0, 0),
      cost: costView('empty', null, 0, 0),
      turns,
      stepsByMessageId,
      ledgerHealthy: true,
      ...(turnByMessageMap === undefined ? {} : { turnByMessageId: turnByMessageMap }),
    },
    balance: { status: 'disabled', isAvailable: null, balances: [], lastUpdatedAt: null, lastAttemptAt: null, error: null, keySource: null },
    ark: { status: 'disabled', targets: [] },
  }
}

function makeHarness(payload) {
  globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 200 })
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  const records = []
  const ctx = {
    slots: {
      inject(_slot, callback) { return callback() },
      register(options, Component) { records.push({ slot: options.name, options, Component }); return () => {} },
    },
    effect(callback) { callback(); return () => {} },
    get(name) {
      if (name === 'uiSession') return { adapter: { current: { getSnapshot: () => ({ key: 's1' }), subscribe: () => () => {} } } }
      if (name === 'sidebarRight') return { openTab() {} }
      if (name === 'sidebarRightTabs') return { register() { return () => {} } }
      return undefined
    },
    inject(_deps, callback) { callback(ctx) },
  }
  plugin.apply(ctx)
  const Badge = records.find(record => record.slot === 'conversation.chat.assistant-actions').Component
  const Side = records.find(record => record.slot === 'sidebar.right.pane.tab').Component
  return { Badge, Side }
}

function textOf(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || node === undefined) return ''
  return textOf(node.children)
}

function badgeFor(renderer, turn) {
  return renderer.root.find(node => node.props['data-yufan-turn'] === turn && node.props['data-yufan-badge'] === 'ready')
}

function detailFor(renderer, turn, scope = 'turn') {
  return renderer.root.find(node => node.props['data-yufan-detail-card'] === scope && node.props['data-yufan-turn-detail'] === turn)
}

test('compact formatters: 万 tokens, BigInt cents, sub-cent positive amount', () => {
  const { formatTokensInWan, formatMicrosAsMoneyShort, formatMicrosAsMoney, formatTokens } = plugin
  assert.equal(formatTokensInWan(17230859), '1,723.09万')
  assert.equal(formatTokensInWan(8784953), '878.50万')
  assert.equal(formatTokensInWan(9999), '9,999')
  assert.equal(formatTokensInWan(10000), '1.00万')
  assert.equal(formatMicrosAsMoneyShort('976846', 'CNY'), '¥0.98')
  assert.equal(formatMicrosAsMoneyShort('315690', 'CNY'), '¥0.32')
  assert.equal(formatMicrosAsMoneyShort('1', 'CNY'), '<¥0.01')
  assert.equal(formatMicrosAsMoneyShort('4999', 'CNY'), '<¥0.01')
  assert.equal(formatMicrosAsMoneyShort('5000', 'CNY'), '¥0.01')
  assert.equal(formatMicrosAsMoneyShort('0', 'CNY'), '¥0.00')
  assert.equal(formatMicrosAsMoneyShort(null, 'CNY'), '待配置')
  assert.equal(formatMicrosAsMoney('976846', 'CNY'), '¥0.976846')
  assert.equal(formatTokens(17230859), '17,230,859')
})

test('default badges are compact; hover-card markup and aria keep exact turn 7/18 details', async () => {
  try {
    const { Badge } = makeHarness(snapshot(turnByMessageId))
    hoverCardCalls.length = 0
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement('div', null,
        React.createElement(Badge, { sessionId: 's1', messageId: turn7.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: turn18.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: turnBig.finalMessageId }),
      ))
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const badge7 = badgeFor(renderer, 7)
    assert.equal(badge7.props['data-yufan-scope'], 'turn')
    assert.equal(badge7.props.tabIndex, 0)
    assert.equal(badge7.props.role, 'note')
    assert.equal(badge7.props.title, undefined)
    assert.equal(textOf(badge7.children), '鱼饭本轮 393.57万 token · ¥0.36 估算')
    assert.match(badge7.props['aria-label'], /^鱼饭 本轮 393\.57万 token · ¥0\.36 估算。/)
    assert.match(badge7.props['aria-label'], /本轮总 token：3,935,683 token。/)
    assert.match(badge7.props['aria-label'], /精确估算金额：¥0\.362034。/)
    assert.match(badge7.props['aria-label'], /最后一次请求 第 11 步：371,375 token · ¥0\.011207。/)
    assert.match(badge7.props['aria-label'], /金额为本地价格锁估算，以官方账单为准。/)
    const description7 = renderer.root.find(node => node.props.id === badge7.props['aria-describedby'])
    assert.match(textOf(description7.children), /本轮总 token：3,935,683 token。/)
    assert.match(textOf(description7.children), /金额为本地价格锁估算，以官方账单为准。/)

    const card7 = detailFor(renderer, 7)
    assert.equal(card7.props.role, 'tooltip')
    const card7Text = textOf(card7.children)
    for (const expected of [
      '第 7 轮', '共 11 次模型请求', '3,935,683 token', '¥0.362034',
      '未命中输入', '14,295 token', '缓存读取', '3,895,680 token', '缓存写入', '0 token', '输出', '25,708 token',
      '第 11 步', '371,375 token', '¥0.011207', '金额为本地价格锁估算，以官方账单为准。',
    ]) assert.ok(card7Text.includes(expected), `card7 missing ${expected}`)
    assert.match(card7Text, /未命中输入14,295 token/)
    assert.match(card7Text, /缓存读取3,895,680 token/)
    assert.doesNotMatch(card7Text, /393\.57万/)

    const badge18 = badgeFor(renderer, 18)
    assert.equal(textOf(badge18.children), '鱼饭本轮 2,929.09万 token · ¥1.44 估算')
    assert.match(badge18.props['aria-label'], /本轮总 token：29,290,898 token。/)
    const card18Text = textOf(detailFor(renderer, 18).children)
    for (const expected of [
      '第 18 轮', '共 47 次模型请求', '29,290,898 token', '¥1.438335',
      '未命中输入', '619,259 token', '缓存读取', '28,609,920 token', '缓存写入', '0 token', '输出', '61,719 token',
      '第 47 步', '674,792 token', '¥0.027492', '金额为本地价格锁估算，以官方账单为准。',
    ]) assert.ok(card18Text.includes(expected), `card18 missing ${expected}`)

    const badgeBig = badgeFor(renderer, 22)
    assert.equal(textOf(badgeBig.children), '鱼饭本轮 1,723.09万 token · ¥0.98 估算')
    const cardBigText = textOf(detailFor(renderer, 22).children)
    assert.ok(cardBigText.includes('17,230,859 token'))
    assert.ok(cardBigText.includes('¥0.976846'))
    assert.ok(cardBigText.includes('130,859 token'))
    assert.ok(cardBigText.includes('69,141 token'))

    assert.ok(hoverCardCalls.length >= 3)
    for (const call of hoverCardCalls) {
      assert.equal(call.inline, true)
      assert.equal(call.fitContent, true)
      assert.equal(call.openDelayMs, 160)
      assert.ok(call.content !== undefined)
    }

    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('partial, unpriced, unreported and ambiguous states stay explicit in compact mode and detail', async () => {
  try {
    const { Badge } = makeHarness(snapshot(turnByMessageId))
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement('div', null,
        React.createElement(Badge, { sessionId: 's1', messageId: turnPartial.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: turnUnpriced.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: turnUnreported.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: 'msg-ambiguous' }),
      ))
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const partial = badgeFor(renderer, 19)
    assert.equal(textOf(partial.children), '鱼饭本轮 1,000 token · 已计 <¥0.01（部分待配置） 估算')
    const partialText = textOf(detailFor(renderer, 19).children)
    assert.ok(partialText.includes('已计 ¥0.0005（部分待配置）'))
    assert.match(partialText, /部分待配置：已计价 1 次，待配置 1 次。/)
    assert.match(partial.props['aria-label'], /部分待配置/)

    const unpriced = badgeFor(renderer, 20)
    assert.equal(textOf(unpriced.children), '鱼饭本轮 50 token · 待配置 估算')
    const unpricedText = textOf(detailFor(renderer, 20).children)
    assert.ok(unpricedText.includes('待配置'))
    assert.match(unpricedText, /待配置：1 次请求没有可用价格。/)
    assert.doesNotMatch(textOf(unpriced.children), /¥/)

    const unreported = badgeFor(renderer, 21)
    assert.equal(textOf(unreported.children), '鱼饭本轮 未报告 usage · 待配置 估算')
    const unreportedText = textOf(detailFor(renderer, 21).children)
    assert.match(unreportedText, /未报告 usage：没有可用于计价的 usage。/)
    assert.match(unreportedText, /未报告 usage，无法拆分 token 构成。/)

    const ambiguous = renderer.root.find(node => node.props['data-yufan-badge'] === 'ambiguous')
    assert.match(textOf(ambiguous.children), /计量归属不明确/)

    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('anomaly counts are shown only when present, and detail includes last-step interrupt/status notes', async () => {
  try {
    const anomaly = makeTurn({
      turn: 23,
      totalTokens: 1000,
      requestCount: 3,
      lastTokens: 250,
      lastAmount: '300',
      cost: costView('priced', '600', 3, 0),
      buckets: { inputTokens: 750, cacheReadTokens: 500, cacheWriteTokens: 0, outputTokens: 250 },
    })
    anomaly.view.usage.failedAttemptCount = 2
    anomaly.view.usage.abortedAttemptCount = 1
    anomaly.view.usage.otherAttemptCount = 1
    anomaly.view.steps[anomaly.view.steps.length - 1].interrupted = true
    const payload = snapshot({ ...turnByMessageId, [anomaly.finalMessageId]: 23 })
    payload.session.turns = [...payload.session.turns, anomaly.view]
    payload.session.stepsByMessageId = { ...payload.session.stepsByMessageId, [anomaly.finalMessageId]: anomaly.view.steps.at(-1) }
    const { Badge } = makeHarness(payload)
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement('div', null,
        React.createElement(Badge, { sessionId: 's1', messageId: anomaly.finalMessageId }),
      ))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const badge = badgeFor(renderer, 23)
    const card = detailFor(renderer, 23)
    const cardText = textOf(card.children)
    assert.match(cardText, /失败尝试：2 次/)
    assert.match(cardText, /取消\/中断尝试：1 次/)
    assert.match(cardText, /其他异常尝试：1 次/)
    assert.match(cardText, /已提交但被中断的请求：1 次/)
    assert.match(cardText, /该请求已提交但被中断。/)
    assert.ok(cardText.includes('¥0.0003'))
    assert.match(badge.props['aria-label'], /金额为本地价格锁估算，以官方账单为准。/)
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('old snapshots without turnByMessageId still resolve turn from step.turn', async () => {
  try {
    const { Badge } = makeHarness(snapshot(undefined))
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Badge, { sessionId: 's1', messageId: turn7.finalMessageId }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const badge7 = badgeFor(renderer, 7)
    assert.equal(badge7.props['data-yufan-scope'], 'turn')
    assert.equal(textOf(badge7.children), '鱼饭本轮 393.57万 token · ¥0.36 估算')
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('missing turn falls back to an explicitly labelled single request with compact formatting', async () => {
  try {
    const payload = snapshot(turnByMessageId)
    payload.session.turns = payload.session.turns.filter(turn => turn.turn !== 7)
    const { Badge } = makeHarness(payload)
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Badge, { sessionId: 's1', messageId: turn7.finalMessageId }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const badge = badgeFor(renderer, 7)
    assert.equal(badge.props['data-yufan-scope'], 'step')
    assert.equal(textOf(badge.children), '鱼饭单次请求 37.14万 token · ¥0.01 估算')
    const cardText = textOf(renderer.root.find(node => node.props['data-yufan-detail-card'] === 'step').children)
    assert.ok(cardText.includes('单次请求'))
    assert.ok(cardText.includes('371,375 token'))
    assert.ok(cardText.includes('¥0.011207'))
    assert.match(cardText, /不代表本轮汇总/)
    assert.match(badge.props['aria-label'], /单次请求 37\.14万 token · ¥0\.01 估算/)
    assert.match(badge.props['aria-label'], /金额为本地价格锁估算，以官方账单为准。/)
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('DOM: tab stop, aria-describedby, focus opens details, blur and Escape close them', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const dw = dom.window
  const originalMatches = dw.Element.prototype.matches
  dw.Element.prototype.matches = function matches(selector) {
    // jsdom has no :focus-visible implementation; the official HoverCard
    // inline focus path asks the anchor this exact question.
    if (selector === ':focus-visible') return this.ownerDocument.activeElement === this
    return originalMatches.call(this, selector)
  }
  const keys = [
    'window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event',
    'KeyboardEvent', 'FocusEvent', 'MouseEvent', 'MutationObserver', 'DocumentFragment',
    'SVGElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ]
  const saved = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  const defineValue = (key, value) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: true })
  }
  let root
  const previousHoverMode = useDomHoverCard
  try {
    const { Badge } = makeHarness(snapshot(turnByMessageId))
    defineValue('window', dw)
    defineValue('document', dw.document)
    for (const key of keys) {
      if (key === 'window' || key === 'document') continue
      if (typeof dw[key] === 'function' && (key === 'getComputedStyle' || key.startsWith('request') || key.startsWith('cancel'))) {
        defineValue(key, dw[key].bind(dw))
      } else {
        defineValue(key, dw[key])
      }
    }
    useDomHoverCard = true
    const { createRoot } = require('react-dom/client')
    const container = dw.document.getElementById('root')
    await act(async () => {
      root = createRoot(container)
      root.render(React.createElement(Badge, { sessionId: 's1', messageId: turnBig.finalMessageId }))
      await new Promise(resolve => setTimeout(resolve, 50))
    })

    const trigger = container.querySelector('[data-yufan-badge="ready"]')
    assert.ok(trigger, 'badge trigger should render in the DOM')
    assert.equal(trigger.tagName, 'SPAN')
    assert.equal(trigger.tabIndex, 0)
    assert.equal(trigger.getAttribute('role'), 'note')
    assert.equal(trigger.getAttribute('data-yufan-scope'), 'turn')
    assert.equal(trigger.hasAttribute('title'), false)
    const descriptionId = trigger.getAttribute('aria-describedby')
    assert.ok(descriptionId, 'trigger must reference its described-by element')
    const description = dw.document.getElementById(descriptionId)
    assert.ok(description, 'described-by target must exist in the DOM')
    assert.ok(description.textContent.includes('17,230,859 token'))
    assert.ok(description.textContent.includes('¥0.976846'))
    assert.ok(description.textContent.includes('金额为本地价格锁估算，以官方账单为准。'))
    assert.ok(trigger.getAttribute('aria-label').includes('本轮 1,723.09万 token · ¥0.98 估算'))
    assert.ok(trigger.getAttribute('aria-label').includes('¥0.976846'))
    assert.equal(container.querySelector('[data-yufan-detail-card]'), null, 'details start closed')

    await act(async () => {
      trigger.focus()
      await Promise.resolve()
    })
    assert.equal(dw.document.activeElement, trigger)
    let card = container.querySelector('[data-yufan-detail-card="turn"]')
    assert.ok(card, 'focus-visible should open the detail region')
    assert.ok(card.textContent.includes('17,230,859 token'))
    assert.ok(card.textContent.includes('¥0.976846'))
    assert.ok(card.textContent.includes('未命中输入'))
    assert.ok(card.textContent.includes('缓存读取'))
    assert.ok(card.textContent.includes('输出'))
    assert.ok(card.textContent.includes('金额为本地价格锁估算，以官方账单为准。'))

    await act(async () => {
      dw.dispatchEvent(new dw.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    assert.equal(container.querySelector('[data-yufan-detail-card]'), null, 'Escape closes the detail region')

    await act(async () => {
      trigger.blur()
      trigger.focus()
      await Promise.resolve()
    })
    assert.ok(container.querySelector('[data-yufan-detail-card="turn"]'), 'blur then focus reopens the detail region')

    await act(async () => {
      trigger.blur()
      await Promise.resolve()
    })
    assert.equal(container.querySelector('[data-yufan-detail-card]'), null, 'blur closes the detail region')
  } finally {
    useDomHoverCard = previousHoverMode
    if (root) await act(async () => { root.unmount() })
    for (const key of keys) {
      const descriptor = saved.get(key)
      if (descriptor === undefined) delete globalThis[key]
      else Object.defineProperty(globalThis, key, descriptor)
    }
    globalThis.fetch = originalFetch
    dw.close()
  }
})

test('balance auth-denied panel copy follows keySource, stays single, and uses secondary tone', async () => {
  const cases = [
    {
      keySource: 'host-credential',
      expected: '当前为 DSH 应用托管凭据，DeepSeek 余额接口拒绝该凭据；Token 统计不受影响。如需余额，请在插件配置填写独立的 DeepSeek API Key（sk- 开头），保存后自动重试。',
    },
    {
      keySource: 'plugin-settings',
      expected: '配置的 DeepSeek API Key 无效或已过期（401/403），请更新后重试。',
    },
  ]
  try {
    for (const item of cases) {
      const payload = snapshot(turnByMessageId)
      payload.balance = {
        status: 'auth-denied', isAvailable: null, balances: [], lastUpdatedAt: null,
        lastAttemptAt: 1, error: 'auth-denied', keySource: item.keySource,
      }
      const { Side } = makeHarness(payload)
      let renderer
      await act(async () => {
        renderer = TestRenderer.create(React.createElement(Side, {
          sessionId: 's1',
          useTabInfo: () => ({ tab: { visible: true, actions: { close() {} } } }),
        }))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      const section = renderer.root.find(node => node.props['data-yufan-section'] === 'balance')
      const sectionText = textOf(section.children)
      assert.ok(sectionText.includes(item.expected))
      assert.equal(sectionText.includes('可用状态未知'), false)
      assert.equal(sectionText.includes('未返回 balance_infos'), false)
      const notice = renderer.root.find(node => node.props['data-yufan-balance-auth-error'] === 'true')
      assert.equal(notice.props.style.color, 'var(--dsw-alias-label-secondary)')
      await act(async () => { renderer.unmount() })
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('balance HTTP 5xx stays warning-toned, keeps prior balances and appends the history note', async () => {
  try {
    const payload = snapshot(turnByMessageId)
    payload.balance = {
      status: 'error', isAvailable: true,
      balances: [{ currency: 'CNY', totalBalance: '12.34', grantedBalance: '0.00', toppedUpBalance: '12.34' }],
      lastUpdatedAt: 1, lastAttemptAt: 2, error: 'HTTP 503', keySource: 'plugin-settings',
    }
    const { Side } = makeHarness(payload)
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Side, {
        sessionId: 's1',
        useTabInfo: () => ({ tab: { visible: true, actions: { close() {} } } }),
      }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    const section = renderer.root.find(node => node.props['data-yufan-section'] === 'balance')
    const sectionText = textOf(section.children)
    assert.ok(sectionText.includes('余额可用'))
    assert.ok(sectionText.includes('CNY 12.34'))
    const errorLine = renderer.root.find(node => node.props['data-yufan-balance-error'] === 'error')
    assert.equal(errorLine.props.style.color, 'var(--dsw-alias-state-warn-primary)')
    assert.match(textOf(errorLine.children), /查询失败：HTTP 503；上方为上次成功结果。/)
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('unknown-model detail note appears only for unpriced unknown-model steps and is plain text', async () => {
  try {
    const rawUnknownModel = 'deepseek-<img src=x-preview>'
    const unknown = makeTurn({
      turn: 24,
      totalTokens: 1200,
      requestCount: 1,
      lastTokens: 1200,
      lastAmount: null,
      cost: costView('unpriced', null, 0, 1),
      buckets: { inputTokens: 1100, cacheReadTokens: 200, cacheWriteTokens: 0, outputTokens: 100 },
    })
    const unknownStep = unknown.view.steps[0]
    unknownStep.model = rawUnknownModel
    unknownStep.priceStatus = 'unpriced'
    unknownStep.priceReason = 'unknown-model'
    unknownStep.amountMicros = null
    const payload = snapshot({ ...turnByMessageId, [unknown.finalMessageId]: 24 })
    payload.session.turns = [...payload.session.turns, unknown.view]
    payload.session.stepsByMessageId = { ...payload.session.stepsByMessageId, [unknown.finalMessageId]: unknownStep }
    const { Badge, Side } = makeHarness(payload)
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement('div', null,
        React.createElement(Badge, { sessionId: 's1', messageId: unknown.finalMessageId }),
        React.createElement(Badge, { sessionId: 's1', messageId: turn7.finalMessageId }),
        React.createElement(Side, {
          sessionId: 's1',
          useTabInfo: () => ({ tab: { visible: true, actions: { close() {} } } }),
        }),
      ))
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const unknownCard = detailFor(renderer, 24)
    const unknownCardText = textOf(unknownCard.children)
    assert.ok(unknownCardText.includes(`未识别模型：${rawUnknownModel}，金额待配置`))
    const unknownCardNotes = unknownCard.findAll(node => node.props['data-yufan-unknown-model'] === '')
    assert.equal(unknownCardNotes.length, 1)
    assert.equal(unknownCardNotes[0].props.style.color, 'var(--dsw-alias-label-secondary)')

    const turnsSection = renderer.root.find(node => node.props['data-yufan-section'] === 'turns')
    const turnsText = textOf(turnsSection.children)
    assert.ok(turnsText.includes(`未识别模型：${rawUnknownModel}，金额待配置`))
    const unknownRows = turnsSection.findAll(node => node.props['data-yufan-unknown-model'] === '')
    assert.equal(unknownRows.length, 1, 'only the unknown-model turn may show the new notice')
    assert.equal(unknownRows[0].props.style.color, 'var(--dsw-alias-label-secondary)')

    const pricedCard = detailFor(renderer, 7)
    assert.equal(textOf(pricedCard.children).includes('未识别模型：'), false)
    assert.equal(renderer.root.findAll(node => node.type === 'img').length, 0)
    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('coverage summary shows subagent rollup, today all-session total, and unpriced auxiliary-call counts', async () => {
  try {
    const payload = snapshot(turnByMessageId)
    payload.related = {
      subagentCount: 4,
      usage: usageView(265000, 2, {
        inputTokens: 250000,
        cacheReadTokens: 100000,
        outputTokens: 15000,
      }),
      cost: costView('priced', '2984831', 2, 0),
    }
    payload.today = {
      beijingDate: '2026-12-24',
      currency: 'CNY',
      cost: costView('partial', '3400000', 300, 10),
      requestCount: 310,
      sessionCount: 6,
    }
    payload.auxiliary = {
      session: { searchLlmRequests: 57, titleLlmRequests: 0 },
      today: { searchLlmRequests: 282, titleLlmRequests: 1 },
    }
    const { Side } = makeHarness(payload)
    let renderer
    await act(async () => {
      renderer = TestRenderer.create(React.createElement(Side, {
        sessionId: 's1',
        useTabInfo: () => ({ tab: { visible: true, actions: { close() {} } } }),
      }))
      await new Promise(resolve => setTimeout(resolve, 20))
    })

    const coverage = renderer.root.find(node => node.props['data-yufan-section'] === 'coverage')
    const coverageText = textOf(coverage.children)
    assert.ok(coverageText.includes('含子代理合计'))
    assert.ok(coverageText.includes('主会话 + 4 个子代理'))
    assert.ok(coverageText.includes('总 265,000 token（输入 250,000 · 输出 15,000）'))
    assert.ok(coverageText.includes('¥2.984831'))
    assert.ok(coverageText.includes('今日已计量（全部会话）'))
    assert.ok(coverageText.includes('2026-12-24 · 北京时间'))
    assert.ok(coverageText.includes('覆盖 6 个会话 · 310 条价格锁（10 条待配置）'))
    assert.ok(coverageText.includes('¥3.40'))
    const auxiliaryNote = coverage.find(node => node.props['data-yufan-auxiliary-note'] === '')
    const auxiliaryText = textOf(auxiliaryNote.children)
    assert.ok(auxiliaryText.includes('本会话累计 57 次服务端联网搜索'))
    assert.ok(auxiliaryText.includes('今日全部会话 282 次服务端联网搜索、1 次标题生成'))
    assert.ok(auxiliaryText.includes('没有响应 usage'))
    assert.equal(auxiliaryNote.props.style.color, 'var(--dsw-alias-state-warn-primary)')

    await act(async () => { renderer.unmount() })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test.after(() => {
  globalThis.fetch = originalFetch
})
