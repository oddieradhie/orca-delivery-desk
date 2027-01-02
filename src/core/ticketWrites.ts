import { createHash } from 'node:crypto'
import type {
  DeliverySettings,
  ProviderId,
  TicketAssigneeOption,
  TicketCommentInput,
  TicketDetailComment,
  TicketEditConflict,
  TicketEditFields,
  TicketEditInput,
  TicketRecord,
  TicketStatusInput,
  TicketWriteMeta,
  TicketWriteResult,
  TicketWriteSnapshot,
  TicketWriteStatusOption,
  WritableProviderId
} from '../protocol'
import { WRITABLE_PROVIDER_IDS } from '../protocol'
import { canonicalTicketKey, jiraTicketKey, linearTicketKey } from './keys'
import { redactSecrets, sanitizeErrorMessage, sanitizePersonName, truncateText, validateExternalLink, validateServiceUrl } from './security'
import { getDemoTicketDescription } from './ticketDetail'
import { formatStatusLabel } from './ticketStatus'
import { isAtlassianCloudUrl, validateJiraConfig } from '../providers/jira'
import { validateLinearConfig } from '../providers/linear'
import { parseMcpResponseBody, validateKerjanConfig, type KerjanAssigneeCache } from '../providers/kerjan'
import { ProviderHttpError, safeFetchText } from '../providers/http'

// The fields a demo row supplies: a work-view row or a stored ticket.
export type DemoRowSource = Partial<Pick<TicketRecord, 'title' | 'state' | 'assignee' | 'url' | 'updatedAt'>>

const LINEAR_ENDPOINT = 'https://api.linear.app/graphql'
const SAFE_KEY_RE = /^[A-Z0-9][A-Z0-9._:-]{0,63}$/
const JIRA_TIME_RE = /^\d+(?:\.\d+)?[wdhm](?:\s+\d+(?:\.\d+)?[wdhm])*$/i
const MAX_TITLE_LEN = 255
const MAX_DESC_LEN = 20_000
const MAX_COMMENT_LEN = 10_000

const EDIT_FIELD_LABELS: Record<keyof TicketEditFields, string> = {
  title: 'Title',
  description: 'Description',
  estimate: 'Estimate',
  assigneeId: 'Assignee'
}

export function isWritableProvider(p: unknown): p is WritableProviderId {
  return typeof p === 'string' && (WRITABLE_PROVIDER_IDS as readonly string[]).includes(p)
}

export function inferWritableProviderFromKey(key: string): WritableProviderId | null {
  const upper = canonicalTicketKey(key)
  if (upper.startsWith('GH:')) return null
  if (upper.startsWith('JIRA:')) return 'jira'
  if (upper.startsWith('LINEAR:')) return 'linear'
  if (!upper) return null
  return 'kerjan'
}

export function computeTicketBinding(provider: WritableProviderId, url: string, token: string, ticketKey: string): string {
  return createHash('sha256')
    .update([provider, url.trim(), token.trim(), canonicalTicketKey(ticketKey)].join('|'))
    .digest('hex')
    .slice(0, 16)
}

export function providerUrlForBinding(provider: WritableProviderId, settings: DeliverySettings): string {
  if (provider === 'kerjan') return settings.kerjanUrl.trim()
  if (provider === 'jira') return settings.jiraUrl.trim()
  return LINEAR_ENDPOINT
}

// --- Atlassian Document Format (ADF) helpers ---

export function adfHasRichContent(node: unknown): boolean {
  if (node === null || node === undefined) return false
  if (typeof node === 'string') return false
  if (typeof node !== 'object') return true
  const rec = node as { type?: unknown; content?: unknown; marks?: unknown }
  const t = rec.type
  if (t !== 'doc' && t !== 'paragraph' && t !== 'text' && t !== 'hardBreak') return true
  if (Array.isArray(rec.marks) && rec.marks.length > 0) return true
  if (Array.isArray(rec.content)) {
    for (const child of rec.content) {
      if (adfHasRichContent(child)) return true
    }
  }
  return false
}

export function adfToPlainText(node: unknown): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node !== 'object') return ''
  const rec = node as { type?: unknown; text?: unknown; content?: unknown }
  if (rec.type === 'text') return typeof rec.text === 'string' ? rec.text : ''
  if (rec.type === 'hardBreak') return '\n'
  if (rec.type === 'doc') {
    const blocks = Array.isArray(rec.content) ? rec.content : []
    return blocks.map((b) => adfToPlainText(b)).join('\n')
  }
  if (rec.type === 'paragraph') {
    const inlines = Array.isArray(rec.content) ? rec.content : []
    return inlines.map((n) => adfToPlainText(n)).join('')
  }
  return ''
}

export function plainTextToAdf(text: string): { type: 'doc'; version: 1; content: Array<{ type: 'paragraph'; content: Array<{ type: 'text'; text: string }> }> } {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : []
    }))
  }
}

// --- Error & validation helpers ---

function isTimeoutOrNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  if (err instanceof ProviderHttpError && err.status !== 0) return false
  return /abort|timeout|timed out|network|fetch failed|econnreset|socket|terminated|cancelled/i.test(msg)
}

export function mapWriteHttpError(
  err: unknown,
  secrets: string[]
): { code: NonNullable<TicketWriteResult['code']>; message: string } {
  if (err instanceof ProviderHttpError && err.status !== 0) {
    if (err.status === 401) return { code: 'unauthorized', message: 'Authentication failed (HTTP 401). Check your token in Settings.' }
    if (err.status === 403) return { code: 'forbidden', message: 'Permission denied (HTTP 403). Your token needs write access to update this ticket.' }
    if (err.status === 404) return { code: 'not_found', message: 'Ticket or endpoint not found (HTTP 404).' }
    if (err.status === 409) return { code: 'conflict', message: 'Conflict (HTTP 409). Someone else may have updated this ticket. Reload and try again.' }
    if (err.status === 422) return { code: 'validation', message: 'The server rejected the update (HTTP 422). Check your field values and try again.' }
    if (err.status === 429) return { code: 'rate_limited', message: 'Rate limited by the server (HTTP 429). Wait a moment and try again.' }
    return { code: 'error', message: redactSecrets(`Update failed (HTTP ${err.status}).`, secrets) }
  }
  if (isTimeoutOrNetworkError(err)) {
    return { code: 'unknown', message: 'The result is unknown, check the ticket.' }
  }
  return { code: 'error', message: sanitizeErrorMessage(err, secrets) }
}

function normFieldValue(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v)
}

function validateEstimateValue(provider: WritableProviderId, val: unknown): { ok: boolean; value?: number | string | null; error?: string } {
  if (val === null || val === undefined || val === '') return { ok: true, value: null }
  if (provider === 'jira' && typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed) return { ok: true, value: null }
    if (trimmed.length <= 32 && JIRA_TIME_RE.test(trimmed)) return { ok: true, value: trimmed }
    const num = Number(trimmed)
    if (Number.isFinite(num) && num >= 0 && num <= 10_000) return { ok: true, value: num }
    return { ok: false, error: 'Estimate must be a Jira duration (e.g. 2h 30m) or a non-negative number.' }
  }
  const num = typeof val === 'number' ? val : Number(String(val).trim())
  if (!Number.isFinite(num) || num < 0 || num > 10_000) {
    return { ok: false, error: 'Estimate must be a non-negative number up to 10000.' }
  }
  if (provider === 'linear' && !Number.isInteger(num)) {
    return { ok: false, error: 'Linear estimate must be a whole number.' }
  }
  return { ok: true, value: num }
}

function statusEventIdFor(provider: WritableProviderId, ticketKey: string, updatedAt: number | undefined): string | null {
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0) return null
  if (provider === 'jira') return `jira:status:${rawJiraKey(ticketKey)}:${updatedAt}`
  if (provider === 'linear') return `linear:status:${ticketKey.replace(/^LINEAR:/i, '')}:${updatedAt}`
  return null
}

function computeChangedFields(expected: TicketEditFields, changes: TicketEditFields): Array<keyof TicketEditFields> {
  const keys: Array<keyof TicketEditFields> = ['title', 'description', 'estimate', 'assigneeId']
  return keys.filter((k) => k in changes && normFieldValue(changes[k]) !== normFieldValue(expected[k]))
}

