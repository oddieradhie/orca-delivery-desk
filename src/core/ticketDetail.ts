import { createHash } from 'node:crypto'
import type {
  DeliverySettings,
  ProviderId,
  TicketDetailComment,
  TicketDetailRequest,
  TicketDetailResponse,
  TicketDetailSourceId,
  TicketRecord
} from '../protocol'
import { canonicalTicketKey } from './keys'
import { redactSecrets, sanitizeErrorMessage, sanitizePersonName, validateExternalLink, validateServiceUrl } from './security'
import { PANEL_MAX_OBJECTS, countJsonObjects, measureJsonBytes } from './store'
import { ProviderHttpError, safeFetchText } from '../providers/http'
import { adfToText, isAtlassianCloudUrl, validateJiraConfig } from '../providers/jira'
import { validateLinearConfig } from '../providers/linear'
import { KERJAN_MAX_RESPONSE_BYTES, parseMcpResponseBody, validateKerjanConfig, type KerjanAssigneeCache } from '../providers/kerjan'

export const TICKET_DETAIL_CACHE_TTL_MS = 5 * 60_000
export const TICKET_DETAIL_CACHE_MAX_ENTRIES = 30
export const TICKET_DETAIL_MAX_PAGES = 10
export const TICKET_DETAIL_MAX_COMMENTS = 200
export const TICKET_DETAIL_MAX_BYTES = 512 * 1024
export const TICKET_DETAIL_MAX_DESC_CHARS = 60_000
export const TICKET_DETAIL_MAX_COMMENT_CHARS = 20_000

const LINEAR_ENDPOINT = 'https://api.linear.app/graphql'
const GITHUB_API = 'https://api.github.com'
const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const GITHUB_REPO_RE = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/
const FAILED_LOGIN_REASON = /(?:^|[,;\s])(AUTHENTICATED_FAILED|AUTHENTICATION_DENIED)(?:$|[,;\s])/i
const SOURCE_LABELS: Record<TicketDetailSourceId, string> = {
  kerjan: 'Kerjan',
  jira: 'Jira',
  linear: 'Linear',
  github: 'GitHub'
}

export function inferDetailSourceFromKey(key: string): TicketDetailSourceId | null {
  const upper = canonicalTicketKey(key)
  if (!upper) return null
  if (upper.startsWith('GH:')) return 'github'
  if (upper.startsWith('JIRA:')) return 'jira'
  if (upper.startsWith('LINEAR:')) return 'linear'
  return 'kerjan'
}

function hashKey(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

function clipTextWithFlag(raw: string, extraSecrets: readonly string[], maxChars: number): { text: string; clipped: boolean } {
  const norm = String(raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const redacted = redactSecrets(norm, extraSecrets)
  if (redacted.length <= maxChars) return { text: redacted, clipped: false }
  return { text: redacted.slice(0, maxChars), clipped: true }
}

function parseTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) return v
  }
  return ''
}

