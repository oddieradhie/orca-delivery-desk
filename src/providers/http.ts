import { isSameOrigin, redactSecrets } from '../core/security'

export class ProviderHttpError extends Error {
  public readonly status: number
  public readonly retryAfterMs?: number

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message)
    this.name = 'ProviderHttpError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
  readMode?: 'head' | 'tail'
  expectedOrigin: string
  extraSecrets?: readonly string[]
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  // Return non-2xx bodies to the caller (e.g. GraphQL errors sent with HTTP 400) instead of throwing.
  returnErrorBody?: boolean
  // Read at most maxBytes and cancel the rest, instead of refusing a large declared Content-Length.
  cutOversize?: boolean
}

export interface SafeFetchResponse {
  status: number
  headers: Headers
  text: string
  truncated?: boolean
}

export function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  const sec = Number(trimmed)
  if (Number.isFinite(sec) && sec >= 0) {
    return Math.round(sec * 1000)
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now())
  }
  return undefined
}

// GitHub signals an exhausted quota with x-ratelimit-reset (epoch seconds) and no Retry-After.
export function parseRateLimitResetMs(headers: Headers): number | undefined {
  if (headers.get('x-ratelimit-remaining') !== '0') return undefined
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (!Number.isFinite(reset) || reset <= 0) return undefined
  return Math.max(0, Math.round(reset * 1000 - Date.now()))
}

function decodeUtf8TailBytes(bytes: Uint8Array, wrapped: boolean): string {
  let start = 0
  if (wrapped) {
    // Skip any orphaned UTF-8 continuation bytes (10xxxxxx) at ring buffer boundary
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) {
      start += 1
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(start))
}

function utf8SafeEnd(bytes: Uint8Array, length: number): number {
  if (length <= 0) return 0
  // Walk back over continuation bytes to the lead byte of the last code point.
  let start = length - 1
  let continuation = 0
  while (start >= 0 && (bytes[start] & 0xc0) === 0x80 && continuation < 3) {
    start -= 1
    continuation += 1
  }
  if (start < 0) return 0
  const lead = bytes[start]
  let expected = 1
  if ((lead & 0x80) === 0) expected = 1
  else if ((lead & 0xe0) === 0xc0) expected = 2
  else if ((lead & 0xf0) === 0xe0) expected = 3
  else if ((lead & 0xf8) === 0xf0) expected = 4
  else return length
  // If the final code point is incomplete, cut it off. Complete sequences stay intact.
  return length - start < expected ? start : length
}

async function readStreamHead(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const raw = await res.text()
    const buf = new TextEncoder().encode(raw)
    if (buf.byteLength <= maxBytes) return { text: raw, truncated: false }
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, utf8SafeEnd(buf, maxBytes))),
      truncated: true
    }
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const remaining = maxBytes - total
      if (value.byteLength > remaining) {
        if (remaining > 0) chunks.push(value.subarray(0, remaining))
        total += Math.max(0, remaining)
        truncated = true
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // Ignore already released lock
    }
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  const end = truncated ? utf8SafeEnd(merged, merged.byteLength) : merged.byteLength
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged.subarray(0, end)), truncated }
}

async function readStreamTailRingBuffer(
  res: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const ring = new Uint8Array(maxBytes)
  let writePos = 0
  let totalWritten = 0

  const pushChunk = (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return
    if (chunk.byteLength >= maxBytes) {
      // Keep only the last maxBytes of this chunk
      ring.set(chunk.subarray(chunk.byteLength - maxBytes), 0)
      writePos = 0
      totalWritten += chunk.byteLength
      return
    }
    const firstPart = Math.min(chunk.byteLength, maxBytes - writePos)
    ring.set(chunk.subarray(0, firstPart), writePos)
    if (firstPart < chunk.byteLength) {
      ring.set(chunk.subarray(firstPart), 0)
    }
    writePos = (writePos + chunk.byteLength) % maxBytes
    totalWritten += chunk.byteLength
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    const raw = await res.text()
    const buf = new TextEncoder().encode(raw)
    pushChunk(buf)
  } else {
    const reader = res.body.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (value) pushChunk(value)
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore already released lock
      }
    }
  }

  if (totalWritten <= maxBytes) {
    return { text: decodeUtf8TailBytes(ring.subarray(0, totalWritten), false), truncated: false }
  }

  const ordered = new Uint8Array(maxBytes)
  const firstLen = maxBytes - writePos
  ordered.set(ring.subarray(writePos), 0)
  ordered.set(ring.subarray(0, writePos), firstLen)
  return { text: decodeUtf8TailBytes(ordered, true), truncated: true }
}

export async function safeFetchText(url: string, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  if (!isSameOrigin(options.expectedOrigin, url)) {
    throw new ProviderHttpError('Cross-origin request blocked to protect credentials.', 0)
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new ProviderHttpError('The runtime does not provide the fetch API.', 0)
  }

  const timeoutMs = options.timeoutMs ?? 12_000
  const maxBytes = Math.max(1, options.maxBytes ?? 2 * 1024 * 1024)
  const readMode = options.readMode ?? 'head'
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  options.signal?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchFn(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body,
      redirect: 'manual',
      signal: controller.signal
    })

    if (res.status >= 300 && res.status < 400) {
      throw new ProviderHttpError(
        `The server returned HTTP redirect ${res.status}. Check the base URL so credentials are not sent across origins.`,
        res.status
      )
    }

    // M3: Stream with bounded head or 64 KiB tail ring buffer (never trust Content-Length alone).
    // For tail mode, even huge Content-Length logs are streamed safely through the fixed ring buffer.
    // HEAD has no body to protect, and cutOversize callers read a bounded prefix.
    if (readMode === 'head' && res.ok && options.method !== 'HEAD' && !options.cutOversize) {
      const lenHeader = res.headers.get('content-length')
      if (lenHeader) {
        const declared = Number(lenHeader)
        if (Number.isFinite(declared) && declared > maxBytes) {
          if (res.body && typeof res.body.cancel === 'function') {
            await res.body.cancel().catch(() => undefined)
          }
          throw new ProviderHttpError(`Response size exceeds the safe limit (${maxBytes} bytes).`, res.status)
        }
      }
    }

    if (!res.ok && !options.returnErrorBody) {
      const errBody = await readStreamHead(res, 1024)
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after')) ?? parseRateLimitResetMs(res.headers)
      const detail = redactSecrets(errBody.text.slice(0, 180), options.extraSecrets).replace(/\s+/g, ' ').trim()
      const suffix = detail ? `: ${detail}` : ''
      throw new ProviderHttpError(`HTTP ${res.status}${suffix}`, res.status, retryAfterMs)
    }

    const result =
      readMode === 'tail'
        ? await readStreamTailRingBuffer(res, maxBytes)
        : await readStreamHead(res, maxBytes)

    return { status: res.status, headers: res.headers, text: result.text, truncated: result.truncated }
  } catch (err) {
    if (err instanceof ProviderHttpError) throw err
    if (options.signal?.aborted) {
      throw new ProviderHttpError('Request cancelled.', 0)
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ProviderHttpError(`Request timed out (${Math.round(timeoutMs / 1000)} s).`, 0)
    }
    throw new ProviderHttpError(
      redactSecrets(err instanceof Error ? err.message : String(err), options.extraSecrets),
      0
    )
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onParentAbort)
  }
}
