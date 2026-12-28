import { createHash } from 'node:crypto'
import type {
  BadgeTone,
  DeliverySettings,
  ProviderId,
  TicketRecord,
  TicketSearchRequest,
  TicketSearchResponse,
  TicketSearchRow,
  TicketSearchSourceId,
  TicketSearchSourceResult
} from '../protocol'
import { APP_BRAND, APP_VERSION, TICKET_SEARCH_SOURCE_IDS } from '../protocol'
import { canonicalTicketKey, githubTicketKey, jiraTicketKey, linearTicketKey } from './keys'
import { redactSecrets, sanitizeErrorMessage, sanitizePersonName, truncateText, validateExternalLink, validateServiceUrl } from './security'
import { PANEL_MAX_OBJECTS, PANEL_RESULT_MAX_BYTES, countJsonObjects, measureJsonBytes } from './store'
import { bucketTone, mapTicketBucket } from './ticketStatus'
import { ProviderHttpError, parseRetryAfterMs, safeFetchText } from '../providers/http'
import {
  KERJAN_MAX_RESPONSE_BYTES,
  extractToolSchemas,
  itemHasDeterminableProject,
  itemMatchesProjectScope,
  parseMcpResponseBody,
  pickGetTicketKeyArgName,
  pickProjectArgFromSchema,
  schemaHasType,
  validateKerjanConfig,
  type KerjanAssigneeCache
} from '../providers/kerjan'
import { JIRA_CLOUD_URL_ERROR, isAtlassianCloudUrl, parseJiraProjects, validateJiraConfig } from '../providers/jira'
import { parseScopeList } from '../providers/gitlab'
import { linearStateTone, parseLinearTeams, validateLinearConfig } from '../providers/linear'
import { resolveGitHubRepos, validateGitHubConfig, type GitHubRepoCache } from '../providers/github'

export const SEARCH_MAX_RESULTS = 50
export const KERJAN_SEARCH_CACHE_TTL_MS = 5 * 60_000
export const KERJAN_SEARCH_PARTIAL_TTL_MS = 30_000
const JIRA_MAX_PROJECTS = 10
const KERJAN_SEARCH_KINDS = ['task', 'story', 'epic'] as const
const LINEAR_ENDPOINT = 'https://api.linear.app/graphql'
const GITHUB_API = 'https://api.github.com'
const GITHUB_MAX_REPO_QUALIFIERS = 10
const FAILED_LOGIN_REASON = /(?:^|[,;\s])(AUTHENTICATED_FAILED|AUTHENTICATION_DENIED)(?:$|[,;\s])/i
const BARE_NUMBER_RE = /^\d{1,10}$/
const NATIVE_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
const GH_KEY_RE = /^GH:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}#)[A-Za-z0-9_.-]{1,100})#(\d+)$/i
const JIRA_KEY_RE = /^JIRA:([A-Za-z][A-Za-z0-9_]*-\d+)$/i
const LINEAR_KEY_RE = /^LINEAR:([A-Za-z][A-Za-z0-9_]*-\d+)$/i

const LINEAR_SEARCH_QUERY = `query DeliverySearchIssues($term: String!, $filter: IssueFilter, $first: Int!) {
  searchIssues(term: $term, filter: $filter, first: $first) {
    totalCount
    pageInfo { hasNextPage }
    nodes {
      id identifier title url createdAt updatedAt
      state { name type }
      team { key name }
      assignee { name }
    }
  }
}`

interface RawRecord {
  [key: string]: unknown
}

export interface KerjanIndexItem {
  key: string
  title: string
  kind?: string
  status: string
  assigneeId?: number
  assignee?: string
  createdAt: number
  updatedAt: number
  url?: string
  rawProjectValues?: string[]
}

interface KerjanCachedIndex {
  bindingKey: string
  at: number
  items: KerjanIndexItem[]
  partialMissingKinds: string[]
  notice?: string
}

export class KerjanSearchIndex {
  private readonly ttlMs: number
  private readonly partialTtlMs: number
  private cached: KerjanCachedIndex | null = null
  private inflight = new Map<string, Promise<KerjanCachedIndex>>()

  constructor(ttlMs = KERJAN_SEARCH_CACHE_TTL_MS, partialTtlMs = KERJAN_SEARCH_PARTIAL_TTL_MS) {
    this.ttlMs = ttlMs
    this.partialTtlMs = partialTtlMs
  }

  getCached(bindingKey: string, now = Date.now()): KerjanCachedIndex | null {
    if (!this.cached) return null
    if (this.cached.bindingKey !== bindingKey) {
      this.cached = null
      return null
    }
    const ttl = this.cached.partialMissingKinds.length > 0 ? this.partialTtlMs : this.ttlMs
    if (now - this.cached.at >= ttl) {
      this.cached = null
      return null
    }
    return this.cached
  }

  setCached(entry: KerjanCachedIndex): void {
    this.cached = entry
  }

  getInflight(bindingKey: string): Promise<KerjanCachedIndex> | null {
    return this.inflight.get(bindingKey) ?? null
  }

  trackInflight(bindingKey: string, promise: Promise<KerjanCachedIndex>): Promise<KerjanCachedIndex> {
    this.inflight.set(bindingKey, promise)
    const done = () => {
      if (this.inflight.get(bindingKey) === promise) {
        this.inflight.delete(bindingKey)
      }
    }
    promise.then(done, done)
    return promise
  }

  clear(): void {
    this.cached = null
    this.inflight.clear()
  }
}

function hashBinding(url: string, token: string, scope: string): string {
  return createHash('sha256').update(`${url}\0${token}\0${scope.trim().toUpperCase()}`).digest('hex').slice(0, 24)
}

export function normalizeSearchQuery(raw: string): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)
}

export function isBareNumberQuery(q: string): boolean {
  return BARE_NUMBER_RE.test(q)
}

export function isExactKeyQuery(q: string): boolean {
  return NATIVE_KEY_RE.test(q) || GH_KEY_RE.test(q) || JIRA_KEY_RE.test(q) || LINEAR_KEY_RE.test(q)
}

export function shouldRunTicketSearch(raw: string): boolean {
  const q = normalizeSearchQuery(raw)
  if (!q) return false
  return q.length >= 2 || isBareNumberQuery(q) || isExactKeyQuery(q)
}