function detectConflicts(
  changed: Array<keyof TicketEditFields>,
  expected: TicketEditFields,
  changes: TicketEditFields,
  current: TicketWriteSnapshot
): TicketEditConflict[] {
  const currentMap: TicketEditFields = {
    title: current.title,
    description: current.description,
    estimate: current.estimate,
    assigneeId: current.assigneeId
  }
  const conflicts: TicketEditConflict[] = []
  for (const field of changed) {
    const expStr = normFieldValue(expected[field])
    const curStr = normFieldValue(currentMap[field])
    if (expStr !== curStr) {
      conflicts.push({
        field,
        label: EDIT_FIELD_LABELS[field],
        expected: expStr,
        current: curStr,
        yours: normFieldValue(changes[field])
      })
    }
  }
  return conflicts
}

function buildKerjanStatusOptions(
  kind: string | undefined,
  currentState: string,
  assigneeId: string | null,
  myId: number | null
): { canChangeStatus: boolean; statusBlockedReason?: string; options: TicketWriteStatusOption[] } {
  const k = (kind ?? 'task').toLowerCase()
  if (k !== 'task') {
    return { canChangeStatus: false, statusBlockedReason: 'Only tasks can change status in Kerjan.', options: [] }
  }
  const st = currentState.trim().toLowerCase()
  if (st === 'done') {
    return { canChangeStatus: false, statusBlockedReason: 'Done is final in Kerjan.', options: [] }
  }
  const myStr = myId !== null ? String(myId) : null
  if (assigneeId && myStr && assigneeId !== myStr) {
    return { canChangeStatus: false, statusBlockedReason: 'Only the assignee can move an assigned task in Kerjan.', options: [] }
  }
  if (st === 'todo' || st === 'to do' || st === 'open') {
    return {
      canChangeStatus: true,
      options: [{ id: 'in_progress', label: 'In progress', category: 'in_progress' }]
    }
  }
  if (st === 'in_progress' || st === 'in progress') {
    const options: TicketWriteStatusOption[] = [{ id: 'todo', label: 'To do', category: 'todo' }]
    if (!assigneeId) {
      options.push({
        id: 'done',
        label: 'Done',
        category: 'done',
        confirmFinal: true,
        requiresExtraFields: true,
        blockedReason: 'Assign the task before marking it Done.'
      })
    } else {
      options.push({ id: 'done', label: 'Done', category: 'done', confirmFinal: true })
    }
    return { canChangeStatus: true, options }
  }
  return { canChangeStatus: false, statusBlockedReason: `No Kerjan transitions available from "${formatStatusLabel(currentState)}".`, options: [] }
}

// --- Demo write store (never touches network) ---

export class DemoTicketWriteStore {
  private tickets = new Map<string, TicketWriteSnapshot>()
  private commentsByKey = new Map<string, TicketDetailComment[]>()
  private descriptionEdited = new Set<string>()
  private assignees: TicketAssigneeOption[] = [
    { id: 'me', name: 'Alex Rivera' },
    { id: 'taylor', name: 'Taylor Lin' },
    { id: 'u2', name: 'Sarah Chen' },
    { id: 'u3', name: 'Dana Kim' }
  ]

  getExtraComments(ticketKey: string): TicketDetailComment[] {
    return (this.commentsByKey.get(canonicalTicketKey(ticketKey)) ?? []).slice()
  }

  getEditedDescription(ticketKey: string): string | undefined {
    const key = canonicalTicketKey(ticketKey)
    if (!this.descriptionEdited.has(key)) return undefined
    return this.tickets.get(key)?.description
  }

  // The assignee the demo write store holds for a ticket: a name, null (Unassigned), or undefined when never written or seeded.
  getWrittenAssignee(ticketKey: string): string | null | undefined {
    const snap = this.tickets.get(canonicalTicketKey(ticketKey))
    if (!snap) return undefined
    return snap.assigneeId ? snap.assigneeName ?? null : null
  }

  private assigneeIdForName(name: string | undefined): string | null {
    if (!name) return null
    return this.assignees.find((a) => a.name === name)?.id ?? null
  }

  getOrSeed(ticketKey: string, provider: WritableProviderId, fallback?: DemoRowSource): TicketWriteSnapshot {
    const key = canonicalTicketKey(ticketKey)
    const existing = this.tickets.get(key)
    if (existing) return existing
    const rawState = fallback?.state ?? 'To do'
    const snap: TicketWriteSnapshot = {
      key,
      provider,
      title: fallback?.title ?? key,
      description: getDemoTicketDescription(key),
      descriptionEditable: true,
      state: provider === 'kerjan' ? rawState.toLowerCase().replace(/\s+/g, '_') : rawState,
      estimate: provider === 'kerjan' ? 4 : 3,
      estimateSupported: true,
      estimateLabel: provider === 'kerjan' ? 'Estimate (hours)' : provider === 'jira' ? 'Story points' : 'Estimate (points)',
      // The form selects by id, so the id is looked up from the row's name (null when the row is unassigned).
      assigneeId: this.assigneeIdForName(fallback ? fallback.assignee : 'Alex Rivera'),
      assigneeName: fallback ? fallback.assignee : 'Alex Rivera',
      assigneeSupported: true,
      unassignAllowed: provider !== 'kerjan' || rawState.toLowerCase() === 'to do' || rawState.toLowerCase() === 'todo',
      ...(provider === 'kerjan' ? { kind: 'task' } : {}),
      ...(fallback?.url ? { url: fallback.url } : {}),
      updatedAt: fallback?.updatedAt ?? Date.now()
    }
    this.tickets.set(key, snap)
    return snap
  }

  getMeta(ticketKey: string, provider: WritableProviderId, fallback?: DemoRowSource): TicketWriteMeta {
    const snap = this.getOrSeed(ticketKey, provider, fallback)
    const binding = computeTicketBinding(provider, 'demo://local', 'demo', snap.key)
    if (provider === 'kerjan') {
      const st = buildKerjanStatusOptions(snap.kind, snap.state, snap.assigneeId, null)
      return {
        ok: true,
        binding,
        ticket: snap,
        canChangeStatus: st.canChangeStatus,
        ...(st.statusBlockedReason ? { statusBlockedReason: st.statusBlockedReason } : {}),
        statusOptions: st.options,
        canComment: true,
        canEdit: true,
        assignees: this.assignees,
        mode: 'demo'
      }
    }
    if (provider === 'jira') {
      return {
        ok: true,
        binding,
        ticket: snap,
        canChangeStatus: true,
        statusOptions: [
          { id: '11', label: 'To Do', category: 'todo' },
          { id: '21', label: 'In Progress', category: 'in_progress' },
          { id: '31', label: 'Done', category: 'done' },
          { id: '41', label: 'Blocked (needs reason)', category: 'other', requiresExtraFields: true, blockedReason: 'This transition requires extra fields. Complete it in Jira.' }
        ],
        canComment: true,
        canEdit: true,
        assignees: this.assignees,
        mode: 'demo'
      }
    }
    return {
      ok: true,
      binding,
      ticket: snap,
      canChangeStatus: true,
      statusOptions: [
        { id: 'lin-todo', label: 'Todo', category: 'todo' },
        { id: 'lin-prog', label: 'In Progress', category: 'in_progress' },
        { id: 'lin-rev', label: 'In Review', category: 'review' },
        { id: 'lin-done', label: 'Done', category: 'done' }
      ],
      canComment: true,
      canEdit: true,
      assignees: this.assignees,
      mode: 'demo'
    }
  }

  updateStatus(input: TicketStatusInput, fallback?: DemoRowSource): TicketWriteResult {
    const meta = this.getMeta(input.ticketKey, input.provider, fallback)
    if (input.binding !== meta.binding) {
      return { ok: false, code: 'binding_mismatch', message: 'The source changed since this form opened. Reopen the ticket and try again.' }
    }
    const opt = meta.statusOptions.find((o) => o.id === input.statusId)
    if (!opt || !meta.canChangeStatus) {
      return { ok: false, code: 'validation', message: meta.statusBlockedReason ?? 'That status transition is not allowed.' }
    }
    if (opt.requiresExtraFields) {
      return { ok: false, code: 'validation', message: opt.blockedReason ?? 'This transition requires extra fields.' }
    }
    if (opt.confirmFinal && !input.confirmFinal) {
      return { ok: false, code: 'validation', message: 'Confirm before marking a Kerjan task Done (Done is final).' }
    }
    const cur = this.getOrSeed(input.ticketKey, input.provider, fallback)
    const nextState = input.provider === 'kerjan' ? opt.id : opt.label
    const next: TicketWriteSnapshot = {
      ...cur,
      state: nextState,
      unassignAllowed: input.provider !== 'kerjan' || nextState === 'todo',
      updatedAt: Date.now()
    }
    this.tickets.set(cur.key, next)
    return {
      ok: true,
      message: `Status updated to ${formatStatusLabel(opt.label)} (demo).`,
      ticket: next,
      statusOptions: this.getMeta(cur.key, input.provider, fallback).statusOptions
    }
  }

