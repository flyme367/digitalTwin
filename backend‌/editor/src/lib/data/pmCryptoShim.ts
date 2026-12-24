/**
 * Synchronous RFC 1321 MD5 + CryptoJS-compatible hash/HMAC/encoding shim,
 * Postman `pm.request.headers` Proxy, `pm.expect`, and DOM-isolated Web Worker
 * sandbox helper for API pre/post scripts (`DEF-DATA-08`).
 */

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
] as const

const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0,
)

export function md5(input: string | Uint8Array): string {
  const raw = typeof input === "string" ? new TextEncoder().encode(input) : input
  const bitLen = raw.length * 8
  const paddedLen = (((raw.length + 8) >> 6) + 1) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(raw)
  buf[raw.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, bitLen >>> 0, true)
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  const M = new Uint32Array(16)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j += 1) {
      M[j] = view.getUint32(offset + j * 4, true)
    }
    let A = a0
    let B = b0
    let C = c0
    let D = d0
    for (let i = 0; i < 64; i += 1) {
      let F: number
      let g: number
      if (i < 16) {
        F = (B & C) | (~B & D)
        g = i
      } else if (i < 32) {
        F = (D & B) | (~D & C)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        F = B ^ C ^ D
        g = (3 * i + 5) % 16
      } else {
        F = C ^ (B | ~D)
        g = (7 * i) % 16
      }
      const temp = D
      D = C
      C = B
      const sum = (A + F + MD5_K[i]! + M[g]!) >>> 0
      const shift = MD5_S[i]!
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0
      B = (B + rotated) >>> 0
      A = temp
    }
    a0 = (a0 + A) >>> 0
    b0 = (b0 + B) >>> 0
    c0 = (c0 + C) >>> 0
    d0 = (d0 + D) >>> 0
  }

  const out = new Uint8Array(16)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, a0, true)
  outView.setUint32(4, b0, true)
  outView.setUint32(8, c0, true)
  outView.setUint32(12, d0, true)
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("")
}

export interface WordArrayLike {
  readonly bytes: Uint8Array
  toString(encoder?: CryptoEncoder): string
}

export interface CryptoEncoder {
  stringify(wa: WordArrayLike | Uint8Array): string
  parse(text: string): WordArrayLike
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0")
  }
  return out
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "")
  const len = Math.floor(clean.length / 2)
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0
  }
  return out
}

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
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
    return out
  }
  return new Uint8Array(Buffer.from(full, "base64"))
}

function toBytes(input: unknown): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input && typeof input === "object" && "bytes" in input && (input as WordArrayLike).bytes instanceof Uint8Array) {
    return (input as WordArrayLike).bytes
  }
  return new TextEncoder().encode(input === undefined || input === null ? "" : String(input))
}

function makeWordArray(bytes: Uint8Array): WordArrayLike {
  return {
    bytes,
    toString(encoder?: CryptoEncoder): string {
      if (encoder && typeof encoder.stringify === "function") {
        return encoder.stringify(this)
      }
      return bytesToHex(bytes)
    },
  }
}

// Pure-JS synchronous SHA-1 (FIPS 180-4)
function sha1Bytes(input: Uint8Array): Uint8Array {
  const msgLen = input.length
  const bitLen = msgLen * 8
  const paddedLen = (((msgLen + 8) >> 6) + 1) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(input)
  buf[msgLen] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0
  const w = new Uint32Array(80)

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 80; i += 1) {
      const x = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!
      w[i] = ((x << 1) | (x >>> 31)) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    for (let i = 0; i < 80; i += 1) {
      let f: number
      let k: number
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]!) >>> 0
      e = d
      d = c
      c = ((b << 30) | (b >>> 2)) >>> 0
      b = a
      a = temp
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
  }
  const out = new Uint8Array(20)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0, false)
  outView.setUint32(4, h1, false)
  outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false)
  outView.setUint32(16, h4, false)
  return out
}

// Pure-JS synchronous SHA-256 (FIPS 180-4)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

function sha256Bytes(input: Uint8Array): Uint8Array {
  const msgLen = input.length
  const bitLen = msgLen * 8
  const paddedLen = (((msgLen + 8) >> 6) + 1) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(input)
  buf[msgLen] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0, false)
  outView.setUint32(4, h1, false)
  outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false)
  outView.setUint32(16, h4, false)
  outView.setUint32(20, h5, false)
  outView.setUint32(24, h6, false)
  outView.setUint32(28, h7, false)
  return out
}

function hmacWithHash(
  hashFn: (data: Uint8Array) => Uint8Array,
  blockSize: number,
  keyInput: Uint8Array,
  msgInput: Uint8Array,
): Uint8Array {
  let key = keyInput
  if (key.length > blockSize) {
    key = hashFn(key)
  }
  const keyBlock = new Uint8Array(blockSize)
  keyBlock.set(key)
  const ipad = new Uint8Array(blockSize + msgInput.length)
  for (let i = 0; i < blockSize; i += 1) ipad[i] = keyBlock[i]! ^ 0x36
  ipad.set(msgInput, blockSize)
  const inner = hashFn(ipad)
  const opad = new Uint8Array(blockSize + inner.length)
  for (let i = 0; i < blockSize; i += 1) opad[i] = keyBlock[i]! ^ 0x5c
  opad.set(inner, blockSize)
  return hashFn(opad)
}

