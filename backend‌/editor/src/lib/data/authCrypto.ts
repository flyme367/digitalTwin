import {
  DTDF_CORRUPT_PARSE_ERROR,
  decodeDataFeedPayload,
  isDataFeedBuffer,
} from "@/lib/dataFeedWire"
import { dataProxyApi } from "@/lib/dataFeedApi"
import type {
  DataJwtBearerAuth,
  DataOAuth1Auth,
  DataProxyAuth,
  DataProxyRequest,
  DataSourceAuth,
  ProjectParamItem,
} from "@/lib/api"
import {
  CryptoJSShim,
  PM_SCRIPT_TIMEOUT_MS,
  PmWorkerInitError,
  canUsePmWorkerSandbox,
  createPmExpect,
  createPostmanHeadersProxy,
  md5,
  runPmScriptInWorker,
  type PmExpectChain,
  type PostmanHeaderMap,
} from "@/lib/data/pmCryptoShim"

export { md5 }

type Row = Record<string, unknown>

function isPlainRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function tryParseJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return text
  try {
    return JSON.parse(trimmed)
  } catch {
    return text
  }
}

export function buildVariablesMap(
  sourceVariables?: Record<string, string>,
  projectParams?: readonly ProjectParamItem[],
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const param of projectParams ?? []) {
    if (param.key) out[param.key] = String(param.value ?? "")
  }
  for (const [k, v] of Object.entries(sourceVariables ?? {})) {
    out[k] = String(v ?? "")
  }
  return out
}

export function interpolateDoubleBracesOnly<T>(input: T, vars: Record<string, string>): T {
  if (typeof input === "string") {
    return input.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, key: string) =>
      Object.hasOwn(vars, key) ? vars[key]! : "",
    ) as unknown as T
  }
  if (Array.isArray(input)) {
    return input.map((item) => interpolateDoubleBracesOnly(item, vars)) as unknown as T
  }
  if (isPlainRecord(input)) {
    const out: Row = {}
    for (const [k, v] of Object.entries(input)) {
      out[interpolateDoubleBracesOnly(k, vars)] = interpolateDoubleBracesOnly(v, vars)
    }
    return out as T
  }
  return input
}

export function interpolateVariables<T>(
  input: T,
  vars: Record<string, string>,
  projectParamsMap?: Record<string, string>,
): T {
  if (typeof input === "string") {
    const paramPool = projectParamsMap ?? vars
    let out = input.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, key: string) =>
      Object.hasOwn(vars, key) ? vars[key]! : "",
    )
    out = out.replace(/\{:([A-Za-z_][\w-]*)\}/g, (_match, key: string) =>
      Object.hasOwn(paramPool, key) ? paramPool[key]! : "",
    )
    out = out.replace(/\{([A-Za-z_][\w-]*):([^{}\r\n]*)\}/g, (_match, key: string, defVal: string) => {
      const val = Object.hasOwn(paramPool, key) ? paramPool[key] : undefined
      return val !== undefined && val !== "" ? val : defVal
    })
    return out as unknown as T
  }
  if (Array.isArray(input)) {
    return input.map((item) => interpolateVariables(item, vars, projectParamsMap)) as unknown as T
  }
  if (isPlainRecord(input)) {
    const out: Row = {}
    for (const [k, v] of Object.entries(input)) {
      out[interpolateVariables(k, vars, projectParamsMap)] = interpolateVariables(
        v,
        vars,
        projectParamsMap,
      )
    }
    return out as T
  }
  return input
}

/* -------------------------------------------------------------------------- */
/* RFC 1321 MD5 (re-exported from pmCryptoShim) & API Auto-Signing            */
/* -------------------------------------------------------------------------- */

export function applyApiSigning(
  query: Record<string, string>,
  signingKey: string | undefined,
  nowMs = Date.now(),
): Record<string, string> {
  const key = typeof signingKey === "string" ? signingKey : ""
  if (!key) return query
  const ts = String(Math.trunc(nowMs))
  const sign = md5(`${ts}${key}`)
  return {
    ...query,
    ts,
    sign,
  }
}