  addComment(input: TicketCommentInput, fallback?: DemoRowSource): TicketWriteResult {
    const meta = this.getMeta(input.ticketKey, input.provider, fallback)
    if (input.binding !== meta.binding) {
      return { ok: false, code: 'binding_mismatch', message: 'The source changed since this form opened. Reopen the ticket and try again.' }
    }
    const cur = this.getOrSeed(input.ticketKey, input.provider, fallback)
    const now = Date.now()
    const next: TicketWriteSnapshot = { ...cur, updatedAt: now }
    this.tickets.set(cur.key, next)
    const existing = this.commentsByKey.get(cur.key) ?? []
    this.commentsByKey.set(cur.key, [
      ...existing,
      {
        id: `demo-added-${existing.length + 1}`,
        author: 'Alex Rivera',
        createdAt: now,
        body: String(input.body ?? '').trim()
      }
    ])
    return { ok: true, message: 'Comment added (demo).', ticket: next }
  }

  editTicket(input: TicketEditInput, fallback?: DemoRowSource): TicketWriteResult {
    const meta = this.getMeta(input.ticketKey, input.provider, fallback)
    if (input.binding !== meta.binding) {
      return { ok: false, code: 'binding_mismatch', message: 'The source changed since this form opened. Reopen the ticket and try again.' }
    }
    const cur = this.getOrSeed(input.ticketKey, input.provider, fallback)
    const changed = computeChangedFields(input.expected, input.changes)
    if (changed.length === 0) return { ok: true, message: 'No changes to save.', ticket: cur, savedFields: [] }
    if (!input.forceOverwrite) {
      const conflicts = detectConflicts(changed, input.expected, input.changes, cur)
      if (conflicts.length > 0) {
        return {
          ok: false,
          code: 'conflict',
          message: 'Someone else changed one or more fields since you opened the form.',
          conflicts,
          ticket: cur
        }
      }
    }
    const next: TicketWriteSnapshot = { ...cur, updatedAt: Date.now() }
    for (const f of changed) {
      if (f === 'title') next.title = String(input.changes.title ?? '').trim()
      if (f === 'description') {
        next.description = String(input.changes.description ?? '')
        this.descriptionEdited.add(cur.key)
      }
      if (f === 'estimate') next.estimate = input.changes.estimate === '' ? null : (input.changes.estimate ?? null)
      if (f === 'assigneeId') {
        const aId = input.changes.assigneeId ?? null
        if (input.provider === 'kerjan' && aId === null && cur.state !== 'todo') {
          return { ok: false, code: 'validation', message: 'Unassigning a Kerjan task is only allowed while it is in To do.' }
        }
        next.assigneeId = aId
        next.assigneeName = aId ? this.assignees.find((a) => a.id === aId)?.name ?? aId : undefined
      }
    }
    this.tickets.set(cur.key, next)
    return { ok: true, message: `Saved ${changed.map((c) => EDIT_FIELD_LABELS[c]).join(', ')} (demo).`, ticket: next, savedFields: changed }
  }
}

// --- Live context ---

export interface LiveTicketWriteContext {
  settings: DeliverySettings
  secrets: Record<ProviderId, string | null>
  bindingErrors: Partial<Record<ProviderId, string>>
  kerjanAssigneeCache?: KerjanAssigneeCache
  fetchImpl?: typeof fetch
}

function validateBasicWriteTarget(provider: unknown, ticketKey: unknown): { ok: true; provider: WritableProviderId; key: string } | { ok: false; code: 'unsupported_provider' | 'invalid_input'; message: string } {
  if (!isWritableProvider(provider)) {
    return { ok: false, code: 'unsupported_provider', message: 'Only Kerjan, Jira, and Linear tickets can be updated.' }
  }
  const key = canonicalTicketKey(String(ticketKey ?? ''))
  if (!key || !SAFE_KEY_RE.test(key)) {
    return { ok: false, code: 'invalid_input', message: 'Ticket key is invalid.' }
  }
  return { ok: true, provider, key }
}

function checkProviderConfigAndBinding(
  ctx: LiveTicketWriteContext,
  provider: WritableProviderId,
  key: string,
  expectedBinding?: string
): { ok: true; token: string; url: string; origin: string; binding: string } | { ok: false; code: 'unconfigured' | 'binding_mismatch'; message: string } {
  const token = ctx.secrets[provider]?.trim() ?? ''
  const hasSecret = Boolean(token)
  const cfg =
    provider === 'kerjan'
      ? validateKerjanConfig(ctx.settings, hasSecret)
      : provider === 'jira'
        ? validateJiraConfig(ctx.settings, hasSecret)
        : validateLinearConfig(ctx.settings, hasSecret)
  if (!cfg.ok) return { ok: false, code: 'unconfigured', message: cfg.reason ?? `${provider} is not configured.` }
  if (ctx.bindingErrors[provider]) {
    return { ok: false, code: 'unconfigured', message: ctx.bindingErrors[provider]! }
  }
  const rawUrl = providerUrlForBinding(provider, ctx.settings)
  const urlCheck = validateServiceUrl(rawUrl, {
    httpsOnly: provider !== 'kerjan',
    allowLocalHttp: provider === 'kerjan' ? ctx.settings.allowLocalHttp : false,
    allowPrivateHttp: provider === 'kerjan' ? ctx.settings.allowPrivateHttp : false,
    label: `${provider} URL`
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { ok: false, code: 'unconfigured', message: urlCheck.error ?? `${provider} URL is invalid.` }
  }
  if (provider === 'jira' && !isAtlassianCloudUrl(urlCheck.url)) {
    return { ok: false, code: 'unconfigured', message: 'Jira updates are supported only for Atlassian Cloud URLs.' }
  }
  const binding = computeTicketBinding(provider, urlCheck.url, token, key)
  if (expectedBinding !== undefined && expectedBinding !== binding) {
    return {
      ok: false,
      code: 'binding_mismatch',
      message: 'The source, server URL, or token changed since this form opened. Reopen the ticket and try again.'
    }
  }
  return { ok: true, token, url: urlCheck.url, origin: urlCheck.origin, binding }
}

// --- Kerjan MCP write client ---

async function createKerjanClient(ctx: LiveTicketWriteContext, url: string, origin: string, token: string) {
  const extraSecrets = [token]
  let rpcId = 1
  let sessionId: string | null = null
  const sendRpc = async (method: string, params?: Record<string, unknown>, isWrite = false): Promise<Record<string, unknown>> => {
    const id = rpcId++
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': '2025-03-26'
    }
    if (sessionId) headers['Mcp-Session-Id'] = sessionId
    const res = await safeFetchText(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
      expectedOrigin: origin,
      timeoutMs: isWrite ? 15_000 : 12_000,
      maxBytes: 2 * 1024 * 1024,
      extraSecrets,
      fetchImpl: ctx.fetchImpl
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) sessionId = sid
    if (res.truncated) throw new Error('Kerjan response exceeded the safe size limit.')
    return parseMcpResponseBody(res.text, res.headers.get('content-type'), id) as Record<string, unknown>
  }
  const unwrap = (rpc: Record<string, unknown>): unknown => {
    if (rpc.error && typeof rpc.error === 'object') {
      const e = rpc.error as { code?: number; message?: string }
      const msg = redactSecrets(String(e.message ?? 'MCP error'), extraSecrets)
      throw new Error(msg)
    }
    const result = (rpc.result ?? rpc) as Record<string, unknown>
    if (result.isError === true) {
      const txt = Array.isArray(result.content)
        ? result.content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join(' ').trim()
        : ''
      throw new Error(redactSecrets(txt || 'Kerjan rejected the tool call.', extraSecrets))
    }
    if (result.structuredContent !== undefined) return result.structuredContent
    if (Array.isArray(result.content)) {
      const txt = result.content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n').trim()
      if (txt) return JSON.parse(txt)
    }
    return result
  }

  await sendRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'delivery-desk', version: '0.3.10' } })
  const toolsList = unwrap(await sendRpc('tools/list')) as { tools?: Array<{ name?: string; inputSchema?: { properties?: Record<string, unknown> } }> }
  const toolMap = new Map<string, Record<string, { type?: string | string[] }>>()
  for (const t of Array.isArray(toolsList?.tools) ? toolsList.tools : []) {
    if (t?.name) toolMap.set(t.name, (t.inputSchema?.properties ?? {}) as Record<string, { type?: string | string[] }>)
  }

  const pickKeyArg = (toolName: string): string => {
    const props = toolMap.get(toolName) ?? {}
    if ('key' in props) return 'key'
    if ('ticket_key' in props) return 'ticket_key'
    return 'key'
  }

  const estimateAllowsNull = (): boolean => {
    const prop = toolMap.get('set_estimate')?.estimate
    if (!prop || !prop.type) return false
    return Array.isArray(prop.type) ? prop.type.includes('null') : prop.type === 'null'
  }

  let myId: number | null = ctx.kerjanAssigneeCache?.get(url, token) ?? null
  if (myId === null && toolMap.has('whoami')) {
    const me = unwrap(await sendRpc('tools/call', { name: 'whoami', arguments: {} })) as { id?: unknown }
    if (typeof me?.id === 'number' && Number.isSafeInteger(me.id) && me.id > 0) {
      myId = me.id
      ctx.kerjanAssigneeCache?.set(url, token, myId)
    }
  }

  let assignees: TicketAssigneeOption[] = []
  let memberMap: Map<number, string> = ctx.kerjanAssigneeCache?.getMembers(url, token) ?? new Map()
  if (memberMap.size === 0 && toolMap.has('list_members')) {
    try {
      const rawM = unwrap(await sendRpc('tools/call', { name: 'list_members', arguments: {} })) as unknown
      const arr = Array.isArray(rawM) ? rawM : rawM && typeof rawM === 'object' && Array.isArray((rawM as { members?: unknown }).members) ? (rawM as { members: unknown[] }).members : []
      const next = new Map<number, string>()
      for (const m of arr) {
        if (!m || typeof m !== 'object') continue
        const rec = m as { id?: unknown; name?: unknown }
        const n = sanitizePersonName(rec.name, extraSecrets)
        if (typeof rec.id === 'number' && n) next.set(rec.id, n)
      }
      memberMap = next
      ctx.kerjanAssigneeCache?.setMembers(url, token, next)
    } catch {
      // Optional metadata; do not block ticket writes if list_members fails.
    }
  }
  assignees = Array.from(memberMap.entries()).map(([id, name]) => ({ id: String(id), name }))

  const getTicket = async (key: string): Promise<TicketWriteSnapshot> => {
    const argName = pickKeyArg('get_ticket')
    const raw = unwrap(await sendRpc('tools/call', { name: 'get_ticket', arguments: { [argName]: key } })) as Record<string, unknown>
    const rec = raw && typeof raw.ticket === 'object' && raw.ticket !== null ? (raw.ticket as Record<string, unknown>) : raw
    const aIdNum = typeof rec.assignee_id === 'number' ? rec.assignee_id : null
    const state = String(rec.status ?? rec.state ?? 'todo').trim() || 'todo'
    const est = typeof rec.estimate === 'number' && Number.isFinite(rec.estimate) ? rec.estimate : null
    return {
      key: canonicalTicketKey(String(rec.key ?? key)),
      provider: 'kerjan',
      title: truncateText(redactSecrets(String(rec.title ?? key), extraSecrets), MAX_TITLE_LEN),
      description: String(rec.description ?? ''),
      descriptionEditable: toolMap.has('update_ticket'),
      state,
      estimate: est,
      estimateSupported: toolMap.has('set_estimate'),
      estimateAllowClear: estimateAllowsNull(),
      estimateLabel: 'Estimate (hours)',
      assigneeId: aIdNum !== null ? String(aIdNum) : null,
      assigneeName: sanitizePersonName(rec.assignee_name ?? (aIdNum !== null ? memberMap.get(aIdNum) : undefined), extraSecrets),
      assigneeSupported: toolMap.has('set_assignee'),
      unassignAllowed: state.toLowerCase() === 'todo',
      kind: typeof rec.kind === 'string' ? rec.kind : 'task',
      url: validateExternalLink(typeof rec.url === 'string' ? rec.url : undefined),
      updatedAt: typeof rec.updated_at === 'string' ? Date.parse(rec.updated_at) || Date.now() : Date.now()
    }
  }

  return { sendRpc, unwrap, toolMap, pickKeyArg, estimateAllowsNull, myId, assignees, getTicket, extraSecrets }
}

