import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { redactSecrets, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { safeFetchText } from './http'

export interface KerjanProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxTicketDetails?: number
}

interface RawRecord {
  [key: string]: unknown
}

export function validateKerjanConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.kerjanUrl, {
    allowLocalHttp: settings.allowLocalHttp,
    label: 'URL Kerjan MCP'
  })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  if (!hasToken) {
    return { ok: false, reason: 'Token Kerjan belum disimpan di Orca secrets.' }
  }
  return { ok: true }
}

export function parseMcpResponseBody(text: string, contentType: string | null): unknown {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (contentType?.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line && line !== '[DONE]')
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i])
      } catch {
        continue
      }
    }
    throw new Error('Respons SSE MCP tidak memuat JSON yang valid.')
  }
  return JSON.parse(trimmed)
}

function unwrapToolPayload(rpcResponse: unknown): unknown {
  if (!rpcResponse || typeof rpcResponse !== 'object') {
    throw new Error('Respons MCP tidak valid.')
  }
  const obj = rpcResponse as RawRecord
  if (obj.error && typeof obj.error === 'object') {
    const errObj = obj.error as RawRecord
    throw new Error(`Kesalahan MCP: ${String(errObj.message ?? errObj.code ?? 'ditolak')}`)
  }
  const result = (obj.result ?? obj) as RawRecord
  if (result.isError === true) {
    const msg = extractTextContent(result) || 'Tool MCP mengembalikan error.'
    throw new Error(msg)
  }
  if (result.structuredContent !== undefined) {
    return result.structuredContent
  }
  if (Array.isArray(result.content)) {
    const textPart = extractTextContent(result)
    if (textPart) {
      try {
        return JSON.parse(textPart)
      } catch {
        return { text: textPart }
      }
    }
  }
  return result
}

