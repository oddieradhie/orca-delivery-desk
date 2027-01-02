import { createHash } from 'node:crypto'
import type {
  BadgeTone,
  DeliverySettings,
  ProviderId,
  WorkSourceId,
  WorkSourceResult,
  WorkSprint,
  WorkTicketRow,
  WorkViewKind,
  WorkViewRequest,
  WorkViewResponse
} from '../protocol'
import { WORK_SOURCE_IDS } from '../protocol'
import { githubTicketKey, jiraTicketKey, linearTicketKey } from './keys'
import { redactSecrets, sanitizeErrorMessage, sanitizePersonName, truncateText, validateExternalLink, validateServiceUrl } from './security'
import { PANEL_MAX_OBJECTS, PANEL_RESULT_MAX_BYTES, countJsonObjects, measureJsonBytes } from './store'
import { bucketTone, mapTicketBucket } from './ticketStatus'
import { ProviderHttpError, safeFetchText } from '../providers/http'
import { parseGitHubRepos, validateGitHubConfig } from '../providers/github'
import { isAtlassianCloudUrl, parseJiraProjects, validateJiraConfig } from '../providers/jira'
import { parseLinearTeams, validateLinearConfig } from '../providers/linear'
import { parseMcpResponseBody, validateKerjanConfig, type KerjanAssigneeCache } from '../providers/kerjan'

export const WORK_VIEW_CACHE_TTL_MS = 60_000
export const WORK_VIEW_MAX_ROWS = 400
const JIRA_SPRINT_SCHEMA = 'com.pyxis.greenhopper.jira:gh-sprint'
const LINEAR_ENDPOINT = 'https://api.linear.app/graphql'
const GITHUB_API = 'https://api.github.com'

interface CacheEntry {
  at: number
  value: WorkViewSourceData
}

interface WorkViewSourceData {
  result: WorkSourceResult
  // Raw unfiltered ticket rows for client toggle / progress calculation
  allTickets: WorkTicketRow[]
}

function hashKey(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

export class WorkViewCache {
  private readonly ttlMs: number
  private entries = new Map<string, { provider: WorkSourceId; entry: CacheEntry }>()
  private jiraSprintField = new Map<string, string>()
  private kerjanTasks = new Map<string, { at: number; rows: WorkTicketRow[] }>()

  constructor(ttlMs = WORK_VIEW_CACHE_TTL_MS) {
    this.ttlMs = ttlMs
  }

  get(provider: WorkSourceId, key: string, now = Date.now()): WorkViewSourceData | null {
    const rec = this.entries.get(key)
    if (!rec) return null
    if (now - rec.entry.at >= this.ttlMs) {
      this.entries.delete(key)
      return null
    }
    return rec.entry.value
  }

  set(provider: WorkSourceId, key: string, value: WorkViewSourceData, now = Date.now()): void {
    this.entries.set(key, { provider, entry: { at: now, value } })
  }

  getJiraSprintField(bindingKey: string): string | null {
    return this.jiraSprintField.get(bindingKey) ?? null
  }

  setJiraSprintField(bindingKey: string, fieldId: string): void {
    this.jiraSprintField.set(bindingKey, fieldId)
  }

  getKerjanTasks(bindingKey: string, now = Date.now()): WorkTicketRow[] | null {
    const rec = this.kerjanTasks.get(bindingKey)
    if (!rec) return null
    if (now - rec.at >= this.ttlMs) {
      this.kerjanTasks.delete(bindingKey)
      return null
    }
    return rec.rows
  }

  setKerjanTasks(bindingKey: string, rows: WorkTicketRow[], now = Date.now()): void {
    this.kerjanTasks.set(bindingKey, { at: now, rows })
  }

  clearProvider(provider: ProviderId): void {
    for (const [k, v] of Array.from(this.entries.entries())) {
      if (v.provider === provider) this.entries.delete(k)
    }
    if (provider === 'jira') this.jiraSprintField.clear()
    if (provider === 'kerjan') this.kerjanTasks.clear()
  }

  clearAll(): void {
    this.entries.clear()
    this.jiraSprintField.clear()
    this.kerjanTasks.clear()
  }
}

export function pickDefaultSprint(
  sprints: readonly WorkSprint[],
  tickets: readonly WorkTicketRow[]
): WorkSprint | undefined {
  if (sprints.length === 0) return undefined
  const active = sprints.filter((s) => s.state === 'active')
  const pool = active.length > 0 ? active : sprints

  const myOpenBySprint = new Map<string, number>()
  const myDoneBySprint = new Map<string, number>()
  for (const t of tickets) {
    if (!t.sprintId || !t.assignedToMe) continue
    if (t.statusBucket !== 'done') {
      myOpenBySprint.set(t.sprintId, (myOpenBySprint.get(t.sprintId) ?? 0) + 1)
    } else {
      myDoneBySprint.set(t.sprintId, (myDoneBySprint.get(t.sprintId) ?? 0) + 1)
    }
  }

  const parseDate = (d: string | undefined): number => {
    if (!d) return 0
    const ms = Date.parse(d)
    return Number.isFinite(ms) ? ms : 0
  }
  const numericId = (id: string): number => {
    const m = /(\d+)$/.exec(id)
    return m ? Number(m[1]) : 0
  }

  return pool
    .slice()
    .sort((a, b) => {
      const openDiff = (myOpenBySprint.get(b.id) ?? 0) - (myOpenBySprint.get(a.id) ?? 0)
      if (openDiff !== 0) return openDiff
      const doneDiff = (myDoneBySprint.get(b.id) ?? 0) - (myDoneBySprint.get(a.id) ?? 0)
      if (doneDiff !== 0) return doneDiff
      const startDiff = parseDate(b.startDate) - parseDate(a.startDate)
      if (startDiff !== 0) return startDiff
      const endDiff = parseDate(b.endDate) - parseDate(a.endDate)
      if (endDiff !== 0) return endDiff
      return numericId(b.id) - numericId(a.id)
    })[0]
}

const WORK_BUCKET_ORDER: Record<WorkTicketRow['statusBucket'], number> = {
  in_progress: 0,
  review: 1,
  todo: 2,
  other: 3,
  done: 4
}

function sortTicketsOpenFirst(tickets: readonly WorkTicketRow[]): WorkTicketRow[] {
  const rank = (t: WorkTicketRow): number => {
    if (t.statusBucket === 'done') return 2
    if (t.assignedToMe === true) return 0
    return 1
  }
  return tickets.slice().sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    if (ra !== rb) return ra - rb
    if (ra !== 2) {
      const ba = WORK_BUCKET_ORDER[a.statusBucket] ?? 3
      const bb = WORK_BUCKET_ORDER[b.statusBucket] ?? 3
      if (ba !== bb) return ba - bb
    }
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    return a.key.localeCompare(b.key)
  })
}

function isKerjanTaskRow(t: WorkTicketRow): boolean {
  const k = (t.kind ?? '').toLowerCase()
  if (k === 'story' || k === 'epic') return false
  return true
}

function dedupeWorkRows(rows: readonly WorkTicketRow[]): WorkTicketRow[] {
  const map = new Map<string, WorkTicketRow>()
  for (const r of rows) {
    const prev = map.get(r.key)
    if (!prev) {
      map.set(r.key, r)
    } else if (prev.assignedToMe === undefined && r.assignedToMe !== undefined) {
      map.set(r.key, { ...prev, ...r })
    }
  }
  return Array.from(map.values())
}