// --- Jira Cloud REST v3 write helpers ---

function jiraHeaders(email: string, token: string): { headers: Record<string, string>; extraSecrets: string[] } {
  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
  return {
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: auth },
    extraSecrets: [token, auth]
  }
}

function rawJiraKey(key: string): string {
  return key.replace(/^JIRA:/i, '')
}

function findJiraEstimateField(editFields: Record<string, { name?: string; schema?: { type?: string; custom?: string } }>): { fieldId: string; label: string; isTimeTracking: boolean } | null {
  for (const [id, meta] of Object.entries(editFields)) {
    const name = String(meta?.name ?? '').toLowerCase()
    if (meta?.schema?.type === 'number' && /story\s*point|estimate/.test(name)) {
      return { fieldId: id, label: meta?.name || 'Story points', isTimeTracking: false }
    }
  }
  if (editFields.timetracking) {
    return { fieldId: 'timetracking', label: 'Original estimate (e.g. 2h 30m)', isTimeTracking: true }
  }
  return null
}

async function fetchJiraWriteState(ctx: LiveTicketWriteContext, url: string, origin: string, token: string, key: string) {
  const issueKey = rawJiraKey(key)
  const { headers, extraSecrets } = jiraHeaders(ctx.settings.jiraEmail.trim(), token)
  const editMetaRes = await safeFetchText(`${url}/rest/api/3/issue/${encodeURIComponent(issueKey)}/editmeta`, {
    method: 'GET',
    headers,
    expectedOrigin: origin,
    timeoutMs: 12_000,
    extraSecrets,
    fetchImpl: ctx.fetchImpl
  })
  const editMeta = JSON.parse(editMetaRes.text) as { fields?: Record<string, { name?: string; schema?: { type?: string; custom?: string } }> }
  const editFields = editMeta.fields ?? {}
  const estField = findJiraEstimateField(editFields)

  const fieldsList = ['summary', 'description', 'status', 'assignee', 'updated', ...(estField ? [estField.fieldId] : [])]
  const issueRes = await safeFetchText(`${url}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${fieldsList.join(',')}`, {
    method: 'GET',
    headers,
    expectedOrigin: origin,
    timeoutMs: 12_000,
    extraSecrets,
    fetchImpl: ctx.fetchImpl
  })
  const issue = JSON.parse(issueRes.text) as { key?: string; fields?: Record<string, unknown> }
  const f = issue.fields ?? {}
  const rich = adfHasRichContent(f.description)
  const assigneeObj = f.assignee as { accountId?: string; displayName?: string } | null | undefined
  const statusObj = f.status as { name?: string } | undefined
  const estVal = estField
    ? estField.isTimeTracking
      ? ((f.timetracking as { originalEstimate?: string } | undefined)?.originalEstimate ?? null)
      : (typeof f[estField.fieldId] === 'number' ? (f[estField.fieldId] as number) : null)
    : null

  const ticket: TicketWriteSnapshot = {
    key: jiraTicketKey(issue.key ?? issueKey),
    provider: 'jira',
    title: String(f.summary ?? issueKey),
    description: rich ? '' : adfToPlainText(f.description),
    descriptionEditable: Boolean(editFields.description) && !rich,
    ...(rich ? { descriptionBlockedReason: 'This Jira description contains rich formatting (tables, media, mentions, or panels). Edit it directly in Jira.' } : {}),
    state: String(statusObj?.name ?? 'Open'),
    estimate: estVal,
    estimateSupported: Boolean(estField),
    ...(estField ? { estimateLabel: estField.label, estimateFieldId: estField.fieldId } : {}),
    assigneeId: assigneeObj?.accountId ?? null,
    assigneeName: sanitizePersonName(assigneeObj?.displayName, extraSecrets),
    assigneeSupported: Boolean(editFields.assignee),
    unassignAllowed: true,
    url: validateExternalLink(`${url}/browse/${encodeURIComponent(issueKey)}`),
    updatedAt: typeof f.updated === 'string' ? Date.parse(f.updated) || Date.now() : Date.now()
  }

  const trRes = await safeFetchText(`${url}/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions?expand=transitions.fields`, {
    method: 'GET',
    headers,
    expectedOrigin: origin,
    timeoutMs: 12_000,
    extraSecrets,
    fetchImpl: ctx.fetchImpl
  })
  const trJson = JSON.parse(trRes.text) as { transitions?: Array<{ id?: string; name?: string; hasScreen?: boolean; to?: { name?: string; statusCategory?: { key?: string } }; fields?: Record<string, { required?: boolean }> }> }
  const statusOptions: TicketWriteStatusOption[] = (Array.isArray(trJson.transitions) ? trJson.transitions : [])
    .filter((t): t is { id: string; name?: string; hasScreen?: boolean; to?: { name?: string; statusCategory?: { key?: string } }; fields?: Record<string, { required?: boolean }> } => Boolean(t?.id))
    .map((t) => {
      const needsFields = Boolean(t.hasScreen) || Object.values(t.fields ?? {}).some((fm) => fm?.required === true)
      const catKey = t.to?.statusCategory?.key
      const category: TicketWriteStatusOption['category'] = catKey === 'done' ? 'done' : catKey === 'new' ? 'todo' : catKey === 'indeterminate' ? 'in_progress' : 'other'
      return {
        id: String(t.id),
        label: String(t.name ?? t.to?.name ?? t.id),
        category,
        ...(needsFields
          ? { requiresExtraFields: true, blockedReason: 'This transition requires extra fields. Complete it in Jira.' }
          : {})
      }
    })

  let assignees: TicketAssigneeOption[] = []
  if (editFields.assignee) {
    try {
      const uRes = await safeFetchText(`${url}/rest/api/3/user/assignable/search?issueKey=${encodeURIComponent(issueKey)}&maxResults=50`, {
        method: 'GET',
        headers,
        expectedOrigin: origin,
        timeoutMs: 12_000,
        extraSecrets,
        fetchImpl: ctx.fetchImpl
      })
      const uArr = JSON.parse(uRes.text) as Array<{ accountId?: string; displayName?: string }>
      if (Array.isArray(uArr)) {
        assignees = uArr
          .filter((u): u is { accountId: string; displayName?: string } => Boolean(u?.accountId))
          .map((u) => ({ id: u.accountId, name: sanitizePersonName(u.displayName, extraSecrets) || u.accountId }))
      }
    } catch {
      // Optional assignable users lookup
    }
  }

  return { ticket, statusOptions, assignees, editFields, estField, headers, extraSecrets, issueKey }
}