function extractKeyNumber(displayKey: string): string | null {
  const hash = displayKey.lastIndexOf('#')
  if (hash >= 0 && /^\d+$/.test(displayKey.slice(hash + 1))) return displayKey.slice(hash + 1)
  const dash = displayKey.lastIndexOf('-')
  if (dash >= 0 && /^\d+$/.test(displayKey.slice(dash + 1))) return displayKey.slice(dash + 1)
  return null
}

function displayKeyOf(key: string): string {
  if (key.startsWith('JIRA:')) return key.slice('JIRA:'.length)
  if (key.startsWith('LINEAR:')) return key.slice('LINEAR:'.length)
  return key
}

function nativeKeyFromQuery(q: string, prefix: 'JIRA:' | 'LINEAR:'): string | null {
  if (q.toUpperCase().startsWith(prefix)) {
    const rest = q.slice(prefix.length).trim()
    return NATIVE_KEY_RE.test(rest) ? rest.toUpperCase() : null
  }
  return NATIVE_KEY_RE.test(q) ? q.toUpperCase() : null
}

function parseTimestamp(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

function pickString(obj: RawRecord, keys: readonly string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function hasFailedLoginReason(headers: Headers): boolean {
  const reason = headers.get('x-seraph-loginreason')
  return Boolean(reason && FAILED_LOGIN_REASON.test(reason))
}

function isRateLimitedError(err: unknown): boolean {
  if (err instanceof ProviderHttpError && err.status === 429) return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /rate limit|too many requests|429/i.test(msg)
}

function matchAndRankScore(row: TicketSearchRow, query: string): number | null {
  const qLower = query.toLowerCase()
  const keyLower = row.key.toLowerCase()
  const dispLower = row.displayKey.toLowerCase()
  const titleLower = row.title.toLowerCase()
  const words = qLower.split(/\s+/).filter(Boolean)
  if (words.length === 0) return null

  if (dispLower === qLower || keyLower === qLower) return 0
  if (isBareNumberQuery(query)) {
    const num = extractKeyNumber(row.displayKey)
    if (num === query) return 1
    if (num && num.includes(query)) return 2
    if (dispLower.includes(qLower) || titleLower.includes(qLower)) return 3
    return null
  }
  if (dispLower.startsWith(qLower) || keyLower.startsWith(qLower)) return 2
  const allMatch = words.every((w) => dispLower.includes(w) || keyLower.includes(w) || titleLower.includes(w))
  return allMatch ? 3 : null
}

function rankAndBoundTickets(
  rawTickets: readonly TicketSearchRow[],
  query: string,
  sources: TicketSearchSourceResult[],
  mode: 'live' | 'demo',
  now: number,
  knownTotal?: number,
  extraNotice?: string
): TicketSearchResponse {
  const dedup = new Map<string, TicketSearchRow>()
  for (const t of rawTickets) {
    if (!dedup.has(t.key)) dedup.set(t.key, t)
  }
  const scored: Array<{ row: TicketSearchRow; rank: number }> = []
  for (const row of dedup.values()) {
    const rank = matchAndRankScore(row, query)
    // Include server-returned matches (Jira/Linear/GitHub search text/description/comments) even if
    // the query word does not appear in the title.
    const isServerFullText = row.provider !== 'kerjan' && mode === 'live'
    if (rank !== null) scored.push({ row, rank })
    else if (isServerFullText) scored.push({ row, rank: 4 })
  }
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank
    if (a.row.updatedAt !== b.row.updatedAt) return b.row.updatedAt - a.row.updatedAt
    return a.row.displayKey.localeCompare(b.row.displayKey)
  })

  const matchedAll = scored.map((s) => s.row)
  const totalCount = typeof knownTotal === 'number' && knownTotal >= matchedAll.length ? knownTotal : matchedAll.length
  const anySourceTruncated = sources.some((s) => s.truncated)
  const build = (tickets: TicketSearchRow[]): TicketSearchResponse => {
    const truncated = totalCount > tickets.length || anySourceTruncated
    const parts: string[] = []
    if (extraNotice) parts.push(extraNotice)
    if (totalCount > tickets.length) {
      parts.push(`Showing ${tickets.length} of ${totalCount}. Type more to narrow it down.`)
    }
    return {
      query,
      mode,
      generatedAt: now,
      sources,
      tickets,
      ...(typeof knownTotal === 'number' || matchedAll.length > 0 ? { totalCount } : {}),
      truncated,
      ...(parts.length > 0 ? { notice: parts.join(' ') } : {})
    }
  }

  let cap = Math.min(matchedAll.length, SEARCH_MAX_RESULTS)
  let res = build(matchedAll.slice(0, cap))
  while (cap > 1 && (measureJsonBytes(res) > PANEL_RESULT_MAX_BYTES || countJsonObjects(res, PANEL_MAX_OBJECTS + 1) > PANEL_MAX_OBJECTS)) {
    cap = Math.max(1, Math.floor(cap * 0.7))
    res = build(matchedAll.slice(0, cap))
  }
  if (cap === 1 && (measureJsonBytes(res) > PANEL_RESULT_MAX_BYTES || countJsonObjects(res, PANEL_MAX_OBJECTS + 1) > PANEL_MAX_OBJECTS)) {
    res = build([])
  }
  return res
}

function emptySource(
  provider: TicketSearchSourceId,
  status: TicketSearchSourceResult['status'],
  message?: string,
  notice?: string
): TicketSearchSourceResult {
  return {
    provider,
    status,
    ...(message ? { message } : {}),
    ...(notice ? { notice } : {}),
    truncated: false
  }
}

export function searchTicketsDemo(
  queryRaw: string,
  tickets: readonly TicketRecord[],
  now = Date.now()
): TicketSearchResponse {
  const query = normalizeSearchQuery(queryRaw)
  if (!shouldRunTicketSearch(query)) {
    return { query, mode: 'demo', generatedAt: now, sources: [], tickets: [], totalCount: 0, truncated: false }
  }
  const rows: TicketSearchRow[] = []
  for (const t of tickets) {
    if (!TICKET_SEARCH_SOURCE_IDS.includes(t.provider as TicketSearchSourceId)) continue
    const provider = t.provider as TicketSearchSourceId
    rows.push({
      key: t.key,
      displayKey: displayKeyOf(t.key),
      title: t.title,
      state: t.state,
      statusBucket: t.statusBucket ?? mapTicketBucket({ provider, state: t.state, statusCategory: t.statusCategory }),
      tone: t.tone,
      provider,
      ...(t.repo ? { repo: t.repo } : {}),
      ...(t.assignee ? { assignee: t.assignee } : {}),
      ...(t.url ? { url: t.url } : {}),
      updatedAt: t.updatedAt
    })
  }
  const sources: TicketSearchSourceResult[] = TICKET_SEARCH_SOURCE_IDS.map((provider) => emptySource(provider, 'ok'))
  return rankAndBoundTickets(rows, query, sources, 'demo', now)
}