export function boundWorkViewResponse(
  base: Omit<WorkViewResponse, 'tickets' | 'totalCount' | 'truncated' | 'truncationNotice'>,
  allTickets: readonly WorkTicketRow[],
  maxRows = WORK_VIEW_MAX_ROWS,
  maxBytes = PANEL_RESULT_MAX_BYTES,
  maxObjects = PANEL_MAX_OBJECTS
): WorkViewResponse {
  const ordered = sortTicketsOpenFirst(allTickets)
  const totalCount = ordered.length
  const totalByProvider = new Map<WorkSourceId, number>()
  for (const t of ordered) {
    totalByProvider.set(t.provider, (totalByProvider.get(t.provider) ?? 0) + 1)
  }

  const buildResponse = (tickets: WorkTicketRow[]): WorkViewResponse => {
    const keptByProvider = new Map<WorkSourceId, number>()
    for (const t of tickets) {
      keptByProvider.set(t.provider, (keptByProvider.get(t.provider) ?? 0) + 1)
    }
    const sources: WorkSourceResult[] = base.sources.map((s) => {
      const provTotal = Math.max(s.totalCount, totalByProvider.get(s.provider) ?? 0)
      const provKept = keptByProvider.get(s.provider) ?? 0
      return {
        ...s,
        // Keep rows and sprints once at the top level to stay within Orca result limits.
        sprints: [],
        tickets: [],
        totalCount: provTotal,
        truncated: s.truncated || provTotal > provKept
      }
    })
    const truncated = totalCount > tickets.length
    const anySourceTruncated = sources.some((s) => s.truncated)
    const truncationNotice = truncated
      ? anySourceTruncated
        ? `Showing ${tickets.length} tickets (open tickets first). Some sources reached their fetch limit; more may exist.`
        : `Showing ${tickets.length} of ${totalCount} tickets (open tickets first).`
      : anySourceTruncated
        ? 'Some sources reached their fetch limit; more tickets may exist.'
        : undefined
    return {
      ...base,
      sources,
      tickets,
      totalCount,
      truncated: truncated || anySourceTruncated,
      ...(truncationNotice ? { truncationNotice } : {})
    }
  }

  let cap = Math.min(totalCount, Math.max(0, maxRows))
  let res = buildResponse(ordered.slice(0, cap))

  while (cap > 1 && (measureJsonBytes(res) > maxBytes || countJsonObjects(res, maxObjects + 1) > maxObjects)) {
    cap = Math.max(1, Math.floor(cap * 0.7))
    res = buildResponse(ordered.slice(0, cap))
  }
  if (cap === 1 && (measureJsonBytes(res) > maxBytes || countJsonObjects(res, maxObjects + 1) > maxObjects)) {
    res = buildResponse([])
  }
  return res
}

function isRateLimitedError(err: unknown): boolean {
  if (err instanceof ProviderHttpError && err.status === 429) return true
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /rate limit|429/i.test(msg)
}

function sourceCacheKey(
  mode: 'live' | 'demo',
  provider: WorkSourceId,
  settings: DeliverySettings,
  token: string | null,
  view: WorkViewKind,
  sprintId: string | undefined,
  assignedToMe: boolean
): string {
  const url =
    provider === 'kerjan'
      ? settings.kerjanUrl
      : provider === 'jira'
        ? settings.jiraUrl
        : provider === 'linear'
          ? LINEAR_ENDPOINT
          : GITHUB_API
  const scope =
    provider === 'kerjan'
      ? settings.kerjanProject
      : provider === 'jira'
        ? `${settings.jiraEmail}|${settings.jiraProjects}`
        : provider === 'linear'
          ? settings.linearTeams
          : settings.githubRepos
  const fp = token ? hashKey(token) : 'none'
  return [mode, provider, url.trim(), fp, scope.trim(), view, sprintId ?? '', assignedToMe ? 'me' : 'all'].join('|')
}

function parseTs(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e12 ? raw : raw * 1000
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw)
    if (Number.isFinite(ms)) return ms
  }
  return fallback
}

function sprintState(raw: unknown): WorkSprint['state'] {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'active' || s === 'open' || s === 'started') return 'active'
  if (s === 'future' || s === 'planned' || s === 'upcoming') return 'future'
  if (s === 'closed' || s === 'completed' || s === 'done') return 'closed'
  return 'unknown'
}

export function demoWorkRows(now: number): WorkTicketRow[] {
  const MIN = 60_000
  const DAY = 24 * 60 * MIN
  return [
    { key: 'DEMO-101', title: 'Export transaction summary to CSV', state: 'in_progress', statusBucket: 'in_progress', provider: 'kerjan', tone: 'blue', url: 'https://kerjan.example.invalid/tickets/DEMO-101', assignee: 'Alex Rivera', creator: 'Sarah Chen', sprintId: 'kerjan:12', updatedAt: now - 2 * MIN, assignedToMe: true },
    { key: 'DEMO-102', title: 'Filter date range on the summary', state: 'In review', statusBucket: 'review', provider: 'kerjan', tone: 'amber', url: 'https://kerjan.example.invalid/tickets/DEMO-102', assignee: 'Alex Rivera', creator: 'Adam Brooks', sprintId: 'kerjan:12', updatedAt: now - 14 * MIN, assignedToMe: true },
    { key: 'DEMO-103', title: 'Validate contact import file format', state: 'Done', statusBucket: 'done', provider: 'kerjan', tone: 'green', url: 'https://kerjan.example.invalid/tickets/DEMO-103', assignee: 'Alex Rivera', creator: 'Dana Kim', sprintId: 'kerjan:12', updatedAt: now - 31 * MIN, assignedToMe: true },
    { key: 'DEMO-104', title: 'Search the list by label', state: 'not_started', statusBucket: 'todo', provider: 'kerjan', tone: 'gray', url: 'https://kerjan.example.invalid/tickets/DEMO-104', assignee: 'Alex Rivera', creator: 'Adam Brooks', sprintId: 'kerjan:13', updatedAt: now - 48 * MIN, assignedToMe: true },
    { key: 'DEMO-105', title: 'Audit webhook signature header', state: 'Blocked', statusBucket: 'other', provider: 'kerjan', tone: 'red', url: 'https://kerjan.example.invalid/tickets/DEMO-105', assignee: 'Taylor Lin', creator: 'Sarah Chen', sprintId: 'kerjan:12', updatedAt: now - 90 * MIN, assignedToMe: false },
    { key: 'DEMO-106', title: 'Archive old export logs', state: 'Backlog', statusBucket: 'todo', provider: 'kerjan', tone: 'gray', url: 'https://kerjan.example.invalid/tickets/DEMO-106', assignee: 'Taylor Lin', creator: 'Dana Kim', updatedAt: now - 2 * DAY, assignedToMe: false },
    { key: 'JIRA:SYN-7', title: 'Validate phone number on the contact form', state: 'In review', statusBucket: 'review', provider: 'jira', tone: 'amber', url: 'https://jira.example.invalid/browse/SYN-7', assignee: 'Alex Rivera', creator: 'Rachel Park', sprintId: 'kerjan:12', updatedAt: now - 9 * MIN, assignedToMe: true },
    { key: 'JIRA:SYN-12', title: 'Add retry hint for timeout errors', state: 'To do', statusBucket: 'todo', provider: 'jira', tone: 'gray', url: 'https://jira.example.invalid/browse/SYN-12', assignee: 'Taylor Lin', creator: 'Rachel Park', updatedAt: now - 1 * DAY, assignedToMe: false },
    { key: 'LINEAR:ENG-42', title: 'Migrate the notification queue', state: 'In progress', statusBucket: 'in_progress', provider: 'linear', tone: 'blue', url: 'https://linear.example.invalid/issue/ENG-42', assignee: 'Alex Rivera', creator: 'Dan Patel', sprintId: 'linear:cycle-48', updatedAt: now - 14 * MIN, assignedToMe: true },
    { key: 'LINEAR:ENG-49', title: 'Document dead-letter replay steps', state: 'Backlog', statusBucket: 'todo', provider: 'linear', tone: 'gray', url: 'https://linear.example.invalid/issue/ENG-49', assignee: 'Alex Rivera', creator: 'Dan Patel', updatedAt: now - 3 * DAY, assignedToMe: true },
    { key: 'GH:example/synthetic-service#18', title: 'Upload file size limit', state: 'Open', statusBucket: 'todo', provider: 'github', tone: 'gray', url: 'https://github.example.invalid/example/synthetic-service/issues/18', assignee: 'Alex Rivera', creator: 'octo-reporter', updatedAt: now - 20 * MIN, assignedToMe: true }
  ]
}

