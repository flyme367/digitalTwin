import type { AlarmBook, AlarmEvent } from "@/lib/twinMeasurements"
import type { TwinDataBinding } from "@/lib/twinSceneTypes"

export type HistoryScope = "preview" | "published"
type Store = Pick<Storage, "getItem" | "setItem">
type MeasurementScene = {
  dataBindings?: readonly TwinDataBinding[]
  cuboids?: readonly { id?: string; twinScene?: { dataBindings?: readonly TwinDataBinding[] } | null }[]
}

const key = (project: string, scope: HistoryScope) =>
  "digitaltwin.alarm-history.v1." + scope + "." + encodeURIComponent(project)
const validTime = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 8.64e15

export function alarmAddress(event: AlarmEvent): [string | null, string, string] | undefined {
  try {
    const id = JSON.parse(event.id)
    if (
      Array.isArray(id) &&
      id.length === 3 &&
      (id[0] === null || typeof id[0] === "string") &&
      typeof id[1] === "string" &&
      typeof id[2] === "string" &&
      id[2] === event.key
    )
      return [id[0], id[1], id[2]]
  } catch {
    /* Ignore malformed entries from an older browser profile. */
  }
}

function validEvent(e: AlarmEvent) {
  return (
    !!e &&
    e.local === true &&
    typeof e.id === "string" &&
    !!alarmAddress(e) &&
    (e.status === "high" || e.status === "low") &&
    typeof e.display === "string" &&
    typeof e.simulated === "boolean" &&
    validTime(e.start) &&
    (e.end === undefined || validTime(e.end)) &&
    (e.acknowledged === undefined || validTime(e.acknowledged)) &&
    (e.ackLayer === undefined || typeof e.ackLayer === "string") &&
    (e.logLayer === undefined || typeof e.logLayer === "string")
  )
}

export function readAlarmHistory(project: string, scope: HistoryScope, store?: Store): AlarmBook {
  const result = new Map<string, AlarmEvent[]>()
  if (!project) return result
  try {
    const raw = (store ?? window.localStorage).getItem(key(project, scope))
    if (!raw) return result
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows)) return result
    for (const entry of rows) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !Array.isArray(entry[1])) continue
      const events = entry[1].filter(validEvent)
      if (events.length) result.set(entry[0], events)
    }
  } catch {
    /* Storage may be disabled. In-memory alarm processing continues. */
  }
  return result
}

// History is opt-in per binding. Do not persist samples or source rows, only alarm transitions.
export function writeAlarmHistory(
  project: string,
  scope: HistoryScope,
  book: AlarmBook,
  store?: Store,
): boolean {
  if (!project || !book.size) return true
  const changed = [...book]
    .map(([id, events]) => [id, events.filter((e) => e.local)] as const)
    .filter(([, events]) => events.length)
  if (!changed.length) return true
  try {
    const storage = store ?? window.localStorage
    const saved = new Map(readAlarmHistory(project, scope, storage))
    for (const [id, events] of changed) {
      // A board can temporarily omit a layer, or disable recording for one group.
      // Keep its earlier entries when another group's alarm is acknowledged.
      const incoming = new Set(events.map((e) => e.id))
      const untouched = (saved.get(id) ?? []).filter((e) => !incoming.has(e.id))
      let closed = 0
      saved.set(
        id,
        [...events, ...untouched]
          .sort((a, b) => b.start - a.start)
          .filter((e) => e.end === undefined || ++closed <= 100),
      )
    }
    const next = JSON.stringify([...saved])
    const slot = key(project, scope)
    if (storage.getItem(slot) !== next) storage.setItem(slot, next)
    return true
  } catch {
    return false
  }
}

// Reattach live alarms only to the same scene slot, binding and data mode.
// Historical handles can change when an editor replaces the confirmation button.
export function recoverAlarmEvents(stored: readonly AlarmEvent[] | undefined, scene: MeasurementScene) {
  if (!stored?.length) return undefined
  const groups = new Map<string | null, readonly TwinDataBinding[]>([[null, scene.dataBindings ?? []]])
  for (const layer of scene.cuboids ?? [])
    if (layer.id && layer.twinScene) groups.set(layer.id, layer.twinScene.dataBindings ?? [])
  const events: AlarmEvent[] = []
  for (const event of stored) {
    const address = alarmAddress(event)
    if (!address) continue
    const [slot, id, code] = address
    const binding = groups.get(slot)?.find((b) => b.id === id)
    const fm = binding?.fieldMap
    if (!fm || fm.alarmHistory !== "local") continue
    if (event.end === undefined) {
      if (
        (fm.readingMode === "sample") !== event.simulated ||
        (fm.monitorKey && fm.monitorKey !== code) ||
        (fm.markerKeyFilter && fm.markerKeyFilter !== code)
      )
        continue
    }
    events.push({ ...event, ackLayer: fm.alarmAckId, logLayer: fm.alarmLogId })
  }
  return events.length ? events : undefined
}
