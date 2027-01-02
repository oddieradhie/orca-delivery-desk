const HTTP_METHOD_WORDS = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i

const REDACTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string | ((match: string, p1: string, p2: string) => string) }> = [
  // Private keys
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED PRIVATE KEY]'
  },
  // Authorization headers (Bearer / Basic / Token)
  {
    pattern: /(\b(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic|token)\s+)[^\s"',;]+/gi,
    replacement: '$1[REDACTED]'
  },
  // Private-Token / X-Api-Key / Cookie / Set-Cookie headers
  {
    pattern: /(\b(?:private-token|x-gitlab-token|x-api-key|x-auth-token|cookie|set-cookie)\s*[:=]\s*)[^\r\n"',;]+/gi,
    replacement: '$1[REDACTED]'
  },
  // URL userinfo (https://user:pass@host)
  {
    pattern: /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
    replacement: '$1[USER]:[REDACTED]@'
  },
  // Known token prefixes
  {
    pattern: /\b(?:glpat|gldt|glrt|glsoat|ghp|gho|ghu|ghs|ghr|github_pat|xoxb|xoxp|xoxa|xoxr|sk|pk_live|rk_live)[-_][A-Za-z0-9._-]{10,}/g,
    replacement: '[REDACTED TOKEN]'
  },
  // Generic key=value or JSON "password": "..." / "token": "..." / "secret": "..."
  // Skip bare HTTP method words (e.g. "API token: POST /path/...") so harmless prose stays readable.
  {
    pattern: /(["']?\b(?:password|passwd|pwd|api[_-]?token|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|webhook[_-]?secret|secret|token|bearer)\b["']?\s*[:=]\s*["']?)([^\s"',;}\]]{4,})/gi,
    // Skip a value that is already a redaction marker, so "token=[REDACTED]" does not become "[REDACTED]]".
    replacement: (match, prefix, value) => (HTTP_METHOD_WORDS.test(value) || value === '[REDACTED' || value === '[REDACTED]' ? match : `${prefix}[REDACTED]`)
  },
  // Bare Bearer token in prose/logs
  {
    pattern: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g,
    replacement: '$1[REDACTED]'
  }
]

const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '')
}

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let out = stripAnsi(String(input ?? ''))
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    out = typeof replacement === 'function'
      ? out.replace(pattern, replacement)
      : out.replace(pattern, replacement)
  }
  return out
}

export function sanitizeErrorMessage(err: unknown, extraSecrets: readonly string[] = []): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'An unknown error occurred.')
  const cleaned = redactSecrets(raw, extraSecrets).replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'An unknown error occurred.'
  return cleaned.length > 260 ? cleaned.slice(0, 257) + '...' : cleaned
}

const STRICT_IPV4_DOTTED = /^(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/

function extractRawAuthority(raw: string): string | null {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(raw)
  return match ? match[1] : null
}

function extractRawHost(authority: string): string {
  const atIdx = authority.lastIndexOf('@')
  const hostPort = atIdx >= 0 ? authority.slice(atIdx + 1) : authority
  if (hostPort.startsWith('[')) {
    const end = hostPort.indexOf(']')
    return end >= 0 ? hostPort.slice(0, end + 1) : hostPort
  }
  const colonIdx = hostPort.indexOf(':')
  return colonIdx >= 0 ? hostPort.slice(0, colonIdx) : hostPort
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

export function isPrivateIpv4Literal(rawHost: string): boolean {
  if (!STRICT_IPV4_DOTTED.test(rawHost)) return false
  const parts = rawHost.split('.').map(Number)
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = parts
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

export interface UrlValidationOptions {
  allowLocalHttp?: boolean
  allowPrivateHttp?: boolean
  httpsOnly?: boolean
  label?: string
}

export interface UrlValidationResult {
  ok: boolean
  url?: string
  origin?: string
  error?: string
}

export function validateServiceUrl(
  raw: string,
  options: UrlValidationOptions = {}
): UrlValidationResult {
  const label = options.label ?? 'URL'
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) {
    return { ok: false, error: `${label} is not set.` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: `${label} is not valid.` }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: `The ${label} protocol is not supported. Use HTTPS.` }
  }
  const authority = extractRawAuthority(trimmed)
  if (authority === null || authority.includes('\\')) {
    return { ok: false, error: `${label} is not valid.` }
  }
  if (parsed.username || parsed.password || authority.includes('@')) {
    return { ok: false, error: `${label} must not contain a username or password in the URL.` }
  }
  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed.toString().replace(/\/+$/, ''), origin: parsed.origin }
  }
  if (options.httpsOnly) {
    return { ok: false, error: `${label} must use HTTPS.` }
  }
  if (options.allowLocalHttp && isLoopbackHost(parsed.hostname)) {
    return { ok: true, url: parsed.toString().replace(/\/+$/, ''), origin: parsed.origin }
  }
  const rawHost = extractRawHost(authority)
  if (options.allowPrivateHttp && rawHost === parsed.hostname && isPrivateIpv4Literal(rawHost)) {
    return { ok: true, url: parsed.toString().replace(/\/+$/, ''), origin: parsed.origin }
  }
  return {
    ok: false,
    error: `${label} must use HTTPS (HTTP is only allowed for loopback addresses with Allow local HTTP, or literal private IPv4 addresses 10.0.0.0/8, 172.16.0.0/12, or 192.168.0.0/16 with Allow HTTP for private networks).`
  }
}

export function validateExternalLink(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    if (parsed.username || parsed.password) return undefined
    if (parsed.hostname.endsWith('.example.invalid')) return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}

export function isSameOrigin(baseUrl: string, candidateUrl: string): boolean {
  try {
    return new URL(baseUrl).origin === new URL(candidateUrl).origin
  } catch {
    return false
  }
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  let cut = text.slice(0, Math.max(0, maxLen - 1))
  // Never end on half of a surrogate pair (an emoji).
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return cut.trimEnd() + '…'
}

const PERSON_EMAIL_REGEX = /[^\s@]+@[^\s@]+\.[^\s@]+/

export function sanitizePersonName(raw: unknown, extraSecrets: readonly string[] = [], maxLen = 80): string | undefined {
  if (typeof raw !== 'string') return undefined
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return undefined
  if (PERSON_EMAIL_REGEX.test(collapsed)) return undefined
  const redacted = redactSecrets(collapsed, extraSecrets).trim()
  if (!redacted) return undefined
  return truncateText(redacted, maxLen)
}

export function extractLogTail(rawLog: string, maxLines = 18, maxChars = 1600, extraSecrets: readonly string[] = []): string {
  const cleaned = redactSecrets(rawLog, extraSecrets).replace(/\r\n/g, '\n')
  const lines = cleaned.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length === 0) return ''
  // Prefer lines around error/fail markers when present, otherwise last lines.
  let failIdx = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/\b(fail(?:ed|ure)?|error|exception|fatal|panic|assert|unstable)\b/i.test(lines[i])) {
      failIdx = i
      break
    }
  }
  let picked: string[]
  if (failIdx >= 0) {
    const start = Math.max(0, failIdx - Math.floor(maxLines / 2))
    const end = Math.min(lines.length, start + maxLines)
    picked = lines.slice(start, end)
  } else {
    picked = lines.slice(-maxLines)
  }
  const joined = picked.join('\n')
  return joined.length > maxChars ? '…\n' + joined.slice(-maxChars) : joined
}