// Demo row for a key, used as the source of names in the demo ticket detail.
export function demoWorkRowByKey(key: string, now = Date.now()): WorkTicketRow | undefined {
  return demoWorkRows(now).find((t) => t.key === key)
}

export function createDemoWorkView(input: WorkViewRequest, now = Date.now()): WorkViewResponse {
  const view = input.view
  const source = input.source ?? 'all'
  const assignedToMe = input.assignedToMe ?? (view !== 'backlog')
  const MIN = 60_000
  const DAY = 24 * 60 * MIN

  const sprints: WorkSprint[] = [
    {
      id: 'kerjan:12',
      name: 'Sprint 12 · Reporting',
      state: 'active',
      startDate: new Date(now - 5 * DAY).toISOString().slice(0, 10),
      endDate: new Date(now + 9 * DAY).toISOString().slice(0, 10),
      goal: 'Ship CSV export improvements and phone validation.'
    },
    {
      id: 'kerjan:13',
      name: 'Sprint 13 · Platform',
      state: 'active',
      startDate: new Date(now - 2 * DAY).toISOString().slice(0, 10),
      endDate: new Date(now + 12 * DAY).toISOString().slice(0, 10),
      goal: 'Stabilize queue retries.'
    },
    {
      id: 'linear:cycle-48',
      name: 'Cycle 48 · Queue',
      state: 'active',
      startDate: new Date(now - 4 * DAY).toISOString().slice(0, 10),
      endDate: new Date(now + 10 * DAY).toISOString().slice(0, 10),
      goal: 'Finish notification queue migration.',
      team: 'ENG'
    },
    {
      id: 'kerjan:14',
      name: 'Sprint 14 · Upcoming',
      state: 'future',
      startDate: new Date(now + 10 * DAY).toISOString().slice(0, 10),
      endDate: new Date(now + 24 * DAY).toISOString().slice(0, 10)
    }
  ]

  const allTickets = demoWorkRows(now)

  const activeProviders: WorkSourceId[] = source === 'all' ? [...WORK_SOURCE_IDS] : [source]
  const applicableSprints =
    source === 'all'
      ? sprints
      : source === 'github'
        ? []
        : sprints.filter((s) => s.id.startsWith(`${source}:`) || (source === 'jira' && s.id === 'kerjan:12'))

  let selectedSprintId: string | undefined
  let sprintProgress: { done: number; total: number } | undefined
  let scopedTickets = allTickets.filter((t) => activeProviders.includes(t.provider))

  if (view === 'sprint') {
    const requested = input.sprintId
    const matched = requested ? applicableSprints.find((s) => s.id === requested) : undefined
    const chosen = matched ?? pickDefaultSprint(applicableSprints, scopedTickets)
    selectedSprintId = chosen?.id
    const fullSprint = selectedSprintId ? scopedTickets.filter((t) => t.sprintId === selectedSprintId) : []
    sprintProgress = {
      done: fullSprint.filter((t) => t.statusBucket === 'done').length,
      total: fullSprint.length
    }
    scopedTickets = assignedToMe ? fullSprint.filter((t) => t.assignedToMe) : fullSprint
  } else if (view === 'backlog') {
    scopedTickets = scopedTickets.filter((t) => t.provider !== 'github' && !t.sprintId && t.statusBucket !== 'done')
    if (assignedToMe) scopedTickets = scopedTickets.filter((t) => t.assignedToMe)
  } else {
    if (input.sprintId) scopedTickets = scopedTickets.filter((t) => t.sprintId === input.sprintId)
    if (assignedToMe) scopedTickets = scopedTickets.filter((t) => t.assignedToMe)
  }

  const sources: WorkSourceResult[] = activeProviders.map((p) => {
    if (p === 'github' && (view === 'sprint' || view === 'backlog')) {
      return {
        provider: 'github',
        status: 'unsupported',
        message: 'GitHub Issues appear in Inbox and Board only (no sprints or backlog).',
        sprints: [],
        tickets: [],
        totalCount: 0,
        truncated: false
      }
    }
    const mine = scopedTickets.filter((t) => t.provider === p)
    return {
      provider: p,
      status: 'ok',
      sprints: p === 'github' ? [] : applicableSprints,
      ...(selectedSprintId ? { selectedSprintId } : {}),
      ...(sprintProgress ? { sprintProgress } : {}),
      tickets: mine,
      totalCount: mine.length,
      truncated: false
    }
  })

  return boundWorkViewResponse(
    {
      view,
      source,
      assignedToMe,
      generatedAt: now,
      sources,
      sprints: applicableSprints,
      ...(selectedSprintId ? { selectedSprintId } : {}),
      ...(sprintProgress ? { sprintProgress } : {})
    },
    scopedTickets
  )
}

export interface LiveWorkViewOptions {
  request: WorkViewRequest
  settings: DeliverySettings
  secrets: Record<ProviderId, string | null>
  bindingErrors: Partial<Record<ProviderId, string>>
  cache: WorkViewCache
  kerjanAssigneeCache?: KerjanAssigneeCache
  fetchImpl?: typeof fetch
  now?: number
}

function emptySourceResult(
  provider: WorkSourceId,
  status: WorkSourceResult['status'],
  message?: string
): WorkSourceResult {
  return {
    provider,
    status,
    ...(message ? { message } : {}),
    sprints: [],
    tickets: [],
    totalCount: 0,
    truncated: false
  }
}

