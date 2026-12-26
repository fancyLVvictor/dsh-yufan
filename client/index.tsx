/**
 * Client plugin entry:
 * - conversation.composer.dock: always-present compact 鱼饭 trigger inside the dialog layout.
 * - sidebar.right.pane.tab: official docked right-sidebar tab hosting the full read-only details.
 * - conversation.chat.assistant-actions: per-answer token badge (unchanged).
 * No Portal, fixed coordinates, custom drag, or Harness Client runtime imports are used.
 */

import * as React from 'react'
import { YufanDock, YufanSidePanel, type ActiveSessionSource } from './YufanPanel.js'
import { YufanClient } from './store.js'
import { TurnBadge } from './TurnBadge.js'

export {
  formatCacheHitRate,
  formatMicrosAsMoney,
  formatMicrosAsMoneyFixed,
  formatMicrosAsMoneyShort,
  formatTokens,
  formatTokensInWan,
} from './store.js'
export { YufanClient }

const YUFAN_TAB_ID = 'dsh-yufan'
const YUFAN_TAB_KIND = 'yufan'

interface SlotRegistrationOptions {
  name: string
  id: string
  order?: number
  label?: string
}

interface SlotRegistrationOptionsWithKey {
  name: string
  key: string
}

interface ClientSlots {
  inject(slot: string, callback: () => SlotRegistrationEffect): () => void
  register(options: SlotRegistrationOptions | SlotRegistrationOptionsWithKey, component: (props: Record<string, unknown>) => React.ReactNode): SlotRegistrationEffect
}

type SlotRegistrationEffect = (() => void) | Iterable<() => void> | void

interface ClientContext {
  slots: ClientSlots
  effect?(callback: () => void | (() => void), label?: string): () => unknown
  get?(name: string): unknown
  inject?(dependencies: string[], callback: (scope: ClientContext) => void): unknown
}

