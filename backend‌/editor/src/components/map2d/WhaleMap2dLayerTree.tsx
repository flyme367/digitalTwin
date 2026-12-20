import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Flame,
  Folder,
  FolderOpen,
  Globe,
  Hexagon,
  Image,
  Layers,
  Lock,
  LockOpen,
  Map as MapIcon,
  MapPin,
  MoveRight,
  Plus,
  Route,
  Ruler,
  Shield,
  Spline,
  Trash2,
  Waves,
  Wind,
  Circle,
  Boxes,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import {
  CHINA_ADMIN_PROVINCES,
  countChinaAdminNodes,
  findChinaRegionByCode,
} from "@/lib/chinaAdminCatalog"
import type { EditableLayer } from "@/lib/editorTypes"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import {
  computeLayerTreeChildCount,
  countLoadedDistricts,
  getWhaleMapImageryLayerLabel,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
  type DynamicDistrictNode,
  type Map2dSelectedTarget,
  type WhaleMap2dConfig,
} from "@/lib/whaleMap2dRuntime"

export { computeLayerTreeChildCount, type DynamicDistrictNode }

export type DrillBreadcrumbItem = {
  adcode: string
  name: string
  pos?: readonly [number, number]
}

const CITY_DISTRICT_CACHE = new Map<string, DynamicDistrictNode[]>()
const CITY_DISTRICT_IN_FLIGHT = new Map<string, Promise<DynamicDistrictNode[]>>()

function extractFeatureCenter(
  props: Record<string, unknown> | undefined,
  geometry: Record<string, unknown> | undefined,
): readonly [number, number] | undefined {
  const fromProp = props?.center ?? props?.centroid
  if (
    Array.isArray(fromProp) &&
    fromProp.length >= 2 &&
    typeof fromProp[0] === "number" &&
    typeof fromProp[1] === "number" &&
    Number.isFinite(fromProp[0]) &&
    Number.isFinite(fromProp[1])
  ) {
    return [fromProp[0], fromProp[1]]
  }
  const coords = geometry?.coordinates
  if (!Array.isArray(coords)) return undefined
  const firstRing =
    geometry?.type === "Polygon"
      ? coords[0]
      : geometry?.type === "MultiPolygon" && Array.isArray(coords[0])
        ? coords[0][0]
        : undefined
  if (!Array.isArray(firstRing) || firstRing.length === 0) return undefined
  let sx = 0
  let sy = 0
  let count = 0
  for (const pt of firstRing) {
    if (
      Array.isArray(pt) &&
      pt.length >= 2 &&
      typeof pt[0] === "number" &&
      typeof pt[1] === "number" &&
      Number.isFinite(pt[0]) &&
      Number.isFinite(pt[1])
    ) {
      sx += pt[0]
      sy += pt[1]
      count += 1
    }
  }
  if (count === 0) return undefined
  return [sx / count, sy / count]
}

/** Parses level-3 district/county nodes from a `/api/map2d/geo/{city_adcode}` GeoJSON payload. */
export function parseDistrictFeaturesFromGeoJson(
  raw: unknown,
  excludeAdcode?: string,
): DynamicDistrictNode[] {
  if (!raw || typeof raw !== "object") return []
  const fc = raw as { features?: unknown }
  if (!Array.isArray(fc.features)) return []
  const out: DynamicDistrictNode[] = []
  const seen = new Set<string>()
  for (const item of fc.features) {
    if (!item || typeof item !== "object") continue
    const feat = item as {
      properties?: Record<string, unknown>
      geometry?: Record<string, unknown>
    }
    const props = feat.properties
    const rawCode = props?.adcode
    const adcode =
      typeof rawCode === "string" || typeof rawCode === "number" ? String(rawCode).trim() : ""
    const rawName = props?.name ?? props?.NAME_ZH ?? props?.NAME
    const name = typeof rawName === "string" ? rawName.trim() : ""
    if (!adcode || !name || adcode === "100000_JD") continue
    if (excludeAdcode && adcode === excludeAdcode) continue
    if (seen.has(adcode)) continue
    seen.add(adcode)
    const pos = extractFeatureCenter(props, feat.geometry)
    out.push({ adcode, name, pos })
  }
  return out
}

/** Fetches level-3 district features for `cityAdcode` with in-memory cache and in-flight dedup. */
export async function fetchCityDistricts(cityAdcode: string): Promise<DynamicDistrictNode[]> {
  const key = cityAdcode.trim()
  if (!/^\d{6}$/.test(key)) return []
  const cached = CITY_DISTRICT_CACHE.get(key)
  if (cached) return cached
  const pending = CITY_DISTRICT_IN_FLIGHT.get(key)
  if (pending) return pending

  const req = fetch(`/api/map2d/geo/${encodeURIComponent(key)}`, {
    credentials: "same-origin",
  })
    .then(async (resp) => {
      if (resp.status === 404) {
        CITY_DISTRICT_CACHE.set(key, [])
        return []
      }
      if (!resp.ok) {
        return []
      }
      const json: unknown = await resp.json()
      const parsed = parseDistrictFeaturesFromGeoJson(json, key)
      CITY_DISTRICT_CACHE.set(key, parsed)
      return parsed
    })
    .catch(() => [])
    .finally(() => {
      CITY_DISTRICT_IN_FLIGHT.delete(key)
    })
  CITY_DISTRICT_IN_FLIGHT.set(key, req)
  return req
}

/** Builds a clickable drill-down breadcrumb trail (`全国 > 浙江省 > 杭州市 > 西湖区`). */
export function buildDrillBreadcrumb(
  activeAdcode?: string,
  loadedDistrictsByCity: Record<string, readonly DynamicDistrictNode[]> = {},
  activeAdcodeName?: string,
): DrillBreadcrumbItem[] {
  const code = (activeAdcode ?? "").trim()
  if (
    !code ||
    code === "100000" ||
    code === "china" ||
    code === "world" ||
    code === "usa" ||
    code === "custom"
  ) {
    return []
  }
  const crumbs: DrillBreadcrumbItem[] = [{ adcode: "100000", name: "全国", pos: [104.2, 35.8] }]
  const exact = findChinaRegionByCode(code)
  if (exact) {
    if (exact.province && String(exact.province.code) !== code) {
      crumbs.push({
        adcode: String(exact.province.code),
        name: exact.province.name,
        pos: exact.province.pos,
      })
    }
    crumbs.push({ adcode: String(exact.code), name: exact.name, pos: exact.pos })
    return crumbs
  }
  if (/^\d{6}$/.test(code)) {
    const provCode = `${code.slice(0, 2)}0000`
    const cityCode = `${code.slice(0, 4)}00`
    const prov = findChinaRegionByCode(provCode)
    if (prov) {
      crumbs.push({ adcode: String(prov.code), name: prov.name, pos: prov.pos })
    }
    const city = cityCode !== provCode ? findChinaRegionByCode(cityCode) : null
    if (city) {
      crumbs.push({ adcode: String(city.code), name: city.name, pos: city.pos })
    }
    const loadedMatch = loadedDistrictsByCity[cityCode]?.find((d) => d.adcode === code)
    const explicitName = activeAdcodeName?.trim() || ""
    crumbs.push({
      adcode: code,
      name: loadedMatch?.name ?? (explicitName && explicitName !== code ? explicitName : code),
      pos: loadedMatch?.pos ?? city?.pos ?? prov?.pos,
    })
  }
  return crumbs
}