async function fetchKerjanWorkView(
  opts: LiveWorkViewOptions,
  view: WorkViewKind,
  sprintId: string | undefined,
  assignedToMe: boolean
): Promise<WorkViewSourceData> {
  const token = opts.secrets.kerjan?.trim() ?? ''
  const urlCheck = validateServiceUrl(opts.settings.kerjanUrl, {
    allowLocalHttp: opts.settings.allowLocalHttp,
    allowPrivateHttp: opts.settings.allowPrivateHttp,
    label: 'Kerjan MCP URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { result: emptySourceResult('kerjan', 'unconfigured', urlCheck.error ?? 'Kerjan URL is not valid.'), allTickets: [] }
  }
  const extraSecrets = [token]
  let rpcId = 1
  let sessionId: string | null = null
  const sendRpc = async (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = rpcId++
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': '2025-03-26'
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    const res = await safeFetchText(urlCheck.url!, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      expectedOrigin: urlCheck.origin!,
      timeoutMs: 12_000,
      maxBytes: 4 * 1024 * 1024,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) sessionId = sid
    if (res.truncated) throw new Error('Kerjan response exceeded the safe size limit.')
    return parseMcpResponseBody(res.text, res.headers.get('content-type'), id) as Record<string, unknown>
  }
  const unwrap = (rpc: Record<string, unknown>): unknown => {
    if (rpc.error && typeof rpc.error === 'object') {
      throw new Error(String((rpc.error as Record<string, unknown>).message ?? 'MCP error'))
    }
    const result = (rpc.result ?? rpc) as Record<string, unknown>
    if (result.isError === true) throw new Error('Kerjan tool returned an error.')
    if (result.structuredContent !== undefined) return result.structuredContent
    if (Array.isArray(result.content)) {
      const txt = result.content
        .map((c) => (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string' ? (c as Record<string, unknown>).text : ''))
        .join('\n')
        .trim()
      if (txt) return JSON.parse(txt)
    }
    return result
  }

  await sendRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'delivery-desk', version: '0.3.10' } })
  const toolsList = unwrap(await sendRpc('tools/list')) as { tools?: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown> } }> }
  const toolMap = new Map<string, Record<string, unknown>>()
  for (const t of Array.isArray(toolsList?.tools) ? toolsList.tools : []) {
    if (t?.name) toolMap.set(t.name, t.inputSchema?.properties ?? {})
  }
  const listProps = toolMap.get('list_tickets') ?? {}

  let myId: number | null = opts.kerjanAssigneeCache?.get(urlCheck.url, token) ?? null
  if (myId === null && toolMap.has('whoami')) {
    const me = unwrap(await sendRpc('tools/call', { name: 'whoami', arguments: {} })) as { id?: unknown }
    if (typeof me?.id === 'number' && Number.isSafeInteger(me.id) && me.id > 0) {
      myId = me.id
      opts.kerjanAssigneeCache?.set(urlCheck.url, token, myId)
    } else {
      throw new Error('Kerjan whoami returned no valid numeric id.')
    }
  }

  let memberMap: Map<number, string> = opts.kerjanAssigneeCache?.getMembers(urlCheck.url, token) ?? new Map()
  if (memberMap.size === 0 && toolMap.has('list_members')) {
    try {
      const rawMembers = unwrap(await sendRpc('tools/call', { name: 'list_members', arguments: {} })) as unknown
      const mList = Array.isArray(rawMembers)
        ? rawMembers
        : rawMembers && typeof rawMembers === 'object' && Array.isArray((rawMembers as { members?: unknown }).members)
          ? (rawMembers as { members: unknown[] }).members
          : []
      const next = new Map<number, string>()
      for (const m of mList) {
        if (!m || typeof m !== 'object') continue
        const rec = m as { id?: unknown; name?: unknown }
        const n = sanitizePersonName(rec.name, extraSecrets)
        if (typeof rec.id === 'number' && n) next.set(rec.id, n)
      }
      memberMap = next
      opts.kerjanAssigneeCache?.setMembers(urlCheck.url, token, next)
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 401) throw err
    }
  }

  let sprints: WorkSprint[] = []
  if (toolMap.has('list_sprints')) {
    const rawSprints = unwrap(await sendRpc('tools/call', { name: 'list_sprints', arguments: {} })) as unknown
    const sList = Array.isArray(rawSprints)
      ? rawSprints
      : rawSprints && typeof rawSprints === 'object' && Array.isArray((rawSprints as { sprints?: unknown }).sprints)
        ? (rawSprints as { sprints: unknown[] }).sprints
        : []
    sprints = sList
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && (s as Record<string, unknown>).id !== undefined))
      .map((s) => ({
        id: `kerjan:${String(s.id)}`,
        name: String(s.name ?? `Sprint ${String(s.id)}`),
        state: sprintState(s.state),
        ...(typeof s.start_date === 'string' && s.start_date ? { startDate: s.start_date } : {}),
        ...(typeof s.end_date === 'string' && s.end_date ? { endDate: s.end_date } : {}),
        ...(typeof s.goal === 'string' && s.goal ? { goal: truncateText(redactSecrets(s.goal, extraSecrets), 240) } : {})
      }))
  }

  const normalizeRaw = (raw: unknown): WorkTicketRow[] => {
    const arr = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object'
        ? ((['tickets', 'items', 'data', 'results'] as const).map((k) => (raw as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] ?? [])
        : []
    const now = opts.now ?? Date.now()
    const out: WorkTicketRow[] = []
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      if (r.canceled_at) continue
      const key = String(r.key ?? r.ticket_key ?? r.id ?? '').trim().toUpperCase()
      if (!key) continue
      const state = String(r.status ?? r.state ?? 'Open').trim() || 'Open'
      const bucket = mapTicketBucket({ provider: 'kerjan', state })
      const aId = typeof r.assignee_id === 'number' ? r.assignee_id : null
      const cId = typeof r.created_by === 'number' ? r.created_by : null
      const assignee = sanitizePersonName(r.assignee_name ?? (aId !== null ? memberMap.get(aId) : undefined), extraSecrets)
      const creator = sanitizePersonName(r.creator_name ?? (cId !== null ? memberMap.get(cId) : undefined), extraSecrets)
      const sId = r.sprint_id !== undefined && r.sprint_id !== null ? `kerjan:${String(r.sprint_id)}` : undefined
      const kind = typeof r.kind === 'string' && r.kind.trim() ? r.kind.trim().toLowerCase() : undefined
      const storyKey = typeof r.story_key === 'string' && r.story_key.trim() ? r.story_key.trim().toUpperCase() : undefined
      out.push({
        key,
        title: truncateText(redactSecrets(String(r.title ?? r.summary ?? key), extraSecrets), 180),
        state,
        statusBucket: bucket,
        provider: 'kerjan',
        tone: bucketTone(bucket) as BadgeTone,
        ...(typeof r.url === 'string' ? { url: validateExternalLink(r.url) } : {}),
        ...(assignee ? { assignee } : {}),
        ...(creator ? { creator } : {}),
        ...(sId ? { sprintId: sId } : {}),
        ...(kind ? { kind } : {}),
        ...(storyKey ? { storyKey } : {}),
        updatedAt: parseTs(r.updated_at ?? r.updatedAt, now),
        ...(myId !== null && aId !== null ? { assignedToMe: aId === myId } : {})
      })
    }
    return out
  }

  const nowTs = opts.now ?? Date.now()
  const taskCacheKey = `${urlCheck.url}|${hashKey(token)}|${opts.settings.kerjanProject.trim()}`
  const loadAllTasks = async (): Promise<WorkTicketRow[]> => {
    if (!opts.request.force) {
      const cached = opts.cache.getKerjanTasks(taskCacheKey, nowTs)
      if (cached) return cached
    }
    const args: Record<string, unknown> = 'kind' in listProps ? { kind: 'task' } : {}
    const raw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: args }))
    const rows = dedupeWorkRows(normalizeRaw(raw)).filter(isKerjanTaskRow)
    opts.cache.setKerjanTasks(taskCacheKey, rows, nowTs)
    return rows
  }

  const loadSprintStories = async (sid: string): Promise<WorkTicketRow[]> => {
    if (!('sprint_id' in listProps)) return []
    const numeric = sid.replace(/^kerjan:/, '')
    const args: Record<string, unknown> = {
      sprint_id: /^\d+$/.test(numeric) ? Number(numeric) : numeric
    }
    const raw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: args }))
    return dedupeWorkRows(normalizeRaw(raw)).filter((t) => !t.sprintId || t.sprintId === sid)
  }

  const listArgs: Record<string, unknown> = {}
  const noticeParts: string[] = []
  let selectedSprintId: string | undefined

  if (view === 'backlog') {
    if (assignedToMe && myId !== null) {
      // Real Kerjan backlog stories have no assignee; show my open un-sprinted tasks instead.
      const myArgs: Record<string, unknown> = 'assignee_id' in listProps ? { assignee_id: myId } : {}
      const raw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: myArgs }))
      const tickets = dedupeWorkRows(normalizeRaw(raw)).filter(
        (t) => isKerjanTaskRow(t) && !t.sprintId && t.statusBucket !== 'done' && t.assignedToMe === true
      )
      return {
        result: { provider: 'kerjan', status: 'ok', sprints, tickets, totalCount: tickets.length, truncated: false },
        allTickets: tickets
      }
    }
    if ('backlog' in listProps) listArgs.backlog = true
    if ('kind' in listProps) listArgs.kind = 'story'
    const raw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: listArgs }))
    const tickets = dedupeWorkRows(normalizeRaw(raw)).filter((t) => !t.sprintId && t.statusBucket !== 'done')
    return {
      result: { provider: 'kerjan', status: 'ok', sprints, tickets, totalCount: tickets.length, truncated: false },
      allTickets: tickets
    }
  }

  const kerjanSprintId = sprintId?.startsWith('kerjan:') ? sprintId : undefined
  if (view === 'sprint' || (view === 'board' && kerjanSprintId)) {
    const allTasks = await loadAllTasks()
    let chosen: WorkSprint | undefined
    if (kerjanSprintId && sprints.some((s) => s.id === kerjanSprintId)) {
      chosen = sprints.find((s) => s.id === kerjanSprintId)
    } else {
      if (view === 'board' && kerjanSprintId) {
        noticeParts.push('Selected sprint is no longer available; showing the default sprint.')
      }
      const forDefault = myId !== null ? allTasks.filter((t) => t.assignedToMe === true) : allTasks
      chosen = pickDefaultSprint(sprints, forDefault)
    }
    selectedSprintId = chosen?.id
    const sprintTasks = selectedSprintId ? allTasks.filter((t) => t.sprintId === selectedSprintId && isKerjanTaskRow(t)) : []
    // Progress always counts the sprint's non-canceled tasks regardless of the Assigned to me toggle.
    const progress = selectedSprintId
      ? { done: sprintTasks.filter((t) => t.statusBucket === 'done').length, total: sprintTasks.length }
      : undefined

    let tickets: WorkTicketRow[]
    if (assignedToMe && myId !== null) {
      let mine: WorkTicketRow[]
      if ('assignee_id' in listProps) {
        const myRaw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: { assignee_id: myId } }))
        mine = dedupeWorkRows(normalizeRaw(myRaw))
      } else {
        mine = allTasks.filter((t) => t.assignedToMe === true)
      }
      tickets = selectedSprintId
        ? mine.filter((t) => t.sprintId === selectedSprintId && t.assignedToMe === true)
        : mine.filter((t) => t.assignedToMe === true)
    } else {
      const stories = selectedSprintId ? await loadSprintStories(selectedSprintId) : []
      // Combine stories + tasks and dedupe so servers that include tasks under sprint_id never duplicate rows.
      tickets = dedupeWorkRows([...stories, ...sprintTasks])
    }
    if (assignedToMe && myId === null) {
      noticeParts.push('Could not determine your Kerjan user ID; showing all sprint tickets.')
    }
    return {
      result: {
        provider: 'kerjan',
        status: 'ok',
        ...(noticeParts.length ? { notice: noticeParts.join(' ') } : {}),
        sprints,
        ...(selectedSprintId ? { selectedSprintId } : {}),
        ...(progress ? { sprintProgress: progress } : {}),
        tickets,
        totalCount: tickets.length,
        truncated: false
      },
      allTickets: sprintTasks
    }
  }

  // Board view (all sprints)
  if (assignedToMe && myId !== null && 'assignee_id' in listProps) {
    const raw = unwrap(await sendRpc('tools/call', { name: 'list_tickets', arguments: { assignee_id: myId } }))
    const tickets = dedupeWorkRows(normalizeRaw(raw)).filter((t) => t.assignedToMe === true)
    return {
      result: { provider: 'kerjan', status: 'ok', sprints, tickets, totalCount: tickets.length, truncated: false },
      allTickets: tickets
    }
  }
  const allTasks = await loadAllTasks()
  const tickets = assignedToMe && myId !== null ? allTasks.filter((t) => t.assignedToMe === true) : allTasks
  if (assignedToMe && myId === null) noticeParts.push('Could not determine your Kerjan user ID; showing all board tickets.')
  return {
    result: {
      provider: 'kerjan',
      status: 'ok',
      ...(noticeParts.length ? { notice: noticeParts.join(' ') } : {}),
      sprints,
      tickets,
      totalCount: tickets.length,
      truncated: false
    },
    allTickets: tickets
  }
}

