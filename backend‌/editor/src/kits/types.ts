/** Shared kit types and runtime metadata definitions (publish-safe, zero React/JSON imports). */

import type { InteractionRule } from "@/lib/editorTypes"

export interface ReferenceKitPiece {
  uid?: string
  name?: string
  type?: string
  widgetType?: string
  options?: Record<string, unknown>
  privateData?: Record<string, unknown>
  pieces?: ReferenceKitPiece[]
  groupStatus?: unknown
  [key: string]: unknown
}

export interface KitWidgetState {
  uid?: string
  name?: string
  followBoardStates?: unknown[]
  followDataConditionStates?: unknown[]
  followOwnerWidgetStates?: unknown[]
  [key: string]: unknown
}

export interface ReferenceKitWidget {
  uid?: string
  name?: string
  type?: string
  widgetType?: string
  position?: [number, number]
  size?: [number, number]
  rotate?: [number, number, number] | number
  rotation?: number
  scale?: [number, number]
  opacity?: number
  hidden?: boolean
  locked?: boolean
  state?: string
  states?: KitWidgetState[]
  statesOptions?: Record<string, Record<string, unknown>>
  options?: Record<string, unknown>
  privateData?: Record<string, unknown>
  widgetData?: Record<string, unknown>
  widgets?: ReferenceKitWidget[]
  pieces?: ReferenceKitPiece[]
  pieceData?: ReferenceKitPiece[]
  groupStatus?: unknown
  [key: string]: unknown
}

export interface KitCatalogEntry {
  id: string
  referenceId?: string
  label: string
  thumbnail: string
  category: string
  categories?: string[]
  sourceUrl?: string
  template: string
  widgetTypes: string[]
  familyId: string
  familyLabel: string
}

export interface KitFamily {
  id: string
  label: string
  thumbnail: string
  categories: string[]
  entries: KitCatalogEntry[]
}

export interface KitGroupLockState {
  locked: boolean
  open: boolean
  hidden: boolean
}

export interface KitVisibleWhenClause {
  key: string
  equals?: unknown
  notEquals?: unknown
  oneOf?: readonly unknown[]
  matchesPattern?: string
}

export interface KitVisibleWhen extends KitVisibleWhenClause {
  or?: KitVisibleWhenClause
  and?: KitVisibleWhenClause
}

export interface KitOptionChoice {
  label: string
  value: string | number | boolean
}

export interface KitOptionDefinition {
  key: string
  label: string
  tooltip?: string
  group: string
  tab: string
  type: string
  defaultValue?: unknown
  options?: KitOptionChoice[]
  min?: number
  max?: number
  step?: number
  unit?: string
  hidden?: boolean
  nested?: boolean
  children?: string[]
  visibleWhen?: KitVisibleWhen
}

export interface KitNinePatchInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface KitLayerMeta {
  templateId: string
  familyId?: string
  familyLabel?: string
  label?: string
  thumbnail?: string
  sourceUid?: string
  parentUid?: string
  widgetType: string
  source: ReferenceKitWidget
  transparentBg?: boolean
  borderStyle?: string
  bgImage?: string
  bgFit?: string
  bgBlur?: number
  panelBackgroundImage?: string
  panelBackgroundFillMode?: string
  panelBackgroundBlur?: number
  ninePatch?: KitNinePatchInsets
  activeStateId?: string
  activeTabIndex?: number
  activeItemIndex?: number
  activePageIndex?: number
  selected?: boolean
  popupOpen?: boolean
  closeOnOutside?: boolean
  collapsedNodeKeys?: string[]
  interactionsByState?: Record<string, InteractionRule[]>
  zIndex?: number
}

export interface KitRuntimeOverrides {
  hiddenByLayerId?: Record<string, boolean>
  stateByLayerId?: Record<string, string>
  tabByLayerId?: Record<string, number>
  activeKeyByLayerId?: Record<string, string | number>
  activeIndexByLayerId?: Record<string, number>
  pageByLayerId?: Record<string, number>
  selectedByLayerId?: Record<string, boolean>
  popupOpenByLayerId?: Record<string, boolean>
  collapsedTreeKeysByLayerId?: Record<string, string[]>
  optionsByLayerId?: Record<string, Record<string, unknown>>
  privateDataByLayerId?: Record<string, Record<string, unknown>>
}

export interface KitImportOptions {
  boardWidthPx: number
  boardHeightPx: number
  center?: [number, number, number]
  existingLayers?: { id: string; name?: string; groupId?: string | null }[]
}