export function escapeJqlString(value: string): string {
  return String(value ?? '')
    .replace(/[\r\n\0]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .trim()
}

function formatJiraTextQuery(query: string): string {
  const escaped = escapeJqlString(query)
  if (!escaped) return ''
  // Jira Cloud supports trailing "*" wildcards on summary ~ and text ~ (leading "*" is forbidden).
  // Append "*" only for clean plain-text queries whose last word is alphanumeric (>=2 chars).
  if (!/[\\"'()[\]{}:~^?*\-!+&|]/.test(query)) {
    const words = escaped.split(/\s+/).filter(Boolean)
    const last = words[words.length - 1]
    if (last && /^[A-Za-z0-9]{2,}$/.test(last)) {
      words[words.length - 1] = `${last}*`
      return words.join(' ')
    }
  }
  return escaped
}

export function buildJiraSearchJql(query: string, projects: readonly string[]): string {
  const scopeClause = `project in (${projects.map((p) => `"${p}"`).join(', ')})`
  const plainTerm = escapeJqlString(query)
  const wildcardTerm = formatJiraTextQuery(query)
  const clauses = [`summary ~ "${plainTerm}"`, `text ~ "${plainTerm}"`]
  if (wildcardTerm && wildcardTerm !== plainTerm) {
    clauses.push(`summary ~ "${wildcardTerm}"`, `text ~ "${wildcardTerm}"`)
  }
  return `${scopeClause} AND (${clauses.join(' OR ')}) ORDER BY updated DESC`
}

function isKerjanNotFoundError(err: unknown): boolean {
  if (err instanceof ProviderHttpError && err.status === 404) return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /\bnot\s*found\b|unknown\s*ticket|no\s*ticket|does\s*not\s*exist/i.test(msg)
}

export function sanitizeGitHubSearchTerm(word: string): string {
  const clean = String(word ?? '')
    .replace(/[\r\n\0"]/g, ' ')
    .replace(/\\/g, ' ')
    .trim()
  if (!clean) return ''
  // Always double-quote user tokens so inputs like "repo:other/x" or "is:pr" stay literal text.
  return `"${clean}"`
}

export function buildGitHubSearchQuery(query: string, allowedRepos: readonly string[]): string {
  const scopedRepos = allowedRepos.slice(0, GITHUB_MAX_REPO_QUALIFIERS)
  const repoQualifiers = scopedRepos.map((r) => `repo:${r}`)
  const terms: string[] = ['is:issue', ...repoQualifiers]
  const qWords = query.split(/\s+/).filter(Boolean)
  for (const w of qWords) {
    const quoted = sanitizeGitHubSearchTerm(w)
    if (quoted) terms.push(quoted)
  }
  return terms.join(' ')
}

function extractKerjanPayload(rpc: unknown, stepLabel: string): unknown {
  if (!rpc || typeof rpc !== 'object') throw new Error('The MCP response is not valid.')
  const obj = rpc as RawRecord
  if (obj.error && typeof obj.error === 'object') {
    throw new Error(`MCP error: ${String((obj.error as RawRecord).message ?? 'rejected')}`)
  }
  const result = (obj.result ?? obj) as RawRecord
  if (result.isError === true) {
    const content = Array.isArray(result.content) ? result.content : []
    const text = content
      .map((c) => (c && typeof c === 'object' && typeof (c as RawRecord).text === 'string' ? String((c as RawRecord).text) : ''))
      .join('\n')
      .trim()
    throw new Error(text || `Kerjan ${stepLabel} returned an error.`)
  }
  if (result.structuredContent !== undefined) return result.structuredContent
  if (Array.isArray(result.content)) {
    const text = result.content
      .map((c) => (c && typeof c === 'object' && typeof (c as RawRecord).text === 'string' ? String((c as RawRecord).text) : ''))
      .join('\n')
      .trim()
    if (text) return JSON.parse(text)
    return null
  }
  return result
}

function extractKerjanList(payload: unknown): RawRecord[] {
  if (Array.isArray(payload)) {
    return payload.filter((x): x is RawRecord => Boolean(x) && typeof x === 'object')
  }
  if (!payload || typeof payload !== 'object') return []
  const obj = payload as RawRecord
  for (const k of ['tickets', 'items', 'tasks', 'stories', 'epics', 'data', 'results']) {
    if (Array.isArray(obj[k])) {
      return (obj[k] as unknown[]).filter((x): x is RawRecord => Boolean(x) && typeof x === 'object')
    }
  }
  return []
}

function extractProjectValuesFromItem(item: RawRecord): string[] {
  const out: string[] = []
  for (const k of ['project', 'project_key', 'projectKey', 'project_code', 'projectCode', 'project_name', 'projectName']) {
    const v = item[k]
    if (typeof v === 'string' && v.trim()) out.push(v.trim().toUpperCase())
  }
  if (item.project && typeof item.project === 'object') {
    const proj = item.project as RawRecord
    for (const k of ['key', 'code', 'name']) {
      const v = proj[k]
      if (typeof v === 'string' && v.trim()) out.push(v.trim().toUpperCase())
    }
  }
  return out
}

function normalizeKerjanIndexItem(
  item: RawRecord,
  baseUrl: string,
  extraSecrets: readonly string[],
  members: Map<number, string> | null
): KerjanIndexItem | null {
  const rawKey = pickString(item, ['key', 'ticket_key', 'code'])
  if (!rawKey) return null
  const key = canonicalTicketKey(rawKey)
  const title = truncateText(redactSecrets(pickString(item, ['title', 'summary', 'name']) || key, extraSecrets), 180)
  const kind = pickString(item, ['kind', 'type']) || undefined
  const status = redactSecrets(pickString(item, ['status', 'state', 'stage']) || 'Open', extraSecrets)
  const rawAssigneeId = item.assignee_id ?? item.assigneeId
  const assigneeId =
    typeof rawAssigneeId === 'number' && Number.isFinite(rawAssigneeId)
      ? rawAssigneeId
      : typeof rawAssigneeId === 'string' && /^\d+$/.test(rawAssigneeId.trim())
        ? Number(rawAssigneeId.trim())
        : undefined
  const directAssignee =
    typeof item.assignee === 'string'
      ? item.assignee
      : item.assignee && typeof item.assignee === 'object'
        ? pickString(item.assignee as RawRecord, ['name', 'display_name', 'displayName'])
        : pickString(item, ['assignee_name', 'assigneeName'])
  const assignee = sanitizePersonName(
    directAssignee || (assigneeId !== undefined ? members?.get(assigneeId) : undefined),
    extraSecrets
  )
  const createdAt = parseTimestamp(item.created_at ?? item.createdAt)
  const updatedAt = Math.max(
    parseTimestamp(item.updated_at ?? item.updatedAt),
    parseTimestamp(item.done_at ?? item.doneAt),
    createdAt
  )
  const rawUrl = pickString(item, ['url', 'link', 'web_url'])
  let url: string | undefined
  if (rawUrl) {
    try {
      url = validateExternalLink(rawUrl.startsWith('http://') || rawUrl.startsWith('https://') ? rawUrl : new URL(rawUrl, baseUrl).toString())
    } catch {
      url = undefined
    }
  }
  const rawProjectValues = extractProjectValuesFromItem(item)
  return {
    key,
    title,
    ...(kind ? { kind } : {}),
    status,
    ...(assigneeId !== undefined ? { assigneeId } : {}),
    ...(assignee ? { assignee } : {}),
    createdAt,
    updatedAt,
    ...(url ? { url } : {}),
    ...(rawProjectValues.length > 0 ? { rawProjectValues } : {})
  }
}

export interface LiveTicketSearchOptions {
  request: TicketSearchRequest
  settings: DeliverySettings
  secrets: Record<ProviderId, string | null>
  bindingErrors: Partial<Record<ProviderId, string>>
  kerjanIndex: KerjanSearchIndex
  kerjanAssigneeCache?: KerjanAssigneeCache
  githubCache?: GitHubRepoCache
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: number
}

async function searchKerjanLive(
  opts: LiveTicketSearchOptions,
  query: string,
  now: number
): Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }> {
  if (!opts.settings.kerjanEnabled) return { tickets: [], source: emptySource('kerjan', 'disabled') }
  const bindingErr = opts.bindingErrors.kerjan
  if (bindingErr) return { tickets: [], source: emptySource('kerjan', 'error', bindingErr) }
  const token = opts.secrets.kerjan?.trim() ?? ''
  const valid = validateKerjanConfig(opts.settings, Boolean(token))
  if (!valid.ok) return { tickets: [], source: emptySource('kerjan', 'unconfigured', valid.reason) }
  const urlCheck = validateServiceUrl(opts.settings.kerjanUrl, {
    allowLocalHttp: opts.settings.allowLocalHttp,
    allowPrivateHttp: opts.settings.allowPrivateHttp,
    label: 'Kerjan MCP URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { tickets: [], source: emptySource('kerjan', 'unconfigured', urlCheck.error) }
  }

  const projectScope = opts.settings.kerjanProject.trim()
  const projectUpper = projectScope.toUpperCase()
  const bindingKey = hashBinding(urlCheck.url, token, projectScope)
  const extraSecrets = [token]
  const timeoutMs = opts.timeoutMs ?? 12_000
  const members = opts.kerjanAssigneeCache?.getMembers(urlCheck.url, token) ?? null

  const createMcpClient = async () => {
    let sessionId: string | null = null
    let rpcId = 1
    let negotiatedVersion = '2025-03-26'
    const headers = (): Record<string, string> => {
      const h: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
        'MCP-Protocol-Version': negotiatedVersion
      }
      if (sessionId) h['Mcp-Session-Id'] = sessionId
      return h
    }
    const sendRpc = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      const id = rpcId++
      const res = await safeFetchText(urlCheck.url!, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) }),
        expectedOrigin: urlCheck.origin!,
        timeoutMs,
        maxBytes: KERJAN_MAX_RESPONSE_BYTES,
        extraSecrets,
        fetchImpl: opts.fetchImpl
      })
      const sid = res.headers.get('mcp-session-id')
      if (sid) sessionId = sid
      if (res.truncated) {
        throw new Error('Kerjan response exceeded the safe size limit (4 MiB).')
      }
      return parseMcpResponseBody(res.text, res.headers.get('content-type'), id)
    }
    const initRes = (await sendRpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: APP_BRAND.toLowerCase().replace(/\s+/g, '-'), version: APP_VERSION }
    })) as RawRecord | null
    const resObj = initRes?.result as RawRecord | undefined
    if (typeof resObj?.protocolVersion === 'string' && resObj.protocolVersion.trim()) {
      negotiatedVersion = resObj.protocolVersion.trim()
    }
    try {
      await safeFetchText(urlCheck.url!, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        expectedOrigin: urlCheck.origin!,
        timeoutMs: Math.min(timeoutMs, 5_000),
        extraSecrets,
        fetchImpl: opts.fetchImpl
      })
    } catch {
      // Optional notification response
    }
    let schemas = new Map<string, ReturnType<typeof extractToolSchemas> extends Map<string, infer V> ? V : never>()
    try {
      const toolsRes = await sendRpc('tools/list')
      schemas = extractToolSchemas(toolsRes)
    } catch {
      schemas = new Map()
    }
    const callTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      const rpc = await sendRpc('tools/call', { name, arguments: args })
      return extractKerjanPayload(rpc, name)
    }
    return { schemas, callTool }
  }

  let sessionClient: Awaited<ReturnType<typeof createMcpClient>> | null = null
  let indexEntry = opts.request.force ? null : opts.kerjanIndex.getCached(bindingKey, now)
  if (!indexEntry) {
    const existingFlight = opts.request.force ? null : opts.kerjanIndex.getInflight(bindingKey)
    if (existingFlight) {
      indexEntry = await existingFlight
    } else {
      const loadPromise = (async (): Promise<KerjanCachedIndex> => {
        const client = await createMcpClient()
        sessionClient = client
        const { schemas, callTool } = client
        const listSchema = schemas.get('list_tickets')
        const kindProp = listSchema?.properties?.kind
        const supportsKind = Boolean(kindProp && typeof kindProp === 'object' && schemaHasType(kindProp as RawRecord, 'string'))
        const projectArg = projectScope ? pickProjectArgFromSchema(listSchema, projectScope) : null
        const itemsByKey = new Map<string, KerjanIndexItem>()
        const missingKinds: string[] = []
        const missingErrors: string[] = []

        const ingestRaw = (rawList: RawRecord[]) => {
          for (const raw of rawList) {
            if (projectUpper && itemHasDeterminableProject(raw) && !itemMatchesProjectScope(raw, projectUpper)) {
              continue
            }
            const normalized = normalizeKerjanIndexItem(raw, urlCheck.url!, extraSecrets, members)
            if (normalized && !itemsByKey.has(normalized.key)) {
              itemsByKey.set(normalized.key, normalized)
            }
          }
        }

        if (supportsKind) {
          const enumVals =
            kindProp && typeof kindProp === 'object' && Array.isArray((kindProp as RawRecord).enum)
              ? ((kindProp as RawRecord).enum as unknown[]).filter((x): x is string => typeof x === 'string' && Boolean(x.trim()))
              : []
          const kindsToLoad = enumVals.length > 0
            ? KERJAN_SEARCH_KINDS.filter((k) => enumVals.includes(k))
            : [...KERJAN_SEARCH_KINDS]
          const effectiveKinds = kindsToLoad.length > 0 ? kindsToLoad : [...KERJAN_SEARCH_KINDS]
          for (const kind of effectiveKinds) {
            try {
              const args: Record<string, unknown> = { kind, ...(projectArg ?? {}) }
              const payload = await callTool('list_tickets', args)
              ingestRaw(extractKerjanList(payload))
            } catch (err) {
              missingKinds.push(kind)
              missingErrors.push(`${kind}: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err), extraSecrets)}`)
            }
          }
          if (missingKinds.length === effectiveKinds.length) {
            throw new Error(missingErrors[0] ?? 'Kerjan could not load ticket index.')
          }
        } else {
          const args: Record<string, unknown> = { ...(projectArg ?? {}) }
          const payload = await callTool('list_tickets', args)
          ingestRaw(extractKerjanList(payload))
        }

        const noticeParts: string[] = []
        if (missingKinds.length > 0) {
          noticeParts.push(`Partial results: could not load ${missingKinds.join(', ')} tickets.`)
        }
        if (projectScope) {
          noticeParts.push(`Limited to project scope: ${projectScope}.`)
        }
        noticeParts.push('Searches key and title only, not description or comments.')

        const built: KerjanCachedIndex = {
          bindingKey,
          at: now,
          items: Array.from(itemsByKey.values()),
          partialMissingKinds: missingKinds,
          notice: noticeParts.join(' ')
        }
        opts.kerjanIndex.setCached(built)
        return built
      })()
      indexEntry = await opts.kerjanIndex.trackInflight(bindingKey, loadPromise)
    }
  }

  // Exact key direct fetch if query looks like a Kerjan key and is missing from the index.
  const isKerjanExactKey = NATIVE_KEY_RE.test(query)
  const items = indexEntry.items.slice()
  let directLookupNotice: string | undefined
  if (isKerjanExactKey) {
    const wantedKey = canonicalTicketKey(query)
    const alreadyPresent = items.some((it) => it.key === wantedKey)
    if (!alreadyPresent) {
      try {
        const client = sessionClient ?? (await createMcpClient())
        const keyArgName = pickGetTicketKeyArgName(client.schemas.get('get_ticket'))
        if (keyArgName) {
          const payload = await client.callTool('get_ticket', { [keyArgName]: wantedKey })
          const rawObj =
            payload && typeof payload === 'object'
              ? (((payload as RawRecord).ticket && typeof (payload as RawRecord).ticket === 'object'
                  ? (payload as RawRecord).ticket
                  : payload) as RawRecord)
              : null
          if (rawObj) {
            const inScope = !projectUpper || !itemHasDeterminableProject(rawObj) || itemMatchesProjectScope(rawObj, projectUpper)
            if (inScope) {
              const normalized = normalizeKerjanIndexItem(rawObj, urlCheck.url, extraSecrets, members)
              if (normalized && !items.some((it) => it.key === normalized.key)) {
                items.unshift(normalized)
              }
            }
          }
        }
      } catch (err) {
        if (!isKerjanNotFoundError(err)) {
          const reason = sanitizeErrorMessage(err instanceof Error ? err.message : String(err), extraSecrets)
          directLookupNotice = `Direct lookup for ${wantedKey} failed: ${reason}`
        }
      }
    }
  }

  const rows: TicketSearchRow[] = []
  for (const it of items) {
    const bucket = mapTicketBucket({ provider: 'kerjan', state: it.status })
    const row: TicketSearchRow = {
      key: it.key,
      displayKey: displayKeyOf(it.key),
      title: it.title,
      state: it.status,
      statusBucket: bucket,
      tone: bucketTone(bucket),
      provider: 'kerjan',
      ...(it.kind ? { kind: it.kind } : {}),
      ...(it.assignee ? { assignee: it.assignee } : {}),
      ...(it.url ? { url: it.url } : {}),
      updatedAt: it.updatedAt
    }
    if (matchAndRankScore(row, query) !== null) {
      rows.push(row)
    }
  }

  const noticeParts = [indexEntry.notice, directLookupNotice].filter(Boolean)
  return {
    tickets: rows,
    source: {
      provider: 'kerjan',
      status: 'ok',
      ...(noticeParts.length > 0 ? { notice: noticeParts.join(' ') } : {}),
      totalCount: rows.length,
      truncated: indexEntry.partialMissingKinds.length > 0 || rows.length > SEARCH_MAX_RESULTS
    }
  }
}