async function fetchJiraWorkView(
  opts: LiveWorkViewOptions,
  view: WorkViewKind,
  sprintId: string | undefined,
  assignedToMe: boolean
): Promise<WorkViewSourceData> {
  const token = opts.secrets.jira?.trim() ?? ''
  const email = opts.settings.jiraEmail.trim()
  const projects = parseJiraProjects(opts.settings.jiraProjects)
  const urlCheck = validateServiceUrl(opts.settings.jiraUrl, { httpsOnly: true, label: 'Jira URL' })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin || !isAtlassianCloudUrl(urlCheck.url)) {
    return { result: emptySourceResult('jira', 'unconfigured', 'Jira Cloud URL is not valid.'), allTickets: [] }
  }
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: auth }
  const extraSecrets = [token, auth]
  const fieldCacheKey = `${urlCheck.url}|${hashKey(token)}`
  let sprintFieldId = opts.cache.getJiraSprintField(fieldCacheKey)
  if (!sprintFieldId) {
    const fieldRes = await safeFetchText(`${urlCheck.url}/rest/api/3/field`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: auth },
      expectedOrigin: urlCheck.origin,
      timeoutMs: 12_000,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const fields = JSON.parse(fieldRes.text) as Array<{ id?: string; schema?: { custom?: string } }>
    const found = Array.isArray(fields) ? fields.find((f) => f?.schema?.custom === JIRA_SPRINT_SCHEMA && typeof f.id === 'string') : undefined
    if (found?.id) {
      sprintFieldId = found.id
      opts.cache.setJiraSprintField(fieldCacheKey, sprintFieldId)
    }
  }

  const jiraSprintId = sprintId?.startsWith('jira:') ? sprintId : undefined
  const parts = [`project in (${projects.map((p) => `"${p}"`).join(', ')})`]
  if (view === 'backlog') {
    parts.push('sprint IS EMPTY', 'statusCategory != Done')
    if (assignedToMe) parts.push('assignee = currentUser()')
  } else if (view === 'sprint') {
    const rawSprint = jiraSprintId ? jiraSprintId.slice(5) : ''
    if (rawSprint && /^\d+$/.test(rawSprint)) parts.push(`sprint = ${rawSprint}`)
    else parts.push('sprint in openSprints()')
    // Never filter sprint query by assignee so picker and full-sprint progress include all sprint issues.
  } else {
    if (jiraSprintId) {
      const rawSprint = jiraSprintId.slice(5)
      if (/^\d+$/.test(rawSprint)) parts.push(`sprint = ${rawSprint}`)
    }
    if (assignedToMe) parts.push('assignee = currentUser()')
  }
  const jql = `${parts.join(' AND ')} ORDER BY updated DESC`
  const reqFields = ['summary', 'status', 'updated', 'assignee', 'creator', 'reporter', ...(sprintFieldId ? [sprintFieldId] : [])]

  const sprintsMap = new Map<string, WorkSprint>()
  const tickets: WorkTicketRow[] = []
  let nextPageToken: string | undefined
  let hitPageCap = false
  const now = opts.now ?? Date.now()
  for (let page = 0; page < 4; page++) {
    const body: Record<string, unknown> = { jql, maxResults: 50, fields: reqFields }
    if (nextPageToken) body.nextPageToken = nextPageToken
    const res = await safeFetchText(`${urlCheck.url}/rest/api/3/search/jql`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      expectedOrigin: urlCheck.origin,
      timeoutMs: 12_000,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const parsed = JSON.parse(res.text) as { issues?: Array<{ key?: string; fields?: Record<string, unknown> }>; nextPageToken?: string; isLast?: boolean }
    const issues = Array.isArray(parsed.issues) ? parsed.issues : []
    for (const issue of issues) {
      if (!issue?.key) continue
      const f = issue.fields ?? {}
      const statusObj = (f.status ?? {}) as { name?: string; statusCategory?: { key?: string } }
      const stateName = String(statusObj.name ?? 'Open')
      const bucket = mapTicketBucket({ provider: 'jira', state: stateName, statusCategory: statusObj.statusCategory?.key })
      let rowSprintId: string | undefined
      if (sprintFieldId && Array.isArray(f[sprintFieldId])) {
        const spArr = f[sprintFieldId] as Array<Record<string, unknown>>
        for (const sp of spArr) {
          if (!sp || typeof sp !== 'object' || sp.id === undefined) continue
          const sid = `jira:${String(sp.id)}`
          if (!sprintsMap.has(sid)) {
            sprintsMap.set(sid, {
              id: sid,
              name: String(sp.name ?? `Sprint ${String(sp.id)}`),
              state: sprintState(sp.state),
              ...(typeof sp.startDate === 'string' && sp.startDate ? { startDate: sp.startDate } : {}),
              ...(typeof sp.endDate === 'string' && sp.endDate ? { endDate: sp.endDate } : {}),
              ...(typeof sp.goal === 'string' && sp.goal ? { goal: truncateText(redactSecrets(sp.goal, extraSecrets), 240) } : {})
            })
          }
          if (!rowSprintId || sprintState(sp.state) === 'active') rowSprintId = sid
        }
      }
      const assignee = sanitizePersonName((f.assignee as { displayName?: string } | undefined)?.displayName, extraSecrets)
      const creator = sanitizePersonName(
        (f.creator as { displayName?: string } | undefined)?.displayName ?? (f.reporter as { displayName?: string } | undefined)?.displayName,
        extraSecrets
      )
      tickets.push({
        key: jiraTicketKey(issue.key),
        title: truncateText(redactSecrets(String(f.summary ?? issue.key), extraSecrets), 180),
        state: stateName,
        statusBucket: bucket,
        provider: 'jira',
        tone: bucketTone(bucket),
        url: validateExternalLink(`${urlCheck.url}/browse/${encodeURIComponent(issue.key)}`),
        ...(assignee ? { assignee } : {}),
        ...(creator ? { creator } : {}),
        ...(rowSprintId ? { sprintId: rowSprintId } : {}),
        updatedAt: parseTs(f.updated, now),
        ...(view !== 'sprint' && assignedToMe ? { assignedToMe: true } : {})
      })
    }
    if (parsed.isLast || !parsed.nextPageToken) break
    if (page === 3) {
      hitPageCap = true
      break
    }
    nextPageToken = parsed.nextPageToken
  }

  const sprints = Array.from(sprintsMap.values())
  let myIssueKeys: Set<string> | null = null
  if (view === 'sprint') {
    const rawSprint = jiraSprintId ? jiraSprintId.slice(5) : ''
    const sprintClause = rawSprint && /^\d+$/.test(rawSprint) ? `sprint = ${rawSprint}` : 'sprint in openSprints()'
    const myRes = await safeFetchText(`${urlCheck.url}/rest/api/3/search/jql`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jql: `project in (${projects.map((p) => `"${p}"`).join(', ')}) AND ${sprintClause} AND assignee = currentUser()`,
        maxResults: 100,
        fields: ['status', ...(sprintFieldId ? [sprintFieldId] : [])]
      }),
      expectedOrigin: urlCheck.origin,
      timeoutMs: 12_000,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const myParsed = JSON.parse(myRes.text) as { issues?: Array<{ key?: string }> }
    myIssueKeys = new Set((Array.isArray(myParsed.issues) ? myParsed.issues : []).map((i) => i.key ? jiraTicketKey(i.key) : '').filter(Boolean))
  }
  const ticketsMarked = myIssueKeys
    ? tickets.map((t) => (myIssueKeys!.has(t.key) ? { ...t, assignedToMe: true } : t))
    : tickets
  const chosenSprint = view === 'sprint' ? (jiraSprintId && sprintsMap.has(jiraSprintId) ? sprintsMap.get(jiraSprintId) : pickDefaultSprint(sprints, ticketsMarked)) : undefined
  const fullSprintRows = chosenSprint ? ticketsMarked.filter((t) => t.sprintId === chosenSprint.id) : []
  const progress = chosenSprint
    ? {
        done: fullSprintRows.filter((t) => t.statusBucket === 'done').length,
        total: fullSprintRows.length,
        ...(hitPageCap ? { partial: true } : {})
      }
    : undefined
  const visibleTickets = view === 'sprint' && chosenSprint
    ? (assignedToMe ? fullSprintRows.filter((t) => t.assignedToMe === true) : fullSprintRows)
    : ticketsMarked
  const notice = hitPageCap ? 'Jira reached the 200-issue limit; more issues may exist.' : undefined
  return {
    result: {
      provider: 'jira',
      status: 'ok',
      ...(notice ? { notice } : {}),
      sprints,
      ...(chosenSprint ? { selectedSprintId: chosenSprint.id } : {}),
      ...(progress ? { sprintProgress: progress } : {}),
      tickets: visibleTickets,
      totalCount: visibleTickets.length,
      truncated: hitPageCap
    },
    allTickets: visibleTickets
  }
}

