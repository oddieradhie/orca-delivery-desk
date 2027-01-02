import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { linearTicketKey } from '../core/keys'
import { redactSecrets, sanitizePersonName, truncateText, validateExternalLink } from '../core/security'
import { formatStatusLabel, mapTicketBucket } from '../core/ticketStatus'
import { parseScopeList } from './gitlab'
import { ProviderHttpError, parseRetryAfterMs, safeFetchText } from './http'

// Linear GraphQL API. Personal API keys are sent as the raw Authorization value (no "Bearer").
const ENDPOINT = 'https://api.linear.app/graphql'
const MAX_PAGES = 2
const PAGE_SIZE = 25
const MAX_TEAMS = 5
const LOOKBACK_DAYS = 7
const COMMENTS_PER_ISSUE = 5
const TEAM_KEY_PATTERN = /^[A-Za-z0-9]{1,10}$/
const RATE_LIMIT_FALLBACK_MS = 60_000

export interface LinearProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  previousTickets?: ReadonlyMap<string, { state: string; updatedAt: number }>
  previousEvents?: ReadonlyMap<string, { title: string; author: string; stateLabel?: string; stateTone?: BadgeTone }>
}

const ISSUES_QUERY = `query DeliveryIssues($teams: [String!], $since: DateTimeOrDuration!, $first: Int!, $after: String) {
  viewer { id }
  issues(first: $first, after: $after, orderBy: updatedAt, filter: { team: { key: { in: $teams } }, assignee: { isMe: { eq: true } }, updatedAt: { gte: $since } }) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id identifier title url createdAt updatedAt
      state { name type }
      team { key name }
      assignee { name }
      creator { id name }
      comments(first: ${COMMENTS_PER_ISSUE}) {
        nodes { id body createdAt updatedAt url user { id name } }
      }
    }
  }
}`

interface LinearComment {
  id: string
  body?: string
  createdAt?: string
  updatedAt?: string
  url?: string
  user?: { id?: string; name?: string } | null
}

interface LinearIssue {
  id: string
  identifier?: string
  title?: string
  url?: string
  createdAt?: string
  updatedAt?: string
  state?: { name?: string; type?: string } | null
  team?: { key?: string; name?: string } | null
  assignee?: { name?: string } | null
  creator?: { id?: string; name?: string } | null
  comments?: { nodes?: LinearComment[] } | null
}

interface LinearResponse {
  data?: {
    viewer?: { id?: string } | null
    issues?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: LinearIssue[] } | null
  }
  errors?: Array<{ message?: string; extensions?: { code?: string; type?: string } }>
}

export function parseLinearTeams(raw: string): string[] {
  return parseScopeList(raw)
    .map((t) => t.toUpperCase())
    .filter((t) => TEAM_KEY_PATTERN.test(t))
    .slice(0, MAX_TEAMS)
}

export function validateLinearConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  if (parseLinearTeams(settings.linearTeams).length === 0) {
    return { ok: false, reason: 'Linear team scope is not set (team key, e.g. ENG).' }
  }
  if (!hasToken) return { ok: false, reason: 'The Linear API key is not saved in Orca secrets.' }
  return { ok: true }
}

