import { createHash } from 'node:crypto'
import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { jiraTicketKey } from '../core/keys'
import { redactSecrets, sanitizePersonName, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { formatStatusLabel, mapTicketBucket } from '../core/ticketStatus'
import { parseScopeList } from './gitlab'
import { ProviderHttpError, safeFetchText } from './http'

// Jira Cloud only (REST API v3, enhanced search). Basic auth = account email + API token.
const MAX_PAGES = 2
const PAGE_SIZE = 25
const MAX_PROJECTS = 10
const LOOKBACK_DAYS = 7
const COMMENTS_PER_ISSUE = 5
const PROJECT_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class JiraAccountCache {
  private entry: { url: string; tokenHash: string; accountId: string } | null = null

  public get(url: string, token: string): string | null {
    if (!this.entry) return null
    const tokenHash = createHash('sha256').update(token).digest('hex')
    if (this.entry.url !== url || this.entry.tokenHash !== tokenHash) {
      this.entry = null
      return null
    }
    return this.entry.accountId
  }

  public set(url: string, token: string, accountId: string): void {
    this.entry = {
      url,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      accountId
    }
  }

  public clear(): void {
    this.entry = null
  }
}

export interface JiraProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  accountCache?: JiraAccountCache
  previousTickets?: ReadonlyMap<string, { state: string; updatedAt: number }>
  previousEvents?: ReadonlyMap<string, { title: string; author: string; stateLabel?: string; stateTone?: BadgeTone }>
}

interface JiraAdfNode {
  type?: string
  text?: string
  attrs?: { text?: string; shortName?: string; url?: string }
  marks?: Array<{ type?: string; attrs?: { href?: string } }>
  content?: JiraAdfNode[]
}

interface JiraComment {
  id?: string
  body?: unknown
  created?: string
  updated?: string
  author?: { accountId?: string; displayName?: string }
}

interface JiraIssue {
  id?: string
  key?: string
  fields?: {
    summary?: string
    created?: string
    updated?: string
    status?: { name?: string; statusCategory?: { key?: string } }
    project?: { key?: string; name?: string }
    assignee?: { accountId?: string; displayName?: string } | null
    creator?: { accountId?: string; displayName?: string } | null
    reporter?: { accountId?: string; displayName?: string } | null
    comment?: { comments?: JiraComment[] }
  }
}

interface JiraSearchPage {
  issues?: JiraIssue[]
  nextPageToken?: string
  isLast?: boolean
}

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'codeBlock', 'blockquote'])

function formatSafeAdfUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  return validateExternalLink(raw) ?? null
}

// Jira comments and descriptions are Atlassian Document Format (ADF) trees;
// keep readable plain text including lists, line breaks, links, and mentions (never HTML).
export function adfToText(node: unknown, depth = 0): string {
  if (depth > 25 || !node || typeof node !== 'object') return ''
  const n = node as JiraAdfNode
  if (n.type === 'hardBreak') return '\n'
  if (n.type === 'mention') {
    const raw = typeof n.attrs?.text === 'string' ? n.attrs.text : ''
    return raw.trim()
  }
  if (n.type === 'emoji') {
    if (typeof n.attrs?.text === 'string' && n.attrs.text) return n.attrs.text
    if (typeof n.attrs?.shortName === 'string' && n.attrs.shortName) return n.attrs.shortName
    return ''
  }
  if (n.type === 'inlineCard') {
    return formatSafeAdfUrl(n.attrs?.url) ?? ''
  }
  if (typeof n.text === 'string') {
    const linkMark = Array.isArray(n.marks) ? n.marks.find((m) => m?.type === 'link') : undefined
    const href = linkMark ? formatSafeAdfUrl(linkMark.attrs?.href) : null
    if (href && href !== n.text.trim()) {
      return `${n.text} (${href})`
    }
    return n.text
  }
  const children = Array.isArray(n.content) ? n.content : []
  if (n.type === 'bulletList') {
    const items = children
      .map((c) => adfToText(c, depth + 1).replace(/\n+$/, ''))
      .filter((s) => s.length > 0)
      .map((s) => `- ${s.replace(/\n/g, '\n  ')}`)
    return items.join('\n') + (items.length > 0 ? '\n' : '')
  }
  if (n.type === 'orderedList') {
    const items = children
      .map((c) => adfToText(c, depth + 1).replace(/\n+$/, ''))
      .filter((s) => s.length > 0)
      .map((s, idx) => `${idx + 1}. ${s.replace(/\n/g, '\n   ')}`)
    return items.join('\n') + (items.length > 0 ? '\n' : '')
  }
  if (n.type === 'listItem') {
    return children.map((c) => adfToText(c, depth + 1)).join('').replace(/\n+$/, '')
  }
  const inner = children.map((c) => adfToText(c, depth + 1)).join('')
  if (n.type && BLOCK_TYPES.has(n.type)) {
    return inner.endsWith('\n') ? inner : inner + '\n'
  }
  return n.type === 'doc' ? inner.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trimEnd() : inner
}