// Pure-JS synchronous SHA-512 (FIPS 180-4) using BigInt for full parity with server-side script_eval.rs
const SHA512_K = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
] as const

const MASK64 = 0xffffffffffffffffn

function rotr64(x: bigint, n: bigint): bigint {
  return ((x >> n) | ((x << (64n - n)) & MASK64)) & MASK64
}

function sha512Bytes(input: Uint8Array): Uint8Array {
  const msgLen = input.length
  const bitLen = BigInt(msgLen) * 8n
  const paddedLen = (((msgLen + 16) >> 7) + 1) * 128
  const buf = new Uint8Array(paddedLen)
  buf.set(input)
  buf[msgLen] = 0x80
  const view = new DataView(buf.buffer)
  view.setBigUint64(paddedLen - 16, bitLen >> 64n, false)
  view.setBigUint64(paddedLen - 8, bitLen & MASK64, false)

  let h0 = 0x6a09e667f3bcc908n
  let h1 = 0xbb67ae8584caa73bn
  let h2 = 0x3c6ef372fe94f82bn
  let h3 = 0xa54ff53a5f1d36f1n
  let h4 = 0x510e527fade682d1n
  let h5 = 0x9b05688c2b3e6c1fn
  let h6 = 0x1f83d9abfb41bd6bn
  let h7 = 0x5be0cd19137e2179n
  const w = new BigUint64Array(80)

  for (let off = 0; off < paddedLen; off += 128) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getBigUint64(off + i * 8, false)
    for (let i = 16; i < 80; i += 1) {
      const s0 = rotr64(w[i - 15]!, 1n) ^ rotr64(w[i - 15]!, 8n) ^ (w[i - 15]! >> 7n)
      const s1 = rotr64(w[i - 2]!, 19n) ^ rotr64(w[i - 2]!, 61n) ^ (w[i - 2]! >> 6n)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) & MASK64
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 80; i += 1) {
      const S1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n)
      const ch = (e & f) ^ ((~e & MASK64) & g)
      const t1 = (h + S1 + ch + SHA512_K[i]! + w[i]!) & MASK64
      const S0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) & MASK64
      h = g; g = f; f = e; e = (d + t1) & MASK64
      d = c; c = b; b = a; a = (t1 + t2) & MASK64
    }
    h0 = (h0 + a) & MASK64; h1 = (h1 + b) & MASK64; h2 = (h2 + c) & MASK64; h3 = (h3 + d) & MASK64
    h4 = (h4 + e) & MASK64; h5 = (h5 + f) & MASK64; h6 = (h6 + g) & MASK64; h7 = (h7 + h) & MASK64
  }
  const out = new Uint8Array(64)
  const outView = new DataView(out.buffer)
  const hs = [h0, h1, h2, h3, h4, h5, h6, h7]
  for (let i = 0; i < 8; i += 1) outView.setBigUint64(i * 8, hs[i]!, false)
  return out
}

function md5Bytes(input: Uint8Array): Uint8Array {
  return hexToBytes(md5(input))
}

export const CryptoJSShim = {
  enc: {
    Hex: {
      stringify: (wa: WordArrayLike | Uint8Array) => bytesToHex(toBytes(wa)),
      parse: (text: string) => makeWordArray(hexToBytes(text)),
    } satisfies CryptoEncoder,
    Base64: {
      stringify: (wa: WordArrayLike | Uint8Array) => bytesToBase64(toBytes(wa)),
      parse: (text: string) => makeWordArray(base64ToBytes(text)),
    } satisfies CryptoEncoder,
    Utf8: {
      stringify: (wa: WordArrayLike | Uint8Array) => new TextDecoder().decode(toBytes(wa)),
      parse: (text: string) => makeWordArray(new TextEncoder().encode(text)),
    } satisfies CryptoEncoder,
    Latin1: {
      stringify: (wa: WordArrayLike | Uint8Array) => {
        const b = toBytes(wa)
        let s = ""
        for (let i = 0; i < b.length; i += 1) s += String.fromCharCode(b[i]!)
        return s
      },
      parse: (text: string) => {
        const out = new Uint8Array(text.length)
        for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff
        return makeWordArray(out)
      },
    } satisfies CryptoEncoder,
  },
  MD5: (msg: unknown) => makeWordArray(md5Bytes(toBytes(msg))),
  SHA1: (msg: unknown) => makeWordArray(sha1Bytes(toBytes(msg))),
  SHA256: (msg: unknown) => makeWordArray(sha256Bytes(toBytes(msg))),
  SHA512: (msg: unknown) => makeWordArray(sha512Bytes(toBytes(msg))),
  HmacMD5: (msg: unknown, key: unknown) =>
    makeWordArray(hmacWithHash(md5Bytes, 64, toBytes(key), toBytes(msg))),
  HmacSHA1: (msg: unknown, key: unknown) =>
    makeWordArray(hmacWithHash(sha1Bytes, 64, toBytes(key), toBytes(msg))),
  HmacSHA256: (msg: unknown, key: unknown) =>
    makeWordArray(hmacWithHash(sha256Bytes, 64, toBytes(key), toBytes(msg))),
  HmacSHA512: (msg: unknown, key: unknown) =>
    makeWordArray(hmacWithHash(sha512Bytes, 128, toBytes(key), toBytes(msg))),
}