function extractArray(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown>[] {
  for (const k of keys) {
    const v = obj[k]
    if (Array.isArray(v)) {
      return v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    }
  }
  return []
}

function hasFailedLoginReason(headers: Headers): boolean {
  const reason = headers.get('x-seraph-loginreason')
  return Boolean(reason && FAILED_LOGIN_REASON.test(reason))
}

function formatTruncationMessage(
  source: TicketDetailSourceId,
  shown: number,
  total: number | undefined,
  descClipped: boolean,
  commentClipped: boolean
): string {
  const label = SOURCE_LABELS[source]
  const parts: string[] = []
  if (typeof total === 'number' && total > shown) {
    const missing = total - shown
    parts.push(`Showing ${shown} of ${total} comments. ${missing} ${missing === 1 ? 'is' : 'are'} not shown.`)
  } else if (total === undefined) {
    parts.push(`Showing ${shown} comments. More exist but are not shown.`)
  }
  if (descClipped) {
    parts.push('The description was shortened to fit the panel size limit.')
  }
  if (commentClipped) {
    parts.push('One or more long comments were shortened to fit the panel size limit.')
  }
  parts.push(`Open in ${label} to view everything.`)
  return parts.join(' ')
}

export function enforceDetailBounds(res: TicketDetailResponse, descClipped = false, commentClipped = false): TicketDetailResponse {
  if (!res.ok) return res
  const out: TicketDetailResponse = {
    ...res,
    comments: Array.isArray(res.comments) ? res.comments.slice() : []
  }
  let truncated = Boolean(out.truncated || descClipped || commentClipped)
  while (
    out.comments!.length > 0 &&
    (measureJsonBytes(out) > TICKET_DETAIL_MAX_BYTES || countJsonObjects(out) > PANEL_MAX_OBJECTS)
  ) {
    out.comments!.pop()
    truncated = true
  }
  if (truncated) {
    out.truncated = true
    const knownTotal = typeof out.totalComments === 'number' ? out.totalComments : undefined
    out.truncatedMessage =
      out.truncatedMessage && !descClipped && !commentClipped && knownTotal !== undefined && out.comments!.length === knownTotal
        ? out.truncatedMessage
        : formatTruncationMessage(out.provider, out.comments!.length, knownTotal, descClipped, commentClipped)
  } else {
    delete out.truncated
    delete out.truncatedMessage
  }
  return out
}

export class TicketDetailCache {
  private readonly ttlMs: number
  private readonly maxEntries: number
  private entries = new Map<string, { provider: TicketDetailSourceId; at: number; value: TicketDetailResponse }>()

  constructor(ttlMs = TICKET_DETAIL_CACHE_TTL_MS, maxEntries = TICKET_DETAIL_CACHE_MAX_ENTRIES) {
    this.ttlMs = ttlMs
    this.maxEntries = maxEntries
  }

  get(key: string, now = Date.now()): TicketDetailResponse | null {
    const rec = this.entries.get(key)
    if (!rec) return null
    if (now - rec.at >= this.ttlMs) {
      this.entries.delete(key)
      return null
    }
    return rec.value
  }

  set(provider: TicketDetailSourceId, key: string, value: TicketDetailResponse, now = Date.now()): void {
    if (!value.ok) return
    if (this.entries.has(key)) this.entries.delete(key)
    this.entries.set(key, { provider, at: now, value })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  clearProvider(provider: ProviderId): void {
    for (const [k, v] of Array.from(this.entries.entries())) {
      if (v.provider === provider) this.entries.delete(k)
    }
  }

  clearAll(): void {
    this.entries.clear()
  }
}

export interface LiveTicketDetailContext {
  request: TicketDetailRequest
  settings: DeliverySettings
  secrets: Record<ProviderId, string | null>
  bindingErrors?: Partial<Record<ProviderId, string>>
  cache?: TicketDetailCache
  kerjanAssigneeCache?: KerjanAssigneeCache
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxPages?: number
  maxComments?: number
  now?: number
}

function normalizeCacheBinding(provider: TicketDetailSourceId, settings: DeliverySettings, token: string, key: string): string {
  const url =
    provider === 'kerjan'
      ? settings.kerjanUrl.trim()
      : provider === 'jira'
        ? settings.jiraUrl.trim()
        : provider === 'linear'
          ? LINEAR_ENDPOINT
          : GITHUB_API
  return `${provider}|${hashKey(`${url}|${token}`)}|${canonicalTicketKey(key)}`
}

function sortCommentsOldestFirst(list: TicketDetailComment[]): TicketDetailComment[] {
  return list
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => {
      const ta = a.c.createdAt
      const tb = b.c.createdAt
      if (ta !== null && tb !== null && ta !== tb) return ta - tb
      if (ta !== null && tb === null) return -1
      if (ta === null && tb !== null) return 1
      return a.idx - b.idx
    })
    .map((x) => x.c)
}

function failDetail(provider: TicketDetailSourceId, ticketKey: string, message: string): TicketDetailResponse {
  return {
    ok: false,
    mode: 'live',
    ticketKey: canonicalTicketKey(ticketKey),
    provider,
    message
  }
}

// --- Kerjan (MCP, strictly read-only) ---

// Name fields first, then the numeric id looked up in the member map. null = unassigned (id null);
// an id missing from the map is unknown (undefined), never a bare number.
function kerjanDetailPerson(
  detail: Record<string, unknown>,
  nameKeys: readonly string[],
  idKeys: readonly string[],
  memberMap: ReadonlyMap<number, string>,
  extraSecrets: readonly string[]
): string | null | undefined {
  for (const k of nameKeys) {
    const v = detail[k]
    // A numeric string is an id (looked up below), never a name.
    if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) continue
    const raw = v && typeof v === 'object' ? (v as Record<string, unknown>).name ?? (v as Record<string, unknown>).display_name ?? (v as Record<string, unknown>).displayName : v
    const clean = sanitizePersonName(raw, extraSecrets)
    if (clean) return clean
  }
  for (const k of idKeys) {
    if (!(k in detail)) continue
    const raw = detail[k]
    const id = typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : raw
    if (id === null) return null
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return memberMap.get(id)
    return undefined
  }
  return undefined
}