// --- Linear GraphQL write helpers ---

function rawLinearKey(key: string): string {
  return key.replace(/^LINEAR:/i, '')
}

async function fetchLinearWriteState(ctx: LiveTicketWriteContext, token: string, key: string) {
  const identifier = rawLinearKey(key)
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: token }
  const extraSecrets = [token]
  const res = await safeFetchText(LINEAR_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `query DeliveryIssueForWrite($id: String!) {
        issue(id: $id) {
          id identifier title description estimate url updatedAt
          state { id name type }
          assignee { id name }
          team {
            id key name issueEstimationType
            states { nodes { id name type position } }
            members(first: 50) { nodes { id name active } }
          }
        }
      }`,
      variables: { id: identifier }
    }),
    expectedOrigin: 'https://api.linear.app',
    timeoutMs: 12_000,
    extraSecrets,
    fetchImpl: ctx.fetchImpl
  })
  const parsed = JSON.parse(res.text) as {
    errors?: Array<{ message?: string }>
    data?: {
      issue?: {
        id: string
        identifier: string
        title: string
        description?: string | null
        estimate?: number | null
        url?: string
        updatedAt?: string
        state?: { id?: string; name?: string; type?: string }
        assignee?: { id?: string; name?: string } | null
        team?: {
          issueEstimationType?: string
          states?: { nodes?: Array<{ id: string; name: string; type?: string; position?: number }> }
          members?: { nodes?: Array<{ id: string; name?: string; active?: boolean }> }
        }
      } | null
    }
  }
  if (parsed.errors && parsed.errors.length > 0) {
    throw new Error(redactSecrets(parsed.errors[0].message ?? 'Linear GraphQL error', extraSecrets))
  }
  const issue = parsed.data?.issue
  if (!issue?.id) {
    throw new ProviderHttpError('Linear issue not found.', 404)
  }
  const estType = issue.team?.issueEstimationType ?? 'notUsed'
  const estSupported = estType !== 'notUsed'
  const ticket: TicketWriteSnapshot = {
    key: linearTicketKey(issue.identifier || identifier),
    provider: 'linear',
    title: String(issue.title ?? identifier),
    description: String(issue.description ?? ''),
    descriptionEditable: true,
    state: String(issue.state?.name ?? 'Open'),
    estimate: typeof issue.estimate === 'number' ? issue.estimate : null,
    estimateSupported: estSupported,
    ...(estSupported ? { estimateLabel: 'Estimate (points)' } : {}),
    assigneeId: issue.assignee?.id ?? null,
    assigneeName: sanitizePersonName(issue.assignee?.name, extraSecrets),
    assigneeSupported: true,
    unassignAllowed: true,
    url: validateExternalLink(issue.url),
    updatedAt: issue.updatedAt ? Date.parse(issue.updatedAt) || Date.now() : Date.now()
  }
  const statusOptions: TicketWriteStatusOption[] = (issue.team?.states?.nodes ?? [])
    .filter((s) => s && s.id && s.type !== 'canceled')
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((s) => {
      const t = s.type ?? ''
      const category: TicketWriteStatusOption['category'] = t === 'completed' ? 'done' : t === 'started' ? 'in_progress' : t === 'unstarted' || t === 'backlog' || t === 'triage' ? 'todo' : 'other'
      return { id: s.id, label: s.name, category }
    })
  const assignees: TicketAssigneeOption[] = (issue.team?.members?.nodes ?? [])
    .filter((m) => m && m.id && m.active !== false)
    .map((m) => ({ id: m.id, name: sanitizePersonName(m.name, extraSecrets) || m.id }))
  return { issue, ticket, statusOptions, assignees, headers, extraSecrets }
}

// --- Public live operations ---

export async function getLiveTicketWriteMeta(
  ctx: LiveTicketWriteContext,
  ticketKey: string,
  requestedProvider?: ProviderId
): Promise<TicketWriteMeta> {
  if (!ctx.settings.allowTicketWrites) {
    return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.', canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: 'live' }
  }
  const prov = requestedProvider ?? inferWritableProviderFromKey(ticketKey)
  const check = validateBasicWriteTarget(prov, ticketKey)
  if (!check.ok) {
    return { ok: false, code: check.code, message: check.message, canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: 'live' }
  }
  const cfg = checkProviderConfigAndBinding(ctx, check.provider, check.key)
  if (!cfg.ok) {
    return { ok: false, code: cfg.code === 'unconfigured' ? 'unconfigured' : 'binding_error', message: cfg.message, canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: 'live' }
  }
  const secrets = [cfg.token]
  try {
    if (check.provider === 'kerjan') {
      const c = await createKerjanClient(ctx, cfg.url, cfg.origin, cfg.token)
      const ticket = await c.getTicket(check.key)
      const st = buildKerjanStatusOptions(ticket.kind, ticket.state, ticket.assigneeId, c.myId)
      const canMove = st.canChangeStatus && c.toolMap.has('move_task')
      return {
        ok: true,
        binding: cfg.binding,
        ticket,
        canChangeStatus: canMove,
        ...(canMove ? {} : { statusBlockedReason: st.statusBlockedReason ?? 'Kerjan server does not advertise move_task.' }),
        statusOptions: canMove ? st.options : [],
        canComment: c.toolMap.has('add_comment'),
        canEdit: c.toolMap.has('update_ticket') || c.toolMap.has('set_estimate') || c.toolMap.has('set_assignee'),
        assignees: c.assignees,
        mode: 'live'
      }
    }
    if (check.provider === 'jira') {
      const data = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, check.key)
      return {
        ok: true,
        binding: cfg.binding,
        ticket: data.ticket,
        canChangeStatus: data.statusOptions.length > 0,
        statusOptions: data.statusOptions,
        canComment: true,
        canEdit: true,
        assignees: data.assignees,
        mode: 'live'
      }
    }
    const data = await fetchLinearWriteState(ctx, cfg.token, check.key)
    return {
      ok: true,
      binding: cfg.binding,
      ticket: data.ticket,
      canChangeStatus: data.statusOptions.length > 0,
      statusOptions: data.statusOptions,
      canComment: true,
      canEdit: true,
      assignees: data.assignees,
      mode: 'live'
    }
  } catch (err) {
    const mapped = mapWriteHttpError(err, secrets)
    const metaCode: TicketWriteMeta['code'] =
      mapped.code === 'unauthorized' || mapped.code === 'forbidden' || mapped.code === 'not_found' || mapped.code === 'rate_limited'
        ? mapped.code
        : 'error'
    return { ok: false, code: metaCode, message: mapped.message, canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: 'live' }
  }
}