async function fetchLinearWorkView(
  opts: LiveWorkViewOptions,
  view: WorkViewKind,
  sprintId: string | undefined,
  assignedToMe: boolean
): Promise<WorkViewSourceData> {
  const token = opts.secrets.linear?.trim() ?? ''
  const teams = parseLinearTeams(opts.settings.linearTeams)
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: token }
  const extraSecrets = [token]
  const now = opts.now ?? Date.now()

  const linearSprintId = sprintId?.startsWith('linear:') ? sprintId : undefined
  // Query both active cycles and recent cycles in one request so active cycles are never missed past first:25.
  const cyclesRes = await safeFetchText(LINEAR_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `query DeliveryCycles($teams: [String!]) {
        activeCycles: cycles(first: 25, filter: { team: { key: { in: $teams } }, isActive: { eq: true } }) {
          nodes { id name description startsAt endsAt completedAt isActive team { id key name } }
        }
        cycles(first: 25, orderBy: updatedAt, filter: { team: { key: { in: $teams } } }) {
          nodes { id name description startsAt endsAt completedAt isActive team { id key name } }
        }
      }`,
      variables: { teams }
    }),
    expectedOrigin: 'https://api.linear.app',
    timeoutMs: 12_000,
    extraSecrets,
    fetchImpl: opts.fetchImpl
  })
  const cyclesJson = JSON.parse(cyclesRes.text) as {
    data?: {
      activeCycles?: { nodes?: Array<Record<string, unknown>> }
      cycles?: { nodes?: Array<Record<string, unknown>> }
    }
  }
  const sprintsMap = new Map<string, WorkSprint>()
  for (const c of [...(cyclesJson.data?.activeCycles?.nodes ?? []), ...(cyclesJson.data?.cycles?.nodes ?? [])]) {
    if (!c || typeof c.id !== 'string') continue
    const sid = `linear:${c.id}`
    if (sprintsMap.has(sid)) continue
    sprintsMap.set(sid, {
      id: sid,
      name: String(c.name ?? 'Cycle'),
      state: c.isActive ? 'active' : c.completedAt ? 'closed' : 'future',
      ...(typeof c.startsAt === 'string' && c.startsAt ? { startDate: c.startsAt.slice(0, 10) } : {}),
      ...(typeof c.endsAt === 'string' && c.endsAt ? { endDate: c.endsAt.slice(0, 10) } : {}),
      ...(typeof c.description === 'string' && c.description ? { goal: truncateText(redactSecrets(c.description, extraSecrets), 240) } : {}),
      ...(c.team && typeof c.team === 'object' && typeof (c.team as { key?: string }).key === 'string' ? { team: (c.team as { key: string }).key } : {})
    })
  }
  const sprints: WorkSprint[] = Array.from(sprintsMap.values())

  const filter: Record<string, unknown> = { team: { key: { in: teams } } }
  if (view !== 'sprint' && assignedToMe) filter.assignee = { isMe: { eq: true } }
  let chosenSprintId: string | undefined
  if (view === 'backlog') {
    filter.or = [{ state: { type: { eq: 'backlog' } } }, { cycle: { null: true } }]
    filter.state = { type: { nin: ['completed', 'canceled'] } }
  } else if (view === 'sprint') {
    if (linearSprintId && sprints.some((s) => s.id === linearSprintId)) {
      chosenSprintId = linearSprintId
    } else {
      // Pick the default active cycle from the user's own issues first.
      const myRes = await safeFetchText(LINEAR_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: `query DeliveryMyCycleIssues($filter: IssueFilter, $first: Int!) {
            issues(first: $first, orderBy: updatedAt, filter: $filter) {
              nodes { id identifier updatedAt state { name type } cycle { id } }
            }
          }`,
          variables: {
            filter: { team: { key: { in: teams } }, assignee: { isMe: { eq: true } }, cycle: { null: false } },
            first: 100
          }
        }),
        expectedOrigin: 'https://api.linear.app',
        timeoutMs: 12_000,
        extraSecrets,
        fetchImpl: opts.fetchImpl
      })
      const myJson = JSON.parse(myRes.text) as { data?: { issues?: { nodes?: Array<Record<string, unknown>> } } }
      const myRows: WorkTicketRow[] = (myJson.data?.issues?.nodes ?? []).map((n) => {
        const st = (n.state ?? {}) as { name?: string; type?: string }
        const stateName = String(st.name ?? 'Open')
        const bucket = mapTicketBucket({ provider: 'linear', state: stateName, statusCategory: st.type })
        const cyc = (n.cycle as { id?: string } | null | undefined)?.id
        return {
          key: linearTicketKey(String(n.identifier ?? n.id ?? '')),
          title: '',
          state: stateName,
          statusBucket: bucket,
          provider: 'linear',
          tone: bucketTone(bucket),
          ...(cyc ? { sprintId: `linear:${cyc}` } : {}),
          updatedAt: parseTs(n.updatedAt, now),
          assignedToMe: true
        }
      })
      chosenSprintId = pickDefaultSprint(sprints, myRows)?.id
    }
    if (chosenSprintId) filter.cycle = { id: { eq: chosenSprintId.slice('linear:'.length) } }
  } else if (linearSprintId) {
    filter.cycle = { id: { eq: linearSprintId.slice('linear:'.length) } }
  }

  let after: string | undefined
  let hitCap = false
  let viewerId: string | null = null
  const allRows: WorkTicketRow[] = []
  for (let page = 0; page < 2; page++) {
    const res = await safeFetchText(LINEAR_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query: `query DeliveryWorkIssues($filter: IssueFilter, $first: Int!, $after: String) {
          viewer { id }
          issues(first: $first, after: $after, orderBy: updatedAt, filter: $filter) {
            pageInfo { hasNextPage endCursor }
            nodes { id identifier title url updatedAt state { name type } assignee { id name } creator { name } cycle { id } }
          }
        }`,
        variables: { filter, first: 100, ...(after ? { after } : {}) }
      }),
      expectedOrigin: 'https://api.linear.app',
      timeoutMs: 12_000,
      extraSecrets,
      fetchImpl: opts.fetchImpl
    })
    const parsed = JSON.parse(res.text) as {
      data?: {
        viewer?: { id?: string } | null
        issues?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: Array<Record<string, unknown>> }
      }
    }
    if (!viewerId && typeof parsed.data?.viewer?.id === 'string') viewerId = parsed.data.viewer.id
    for (const n of parsed.data?.issues?.nodes ?? []) {
      const st = (n.state ?? {}) as { name?: string; type?: string }
      const stateName = String(st.name ?? 'Open')
      const bucket = mapTicketBucket({ provider: 'linear', state: stateName, statusCategory: st.type })
      const aObj = n.assignee as { id?: string; name?: string } | undefined
      const assignee = sanitizePersonName(aObj?.name, extraSecrets)
      const creator = sanitizePersonName((n.creator as { name?: string } | undefined)?.name, extraSecrets)
      const cyc = (n.cycle as { id?: string } | null | undefined)?.id
      const isMine = viewerId && aObj?.id ? aObj.id === viewerId : (view !== 'sprint' && assignedToMe ? true : undefined)
      allRows.push({
        key: linearTicketKey(String(n.identifier ?? n.id ?? '')),
        title: truncateText(redactSecrets(String(n.title ?? n.identifier ?? ''), extraSecrets), 180),
        state: stateName,
        statusBucket: bucket,
        provider: 'linear',
        tone: bucketTone(bucket),
        url: validateExternalLink(typeof n.url === 'string' ? n.url : undefined),
        ...(assignee ? { assignee } : {}),
        ...(creator ? { creator } : {}),
        ...(cyc ? { sprintId: `linear:${cyc}` } : {}),
        updatedAt: parseTs(n.updatedAt, now),
        ...(isMine !== undefined ? { assignedToMe: isMine } : {})
      })
    }
    const pi = parsed.data?.issues?.pageInfo
    if (!pi?.hasNextPage || !pi.endCursor) break
    if (page === 1) {
      hitCap = true
      break
    }
    after = pi.endCursor
  }

  const progress = chosenSprintId
    ? {
        done: allRows.filter((t) => t.statusBucket === 'done').length,
        total: allRows.length,
        ...(hitCap ? { partial: true } : {})
      }
    : undefined
  const tickets = view === 'sprint' && assignedToMe ? allRows.filter((t) => t.assignedToMe === true) : allRows
  const notice = hitCap ? 'Linear reached the fetched issue limit; more issues may exist.' : undefined

  return {
    result: {
      provider: 'linear',
      status: 'ok',
      ...(notice ? { notice } : {}),
      sprints,
      ...(chosenSprintId ? { selectedSprintId: chosenSprintId } : {}),
      ...(progress ? { sprintProgress: progress } : {}),
      tickets,
      totalCount: tickets.length,
      truncated: hitCap
    },
    allTickets: tickets
  }
}