export const JIRA_CLOUD_URL_ERROR = 'The Jira URL must be a Jira Cloud address (*.atlassian.net). Jira Data Center is not supported yet.'
const JIRA_INVALID_RESPONSE_ERROR = 'Jira: the response is not valid.'
const JIRA_AUTH_ERROR =
  'Jira authentication failed. Check your account email and classic unscoped API token (scoped tokens are not supported).'
const FAILED_LOGIN_REASON = /(?:^|[,;\s])(AUTHENTICATED_FAILED|AUTHENTICATION_DENIED)(?:$|[,;\s])/i

function hasFailedLoginReason(headers: Headers): boolean {
  const reason = headers.get('x-seraph-loginreason')
  return Boolean(reason && FAILED_LOGIN_REASON.test(reason))
}

export function validateJiraConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.jiraUrl, { httpsOnly: true, label: 'Jira URL' })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  if (!isAtlassianCloudUrl(urlCheck.url ?? '')) {
    return { ok: false, reason: JIRA_CLOUD_URL_ERROR }
  }
  if (!EMAIL_PATTERN.test(settings.jiraEmail.trim())) {
    return { ok: false, reason: 'The Jira account email is missing or not valid.' }
  }
  const projects = parseJiraProjects(settings.jiraProjects)
  if (projects.length === 0) return { ok: false, reason: 'Jira project scope is not set.' }
  if (!hasToken) return { ok: false, reason: 'The Jira API token is not saved in Orca secrets.' }
  return { ok: true }
}

export function parseJiraProjects(raw: string): string[] {
  return parseScopeList(raw)
    .map((p) => p.toUpperCase())
    .filter((p) => PROJECT_KEY_PATTERN.test(p))
    .slice(0, MAX_PROJECTS)
}

export function isAtlassianCloudUrl(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith('.atlassian.net')
  } catch {
    return false
  }
}