async function fetchKerjanTicketDetail(ctx: LiveTicketDetailContext, ticketKey: string, token: string): Promise<TicketDetailResponse> {
  const cfgErr = validateKerjanConfig(ctx.settings, true)
  if (!cfgErr.ok) return failDetail('kerjan', ticketKey, cfgErr.reason ?? 'Kerjan is not configured.')
  const urlCheck = validateServiceUrl(ctx.settings.kerjanUrl, {
    allowLocalHttp: ctx.settings.allowLocalHttp,
    allowPrivateHttp: ctx.settings.allowPrivateHttp,
    label: 'Kerjan MCP URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return failDetail('kerjan', ticketKey, urlCheck.error ?? 'Invalid Kerjan MCP URL.')
  }
  const url = urlCheck.url
  const origin = urlCheck.origin
  const timeoutMs = ctx.timeoutMs ?? 12_000
  const maxComments = ctx.maxComments ?? TICKET_DETAIL_MAX_COMMENTS
  const extraSecrets = [token]
  let sessionId: string | null = null
  let rpcId = 1

  const sendRpc = async (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = rpcId++
    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    const res = await safeFetchText(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      expectedOrigin: origin,
      timeoutMs,
      maxBytes: KERJAN_MAX_RESPONSE_BYTES,
      extraSecrets,
      fetchImpl: ctx.fetchImpl
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) sessionId = sid
    if (res.truncated) {
      throw new Error(`Kerjan ${method} response exceeded the safe 4 MiB limit.`)
    }
    const parsed = parseMcpResponseBody(res.text, res.headers.get('content-type'), id)
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`Kerjan ${method} returned an invalid MCP response.`)
    }
    return parsed as Record<string, unknown>
  }

  const unwrap = (rpc: Record<string, unknown>, step: string): unknown => {
    if (rpc.error && typeof rpc.error === 'object') {
      const msg = sanitizeErrorMessage((rpc.error as { message?: unknown }).message ?? 'MCP error', extraSecrets)
      throw new Error(`Kerjan ${step} failed: ${msg}`)
    }
    const result = (rpc.result ?? rpc) as Record<string, unknown>
    if (result.isError === true) {
      const txt = Array.isArray(result.content)
        ? result.content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join(' ').trim()
        : ''
      throw new Error(sanitizeErrorMessage(txt || `Kerjan rejected ${step}.`, extraSecrets))
    }
    if (result.structuredContent !== undefined) return result.structuredContent
    if (Array.isArray(result.content)) {
      const txt = result.content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n').trim()
      if (txt) return JSON.parse(txt)
    }
    return result
  }

  await sendRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'delivery-desk', version: '0.3.10' } })
  const toolMap = new Map<string, { properties?: Record<string, unknown>; additionalProperties?: boolean }>()
  try {
    const toolsRaw = unwrap(await sendRpc('tools/list'), 'tools/list') as { tools?: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown>; additionalProperties?: boolean } }> }
    for (const t of Array.isArray(toolsRaw?.tools) ? toolsRaw.tools : []) {
      if (t?.name) toolMap.set(t.name, t.inputSchema ?? {})
    }
  } catch {
    // Compatible fallback when tools/list is unavailable
  }

  const getSchema = toolMap.get('get_ticket')
  const getProps = getSchema?.properties ?? {}
  let keyArgName: string | null = 'key'
  if (getSchema) {
    const candidates = ['key', 'ticket_key', 'ticketKey', 'id']
    const hit = candidates.find((c) => c in getProps)
    if (hit) keyArgName = hit
    else if (getSchema.additionalProperties === false) keyArgName = null
  }
  if (!keyArgName) {
    return failDetail('kerjan', ticketKey, 'Kerjan get_ticket schema does not advertise a supported ticket key argument.')
  }

  let memberMap: Map<number, string> = ctx.kerjanAssigneeCache?.getMembers(url, token) ?? new Map()
  if (memberMap.size === 0 && toolMap.has('list_members')) {
    try {
      const rawM = unwrap(await sendRpc('tools/call', { name: 'list_members', arguments: {} }), 'list_members')
      const arr = Array.isArray(rawM) ? rawM : rawM && typeof rawM === 'object' && Array.isArray((rawM as { members?: unknown }).members) ? (rawM as { members: unknown[] }).members : []
      const next = new Map<number, string>()
      for (const m of arr) {
        if (!m || typeof m !== 'object') continue
        const rec = m as { id?: unknown; name?: unknown }
        const n = sanitizePersonName(rec.name, extraSecrets)
        if (typeof rec.id === 'number' && Number.isSafeInteger(rec.id) && n) next.set(rec.id, n)
      }
      memberMap = next
      ctx.kerjanAssigneeCache?.setMembers(url, token, next)
    } catch {
      // Optional metadata; continue loading ticket detail
    }
  }

  const raw = unwrap(
    await sendRpc('tools/call', { name: 'get_ticket', arguments: { [keyArgName]: ticketKey } }),
    'get_ticket'
  ) as Record<string, unknown>
  const envelope = raw && typeof raw === 'object' ? raw : {}
  const detail = envelope.ticket && typeof envelope.ticket === 'object' ? (envelope.ticket as Record<string, unknown>) : envelope
  const detailComments = extractArray(detail, ['comments', 'notes', 'discussions'])
  const rawComments = detailComments.length > 0 ? detailComments : extractArray(envelope, ['comments', 'notes', 'discussions'])

  const descClip = clipTextWithFlag(pickString(detail, ['description']), extraSecrets, TICKET_DETAIL_MAX_DESC_CHARS)
  const kerjanAssignee = kerjanDetailPerson(detail, ['assignee_name', 'assigneeName', 'assignee'], ['assignee_id', 'assigneeId'], memberMap, extraSecrets)
  const kerjanCreator = kerjanDetailPerson(detail, ['creator_name', 'creatorName', 'creator', 'created_by'], ['created_by', 'createdBy', 'creator_id', 'creatorId'], memberMap, extraSecrets)
  let commentClipped = false
  const mapped: TicketDetailComment[] = []
  for (let i = 0; i < rawComments.length; i += 1) {
    const c = rawComments[i]
    const rawBody = pickString(c, ['body', 'text', 'content', 'comment', 'message'])
    const bc = clipTextWithFlag(rawBody, extraSecrets, TICKET_DETAIL_MAX_COMMENT_CHARS)
    if (bc.clipped) commentClipped = true
    const authorIdRaw = c.author_id ?? c.authorId ?? c.user_id ?? c.userId
    const authorIdNum = typeof authorIdRaw === 'number' && Number.isSafeInteger(authorIdRaw) ? authorIdRaw : (typeof authorIdRaw === 'string' && /^\d+$/.test(authorIdRaw.trim()) ? Number(authorIdRaw.trim()) : null)
    const authorObj = c.author && typeof c.author === 'object' ? (c.author as Record<string, unknown>) : null
    const author =
      sanitizePersonName(c.author_name ?? c.authorName ?? authorObj?.name ?? c.author, extraSecrets) ||
      (authorIdNum !== null ? memberMap.get(authorIdNum) : undefined) ||
      'Unknown'
    const cid = pickString(c, ['id']) || (typeof c.id === 'number' ? String(c.id) : String(i + 1))
    mapped.push({
      id: cid,
      author,
      createdAt: parseTimestamp(c.created_at ?? c.createdAt ?? c.updated_at ?? c.timestamp),
      body: bc.text
    })
  }
  const sorted = sortCommentsOldestFirst(mapped)
  const totalComments = sorted.length
  const capped = sorted.slice(0, maxComments)
  const hitCap = totalComments > maxComments
  const rawUrl = pickString(detail, ['url', 'web_url', 'link'])
  const sourceUrl = validateExternalLink(rawUrl)
  const updatedAt = parseTimestamp(detail.updated_at ?? detail.updatedAt ?? detail.done_at ?? detail.created_at)

  return enforceDetailBounds(
    {
      ok: true,
      mode: 'live',
      ticketKey: canonicalTicketKey(ticketKey),
      provider: 'kerjan',
      description: descClip.text,
      comments: capped,
      totalComments,
      ...(hitCap ? { truncated: true } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(kerjanAssignee !== undefined ? { assignee: kerjanAssignee } : {}),
      ...(kerjanCreator ? { creator: kerjanCreator } : {}),
      updatedAt
    },
    descClip.clipped,
    commentClipped
  )
}