async function fetchGitHubBoardView(
  opts: LiveWorkViewOptions,
  assignedToMe: boolean
): Promise<WorkViewSourceData> {
  const token = opts.secrets.github?.trim() ?? ''
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`
  }
  const extraSecrets = [token]
  const allConfiguredRepos = parseGitHubRepos(opts.settings.githubRepos)
  const repos = allConfiguredRepos.slice(0, 10)
  const notices: string[] = []
  let truncated = allConfiguredRepos.length > 10
  if (allConfiguredRepos.length > 10) {
    notices.push(`GitHub checked the first 10 of ${allConfiguredRepos.length} configured repositories.`)
  }
  let login: string | null = null
  if (assignedToMe) {
    try {
      const uRes = await safeFetchText(`${GITHUB_API}/user`, {
        headers,
        expectedOrigin: GITHUB_API,
        timeoutMs: 12_000,
        extraSecrets,
        fetchImpl: opts.fetchImpl
      })
      const u = JSON.parse(uRes.text) as { login?: unknown }
      if (typeof u?.login === 'string' && u.login.trim()) login = u.login.trim()
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 401) throw err
      if (isRateLimitedError(err)) throw err
      notices.push('Could not determine your GitHub username; showing repository issues not limited to you.')
    }
  }
  const tickets: WorkTicketRow[] = []
  const now = opts.now ?? Date.now()
  let hitIssueCap = false
  for (const repo of repos) {
    const q = login ? `&assignee=${encodeURIComponent(login)}` : ''
    const url = `${GITHUB_API}/repos/${repo.split('/').map(encodeURIComponent).join('/')}/issues?state=all&sort=updated&direction=desc&per_page=50${q}`
    const res = await safeFetchText(url, { headers, expectedOrigin: GITHUB_API, timeoutMs: 12_000, extraSecrets, fetchImpl: opts.fetchImpl })
    const items = JSON.parse(res.text) as Array<Record<string, unknown>>
    if (!Array.isArray(items)) continue
    const linkHeader = res.headers.get('link') ?? ''
    if (items.length >= 50 || /rel="next"/i.test(linkHeader)) {
      hitIssueCap = true
      truncated = true
    }
    for (const item of items) {
      if (!item || typeof item.number !== 'number' || item.pull_request) continue
      const closed = item.state === 'closed'
      const stateName = closed ? 'Closed' : 'Open'
      const bucket = mapTicketBucket({ provider: 'github', state: stateName, statusCategory: closed ? 'closed' : 'open' })
      const aObj = item.assignee as { name?: string; login?: string } | null | undefined
      const uObj = item.user as { name?: string; login?: string } | null | undefined
      const assignee = sanitizePersonName(aObj?.name || aObj?.login, extraSecrets)
      const creator = sanitizePersonName(uObj?.name || uObj?.login, extraSecrets)
      tickets.push({
        key: githubTicketKey(repo, item.number),
        title: truncateText(redactSecrets(String(item.title ?? `#${item.number}`), extraSecrets), 180),
        state: stateName,
        statusBucket: bucket,
        provider: 'github',
        tone: bucketTone(bucket),
        url: validateExternalLink(typeof item.html_url === 'string' ? item.html_url : undefined),
        ...(assignee ? { assignee } : {}),
        ...(creator ? { creator } : {}),
        updatedAt: parseTs(item.updated_at, now),
        ...(login ? { assignedToMe: true } : {})
      })
    }
  }
  if (hitIssueCap) {
    notices.push('GitHub reached the 50-issue page limit for one or more repositories; more issues may exist.')
  }
  return {
    result: {
      provider: 'github',
      status: 'ok',
      ...(notices.length ? { notice: notices.join(' ') } : {}),
      sprints: [],
      tickets,
      totalCount: tickets.length,
      truncated
    },
    allTickets: tickets
  }
}