export type PostmanHeaderMap = Record<string, string> & {
  add: (header: string | { key?: string; name?: string; value?: unknown }, value?: unknown) => void
  upsert: (header: string | { key?: string; name?: string; value?: unknown }, value?: unknown) => void
  get: (name: string) => string | undefined
  has: (name: string) => boolean
  remove: (name: string) => void
  toObject: () => Record<string, string>
}

/**
 * Wraps a plain `Record<string, string>` headers object in a Proxy that supports BOTH
 * plain-object property access (`pm.request.headers["X-Foo"] = "bar"`, `Object.keys(...)`)
 * AND Postman HeaderList methods (`add`, `upsert`, `get`, `has`, `remove`, `toObject`)
 * without polluting enumerable header keys (`DEF-DATA-08`).
 */
export function createPostmanHeadersProxy(target: Record<string, string>): PostmanHeaderMap {
  const upsertEntry = (
    header: string | { key?: string; name?: string; value?: unknown },
    value?: unknown,
  ) => {
    let k = ""
    let v = ""
    if (typeof header === "string") {
      k = header.trim()
      v = value === undefined || value === null ? "" : String(value)
    } else if (header && typeof header === "object") {
      k = String(header.key ?? header.name ?? "").trim()
      v = header.value === undefined || header.value === null ? "" : String(header.value)
    }
    if (!k) return
    // Replace case-insensitively to prevent duplicate headers
    for (const existingKey of Object.keys(target)) {
      if (existingKey.toLowerCase() === k.toLowerCase() && existingKey !== k) {
        delete target[existingKey]
      }
    }
    target[k] = v
  }

  const methods: Record<string, unknown> = {
    add: upsertEntry,
    upsert: upsertEntry,
    get: (name: string) => {
      const low = String(name ?? "").toLowerCase()
      for (const [k, v] of Object.entries(target)) {
        if (k.toLowerCase() === low) return v
      }
      return undefined
    },
    has: (name: string) => {
      const low = String(name ?? "").toLowerCase()
      return Object.keys(target).some((k) => k.toLowerCase() === low)
    },
    remove: (name: string) => {
      const low = String(name ?? "").toLowerCase()
      for (const k of Object.keys(target)) {
        if (k.toLowerCase() === low) delete target[k]
      }
    },
    toObject: () => ({ ...target }),
  }

  return new Proxy(target as PostmanHeaderMap, {
    get(obj, prop, receiver) {
      if (typeof prop === "string" && Object.hasOwn(methods, prop)) {
        return methods[prop]
      }
      return Reflect.get(obj, prop, receiver)
    },
    set(obj, prop, value) {
      if (typeof prop === "string") {
        upsertEntry(prop, value)
        return true
      }
      return Reflect.set(obj, prop, value)
    },
    ownKeys(obj) {
      return Reflect.ownKeys(obj)
    },
    getOwnPropertyDescriptor(obj, prop) {
      return Reflect.getOwnPropertyDescriptor(obj, prop)
    },
  })
}

/**
 * Checks custom HTTP header values for non-ISO-8859-1 / non-ASCII characters (such as Chinese text)
 * that would cause silent Latin-1 mojibake or fetch TypeErrors (`DEF-DATA-08` P2).
 */
export function findNonAsciiHeaderWarnings(headers: Record<string, string>): string[] {
  const warnings: string[] = []
  for (const [k, v] of Object.entries(headers)) {
    if (/[^\x20-\x7e]/.test(String(v))) {
      warnings.push(
        `请求头 "${k}" 包含非 ASCII 字符（HTTP Header 仅支持 ASCII/ISO-8859-1，建议改用 encodeURIComponent / Base64 或移至查询参数）`,
      )
    }
  }
  return warnings
}

export interface PmExpectChain {
  to: PmExpectChain
  be: PmExpectChain
  have: PmExpectChain
  not: PmExpectChain
  eql: (expected: unknown) => void
  equal: (expected: unknown) => void
  include: (expected: unknown) => void
  property: (name: string, val?: unknown) => void
  a: (typeName: string) => void
  an: (typeName: string) => void
  ok: boolean
  true: boolean
  false: boolean
  null: boolean
  undefined: boolean
}

