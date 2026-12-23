/**
 * Local type surface for the official DSH Web module supplied by the shared
 * client baseline at runtime. Only the HoverCard props used by TurnBadge are
 * declared here; no UI primitives source is copied into this plugin.
 */
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { ReactElement, ReactNode, RefObject } from 'react'

  export function HoverCard(props: {
    anchor: ReactNode
    content: ReactNode
    openDelayMs?: number
    disabled?: boolean
    grouped?: boolean
    variant?: 'compact' | 'preview'
    widthAnchorRef?: RefObject<HTMLElement | null>
    inline?: boolean
    fitContent?: boolean
    side?: 'end' | 'start'
    gap?: number
    surface?: 'dark' | 'theme'
  }): ReactElement
}