function pickTimestamp(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

// Linear state types: triage, backlog, unstarted, started, completed, canceled.
export function linearStateTone(type: string | undefined): BadgeTone {
  if (type === 'completed') return 'green'
  if (type === 'started') return 'blue'
  if (type === 'triage') return 'amber'
  return 'gray'
}

export async function fetchLinear(options: LinearProviderOptions): Promise<ProviderFetchResult> {
  const teams = parseLinearTeams(options.settings.linearTeams)
  if (teams.length === 0) throw new Error('Linear team scope is not set.')
  const token = options.token?.trim()
  if (!token) throw new Error('The Linear API key is not available in Orca secrets.')

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: token
  }
  const extraSecrets = [token]
  const now = Date.now()
  const since = new Date(now - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []

  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const variables: Record<string, unknown> = { teams, since, first: PAGE_SIZE, after }
    const res = await safeFetchText(ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query: ISSUES_QUERY, variables }),
      expectedOrigin: 'https://api.linear.app',
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl,
      returnErrorBody: true
    })
    // HTTP 429 is a rate limit whatever the body says. Otherwise GraphQL errors are checked before the
    // status, because Linear sends RATELIMITED inside an HTTP 400 body.
    if (res.status === 429) {
      throw new ProviderHttpError('Linear: request limit reached.', 429, retryAfterOrFallback(res.headers))
    }
    const parsed = parseLinearBody(res.text)
    if (parsed?.errors && parsed.errors.length > 0) {
      throw graphqlError(parsed.errors, extraSecrets, res.headers)
    }
    if (res.status < 200 || res.status >= 300) {
      throw new ProviderHttpError(`Linear: HTTP ${res.status}.`, res.status)
    }
    // A 2xx body must be the expected JSON shape; anything else is an error, never an empty success.
    const connection = parsed?.data?.issues
    if (!connection || !Array.isArray(connection.nodes)) {
      throw new Error('Linear: the response is not valid.')
    }
    const viewerId = typeof parsed?.data?.viewer?.id === 'string' && parsed.data.viewer.id ? parsed.data.viewer.id : null
    for (const issue of connection.nodes) {
      collectIssue(issue, extraSecrets, now, viewerId, options.previousTickets, options.previousEvents, tickets, events)
    }
    const pageInfo = connection?.pageInfo
    if (!pageInfo?.hasNextPage || !pageInfo.endCursor) break
    after = pageInfo.endCursor
  }

  return { tickets, events }
}

function parseLinearBody(text: string): LinearResponse | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? (parsed as LinearResponse) : null
  } catch {
    return null
  }
}

function retryAfterOrFallback(headers: Headers): number {
  return parseRetryAfterMs(headers.get('retry-after')) ?? RATE_LIMIT_FALLBACK_MS
}

function graphqlError(
  errors: NonNullable<LinearResponse['errors']>,
  extraSecrets: readonly string[],
  headers: Headers
): Error {
  const first = errors[0]
  const message = redactSecrets(String(first?.message ?? 'Linear request failed.'), extraSecrets).slice(0, 180)
  const rateLimited = errors.some(
    (e) => e.extensions?.code === 'RATELIMITED' || /rate limit|too many requests/i.test(String(e.message ?? ''))
  )
  if (rateLimited) return new ProviderHttpError(`Linear: ${message}`, 429, retryAfterOrFallback(headers))
  return new Error(`Linear: ${message}`)
}

