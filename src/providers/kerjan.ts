import { createHash } from 'node:crypto'
import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { APP_BRAND, APP_VERSION } from '../protocol'
import { redactSecrets, sanitizePersonName, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { formatFieldLabel, formatStatusLabel, mapTicketBucket } from '../core/ticketStatus'
import { ProviderHttpError, safeFetchText } from './http'

const MCP_PROTOCOL_VERSION = '2025-03-26'
export const KERJAN_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
export const KERJAN_MAX_OPEN_TICKETS = 200
export const KERJAN_MAX_DONE_TICKETS = 20
const KERJAN_DETAIL_CONCURRENCY = 4
const LIST_LIMIT_CANDIDATES = ['limit', 'page_size', 'per_page', 'max_results', 'pageSize', 'perPage', 'maxResults'] as const
const LIST_PROJECT_CANDIDATES = ['project', 'project_key', 'projectKey', 'project_code', 'projectCode'] as const
const GET_TICKET_KEY_CANDIDATES = ['key', 'ticket_key', 'ticketKey', 'id'] as const

class KerjanResponseSizeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KerjanResponseSizeError'
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export class KerjanAssigneeCache {
  private entry: { url: string; tokenHash: string; assigneeId: number } | null = null
  private membersEntry: { url: string; tokenHash: string; members: Map<number, string> } | null = null

  public get(url: string, token: string): number | null {
    if (!this.entry) return null
    if (this.entry.url !== url || this.entry.tokenHash !== hashToken(token)) {
      this.entry = null
      this.membersEntry = null
      return null
    }
    return this.entry.assigneeId
  }

  public set(url: string, token: string, assigneeId: number): void {
    const tokenHash = hashToken(token)
    if (this.membersEntry && (this.membersEntry.url !== url || this.membersEntry.tokenHash !== tokenHash)) {
      this.membersEntry = null
    }
    this.entry = { url, tokenHash, assigneeId }
  }

  public getMembers(url: string, token: string): Map<number, string> | null {
    if (!this.membersEntry) return null
    if (this.membersEntry.url !== url || this.membersEntry.tokenHash !== hashToken(token)) {
      this.entry = null
      this.membersEntry = null
      return null
    }
    return this.membersEntry.members
  }

  public setMembers(url: string, token: string, members: Map<number, string>): void {
    const tokenHash = hashToken(token)
    if (this.entry && (this.entry.url !== url || this.entry.tokenHash !== tokenHash)) {
      this.entry = null
    }
    this.membersEntry = { url, tokenHash, members }
  }

  public clear(): void {
    this.entry = null
    this.membersEntry = null
  }
}

export interface KerjanProviderOptions {
  settings: DeliverySettings
  token: string | null
  assigneeCache?: KerjanAssigneeCache
  previousTickets?: ReadonlyMap<string, { state: string; updatedAt: number }>
  detailBaselinedKeys?: ReadonlySet<string>
  detailConcurrency?: number
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxTicketDetails?: number
  maxResponseBytes?: number
}

export interface KerjanToolSchema {
  name: string
  properties: RawRecord | null
  additionalProperties: boolean | undefined
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024)
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MiB`
  }
  return `${bytes} bytes`
}

export function schemaHasType(prop: RawRecord, target: 'string' | 'integer' | 'number'): boolean {
  const t = prop.type
  if (t === target) return true
  if (target === 'number' && t === 'integer') return true
  if (Array.isArray(t)) {
    return t.includes(target) || (target === 'number' && t.includes('integer'))
  }
  return false
}

export function extractToolSchemas(toolsListRes: unknown): Map<string, KerjanToolSchema> {
  const map = new Map<string, KerjanToolSchema>()
  if (!toolsListRes || typeof toolsListRes !== 'object') return map
  const result = ((toolsListRes as RawRecord).result ?? toolsListRes) as RawRecord
  const tools = Array.isArray(result.tools) ? result.tools : []
  for (const entry of tools) {
    if (!entry || typeof entry !== 'object') continue
    const t = entry as RawRecord
    const name = typeof t.name === 'string' ? t.name : ''
    if (!name) continue
    const schema = t.inputSchema && typeof t.inputSchema === 'object' ? (t.inputSchema as RawRecord) : null
    const properties =
      schema && schema.properties && typeof schema.properties === 'object' ? (schema.properties as RawRecord) : null
    const additionalProperties =
      schema && typeof schema.additionalProperties === 'boolean' ? schema.additionalProperties : undefined
    map.set(name, { name, properties, additionalProperties })
  }
  return map
}

function pickLimitArgFromSchema(schema: KerjanToolSchema | undefined): Record<string, number> | null {
  const props = schema?.properties
  if (!props) return null
  for (const key of LIST_LIMIT_CANDIDATES) {
    const prop = props[key]
    if (!prop || typeof prop !== 'object') continue
    const p = prop as RawRecord
    if (!schemaHasType(p, 'number')) continue
    let value = 25
    if (typeof p.maximum === 'number' && Number.isFinite(p.maximum)) value = Math.min(value, Math.floor(p.maximum))
    if (typeof p.minimum === 'number' && Number.isFinite(p.minimum)) value = Math.max(value, Math.ceil(p.minimum))
    if (value >= 1) return { [key]: value }
  }
  return null
}

export function pickProjectArgFromSchema(schema: KerjanToolSchema | undefined, project: string): Record<string, string> | null {
  const props = schema?.properties
  if (!props) return null
  for (const key of LIST_PROJECT_CANDIDATES) {
    const prop = props[key]
    if (!prop || typeof prop !== 'object') continue
    const p = prop as RawRecord
    if (!schemaHasType(p, 'string')) continue
    return { [key]: project }
  }
  return null
}

function pickAssigneeArgFromSchema(schema: KerjanToolSchema | undefined, assigneeId: number): Record<string, number> | null {
  const prop = schema?.properties?.assignee_id
  if (!prop || typeof prop !== 'object') return null
  if (!schemaHasType(prop as RawRecord, 'number')) return null
  return { assignee_id: assigneeId }
}

function isCanceledTicket(item: RawRecord): boolean {
  const canceledAt = item.canceled_at ?? item.canceledAt
  if (typeof canceledAt === 'string') return canceledAt.trim().length > 0
  return Boolean(canceledAt)
}

function ticketStatusSortOrder(item: RawRecord): number {
  const status = pickString(item, ['status', 'state', 'stage']).toLowerCase().replace(/[\s-]+/g, '_')
  if (status === 'in_progress') return 0
  if (status === 'todo') return 1
  if (status === 'done') return 3
  return 2
}

function parseOptionalTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function ticketNumericId(item: RawRecord): number {
  if (typeof item.id === 'number' && Number.isFinite(item.id)) return item.id
  if (typeof item.id === 'string' && /^\d+$/.test(item.id.trim())) return Number(item.id.trim())
  const key = pickString(item, ['key', 'ticket_key', 'code'])
  const match = /-(\d+)$/.exec(key)
  return match ? Number(match[1]) : 0
}

const DONE_RECENT_MS = 7 * 24 * 60 * 60 * 1000

function ticketSortTimestamp(item: RawRecord): number | null {
  const candidates = [
    item.updated_at, item.updatedAt,
    item.done_at, item.doneAt,
    item.created_at, item.createdAt
  ]
  let best: number | null = null
  for (const c of candidates) {
    const t = parseOptionalTimestamp(c)
    if (t !== null && (best === null || t > best)) best = t
  }
  return best
}

function ticketDoneTimestamp(item: RawRecord): number | null {
  return (
    parseOptionalTimestamp(item.done_at ?? item.doneAt) ??
    parseOptionalTimestamp(item.updated_at ?? item.updatedAt) ??
    parseOptionalTimestamp(item.created_at ?? item.createdAt)
  )
}

function capKerjanTickets(list: readonly RawRecord[], maxTotal?: number, now = Date.now()): RawRecord[] {
  if (typeof maxTotal === 'number' && Number.isFinite(maxTotal) && maxTotal >= 0) {
    return list.slice(0, maxTotal)
  }
  const cutoff = now - DONE_RECENT_MS
  const open: RawRecord[] = []
  const recentDone: RawRecord[] = []
  const olderDone: RawRecord[] = []
  for (const item of list) {
    const state = pickString(item, ['status', 'state', 'stage']) || 'Open'
    const bucket = mapTicketBucket({ provider: 'kerjan', state })
    if (bucket === 'done') {
      const doneAt = ticketDoneTimestamp(item)
      if (doneAt !== null && doneAt >= cutoff) {
        recentDone.push(item)
      } else if (olderDone.length < KERJAN_MAX_DONE_TICKETS) {
        olderDone.push(item)
      }
    } else if (open.length < KERJAN_MAX_OPEN_TICKETS) {
      open.push(item)
    }
  }
  return [...open, ...recentDone, ...olderDone]
}

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const idx = nextIdx++
      if (idx >= items.length) return
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function filterAndSortKerjanTickets(list: readonly RawRecord[]): RawRecord[] {
  return list
    .filter((item) => !isCanceledTicket(item))
    .slice()
    .sort((a, b) => {
      const groupDiff = ticketStatusSortOrder(a) - ticketStatusSortOrder(b)
      if (groupDiff !== 0) return groupDiff
      const aTime = ticketSortTimestamp(a)
      const bTime = ticketSortTimestamp(b)
      if (aTime !== null && bTime !== null) {
        if (aTime !== bTime) return bTime - aTime
      } else if (aTime !== null) {
        return -1
      } else if (bTime !== null) {
        return 1
      }
      return ticketNumericId(b) - ticketNumericId(a)
    })
}

export function pickGetTicketKeyArgName(schema: KerjanToolSchema | undefined): string | null {
  if (!schema) return 'key'
  if (!schema.properties) {
    return schema.additionalProperties === false ? null : 'key'
  }
  for (const key of GET_TICKET_KEY_CANDIDATES) {
    const prop = schema.properties[key]
    if (!prop || typeof prop !== 'object') continue
    if (schemaHasType(prop as RawRecord, 'string')) return key
  }
  // Schema explicitly lists properties with no recognized key field and forbids additionalProperties.
  if (schema.additionalProperties === false) return null
  return 'key'
}

function extractItemProjectValues(item: RawRecord): string[] {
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

export function itemHasDeterminableProject(item: RawRecord): boolean {
  if (extractItemProjectValues(item).length > 0) return true
  const baseKey = pickString(item, ['key', 'ticket_key', 'id', 'code']).toUpperCase()
  return /^[A-Z0-9_]+-\d+$/.test(baseKey)
}

export function itemMatchesProjectScope(item: RawRecord, projectUpper: string): boolean {
  const values = extractItemProjectValues(item)
  if (values.includes(projectUpper)) return true
  const baseKey = pickString(item, ['key', 'ticket_key', 'id', 'code']).toUpperCase()
  return baseKey.startsWith(`${projectUpper}-`)
}

interface RawRecord {
  [key: string]: unknown
}

export function validateKerjanConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.kerjanUrl, {
    allowLocalHttp: settings.allowLocalHttp,
    allowPrivateHttp: settings.allowPrivateHttp,
    label: 'Kerjan MCP URL'
  })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  if (!hasToken) {
    return { ok: false, reason: 'The Kerjan token is not saved in Orca secrets.' }
  }
  return { ok: true }
}

// L2: Proper multiline SSE event framing (blank-line delimiters, join multiple data: lines with \n, skip comments)
export function parseMcpResponseBody(text: string, contentType: string | null, expectedId?: number): unknown {
  const trimmed = text.trim()
  if (!trimmed) return null
  const isSse =
    contentType?.toLowerCase().includes('text/event-stream') ||
    /^(?:event|data|id|retry):/m.test(trimmed) ||
    trimmed.startsWith(':')

  if (isSse) {
    const blocks = text.replace(/\r\n/g, '\n').split(/\n\n+/)
    const messages: unknown[] = []
    let parseFailures = 0
    for (const block of blocks) {
      const dataLines: string[] = []
      for (const line of block.split('\n')) {
        if (!line || line.startsWith(':')) continue
        if (line.startsWith('data:')) {
          const val = line.slice(5)
          dataLines.push(val.startsWith(' ') ? val.slice(1) : val)
        }
      }
      if (dataLines.length === 0) continue
      const joined = dataLines.join('\n').trim()
      if (!joined || joined === '[DONE]') continue
      try {
        messages.push(JSON.parse(joined))
      } catch {
        parseFailures += 1
      }
    }
    if (expectedId !== undefined) {
      const match = messages.find(
        (m) => m && typeof m === 'object' && (m as RawRecord).id === expectedId
      )
      if (match) return match
      if (parseFailures > 0) {
        throw new Error('The MCP SSE response contained invalid or incomplete JSON for the expected request ID.')
      }
      throw new Error('The MCP SSE response did not contain a response for the expected request ID.')
    }
    if (parseFailures > 0) {
      throw new Error('The MCP SSE response contained invalid or incomplete JSON.')
    }
    if (messages.length === 0) {
      throw new Error('The MCP SSE response does not contain valid JSON.')
    }
    return messages[messages.length - 1]
  }
  return JSON.parse(trimmed)
}

function unwrapToolPayload(rpcResponse: unknown, stepLabel: string): unknown {
  if (!rpcResponse || typeof rpcResponse !== 'object') {
    throw new Error('The MCP response is not valid.')
  }
  const obj = rpcResponse as RawRecord
  if (obj.error && typeof obj.error === 'object') {
    const errObj = obj.error as RawRecord
    throw new Error(`MCP error: ${String(errObj.message ?? errObj.code ?? 'rejected')}`)
  }
  const result = (obj.result ?? obj) as RawRecord
  if (result.isError === true) {
    const msg = extractTextContent(result) || 'The MCP tool returned an error.'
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
        throw new Error(
          `Kerjan MCP ${stepLabel} returned invalid or incomplete JSON inside tool content. Check the Kerjan endpoint or server pagination limits.`
        )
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
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'Kerjan MCP URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'Kerjan MCP URL is not valid.')
  }
  const token = options.token?.trim()
  if (!token) {
    throw new Error('The Kerjan token is not available in Orca secrets.')
  }

  const extraSecrets = [token]
  const maxBytes = Math.max(1024, options.maxResponseBytes ?? KERJAN_MAX_RESPONSE_BYTES)
  const limitLabel = formatByteLimit(maxBytes)
  let sessionId: string | null = null
  let negotiatedVersion: string = MCP_PROTOCOL_VERSION
  let rpcId = 1

  const baseHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': negotiatedVersion
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    return headers
  }

  const sendRpc = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
    const id = rpcId++
    const stepLabel =
      method === 'tools/call' && typeof params?.name === 'string' ? `tools/call (${params.name})` : method
    let res
    try {
      res = await safeFetchText(urlCheck.url!, {
        method: 'POST',
        headers: baseHeaders(),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method,
          ...(params !== undefined ? { params } : {})
        }),
        expectedOrigin: urlCheck.origin!,
        timeoutMs: options.timeoutMs ?? 12_000,
        maxBytes,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
    } catch (err) {
      if (err instanceof ProviderHttpError && err.message.startsWith('Response size exceeds the safe limit')) {
        throw new KerjanResponseSizeError(
          `Kerjan MCP ${stepLabel} response exceeded the safe size limit (${limitLabel}). Narrow the Kerjan project scope to reduce response size.`
        )
      }
      throw err
    }
    const nextSession = res.headers.get('mcp-session-id')
    if (nextSession) sessionId = nextSession
    if (res.truncated) {
      throw new KerjanResponseSizeError(
        `Kerjan MCP ${stepLabel} response was truncated at the safe size limit (${limitLabel}).`
      )
    }
    try {
      return parseMcpResponseBody(res.text, res.headers.get('content-type'), id)
    } catch {
      throw new Error(
        `Kerjan MCP ${stepLabel} returned invalid or incomplete JSON. Check the Kerjan endpoint or server pagination limits.`
      )
    }
  }

  const sendNotification = async (method: string): Promise<void> => {
    try {
      const res = await safeFetchText(urlCheck.url!, {
        method: 'POST',
        headers: baseHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', method }),
        expectedOrigin: urlCheck.origin!,
        timeoutMs: options.timeoutMs ?? 8_000,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
      const nextSession = res.headers.get('mcp-session-id')
      if (nextSession) sessionId = nextSession
    } catch {
      // Some lightweight MCP servers do not return 200/202 for notifications
    }
  }

  // L2: Full MCP handshake (initialize -> capture version & session id -> notifications/initialized)
  const initRes = (await sendRpc('initialize', {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: {
      name: APP_BRAND.toLowerCase().replace(/\s+/g, '-'),
      version: APP_VERSION
    }
  })) as RawRecord | null
  if (!initRes || typeof initRes !== 'object') {
    throw new Error('The MCP initialize response is not valid.')
  }
  if (initRes.error && typeof initRes.error === 'object') {
    const errObj = initRes.error as RawRecord
    throw new Error(`MCP initialize error: ${String(errObj.message ?? errObj.code ?? 'rejected')}`)
  }
  const result = initRes.result as RawRecord | undefined
  if (typeof result?.protocolVersion === 'string' && result.protocolVersion.trim()) {
    negotiatedVersion = result.protocolVersion.trim()
  }
  await sendNotification('notifications/initialized')

  const callTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const parsed = await sendRpc('tools/call', { name, arguments: args })
    return unwrapToolPayload(parsed, `tools/call (${name})`)
  }

  let schemas: Map<string, KerjanToolSchema> | null = null
  const loadSchemas = async (): Promise<Map<string, KerjanToolSchema>> => {
    if (schemas) return schemas
    try {
      const toolsList = await sendRpc('tools/list')
      schemas = extractToolSchemas(toolsList)
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 401) throw err
      schemas = new Map()
    }
    return schemas
  }

  const project = options.settings.kerjanProject.trim()
  const projectUpper = project.toUpperCase()
  const listArgs: Record<string, unknown> = {}
  const notices: string[] = []
  let serverFilteredByProject = false
  let assigneeId: number | null = null

  const loadedSchemas = await loadSchemas()
  let listSchema: KerjanToolSchema | undefined = loadedSchemas.get('list_tickets')
  let getTicketSchema: KerjanToolSchema | undefined = loadedSchemas.get('get_ticket')

  if (project) {
    const projectArg = pickProjectArgFromSchema(listSchema, project)
    if (projectArg) {
      Object.assign(listArgs, projectArg)
      serverFilteredByProject = true
    }
  }

  const canFilterByAssignee = loadedSchemas.has('whoami') && pickAssigneeArgFromSchema(listSchema, 1) !== null
  if (canFilterByAssignee) {
    const cachedId = options.assigneeCache?.get(urlCheck.url, token) ?? null
    if (cachedId !== null) {
      assigneeId = cachedId
    } else {
      let me: unknown
      try {
        me = await callTool('whoami', {})
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 401) throw err
        throw new Error(
          `Kerjan whoami failed (${err instanceof Error ? err.message : 'unavailable'}); keeping previous tickets until it recovers.`
        )
      }
      const rawId = me && typeof me === 'object' ? (me as RawRecord).id : undefined
      if (typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0) {
        assigneeId = rawId
        options.assigneeCache?.set(urlCheck.url, token, assigneeId)
      } else {
        throw new Error('Kerjan whoami returned no valid numeric id; keeping previous tickets until it recovers.')
      }
    }
    if (assigneeId !== null) {
      Object.assign(listArgs, pickAssigneeArgFromSchema(listSchema, assigneeId))
    }
  } else {
    notices.push(
      'Kerjan server does not advertise whoami and assignee_id filtering for list_tickets; showing workspace tickets not limited to you.'
    )
  }

  const sizeLimitErrorMessage = (baseMsg: string): string => {
    if (serverFilteredByProject) {
      return `${baseMsg} Narrow the Kerjan project scope to reduce response size.`
    }
    if (listSchema && !pickProjectArgFromSchema(listSchema, project || 'DEMO') && !pickLimitArgFromSchema(listSchema)) {
      return `${baseMsg} This server does not advertise a project filter or page-size parameter for list_tickets; ask your Kerjan admin to enable pagination or filtering.`
    }
    return `${baseMsg} Narrow the Kerjan project scope or ask your Kerjan admin to enable pagination.`
  }

  let listPayload: unknown
  try {
    listPayload = await callTool('list_tickets', listArgs)
  } catch (err) {
    if (!(err instanceof KerjanResponseSizeError)) throw err
    const loaded = await loadSchemas()
    listSchema = loaded.get('list_tickets')
    getTicketSchema = loaded.get('get_ticket')
    const limitArg = pickLimitArgFromSchema(listSchema)
    if (!limitArg) {
      throw new KerjanResponseSizeError(sizeLimitErrorMessage(err.message))
    }
    try {
      listPayload = await callTool('list_tickets', { ...listArgs, ...limitArg })
    } catch (retryErr) {
      if (retryErr instanceof KerjanResponseSizeError) {
        throw new KerjanResponseSizeError(sizeLimitErrorMessage(retryErr.message))
      }
      throw retryErr
    }
  }

  let unfilteredList = extractTicketList(listPayload)
  if (project && !serverFilteredByProject) {
    const matched = unfilteredList.filter((item) => itemMatchesProjectScope(item, projectUpper))
    if (unfilteredList.length > 0 && matched.length === 0 && !unfilteredList.some(itemHasDeterminableProject)) {
      throw new Error(
        `Kerjan MCP list_tickets does not advertise a project filter argument and returned tickets without project metadata or a "${projectUpper}-" key prefix, so project scope "${project}" cannot be verified.`
      )
    }
    notices.push(
      `Kerjan server does not advertise a project filter for list_tickets; filtered ${matched.length} of ${unfilteredList.length} returned ticket(s) locally for project "${project}". Server pagination limits may hide older tickets.`
    )
    unfilteredList = matched
  }
  const rawList = capKerjanTickets(filterAndSortKerjanTickets(unfilteredList), options.maxTicketDetails)
  const getTicketKeyArg = pickGetTicketKeyArgName(getTicketSchema)

  let memberMap: Map<number, string> | null = null
  if (rawList.length > 0 && loadedSchemas.has('list_members')) {
    memberMap = options.assigneeCache?.getMembers(urlCheck.url, token) ?? null
    if (!memberMap) {
      try {
        const rawMembers = await callTool('list_members', {})
        const list = Array.isArray(rawMembers)
          ? rawMembers
          : rawMembers && typeof rawMembers === 'object' && Array.isArray((rawMembers as RawRecord).members)
            ? ((rawMembers as RawRecord).members as unknown[])
            : []
        const map = new Map<number, string>()
        for (const m of list) {
          if (!m || typeof m !== 'object') continue
          const rec = m as RawRecord
          const id = typeof rec.id === 'number' && Number.isSafeInteger(rec.id) && rec.id > 0 ? rec.id : null
          const name = sanitizePersonName(rec.name ?? rec.display_name ?? rec.displayName, extraSecrets)
          if (id !== null && name) map.set(id, name)
        }
        memberMap = map
        options.assigneeCache?.setMembers(urlCheck.url, token, map)
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 401) throw err
        memberMap = null
      }
    }
  }

  const resolvePerson = (
    detailRec: RawRecord,
    itemRec: RawRecord,
    nameKeys: readonly string[],
    idKeys: readonly string[]
  ): string | undefined => {
    for (const src of [detailRec, itemRec]) {
      for (const k of nameKeys) {
        const v = src[k]
        if (typeof v === 'string') {
          const clean = sanitizePersonName(v, extraSecrets)
          if (clean) return clean
        } else if (v && typeof v === 'object') {
          const obj = v as RawRecord
          const clean = sanitizePersonName(obj.name ?? obj.display_name ?? obj.displayName, extraSecrets)
          if (clean) return clean
        }
      }
    }
    if (memberMap) {
      for (const src of [detailRec, itemRec]) {
        for (const k of idKeys) {
          const idVal = src[k]
          if (typeof idVal === 'number' && Number.isSafeInteger(idVal) && idVal > 0) {
            const looked = memberMap.get(idVal)
            if (looked) return looked
          }
        }
      }
    }
    return undefined
  }

  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  const now = Date.now()
  const prevMap = options.previousTickets
  const concurrency = Math.max(1, options.detailConcurrency ?? KERJAN_DETAIL_CONCURRENCY)

  const fetched = await mapWithConcurrency(rawList, concurrency, async (item) => {
    const baseKey = pickString(item, ['key', 'ticket_key', 'id', 'code']).toUpperCase()
    if (!baseKey) return null

    const summaryState = pickString(item, ['status', 'state', 'stage']) || 'Open'
    const summaryBucket = mapTicketBucket({ provider: 'kerjan', state: summaryState })
    const summaryUpdatedAt = parseOptionalTimestamp(item.updated_at ?? item.updatedAt)
    const prev = prevMap?.get(baseKey)
    const unchangedDone =
      summaryBucket === 'done' &&
      prev !== undefined &&
      prev.state === summaryState &&
      (summaryUpdatedAt === null || prev.updatedAt === summaryUpdatedAt)

    let detail: RawRecord = item
    let envelope: RawRecord = item
    let detailsFetched = false
    if (getTicketKeyArg && !unchangedDone) {
      try {
        // L2: get_ticket accepts exactly one ticket key argument (never add extra arguments).
        const detailPayload = await callTool('get_ticket', { [getTicketKeyArg]: baseKey })
        if (detailPayload && typeof detailPayload === 'object') {
          const dp = detailPayload as RawRecord
          envelope = dp
          detail = dp.ticket && typeof dp.ticket === 'object' ? (dp.ticket as RawRecord) : dp
          detailsFetched = true
        }
      } catch {
        // Keep previous events when detail call fails for one ticket.
      }
    }
    return { item, baseKey, detail, envelope, prev, detailsFetched }
  })

  const resolveMemberById = (rec: RawRecord, idKeys: readonly string[]): string | undefined => {
    if (!memberMap) return undefined
    for (const k of idKeys) {
      const v = rec[k]
      if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) {
        const hit = memberMap.get(v)
        if (hit) return hit
      } else if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
        const hit = memberMap.get(Number(v.trim()))
        if (hit) return hit
      }
    }
    return undefined
  }

  const retainedTicketKeys: string[] = []
  const newlyBaselinedDetails: string[] = []
  const detailBaselinedKeys = options.detailBaselinedKeys ?? new Set<string>()
  for (const entry of fetched) {
    if (!entry) continue
    const { item, baseKey, detail, envelope, prev, detailsFetched } = entry

    const title = truncateText(
      redactSecrets(
        pickString(detail, ['title', 'summary', 'name']) || pickString(item, ['title', 'summary', 'name']) || baseKey,
        extraSecrets
      ),
      180
    )
    const state =
      pickString(detail, ['status', 'state', 'stage']) || pickString(item, ['status', 'state', 'stage']) || 'Open'
    const statusBucket = mapTicketBucket({ provider: 'kerjan', state })
    const repo =
      pickString(detail, ['repo', 'repository', 'service', 'component', 'project']) ||
      pickString(item, ['repo', 'repository', 'project'])
    const url = normalizeTicketUrl(
      pickString(detail, ['url', 'web_url', 'link']) || pickString(item, ['url', 'web_url', 'link']),
      urlCheck.url
    )

    const detailComments = extractArray(detail, ['comments', 'notes', 'discussions'])
    const comments = detailComments.length > 0 ? detailComments : extractArray(envelope, ['comments', 'notes', 'discussions'])
    const detailHistory = extractArray(detail, ['status_history', 'statusHistory', 'history', 'transitions', 'changelog'])
    const history = detailHistory.length > 0 ? detailHistory : extractArray(envelope, ['status_history', 'statusHistory', 'history', 'transitions', 'changelog'])

    // Compute updatedAt strictly from real timestamps (never Date.now()).
    const tsCandidates: Array<number | null> = [
      parseOptionalTimestamp(detail.updated_at ?? detail.updatedAt),
      parseOptionalTimestamp(item.updated_at ?? item.updatedAt),
      parseOptionalTimestamp(detail.done_at ?? detail.doneAt),
      parseOptionalTimestamp(item.done_at ?? item.doneAt)
    ]
    for (const c of comments) {
      tsCandidates.push(parseOptionalTimestamp(c.created_at ?? c.createdAt ?? c.updated_at ?? c.timestamp))
    }
    for (const h of history) {
      tsCandidates.push(parseOptionalTimestamp(h.created_at ?? h.changed_at ?? h.timestamp ?? h.at))
    }
    let updatedAt = 0
    for (const t of tsCandidates) {
      if (t !== null && t > updatedAt) updatedAt = t
    }
    if (updatedAt === 0) {
      const created = parseOptionalTimestamp(detail.created_at ?? detail.createdAt ?? item.created_at ?? item.createdAt)
      updatedAt = created ?? (prev?.updatedAt || 0)
    }

    const assignee = resolvePerson(detail, item, ['assignee_name', 'assigneeName', 'assignee'], ['assignee_id', 'assigneeId'])
    const creator = resolvePerson(detail, item, ['creator_name', 'creatorName', 'creator', 'created_by'], ['created_by', 'createdBy', 'creator_id', 'creatorId'])
    const createdById =
      typeof detail.created_by === 'number'
        ? detail.created_by
        : typeof item.created_by === 'number'
          ? item.created_by
          : typeof detail.creator_id === 'number'
            ? detail.creator_id
            : typeof item.creator_id === 'number'
              ? item.creator_id
              : null
    const createdAtTs = parseOptionalTimestamp(detail.created_at ?? detail.createdAt ?? item.created_at ?? item.createdAt)
    const createdByMe = assigneeId !== null && createdById !== null && createdById === assigneeId
    let assignedByMe = false
    let hasCreatedHistory = false
    for (const h of history) {
      const hf = pickString(h, ['field']).toLowerCase()
      if (hf === 'created') hasCreatedHistory = true
      if ((hf === 'assignee' || hf === 'assignee_id') && assigneeId !== null) {
        const nv = h.new_value
        const hActorId = typeof h.actor_id === 'number' ? h.actor_id : null
        if (String(nv) === String(assigneeId) && hActorId === assigneeId) {
          assignedByMe = true
        }
      }
    }
    const ticketSelfAuthored = createdByMe || assignedByMe
    const firstDetailRead = detailsFetched && !detailBaselinedKeys.has(baseKey)
    if (firstDetailRead) {
      newlyBaselinedDetails.push(`kerjan:detail:${baseKey}`)
    }

    tickets.push({
      key: baseKey,
      title,
      state,
      provider: 'kerjan',
      statusBucket,
      tone: mapTicketTone(state),
      repo,
      url,
      ...(assignee ? { assignee } : {}),
      ...(creator ? { creator } : {}),
      updatedAt
    })

    // Always emit a stable per-ticket event (never status-dependent) so new tickets reaching me notify once
    // even when get_ticket fails or history includes a "created" row.
    const descForTicket = truncateText(redactSecrets(pickString(detail, ['description', 'summary']) || title, extraSecrets), 800)
    const isOldTicket = createdAtTs !== null && createdAtTs < Date.now() - 7 * 24 * 60 * 60 * 1000
    events.push({
      id: `kerjan:ticket:${baseKey}`,
      provider: 'kerjan',
      ticketKey: baseKey,
      kind: 'ticket',
      title: !isOldTicket && (createdByMe || hasCreatedHistory || createdAtTs !== null) ? 'New ticket' : 'Assigned to you',
      author: creator || 'Kerjan',
      subtitle: `${baseKey} · ${truncateText(title, 60)}`,
      body: descForTicket,
      url,
      repo,
      stateLabel: formatStatusLabel(state),
      stateTone: mapTicketTone(state),
      timestamp: createdAtTs ?? updatedAt,
      ...(ticketSelfAuthored ? { selfAuthored: true } : {})
    })

    for (let i = 0; i < comments.length; i++) {
      const c = comments[i]
      const cid = pickString(c, ['id', 'comment_id']) || `${updatedAt}-${i}`
      const rawAuthor =
        resolveMemberById(c, ['author_id', 'authorId', 'user_id', 'userId', 'created_by']) ||
        sanitizePersonName(pickString(c, ['author', 'author_name', 'user', 'name']), extraSecrets) ||
        'Unknown'
      const body = truncateText(
        redactSecrets(pickString(c, ['body', 'text', 'content', 'comment', 'message']), extraSecrets),
        1000
      )
      if (!body) continue
      const ts = parseOptionalTimestamp(c.created_at ?? c.createdAt ?? c.updated_at ?? c.timestamp) ?? updatedAt
      const cAuthorId =
        typeof c.author_id === 'number'
          ? c.author_id
          : typeof c.authorId === 'number'
            ? c.authorId
            : typeof c.user_id === 'number'
              ? c.user_id
              : null
      const selfAuthored = firstDetailRead || (assigneeId !== null && cAuthorId !== null && cAuthorId === assigneeId)
      events.push({
        id: `kerjan:comment:${baseKey}:${cid}`,
        provider: 'kerjan',
        ticketKey: baseKey,
        kind: 'comment',
        title: 'New comment',
        author: rawAuthor,
        subtitle: `${rawAuthor} · ${truncateText(title, 60)}`,
        body,
        url,
        repo,
        stateLabel: formatStatusLabel(state),
        stateTone: mapTicketTone(state),
        timestamp: ts,
        ...(selfAuthored ? { selfAuthored: true } : {})
      })
    }

    for (let i = 0; i < history.length; i++) {
      const h = history[i]
      const field = pickString(h, ['field']).toLowerCase()
      if (field === 'created') continue
      const hid = pickString(h, ['id', 'transition_id']) || `${pickString(h, ['new_value', 'to', 'status', 'new_status', 'state'])}-${i}`
      const actor =
        resolveMemberById(h, ['actor_id', 'actorId', 'author_id', 'authorId', 'changed_by_id', 'user_id']) ||
        sanitizePersonName(pickString(h, ['actor', 'actor_name', 'author', 'changed_by', 'user']), extraSecrets) ||
        'Unknown'
      const ts = parseOptionalTimestamp(h.created_at ?? h.changed_at ?? h.timestamp ?? h.at) ?? updatedAt
      const hActorId =
        typeof h.actor_id === 'number'
          ? h.actor_id
          : typeof h.actorId === 'number'
            ? h.actorId
            : null
      const selfAuthored = firstDetailRead || (assigneeId !== null && hActorId !== null && hActorId === assigneeId)
      const note = pickString(h, ['note', 'reason', 'comment'])

      if (!field || field === 'status') {
        const from = pickString(h, ['old_value', 'from', 'old_status', 'previous_status'])
        const to = pickString(h, ['new_value', 'to', 'new_status', 'status', 'state']) || state
        const fromLabel = formatStatusLabel(from)
        const toLabel = formatStatusLabel(to)
        const body = redactSecrets(
          [from ? `Status changed from ${fromLabel} to ${toLabel}.` : `Ticket status: ${toLabel}.`, note].filter(Boolean).join('\n'),
          extraSecrets
        )
        events.push({
          id: `kerjan:status:${baseKey}:${hid}`,
          provider: 'kerjan',
          ticketKey: baseKey,
          kind: 'status',
          title: `Status: ${toLabel}`,
          author: actor,
          subtitle: from ? `${fromLabel} → ${toLabel}` : `${baseKey} · ${toLabel}`,
          body,
          url,
          repo,
          stateLabel: toLabel,
          stateTone: mapTicketTone(to),
          timestamp: ts,
          ...(selfAuthored ? { selfAuthored: true } : {})
        })
      } else if (field === 'assignee' || field === 'assignee_id') {
        const rawNew = h.new_value
        const resolved =
          (typeof rawNew === 'number' && memberMap?.get(rawNew)) ||
          (typeof rawNew === 'string' && /^\d+$/.test(rawNew.trim()) && memberMap?.get(Number(rawNew.trim()))) ||
          sanitizePersonName(typeof rawNew === 'string' ? rawNew : undefined, extraSecrets) ||
          'Unassigned'
        const body = redactSecrets([`Assigned to ${resolved}.`, note].filter(Boolean).join('\n'), extraSecrets)
        events.push({
          id: `kerjan:status:${baseKey}:${hid}`,
          provider: 'kerjan',
          ticketKey: baseKey,
          kind: 'status',
          title: `Assigned to ${resolved}`,
          author: actor,
          subtitle: `${baseKey} · ${resolved}`,
          body,
          url,
          repo,
          stateLabel: formatStatusLabel(state),
          stateTone: mapTicketTone(state),
          timestamp: ts,
          ...(selfAuthored ? { selfAuthored: true } : {})
        })
      } else {
        const oldVal = pickString(h, ['old_value', 'from'])
        const newVal = pickString(h, ['new_value', 'to'])
        const fieldLabel = formatFieldLabel(field)
        const body = redactSecrets(
          [
            oldVal || newVal
              ? `Changed ${fieldLabel}${oldVal ? ` from ${oldVal}` : ''}${newVal ? ` to ${newVal}` : ''}.`
              : `Changed ${fieldLabel}.`,
            note
          ]
            .filter(Boolean)
            .join('\n'),
          extraSecrets
        )
        events.push({
          id: `kerjan:status:${baseKey}:${hid}`,
          provider: 'kerjan',
          ticketKey: baseKey,
          kind: 'status',
          title: `Changed ${fieldLabel}`,
          author: actor,
          subtitle: oldVal && newVal ? `${fieldLabel}: ${oldVal} → ${newVal}` : `${baseKey} · ${fieldLabel}`,
          body,
          url,
          repo,
          stateLabel: formatStatusLabel(state),
          stateTone: mapTicketTone(state),
          timestamp: ts,
          ...(selfAuthored ? { selfAuthored: true } : {})
        })
      }
    }

    if (!detailsFetched) {
      retainedTicketKeys.push(baseKey)
    }
  }

  const completedScopes = ['kerjan:v030:real-shapes']
  if (assigneeId !== null) completedScopes.push(`kerjan:assignee:${assigneeId}`)
  completedScopes.push(...newlyBaselinedDetails)

  return {
    tickets,
    events,
    notice: notices.length > 0 ? notices.join(' ') : null,
    completedScopes,
    ...(retainedTicketKeys.length > 0 ? { retainedTicketKeys } : {})
  }
}