// --- Jira Cloud (REST API v3, strictly read-only) ---

async function fetchJiraTicketDetail(ctx: LiveTicketDetailContext, ticketKey: string, token: string): Promise<TicketDetailResponse> {
  const cfgErr = validateJiraConfig(ctx.settings, true)
  if (!cfgErr.ok) return failDetail('jira', ticketKey, cfgErr.reason ?? 'Jira is not configured.')
  const urlCheck = validateServiceUrl(ctx.settings.jiraUrl, { httpsOnly: true, label: 'Jira URL' })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin || !isAtlassianCloudUrl(urlCheck.url)) {
    return failDetail('jira', ticketKey, urlCheck.error ?? 'Invalid Jira Cloud URL.')
  }
  const issueKey = canonicalTicketKey(ticketKey).replace(/^JIRA:/i, '')
  const email = ctx.settings.jiraEmail.trim()
  const auth = `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`
  const extraSecrets = [token, auth]
  const headers = { Accept: 'application/json', Authorization: auth }
  const timeoutMs = ctx.timeoutMs ?? 12_000
  const maxPages = ctx.maxPages ?? TICKET_DETAIL_MAX_PAGES
  const maxComments = ctx.maxComments ?? TICKET_DETAIL_MAX_COMMENTS

  const issueRes = await safeFetchText(
    `${urlCheck.url}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=description,updated,summary,assignee,creator,reporter`,
    { method: 'GET', headers, expectedOrigin: urlCheck.origin, timeoutMs, extraSecrets, fetchImpl: ctx.fetchImpl }
  )
  if (hasFailedLoginReason(issueRes.headers)) {
    return failDetail('jira', ticketKey, 'Jira authentication failed. Check your account email and classic unscoped API token.')
  }
  const issueJson = JSON.parse(issueRes.text) as {
    fields?: {
      description?: unknown
      updated?: string
      assignee?: { displayName?: string } | null
      creator?: { displayName?: string } | null
      reporter?: { displayName?: string } | null
    }
  }
  const jiraAssignee = issueJson?.fields?.assignee === null ? null : sanitizePersonName(issueJson?.fields?.assignee?.displayName, extraSecrets)
  const jiraCreator = sanitizePersonName(issueJson?.fields?.creator?.displayName ?? issueJson?.fields?.reporter?.displayName, extraSecrets)
  const rawDesc = issueJson?.fields?.description
  const descText = typeof rawDesc === 'string' ? rawDesc : adfToText(rawDesc)
  const descClip = clipTextWithFlag(descText, extraSecrets, TICKET_DETAIL_MAX_DESC_CHARS)

  const comments: TicketDetailComment[] = []
  let startAt = 0
  let totalComments: number | undefined
  let commentClipped = false
  let hitCap = false

  for (let page = 0; page < maxPages; page += 1) {
    const cRes = await safeFetchText(
      `${urlCheck.url}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?orderBy=created&startAt=${startAt}&maxResults=100`,
      { method: 'GET', headers, expectedOrigin: urlCheck.origin, timeoutMs, extraSecrets, fetchImpl: ctx.fetchImpl }
    )
    if (hasFailedLoginReason(cRes.headers)) {
      return failDetail('jira', ticketKey, 'Jira authentication failed. Check your account email and classic unscoped API token.')
    }
    const pageJson = JSON.parse(cRes.text) as {
      startAt?: number
      maxResults?: number
      total?: number
      comments?: Array<{ id?: string; body?: unknown; created?: string; updated?: string; author?: { displayName?: string } }>
    }
    const list = Array.isArray(pageJson?.comments) ? pageJson.comments : []
    if (typeof pageJson?.total === 'number' && Number.isFinite(pageJson.total)) {
      totalComments = pageJson.total
    }
    for (const c of list) {
      if (comments.length >= maxComments) {
        hitCap = true
        break
      }
      const rawBody = typeof c.body === 'string' ? c.body : adfToText(c.body)
      const bc = clipTextWithFlag(rawBody, extraSecrets, TICKET_DETAIL_MAX_COMMENT_CHARS)
      if (bc.clipped) commentClipped = true
      comments.push({
        id: c.id ? String(c.id) : String(comments.length + 1),
        author: sanitizePersonName(c.author?.displayName, extraSecrets) || 'Unknown',
        createdAt: parseTimestamp(c.created ?? c.updated),
        body: bc.text
      })
    }
    startAt += list.length
    if (hitCap) break
    if (list.length === 0) break
    if (typeof totalComments === 'number' && startAt >= totalComments) break
    if (typeof pageJson?.maxResults === 'number' && list.length < pageJson.maxResults) break
    if (page === maxPages - 1 && (totalComments === undefined || startAt < totalComments)) {
      hitCap = true
    }
  }

  const sorted = sortCommentsOldestFirst(comments)
  const sourceUrl = validateExternalLink(`${urlCheck.url}/browse/${encodeURIComponent(issueKey)}`)
  return enforceDetailBounds(
    {
      ok: true,
      mode: 'live',
      ticketKey: canonicalTicketKey(ticketKey),
      provider: 'jira',
      description: descClip.text,
      comments: sorted,
      ...(totalComments !== undefined ? { totalComments } : { totalComments: sorted.length }),
      ...(hitCap ? { truncated: true } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(jiraAssignee !== undefined ? { assignee: jiraAssignee } : {}),
      ...(jiraCreator ? { creator: jiraCreator } : {}),
      updatedAt: parseTimestamp(issueJson?.fields?.updated)
    },
    descClip.clipped,
    commentClipped
  )
}