function collectIssue(
  issue: LinearIssue,
  extraSecrets: readonly string[],
  now: number,
  viewerId: string | null,
  previousTickets: ReadonlyMap<string, { state: string; updatedAt: number }> | undefined,
  previousEvents: ReadonlyMap<string, { title: string; author: string; stateLabel?: string; stateTone?: BadgeTone }> | undefined,
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[],
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): void {
  if (!issue || !issue.identifier) return
  const identifier = issue.identifier
  const ticketKey = linearTicketKey(identifier)
  const title = truncateText(redactSecrets(issue.title ?? identifier, extraSecrets), 180)
  const statusName = redactSecrets(issue.state?.name ?? 'No status', extraSecrets)
  const statusCategory = issue.state?.type
  const statusBucket = mapTicketBucket({ provider: 'linear', state: statusName, statusCategory })
  const tone = linearStateTone(statusCategory)
  const updatedAt = pickTimestamp(issue.updatedAt, now)
  const issueUrl = validateExternalLink(issue.url)
  const teamKey = issue.team?.key ?? ''
  const assignee = redactSecrets(issue.assignee?.name ?? 'Unassigned', extraSecrets)
  const assigneeName = sanitizePersonName(issue.assignee?.name, extraSecrets)
  const creatorName = sanitizePersonName(issue.creator?.name, extraSecrets)

  tickets.push({
    key: ticketKey,
    title,
    state: statusName,
    provider: 'linear',
    ...(statusCategory ? { statusCategory } : {}),
    statusBucket,
    tone,
    repo: '',
    url: issueUrl,
    ...(assigneeName ? { assignee: assigneeName } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
    updatedAt
  })

  const createdAt = issue.createdAt ? pickTimestamp(issue.createdAt, updatedAt) : null
  const isOldTicket = createdAt !== null && createdAt < now - LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  const ticketSelfAuthored = Boolean(viewerId && issue.creator?.id && issue.creator.id === viewerId)
  if (!isOldTicket) {
    events.push({
      id: `linear:ticket:${identifier}`,
      provider: 'linear',
      ticketKey,
      kind: 'ticket',
      title: 'New ticket',
      author: creatorName || assignee,
      subtitle: `${identifier} · ${teamKey}`,
      body: title,
      url: issueUrl,
      stateLabel: formatStatusLabel(statusName),
      stateTone: tone,
      timestamp: createdAt ?? updatedAt,
      ...(ticketSelfAuthored ? { selfAuthored: true } : {})
    })
  }
  const comments = issue.comments?.nodes ?? []
  const statusEvId = `linear:status:${identifier}:${updatedAt}`
  const prevStatusEv = previousEvents?.get(statusEvId)
  const prevTicket = previousTickets?.get(ticketKey)
  const statusChanged = Boolean(prevTicket && prevTicket.state !== statusName)
  // A ticket first seen in this poll already gets "New ticket" above, and a ticket whose updated time is unchanged
  // since the last poll has nothing new: neither adds "Ticket updated".
  const newTicketThisPoll = !isOldTicket && !prevTicket
  const unchangedSinceLastPoll = prevTicket?.updatedAt === updatedAt
  const commentAtUpdatedAt = comments.some((c) => {
    if (!c || !c.id || !(c.body ?? '').trim()) return false
    const cTs = pickTimestamp(c.updatedAt ?? c.createdAt, 0)
    return cTs > 0 && Math.abs(cTs - updatedAt) <= 1_000
  })

  if (prevStatusEv) {
    events.push({
      id: statusEvId,
      provider: 'linear',
      ticketKey,
      kind: 'status',
      title: prevStatusEv.title,
      author: prevStatusEv.author,
      subtitle: `${identifier} · ${teamKey}`,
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
        provider: 'linear',
        ticketKey,
        kind: 'status',
        title: `Status ${formatStatusLabel(statusName)}`,
        author: 'Linear',
        subtitle: `${identifier} · ${teamKey}`,
        body: title,
        url: issueUrl,
        stateLabel: formatStatusLabel(statusName),
        stateTone: tone,
        timestamp: updatedAt
      })
    } else if (!commentAtUpdatedAt) {
      events.push({
        id: statusEvId,
        provider: 'linear',
        ticketKey,
        kind: 'status',
        title: 'Ticket updated',
        author: 'Linear',
        subtitle: `${identifier} · ${teamKey}`,
        body: title,
        url: issueUrl,
        stateLabel: formatStatusLabel(statusName),
        stateTone: tone,
        timestamp: updatedAt
      })
    }
  }

  for (const comment of comments) {
    if (!comment || !comment.id) continue
    const author = redactSecrets(comment.user?.name ?? 'Linear user', extraSecrets)
    const text = truncateText(redactSecrets((comment.body ?? '').trim(), extraSecrets), 900)
    if (!text) continue
    const selfAuthored = Boolean(viewerId && comment.user?.id && comment.user.id === viewerId)
    events.push({
      id: `linear:comment:${comment.id}`,
      provider: 'linear',
      ticketKey,
      kind: 'comment',
      title: 'New comment',
      author,
      subtitle: `${author} · ${identifier}`,
      body: text,
      url: validateExternalLink(comment.url ?? issueUrl),
      timestamp: pickTimestamp(comment.updatedAt ?? comment.createdAt, updatedAt),
      ...(selfAuthored ? { selfAuthored: true } : {})
    })
  }
}