async function searchJiraLive(
  opts: LiveTicketSearchOptions,
  query: string,
  now: number
): Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }> {
  if (!opts.settings.jiraEnabled) return { tickets: [], source: emptySource('jira', 'disabled') }
  const bindingErr = opts.bindingErrors.jira
  if (bindingErr) return { tickets: [], source: emptySource('jira', 'error', bindingErr) }
  const token = opts.secrets.jira?.trim() ?? ''
  const valid = validateJiraConfig(opts.settings, Boolean(token))
  if (!valid.ok) return { tickets: [], source: emptySource('jira', 'unconfigured', valid.reason) }
  const urlCheck = validateServiceUrl(opts.settings.jiraUrl, { httpsOnly: true, label: 'Jira URL' })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { tickets: [], source: emptySource('jira', 'unconfigured', urlCheck.error) }
  }
  if (!isAtlassianCloudUrl(urlCheck.url)) {
    return { tickets: [], source: emptySource('jira', 'unconfigured', JIRA_CLOUD_URL_ERROR) }
  }
  const rawProjectList = parseScopeList(opts.settings.jiraProjects).map((p) => p.toUpperCase()).filter((p) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(p))
  const projects = parseJiraProjects(opts.settings.jiraProjects)
  if (projects.length === 0) return { tickets: [], source: emptySource('jira', 'unconfigured', 'Jira project scope is not set.') }
  const projectSet = new Set(projects)

  const email = opts.settings.jiraEmail.trim()
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
  const extraSecrets = [token, auth]
  const jql = buildJiraSearchJql(query, projects)
  const fieldsList = ['summary', 'status', 'assignee', 'created', 'updated', 'project']

  const mapJiraIssue = (issue: RawRecord): TicketSearchRow | null => {
    const key = typeof issue.key === 'string' ? issue.key.trim() : ''
    if (!key) return null
    const fields = (issue.fields && typeof issue.fields === 'object' ? issue.fields : {}) as RawRecord
    const projObj = (fields.project && typeof fields.project === 'object' ? fields.project : {}) as RawRecord
    const projKey = pickString(projObj, ['key']).toUpperCase()
    if (projKey && !projectSet.has(projKey)) return null
    const statusObj = (fields.status && typeof fields.status === 'object' ? fields.status : {}) as RawRecord
    const catObj = (statusObj.statusCategory && typeof statusObj.statusCategory === 'object' ? statusObj.statusCategory : {}) as RawRecord
    const state = redactSecrets(pickString(statusObj, ['name']) || 'No status', extraSecrets)
    const statusCategory = pickString(catObj, ['key']) || undefined
    const statusBucket = mapTicketBucket({ provider: 'jira', state, statusCategory })
    const tone: BadgeTone = statusCategory === 'done' ? 'green' : statusCategory === 'indeterminate' ? 'blue' : 'gray'
    const assigneeObj = (fields.assignee && typeof fields.assignee === 'object' ? fields.assignee : {}) as RawRecord
    const assignee = sanitizePersonName(pickString(assigneeObj, ['displayName']), extraSecrets)
    const url = validateExternalLink(`${urlCheck.url}/browse/${encodeURIComponent(key)}`)
    const updatedAt = parseTimestamp(fields.updated) || parseTimestamp(fields.created) || now
    return {
      key: jiraTicketKey(key),
      displayKey: key.toUpperCase(),
      title: truncateText(redactSecrets(pickString(fields, ['summary']) || key, extraSecrets), 180),
      state,
      statusBucket,
      tone,
      provider: 'jira',
      ...(assignee ? { assignee } : {}),
      ...(url ? { url } : {}),
      updatedAt
    }
  }

  const keyLookups: string[] = []
  let bareProjectsCapped = false
  const exactKey = nativeKeyFromQuery(query, 'JIRA:')
  if (exactKey) {
    const prefix = exactKey.slice(0, exactKey.lastIndexOf('-')).toUpperCase()
    if (projectSet.has(prefix)) keyLookups.push(exactKey)
  } else if (isBareNumberQuery(query)) {
    for (const p of projects.slice(0, JIRA_MAX_PROJECTS)) {
      keyLookups.push(`${p}-${query}`)
    }
    if (rawProjectList.length > JIRA_MAX_PROJECTS) bareProjectsCapped = true
  }

  const textSearchPromise = safeFetchText(`${urlCheck.url}/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: auth },
    body: JSON.stringify({
      jql,
      maxResults: SEARCH_MAX_RESULTS,
      fields: fieldsList
    }),
    expectedOrigin: urlCheck.origin,
    timeoutMs: opts.timeoutMs ?? 12_000,
    extraSecrets,
    fetchImpl: opts.fetchImpl
  })

  const keyLookupPromises = keyLookups.map(async (issueKey): Promise<{ row: TicketSearchRow | null; error?: string }> => {
    try {
      const kRes = await safeFetchText(
        `${urlCheck.url}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${encodeURIComponent(fieldsList.join(','))}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json', Authorization: auth },
          expectedOrigin: urlCheck.origin!,
          timeoutMs: opts.timeoutMs ?? 12_000,
          extraSecrets,
          fetchImpl: opts.fetchImpl
        }
      )
      if (hasFailedLoginReason(kRes.headers)) {
        return { row: null, error: `${issueKey}: authentication failed` }
      }
      const parsedIssue = JSON.parse(kRes.text) as RawRecord
      if (!parsedIssue || typeof parsedIssue !== 'object') {
        return { row: null, error: `${issueKey}: invalid response` }
      }
      return { row: mapJiraIssue(parsedIssue) }
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 404) {
        return { row: null }
      }
      return { row: null, error: `${issueKey}: ${sanitizeErrorMessage(err instanceof Error ? err.message : String(err), extraSecrets)}` }
    }
  })

  const [res, ...keyResults] = await Promise.all([textSearchPromise, ...keyLookupPromises])
  if (hasFailedLoginReason(res.headers)) {
    return { tickets: [], source: emptySource('jira', 'error', 'Jira authentication failed. Check your email and classic unscoped API token.') }
  }
  const parsed = JSON.parse(res.text) as { issues?: RawRecord[]; isLast?: boolean; total?: number }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.issues)) {
    throw new Error('Jira: the response is not valid.')
  }
  const byKey = new Map<string, TicketSearchRow>()
  const lookupErrors: string[] = []
  for (const kr of keyResults) {
    if (kr.row && !byKey.has(kr.row.key)) byKey.set(kr.row.key, kr.row)
    if (kr.error) lookupErrors.push(kr.error)
  }
  for (const issue of parsed.issues) {
    const mapped = mapJiraIssue(issue)
    if (mapped && !byKey.has(mapped.key)) byKey.set(mapped.key, mapped)
  }
  const rows = Array.from(byKey.values())
  const truncated = parsed.isLast === false || (typeof parsed.total === 'number' && parsed.total > rows.length)
  const notices: string[] = [`Limited to project scope: ${projects.join(', ')}.`]
  if (bareProjectsCapped) {
    notices.push(`Direct key lookup checked the first ${JIRA_MAX_PROJECTS} of ${rawProjectList.length} configured projects.`)
  }
  if (lookupErrors.length > 0) {
    notices.push(`Some direct key lookups failed: ${lookupErrors.join('; ')}.`)
  }
  if (parsed.isLast === false) {
    notices.push('More results exist. Type more to narrow it down.')
  }
  return {
    tickets: rows,
    source: {
      provider: 'jira',
      status: 'ok',
      notice: notices.join(' '),
      ...(typeof parsed.total === 'number' ? { totalCount: parsed.total } : parsed.isLast === true ? { totalCount: rows.length } : {}),
      truncated
    }
  }
}