export type WhaleMap2dLayerTreeProps = {
  layer: EditableLayer
  search: string
  disabled?: boolean
  /** Defaults to `true` for standalone SSR tests; pass `false` in live edit mode to match ShanHaiBi's compact tree. */
  defaultExpandAdmin?: boolean
  selectedTarget: Map2dSelectedTarget
  onSelectTarget: (target: Map2dSelectedTarget) => void
  onSelectTool?: (tool: WhaleMap2dPlotTool) => void
  onUpdateLayerConfig: (layerId: string, nextWidgetConfig: EditableLayer["widgetConfig"]) => void
  onSelectRegion?: (adcode: string, name: string, pos?: readonly [number, number]) => void
  initialDistrictsByCity?: Record<string, readonly DynamicDistrictNode[]>
  initialExpandedCities?: readonly string[]
}

type FlatAdminRow = {
  id: string
  depth: number
  adcode: string
  name: string
  pos?: readonly [number, number]
  isProvince: boolean
  isCity?: boolean
  expanded?: boolean
  loading?: boolean
  childCount?: number
  provinceCode?: number
  parentCityCode?: string
}

export function WhaleMap2dLayerTree({
  layer,
  search,
  disabled = false,
  defaultExpandAdmin = true,
  selectedTarget,
  onSelectTarget,
  onSelectTool,
  onUpdateLayerConfig,
  onSelectRegion,
  initialDistrictsByCity,
  initialExpandedCities,
}: WhaleMap2dLayerTreeProps) {
  const cfg = readWhaleMap2dConfig(layer)
  const treeRef = useRef<HTMLDivElement | null>(null)
  const pendingScrollAdcodeRef = useRef<string | null>(null)
  const lastSyncedAdcodeRef = useRef<string | null>(null)
  const initialDistrictsRef = useRef(initialDistrictsByCity)
  useEffect(() => {
    initialDistrictsRef.current = initialDistrictsByCity
  }, [initialDistrictsByCity])
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    const set = new Set(["scene", "service", "plot", "markers", "flylines"])
    if ((cfg.elements?.length ?? 0) > 0) {
      set.add("elements")
    }
    const code = (cfg.activeAdcode ?? "").trim()
    if (defaultExpandAdmin || (/^\d{6}$/.test(code) && code !== "100000")) {
      set.add("admin-china")
    }
    return set
  })
  const prevElementCountRef = useRef(cfg.elements?.length ?? 0)
  useEffect(() => {
    const nextCount = cfg.elements?.length ?? 0
    if (nextCount > prevElementCountRef.current) {
      setExpandedGroups((prev) => {
        if (prev.has("elements")) return prev
        const next = new Set(prev)
        next.add("elements")
        return next
      })
    }
    prevElementCountRef.current = nextCount
  }, [cfg.elements?.length])
  const [expandedProvinces, setExpandedProvinces] = useState<Set<number>>(() => {
    const initial = new Set<number>()
    const code = (cfg.activeAdcode ?? "").trim()
    if (/^\d{6}$/.test(code) && code !== "100000") {
      initial.add(Number(`${code.slice(0, 2)}0000`))
    }
    return initial
  })
  const [expandedCities, setExpandedCities] = useState<Set<string>>(() => {
    const initial = new Set<string>(initialExpandedCities ?? [])
    const code = (cfg.activeAdcode ?? "").trim()
    if (/^\d{6}$/.test(code) && !code.endsWith("0000")) {
      const cityCode = code.endsWith("00") ? code : `${code.slice(0, 4)}00`
      if (cityCode !== `${code.slice(0, 2)}0000`) {
        initial.add(cityCode)
      }
    }
    return initial
  })
  const [districtsByCity, setDistrictsByCity] = useState<
    Record<string, readonly DynamicDistrictNode[]>
  >(() => initialDistrictsByCity ?? {})
  const [loadingCities, setLoadingCities] = useState<Set<string>>(() => new Set())
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState("")

  const q = search.trim().toLowerCase()
  const hiddenGroups = useMemo(() => new Set(cfg.hiddenGroups ?? []), [cfg.hiddenGroups])
  const lockedGroups = useMemo(() => new Set(cfg.lockedGroups ?? []), [cfg.lockedGroups])
  const drillDisabled = useMemo(
    () => new Set(cfg.drillDisabledAdcodes ?? []),
    [cfg.drillDisabledAdcodes],
  )
  const adminCounts = useMemo(() => countChinaAdminNodes(), [])

  const ensureCityDistricts = useCallback((cityAdcode: string) => {
    if (!/^\d{6}$/.test(cityAdcode) || !cityAdcode.endsWith("00")) return
    if (CITY_DISTRICT_CACHE.has(cityAdcode)) {
      const cached = CITY_DISTRICT_CACHE.get(cityAdcode) ?? []
      setDistrictsByCity((prev) => (prev[cityAdcode] ? prev : { ...prev, [cityAdcode]: cached }))
      return
    }
    setLoadingCities((prev) => {
      if (prev.has(cityAdcode)) return prev
      const next = new Set(prev)
      next.add(cityAdcode)
      return next
    })
    void fetchCityDistricts(cityAdcode).then((list) => {
      setDistrictsByCity((prev) => ({ ...prev, [cityAdcode]: list }))
      setLoadingCities((prev) => {
        if (!prev.has(cityAdcode)) return prev
        const next = new Set(prev)
        next.delete(cityAdcode)
        return next
      })
    })
  }, [])

  // Bidirectional sync: only react when `activeAdcode` actually changes so manual user
  // collapsing/expanding of other cities never yanks scroll or fights the user.
  useEffect(() => {
    const code = (cfg.activeAdcode ?? "").trim()
    if (lastSyncedAdcodeRef.current === code) return
    lastSyncedAdcodeRef.current = code
    if (!/^\d{6}$/.test(code) || code === "100000") {
      pendingScrollAdcodeRef.current = null
      return
    }
    const provCode = Number(`${code.slice(0, 2)}0000`)
    const prov = CHINA_ADMIN_PROVINCES.find((p) => p.code === provCode)
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setExpandedGroups((prev) => {
        if (prev.has("scene") && prev.has("service") && prev.has("admin-china")) return prev
        const next = new Set(prev)
        next.add("scene")
        next.add("service")
        next.add("admin-china")
        return next
      })
      if (prov) {
        setExpandedProvinces((prev) => {
          if (prev.has(prov.code)) return prev
          const next = new Set(prev)
          next.add(prov.code)
          return next
        })
      }
      if (!code.endsWith("0000")) {
        const cityCode = code.endsWith("00") ? code : `${code.slice(0, 4)}00`
        if (cityCode !== String(provCode)) {
          setExpandedCities((prev) => {
            if (prev.has(cityCode)) return prev
            const next = new Set(prev)
            next.add(cityCode)
            return next
          })
          if (!initialDistrictsRef.current?.[cityCode]) {
            ensureCityDistricts(cityCode)
          }
        }
      }
    })
    pendingScrollAdcodeRef.current = code
    return () => {
      cancelled = true
    }
  }, [cfg.activeAdcode, ensureCityDistricts])

  // Run scrollIntoView once the target `[data-adcode]` row is actually mounted in the DOM.
  useEffect(() => {
    const code = pendingScrollAdcodeRef.current
    if (!code || typeof document === "undefined" || !treeRef.current) return
    const targetEl = treeRef.current.querySelector(`[data-adcode="${code}"]`)
    if (targetEl && typeof (targetEl as HTMLElement).scrollIntoView === "function") {
      ;(targetEl as HTMLElement).scrollIntoView({ block: "nearest" })
      pendingScrollAdcodeRef.current = null
      return
    }
    if (!code.endsWith("00") && !findChinaRegionByCode(code)) {
      const cityCode = `${code.slice(0, 4)}00`
      if (districtsByCity[cityCode] !== undefined && !loadingCities.has(cityCode)) {
        pendingScrollAdcodeRef.current = null
      }
    }
  }, [cfg.activeAdcode, expandedGroups, expandedProvinces, expandedCities, districtsByCity, loadingCities])

  const commitCfg = (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => {
    const next = updater(cfg)
    onUpdateLayerConfig(layer.id, writeWhaleMap2dConfigPatch(layer.widgetConfig, next))
  }

  const toggleExpand = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleGroupVisibility = (groupId: string) => {
    commitCfg((prev) => {
      const set = new Set(prev.hiddenGroups ?? [])
      if (set.has(groupId)) set.delete(groupId)
      else set.add(groupId)
      return { ...prev, hiddenGroups: Array.from(set) }
    })
  }

  const toggleGroupLock = (groupId: string) => {
    commitCfg((prev) => {
      const set = new Set(prev.lockedGroups ?? [])
      if (set.has(groupId)) set.delete(groupId)
      else set.add(groupId)
      return { ...prev, lockedGroups: Array.from(set) }
    })
  }

  const toggleRegionDrill = (adcode: string) => {
    commitCfg((prev) => {
      const set = new Set(prev.drillDisabledAdcodes ?? [])
      if (set.has(adcode)) set.delete(adcode)
      else set.add(adcode)
      return { ...prev, drillDisabledAdcodes: Array.from(set) }
    })
  }

  const adminRows = useMemo<FlatAdminRow[]>(() => {
    const rows: FlatAdminRow[] = []
    for (const prov of CHINA_ADMIN_PROVINCES) {
      const provCode = String(prov.code)
      const provMatch = !q || prov.name.toLowerCase().includes(q) || provCode.includes(q)
      const matchingChildren = q
        ? prov.children.filter((c) => {
            const cCode = String(c.code)
            const distMatch = (districtsByCity[cCode] ?? []).some(
              (d) => d.name.toLowerCase().includes(q) || d.adcode.includes(q),
            )
            return c.name.toLowerCase().includes(q) || cCode.includes(q) || distMatch
          })
        : prov.children
      if (q && !provMatch && matchingChildren.length === 0) continue
      const isExpanded = q.length > 0 || expandedProvinces.has(prov.code)
      rows.push({
        id: `adm-${prov.code}`,
        depth: 0,
        adcode: provCode,
        name: prov.name,
        pos: prov.pos,
        isProvince: true,
        expanded: isExpanded,
        childCount: prov.children.length,
        provinceCode: prov.code,
      })
      if (isExpanded) {
        const list = q && !provMatch ? matchingChildren : prov.children
        for (const child of list) {
          const childCode = String(child.code)
          const isCity = childCode.endsWith("00")
          const loadedDistricts = districtsByCity[childCode] ?? []
          const cityExpanded =
            isCity && (expandedCities.has(childCode) || (q.length > 0 && loadedDistricts.length > 0))
          rows.push({
            id: `adm-${child.code}`,
            depth: 1,
            adcode: childCode,
            name: child.name,
            pos: child.pos ?? prov.pos,
            isProvince: false,
            isCity,
            expanded: cityExpanded,
            loading: loadingCities.has(childCode),
            childCount: loadedDistricts.length,
            provinceCode: prov.code,
          })
          if (cityExpanded) {
            const distList = q
              ? loadedDistricts.filter(
                  (d) => d.name.toLowerCase().includes(q) || d.adcode.includes(q),
                )
              : loadedDistricts
            for (const dist of distList) {
              rows.push({
                id: `adm-${dist.adcode}`,
                depth: 2,
                adcode: dist.adcode,
                name: dist.name,
                pos: dist.pos ?? child.pos ?? prov.pos,
                isProvince: false,
                isCity: false,
                provinceCode: prov.code,
                parentCityCode: childCode,
              })
            }
          }
        }
      }
    }
    return rows
  }, [districtsByCity, expandedCities, expandedProvinces, loadingCities, q])

  const drillBreadcrumb = useMemo(
    () => buildDrillBreadcrumb(cfg.activeAdcode, districtsByCity, cfg.activeAdcodeName),
    [cfg.activeAdcode, cfg.activeAdcodeName, districtsByCity],
  )

  const matchLabel = (label: string) => !q || label.toLowerCase().includes(q)
  const isSelected = (kind: NonNullable<Map2dSelectedTarget>["kind"], idOrCode?: string) => {
    if (!selectedTarget || selectedTarget.kind !== kind) return false
    if ("id" in selectedTarget) return selectedTarget.id === idOrCode
    if ("adcode" in selectedTarget) return selectedTarget.adcode === idOrCode
    return true
  }

  const circles = (cfg.shapes ?? []).filter((s) => s.kind === "circle")
  const polygons = (cfg.shapes ?? []).filter((s) => s.kind === "polygon")
  const loadedDistrictCount = useMemo(
    () => countLoadedDistricts(districtsByCity),
    [districtsByCity],
  )
  const adminBadgeCount = adminCounts.total + loadedDistrictCount
  const childCount = computeLayerTreeChildCount({
    cfg,
    adminTotal: adminCounts.total,
    loadedDistrictsByCity: districtsByCity,
  })

  const reorderItem = <T extends { id: string }>(
    list: readonly T[] | undefined,
    id: string,
    dir: "top" | "bottom" | "up" | "down",
  ): T[] => {
    const arr = [...(list ?? [])]
    const idx = arr.findIndex((item) => item.id === id)
    if (idx < 0) return arr
    const [picked] = arr.splice(idx, 1)
    if (!picked) return arr
    if (dir === "top") arr.unshift(picked)
    else if (dir === "bottom") arr.push(picked)
    else if (dir === "up") arr.splice(Math.max(0, idx - 1), 0, picked)
    else arr.splice(Math.min(arr.length, idx + 1), 0, picked)
    return arr
  }

  const expandAllGroups = () => {
    setExpandedGroups(
      new Set([
        "scene",
        "service",
        "admin-china",
        "plot",
        "markers",
        "flylines",
        "polylines",
        "circles",
        "polygons",
        "military-plots",
        "path-anims",
        "elements",
      ]),
    )
  }

  const collapseAllGroups = () => {
    setExpandedGroups(new Set(["scene"]))
    setExpandedProvinces(new Set())
    setExpandedCities(new Set())
  }

  const renderItemRow = (params: {
    id: string
    name: string
    depth: number
    target: NonNullable<Map2dSelectedTarget>
    icon: typeof MapPin
    onDuplicate?: () => void
    onDelete?: () => void
    onRename?: (nextName: string) => void
    onMove?: (dir: "top" | "bottom" | "up" | "down") => void
  }) => {
    if (!matchLabel(params.name)) return null
    const Icon = params.icon
    const active =
      "id" in params.target
        ? isSelected(params.target.kind, params.target.id)
        : isSelected(params.target.kind)
    const isRenaming = renamingId === params.id
    return (
      <ContextMenu key={params.id}>
        <ContextMenuTrigger asChild>
          <div
            role="treeitem"
            aria-selected={active}
            tabIndex={0}
            style={{ paddingLeft: `${params.depth * 12 + 8}px` }}
            onClick={() => onSelectTarget(params.target)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSelectTarget(params.target)
            }}
            className={cn(
              "group flex h-6 cursor-pointer items-center gap-1 pr-1.5 text-[11px] hover:bg-accent/50",
              active && "bg-[#1677ff] font-medium text-white hover:bg-[#1677ff]",
            )}
          >
            <Icon
              className={cn("size-3 shrink-0", active ? "text-white" : "text-muted-foreground")}
              aria-hidden="true"
            />
            {isRenaming ? (
              <input
                ref={(el) => el?.focus()}
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = renameDraft.trim()
                  if (trimmed && params.onRename) params.onRename(trimmed)
                  setRenamingId(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const trimmed = renameDraft.trim()
                    if (trimmed && params.onRename) params.onRename(trimmed)
                    setRenamingId(null)
                  } else if (e.key === "Escape") {
                    setRenamingId(null)
                  }
                }}
                className="h-4 min-w-0 flex-1 rounded-[2px] border border-primary bg-background px-1 text-[11px] outline-none"
              />
            ) : (
              <span className="min-w-0 flex-1 truncate">{params.name}</span>
            )}
            {params.onDelete && !disabled && (
              <button
                type="button"
                aria-label={`删除 ${params.name}`}
                onClick={(e) => {
                  e.stopPropagation()
                  params.onDelete?.()
                }}
                className="hidden shrink-0 p-0.5 text-muted-foreground hover:text-destructive group-hover:inline-flex"
              >
                <Trash2 className="size-3" />
              </button>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-40 text-xs">
          <ContextMenuGroup>
            {params.onRename && (
              <ContextMenuItem
                disabled={disabled}
                onSelect={() => {
                  setRenameDraft(params.name)
                  setRenamingId(params.id)
                }}
              >
                重命名
              </ContextMenuItem>
            )}
            {params.onDuplicate && (
              <ContextMenuItem disabled={disabled} onSelect={params.onDuplicate}>
                <Copy data-icon="inline-start" />
                复制
              </ContextMenuItem>
            )}
            {params.onMove && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={disabled} onSelect={() => params.onMove?.("top")}>
                  置于顶层
                </ContextMenuItem>
                <ContextMenuItem disabled={disabled} onSelect={() => params.onMove?.("up")}>
                  上移一层
                </ContextMenuItem>
                <ContextMenuItem disabled={disabled} onSelect={() => params.onMove?.("down")}>
                  下移一层
                </ContextMenuItem>
                <ContextMenuItem disabled={disabled} onSelect={() => params.onMove?.("bottom")}>
                  置于底层
                </ContextMenuItem>
              </>
            )}
            {params.onDelete && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={disabled} variant="destructive" onSelect={params.onDelete}>
                  <Trash2 data-icon="inline-start" />
                  删除
                </ContextMenuItem>
              </>
            )}
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  const renderGroupHeader = (params: {
    id: string
    label: string
    depth: number
    icon: typeof Layers
    target: NonNullable<Map2dSelectedTarget>
    count?: number
    collapsible?: boolean
    hideable?: boolean
    onDeleteGroup?: () => void
  }) => {
    const isExp = expandedGroups.has(params.id) || q.length > 0
    const isHidden = hiddenGroups.has(params.id)
    const isLocked = lockedGroups.has(params.id)
    const active = isSelected(params.target.kind)
    const Icon = params.icon
    const row = (
      <div
        role="treeitem"
        aria-selected={active}
        aria-expanded={params.collapsible ? isExp : undefined}
        tabIndex={0}
        style={{ paddingLeft: `${params.depth * 8 + 4}px` }}
        onClick={() => onSelectTarget(params.target)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onSelectTarget(params.target)
        }}
        className={cn(
          "group flex h-6 cursor-pointer items-center gap-1 pr-1.5 text-[11px] hover:bg-accent/50",
          active && "bg-[#1677ff] font-medium text-white hover:bg-[#1677ff]",
          isHidden && "opacity-55",
        )}
      >
        {params.collapsible ? (
          <button
            type="button"
            aria-label={isExp ? `收起${params.label}` : `展开${params.label}`}
            onClick={(e) => {
              e.stopPropagation()
              toggleExpand(params.id)
            }}
            className={cn(
              "flex size-3.5 shrink-0 items-center justify-center",
              active ? "text-white/90 hover:text-white" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {isExp ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          </button>
        ) : (
          <span className="size-3.5 shrink-0" />
        )}
        <Icon
          className={cn("size-3.5 shrink-0", active ? "text-white" : "text-muted-foreground")}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{params.label}</span>
        {params.count !== undefined && (
          <span
            className={cn(
              "shrink-0 font-mono text-[10px] tabular-nums",
              active ? "text-white/85" : "text-muted-foreground",
            )}
          >
            {params.count}
          </span>
        )}
        {params.hideable !== false && (
          <>
            <button
              type="button"
              disabled={disabled}
              aria-label={`${isLocked ? "解锁" : "锁定"}${params.label}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleGroupLock(params.id)
              }}
              className={cn(
                "shrink-0 p-0.5 text-muted-foreground hover:text-foreground",
                isLocked ? "inline-flex" : "hidden group-hover:inline-flex",
              )}
            >
              {isLocked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-label={`${isHidden ? "显示" : "隐藏"}${params.label}`}
              onClick={(e) => {
                e.stopPropagation()
                toggleGroupVisibility(params.id)
              }}
              className={cn(
                "shrink-0 p-0.5 text-muted-foreground hover:text-foreground",
                isHidden ? "inline-flex" : "hidden group-hover:inline-flex",
              )}
            >
              {isHidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
            </button>
          </>
        )}
      </div>
    )
    return (
      <ContextMenu key={params.id}>
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
        <ContextMenuContent className="w-40 text-xs">
          <ContextMenuGroup>
            {params.hideable !== false && (
              <>
                <ContextMenuItem
                  disabled={disabled}
                  onSelect={() => toggleGroupVisibility(params.id)}
                >
                  {isHidden ? "显示图层" : "隐藏图层"}
                </ContextMenuItem>
                <ContextMenuItem
                  disabled={disabled}
                  onSelect={() => toggleGroupLock(params.id)}
                >
                  {isLocked ? "解锁图层" : "锁定图层"}
                </ContextMenuItem>
              </>
            )}
            <ContextMenuItem onSelect={expandAllGroups}>展开所有</ContextMenuItem>
            <ContextMenuItem onSelect={collapseAllGroups}>折叠所有</ContextMenuItem>
            {params.onDeleteGroup && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  disabled={disabled}
                  variant="destructive"
                  onSelect={params.onDeleteGroup}
                >
                  <Trash2 data-icon="inline-start" />
                  移除图层
                </ContextMenuItem>
              </>
            )}
          </ContextMenuGroup>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  const imageryLabel = getWhaleMapImageryLayerLabel(cfg)
  const showAllOptionalGroups = defaultExpandAdmin || q.length > 0
  const quickAddTool: WhaleMap2dPlotTool | null = (() => {
    switch (selectedTarget?.kind) {
      case "markers":
      case "marker":
        return "marker"
      case "flylines":
      case "flyline":
        return "flyline"
      case "polylines":
      case "polyline":
        return "polyline"
      case "circles":
      case "circle":
        return "circle"
      case "polygons":
      case "polygon":
        return "polygon"
      case "military-plots":
      case "military-plot":
        return "military"
      case "heatmap":
        return "heatmap"
      case "measure":
        return "measure-distance"
      case "path-anims":
      case "path-anim":
        return "path-anim"
      default:
        return null
    }
  })()

  return (
    <div ref={treeRef} data-testid="whalemap-2d-layer-tree" className="flex min-h-full flex-col">
      {/* ShanHaiBi edit-mode `场景` sub-header tab bar */}
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-border px-2.5">
        <span className="inline-flex h-full items-center border-b-2 border-[#1677ff] px-1 text-[11px] font-medium text-foreground">
          场景
        </span>
        {quickAddTool && onSelectTool && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            aria-label="添加标绘项"
            onClick={() => onSelectTool(quickAddTool)}
            className="h-5 gap-0.5 px-1.5 text-[10px] text-[#38bdf8] hover:bg-white/8 hover:text-white"
          >
            <Plus className="size-3" aria-hidden="true" />
            添加
          </Button>
        )}
      </div>
      <div role="tree" aria-label="鲸地图组件图层" className="flex flex-1 flex-col py-1">
        {renderGroupHeader({
          id: "scene",
          label: "场景",
          depth: 0,
          icon: expandedGroups.has("scene") ? FolderOpen : Folder,
          target: { kind: "scene" },
          collapsible: true,
          hideable: false,
        })}

        {(expandedGroups.has("scene") || q.length > 0) && (
          <>
            {/* 地图服务层 */}
            {renderGroupHeader({
              id: "service",
              label: "地图服务层",
              depth: 1,
              icon: expandedGroups.has("service") ? FolderOpen : Folder,
              target: { kind: "service-root" },
              collapsible: true,
              hideable: false,
            })}
            {(expandedGroups.has("service") || q.length > 0) && (
              <>
                {(matchLabel(imageryLabel) || matchLabel("影像")) &&
                  renderGroupHeader({
                    id: "imagery",
                    label: imageryLabel,
                    depth: 2,
                    icon: Image,
                    target: { kind: "imagery" },
                  })}

                {/* 中国各省市轮廓 (virtualized 532-node base + loaded level-3 districts) */}
                {(matchLabel("中国各省市轮廓") || adminRows.length > 0) &&
                  renderGroupHeader({
                    id: "admin-china",
                    label: "中国各省市轮廓",
                    depth: 2,
                    icon: MapIcon,
                    target: { kind: "admin-root" },
                    count: adminBadgeCount,
                    collapsible: true,
                  })}
                {(expandedGroups.has("admin-china") || (q.length > 0 && adminRows.length > 0)) && (
                  <div
                    data-testid="whalemap-2d-china-admin-tree"
                    className="flex flex-col border-y border-border/50 bg-muted/20"
                  >
                    {drillBreadcrumb.length > 0 && (
                      <div
                        data-testid="whalemap-2d-drill-breadcrumb"
                        className="flex items-center justify-between gap-1 border-b border-border/60 bg-background/80 px-2 py-1 text-[10px]"
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
                          {drillBreadcrumb.map((crumb, idx) => {
                            const isLast = idx === drillBreadcrumb.length - 1
                            return (
                              <span key={crumb.adcode} className="flex items-center gap-0.5">
                                {idx > 0 && (
                                  <ChevronRight
                                    className="size-2.5 shrink-0 text-muted-foreground"
                                    aria-hidden="true"
                                  />
                                )}
                                <button
                                  type="button"
                                  disabled={isLast}
                                  onClick={() => {
                                    onSelectTarget({
                                      kind: "admin-region",
                                      adcode: crumb.adcode,
                                      name: crumb.name,
                                    })
                                    onSelectRegion?.(crumb.adcode, crumb.name, crumb.pos)
                                  }}
                                  className={cn(
                                    "max-w-20 truncate rounded-[2px] px-0.5",
                                    isLast
                                      ? "font-medium text-sky-400"
                                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                                  )}
                                >
                                  {crumb.name}
                                </button>
                              </span>
                            )
                          })}
                        </div>
                        {drillBreadcrumb.length >= 2 && (
                          <button
                            type="button"
                            aria-label="返回上一级"
                            onClick={() => {
                              const parent = drillBreadcrumb[drillBreadcrumb.length - 2]!
                              onSelectTarget({
                                kind: "admin-region",
                                adcode: parent.adcode,
                                name: parent.name,
                              })
                              onSelectRegion?.(parent.adcode, parent.name, parent.pos)
                            }}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-border bg-card px-1 py-0.5 text-[10px] text-foreground hover:bg-accent"
                          >
                            <ArrowLeft className="size-2.5" aria-hidden="true" />
                            返回上一级
                          </button>
                        )}
                      </div>
                    )}
                    {adminRows.map((row) => {
                      const active = isSelected("admin-region", row.adcode)
                      const isDrillActive = cfg.activeAdcode === row.adcode
                      const canDrill = !drillDisabled.has(row.adcode)
                      const canExpandCity = !row.isProvince && row.depth === 1 && Boolean(row.isCity)
                      return (
                        <ContextMenu key={row.id}>
                          <ContextMenuTrigger asChild>
                            <div
                              role="treeitem"
                              aria-selected={active}
                              tabIndex={0}
                              data-adcode={row.adcode}
                              data-depth={row.depth}
                              data-drill-active={isDrillActive ? "true" : undefined}
                              style={{
                                height: 24,
                                paddingLeft: `${(row.depth + 2) * 10 + 8}px`,
                              }}
                              onClick={() =>
                                onSelectTarget({
                                  kind: "admin-region",
                                  adcode: row.adcode,
                                  name: row.name,
                                })
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault()
                                  onSelectTarget({
                                    kind: "admin-region",
                                    adcode: row.adcode,
                                    name: row.name,
                                  })
                                }
                              }}
                              onDoubleClick={() => {
                                if (canExpandCity) {
                                  setExpandedCities((prev) => new Set(prev).add(row.adcode))
                                  ensureCityDistricts(row.adcode)
                                }
                                onSelectRegion?.(row.adcode, row.name, row.pos)
                              }}
                              className={cn(
                                "flex cursor-pointer items-center gap-1 pr-2 text-[11px] hover:bg-accent/50",
                                active && "bg-[#1677ff] font-medium text-white hover:bg-[#1677ff]",
                                !active &&
                                  isDrillActive &&
                                  "bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-400/40",
                                !active && !canDrill && "text-muted-foreground",
                              )}
                            >
                              {row.isProvince ? (
                                <button
                                  type="button"
                                  aria-label={`${row.expanded ? "收起" : "展开"}${row.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setExpandedProvinces((prev) => {
                                      const next = new Set(prev)
                                      if (row.provinceCode !== undefined) {
                                        if (next.has(row.provinceCode)) next.delete(row.provinceCode)
                                        else next.add(row.provinceCode)
                                      }
                                      return next
                                    })
                                  }}
                                  className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
                                >
                                  {row.expanded ? (
                                    <ChevronDown className="size-3" />
                                  ) : (
                                    <ChevronRight className="size-3" />
                                  )}
                                </button>
                              ) : canExpandCity ? (
                                <button
                                  type="button"
                                  aria-label={`${row.expanded ? "收起" : "展开"}${row.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    const willExpand = !expandedCities.has(row.adcode)
                                    setExpandedCities((prev) => {
                                      const next = new Set(prev)
                                      if (next.has(row.adcode)) next.delete(row.adcode)
                                      else next.add(row.adcode)
                                      return next
                                    })
                                    if (willExpand) {
                                      ensureCityDistricts(row.adcode)
                                    }
                                  }}
                                  className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
                                >
                                  {row.expanded ? (
                                    <ChevronDown className="size-3" />
                                  ) : (
                                    <ChevronRight className="size-3" />
                                  )}
                                </button>
                              ) : (
                                <span className="size-3.5 shrink-0" />
                              )}
                              <span className="min-w-0 flex-1 truncate">{row.name}</span>
                              {row.loading && (
                                <span className="shrink-0 text-[9px] text-muted-foreground">
                                  加载中…
                                </span>
                              )}
                              {canExpandCity &&
                                row.expanded &&
                                !row.loading &&
                                (row.childCount ?? 0) === 0 && (
                                  <span className="shrink-0 text-[9px] text-muted-foreground">
                                    无下级
                                  </span>
                                )}
                              {!canDrill && (
                                <span className="shrink-0 text-[9px] text-amber-500">禁下钻</span>
                              )}
                            </div>
                          </ContextMenuTrigger>
                          <ContextMenuContent className="w-40 text-xs">
                            <ContextMenuGroup>
                              <ContextMenuItem
                                onSelect={() => {
                                  onSelectTarget({
                                    kind: "admin-region",
                                    adcode: row.adcode,
                                    name: row.name,
                                  })
                                  if (row.pos) {
                                    onSelectRegion?.(row.adcode, row.name, row.pos)
                                  }
                                }}
                              >
                                定位视角
                              </ContextMenuItem>
                              <ContextMenuItem
                                onSelect={() => {
                                  if (canExpandCity) {
                                    setExpandedCities((prev) => new Set(prev).add(row.adcode))
                                    ensureCityDistricts(row.adcode)
                                  }
                                  onSelectRegion?.(row.adcode, row.name, row.pos)
                                }}
                              >
                                下钻至此区域
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                              <ContextMenuItem
                                disabled={disabled}
                                onSelect={() => toggleRegionDrill(row.adcode)}
                              >
                                {canDrill ? "关闭下钻" : "开启下钻"}
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    })}
                  </div>
                )}

                {(showAllOptionalGroups || cfg.regionScope === "world") &&
                  matchLabel("世界各国轮廓") &&
                  renderGroupHeader({
                    id: "world-outline",
                    label: "世界各国轮廓",
                    depth: 2,
                    icon: Globe,
                    target: { kind: "world-outline" },
                  })}
                {(showAllOptionalGroups || cfg.regionScope === "usa") &&
                  matchLabel("美国各州轮廓") &&
                  renderGroupHeader({
                    id: "usa-outline",
                    label: "美国各州轮廓",
                    depth: 2,
                    icon: MapIcon,
                    target: { kind: "usa-outline" },
                  })}
                {(showAllOptionalGroups ||
                  cfg.regionScope === "custom" ||
                  Boolean(cfg.geoJsonUrl) ||
                  Boolean(cfg.customGeoJson)) &&
                  matchLabel("自定义GeoJSON") &&
                  renderGroupHeader({
                    id: "custom-geojson",
                    label: "自定义GeoJSON",
                    depth: 2,
                    icon: Layers,
                    target: { kind: "custom-geojson" },
                    ...(cfg.regionScope !== "custom"
                      ? {
                          onDeleteGroup: () =>
                            commitCfg((prev) => ({
                              ...prev,
                              geoJsonUrl: "",
                              customGeoJson: undefined,
                            })),
                        }
                      : {}),
                  })}
                {(showAllOptionalGroups || Boolean(cfg.mvtUrl)) &&
                  matchLabel("MVT矢量瓦片") &&
                  renderGroupHeader({
                    id: "mvt",
                    label: "MVT矢量瓦片",
                    depth: 2,
                    icon: Layers,
                    target: { kind: "mvt" },
                  })}
                {(showAllOptionalGroups || Boolean(cfg.wfsUrl)) &&
                  matchLabel("WFS要素") &&
                  renderGroupHeader({
                    id: "wfs",
                    label: "WFS要素",
                    depth: 2,
                    icon: Crosshair,
                    target: { kind: "wfs" },
                    onDeleteGroup: () =>
                      commitCfg((prev) => ({
                        ...prev,
                        wfsUrl: "",
                      })),
                  })}
                {showAllOptionalGroups &&
                  matchLabel("底图") &&
                  renderGroupHeader({
                    id: "basemap",
                    label: "底图",
                    depth: 2,
                    icon: MapIcon,
                    target: { kind: "basemap" },
                  })}
                {(showAllOptionalGroups || cfg.weatherHeatmap?.enabled) &&
                  (matchLabel("气象热力图") || matchLabel("热力图")) &&
                  renderGroupHeader({
                    id: "weather-heatmap",
                    label: "气象热力图",
                    depth: 2,
                    icon: Flame,
                    target: { kind: "weather-heatmap" },
                    onDeleteGroup: () =>
                      commitCfg((prev) => ({
                        ...prev,
                        weatherHeatmap: { ...(prev.weatherHeatmap ?? { enabled: false }), enabled: false },
                      })),
                  })}
                {(showAllOptionalGroups || cfg.windFieldEnabled) &&
                  (matchLabel("气象风场") || matchLabel("风场")) &&
                  renderGroupHeader({
                    id: "wind-field",
                    label: "气象风场",
                    depth: 2,
                    icon: Wind,
                    target: { kind: "wind-field" },
                    onDeleteGroup: () =>
                      commitCfg((prev) => ({ ...prev, windFieldEnabled: false })),
                  })}
                {(showAllOptionalGroups || cfg.weatherWave?.enabled) &&
                  (matchLabel("波浪") || matchLabel("气象波浪")) &&
                  renderGroupHeader({
                    id: "weather-wave",
                    label: "波浪",
                    depth: 2,
                    icon: Waves,
                    target: { kind: "weather-wave" },
                    onDeleteGroup: () =>
                      commitCfg((prev) => ({
                        ...prev,
                        weatherWave: { ...(prev.weatherWave ?? { enabled: false }), enabled: false },
                      })),
                  })}
                {(showAllOptionalGroups || cfg.weatherIsoline?.enabled) &&
                  (matchLabel("等值线") || matchLabel("气象等值线")) &&
                  renderGroupHeader({
                    id: "weather-isoline",
                    label: "等值线",
                    depth: 2,
                    icon: Activity,
                    target: { kind: "weather-isoline" },
                    onDeleteGroup: () =>
                      commitCfg((prev) => ({
                        ...prev,
                        weatherIsoline: { ...(prev.weatherIsoline ?? { enabled: false }), enabled: false },
                      })),
                  })}
              </>
            )}

            {/* 标绘层 */}
            {renderGroupHeader({
              id: "plot",
              label: "标绘层",
              depth: 1,
              icon: expandedGroups.has("plot") ? FolderOpen : Folder,
              target: { kind: "plot-root" },
              collapsible: true,
              hideable: false,
            })}
            {(expandedGroups.has("plot") || q.length > 0) && (
              <>
                {(matchLabel("基础标记组") || cfg.markers.some((m) => matchLabel(m.name || m.id))) &&
                  renderGroupHeader({
                    id: "markers",
                    label: "基础标记组",
                    depth: 2,
                    icon: MapPin,
                    target: { kind: "markers" },
                    count: cfg.markers.length,
                    collapsible: cfg.markers.length > 0,
                  })}
                {(expandedGroups.has("markers") || q.length > 0) &&
                  cfg.markers.map((mk) =>
                    renderItemRow({
                      id: mk.id,
                      name: mk.name || mk.id,
                      depth: 3,
                      target: { kind: "marker", id: mk.id },
                      icon: MapPin,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          markers: prev.markers.map((m) => (m.id === mk.id ? { ...m, name } : m)),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          markers: [
                            ...prev.markers,
                            { ...mk, id: `mk-${Date.now().toString(36)}`, name: `${mk.name} 副本` },
                          ],
                        })),
                      onMove: (dir) =>
                        commitCfg((prev) => ({
                          ...prev,
                          markers: reorderItem(prev.markers, mk.id, dir),
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          markers: prev.markers.filter((m) => m.id !== mk.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || cfg.flylines.length > 0) &&
                  (matchLabel("飞线组") || cfg.flylines.some((f) => matchLabel(f.name || f.id))) &&
                  renderGroupHeader({
                    id: "flylines",
                    label: "基础飞线组",
                    depth: 2,
                    icon: MoveRight,
                    target: { kind: "flylines" },
                    count: cfg.flylines.length,
                    collapsible: cfg.flylines.length > 0,
                  })}
                {(expandedGroups.has("flylines") || q.length > 0) &&
                  cfg.flylines.map((fl) =>
                    renderItemRow({
                      id: fl.id,
                      name: fl.name || fl.id,
                      depth: 3,
                      target: { kind: "flyline", id: fl.id },
                      icon: MoveRight,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          flylines: prev.flylines.map((x) => (x.id === fl.id ? { ...x, name } : x)),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          flylines: [
                            ...prev.flylines,
                            { ...fl, id: `fl-${Date.now().toString(36)}`, name: `${fl.name} 副本` },
                          ],
                        })),
                      onMove: (dir) =>
                        commitCfg((prev) => ({
                          ...prev,
                          flylines: reorderItem(prev.flylines, fl.id, dir),
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          flylines: prev.flylines.filter((x) => x.id !== fl.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || (cfg.polylines?.length ?? 0) > 0) &&
                  (matchLabel("线段组") || (cfg.polylines ?? []).some((x) => matchLabel(x.name || x.id))) &&
                  renderGroupHeader({
                    id: "polylines",
                    label: "基础线段组",
                    depth: 2,
                    icon: Spline,
                    target: { kind: "polylines" },
                    count: cfg.polylines?.length ?? 0,
                    collapsible: (cfg.polylines?.length ?? 0) > 0,
                  })}
                {(expandedGroups.has("polylines") || q.length > 0) &&
                  (cfg.polylines ?? []).map((pl) =>
                    renderItemRow({
                      id: pl.id,
                      name: pl.name || pl.id,
                      depth: 3,
                      target: { kind: "polyline", id: pl.id },
                      icon: Spline,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          polylines: (prev.polylines ?? []).map((x) =>
                            x.id === pl.id ? { ...x, name } : x,
                          ),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          polylines: [
                            ...(prev.polylines ?? []),
                            { ...pl, id: `pl-${Date.now().toString(36)}`, name: `${pl.name} 副本` },
                          ],
                        })),
                      onMove: (dir) =>
                        commitCfg((prev) => ({
                          ...prev,
                          polylines: reorderItem(prev.polylines, pl.id, dir),
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          polylines: (prev.polylines ?? []).filter((x) => x.id !== pl.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || circles.length > 0) &&
                  (matchLabel("圆形组") || circles.some((x) => matchLabel(x.name || x.id))) &&
                  renderGroupHeader({
                    id: "circles",
                    label: "圆形组",
                    depth: 2,
                    icon: Circle,
                    target: { kind: "circles" },
                    count: circles.length,
                    collapsible: circles.length > 0,
                  })}
                {(expandedGroups.has("circles") || q.length > 0) &&
                  circles.map((sh) =>
                    renderItemRow({
                      id: sh.id,
                      name: sh.name || sh.id,
                      depth: 3,
                      target: { kind: "circle", id: sh.id },
                      icon: Circle,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: (prev.shapes ?? []).map((x) =>
                            x.id === sh.id ? { ...x, name } : x,
                          ),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: [
                            ...(prev.shapes ?? []),
                            { ...sh, id: `sh-${Date.now().toString(36)}`, name: `${sh.name} 副本` },
                          ],
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: (prev.shapes ?? []).filter((x) => x.id !== sh.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || polygons.length > 0) &&
                  (matchLabel("多边形组") || polygons.some((x) => matchLabel(x.name || x.id))) &&
                  renderGroupHeader({
                    id: "polygons",
                    label: "多边形组",
                    depth: 2,
                    icon: Hexagon,
                    target: { kind: "polygons" },
                    count: polygons.length,
                    collapsible: polygons.length > 0,
                  })}
                {(expandedGroups.has("polygons") || q.length > 0) &&
                  polygons.map((sh) =>
                    renderItemRow({
                      id: sh.id,
                      name: sh.name || sh.id,
                      depth: 3,
                      target: { kind: "polygon", id: sh.id },
                      icon: Hexagon,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: (prev.shapes ?? []).map((x) =>
                            x.id === sh.id ? { ...x, name } : x,
                          ),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: [
                            ...(prev.shapes ?? []),
                            { ...sh, id: `sh-${Date.now().toString(36)}`, name: `${sh.name} 副本` },
                          ],
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          shapes: (prev.shapes ?? []).filter((x) => x.id !== sh.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || (cfg.militaryPlots?.length ?? 0) > 0) &&
                  (matchLabel("军事标记组") ||
                    (cfg.militaryPlots ?? []).some((x) => matchLabel(x.name || x.id))) &&
                  renderGroupHeader({
                    id: "military-plots",
                    label: "军事标记组",
                    depth: 2,
                    icon: Shield,
                    target: { kind: "military-plots" },
                    count: cfg.militaryPlots?.length ?? 0,
                    collapsible: (cfg.militaryPlots?.length ?? 0) > 0,
                  })}
                {(expandedGroups.has("military-plots") || q.length > 0) &&
                  (cfg.militaryPlots ?? []).map((mp) =>
                    renderItemRow({
                      id: mp.id,
                      name: mp.name || mp.id,
                      depth: 3,
                      target: { kind: "military-plot", id: mp.id },
                      icon: Shield,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          militaryPlots: (prev.militaryPlots ?? []).map((x) =>
                            x.id === mp.id ? { ...x, name } : x,
                          ),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          militaryPlots: [
                            ...(prev.militaryPlots ?? []),
                            { ...mp, id: `mp-${Date.now().toString(36)}`, name: `${mp.name} 副本` },
                          ],
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          militaryPlots: (prev.militaryPlots ?? []).filter((x) => x.id !== mp.id),
                        })),
                    }),
                  )}

                {(showAllOptionalGroups || (cfg.heatPoints?.length ?? 0) > 0) &&
                  matchLabel("热力图") &&
                  renderGroupHeader({
                    id: "heatmap",
                    label: "热力图",
                    depth: 2,
                    icon: Flame,
                    target: { kind: "heatmap" },
                    count: cfg.heatPoints?.length ?? 0,
                  })}
                {(showAllOptionalGroups || cfg.measure.points.length > 0 || cfg.measure.mode !== "none") &&
                  matchLabel("测绘") &&
                  renderGroupHeader({
                    id: "measure",
                    label: "测绘",
                    depth: 2,
                    icon: Ruler,
                    target: { kind: "measure" },
                    count: cfg.measure.points.length,
                  })}
                {(showAllOptionalGroups || (cfg.pathAnimations?.length ?? 0) > 0) &&
                  (matchLabel("路径动画") ||
                    (cfg.pathAnimations ?? []).some((x) => matchLabel(x.name || x.id))) &&
                  renderGroupHeader({
                    id: "path-anims",
                    label: "路径动画",
                    depth: 2,
                    icon: Route,
                    target: { kind: "path-anims" },
                    count: cfg.pathAnimations?.length ?? 0,
                    collapsible: (cfg.pathAnimations?.length ?? 0) > 0,
                  })}
                {(expandedGroups.has("path-anims") || q.length > 0) &&
                  (cfg.pathAnimations ?? []).map((pa) =>
                    renderItemRow({
                      id: pa.id,
                      name: pa.name || pa.id,
                      depth: 3,
                      target: { kind: "path-anim", id: pa.id },
                      icon: Route,
                      onRename: (name) =>
                        commitCfg((prev) => ({
                          ...prev,
                          pathAnimations: (prev.pathAnimations ?? []).map((x) =>
                            x.id === pa.id ? { ...x, name } : x,
                          ),
                        })),
                      onDuplicate: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          pathAnimations: [
                            ...(prev.pathAnimations ?? []),
                            { ...pa, id: `pa-${Date.now().toString(36)}`, name: `${pa.name} 副本` },
                          ],
                        })),
                      onDelete: () =>
                        commitCfg((prev) => ({
                          ...prev,
                          pathAnimations: (prev.pathAnimations ?? []).filter((x) => x.id !== pa.id),
                        })),
                    }),
                  )}
              </>
            )}

            {/* 元素层 (top-level sibling of 地图服务层 & 标绘层 matching ShanHaiBi 1:1) */}
            {(showAllOptionalGroups || (cfg.elements?.length ?? 0) > 0) &&
              (matchLabel("元素层") ||
                matchLabel("元素组") ||
                (cfg.elements ?? []).some((x) => matchLabel(x.name || x.id))) && (
                <>
                  {renderGroupHeader({
                    id: "elements",
                    label: "元素层",
                    depth: 1,
                    icon: expandedGroups.has("elements") ? FolderOpen : Folder,
                    target: { kind: "elements" },
                    count: cfg.elements?.length ?? 0,
                    collapsible: (cfg.elements?.length ?? 0) > 0,
                  })}
                  {(expandedGroups.has("elements") || q.length > 0) &&
                    (cfg.elements ?? []).map((el) =>
                      renderItemRow({
                        id: el.id,
                        name: el.name || el.id,
                        depth: 2,
                        target: { kind: "element", id: el.id },
                        icon: Boxes,
                        onRename: (name) =>
                          commitCfg((prev) => ({
                            ...prev,
                            elements: (prev.elements ?? []).map((x) =>
                              x.id === el.id ? { ...x, name } : x,
                            ),
                          })),
                        onDuplicate: () =>
                          commitCfg((prev) => ({
                            ...prev,
                            elements: [
                              ...(prev.elements ?? []),
                              { ...el, id: `el-${Date.now().toString(36)}`, name: `${el.name} 副本` },
                            ],
                          })),
                        onMove: (dir) =>
                          commitCfg((prev) => ({
                            ...prev,
                            elements: reorderItem(prev.elements, el.id, dir),
                          })),
                        onDelete: () =>
                          commitCfg((prev) => ({
                            ...prev,
                            elements: (prev.elements ?? []).filter((x) => x.id !== el.id),
                          })),
                      }),
                    )}
                </>
              )}
          </>
        )}
      </div>

      {/* Footer matching ShanHaiBi `子组件数` */}
      <div className="mt-auto flex h-7 shrink-0 items-center justify-between border-t border-border bg-card px-2.5 text-[11px] text-muted-foreground">
        <span>子组件数</span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-5 px-1 font-mono text-[11px]"
          onClick={() => onSelectTarget({ kind: "scene" })}
        >
          {childCount}
        </Button>
      </div>
    </div>
  )
}