function extractTextContent(result: RawRecord): string {
  if (!Array.isArray(result.content)) return ''
  return result.content
    .map((part) => (part && typeof part === 'object' && typeof (part as RawRecord).text === 'string' ? (part as RawRecord).text : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
}

function mapTicketTone(state: string): BadgeTone {
  const s = state.toLowerCase()
  if (/(done|selesai|closed|released|resolved|merged|deploy)/.test(s)) return 'green'
  if (/(review|qa|test|verify|verifikasi|uat|pr|mr)/.test(s)) return 'amber'
  if (/(block|gagal|fail|cancel|batal|reject|ditolak)/.test(s)) return 'red'
  if (/(progress|kerjakan|aktif|doing|open|dev)/.test(s)) return 'blue'
  return 'gray'
}

function parseTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function pickString(obj: RawRecord, keys: readonly string[]): string {
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  }
  return ''
}

function extractTicketList(payload: unknown): RawRecord[] {
  if (Array.isArray(payload)) {
    return payload.filter((x): x is RawRecord => Boolean(x && typeof x === 'object'))
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as RawRecord
    for (const key of ['tickets', 'items', 'data', 'results']) {
      if (Array.isArray(obj[key])) {
        return (obj[key] as unknown[]).filter((x): x is RawRecord => Boolean(x && typeof x === 'object'))
      }
    }
  }
  return []
}

function extractArray(obj: RawRecord, keys: readonly string[]): RawRecord[] {
  for (const key of keys) {
    const val = obj[key]
    if (Array.isArray(val)) {
      return val.filter((x): x is RawRecord => Boolean(x && typeof x === 'object'))
    }
  }
  return []
}

function normalizeTicketUrl(raw: string, baseUrl: string): string | undefined {
  if (!raw) return undefined
  try {
    const resolved = raw.startsWith('http://') || raw.startsWith('https://') ? raw : new URL(raw, baseUrl).toString()
    return validateExternalLink(resolved)
  } catch {
    return undefined
  }
}

export async function fetchKerjanMcp(options: KerjanProviderOptions): Promise<ProviderFetchResult> {
  const urlCheck = validateServiceUrl(options.settings.kerjanUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    label: 'URL Kerjan MCP'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'URL Kerjan MCP tidak valid.')
  }
  const token = options.token?.trim()
  if (!token) {
    throw new Error('Token Kerjan belum tersedia di Orca secrets.')
  }

  const extraSecrets = [token]
  let sessionId: string | null = null
  let rpcId = 1

  const callTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId

    const res = await safeFetchText(urlCheck.url!, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId++,
        method: 'tools/call',
        params: { name, arguments: args }
      }),
      expectedOrigin: urlCheck.origin!,
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })

    const nextSession = res.headers.get('mcp-session-id')
    if (nextSession) sessionId = nextSession

    const parsed = parseMcpResponseBody(res.text, res.headers.get('content-type'))
    return unwrapToolPayload(parsed)
  }

  const listArgs: Record<string, unknown> = {}
  const project = options.settings.kerjanProject.trim()
  if (project) listArgs.project = project

  const listPayload = await callTool('list_tickets', listArgs)
  const rawList = extractTicketList(listPayload).slice(0, options.maxTicketDetails ?? 20)

  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  const now = Date.now()

  for (const item of rawList) {
    const baseKey = pickString(item, ['key', 'ticket_key', 'id', 'code']).toUpperCase()
    if (!baseKey) continue

    let detail: RawRecord = item
    try {
      const detailPayload = await callTool('get_ticket', { ticket_key: baseKey, key: baseKey })
      if (detailPayload && typeof detailPayload === 'object') {
        const dp = detailPayload as RawRecord
        detail = dp.ticket && typeof dp.ticket === 'object' ? (dp.ticket as RawRecord) : dp
      }
    } catch {
      // Keep list summary when detail call fails for one ticket (graceful degradation)
    }

    const title = truncateText(
      redactSecrets(pickString(detail, ['title', 'summary', 'name']) || pickString(item, ['title', 'summary', 'name']) || baseKey, extraSecrets),
      180
    )
    const state = pickString(detail, ['status', 'state', 'stage']) || pickString(item, ['status', 'state', 'stage']) || 'Terbuka'
    const repo = pickString(detail, ['repo', 'repository', 'service', 'component', 'project']) || pickString(item, ['repo', 'repository', 'project'])
    const url = normalizeTicketUrl(pickString(detail, ['url', 'web_url', 'link']) || pickString(item, ['url', 'web_url', 'link']), urlCheck.url)
    const updatedAt = parseTimestamp(detail.updated_at ?? detail.updatedAt ?? item.updated_at ?? item.updatedAt, now)

    tickets.push({
      key: baseKey,
      title,
      state,
      tone: mapTicketTone(state),
      repo,
      url,
      updatedAt
    })

    const comments = extractArray(detail, ['comments', 'notes', 'discussions'])
    for (let i = 0; i < comments.length; i++) {
      const c = comments[i]
      const cid = pickString(c, ['id', 'comment_id']) || `${updatedAt}-${i}`
      const author = pickString(c, ['author', 'user', 'created_by', 'name']) || 'Tim'
      const body = truncateText(redactSecrets(pickString(c, ['body', 'text', 'content', 'comment', 'message']), extraSecrets), 1000)
      if (!body) continue
      const ts = parseTimestamp(c.created_at ?? c.createdAt ?? c.updated_at ?? c.timestamp, updatedAt)
      events.push({
        id: `kerjan:comment:${baseKey}:${cid}`,
        provider: 'kerjan',
        ticketKey: baseKey,
        kind: 'comment',
        title: 'Komentar baru',
        author: redactSecrets(author, extraSecrets),
        subtitle: `${redactSecrets(author, extraSecrets)} · ${truncateText(title, 60)}`,
        body,
        url,
        repo,
        stateLabel: state,
        stateTone: mapTicketTone(state),
        timestamp: ts
      })
    }

    const history = extractArray(detail, ['status_history', 'statusHistory', 'history', 'transitions', 'changelog'])
    for (let i = 0; i < history.length; i++) {
      const h = history[i]
      const hid = pickString(h, ['id', 'transition_id']) || `${pickString(h, ['to', 'status', 'new_status', 'state'])}-${i}`
      const from = pickString(h, ['from', 'old_status', 'previous_status'])
      const to = pickString(h, ['to', 'new_status', 'status', 'state']) || state
      const actor = pickString(h, ['author', 'actor', 'changed_by', 'user']) || 'Sistem'
      const ts = parseTimestamp(h.created_at ?? h.changed_at ?? h.timestamp ?? h.at, updatedAt)
      const note = pickString(h, ['note', 'reason', 'comment'])
      const body = redactSecrets(
        [from ? `Status berubah dari ${from} ke ${to}.` : `Status tiket: ${to}.`, note].filter(Boolean).join('\n'),
        extraSecrets
      )
      events.push({
        id: `kerjan:status:${baseKey}:${hid}`,
        provider: 'kerjan',
        ticketKey: baseKey,
        kind: 'status',
        title: `Status: ${to}`,
        author: redactSecrets(actor, extraSecrets),
        subtitle: from ? `${from} → ${to}` : `${baseKey} · ${to}`,
        body,
        url,
        repo,
        stateLabel: to,
        stateTone: mapTicketTone(to),
        timestamp: ts
      })
    }

    // If neither comments nor status history exist, still expose the ticket snapshot as an event
    if (comments.length === 0 && history.length === 0) {
      const desc = truncateText(redactSecrets(pickString(detail, ['description', 'summary']) || title, extraSecrets), 800)
      events.push({
        id: `kerjan:ticket:${baseKey}:${state}`,
        provider: 'kerjan',
        ticketKey: baseKey,
        kind: 'ticket',
        title: `Tiket ${state}`,
        author: redactSecrets(pickString(detail, ['assignee', 'owner', 'reporter']) || 'Kerjan', extraSecrets),
        subtitle: `${baseKey} · ${truncateText(title, 60)}`,
        body: desc,
        url,
        repo,
        stateLabel: state,
        stateTone: mapTicketTone(state),
        timestamp: updatedAt
      })
    }
  }

  return { tickets, events }
}