export async function fetchLiveWorkView(opts: LiveWorkViewOptions): Promise<WorkViewResponse> {
  const view = opts.request.view
  const source = opts.request.source ?? 'all'
  const assignedToMe = opts.request.assignedToMe ?? (view !== 'backlog')
  const now = opts.now ?? Date.now()
  const targets: WorkSourceId[] = source === 'all' ? [...WORK_SOURCE_IDS] : [source]

  const runOne = async (p: WorkSourceId): Promise<WorkViewSourceData> => {
    if (p === 'github' && (view === 'sprint' || view === 'backlog')) {
      return {
        result: emptySourceResult('github', 'unsupported', 'GitHub Issues appear in Inbox and Board only (no sprints or backlog).'),
        allTickets: []
      }
    }
    const enabled =
      p === 'kerjan'
        ? opts.settings.kerjanEnabled
        : p === 'jira'
          ? opts.settings.jiraEnabled
          : p === 'linear'
            ? opts.settings.linearEnabled
            : opts.settings.githubEnabled
    if (!enabled) {
      return { result: emptySourceResult(p, 'disabled', `${p} is turned off.`), allTickets: [] }
    }
    const hasSecret = Boolean(opts.secrets[p])
    const cfg =
      p === 'kerjan'
        ? validateKerjanConfig(opts.settings, hasSecret)
        : p === 'jira'
          ? validateJiraConfig(opts.settings, hasSecret)
          : p === 'linear'
            ? validateLinearConfig(opts.settings, hasSecret)
            : validateGitHubConfig(opts.settings, hasSecret)
    if (!cfg.ok) {
      return { result: emptySourceResult(p, 'unconfigured', cfg.reason), allTickets: [] }
    }
    if (opts.bindingErrors[p]) {
      return { result: emptySourceResult(p, 'unconfigured', opts.bindingErrors[p]), allTickets: [] }
    }

    const key = sourceCacheKey('live', p, opts.settings, opts.secrets[p], view, opts.request.sprintId, assignedToMe)
    if (!opts.request.force) {
      const hit = opts.cache.get(p, key, now)
      if (hit) return hit
    }
    try {
      const data =
        p === 'kerjan'
          ? await fetchKerjanWorkView(opts, view, opts.request.sprintId, assignedToMe)
          : p === 'jira'
            ? await fetchJiraWorkView(opts, view, opts.request.sprintId, assignedToMe)
            : p === 'linear'
              ? await fetchLinearWorkView(opts, view, opts.request.sprintId, assignedToMe)
              : await fetchGitHubBoardView(opts, assignedToMe)
      opts.cache.set(p, key, data, now)
      return data
    } catch (err) {
      const status = isRateLimitedError(err) ? 'rate_limited' : 'error'
      const msg = sanitizeErrorMessage(err, Object.values(opts.secrets).filter((x): x is string => Boolean(x)))
      return { result: emptySourceResult(p, status, msg), allTickets: [] }
    }
  }

  const settled = await Promise.all(targets.map(runOne))
  const sources = settled.map((s) => s.result)
  const sprints = sources.flatMap((s) => s.sprints)
  const allTickets = sources.flatMap((s) => s.tickets)
  const selectedSprintId = sources.find((s) => s.selectedSprintId)?.selectedSprintId
  // Never add up sprintProgress across different sprints from different sources.
  const progressSources = sources.filter((s) => Boolean(s.sprintProgress))
  const sprintProgress =
    (view === 'sprint' || (view === 'board' && opts.request.sprintId)) && progressSources.length === 1
      ? progressSources[0].sprintProgress
      : undefined

  return boundWorkViewResponse(
    {
      view,
      source,
      assignedToMe,
      generatedAt: now,
      sources,
      sprints,
      ...(selectedSprintId ? { selectedSprintId } : {}),
      ...(sprintProgress ? { sprintProgress } : {})
    },
    allTickets
  )
}