interface UiSessionCurrent {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

interface SidebarRightTabsLike {
  register(definition: {
    id: string
    kind: string
    title: (address?: string) => string
    guide?: readonly {
      id: string
      order: number
      title: () => string
      description?: () => string
    }[]
  }): () => void
}

interface SidebarRightLike {
  openTab(kind: string): void
  isExpanded?(): boolean
  toggleExpanded?(): void
}

interface TabInfoLike {
  tab: {
    visible?: boolean
    actions: {
      close(): void
    }
  }
}

export const inject = ['slots']

function getService<T>(ctx: ClientContext, name: string): T | undefined {
  if (typeof ctx.get !== 'function') return undefined
  const service: unknown = ctx.get(name)
  return service !== null && service !== undefined ? service as T : undefined
}

function resolveUiSessionCurrent(ctx: ClientContext): UiSessionCurrent | null {
  const service = getService<{ adapter?: { current?: unknown } }>(ctx, 'uiSession')
  const current = service?.adapter?.current
  if (typeof current !== 'object' || current === null) return null
  const candidate = current as Partial<UiSessionCurrent>
  return typeof candidate.getSnapshot === 'function' && typeof candidate.subscribe === 'function'
    ? candidate as UiSessionCurrent
    : null
}

/**
 * Read the active main Session through the official uiSession binding source.
 * No sessionId is guessed; slot-provided sessionId remains the primary source.
 */
function createActiveSessionSource(ctx: ClientContext): ActiveSessionSource {
  return {
    getSnapshot() {
      const current = resolveUiSessionCurrent(ctx)
      if (current === null) return null
      try {
        const binding: unknown = current.getSnapshot()
        if (typeof binding !== 'object' || binding === null) return null
        const key = (binding as { key?: unknown }).key
        return typeof key === 'string' && key.length > 0 ? key : null
      } catch {
        return null
      }
    },
    subscribe(listener: () => void): () => void {
      const current = resolveUiSessionCurrent(ctx)
      if (current === null) return () => {}
      try {
        return current.subscribe(listener)
      } catch {
        return () => {}
      }
    },
  }
}

/** Register the 鱼饭 page type in the official right-sidebar tab registry. */
function installSidebarTabType(scope: ClientContext): void {
  const tabs = getService<SidebarRightTabsLike>(scope, 'sidebarRightTabs')
  if (tabs === undefined || typeof tabs.register !== 'function') return
  const definition = {
    id: YUFAN_TAB_ID,
    kind: YUFAN_TAB_KIND,
    title: () => '鱼饭',
    guide: [{
      id: 'overview',
      order: 90,
      title: () => '鱼饭',
      description: () => '只读查看本轮与会话的 token、估算金额与官方对账。',
    }],
  }
  const register = (): (() => void) => tabs.register(definition)
  if (typeof scope.effect === 'function') scope.effect(register, 'yufan: right sidebar tab type')
  else register()
}

export function apply(ctx: ClientContext): void {
  const client = new YufanClient()
  const activeSession = createActiveSessionSource(ctx)

  let dockTrigger: HTMLButtonElement | null = null
  const rememberDockTrigger = (element: HTMLButtonElement | null): void => {
    dockTrigger = element
  }
  const restoreDockFocus = (): void => {
    setTimeout(() => {
      if (dockTrigger !== null) dockTrigger.focus()
    }, 0)
  }
  const openSidePanel = (): void => {
    const sidebar = getService<SidebarRightLike>(ctx, 'sidebarRight')
    if (sidebar === undefined || typeof sidebar.openTab !== 'function') return
    try {
      sidebar.openTab(YUFAN_TAB_KIND)
    } catch {
      // The right-sidebar service can still be activating; the dock remains usable.
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => { client.dispose() }, 'yufan: client snapshot channels')
  }

  // Inline trigger participates in the composer dock's flex layout; it never portals out.
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock',
    id: 'yufan.dock',
    order: 20,
    label: '鱼饭',
  }, (props) => (
    <YufanDock
      client={client}
      activeSession={activeSession}
      sessionId={typeof props.sessionId === 'string' ? props.sessionId : undefined}
      onOpenPanel={openSidePanel}
      onTriggerElement={rememberDockTrigger}
    />
  )))

  // The official sidebar seat receives the complete detail view via its keyed tab body.
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: YUFAN_TAB_ID,
  }, (props) => {
    const useTabInfo = props.useTabInfo as (() => TabInfoLike) | undefined
    if (typeof useTabInfo !== 'function') return null
    const info = useTabInfo()
    const closePanel = (): void => {
      try {
        info.tab.actions.close()
      } catch {
        // The host may already have closed the tab.
      }
      restoreDockFocus()
    }
    const collapsePanel = (): void => {
      const sidebar = getService<SidebarRightLike>(ctx, 'sidebarRight')
      if (sidebar?.isExpanded?.() === true && typeof sidebar.toggleExpanded === 'function') {
        try {
          sidebar.toggleExpanded()
        } catch {
          // Keep the dock reachable even if the host refused the collapse.
        }
      }
      restoreDockFocus()
    }
    return (
      <YufanSidePanel
        client={client}
        activeSession={activeSession}
        sessionId={typeof props.sessionId === 'string' ? props.sessionId : undefined}
        visible={info.tab.visible !== false}
        onClose={closePanel}
        onCollapse={collapsePanel}
      />
    )
  }))

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'yufan.turn-badge',
    order: 30,
  }, (props) => (
    <TurnBadge
      client={client}
      sessionId={typeof props.sessionId === 'string' ? props.sessionId : undefined}
      messageId={typeof props.messageId === 'string' ? props.messageId : undefined}
    />
  )))

  // Wait for the official right-sidebar services without changing manifest inject relationships.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope) => {
      installSidebarTabType(scope)
    })
  } else {
    installSidebarTabType(ctx)
  }
}