/* -------------------------------------------------------------------------- */
/* Base64Url / PEM / WebCrypto Helpers for JWT & OAuth 1.0                    */
/* -------------------------------------------------------------------------- */

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let bin = ""
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]!)
    }
    return btoa(bin)
  }
  return Buffer.from(bytes).toString("base64")
}

function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.trim().replace(/-/g, "+").replace(/_/g, "/")
  const pad = cleaned.length % 4 === 0 ? "" : "=".repeat(4 - (cleaned.length % 4))
  const full = `${cleaned}${pad}`
  if (typeof atob === "function") {
    const bin = atob(full)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  return new Uint8Array(Buffer.from(full, "base64"))
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function textToBase64Url(text: string): string {
  return bytesToBase64Url(new TextEncoder().encode(text))
}

function pemToDerBytes(pem: string): Uint8Array {
  const stripped = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "")
  return base64ToBytes(stripped)
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error("当前运行环境不支持 WebCrypto SubtleCrypto 签名")
  }
  return subtle
}

export async function signJwtBearerToken(auth: DataJwtBearerAuth): Promise<string> {
  const extraHeader = isPlainRecord(tryParseJson(auth.headersJson ?? ""))
    ? (tryParseJson(auth.headersJson ?? "") as Record<string, unknown>)
    : {}
  const payloadObj = auth.payloadJson?.trim()
    ? tryParseJson(auth.payloadJson)
    : {}
  if (!isPlainRecord(payloadObj)) {
    throw new Error("JWT Payload 必须为有效的 JSON 对象")
  }

  const header = { alg: auth.algorithm, typ: "JWT", ...extraHeader }
  const signingInput = `${textToBase64Url(JSON.stringify(header))}.${textToBase64Url(JSON.stringify(payloadObj))}`
  const data = new TextEncoder().encode(signingInput)
  const subtle = getSubtleCrypto()

  const alg = auth.algorithm
  if (alg === "HS256" || alg === "HS384" || alg === "HS512") {
    const hash = alg === "HS256" ? "SHA-256" : alg === "HS384" ? "SHA-384" : "SHA-512"
    let keyBytes: Uint8Array
    if (auth.secretBase64Encoded) {
      try {
        keyBytes = base64ToBytes(auth.secret)
        if (keyBytes.byteLength === 0) keyBytes = new TextEncoder().encode(auth.secret)
      } catch {
        keyBytes = new TextEncoder().encode(auth.secret)
      }
    } else {
      keyBytes = new TextEncoder().encode(auth.secret)
    }
    if (keyBytes.byteLength === 0) {
      throw new Error("JWT HMAC 签名需要非空 Secret")
    }
    const cryptoKey = await subtle.importKey(
      "raw",
      toArrayBuffer(keyBytes),
      { name: "HMAC", hash },
      false,
      ["sign"],
    )
    const sig = new Uint8Array(await subtle.sign("HMAC", cryptoKey, data))
    return `${signingInput}.${bytesToBase64Url(sig)}`
  }

  const der = pemToDerBytes(auth.secret)
  if (alg === "RS256" || alg === "RS384" || alg === "RS512") {
    const hash = alg === "RS256" ? "SHA-256" : alg === "RS384" ? "SHA-384" : "SHA-512"
    const cryptoKey = await subtle.importKey(
      "pkcs8",
      toArrayBuffer(der),
      { name: "RSASSA-PKCS1-v1_5", hash },
      false,
      ["sign"],
    )
    const sig = new Uint8Array(await subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, data))
    return `${signingInput}.${bytesToBase64Url(sig)}`
  }

  if (alg === "PS256" || alg === "PS384" || alg === "PS512") {
    const hash = alg === "PS256" ? "SHA-256" : alg === "PS384" ? "SHA-384" : "SHA-512"
    const saltLength = alg === "PS256" ? 32 : alg === "PS384" ? 48 : 64
    const cryptoKey = await subtle.importKey(
      "pkcs8",
      toArrayBuffer(der),
      { name: "RSA-PSS", hash },
      false,
      ["sign"],
    )
    const sig = new Uint8Array(await subtle.sign({ name: "RSA-PSS", saltLength }, cryptoKey, data))
    return `${signingInput}.${bytesToBase64Url(sig)}`
  }

  const hash = alg === "ES256" ? "SHA-256" : alg === "ES384" ? "SHA-384" : "SHA-512"
  const namedCurve = alg === "ES256" ? "P-256" : alg === "ES384" ? "P-384" : "P-521"
  const cryptoKey = await subtle.importKey(
    "pkcs8",
    toArrayBuffer(der),
    { name: "ECDSA", namedCurve },
    false,
    ["sign"],
  )
  const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash }, cryptoKey, data))
  return `${signingInput}.${bytesToBase64Url(sig)}`
}