function pickTimestamp(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function statusTone(category: string | undefined): BadgeTone {
  if (category === 'done') return 'green'
  if (category === 'indeterminate') return 'blue'
  return 'gray'
}

export async function fetchJira(options: JiraProviderOptions): Promise<ProviderFetchResult> {
  const urlCheck = validateServiceUrl(options.settings.jiraUrl, {
    httpsOnly: true,
    label: 'Jira URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'Jira URL is not valid.')
  }
  if (!isAtlassianCloudUrl(urlCheck.url)) {
    throw new Error(JIRA_CLOUD_URL_ERROR)
  }
  const projects = parseJiraProjects(options.settings.jiraProjects)
  if (projects.length === 0) throw new Error('Jira project scope is not set.')
  const token = options.token?.trim()
  if (!token) throw new Error('The Jira API token is not available in Orca secrets.')
  const email = options.settings.jiraEmail.trim()
  if (!EMAIL_PATTERN.test(email)) throw new Error('The Jira account email is missing or not valid.')

  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: auth
  }
  const extraSecrets = [token, auth]
  const url = `${urlCheck.url}/rest/api/3/search/jql`
  const jql = `project in (${projects.map((p) => `"${p}"`).join(', ')}) AND assignee = currentUser() AND updated >= -${LOOKBACK_DAYS}d ORDER BY updated DESC`
  const now = Date.now()
  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []

  const timeoutMs = options.timeoutMs ?? 12_000
  let nextPageToken: string | undefined
  const rawIssues: JiraIssue[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const body: Record<string, unknown> = {
      jql,
      maxResults: PAGE_SIZE,
      fields: ['summary', 'status', 'created', 'updated', 'project', 'assignee', 'creator', 'reporter', 'comment']
    }
    if (nextPageToken) body.nextPageToken = nextPageToken
    let res
    try {
      res = await safeFetchText(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        expectedOrigin: urlCheck.origin,
        timeoutMs,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
    } catch (err) {
      if (err instanceof ProviderHttpError && (err.status === 401 || err.status === 403)) {
        throw new Error(JIRA_AUTH_ERROR)
      }
      throw err
    }
    if (hasFailedLoginReason(res.headers)) {
      throw new Error(JIRA_AUTH_ERROR)
    }
    let parsed: JiraSearchPage
    try {
      parsed = JSON.parse(res.text) as JiraSearchPage
    } catch {
      throw new Error(JIRA_INVALID_RESPONSE_ERROR)
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.issues)) {
      throw new Error(JIRA_INVALID_RESPONSE_ERROR)
    }
    for (const issue of parsed.issues) {
      rawIssues.push(issue)
    }
    if (parsed.isLast || !parsed.nextPageToken) break
    nextPageToken = parsed.nextPageToken
  }

  // Jira Cloud search/jql can respond HTTP 200 with empty issues on failed auth (JRACLOUD-82932).
  // Verify credentials against /rest/api/3/myself (and learn accountId so own comments stay silent).
  // Cache accountId per URL + token; never cache failures and use a shorter timeout when issues already loaded.
  const cachedAccountId = rawIssues.length > 0 ? (options.accountCache?.get(urlCheck.url, token) ?? null) : null
  let myAccountId: string | null = cachedAccountId
  if (!myAccountId) {
    let meRes
    try {
      meRes = await safeFetchText(`${urlCheck.url}/rest/api/3/myself`, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: auth },
        expectedOrigin: urlCheck.origin,
        timeoutMs: rawIssues.length > 0 ? Math.min(timeoutMs, 4_000) : timeoutMs,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
    } catch (err) {
      if (rawIssues.length === 0) {
        if (err instanceof ProviderHttpError && (err.status === 401 || err.status === 403)) {
          throw new Error(JIRA_AUTH_ERROR)
        }
        throw err
      }
      meRes = null
    }
    if (meRes) {
      if (hasFailedLoginReason(meRes.headers)) {
        if (rawIssues.length === 0) throw new Error(JIRA_AUTH_ERROR)
      } else {
        let meParsed: unknown = null
        try {
          meParsed = JSON.parse(meRes.text)
        } catch {
          if (rawIssues.length === 0) throw new Error(JIRA_INVALID_RESPONSE_ERROR)
        }
        if (
          meParsed &&
          typeof meParsed === 'object' &&
          typeof (meParsed as { accountId?: unknown }).accountId === 'string' &&
          (meParsed as { accountId: string }).accountId.trim()
        ) {
          myAccountId = (meParsed as { accountId: string }).accountId.trim()
          options.accountCache?.set(urlCheck.url, token, myAccountId)
        } else if (rawIssues.length === 0) {
          throw new Error(JIRA_INVALID_RESPONSE_ERROR)
        }
      }
    } else if (rawIssues.length === 0) {
      throw new Error(JIRA_INVALID_RESPONSE_ERROR)
    }
  }

  for (const issue of rawIssues) {
    collectIssue(issue, urlCheck.url, extraSecrets, now, myAccountId, options.previousTickets, options.previousEvents, tickets, events)
  }

  return { tickets, events }
}

function collectIssue(
  issue: JiraIssue,
  baseUrl: string,
  extraSecrets: readonly string[],
  now: number,
  myAccountId: string | null,
  previousTickets: ReadonlyMap<string, { state: string; updatedAt: number }> | undefined,
  previousEvents: ReadonlyMap<string, { title: string; author: string; stateLabel?: string; stateTone?: BadgeTone }> | undefined,
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[],
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): void {
  if (!issue || typeof issue.key !== 'string' || !issue.key) return
  const key = issue.key
  const fields = issue.fields ?? {}
  const ticketKey = jiraTicketKey(key)
  const title = truncateText(redactSecrets(fields.summary ?? key, extraSecrets), 180)
  const statusName = redactSecrets(fields.status?.name ?? 'No status', extraSecrets)
  const statusCategory = fields.status?.statusCategory?.key
  const statusBucket = mapTicketBucket({ provider: 'jira', state: statusName, statusCategory })
  const tone = statusTone(statusCategory)
  const updatedAt = pickTimestamp(fields.updated, now)
  const issueUrl = validateExternalLink(`${baseUrl}/browse/${encodeURIComponent(key)}`)
  const projectKey = fields.project?.key ?? ''
  const assignee = redactSecrets(fields.assignee?.displayName ?? 'Unassigned', extraSecrets)
  const assigneeName = sanitizePersonName(fields.assignee?.displayName, extraSecrets)
  const creatorName = sanitizePersonName(fields.creator?.displayName ?? fields.reporter?.displayName, extraSecrets)

  tickets.push({
    key: ticketKey,
    title,
    state: statusName,
    provider: 'jira',
    ...(statusCategory ? { statusCategory } : {}),
    statusBucket,
    tone,
    repo: '',
    url: issueUrl,
    ...(assigneeName ? { assignee: assigneeName } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
    updatedAt
  })

  const createdAt = fields.created ? pickTimestamp(fields.created, updatedAt) : null
  const isOldTicket = createdAt !== null && createdAt < now - LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  const creatorAccountId = fields.creator?.accountId ?? fields.reporter?.accountId
  const ticketSelfAuthored = Boolean(myAccountId && creatorAccountId && creatorAccountId === myAccountId)
  if (!isOldTicket) {
    events.push({
      id: `jira:ticket:${key}`,
      provider: 'jira',
      ticketKey,
      kind: 'ticket',
      title: 'New ticket',
      author: creatorName || assignee,
      subtitle: `${key} · ${projectKey}`,
      body: title,
      url: issueUrl,
      stateLabel: formatStatusLabel(statusName),
      stateTone: tone,
      timestamp: createdAt ?? updatedAt,
      ...(ticketSelfAuthored ? { selfAuthored: true } : {})
    })
  }
  const rawComments = Array.isArray(fields.comment?.comments) ? fields.comment!.comments! : []
  const comments = rawComments
    .filter((c): c is JiraComment & { id: string } => Boolean(c && typeof c.id === 'string' && c.id))
    .slice()
    .sort((a, b) => pickTimestamp(b.created ?? b.updated, 0) - pickTimestamp(a.created ?? a.updated, 0))
    .slice(0, COMMENTS_PER_ISSUE)

  const statusEvId = `jira:status:${key}:${updatedAt}`
  const prevStatusEv = previousEvents?.get(statusEvId)
  const prevTicket = previousTickets?.get(ticketKey)
  const statusChanged = Boolean(prevTicket && prevTicket.state !== statusName)
  // A ticket first seen in this poll already gets "New ticket" above, and a ticket whose updated time is unchanged
  // since the last poll has nothing new: neither adds "Ticket updated".
  const newTicketThisPoll = !isOldTicket && !prevTicket
  const unchangedSinceLastPoll = prevTicket?.updatedAt === updatedAt
  const commentAtUpdatedAt = comments.some((c) => {
    const text = adfToText(c.body).trim()
    if (!text) return false
    const cTs = pickTimestamp(c.updated ?? c.created, 0)
    return cTs > 0 && Math.abs(cTs - updatedAt) <= 1_000
  })

  if (prevStatusEv) {
    events.push({
      id: statusEvId,
      provider: 'jira',
      ticketKey,
      kind: 'status',
      title: prevStatusEv.title,
      author: prevStatusEv.author,
      subtitle: `${key} · ${projectKey}`,
      body: title,
      url: issueUrl,
      stateLabel: prevStatusEv.stateLabel ?? statusName,
      stateTone: prevStatusEv.stateTone ?? tone,
      timestamp: updatedAt
    })
  } else if ((createdAt === null || updatedAt !== createdAt) && !newTicketThisPoll && !unchangedSinceLastPoll) {
    if (statusChanged) {
      events.push({
        id: statusEvId,
        provider: 'jira',
        ticketKey,
        kind: 'status',
        title: `Status ${formatStatusLabel(statusName)}`,
        author: 'Jira',
        subtitle: `${key} · ${projectKey}`,
        body: title,
        url: issueUrl,
        stateLabel: formatStatusLabel(statusName),
        stateTone: tone,
        timestamp: updatedAt
      })
    } else if (!commentAtUpdatedAt) {
      events.push({
        id: statusEvId,
        provider: 'jira',
        ticketKey,
        kind: 'status',
        title: 'Ticket updated',
        author: 'Jira',
        subtitle: `${key} · ${projectKey}`,
        body: title,
        url: issueUrl,
        stateLabel: formatStatusLabel(statusName),
        stateTone: tone,
        timestamp: updatedAt
      })
    }
  }

  for (const comment of comments) {
    const author = redactSecrets(comment.author?.displayName ?? 'Jira user', extraSecrets)
    const text = truncateText(redactSecrets(adfToText(comment.body).trim(), extraSecrets), 900)
    if (!text) continue
    const selfAuthored = Boolean(myAccountId && comment.author?.accountId && comment.author.accountId === myAccountId)
    events.push({
      id: `jira:comment:${key}:${comment.id}`,
      provider: 'jira',
      ticketKey,
      kind: 'comment',
      title: 'New comment',
      author,
      subtitle: `${author} · ${key}`,
      body: text,
      url: validateExternalLink(`${issueUrl ?? baseUrl}?focusedCommentId=${encodeURIComponent(comment.id)}`),
      timestamp: pickTimestamp(comment.updated ?? comment.created, updatedAt),
      ...(selfAuthored ? { selfAuthored: true } : {})
    })
  }
}