export function createPmExpect(actual: unknown): PmExpectChain {
  let negated = false
  const assertCond = (ok: boolean, msg: string) => {
    const pass = negated ? !ok : ok
    if (!pass) throw new Error(msg)
  }
  const chain: PmExpectChain = {
    get to() { return chain },
    get be() { return chain },
    get have() { return chain },
    get not() {
      negated = !negated
      return chain
    },
    equal(expected: unknown) {
      assertCond(actual === expected, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to equal ${JSON.stringify(expected)}`)
    },
    eql(expected: unknown) {
      assertCond(
        JSON.stringify(actual) === JSON.stringify(expected),
        `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to deep-equal ${JSON.stringify(expected)}`,
      )
    },
    include(expected: unknown) {
      const ok =
        typeof actual === "string"
          ? actual.includes(String(expected))
          : Array.isArray(actual)
            ? actual.includes(expected)
            : false
      assertCond(ok, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to include ${JSON.stringify(expected)}`)
    },
    property(name: string, val?: unknown) {
      const has = actual !== null && typeof actual === "object" && Object.hasOwn(actual as object, name)
      const ok = arguments.length >= 2 ? has && (actual as Record<string, unknown>)[name] === val : has
      assertCond(ok, `Expected object ${negated ? "not " : ""}to have property "${name}"`)
    },
    a(typeName: string) {
      const low = typeName.toLowerCase()
      const ok = low === "array" ? Array.isArray(actual) : low === "null" ? actual === null : typeof actual === low
      assertCond(ok, `Expected ${typeof actual} ${negated ? "not " : ""}to be a ${typeName}`)
    },
    an(typeName: string) {
      chain.a(typeName)
    },
    get ok() {
      assertCond(Boolean(actual), `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to be truthy`)
      return true
    },
    get true() {
      assertCond(actual === true, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to be true`)
      return true
    },
    get false() {
      assertCond(actual === false, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to be false`)
      return true
    },
    get null() {
      assertCond(actual === null, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to be null`)
      return true
    },
    get undefined() {
      assertCond(actual === undefined, `Expected ${JSON.stringify(actual)} ${negated ? "not " : ""}to be undefined`)
      return true
    },
  }
  return chain
}

export const PM_SCRIPT_TIMEOUT_MS = 5_000

/**
 * Self-contained Web Worker bootstrap that runs API pre/post scripts in a DOM-isolated
 * Worker thread with shadowed network/storage globals, full pure-JS CryptoJS shim,
 * Postman HeaderList proxy, and bridged `pm.sendRequest` (`DEF-DATA-08`).
 */
const WORKER_BOOTSTRAP_SOURCE = `
"use strict";
const postToHost = self.postMessage.bind(self);
// Hard-remove network/storage/script-loading APIs from Worker globalThis so even
// Function("return fetch")() or (0, eval)("this").fetch cannot bypass sandbox isolation.
for (const blockedGlobal of [
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource",
  "importScripts", "indexedDB", "caches", "BroadcastChannel", "SharedWorker", "Worker",
]) {
  try {
    Object.defineProperty(globalThis, blockedGlobal, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    try { globalThis[blockedGlobal] = undefined; } catch {}
  }
}
const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const hexToBytes = (h) => {
  const c = String(h).trim().replace(/^0x/i, "");
  const out = new Uint8Array(Math.floor(c.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(c.slice(i * 2, i * 2 + 2), 16) || 0;
  return out;
};
const bytesToBase64 = (b) => {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
};
const base64ToBytes = (s) => {
  const c = String(s).trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = c.length % 4 === 0 ? "" : "=".repeat(4 - (c.length % 4));
  const bin = atob(c + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const toBytes = (x) => x instanceof Uint8Array ? x : (x && x.bytes instanceof Uint8Array ? x.bytes : new TextEncoder().encode(x == null ? "" : String(x)));
const makeWA = (bytes) => ({ bytes, __dtWordArray: true, toString(enc) { return enc && typeof enc.stringify === "function" ? enc.stringify(this) : bytesToHex(bytes); } });
const MD5_S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
const MD5_K = Array.from({length:64}, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
const md5Bytes = (raw) => {
  const bitLen = raw.length * 8, pLen = (((raw.length + 8) >> 6) + 1) * 64;
  const buf = new Uint8Array(pLen); buf.set(raw); buf[raw.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(pLen - 8, bitLen >>> 0, true);
  view.setUint32(pLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < pLen; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const tmp = D; D = C; C = B;
      const sum = (A + F + MD5_K[i] + M[g]) >>> 0, sh = MD5_S[i];
      B = (B + (((sum << sh) | (sum >>> (32 - sh))) >>> 0)) >>> 0;
      A = tmp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16), ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return out;
};
const sha1Bytes = (input) => {
  const n = input.length, bitLen = n * 8, pLen = (((n + 8) >> 6) + 1) * 64;
  const buf = new Uint8Array(pLen); buf.set(input); buf[n] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(pLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(pLen - 4, bitLen >>> 0, false);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < pLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) { const x = w[i-3]^w[i-8]^w[i-14]^w[i-16]; w[i] = ((x<<1)|(x>>>31))>>>0; }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const tmp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20), ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false); ov.setUint32(4, h1, false); ov.setUint32(8, h2, false); ov.setUint32(12, h3, false); ov.setUint32(16, h4, false);
  return out;
};
const S256_K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const r32 = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
const sha256Bytes = (input) => {
  const n = input.length, bitLen = n * 8, pLen = (((n + 8) >> 6) + 1) * 64;
  const buf = new Uint8Array(pLen); buf.set(input); buf[n] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(pLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(pLen - 4, bitLen >>> 0, false);
  let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < pLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = r32(w[i-15],7)^r32(w[i-15],18)^(w[i-15]>>>3);
      const s1 = r32(w[i-2],17)^r32(w[i-2],19)^(w[i-2]>>>10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for (let i = 0; i < 64; i++) {
      const S1 = r32(e,6)^r32(e,11)^r32(e,25), ch = (e&f)^(~e&g), t1 = (h+S1+ch+S256_K[i]+w[i])>>>0;
      const S0 = r32(a,2)^r32(a,13)^r32(a,22), maj = (a&b)^(a&c)^(b&c), t2 = (S0+maj)>>>0;
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    h0=(h0+a)>>>0;h1=(h1+b)>>>0;h2=(h2+c)>>>0;h3=(h3+d)>>>0;h4=(h4+e)>>>0;h5=(h5+f)>>>0;h6=(h6+g)>>>0;h7=(h7+h)>>>0;
  }
  const out = new Uint8Array(32), ov = new DataView(out.buffer);
  [h0,h1,h2,h3,h4,h5,h6,h7].forEach((v, i) => ov.setUint32(i * 4, v, false));
  return out;
};
const S512_K = [0x428a2f98d728ae22n,0x7137449123ef65cdn,0xb5c0fbcfec4d3b2fn,0xe9b5dba58189dbbcn,0x3956c25bf348b538n,0x59f111f1b605d019n,0x923f82a4af194f9bn,0xab1c5ed5da6d8118n,0xd807aa98a3030242n,0x12835b0145706fben,0x243185be4ee4b28cn,0x550c7dc3d5ffb4e2n,0x72be5d74f27b896fn,0x80deb1fe3b1696b1n,0x9bdc06a725c71235n,0xc19bf174cf692694n,0xe49b69c19ef14ad2n,0xefbe4786384f25e3n,0x0fc19dc68b8cd5b5n,0x240ca1cc77ac9c65n,0x2de92c6f592b0275n,0x4a7484aa6ea6e483n,0x5cb0a9dcbd41fbd4n,0x76f988da831153b5n,0x983e5152ee66dfabn,0xa831c66d2db43210n,0xb00327c898fb213fn,0xbf597fc7beef0ee4n,0xc6e00bf33da88fc2n,0xd5a79147930aa725n,0x06ca6351e003826fn,0x142929670a0e6e70n,0x27b70a8546d22ffcn,0x2e1b21385c26c926n,0x4d2c6dfc5ac42aedn,0x53380d139d95b3dfn,0x650a73548baf63den,0x766a0abb3c77b2a8n,0x81c2c92e47edaee6n,0x92722c851482353bn,0xa2bfe8a14cf10364n,0xa81a664bbc423001n,0xc24b8b70d0f89791n,0xc76c51a30654be30n,0xd192e819d6ef5218n,0xd69906245565a910n,0xf40e35855771202an,0x106aa07032bbd1b8n,0x19a4c116b8d2d0c8n,0x1e376c085141ab53n,0x2748774cdf8eeb99n,0x34b0bcb5e19b48a8n,0x391c0cb3c5c95a63n,0x4ed8aa4ae3418acbn,0x5b9cca4f7763e373n,0x682e6ff3d6b2b8a3n,0x748f82ee5defb2fcn,0x78a5636f43172f60n,0x84c87814a1f0ab72n,0x8cc702081a6439ecn,0x90befffa23631e28n,0xa4506cebde82bde9n,0xbef9a3f7b2c67915n,0xc67178f2e372532bn,0xca273eceea26619cn,0xd186b8c721c0c207n,0xeada7dd6cde0eb1en,0xf57d4f7fee6ed178n,0x06f067aa72176fban,0x0a637dc5a2c898a6n,0x113f9804bef90daen,0x1b710b35131c471bn,0x28db77f523047d84n,0x32caab7b40c72493n,0x3c9ebe0a15c9bebcn,0x431d67c49c100d4cn,0x4cc5d4becb3e42b6n,0x597f299cfc657e2an,0x5fcb6fab3ad6faecn,0x6c44198c4a475817n];
const M64 = 0xffffffffffffffffn;
const r64 = (x, n) => ((x >> n) | ((x << (64n - n)) & M64)) & M64;
const sha512Bytes = (input) => {
  const n = input.length, bitLen = BigInt(n) * 8n, pLen = (((n + 16) >> 7) + 1) * 128;
  const buf = new Uint8Array(pLen); buf.set(input); buf[n] = 0x80;
  const view = new DataView(buf.buffer);
  view.setBigUint64(pLen - 16, bitLen >> 64n, false);
  view.setBigUint64(pLen - 8, bitLen & M64, false);
  let h0=0x6a09e667f3bcc908n,h1=0xbb67ae8584caa73bn,h2=0x3c6ef372fe94f82bn,h3=0xa54ff53a5f1d36f1n,h4=0x510e527fade682d1n,h5=0x9b05688c2b3e6c1fn,h6=0x1f83d9abfb41bd6bn,h7=0x5be0cd19137e2179n;
  const w = new Array(80);
  for (let off = 0; off < pLen; off += 128) {
    for (let i = 0; i < 16; i++) w[i] = view.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = r64(w[i-15],1n)^r64(w[i-15],8n)^(w[i-15]>>7n);
      const s1 = r64(w[i-2],19n)^r64(w[i-2],61n)^(w[i-2]>>6n);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) & M64;
    }
    let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
    for (let i = 0; i < 80; i++) {
      const S1 = r64(e,14n)^r64(e,18n)^r64(e,41n), ch = (e&f)^((~e&M64)&g), t1 = (h+S1+ch+S512_K[i]+w[i])&M64;
      const S0 = r64(a,28n)^r64(a,34n)^r64(a,39n), maj = (a&b)^(a&c)^(b&c), t2 = (S0+maj)&M64;
      h=g;g=f;f=e;e=(d+t1)&M64;d=c;c=b;b=a;a=(t1+t2)&M64;
    }
    h0=(h0+a)&M64;h1=(h1+b)&M64;h2=(h2+c)&M64;h3=(h3+d)&M64;h4=(h4+e)&M64;h5=(h5+f)&M64;h6=(h6+g)&M64;h7=(h7+h)&M64;
  }
  const out = new Uint8Array(64), ov = new DataView(out.buffer);
  [h0,h1,h2,h3,h4,h5,h6,h7].forEach((v, i) => ov.setBigUint64(i * 8, v, false));
  return out;
};
const hmac = (fn, bs, keyIn, msgIn) => {
  const k = keyIn.length > bs ? fn(keyIn) : keyIn;
  const kb = new Uint8Array(bs); kb.set(k);
  const ip = new Uint8Array(bs + msgIn.length); for (let i = 0; i < bs; i++) ip[i] = kb[i] ^ 0x36; ip.set(msgIn, bs);
  const inn = fn(ip);
  const op = new Uint8Array(bs + inn.length); for (let i = 0; i < bs; i++) op[i] = kb[i] ^ 0x5c; op.set(inn, bs);
  return fn(op);
};
const CryptoJS = {
  enc: {
    Hex: { stringify: (w) => bytesToHex(toBytes(w)), parse: (t) => makeWA(hexToBytes(t)) },
    Base64: { stringify: (w) => bytesToBase64(toBytes(w)), parse: (t) => makeWA(base64ToBytes(t)) },
    Utf8: { stringify: (w) => new TextDecoder().decode(toBytes(w)), parse: (t) => makeWA(new TextEncoder().encode(t)) },
    Latin1: {
      stringify: (w) => { const b = toBytes(w); let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; },
      parse: (t) => { const s = String(t); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff; return makeWA(out); },
    },
  },
  MD5: (m) => makeWA(md5Bytes(toBytes(m))),
  SHA1: (m) => makeWA(sha1Bytes(toBytes(m))),
  SHA256: (m) => makeWA(sha256Bytes(toBytes(m))),
  SHA512: (m) => makeWA(sha512Bytes(toBytes(m))),
  HmacMD5: (m, k) => makeWA(hmac(md5Bytes, 64, toBytes(k), toBytes(m))),
  HmacSHA1: (m, k) => makeWA(hmac(sha1Bytes, 64, toBytes(k), toBytes(m))),
  HmacSHA256: (m, k) => makeWA(hmac(sha256Bytes, 64, toBytes(k), toBytes(m))),
  HmacSHA512: (m, k) => makeWA(hmac(sha512Bytes, 128, toBytes(k), toBytes(m))),
};
const sanitizeForTransfer = (val, seen = new WeakSet()) => {
  if (val == null || typeof val === "string" || typeof val === "number" || typeof val === "boolean") return val;
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "function" || typeof val === "symbol") return undefined;
  if (val instanceof Uint8Array) return val;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "object") {
    if (val.__dtWordArray && val.bytes instanceof Uint8Array) return bytesToHex(val.bytes);
    if (seen.has(val)) return undefined;
    seen.add(val);
    if (Array.isArray(val)) return val.map((item) => sanitizeForTransfer(item, seen));
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const clean = sanitizeForTransfer(v, seen);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  return undefined;
};
const makeHeadersProxy = (target) => {
  const upsert = (header, value) => {
    let k = "", v = "";
    if (typeof header === "string") { k = header.trim(); v = value == null ? "" : String(value); }
    else if (header && typeof header === "object") { k = String(header.key ?? header.name ?? "").trim(); v = header.value == null ? "" : String(header.value); }
    if (!k) return;
    for (const ek of Object.keys(target)) { if (ek.toLowerCase() === k.toLowerCase() && ek !== k) delete target[ek]; }
    target[k] = v;
  };
  const m = {
    add: upsert, upsert,
    get: (n) => { const l = String(n ?? "").toLowerCase(); for (const [k, v] of Object.entries(target)) if (k.toLowerCase() === l) return v; return undefined; },
    has: (n) => { const l = String(n ?? "").toLowerCase(); return Object.keys(target).some((k) => k.toLowerCase() === l); },
    remove: (n) => { const l = String(n ?? "").toLowerCase(); for (const k of Object.keys(target)) if (k.toLowerCase() === l) delete target[k]; },
    toObject: () => ({ ...target }),
  };
  return new Proxy(target, {
    get(o, p, r) { return typeof p === "string" && Object.hasOwn(m, p) ? m[p] : Reflect.get(o, p, r); },
    set(o, p, v) { if (typeof p === "string") { upsert(p, v); return true; } return Reflect.set(o, p, v); },
  });
};
const pendingReqs = new Map();
let nextReqId = 1;
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg && msg.kind === "sendRequestResult") {
    const p = pendingReqs.get(msg.id);
    if (p) { pendingReqs.delete(msg.id); msg.ok ? p.resolve(msg.res) : p.reject(new Error(msg.error || "sendRequest failed")); }
    return;
  }
  if (!msg || msg.kind !== "run") return;
  postToHost({ kind: "started" });
  const vars = { ...(msg.vars || {}) };
  const logs = [];
  const inflightSendRequests = [];
  const reqObj = msg.request ? { ...msg.request, headers: { ...(msg.request.headers || {}) }, query: { ...(msg.request.query || {}) } } : undefined;
  const headerBacking = reqObj ? reqObj.headers : undefined;
  if (reqObj) reqObj.headers = makeHeadersProxy(headerBacking);
  const resObj = msg.response ? { ...msg.response, json: () => msg.response.data, text: () => msg.response.rawText } : undefined;
  const varStore = {
    get: (k) => vars[k],
    set: (k, v) => { vars[k] = v == null ? "" : String(v); },
    has: (k) => Object.hasOwn(vars, k),
    unset: (k) => { delete vars[k]; },
    toObject: () => ({ ...vars }),
  };
  const pm = {
    variables: varStore,
    environment: varStore,
    globals: varStore,
    collectionVariables: varStore,
    ...(reqObj ? { request: reqObj } : {}),
    ...(resObj ? { response: resObj } : {}),
    test: (name, fn) => { try { fn(); logs.push("[PASS] " + name); } catch (e) { logs.push("[FAIL] " + name + ": " + (e && e.message ? e.message : String(e))); } },
    expect: (actual) => {
      let neg = false;
      const chk = (ok, m) => { if (neg ? ok : !ok) throw new Error(m); };
      const c = {
        get to() { return c; }, get be() { return c; }, get have() { return c; }, get not() { neg = !neg; return c; },
        equal: (e) => chk(actual === e, "Expected " + JSON.stringify(actual) + " to equal " + JSON.stringify(e)),
        eql: (e) => chk(JSON.stringify(actual) === JSON.stringify(e), "Expected deep equality"),
        include: (e) => chk(typeof actual === "string" ? actual.includes(String(e)) : Array.isArray(actual) ? actual.includes(e) : false, "Expected include"),
        property: function (n, v) { chk(actual != null && typeof actual === "object" && Object.hasOwn(actual, n) && (arguments.length < 2 || actual[n] === v), "Expected property " + n); },
        a: (t) => { const low = String(t).toLowerCase(); chk(low === "array" ? Array.isArray(actual) : low === "null" ? actual === null : typeof actual === low, "Expected " + typeof actual + " to be a " + t); },
        an: (t) => c.a(t),
        get ok() { chk(Boolean(actual), "Expected truthy"); return true; },
        get true() { chk(actual === true, "Expected true"); return true; },
        get false() { chk(actual === false, "Expected false"); return true; },
        get null() { chk(actual === null, "Expected null"); return true; },
        get undefined() { chk(actual === undefined, "Expected undefined"); return true; },
      };
      return c;
    },
    sendRequest: (req, cb) => {
      const id = nextReqId++;
      const promise = new Promise((resolve, reject) => { pendingReqs.set(id, { resolve, reject }); });
      postToHost({ kind: "sendRequest", id, req: sanitizeForTransfer(req) });
      const chained = promise.then((r) => {
        const wrapped = { ...r, json: () => r.data, text: () => r.rawText ?? "" };
        if (typeof cb === "function") cb(null, wrapped);
        return wrapped;
      }, (err) => {
        if (typeof cb === "function") cb(err);
        throw err;
      });
      inflightSendRequests.push(chained.catch(() => {}));
      return chained;
    },
  };
  const sandboxConsole = {
    log: (...a) => logs.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" ")),
    warn: (...a) => logs.push("[warn] " + a.map(String).join(" ")),
    error: (...a) => logs.push("[error] " + a.map(String).join(" ")),
  };
  try {
    const fn = new AsyncFn(
      "pm", "console", "CryptoJS",
      "self", "globalThis", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "indexedDB", "caches", "navigator", "location",
      msg.code,
    );
    const result = await fn(pm, sandboxConsole, CryptoJS, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);
    while (inflightSendRequests.length > 0) {
      const batch = inflightSendRequests.splice(0);
      await Promise.allSettled(batch);
    }
    postToHost({
      kind: "done",
      ok: true,
      result: sanitizeForTransfer(result),
      vars,
      logs,
      request: reqObj ? { url: String(reqObj.url ?? ""), method: String(reqObj.method ?? ""), headers: { ...headerBacking }, query: { ...reqObj.query }, body: sanitizeForTransfer(reqObj.body) } : undefined,
    });
  } catch (err) {
    postToHost({
      kind: "done",
      ok: false,
      error: err && err.message ? err.message : String(err),
      vars,
      logs,
    });
  }
};
`

export interface WorkerPmRunInput {
  code: string
  vars: Record<string, string>
  request?: {
    url: string
    method: string
    headers: Record<string, string>
    query: Record<string, string>
    body: unknown
  }
  response?: {
    code: number
    status: number
    headers: Record<string, string>
    data: unknown
    rawText: string
  }
  onSendRequest: (req: unknown) => Promise<{
    code: number
    status: number
    headers: Record<string, string>
    data: unknown
    rawText: string
  }>
  timeoutMs?: number
}

export interface WorkerPmRunOutput {
  result: unknown
  vars: Record<string, string>
  logs: string[]
  request?: {
    url: string
    method: string
    headers: Record<string, string>
    query: Record<string, string>
    body: unknown
  }
}

export function canUsePmWorkerSandbox(): boolean {
  return (
    typeof Worker === "function" &&
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  )
}

/**
 * Tagged error raised ONLY when the browser/environment blocks creating or booting the
 * sandboxed Web Worker (e.g. strict CSP `worker-src 'none'`). User script errors never use
 * this class so malicious scripts cannot trigger a fallback to the main thread (`DEF-DATA-08`).
 */
export class PmWorkerInitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PmWorkerInitError"
  }
}

export function runPmScriptInWorker(input: WorkerPmRunInput): Promise<WorkerPmRunOutput> {
  const timeoutMs = input.timeoutMs ?? PM_SCRIPT_TIMEOUT_MS
  let blobUrl: string | undefined
  let worker: Worker
  try {
    const blob = new Blob([WORKER_BOOTSTRAP_SOURCE], { type: "application/javascript" })
    blobUrl = URL.createObjectURL(blob)
    worker = new Worker(blobUrl)
  } catch (err) {
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl)
      } catch {
        // ignore
      }
    }
    return Promise.reject(
      new PmWorkerInitError(err instanceof Error ? err.message : String(err)),
    )
  }
  const activeBlobUrl = blobUrl

  return new Promise<WorkerPmRunOutput>((resolve, reject) => {
    let settled = false
    let started = false
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      worker.terminate()
      URL.revokeObjectURL(activeBlobUrl)
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`脚本执行超时（超过 ${timeoutMs}ms，已强制终止）`))
    }, timeoutMs)

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as Record<string, unknown> | null
      if (!msg || typeof msg !== "object") return
      if (msg.kind === "started") {
        started = true
        return
      }
      if (msg.kind === "sendRequest") {
        const reqId = msg.id
        void input.onSendRequest(msg.req).then(
          (res) => {
            if (!settled) worker.postMessage({ kind: "sendRequestResult", id: reqId, ok: true, res })
          },
          (err) => {
            if (!settled) {
              worker.postMessage({
                kind: "sendRequestResult",
                id: reqId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          },
        )
        return
      }
      if (msg.kind === "done") {
        if (settled) return
        settled = true
        cleanup()
        if (msg.ok) {
          resolve({
            result: msg.result,
            vars: (msg.vars as Record<string, string>) ?? input.vars,
            logs: Array.isArray(msg.logs) ? (msg.logs as string[]) : [],
            request: msg.request as WorkerPmRunOutput["request"],
          })
        } else {
          reject(new Error(typeof msg.error === "string" ? msg.error : "脚本执行失败"))
        }
      }
    }

    worker.onerror = (ev) => {
      if (settled) return
      settled = true
      cleanup()
      if (!started) {
        reject(new PmWorkerInitError(ev.message || "脚本 Worker 初始化受限"))
      } else {
        reject(new Error(ev.message || "脚本沙箱执行异常"))
      }
    }

    try {
      worker.postMessage({
        kind: "run",
        code: input.code,
        vars: input.vars,
        request: input.request,
        response: input.response,
      })
    } catch (err) {
      if (!settled) {
        settled = true
        cleanup()
        reject(new Error(err instanceof Error ? err.message : "脚本输入序列化失败"))
      }
    }
  })
}