async function searchLinearLive(
  opts: LiveTicketSearchOptions,
  query: string,
  now: number
): Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }> {
  if (!opts.settings.linearEnabled) return { tickets: [], source: emptySource('linear', 'disabled') }
  const token = opts.secrets.linear?.trim() ?? ''
  const valid = validateLinearConfig(opts.settings, Boolean(token))
  if (!valid.ok) return { tickets: [], source: emptySource('linear', 'unconfigured', valid.reason) }
  const teams = parseLinearTeams(opts.settings.linearTeams)
  const extraSecrets = [token]
  const exactKey = nativeKeyFromQuery(query, 'LINEAR:')
  const term = exactKey ?? query

  const res = await safeFetchText(LINEAR_ENDPOINT, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: token },
    body: JSON.stringify({
      query: LINEAR_SEARCH_QUERY,
      variables: {
        term,
        filter: { team: { key: { in: teams } } },
        first: SEARCH_MAX_RESULTS
      }
    }),
    expectedOrigin: 'https://api.linear.app',
    timeoutMs: opts.timeoutMs ?? 12_000,
    extraSecrets,
    fetchImpl: opts.fetchImpl,
    returnErrorBody: true
  })
  if (res.status === 429) {
    throw new ProviderHttpError('Linear: request limit reached.', 429, parseRetryAfterMs(res.headers.get('retry-after')) ?? 60_000)
  }
  const parsed = JSON.parse(res.text) as {
    data?: { searchIssues?: { totalCount?: number; pageInfo?: { hasNextPage?: boolean }; nodes?: RawRecord[] } | null }
    errors?: Array<{ message?: string; extensions?: { code?: string } }>
  }
  if (parsed?.errors && parsed.errors.length > 0) {
    const rateLimited = parsed.errors.some(
      (e) => e.extensions?.code === 'RATELIMITED' || /rate limit|too many requests/i.test(String(e.message ?? ''))
    )
    const msg = redactSecrets(String(parsed.errors[0]?.message ?? 'Linear request failed.'), extraSecrets).slice(0, 180)
    if (rateLimited) throw new ProviderHttpError(`Linear: ${msg}`, 429)
    throw new Error(`Linear: ${msg}`)
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ProviderHttpError(`Linear: HTTP ${res.status}.`, res.status)
  }
  const conn = parsed?.data?.searchIssues
  if (!conn || !Array.isArray(conn.nodes)) {
    throw new Error('Linear: the response is not valid.')
  }
  const rows: TicketSearchRow[] = []
  for (const node of conn.nodes) {
    const identifier = pickString(node, ['identifier'])
    if (!identifier) continue
    const stateObj = (node.state && typeof node.state === 'object' ? node.state : {}) as RawRecord
    const state = redactSecrets(pickString(stateObj, ['name']) || 'No status', extraSecrets)
    const statusCategory = pickString(stateObj, ['type']) || undefined
    const statusBucket = mapTicketBucket({ provider: 'linear', state, statusCategory })
    const tone = linearStateTone(statusCategory)
    const assigneeObj = (node.assignee && typeof node.assignee === 'object' ? node.assignee : {}) as RawRecord
    const assignee = sanitizePersonName(pickString(assigneeObj, ['name']), extraSecrets)
    const url = validateExternalLink(pickString(node, ['url']))
    const updatedAt = parseTimestamp(node.updatedAt) || parseTimestamp(node.createdAt) || now
    rows.push({
      key: linearTicketKey(identifier),
      displayKey: identifier.toUpperCase(),
      title: truncateText(redactSecrets(pickString(node, ['title']) || identifier, extraSecrets), 180),
      state,
      statusBucket,
      tone,
      provider: 'linear',
      ...(assignee ? { assignee } : {}),
      ...(url ? { url } : {}),
      updatedAt
    })
  }
  const hasMore = Boolean(conn.pageInfo?.hasNextPage)
  const notices = [`Limited to team scope: ${teams.join(', ')}.`]
  if (hasMore) {
    notices.push('More results exist. Type more to narrow it down.')
  }
  return {
    tickets: rows,
    source: {
      provider: 'linear',
      status: 'ok',
      notice: notices.join(' '),
      // Linear's searchIssues totalCount is approximate; omit it so we never claim an exact "Showing X of N".
      truncated: hasMore
    }
  }
}