export async function updateLiveTicketStatus(
  ctx: LiveTicketWriteContext,
  input: TicketStatusInput
): Promise<TicketWriteResult> {
  if (!ctx.settings.allowTicketWrites) {
    return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.' }
  }
  const target = validateBasicWriteTarget(input?.provider, input?.ticketKey)
  if (!target.ok) return target
  const statusId = String(input?.statusId ?? '').trim()
  if (!statusId || statusId.length > 100) {
    return { ok: false, code: 'invalid_input', message: 'Status selection is required.' }
  }
  const cfg = checkProviderConfigAndBinding(ctx, target.provider, target.key, input?.binding)
  if (!cfg.ok) return cfg
  const secrets = [cfg.token]

  try {
    if (target.provider === 'kerjan') {
      const c = await createKerjanClient(ctx, cfg.url, cfg.origin, cfg.token)
      const current = await c.getTicket(target.key)
      const st = buildKerjanStatusOptions(current.kind, current.state, current.assigneeId, c.myId)
      const opt = st.options.find((o) => o.id === statusId)
      if (!st.canChangeStatus || !opt || !c.toolMap.has('move_task')) {
        return { ok: false, code: 'validation', message: st.statusBlockedReason ?? 'That status change is not allowed for this ticket.' }
      }
      if (opt.requiresExtraFields) {
        return { ok: false, code: 'validation', message: opt.blockedReason ?? 'Assign the task before marking it Done.' }
      }
      if (opt.confirmFinal && !input.confirmFinal) {
        return { ok: false, code: 'validation', message: 'Confirm before marking a Kerjan task Done (Done is final).' }
      }
      try {
        c.unwrap(await c.sendRpc('tools/call', { name: 'move_task', arguments: { [c.pickKeyArg('move_task')]: target.key, status: statusId } }, true))
      } catch (writeErr) {
        const mapped = mapWriteHttpError(writeErr, secrets)
        if (mapped.code === 'unknown') {
          const refetched = await c.getTicket(target.key).catch(() => undefined)
          return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched } : {}) }
        }
        return { ok: false, code: mapped.code, message: mapped.message }
      }
      let updated: TicketWriteSnapshot | undefined
      try {
        updated = await c.getTicket(target.key)
      } catch {
        return {
          ok: true,
          message: `Status updated to ${formatStatusLabel(opt.label)}. The updated details will be shown again on the next check.`
        }
      }
      const nextSt = buildKerjanStatusOptions(updated.kind, updated.state, updated.assigneeId, c.myId)
      return { ok: true, message: `Status updated to ${formatStatusLabel(opt.label)}.`, ticket: updated, statusOptions: nextSt.options }
    }

    if (target.provider === 'jira') {
      const data = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key)
      const opt = data.statusOptions.find((o) => o.id === statusId)
      if (!opt) return { ok: false, code: 'validation', message: 'That transition is no longer available in Jira.' }
      if (opt.requiresExtraFields) {
        return { ok: false, code: 'validation', message: opt.blockedReason ?? 'This transition requires extra fields. Complete it in Jira.' }
      }
      try {
        await safeFetchText(`${cfg.url}/rest/api/3/issue/${encodeURIComponent(data.issueKey)}/transitions`, {
          method: 'POST',
          headers: data.headers,
          body: JSON.stringify({ transition: { id: statusId } }),
          expectedOrigin: cfg.origin,
          timeoutMs: 15_000,
          extraSecrets: data.extraSecrets,
          fetchImpl: ctx.fetchImpl
        })
      } catch (writeErr) {
        const mapped = mapWriteHttpError(writeErr, data.extraSecrets)
        if (mapped.code === 'unknown') {
          const refetched = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key).catch(() => null)
          return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket, statusOptions: refetched.statusOptions } : {}) }
        }
        return { ok: false, code: mapped.code, message: mapped.message }
      }
      try {
        const refreshed = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key)
        const stEv = statusEventIdFor('jira', target.key, refreshed.ticket.updatedAt)
        return {
          ok: true,
          message: `Status updated to ${formatStatusLabel(opt.label)}.`,
          ticket: refreshed.ticket,
          statusOptions: refreshed.statusOptions,
          ...(stEv ? { writtenEventIds: [stEv] } : {})
        }
      } catch {
        return {
          ok: true,
          message: `Status updated to ${formatStatusLabel(opt.label)}. The updated details will be shown again on the next check.`
        }
      }
    }

    const data = await fetchLinearWriteState(ctx, cfg.token, target.key)
    const opt = data.statusOptions.find((o) => o.id === statusId)
    if (!opt) return { ok: false, code: 'validation', message: 'That workflow state is not available for this team.' }
    try {
      const mRes = await safeFetchText(LINEAR_ENDPOINT, {
        method: 'POST',
        headers: data.headers,
        body: JSON.stringify({
          query: `mutation DeliveryUpdateState($id: String!, $stateId: String!) {
            issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { id } }
          }`,
          variables: { id: data.issue.id, stateId: statusId }
        }),
        expectedOrigin: 'https://api.linear.app',
        timeoutMs: 15_000,
        extraSecrets: data.extraSecrets,
        fetchImpl: ctx.fetchImpl
      })
      const mJson = JSON.parse(mRes.text) as { errors?: Array<{ message?: string }>; data?: { issueUpdate?: { success?: boolean } } }
      if (mJson.errors?.length || !mJson.data?.issueUpdate?.success) {
        throw new Error(mJson.errors?.[0]?.message ?? 'Linear did not confirm the status update.')
      }
    } catch (writeErr) {
      const mapped = mapWriteHttpError(writeErr, data.extraSecrets)
      if (mapped.code === 'unknown') {
        const refetched = await fetchLinearWriteState(ctx, cfg.token, target.key).catch(() => null)
        return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket, statusOptions: refetched.statusOptions } : {}) }
      }
      return { ok: false, code: mapped.code, message: mapped.message }
    }
    try {
      const refreshed = await fetchLinearWriteState(ctx, cfg.token, target.key)
      const stEv = statusEventIdFor('linear', target.key, refreshed.ticket.updatedAt)
      return {
        ok: true,
        message: `Status updated to ${opt.label}.`,
        ticket: refreshed.ticket,
        statusOptions: refreshed.statusOptions,
        ...(stEv ? { writtenEventIds: [stEv] } : {})
      }
    } catch {
      return {
        ok: true,
        message: `Status updated to ${opt.label}. The updated details will be shown again on the next check.`
      }
    }
  } catch (err) {
    const mapped = mapWriteHttpError(err, secrets)
    return { ok: false, code: mapped.code, message: mapped.message }
  }
}

