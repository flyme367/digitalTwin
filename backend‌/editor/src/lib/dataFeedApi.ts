import {
  DTDF_CONTENT_TYPE,
  decodeDataParseResponse,
  decodeDataProxyResponse,
  decodeDbConnectResponse,
  decodeDbQueryResponse,
  decodeWebhookPollResponse,
  encodeDataParseRequest,
  encodeDataProxyRequest,
  encodeDbConnectRequest,
  encodeDbQueryRequest,
  encodeWebhookPollRequest,
  validateWebhookIdentifiers,
  type DataParseRequest,
  type DataProxyRequest,
  type DbConnectRequestPayload,
  type DbQueryRequestPayload,
  type WebhookPollRequestPayload,
} from "@/lib/dataFeedWire"
import { DTPC_CONTENT_TYPE, decodeDtpcErrorMessage } from "@/lib/dtpcError"

export class FbHttpError extends Error {
  status: number
  isProxyApiError: boolean

  constructor(message: string, status: number, isProxyApiError = false) {
    super(message)
    this.name = "FbHttpError"
    this.status = status
    this.isProxyApiError = isProxyApiError
  }
}

export async function fbRequest(
  path: string,
  method = "GET",
  body?: Uint8Array | Blob,
  signal?: AbortSignal,
  extraHeaders?: HeadersInit,
  contentType = DTPC_CONTENT_TYPE,
): Promise<ArrayBuffer> {
  const headers = new Headers(extraHeaders)
  if (body instanceof Blob) {
    headers.set("Content-Type", body.type || contentType)
  } else if (body !== undefined) {
    headers.set("Content-Type", contentType)
  }
  const fetchBody: BodyInit | undefined =
    body instanceof Blob
      ? body
      : body !== undefined
        ? body.buffer instanceof ArrayBuffer
          ? (body as Uint8Array<ArrayBuffer>)
          : body.slice()
        : undefined
  const response = await fetch(path, {
    method,
    signal,
    headers,
    body: fetchBody,
  })

  if (!response.ok) {
    if (response.status === 413) {
      throw new FbHttpError("提交的数据超过服务器限制。", response.status, true)
    }
    const respType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim()
    if (respType === DTPC_CONTENT_TYPE) {
      const msg = decodeDtpcErrorMessage(await response.arrayBuffer())
      throw new FbHttpError(msg ?? `请求失败（${response.status}）`, response.status, true)
    }
    const text = await response.text().catch(() => "")
    throw new FbHttpError(text.trim() || `请求失败（${response.status}）`, response.status, false)
  }

  return response.status === 204 ? new ArrayBuffer(0) : response.arrayBuffer()
}

export const dataProxyApi = {
  execute: (input: DataProxyRequest, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-proxy",
      "POST",
      encodeDataProxyRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDataProxyResponse(new Uint8Array(buf))),
}

export const dataParseApi = {
  parse: (input: DataParseRequest, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-parse",
      "POST",
      encodeDataParseRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDataParseResponse(new Uint8Array(buf))),
}

export const dataDbApi = {
  connect: (input: DbConnectRequestPayload, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-db/connect",
      "POST",
      encodeDbConnectRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDbConnectResponse(new Uint8Array(buf))),
  query: (input: DbQueryRequestPayload, signal?: AbortSignal) =>
    fbRequest(
      "/api/data-db/query",
      "POST",
      encodeDbQueryRequest(input),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeDbQueryResponse(new Uint8Array(buf))),
}

export const dataWebhookApi = {
  poll: (input: WebhookPollRequestPayload, signal?: AbortSignal) => {
    const check = validateWebhookIdentifiers(input.projectId, input.channel)
    if (!check.ok) return Promise.reject(new Error(check.error))
    return fbRequest(
      "/api/data-webhook/poll",
      "POST",
      encodeWebhookPollRequest({
        ...input,
        projectId: check.projectId,
        channel: check.channel,
      }),
      signal,
      undefined,
      DTDF_CONTENT_TYPE,
    ).then((buf) => decodeWebhookPollResponse(new Uint8Array(buf)))
  },
  getData: (
    projectId: string,
    channel: string,
    options?: { clear?: boolean; maxRows?: number },
    signal?: AbortSignal,
  ) => {
    const check = validateWebhookIdentifiers(projectId, channel)
    if (!check.ok) return Promise.reject(new Error(check.error))
    const params = new URLSearchParams()
    if (options?.clear !== undefined) params.set("clear", String(options.clear))
    if (options?.maxRows !== undefined) {
      params.set("max_rows", String(Math.max(1, Math.trunc(options.maxRows))))
    }
    const qs = params.toString()
    return fbRequest(
      `/api/webhooks/${encodeURIComponent(check.projectId)}/${encodeURIComponent(check.channel)}/data${qs ? `?${qs}` : ""}`,
      "GET",
      undefined,
      signal,
    ).then((buf) => decodeWebhookPollResponse(new Uint8Array(buf)))
  },
  buildIngestUrl: (projectId: string, channel: string, origin?: string) => {
    const trimmedOrigin = origin?.trim().replace(/\/+$/, "") ?? ""
    const path = `/api/webhooks/${encodeURIComponent(projectId.trim())}/${encodeURIComponent(channel.trim())}`
    return trimmedOrigin ? `${trimmedOrigin}${path}` : path
  },
}