export function encodeRfc5849(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function generateOAuthNonce(): string {
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const arr = new Uint8Array(12)
    globalThis.crypto.getRandomValues(arr)
    return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("")
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

function normalizeOAuthBaseUrl(rawUrl: string): { baseUrl: string; urlQueryPairs: [string, string][] } {
  const urlQueryPairs: [string, string][] = []
  try {
    const u = new URL(rawUrl, "http://localhost")
    for (const [k, v] of u.searchParams.entries()) {
      urlQueryPairs.push([k, v])
    }
    const isRelative = !/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(rawUrl)
    if (isRelative) {
      return { baseUrl: u.pathname, urlQueryPairs }
    }
    const portPart = u.port ? `:${u.port}` : ""
    const baseUrl = `${u.protocol.toLowerCase()}//${u.hostname.toLowerCase()}${portPart}${u.pathname}`
    return { baseUrl, urlQueryPairs }
  } catch {
    const qIdx = rawUrl.indexOf("?")
    if (qIdx === -1) return { baseUrl: rawUrl, urlQueryPairs }
    const base = rawUrl.slice(0, qIdx)
    const qs = new URLSearchParams(rawUrl.slice(qIdx + 1))
    for (const [k, v] of qs.entries()) {
      urlQueryPairs.push([k, v])
    }
    return { baseUrl: base, urlQueryPairs }
  }
}

export async function signOAuth1Request(
  auth: DataOAuth1Auth,
  req: {
    method: string
    url: string
    headers: Record<string, string>
    query: Record<string, string>
    body?: unknown
  },
): Promise<{
  headers: Record<string, string>
  query: Record<string, string>
  body?: unknown
  signature: string
  baseString: string
}> {
  const method = (req.method || "GET").toUpperCase()
  const nonce = auth.nonce?.trim() || generateOAuthNonce()
  const timestamp = auth.timestamp?.trim() || String(Math.floor(Date.now() / 1000))
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: auth.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: auth.signatureMethod,
    oauth_timestamp: timestamp,
    oauth_version: auth.version?.trim() || "1.0",
  }
  if (auth.accessToken) oauthParams.oauth_token = auth.accessToken
  if (auth.callback) oauthParams.oauth_callback = auth.callback
  if (auth.verifier) oauthParams.oauth_verifier = auth.verifier

  const { baseUrl, urlQueryPairs } = normalizeOAuthBaseUrl(req.url)
  const collected: [string, string][] = [
    ...urlQueryPairs,
    ...Object.entries(req.query ?? {}),
    ...Object.entries(oauthParams),
  ]
  const contentType = Object.entries(req.headers).find(
    ([k]) => k.toLowerCase() === "content-type",
  )?.[1]?.toLowerCase()
  if (contentType?.includes("application/x-www-form-urlencoded") && typeof req.body === "string") {
    const sp = new URLSearchParams(req.body)
    for (const [k, v] of sp.entries()) {
      collected.push([k, v])
    }
  }

  const encodedPairs = collected
    .map(([k, v]) => [encodeRfc5849(k), encodeRfc5849(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
  const paramString = encodedPairs.map(([k, v]) => `${k}=${v}`).join("&")
  const baseString = `${method}&${encodeRfc5849(baseUrl)}&${encodeRfc5849(paramString)}`
  const signingKey = `${encodeRfc5849(auth.consumerSecret)}&${encodeRfc5849(auth.tokenSecret ?? "")}`

  let signature: string
  if (auth.signatureMethod === "PLAINTEXT") {
    signature = signingKey
  } else if (
    auth.signatureMethod === "HMAC-SHA1" ||
    auth.signatureMethod === "HMAC-SHA256" ||
    auth.signatureMethod === "HMAC-SHA512"
  ) {
    const hash =
      auth.signatureMethod === "HMAC-SHA1"
        ? "SHA-1"
        : auth.signatureMethod === "HMAC-SHA256"
          ? "SHA-256"
          : "SHA-512"
    const subtle = getSubtleCrypto()
    const key = await subtle.importKey(
      "raw",
      toArrayBuffer(new TextEncoder().encode(signingKey)),
      { name: "HMAC", hash },
      false,
      ["sign"],
    )
    const sigBytes = new Uint8Array(
      await subtle.sign("HMAC", key, new TextEncoder().encode(baseString)),
    )
    signature = bytesToBase64(sigBytes)
  } else {
    const hash =
      auth.signatureMethod === "RSA-SHA1"
        ? "SHA-1"
        : auth.signatureMethod === "RSA-SHA256"
          ? "SHA-256"
          : "SHA-512"
    const subtle = getSubtleCrypto()
    const key = await subtle.importKey(
      "pkcs8",
      toArrayBuffer(pemToDerBytes(auth.consumerSecret)),
      { name: "RSASSA-PKCS1-v1_5", hash },
      false,
      ["sign"],
    )
    const sigBytes = new Uint8Array(
      await subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(baseString)),
    )
    signature = bytesToBase64(sigBytes)
  }

  const signedParams: Record<string, string> = {
    ...oauthParams,
    oauth_signature: signature,
  }

  const nextHeaders = { ...req.headers }
  const nextQuery = { ...req.query }
  let nextBody = req.body

  if (auth.addTo === "query_or_body") {
    if (method === "GET" || method === "HEAD") {
      Object.assign(nextQuery, signedParams)
    } else if (contentType?.includes("application/x-www-form-urlencoded")) {
      const sp = new URLSearchParams(typeof req.body === "string" ? req.body : "")
      for (const [k, v] of Object.entries(signedParams)) {
        sp.set(k, v)
      }
      nextBody = sp.toString()
    } else {
      Object.assign(nextQuery, signedParams)
    }
  } else {
    const headerEntries = [
      ...(auth.realm ? [`realm="${encodeRfc5849(auth.realm)}"`] : []),
      ...Object.keys(signedParams)
        .sort()
        .map((k) => `${encodeRfc5849(k)}="${encodeRfc5849(signedParams[k]!)}"`),
    ]
    nextHeaders["Authorization"] = `OAuth ${headerEntries.join(", ")}`
  }

  return {
    headers: nextHeaders,
    query: nextQuery,
    body: nextBody,
    signature,
    baseString,
  }
}

export function applyAuthHeaders(headers: Record<string, string>, auth?: DataSourceAuth) {
  if (!auth || auth.type === "none") return
  if (auth.type === "bearer" && auth.token) {
    headers["Authorization"] = `Bearer ${auth.token}`
  } else if (auth.type === "basic") {
    const creds = `${auth.username}:${auth.password}`
    const encoded = bytesToBase64(new TextEncoder().encode(creds))
    headers["Authorization"] = `Basic ${encoded}`
  } else if (auth.type === "apiKey" && auth.header) {
    headers[auth.header] = auth.value
  }
}

export async function resolveAuthForRequest(
  auth: DataSourceAuth | undefined,
  req: {
    method: string
    url: string
    headers: Record<string, string>
    query: Record<string, string>
    body?: unknown
  },
): Promise<{
  headers: Record<string, string>
  query: Record<string, string>
  body?: unknown
  wireAuth?: DataProxyAuth
}> {
  if (!auth || auth.type === "none") {
    return { headers: req.headers, query: req.query, body: req.body, wireAuth: { type: "none" } }
  }
  if (auth.type === "basic" || auth.type === "bearer" || auth.type === "apiKey") {
    return { headers: req.headers, query: req.query, body: req.body, wireAuth: auth }
  }
  if (auth.type === "jwt") {
    const token = await signJwtBearerToken(auth)
    const nextHeaders = { ...req.headers }
    const nextQuery = { ...req.query }
    if (auth.addTo === "query") {
      nextQuery[auth.queryParamName?.trim() || "token"] = token
    } else {
      const prefix = auth.headerPrefix?.trim() || "Bearer"
      nextHeaders["Authorization"] = `${prefix} ${token}`
    }
    return { headers: nextHeaders, query: nextQuery, body: req.body, wireAuth: { type: "none" } }
  }
  const signed = await signOAuth1Request(auth, req)
  return {
    headers: signed.headers,
    query: signed.query,
    body: signed.body,
    wireAuth: { type: "none" },
  }
}

export function prepareApiRequestBody(
  bodyMode: "none" | "form-data" | "x-www-form-urlencoded" | "raw" | undefined,
  body: unknown,
  rawBodyFormat: "Text" | "JSON" | "HTML" | "XML" | "JavaScript" | undefined,
  headers: Record<string, string>,
): { body: unknown; headers: Record<string, string> } {
  const nextHeaders = { ...headers }
  const hasContentType = Object.keys(nextHeaders).some((k) => k.toLowerCase() === "content-type")

  if (bodyMode === "none") {
    return { body: undefined, headers: nextHeaders }
  }

  if (bodyMode === "x-www-form-urlencoded") {
    const params = new URLSearchParams()
    if (Array.isArray(body)) {
      for (const item of body) {
        if (isPlainRecord(item) && typeof item.key === "string" && item.key.trim()) {
          params.append(item.key, String(item.value ?? ""))
        }
      }
    } else if (isPlainRecord(body)) {
      for (const [k, v] of Object.entries(body)) {
        if (k.trim()) params.append(k, String(v ?? ""))
      }
    } else if (typeof body === "string") {
      return {
        body,
        headers: hasContentType
          ? nextHeaders
          : { ...nextHeaders, "Content-Type": "application/x-www-form-urlencoded" },
      }
    }
    if (!hasContentType) {
      nextHeaders["Content-Type"] = "application/x-www-form-urlencoded"
    }
    return { body: params.toString(), headers: nextHeaders }
  }

  if (bodyMode === "form-data") {
    const entries: Record<string, string> = {}
    if (Array.isArray(body)) {
      for (const item of body) {
        if (isPlainRecord(item) && typeof item.key === "string" && item.key.trim()) {
          entries[item.key] = String(item.value ?? "")
        }
      }
    } else if (isPlainRecord(body)) {
      for (const [k, v] of Object.entries(body)) {
        if (k.trim()) entries[k] = String(v ?? "")
      }
    }
    return { body: Object.keys(entries).length > 0 ? entries : body, headers: nextHeaders }
  }

  if (bodyMode === "raw" && !hasContentType && rawBodyFormat) {
    const mimeMap: Record<NonNullable<typeof rawBodyFormat>, string> = {
      Text: "text/plain",
      JSON: "application/json",
      HTML: "text/html",
      XML: "application/xml",
      JavaScript: "application/javascript",
    }
    nextHeaders["Content-Type"] = mimeMap[rawBodyFormat]
  }
  return { body, headers: nextHeaders }
}

/* -------------------------------------------------------------------------- */
/* pm.* Script Runner & HTTP Transport                                        */
/* -------------------------------------------------------------------------- */

export interface PmScriptContext {
  variables: {
    get: (key: string) => string | undefined
    set: (key: string, value: unknown) => void
    has?: (key: string) => boolean
    unset?: (key: string) => void
    toObject: () => Record<string, string>
  }
  environment: {
    get: (key: string) => string | undefined
    set: (key: string, value: unknown) => void
    has?: (key: string) => boolean
    unset?: (key: string) => void
  }
  globals: {
    get: (key: string) => string | undefined
    set: (key: string, value: unknown) => void
    has?: (key: string) => boolean
    unset?: (key: string) => void
    toObject: () => Record<string, string>
  }
  collectionVariables: {
    get: (key: string) => string | undefined
    set: (key: string, value: unknown) => void
    has?: (key: string) => boolean
    unset?: (key: string) => void
    toObject: () => Record<string, string>
  }
  request?: {
    url: string
    method: string
    headers: PostmanHeaderMap | Record<string, string>
    query: Record<string, string>
    body: unknown
  }
  response?: {
    code: number
    status: number
    headers: Record<string, string>
    data: unknown
    json: () => unknown
    text: () => string
  }
  test: (name: string, fn: () => void) => void
  expect: (actual: unknown) => PmExpectChain
  sendRequest: (
    req: string | { url: string; method?: string; headers?: Record<string, string>; data?: unknown; body?: unknown },
    callback?: (err: Error | null, res?: { code: number; status: number; headers: Record<string, string>; data: unknown; json: () => unknown; text: () => string }) => void,
  ) => Promise<{ code: number; status: number; headers: Record<string, string>; data: unknown; json: () => unknown; text: () => string }>
}

type PmInternalBacking = {
  vars: Record<string, string>
  requestState?: PmScriptContext["request"]
  rawHeaders?: Record<string, string>
  responseState?: PmScriptContext["response"]
  testLogs: string[]
}

const PM_BACKING_MAP = new WeakMap<PmScriptContext, PmInternalBacking>()

const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...params: unknown[]) => Promise<unknown>

export function buildRequestUrl(base: string, query?: Record<string, string>): string {
  const entries = Object.entries(query ?? {}).filter(([k]) => k.trim() !== "")
  if (entries.length === 0) return base
  const sep = base.includes("?") ? "&" : "?"
  const qs = entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
  return `${base}${sep}${qs}`
}

function getHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

export async function executeHttpTransport(
  req: DataProxyRequest,
  signal?: AbortSignal,
): Promise<{ status: number; headers: Record<string, string>; data: unknown; rawText: string; elapsedMs: number }> {
  const started = Date.now()
  const trimmedUrl = req.url.trim()
  const isRelative = trimmedUrl.startsWith("/") && !trimmedUrl.startsWith("//")
  let res: Awaited<ReturnType<typeof dataProxyApi.execute>> | null = null
  try {
    res = await dataProxyApi.execute(req, signal)
  } catch (proxyError) {
    const isExplicitProxyRejection =
      proxyError instanceof Error &&
      ((proxyError as { isProxyApiError?: boolean }).isProxyApiError === true ||
        proxyError.message.includes("DTDF"))
    const canFallbackDirect =
      !isExplicitProxyRejection &&
      typeof fetch === "function" &&
      (isRelative || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(trimmedUrl))
    if (!canFallbackDirect) {
      throw proxyError
    }
    const url = buildRequestUrl(trimmedUrl, req.query)
    const headers: Record<string, string> = { ...req.headers }
    applyAuthHeaders(headers, req.auth)
    const method = (req.method ?? "GET").toUpperCase()
    const hasBody = method !== "GET" && method !== "HEAD" && req.body !== undefined && req.body !== ""
    if (hasBody && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json"
    }
    const response = await fetch(url, {
      method,
      headers,
      signal,
      body: hasBody ? (typeof req.body === "string" ? req.body : JSON.stringify(req.body)) : undefined,
    })
    const buf =
      typeof response.arrayBuffer === "function"
        ? new Uint8Array(await response.arrayBuffer())
        : new TextEncoder().encode(await response.text())
    const resHeaders: Record<string, string> = {}
    response.headers.forEach((v, k) => {
      resHeaders[k] = v
    })
    let rawText: string
    let data: unknown
    if (isDataFeedBuffer(buf)) {
      const decoded = decodeDataFeedPayload(buf)
      data = decoded.data
      rawText = decoded.rawText
    } else if (
      response.status < 400 &&
      (getHeaderCaseInsensitive(resHeaders, "content-type") ?? "").toLowerCase().includes("flatbuffers")
    ) {
      throw new Error(DTDF_CORRUPT_PARSE_ERROR)
    } else {
      rawText = new TextDecoder().decode(buf)
      data = tryParseJson(rawText)
    }
    return {
      status: response.status,
      headers: resHeaders,
      data,
      rawText,
      elapsedMs: Date.now() - started,
    }
  }

  let data: unknown
  let rawText = res.bodyText ?? ""
  if (res.bodyJson !== undefined) {
    data = res.bodyJson
    if (!rawText) rawText = typeof data === "string" ? data : JSON.stringify(data)
  } else if (res.parsedTables && res.parsedTables.length > 0) {
    const primary = res.parsedTable ?? res.parsedTables[0]
    data = { ...primary, tables: res.parsedTables }
    if (!rawText) rawText = JSON.stringify(data)
  } else if (res.parsedTable !== undefined) {
    data = res.parsedTable
    if (!rawText) rawText = JSON.stringify(data)
  } else if (res.bodyBytes && isDataFeedBuffer(res.bodyBytes)) {
    const decoded = decodeDataFeedPayload(res.bodyBytes)
    data = decoded.data
    if (!rawText) rawText = decoded.rawText
  } else if (
    res.status < 400 &&
    !rawText &&
    (getHeaderCaseInsensitive(res.headers, "content-type") ?? "").toLowerCase().includes("flatbuffers")
  ) {
    throw new Error(DTDF_CORRUPT_PARSE_ERROR)
  } else {
    data = tryParseJson(rawText)
  }
  return {
    status: res.status,
    headers: res.headers ?? {},
    data,
    rawText,
    elapsedMs: res.elapsedMs ?? Date.now() - started,
  }
}

export function createPmContext(
  vars: Record<string, string>,
  requestState?: PmScriptContext["request"],
  responseState?: PmScriptContext["response"],
  signal?: AbortSignal,
): PmScriptContext {
  const rawHeaders = requestState ? requestState.headers : undefined
  const proxiedRequest = requestState
    ? {
        get url() { return requestState.url },
        set url(v: string) { requestState.url = v },
        get method() { return requestState.method },
        set method(v: string) { requestState.method = v },
        headers: createPostmanHeadersProxy(requestState.headers),
        get query() { return requestState.query },
        set query(v: Record<string, string>) { requestState.query = v },
        get body() { return requestState.body },
        set body(v: unknown) { requestState.body = v },
      }
    : undefined

  const varStore = {
    get: (key: string) => vars[key],
    set: (key: string, value: unknown) => {
      vars[key] = value === undefined || value === null ? "" : String(value)
    },
    has: (key: string) => Object.hasOwn(vars, key),
    unset: (key: string) => {
      delete vars[key]
    },
    toObject: () => ({ ...vars }),
  }
  const testLogs: string[] = []

  const ctx: PmScriptContext = {
    variables: varStore,
    environment: {
      get: varStore.get,
      set: varStore.set,
      has: varStore.has,
      unset: varStore.unset,
    },
    globals: varStore,
    collectionVariables: varStore,
    ...(proxiedRequest ? { request: proxiedRequest } : {}),
    ...(responseState ? { response: responseState } : {}),
    test: (name: string, fn: () => void) => {
      try {
        fn()
        testLogs.push(`[PASS] ${name}`)
      } catch (err) {
        testLogs.push(`[FAIL] ${name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    expect: createPmExpect,
    sendRequest: async (req, callback) => {
      const normalized = typeof req === "string" ? { url: req, method: "GET" } : req
      try {
        const res = await executeHttpTransport(
          {
            url: interpolateVariables(normalized.url, vars),
            method: (normalized.method?.toUpperCase() ?? "GET") as DataProxyRequest["method"],
            headers: interpolateVariables(normalized.headers ?? {}, vars),
            body: interpolateVariables(normalized.data ?? normalized.body, vars),
          },
          signal,
        )
        const pmRes = {
          code: res.status,
          status: res.status,
          headers: res.headers,
          data: res.data,
          json: () => res.data,
          text: () => res.rawText,
        }
        callback?.(null, pmRes)
        return pmRes
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        callback?.(error)
        throw error
      }
    },
  }
  PM_BACKING_MAP.set(ctx, {
    vars,
    requestState,
    rawHeaders,
    responseState,
    testLogs,
  })
  return ctx
}

export async function runPmScript(
  code: string | undefined,
  pm: PmScriptContext,
  logs: string[],
): Promise<unknown> {
  const trimmed = code?.trim()
  if (!trimmed) return undefined
  const backing = PM_BACKING_MAP.get(pm)

  // Prefer DOM-isolated Web Worker sandbox in browser environments (`DEF-DATA-08`).
  if (canUsePmWorkerSandbox()) {
    try {
      const reqSnapshot = backing?.requestState
        ? {
            url: backing.requestState.url,
            method: backing.requestState.method,
            headers: { ...(backing.rawHeaders ?? backing.requestState.headers) },
            query: { ...backing.requestState.query },
            body: backing.requestState.body,
          }
        : pm.request
          ? {
              url: pm.request.url,
              method: pm.request.method,
              headers: { ...pm.request.headers },
              query: { ...pm.request.query },
              body: pm.request.body,
            }
          : undefined
      const resSnapshot = pm.response
        ? {
            code: pm.response.code,
            status: pm.response.status,
            headers: { ...pm.response.headers },
            data: pm.response.data,
            rawText: pm.response.text(),
          }
        : undefined
      const out = await runPmScriptInWorker({
        code: trimmed,
        vars: pm.variables.toObject(),
        request: reqSnapshot,
        response: resSnapshot,
        timeoutMs: PM_SCRIPT_TIMEOUT_MS,
        onSendRequest: async (req) => {
          const r = await pm.sendRequest(
            req as string | { url: string; method?: string; headers?: Record<string, string>; data?: unknown; body?: unknown },
          )
          return {
            code: r.code,
            status: r.status,
            headers: r.headers,
            data: r.data,
            rawText: r.text(),
          }
        },
      })
      for (const l of out.logs) logs.push(l)
      const prevVarKeys = Object.keys(pm.variables.toObject())
      for (const prevKey of prevVarKeys) {
        if (!Object.hasOwn(out.vars, prevKey)) {
          pm.variables.unset?.(prevKey)
          if (backing) delete backing.vars[prevKey]
        }
      }
      for (const [k, v] of Object.entries(out.vars)) {
        pm.variables.set(k, v)
      }
      if (out.request) {
        if (backing?.requestState) {
          backing.requestState.url = out.request.url
          backing.requestState.method = out.request.method
          if (backing.rawHeaders) {
            for (const k of Object.keys(backing.rawHeaders)) delete backing.rawHeaders[k]
            Object.assign(backing.rawHeaders, out.request.headers)
          }
          for (const k of Object.keys(backing.requestState.query)) delete backing.requestState.query[k]
          Object.assign(backing.requestState.query, out.request.query)
          backing.requestState.body = out.request.body
        } else if (pm.request) {
          pm.request.url = out.request.url
          pm.request.method = out.request.method
          for (const k of Object.keys(pm.request.headers)) delete (pm.request.headers as Record<string, string>)[k]
          Object.assign(pm.request.headers, out.request.headers)
          for (const k of Object.keys(pm.request.query)) delete pm.request.query[k]
          Object.assign(pm.request.query, out.request.query)
          pm.request.body = out.request.body
        }
      }
      return out.result
    } catch (workerErr) {
      // ONLY fall back when Worker instantiation/boot itself is blocked by CSP/environment;
      // user script errors or timeouts NEVER escape the Worker onto the main thread (`DEF-DATA-08`).
      if (!(workerErr instanceof PmWorkerInitError)) {
        throw workerErr
      }
    }
  }

  const sandboxConsole = {
    log: (...args: unknown[]) =>
      logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")),
    warn: (...args: unknown[]) => logs.push(`[warn] ${args.map(String).join(" ")}`),
    error: (...args: unknown[]) => logs.push(`[error] ${args.map(String).join(" ")}`),
  }
  const fn = new AsyncFunctionCtor(
    "pm",
    "console",
    "CryptoJS",
    "window",
    "document",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "globalThis",
    "self",
    "top",
    "parent",
    "location",
    "navigator",
    "process",
    trimmed,
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const execPromise = fn(
      pm,
      sandboxConsole,
      CryptoJSShim,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    )
    const result = await Promise.race([
      execPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`脚本执行超时（超过 ${PM_SCRIPT_TIMEOUT_MS}ms）`)),
          PM_SCRIPT_TIMEOUT_MS,
        )
      }),
    ])
    if (backing && backing.testLogs.length > 0) {
      logs.push(...backing.testLogs.splice(0, backing.testLogs.length))
    }
    return result
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