async function searchGitHubLive(
  opts: LiveTicketSearchOptions,
  query: string,
  now: number
): Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }> {
  if (!opts.settings.githubEnabled) return { tickets: [], source: emptySource('github', 'disabled') }
  const token = opts.secrets.github?.trim() ?? ''
  const valid = validateGitHubConfig(opts.settings, Boolean(token))
  if (!valid.ok) return { tickets: [], source: emptySource('github', 'unconfigured', valid.reason) }
  const extraSecrets = [token]
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`
  }
  const timeoutMs = opts.timeoutMs ?? 12_000
  const resolved = await resolveGitHubRepos({
    token,
    headers,
    scopeRaw: opts.settings.githubRepos,
    timeoutMs,
    fetchImpl: opts.fetchImpl,
    maxDiscoveryPages: 5,
    cache: opts.githubCache,
    now
  })
  const allowedRepos = resolved.repos.map((r) => r.fullName).filter(Boolean)
  if (allowedRepos.length === 0) {
    return { tickets: [], source: emptySource('github', 'ok', undefined, 'No GitHub repositories are in scope.') }
  }
  const allowedSet = new Set(allowedRepos.map((r) => r.toLowerCase()))
  const scopedRepos = allowedRepos.slice(0, GITHUB_MAX_REPO_QUALIFIERS)
  const scopeTruncated = allowedRepos.length > scopedRepos.length

  const ghMatch = GH_KEY_RE.exec(query)
  const rows: TicketSearchRow[] = []
  let totalCount: number | undefined
  let truncated = scopeTruncated

  if (ghMatch && allowedSet.has(ghMatch[1].toLowerCase())) {
    const repo = ghMatch[1]
    const issueNum = Number(ghMatch[2])
    const res = await safeFetchText(`${GITHUB_API}/repos/${repo}/issues/${issueNum}`, {
      method: 'GET',
      headers,
      expectedOrigin: GITHUB_API,
      timeoutMs,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const issue = JSON.parse(res.text) as RawRecord
    if (issue && typeof issue === 'object' && !issue.pull_request && typeof issue.number === 'number') {
      const state = pickString(issue, ['state']) || 'open'
      const statusBucket = mapTicketBucket({ provider: 'github', state })
      const assigneeObj = (issue.assignee && typeof issue.assignee === 'object' ? issue.assignee : {}) as RawRecord
      const assignee = sanitizePersonName(pickString(assigneeObj, ['login', 'name']), extraSecrets)
      const url = validateExternalLink(pickString(issue, ['html_url']))
      rows.push({
        key: githubTicketKey(repo, issue.number),
        displayKey: `${repo}#${issue.number}`,
        title: truncateText(redactSecrets(pickString(issue, ['title']) || `#${issue.number}`, extraSecrets), 180),
        state,
        statusBucket,
        tone: bucketTone(statusBucket),
        provider: 'github',
        repo,
        ...(assignee ? { assignee } : {}),
        ...(url ? { url } : {}),
        updatedAt: parseTimestamp(issue.updated_at) || parseTimestamp(issue.created_at) || now
      })
      totalCount = rows.length
    }
  } else {
    const q = buildGitHubSearchQuery(query, scopedRepos)
    const url = `${GITHUB_API}/search/issues?q=${encodeURIComponent(q)}&per_page=${SEARCH_MAX_RESULTS}&sort=updated&order=desc`
    let res
    try {
      res = await safeFetchText(url, {
        method: 'GET',
        headers,
        expectedOrigin: GITHUB_API,
        timeoutMs,
        extraSecrets,
        fetchImpl: opts.fetchImpl
      })
    } catch (err) {
      if (err instanceof ProviderHttpError && (err.status === 403 || err.status === 429)) {
        const isLimit = err.status === 429 || /rate limit/i.test(err.message)
        if (isLimit) {
          throw new ProviderHttpError('GitHub search rate limit reached. Wait a moment and retry.', 429)
        }
      }
      throw err
    }
    if (res.headers.get('x-ratelimit-remaining') === '0' && res.status >= 400) {
      throw new ProviderHttpError('GitHub search rate limit reached. Wait a moment and retry.', 429)
    }
    const parsed = JSON.parse(res.text) as { total_count?: number; incomplete_results?: boolean; items?: RawRecord[] }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
      throw new Error('GitHub: the search response is not valid.')
    }
    for (const item of parsed.items) {
      if (!item || typeof item !== 'object' || item.pull_request || typeof item.number !== 'number') continue
      const repoUrl = pickString(item, ['repository_url'])
      const repoMatch = /\/repos\/([^/]+\/[^/]+)$/.exec(repoUrl)
      const repo = repoMatch ? repoMatch[1] : ''
      if (!repo || !allowedSet.has(repo.toLowerCase())) continue
      const state = pickString(item, ['state']) || 'open'
      const statusBucket = mapTicketBucket({ provider: 'github', state })
      const assigneeObj = (item.assignee && typeof item.assignee === 'object' ? item.assignee : {}) as RawRecord
      const assignee = sanitizePersonName(pickString(assigneeObj, ['login', 'name']), extraSecrets)
      const htmlUrl = validateExternalLink(pickString(item, ['html_url']))
      rows.push({
        key: githubTicketKey(repo, item.number),
        displayKey: `${repo}#${item.number}`,
        title: truncateText(redactSecrets(pickString(item, ['title']) || `#${item.number}`, extraSecrets), 180),
        state,
        statusBucket,
        tone: bucketTone(statusBucket),
        provider: 'github',
        repo,
        ...(assignee ? { assignee } : {}),
        ...(htmlUrl ? { url: htmlUrl } : {}),
        updatedAt: parseTimestamp(item.updated_at) || parseTimestamp(item.created_at) || now
      })
    }
    totalCount = typeof parsed.total_count === 'number' ? parsed.total_count : rows.length
    truncated = Boolean(parsed.incomplete_results) || scopeTruncated || totalCount > rows.length
  }

  const notice = scopeTruncated
    ? `Searched the first ${scopedRepos.length} of ${allowedRepos.length} repositories in scope.`
    : `Limited to repositories: ${scopedRepos.join(', ')}.`

  return {
    tickets: rows,
    source: {
      provider: 'github',
      status: 'ok',
      notice,
      totalCount: totalCount ?? rows.length,
      truncated
    }
  }
}

