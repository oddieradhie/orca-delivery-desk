import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { jiraTicketKey } from '../core/keys'
import { redactSecrets, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { parseScopeList } from './gitlab'
import { safeFetchText } from './http'

// Jira Cloud only (REST API v3, enhanced search). Basic auth = account email + API token.
const MAX_PAGES = 2
const PAGE_SIZE = 25
const MAX_PROJECTS = 10
const LOOKBACK_DAYS = 7
const COMMENTS_PER_ISSUE = 5
const PROJECT_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface JiraProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface JiraAdfNode {
  type?: string
  text?: string
  content?: JiraAdfNode[]
}

interface JiraComment {
  id?: string
  body?: unknown
  created?: string
  updated?: string
  author?: { displayName?: string }
}

interface JiraIssue {
  id?: string
  key?: string
  fields?: {
    summary?: string
    updated?: string
    status?: { name?: string; statusCategory?: { key?: string } }
    project?: { key?: string; name?: string }
    assignee?: { displayName?: string } | null
    comment?: { comments?: JiraComment[] }
  }
}

interface JiraSearchPage {
  issues?: JiraIssue[]
  nextPageToken?: string
  isLast?: boolean
}

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'])

// Jira comments are Atlassian Document Format (ADF) trees; keep only the readable text.
export function adfToText(node: unknown, depth = 0): string {
  if (depth > 25 || !node || typeof node !== 'object') return ''
  const n = node as JiraAdfNode
  if (typeof n.text === 'string') return n.text
  const inner = Array.isArray(n.content) ? n.content.map((c) => adfToText(c, depth + 1)).join('') : ''
  return n.type && BLOCK_TYPES.has(n.type) ? inner + '\n' : inner
}

export function validateJiraConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.jiraUrl, { allowLocalHttp: settings.allowLocalHttp, label: 'URL Jira' })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  if (!isAtlassianCloudUrl(urlCheck.url ?? '')) {
    return { ok: false, reason: 'URL Jira harus alamat Jira Cloud (*.atlassian.net). Jira Data Center belum didukung.' }
  }
  if (!EMAIL_PATTERN.test(settings.jiraEmail.trim())) {
    return { ok: false, reason: 'Email akun Jira belum diisi dengan benar.' }
  }
  const projects = parseJiraProjects(settings.jiraProjects)
  if (projects.length === 0) return { ok: false, reason: 'Scope project Jira belum diisi.' }
  if (!hasToken) return { ok: false, reason: 'API token Jira belum disimpan di Orca secrets.' }
  return { ok: true }
}

export function parseJiraProjects(raw: string): string[] {
  return parseScopeList(raw)
    .map((p) => p.toUpperCase())
    .filter((p) => PROJECT_KEY_PATTERN.test(p))
    .slice(0, MAX_PROJECTS)
}

function isAtlassianCloudUrl(url: string): boolean {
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
    allowLocalHttp: options.settings.allowLocalHttp,
    label: 'URL Jira'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'URL Jira tidak valid.')
  }
  const projects = parseJiraProjects(options.settings.jiraProjects)
  if (projects.length === 0) throw new Error('Scope project Jira belum diisi.')
  const token = options.token?.trim()
  if (!token) throw new Error('API token Jira belum tersedia di Orca secrets.')
  const email = options.settings.jiraEmail.trim()
  if (!EMAIL_PATTERN.test(email)) throw new Error('Email akun Jira belum diisi dengan benar.')

  const auth = 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64')
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: auth
  }
  const extraSecrets = [token, auth]
  const url = `${urlCheck.url}/rest/api/3/search/jql`
  const jql = `project in (${projects.map((p) => `"${p}"`).join(', ')}) AND updated >= -${LOOKBACK_DAYS}d ORDER BY updated DESC`
  const now = Date.now()
  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []

  let nextPageToken: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const body: Record<string, unknown> = {
      jql,
      maxResults: PAGE_SIZE,
      fields: ['summary', 'status', 'updated', 'project', 'assignee', 'comment']
    }
    if (nextPageToken) body.nextPageToken = nextPageToken
    const res = await safeFetchText(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
    const parsed = JSON.parse(res.text) as JiraSearchPage
    for (const issue of Array.isArray(parsed.issues) ? parsed.issues : []) {
      collectIssue(issue, urlCheck.url, extraSecrets, now, tickets, events)
    }
    if (parsed.isLast || !parsed.nextPageToken) break
    nextPageToken = parsed.nextPageToken
  }

  return { tickets, events }
}

function collectIssue(
  issue: JiraIssue,
  baseUrl: string,
  extraSecrets: readonly string[],
  now: number,
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[],
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): void {
  if (!issue || typeof issue.key !== 'string' || !issue.key) return
  const key = issue.key
  const fields = issue.fields ?? {}
  const ticketKey = jiraTicketKey(key)
  const title = truncateText(redactSecrets(fields.summary ?? key, extraSecrets), 180)
  const statusName = redactSecrets(fields.status?.name ?? 'Tanpa status', extraSecrets)
  const tone = statusTone(fields.status?.statusCategory?.key)
  const updatedAt = pickTimestamp(fields.updated, now)
  const issueUrl = validateExternalLink(`${baseUrl}/browse/${encodeURIComponent(key)}`)
  const projectKey = fields.project?.key ?? ''
  const assignee = redactSecrets(fields.assignee?.displayName ?? 'Tidak ditugaskan', extraSecrets)

  tickets.push({
    key: ticketKey,
    title,
    state: statusName,
    tone,
    repo: '',
    url: issueUrl,
    updatedAt
  })

  events.push({
    id: `jira:status:${key}:${updatedAt}`,
    provider: 'jira',
    ticketKey,
    kind: 'status',
    title: `Status ${statusName}`,
    author: assignee,
    subtitle: `${key} · ${projectKey}`,
    body: title,
    url: issueUrl,
    stateLabel: statusName,
    stateTone: tone,
    timestamp: updatedAt
  })

  const comments = Array.isArray(fields.comment?.comments) ? fields.comment!.comments!.slice(-COMMENTS_PER_ISSUE) : []
  for (const comment of comments) {
    if (!comment || !comment.id) continue
    const author = redactSecrets(comment.author?.displayName ?? 'Pengguna Jira', extraSecrets)
    const text = truncateText(redactSecrets(adfToText(comment.body).trim(), extraSecrets), 900)
    if (!text) continue
    events.push({
      id: `jira:comment:${key}:${comment.id}`,
      provider: 'jira',
      ticketKey,
      kind: 'comment',
      title: 'Komentar baru',
      author,
      subtitle: `${author} · ${key}`,
      body: text,
      url: validateExternalLink(`${issueUrl ?? baseUrl}?focusedCommentId=${encodeURIComponent(comment.id)}`),
      timestamp: pickTimestamp(comment.updated ?? comment.created, updatedAt)
    })
  }
}
