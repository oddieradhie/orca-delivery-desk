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
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
  expectedOrigin: string
  extraSecrets?: readonly string[]
  fetchImpl?: typeof fetch
}

export interface SafeFetchResponse {
  status: number
  headers: Headers
  text: string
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

export async function safeFetchText(url: string, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  if (!isSameOrigin(options.expectedOrigin, url)) {
    throw new ProviderHttpError('Permintaan lintas origin diblokir demi keamanan kredensial.', 0)
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new ProviderHttpError('Runtime tidak menyediakan fetch API.', 0)
  }

  const timeoutMs = options.timeoutMs ?? 12_000
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024
  const controller = new AbortController()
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
        `Server mengembalikan redirect HTTP ${res.status}. Periksa URL dasar agar kredensial tidak terkirim lintas origin.`,
        res.status
      )
    }

    const text = await readBoundedText(res, maxBytes)
    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
      const detail = redactSecrets(text.slice(0, 180), options.extraSecrets).replace(/\s+/g, ' ').trim()
      const suffix = detail ? `: ${detail}` : ''
      throw new ProviderHttpError(`HTTP ${res.status}${suffix}`, res.status, retryAfterMs)
    }

    return { status: res.status, headers: res.headers, text }
  } catch (err) {
    if (err instanceof ProviderHttpError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ProviderHttpError(`Permintaan melebihi batas waktu (${Math.round(timeoutMs / 1000)} dtk).`, 0)
    }
    throw new ProviderHttpError(
      redactSecrets(err instanceof Error ? err.message : String(err), options.extraSecrets),
      0
    )
  } finally {
    clearTimeout(timer)
  }
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const lenHeader = res.headers.get('content-length')
  if (lenHeader) {
    const declared = Number(lenHeader)
    if (Number.isFinite(declared) && declared > maxBytes * 2) {
      throw new ProviderHttpError(`Ukuran respons melebihi batas aman (${maxBytes} byte).`, res.status)
    }
  }
  const text = await res.text()
  if (text.length > maxBytes) {
    return text.slice(0, maxBytes)
  }
  return text
}