// --- Linear (GraphQL, strictly read-only) ---

const LINEAR_DETAIL_QUERY = `query TicketDetail($id: String!, $first: Int!, $after: String) {
  issue(id: $id) {
    id identifier url updatedAt description
    assignee { name }
    creator { name }
    comments(first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id body createdAt updatedAt url
        user { id name }
      }
    }
  }
}`

async function fetchLinearTicketDetail(ctx: LiveTicketDetailContext, ticketKey: string, token: string): Promise<TicketDetailResponse> {
  const cfgErr = validateLinearConfig(ctx.settings, true)
  if (!cfgErr.ok) return failDetail('linear', ticketKey, cfgErr.reason ?? 'Linear is not configured.')
  const identifier = canonicalTicketKey(ticketKey).replace(/^LINEAR:/i, '')
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: token
  }
  const extraSecrets = [token]
  const timeoutMs = ctx.timeoutMs ?? 12_000
  const maxPages = ctx.maxPages ?? TICKET_DETAIL_MAX_PAGES
  const maxComments = ctx.maxComments ?? TICKET_DETAIL_MAX_COMMENTS

  let description = ''
  let descClipped = false
  let commentClipped = false
  let sourceUrl: string | undefined
  let updatedAt: number | null = null
  let assignee: string | null | undefined
  let creator: string | undefined
  let after: string | null = null
  let hitCap = false
  const comments: TicketDetailComment[] = []

  for (let page = 0; page < maxPages; page += 1) {
    const res = await safeFetchText(LINEAR_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: LINEAR_DETAIL_QUERY, variables: { id: identifier, first: 50, after } }),
      expectedOrigin: 'https://api.linear.app',
      timeoutMs,
      extraSecrets,
      returnErrorBody: true,
      fetchImpl: ctx.fetchImpl
    })
    const parsed = JSON.parse(res.text) as {
      data?: {
        issue?: {
          url?: string
          updatedAt?: string
          description?: string | null
          comments?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
            nodes?: Array<{ id?: string; body?: string; createdAt?: string; updatedAt?: string; url?: string; user?: { name?: string } | null }>
          } | null
          assignee?: { name?: string } | null
          creator?: { name?: string } | null
        } | null
      }
      errors?: Array<{ message?: string }>
    }
    if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
      throw new Error(sanitizeErrorMessage(parsed.errors[0].message ?? 'Linear GraphQL error', extraSecrets))
    }
    const issue = parsed?.data?.issue
    if (!issue) return failDetail('linear', ticketKey, 'Linear issue was not found or is not accessible.')
    if (page === 0) {
      const dc = clipTextWithFlag(issue.description ?? '', extraSecrets, TICKET_DETAIL_MAX_DESC_CHARS)
      description = dc.text
      descClipped = dc.clipped
      sourceUrl = validateExternalLink(issue.url)
      updatedAt = parseTimestamp(issue.updatedAt)
      assignee = issue.assignee === null ? null : sanitizePersonName(issue.assignee?.name, extraSecrets)
      creator = sanitizePersonName(issue.creator?.name, extraSecrets)
    }
    const nodes = Array.isArray(issue.comments?.nodes) ? issue.comments.nodes : []
    for (const c of nodes) {
      if (comments.length >= maxComments) {
        hitCap = true
        break
      }
      const bc = clipTextWithFlag(c.body ?? '', extraSecrets, TICKET_DETAIL_MAX_COMMENT_CHARS)
      if (bc.clipped) commentClipped = true
      comments.push({
        id: c.id ? String(c.id) : String(comments.length + 1),
        author: sanitizePersonName(c.user?.name, extraSecrets) || 'Unknown',
        createdAt: parseTimestamp(c.createdAt ?? c.updatedAt),
        body: bc.text,
        ...(validateExternalLink(c.url) ? { url: validateExternalLink(c.url) } : {})
      })
    }
    if (hitCap) break
    const hasNext = Boolean(issue.comments?.pageInfo?.hasNextPage && issue.comments.pageInfo.endCursor)
    if (!hasNext) break
    if (page === maxPages - 1) {
      hitCap = true
      break
    }
    after = issue.comments!.pageInfo!.endCursor ?? null
  }

  const sorted = sortCommentsOldestFirst(comments)
  return enforceDetailBounds(
    {
      ok: true,
      mode: 'live',
      ticketKey: canonicalTicketKey(ticketKey),
      provider: 'linear',
      description,
      comments: sorted,
      ...(hitCap ? { truncated: true } : { totalComments: sorted.length }),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(assignee !== undefined ? { assignee } : {}),
      ...(creator ? { creator } : {}),
      updatedAt
    },
    descClipped,
    commentClipped
  )
}

