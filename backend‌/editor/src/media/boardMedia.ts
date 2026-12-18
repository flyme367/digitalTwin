/** 本地媒体库：IndexedDB 持久化上传的媒体文件（dt-media:// 协议，照 data-wind boardMedia）。 */

export interface BoardMediaRecord {
  id: string
  name: string
  type: string
  blob: Blob
}

const DB_NAME = "dt_board_media"
const STORE = "assets"
const MAX_MEDIA_BYTES = 30 * 1024 * 1024
let opening: Promise<IDBDatabase> | null = null

function openDatabase(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE, { keyPath: "id" })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      opening = null
      reject(request.error ?? new Error("无法打开本地媒体库"))
    }
    request.onblocked = () => {
      opening = null
      reject(new Error("本地媒体库正在升级，请关闭其他编辑器标签后重试"))
    }
  })
  return opening
}

export async function saveBoardMedia(file: File): Promise<BoardMediaRecord> {
  return saveBoardMediaBlob(file, file.name)
}

export async function saveBoardMediaBlob(blob: Blob, name = "本地素材"): Promise<BoardMediaRecord> {
  if (blob.size > MAX_MEDIA_BYTES) {
    throw new Error(`媒体文件超过 ${Math.round(MAX_MEDIA_BYTES / 1024 / 1024)}MB 上限`)
  }
  const id = crypto.randomUUID()
  const record: BoardMediaRecord = { id, name, type: blob.type, blob }
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite")
    transaction.objectStore(STORE).put(record)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("媒体文件保存失败"))
    transaction.onabort = () => reject(transaction.error ?? new Error("媒体文件保存失败"))
  })
  return record
}

export async function readBoardMedia(id: string): Promise<BoardMediaRecord | null> {
  if (!id) return null
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id)
    request.onsuccess = () => resolve((request.result as BoardMediaRecord | undefined) ?? null)
    request.onerror = () => reject(request.error ?? new Error("媒体文件读取失败"))
  })
}

export async function removeBoardMedia(id: string): Promise<void> {
  if (!id) return
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite")
    transaction.objectStore(STORE).delete(id)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("媒体文件删除失败"))
    transaction.onabort = () => reject(transaction.error ?? new Error("媒体文件删除失败"))
  })
}

export const DT_MEDIA_PREFIX = "dt-media://"

export function isDtMediaUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith(DT_MEDIA_PREFIX) && url.length > DT_MEDIA_PREFIX.length
}

export function dtMediaId(url: string): string {
  return url.slice(DT_MEDIA_PREFIX.length)
}

export async function getBoardMediaBlob(id: string): Promise<Blob | null> {
  const record = await readBoardMedia(id)
  return record?.blob ?? null
}

/** 异步解析 dt-media://<id> 为缓存 ObjectURL（调用方在 dispose 时执行 revoke）。 */
export async function resolveDtMediaObjectUrl(
  url: string,
): Promise<{ url: string; mimeType: string; blob: Blob; revoke: () => void } | null> {
  if (!isDtMediaUrl(url)) return null
  const blob = await getBoardMediaBlob(dtMediaId(url))
  if (!blob) return null
  const objectUrl = URL.createObjectURL(blob)
  return {
    url: objectUrl,
    mimeType: blob.type || "",
    blob,
    revoke: () => {
      try { URL.revokeObjectURL(objectUrl) } catch { /* ignore */ }
    },
  }
}