export async function addLiveTicketComment(
  ctx: LiveTicketWriteContext,
  input: TicketCommentInput
): Promise<TicketWriteResult> {
  if (!ctx.settings.allowTicketWrites) {
    return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.' }
  }
  const target = validateBasicWriteTarget(input?.provider, input?.ticketKey)
  if (!target.ok) return target
  const body = String(input?.body ?? '').trim()
  if (!body) return { ok: false, code: 'invalid_input', message: 'Comment text cannot be empty.' }
  if (body.length > MAX_COMMENT_LEN) {
    return { ok: false, code: 'invalid_input', message: `Comment must be ${MAX_COMMENT_LEN} characters or fewer.` }
  }
  const cfg = checkProviderConfigAndBinding(ctx, target.provider, target.key, input?.binding)
  if (!cfg.ok) return cfg
  const secrets = [cfg.token]

  try {
    if (target.provider === 'kerjan') {
      const c = await createKerjanClient(ctx, cfg.url, cfg.origin, cfg.token)
      if (!c.toolMap.has('add_comment')) {
        return { ok: false, code: 'validation', message: 'Kerjan server does not advertise add_comment.' }
      }
      let writtenEventIds: string[] = []
      try {
        const out = c.unwrap(await c.sendRpc('tools/call', { name: 'add_comment', arguments: { [c.pickKeyArg('add_comment')]: target.key, body } }, true)) as { id?: unknown } | null
        if (out && (typeof out.id === 'number' || typeof out.id === 'string') && String(out.id)) {
          writtenEventIds = [`kerjan:comment:${target.key}:${String(out.id)}`]
        }
      } catch (writeErr) {
        const mapped = mapWriteHttpError(writeErr, secrets)
        if (mapped.code === 'unknown') {
          const refetched = await c.getTicket(target.key).catch(() => undefined)
          return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched } : {}) }
        }
        return { ok: false, code: mapped.code, message: mapped.message }
      }
      const updated = await c.getTicket(target.key).catch(() => undefined)
      return {
        ok: true,
        message: updated ? 'Comment added.' : 'Comment added. It will be shown again on the next check.',
        ...(updated ? { ticket: updated } : {}),
        ...(writtenEventIds.length ? { writtenEventIds } : {})
      }
    }

    if (target.provider === 'jira') {
      const issueKey = rawJiraKey(target.key)
      const { headers, extraSecrets } = jiraHeaders(ctx.settings.jiraEmail.trim(), cfg.token)
      let writtenEventIds: string[] = []
      try {
        const cRes = await safeFetchText(`${cfg.url}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ body: plainTextToAdf(body) }),
          expectedOrigin: cfg.origin,
          timeoutMs: 15_000,
          extraSecrets,
          fetchImpl: ctx.fetchImpl
        })
        try {
          const parsed = JSON.parse(cRes.text) as { id?: unknown }
          if (parsed && (typeof parsed.id === 'string' || typeof parsed.id === 'number') && String(parsed.id)) {
            writtenEventIds = [`jira:comment:${issueKey}:${String(parsed.id)}`]
          }
        } catch {
          // Optional comment ID extraction
        }
      } catch (writeErr) {
        const mapped = mapWriteHttpError(writeErr, extraSecrets)
        if (mapped.code === 'unknown') {
          const refetched = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key).catch(() => null)
          return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket } : {}) }
        }
        return { ok: false, code: mapped.code, message: mapped.message }
      }
      const refreshed = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key).catch(() => null)
      if (refreshed) {
        const stEv = statusEventIdFor('jira', target.key, refreshed.ticket.updatedAt)
        if (stEv) writtenEventIds.push(stEv)
      }
      return {
        ok: true,
        message: refreshed ? 'Comment added.' : 'Comment added. It will be shown again on the next check.',
        ...(refreshed ? { ticket: refreshed.ticket } : {}),
        ...(writtenEventIds.length ? { writtenEventIds } : {})
      }
    }

    const data = await fetchLinearWriteState(ctx, cfg.token, target.key)
    let writtenEventIds: string[] = []
    try {
      const mRes = await safeFetchText(LINEAR_ENDPOINT, {
        method: 'POST',
        headers: data.headers,
        body: JSON.stringify({
          query: `mutation DeliveryAddComment($issueId: String!, $body: String!) {
            commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id } }
          }`,
          variables: { issueId: data.issue.id, body }
        }),
        expectedOrigin: 'https://api.linear.app',
        timeoutMs: 15_000,
        extraSecrets: data.extraSecrets,
        fetchImpl: ctx.fetchImpl
      })
      const mJson = JSON.parse(mRes.text) as { errors?: Array<{ message?: string }>; data?: { commentCreate?: { success?: boolean; comment?: { id?: string } } } }
      if (mJson.errors?.length || !mJson.data?.commentCreate?.success) {
        throw new Error(mJson.errors?.[0]?.message ?? 'Linear did not confirm the comment.')
      }
      const cid = mJson.data?.commentCreate?.comment?.id
      if (cid) writtenEventIds = [`linear:comment:${cid}`]
    } catch (writeErr) {
      const mapped = mapWriteHttpError(writeErr, data.extraSecrets)
      if (mapped.code === 'unknown') {
        const refetched = await fetchLinearWriteState(ctx, cfg.token, target.key).catch(() => null)
        return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket } : {}) }
      }
      return { ok: false, code: mapped.code, message: mapped.message }
    }
    const refreshed = await fetchLinearWriteState(ctx, cfg.token, target.key).catch(() => null)
    if (refreshed) {
      const stEv = statusEventIdFor('linear', target.key, refreshed.ticket.updatedAt)
      if (stEv) writtenEventIds.push(stEv)
    }
    return {
      ok: true,
      message: refreshed ? 'Comment added.' : 'Comment added. It will be shown again on the next check.',
      ...(refreshed ? { ticket: refreshed.ticket } : {}),
      ...(writtenEventIds.length ? { writtenEventIds } : {})
    }
  } catch (err) {
    const mapped = mapWriteHttpError(err, secrets)
    return { ok: false, code: mapped.code, message: mapped.message }
  }
}

export async function editLiveTicket(
  ctx: LiveTicketWriteContext,
  input: TicketEditInput
): Promise<TicketWriteResult> {
  if (!ctx.settings.allowTicketWrites) {
    return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.' }
  }
  const target = validateBasicWriteTarget(input?.provider, input?.ticketKey)
  if (!target.ok) return target
  const expected = (input?.expected ?? {}) as TicketEditFields
  const changes = (input?.changes ?? {}) as TicketEditFields
  const changed = computeChangedFields(expected, changes)
  if (changed.length === 0) {
    return { ok: true, message: 'No changes to save.', savedFields: [] }
  }

  // Validate lengths and numeric bounds before any network request.
  if (changed.includes('title')) {
    const t = String(changes.title ?? '').trim()
    if (!t) return { ok: false, code: 'invalid_input', message: 'Title cannot be empty.' }
    if (t.length > MAX_TITLE_LEN) return { ok: false, code: 'invalid_input', message: `Title must be ${MAX_TITLE_LEN} characters or fewer.` }
  }
  if (changed.includes('description') && String(changes.description ?? '').length > MAX_DESC_LEN) {
    return { ok: false, code: 'invalid_input', message: `Description must be ${MAX_DESC_LEN} characters or fewer.` }
  }
  let normalizedEstimate: number | string | null | undefined
  if (changed.includes('estimate')) {
    const ev = validateEstimateValue(target.provider, changes.estimate)
    if (!ev.ok) return { ok: false, code: 'invalid_input', message: ev.error ?? 'Invalid estimate.' }
    normalizedEstimate = ev.value
  }
  if (target.provider === 'kerjan' && changed.includes('assigneeId')) {
    const raw = changes.assigneeId
    if (raw !== null && raw !== undefined && raw !== '') {
      const str = String(raw).trim()
      const num = Number(str)
      if (!/^\d+$/.test(str) || !Number.isSafeInteger(num) || num <= 0) {
        return { ok: false, code: 'invalid_input', message: 'Assignee must be a valid member ID.' }
      }
    }
  }

  const cfg = checkProviderConfigAndBinding(ctx, target.provider, target.key, input?.binding)
  if (!cfg.ok) return cfg
  const secrets = [cfg.token]

  try {
    if (target.provider === 'kerjan') {
      const c = await createKerjanClient(ctx, cfg.url, cfg.origin, cfg.token)
      const current = await c.getTicket(target.key)
      if (!input.forceOverwrite) {
        const conflicts = detectConflicts(changed, expected, changes, current)
        if (conflicts.length > 0) {
          return {
            ok: false,
            code: 'conflict',
            message: 'Someone else changed one or more fields since you opened the form.',
            conflicts,
            ticket: current
          }
        }
      }
      if (changed.includes('assigneeId') && (changes.assigneeId === null || changes.assigneeId === '') && current.state.toLowerCase() !== 'todo') {
        return { ok: false, code: 'validation', message: 'Unassigning a Kerjan task is only allowed while it is in To do.' }
      }
      let kerjanAssigneeArg: number | null = null
      if (changed.includes('assigneeId') && changes.assigneeId !== null && changes.assigneeId !== undefined && changes.assigneeId !== '') {
        const num = Number(String(changes.assigneeId).trim())
        if (c.assignees.length > 0 && !c.assignees.some((a) => a.id === String(num))) {
          return { ok: false, code: 'invalid_input', message: 'Selected assignee is not in the member list.' }
        }
        kerjanAssigneeArg = num
      }

      const savedFields: Array<keyof TicketEditFields> = []
      const failedFields: Array<{ field: keyof TicketEditFields; message: string }> = []
      let sawUnknown = false

      // Call 1: update_ticket (title and/or description)
      const tdFields = changed.filter((f) => f === 'title' || f === 'description')
      if (tdFields.length > 0) {
        if (!c.toolMap.has('update_ticket')) {
          for (const f of tdFields) failedFields.push({ field: f, message: 'Server does not advertise update_ticket.' })
        } else {
          const args: Record<string, unknown> = { [c.pickKeyArg('update_ticket')]: target.key }
          if (tdFields.includes('title')) args.title = String(changes.title ?? '').trim()
          if (tdFields.includes('description')) args.description = String(changes.description ?? '')
          try {
            c.unwrap(await c.sendRpc('tools/call', { name: 'update_ticket', arguments: args }, true))
            savedFields.push(...tdFields)
          } catch (err) {
            const mapped = mapWriteHttpError(err, secrets)
            if (mapped.code === 'unknown') sawUnknown = true
            for (const f of tdFields) failedFields.push({ field: f, message: mapped.message })
          }
        }
      }

      // Call 2: set_estimate
      if (changed.includes('estimate')) {
        if (!c.toolMap.has('set_estimate')) {
          failedFields.push({ field: 'estimate', message: 'Server does not advertise set_estimate.' })
        } else if (normalizedEstimate === null && !c.estimateAllowsNull()) {
          failedFields.push({ field: 'estimate', message: 'Kerjan does not allow clearing an estimate. Enter a number.' })
        } else {
          try {
            c.unwrap(await c.sendRpc('tools/call', { name: 'set_estimate', arguments: { [c.pickKeyArg('set_estimate')]: target.key, estimate: normalizedEstimate ?? null } }, true))
            savedFields.push('estimate')
          } catch (err) {
            const mapped = mapWriteHttpError(err, secrets)
            if (mapped.code === 'unknown') sawUnknown = true
            failedFields.push({ field: 'estimate', message: mapped.message })
          }
        }
      }

      // Call 3: set_assignee
      if (changed.includes('assigneeId')) {
        if (!c.toolMap.has('set_assignee')) {
          failedFields.push({ field: 'assigneeId', message: 'Server does not advertise set_assignee.' })
        } else {
          try {
            c.unwrap(await c.sendRpc('tools/call', { name: 'set_assignee', arguments: { [c.pickKeyArg('set_assignee')]: target.key, assignee_id: kerjanAssigneeArg } }, true))
            savedFields.push('assigneeId')
          } catch (err) {
            const mapped = mapWriteHttpError(err, secrets)
            if (mapped.code === 'unknown') sawUnknown = true
            failedFields.push({ field: 'assigneeId', message: mapped.message })
          }
        }
      }

      const refetched = await c.getTicket(target.key).catch(() => undefined)
      if (failedFields.length > 0) {
        const parts: string[] = []
        if (savedFields.length > 0) parts.push(`Saved: ${savedFields.map((f) => EDIT_FIELD_LABELS[f]).join(', ')}.`)
        parts.push(`Failed: ${failedFields.map((f) => `${EDIT_FIELD_LABELS[f.field]} (${f.message})`).join('; ')}.`)
        return {
          ok: false,
          code: sawUnknown ? 'unknown' : savedFields.length > 0 ? 'partial' : 'error',
          message: sawUnknown ? `The result is unknown, check the ticket. ${parts.join(' ')}` : parts.join(' '),
          savedFields,
          failedFields,
          ...(refetched ? { ticket: refetched } : {})
        }
      }
      return {
        ok: true,
        message: `Saved ${savedFields.map((f) => EDIT_FIELD_LABELS[f]).join(', ')}.`,
        savedFields,
        ...(refetched ? { ticket: refetched } : {})
      }
    }

    if (target.provider === 'jira') {
      const data = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key)
      if (changed.includes('description') && !data.ticket.descriptionEditable) {
        return { ok: false, code: 'validation', message: data.ticket.descriptionBlockedReason ?? 'This Jira description cannot be edited as plain text.' }
      }
      if (changed.includes('estimate') && !data.estField) {
        return { ok: false, code: 'validation', message: 'This Jira issue has no editable estimate field.' }
      }
      if (!input.forceOverwrite) {
        const conflicts = detectConflicts(changed, expected, changes, data.ticket)
        if (conflicts.length > 0) {
          return {
            ok: false,
            code: 'conflict',
            message: 'Someone else changed one or more fields since you opened the form.',
            conflicts,
            ticket: data.ticket
          }
        }
      }
      const fields: Record<string, unknown> = {}
      if (changed.includes('title')) fields.summary = String(changes.title ?? '').trim()
      if (changed.includes('description')) fields.description = plainTextToAdf(String(changes.description ?? ''))
      if (changed.includes('assigneeId')) fields.assignee = changes.assigneeId ? { accountId: String(changes.assigneeId) } : null
      if (changed.includes('estimate') && data.estField) {
        if (data.estField.isTimeTracking) {
          fields.timetracking = { originalEstimate: normalizedEstimate ? String(normalizedEstimate) : '' }
        } else {
          fields[data.estField.fieldId] = normalizedEstimate ?? null
        }
      }
      try {
        await safeFetchText(`${cfg.url}/rest/api/3/issue/${encodeURIComponent(data.issueKey)}`, {
          method: 'PUT',
          headers: data.headers,
          body: JSON.stringify({ fields }),
          expectedOrigin: cfg.origin,
          timeoutMs: 15_000,
          extraSecrets: data.extraSecrets,
          fetchImpl: ctx.fetchImpl
        })
      } catch (writeErr) {
        const mapped = mapWriteHttpError(writeErr, data.extraSecrets)
        if (mapped.code === 'unknown') {
          const refetched = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key).catch(() => null)
          return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket } : {}) }
        }
        return { ok: false, code: mapped.code, message: mapped.message }
      }
      const refreshed = await fetchJiraWriteState(ctx, cfg.url, cfg.origin, cfg.token, target.key).catch(() => null)
      const stEv = refreshed ? statusEventIdFor('jira', target.key, refreshed.ticket.updatedAt) : null
      const baseMsg = `Saved ${changed.map((f) => EDIT_FIELD_LABELS[f]).join(', ')}.`
      return {
        ok: true,
        message: refreshed ? baseMsg : `${baseMsg} The updated details will be shown again on the next check.`,
        savedFields: changed,
        ...(refreshed ? { ticket: refreshed.ticket } : {}),
        ...(stEv ? { writtenEventIds: [stEv] } : {})
      }
    }

    const data = await fetchLinearWriteState(ctx, cfg.token, target.key)
    if (changed.includes('estimate') && !data.ticket.estimateSupported) {
      return { ok: false, code: 'validation', message: 'This Linear team does not use estimates.' }
    }
    if (!input.forceOverwrite) {
      const conflicts = detectConflicts(changed, expected, changes, data.ticket)
      if (conflicts.length > 0) {
        return {
          ok: false,
          code: 'conflict',
          message: 'Someone else changed one or more fields since you opened the form.',
          conflicts,
          ticket: data.ticket
        }
      }
    }
    const gqlInput: Record<string, unknown> = {}
    if (changed.includes('title')) gqlInput.title = String(changes.title ?? '').trim()
    if (changed.includes('description')) gqlInput.description = String(changes.description ?? '')
    if (changed.includes('estimate')) gqlInput.estimate = normalizedEstimate ?? null
    if (changed.includes('assigneeId')) gqlInput.assigneeId = changes.assigneeId ? String(changes.assigneeId) : null
    try {
      const mRes = await safeFetchText(LINEAR_ENDPOINT, {
        method: 'POST',
        headers: data.headers,
        body: JSON.stringify({
          query: `mutation DeliveryUpdateIssue($id: String!, $input: IssueUpdateInput!) {
            issueUpdate(id: $id, input: $input) { success issue { id } }
          }`,
          variables: { id: data.issue.id, input: gqlInput }
        }),
        expectedOrigin: 'https://api.linear.app',
        timeoutMs: 15_000,
        extraSecrets: data.extraSecrets,
        fetchImpl: ctx.fetchImpl
      })
      const mJson = JSON.parse(mRes.text) as { errors?: Array<{ message?: string }>; data?: { issueUpdate?: { success?: boolean } } }
      if (mJson.errors?.length || !mJson.data?.issueUpdate?.success) {
        throw new Error(mJson.errors?.[0]?.message ?? 'Linear did not confirm the update.')
      }
    } catch (writeErr) {
      const mapped = mapWriteHttpError(writeErr, data.extraSecrets)
      if (mapped.code === 'unknown') {
        const refetched = await fetchLinearWriteState(ctx, cfg.token, target.key).catch(() => null)
        return { ok: false, code: 'unknown', message: mapped.message, ...(refetched ? { ticket: refetched.ticket } : {}) }
      }
      return { ok: false, code: mapped.code, message: mapped.message }
    }
    const refreshed = await fetchLinearWriteState(ctx, cfg.token, target.key).catch(() => null)
    const stEv = refreshed ? statusEventIdFor('linear', target.key, refreshed.ticket.updatedAt) : null
    const baseMsg = `Saved ${changed.map((f) => EDIT_FIELD_LABELS[f]).join(', ')}.`
    return {
      ok: true,
      message: refreshed ? baseMsg : `${baseMsg} The updated details will be shown again on the next check.`,
      savedFields: changed,
      ...(refreshed ? { ticket: refreshed.ticket } : {}),
      ...(stEv ? { writtenEventIds: [stEv] } : {})
    }
  } catch (err) {
    const mapped = mapWriteHttpError(err, secrets)
    return { ok: false, code: mapped.code, message: mapped.message }
  }
}
