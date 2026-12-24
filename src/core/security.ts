const REDACTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  // Private keys
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[KUNCI-PRIVAT-DISAMARKAN]'
  },
  // Authorization headers (Bearer / Basic / Token)
  {
    pattern: /(\b(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic|token)\s+)[^\s"',;]+/gi,
    replacement: '$1[DISAMARKAN]'
  },
  // Private-Token / X-Api-Key / Cookie / Set-Cookie headers
  {
    pattern: /(\b(?:private-token|x-gitlab-token|x-api-key|x-auth-token|cookie|set-cookie)\s*[:=]\s*)[^\r\n"',;]+/gi,
    replacement: '$1[DISAMARKAN]'
  },
  // URL userinfo (https://user:pass@host)
  {
    pattern: /(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
    replacement: '$1[USER]:[DISAMARKAN]@'
  },
  // Known token prefixes
  {
    pattern: /\b(?:glpat|gldt|glrt|glsoat|ghp|gho|ghu|ghs|ghr|github_pat|xoxb|xoxp|xoxa|xoxr|sk|pk_live|rk_live)[-_][A-Za-z0-9._-]{10,}/g,
    replacement: '[TOKEN-DISAMARKAN]'
  },
  // Generic key=value or JSON "password": "..." / "token": "..." / "secret": "..."
  {
    pattern: /(["']?\b(?:password|passwd|pwd|api[_-]?token|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|webhook[_-]?secret|secret|token|bearer)\b["']?\s*[:=]\s*["']?)([^\s"',;}\]]{4,})/gi,
    replacement: '$1[DISAMARKAN]'
  },
  // Bare Bearer token in prose/logs
  {
    pattern: /(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/g,
    replacement: '$1[DISAMARKAN]'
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
      out = out.split(secret).join('[DISAMARKAN]')
    }
  }
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out
}

export function sanitizeErrorMessage(err: unknown, extraSecrets: readonly string[] = []): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Terjadi kesalahan tidak dikenal.')
  const cleaned = redactSecrets(raw, extraSecrets).replace(/\s+/g, ' ').trim()
  if (!cleaned) return 'Terjadi kesalahan tidak dikenal.'
  return cleaned.length > 260 ? cleaned.slice(0, 257) + '...' : cleaned
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

export interface UrlValidationResult {
  ok: boolean
  url?: string
  origin?: string
  error?: string
}

export function validateServiceUrl(
  raw: string,
  options: { allowLocalHttp?: boolean; label?: string } = {}
): UrlValidationResult {
  const label = options.label ?? 'URL'
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) {
    return { ok: false, error: `${label} belum diisi.` }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: `${label} tidak valid.` }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label} tidak boleh memuat username atau password di dalam URL.` }
  }
  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed.toString().replace(/\/+$/, ''), origin: parsed.origin }
  }
  if (parsed.protocol === 'http:') {
    if (options.allowLocalHttp && isLoopbackHost(parsed.hostname)) {
      return { ok: true, url: parsed.toString().replace(/\/+$/, ''), origin: parsed.origin }
    }
    return {
      ok: false,
      error: `${label} harus menggunakan HTTPS (HTTP hanya diizinkan untuk localhost bila opsi HTTP lokal aktif).`
    }
  }
  return { ok: false, error: `Protokol ${label} tidak didukung. Gunakan HTTPS.` }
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
  return text.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…'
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