export async function searchTicketsLive(opts: LiveTicketSearchOptions): Promise<TicketSearchResponse> {
  const now = opts.now ?? Date.now()
  const query = normalizeSearchQuery(opts.request.query)
  if (!shouldRunTicketSearch(query)) {
    return { query, mode: 'live', generatedAt: now, sources: [], tickets: [], totalCount: 0, truncated: false }
  }
  const extraSecrets = Object.values(opts.secrets).filter((s): s is string => Boolean(s))
  const run = async (
    provider: TicketSearchSourceId,
    fn: () => Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }>
  ): Promise<{ tickets: TicketSearchRow[]; source: TicketSearchSourceResult }> => {
    try {
      return await fn()
    } catch (err) {
      const message = sanitizeErrorMessage(err instanceof Error ? err.message : String(err), extraSecrets)
      return {
        tickets: [],
        source: emptySource(provider, isRateLimitedError(err) ? 'rate_limited' : 'error', message)
      }
    }
  }

  const results = await Promise.all([
    run('kerjan', () => searchKerjanLive(opts, query, now)),
    run('jira', () => searchJiraLive(opts, query, now)),
    run('linear', () => searchLinearLive(opts, query, now)),
    run('github', () => searchGitHubLive(opts, query, now))
  ])

  const sources = results.map((r) => r.source)
  const allTickets = results.flatMap((r) => r.tickets)
  const sumKnown = results.every((r) => r.source.status !== 'ok' || typeof r.source.totalCount === 'number')
    ? results.reduce((acc, r) => acc + (r.source.status === 'ok' ? (r.source.totalCount ?? 0) : 0), 0)
    : undefined

  return rankAndBoundTickets(allTickets, query, sources, 'live', now, sumKnown)
}