// --- GitHub Issues (REST API, strictly read-only) ---

function parseGitHubKey(rawKey: string): { owner: string; repo: string; number: number } | null {
  const m = /^GH:([^/\s]+)\/([^#\s]+)#(\d+)$/i.exec(rawKey.trim())
  if (!m) return null
  const [, owner, repo, numStr] = m
  if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) return null
  const number = Number(numStr)
  if (!Number.isSafeInteger(number) || number <= 0) return null
  return { owner, repo, number }
}

function hasNextLink(headers: Headers): boolean {
  const link = headers.get('link')
  return Boolean(link && /rel=["']?next["']?/i.test(link))
}

async function fetchGitHubTicketDetail(ctx: LiveTicketDetailContext, ticketKey: string, token: string): Promise<TicketDetailResponse> {
  const parsedKey = parseGitHubKey(ticketKey)
  if (!parsedKey) return failDetail('github', ticketKey, 'Invalid GitHub issue key.')
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`
  }
  const extraSecrets = [token]
  const timeoutMs = ctx.timeoutMs ?? 12_000
  const maxPages = ctx.maxPages ?? TICKET_DETAIL_MAX_PAGES
  const maxComments = ctx.maxComments ?? TICKET_DETAIL_MAX_COMMENTS
  const basePath = `${GITHUB_API}/repos/${encodeURIComponent(parsedKey.owner)}/${encodeURIComponent(parsedKey.repo)}/issues/${parsedKey.number}`

  const issueRes = await safeFetchText(basePath, {
    method: 'GET',
    headers,
    expectedOrigin: GITHUB_API,
    timeoutMs,
    extraSecrets,
    fetchImpl: ctx.fetchImpl
  })
  const issue = JSON.parse(issueRes.text) as {
    body?: string | null
    html_url?: string
    updated_at?: string
    comments?: number
    user?: { login?: string; name?: string } | null
    assignee?: { login?: string; name?: string } | null
    assignees?: Array<{ login?: string; name?: string } | null>
  }
  const githubAssignees = Array.isArray(issue.assignees)
    ? issue.assignees.map((a) => sanitizePersonName(a?.name || a?.login, extraSecrets)).filter((n): n is string => Boolean(n))
    : null
  const githubAssignee: string | null | undefined =
    githubAssignees === null
      ? issue.assignee === null ? null : sanitizePersonName(issue.assignee?.name || issue.assignee?.login, extraSecrets)
      : githubAssignees.length === 0
        ? null
        : githubAssignees.slice(0, 3).join(', ') + (githubAssignees.length > 3 ? ` +${githubAssignees.length - 3}` : '')
  const githubCreator = sanitizePersonName(issue.user?.name || issue.user?.login, extraSecrets)
  const descClip = clipTextWithFlag(issue.body ?? '', extraSecrets, TICKET_DETAIL_MAX_DESC_CHARS)
  const expectedTotal = typeof issue.comments === 'number' && Number.isFinite(issue.comments) ? issue.comments : undefined

  const comments: TicketDetailComment[] = []
  let commentClipped = false
  let hitCap = false

  for (let page = 1; page <= maxPages; page += 1) {
    const cRes = await safeFetchText(`${basePath}/comments?per_page=100&page=${page}`, {
      method: 'GET',
      headers,
      expectedOrigin: GITHUB_API,
      timeoutMs,
      extraSecrets,
      fetchImpl: ctx.fetchImpl
    })
    const arr = JSON.parse(cRes.text) as Array<{ id?: number; body?: string | null; created_at?: string; updated_at?: string; html_url?: string; user?: { login?: string } | null }>
    const list = Array.isArray(arr) ? arr : []
    for (const c of list) {
      if (comments.length >= maxComments) {
        hitCap = true
        break
      }
      const bc = clipTextWithFlag(c.body ?? '', extraSecrets, TICKET_DETAIL_MAX_COMMENT_CHARS)
      if (bc.clipped) commentClipped = true
      comments.push({
        id: typeof c.id === 'number' ? String(c.id) : String(comments.length + 1),
        author: sanitizePersonName(c.user?.login, extraSecrets) || 'Unknown',
        createdAt: parseTimestamp(c.created_at ?? c.updated_at),
        body: bc.text,
        ...(validateExternalLink(c.html_url) ? { url: validateExternalLink(c.html_url) } : {})
      })
    }
    if (hitCap) break
    const more = hasNextLink(cRes.headers) || (list.length === 100 && (expectedTotal === undefined || comments.length < expectedTotal))
    if (!more) break
    if (page === maxPages) {
      hitCap = true
      break
    }
  }

  const sorted = sortCommentsOldestFirst(comments)
  const sourceUrl = validateExternalLink(issue.html_url)
  return enforceDetailBounds(
    {
      ok: true,
      mode: 'live',
      ticketKey: canonicalTicketKey(ticketKey),
      provider: 'github',
      description: descClip.text,
      comments: sorted,
      ...(expectedTotal !== undefined ? { totalComments: expectedTotal } : (!hitCap ? { totalComments: sorted.length } : {})),
      ...(hitCap ? { truncated: true } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      commentsReadOnly: true,
      commentsReadOnlyReason: 'GitHub comments are read-only in Delivery Desk.',
      ...(githubAssignee !== undefined ? { assignee: githubAssignee } : {}),
      ...(githubCreator ? { creator: githubCreator } : {}),
      updatedAt: parseTimestamp(issue.updated_at)
    },
    descClip.clipped,
    commentClipped
  )
}

export async function fetchLiveTicketDetail(ctx: LiveTicketDetailContext): Promise<TicketDetailResponse> {
  const key = canonicalTicketKey(String(ctx.request.ticketKey ?? ''))
  const provider = ctx.request.provider ?? inferDetailSourceFromKey(key)
  if (!provider || !key) {
    return { ok: false, mode: 'live', ticketKey: key, provider: provider ?? 'kerjan', message: 'Ticket detail is not supported for this item.' }
  }
  const bindingErr = ctx.bindingErrors?.[provider]
  if (bindingErr) return failDetail(provider, key, bindingErr)

  const token = ctx.secrets[provider]?.trim() ?? ''
  if (!token) return failDetail(provider, key, `The ${SOURCE_LABELS[provider]} token is not saved in Orca secrets.`)

  const cacheKey = normalizeCacheBinding(provider, ctx.settings, token, key)
  if (!ctx.request.force && ctx.cache) {
    const cached = ctx.cache.get(cacheKey, ctx.now)
    if (cached) return cached
  }

  try {
    let result: TicketDetailResponse
    if (provider === 'kerjan') result = await fetchKerjanTicketDetail(ctx, key, token)
    else if (provider === 'jira') result = await fetchJiraTicketDetail(ctx, key, token)
    else if (provider === 'linear') result = await fetchLinearTicketDetail(ctx, key, token)
    else result = await fetchGitHubTicketDetail(ctx, key, token)

    if (result.ok && ctx.cache) {
      ctx.cache.set(provider, cacheKey, result, ctx.now)
    }
    return result
  } catch (err) {
    if (err instanceof ProviderHttpError && (err.status === 401 || err.status === 403)) {
      return failDetail(provider, key, `${SOURCE_LABELS[provider]} denied access (HTTP ${err.status}). Check your token and permissions.`)
    }
    if (err instanceof ProviderHttpError && err.status === 404) {
      return failDetail(provider, key, `${SOURCE_LABELS[provider]} ticket was not found or is not accessible.`)
    }
    return failDetail(provider, key, sanitizeErrorMessage(err, [token]))
  }
}

// --- Synthetic Demo mode detail (never touches network) ---

export function getDemoTicketDescription(ticketKey: string): string {
  const key = canonicalTicketKey(ticketKey)
  if (key === 'DEMO-101') {
    return [
      'Export the filtered transaction summary table to UTF-8 CSV directly from the reporting service.',
      '',
      'Requirements:',
      '- Preserve active date range, status, and search filters when generating the file.',
      '- Include columns: Transaction ID, Timestamp (user local UTC offset), Amount, Currency, Status, and Reference.',
      '- Stream large exports in chunks so peak worker memory stays flat for 50,000+ rows.',
      '- Escape commas, double quotes, and leading spreadsheet formula characters (=, +, -, @) to prevent CSV injection.',
      '- Return Content-Disposition with a safe ASCII filename including the report date.',
      '',
      'Acceptance checks:',
      '1. Exports with zero matching rows still return headers cleanly.',
      '2. Date column matches the selected timezone offset instead of hard-coded UTC.',
      '3. Unit and integration tests cover multiline notes, non-ASCII customer names, and formula escaping.',
      '',
      'Notes from triage: Keep the existing JSON endpoint unchanged so older dashboard views keep working until the rollout finishes. If the user cancels the browser download mid-stream, abort the upstream cursor promptly.'
    ].join('\n')
  }
  return `Synthetic demo description for ${key}.\n\nUse this ticket to explore full descriptions, comment threads, optional updates (off by default), and manual sending to Orca.\n\nChecklist:\n- Verify current status and owner\n- Review linked merge request or pull request\n- Confirm CI checks pass before moving forward`
}

export function createDemoTicketDetail(
  ticketKey: string,
  provider: TicketDetailSourceId,
  fallback: { assignee?: string; creator?: string; url?: string; updatedAt?: number } | undefined,
  extraComments: readonly TicketDetailComment[] = [],
  now = Date.now()
): TicketDetailResponse {
  const key = canonicalTicketKey(ticketKey)
  const MIN = 60_000
  const baseDesc = getDemoTicketDescription(key)

  const baseComments: TicketDetailComment[] = key === 'DEMO-101'
    ? [
        {
          id: 'c0',
          author: 'Alex Rivera',
          createdAt: now - 140 * MIN,
          body: 'Started implementing the streaming CSV writer.\nThe column order matches the reporting spec.'
        },
        {
          id: 'c1-long',
          author: 'Sarah Chen',
          createdAt: now - 65 * MIN,
          body: [
            'Reviewed the sample export against finance requirements and noticed a few edge cases worth handling before merge:',
            '',
            '1. Rows created right around midnight UTC shift to the previous or next day when viewed in UTC+7 or UTC-5. Please format using the user offset passed in the query.',
            '2. Notes containing embedded newlines look fine in UTF-8 editors, and double quotes are escaped correctly.',
            '3. Leading "+", "-", "=", or "@" characters should be prefixed with a single quote so spreadsheets never evaluate untrusted strings as formulas.',
            '',
            'Once those three points are covered and the unit test fixture includes a midnight boundary case, this is ready to re-check.'
          ].join('\n')
        },
        {
          id: 'c1',
          author: 'Sarah Chen',
          createdAt: now - 2 * MIN,
          body: "Can the date column use the user's local time zone? Right now the sample export still shows UTC."
        }
      ]
    : [
        {
          id: 'd1',
          author: fallback?.creator || 'Sarah Chen',
          createdAt: now - 90 * MIN,
          body: 'Shared the initial scope and acceptance criteria for this demo ticket.'
        },
        {
          id: 'd2',
          author: fallback?.assignee || 'Alex Rivera',
          createdAt: now - 20 * MIN,
          body: 'Working through the checklist now. Will follow up once the next build completes.'
        }
      ]

  const merged = sortCommentsOldestFirst([...baseComments, ...extraComments])
  const isGitHub = provider === 'github'
  // A known row is the source: a missing assignee is Unassigned (null), never a default name.
  const people: { assignee: string | null; creator?: string } = fallback
    ? { assignee: fallback.assignee ?? null, ...(fallback.creator ? { creator: fallback.creator } : {}) }
    : { assignee: 'Alex Rivera', creator: 'Sarah Chen' }
  return {
    ok: true,
    mode: 'demo',
    ticketKey: key,
    provider,
    description: baseDesc,
    comments: merged,
    totalComments: merged.length,
    ...(fallback?.url ? { sourceUrl: fallback.url } : {}),
    ...people,
    ...(isGitHub ? { commentsReadOnly: true, commentsReadOnlyReason: 'GitHub comments are read-only in Delivery Desk.' } : {}),
    updatedAt: fallback?.updatedAt ?? now
  }
}
