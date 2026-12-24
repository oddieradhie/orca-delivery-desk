import type { ActivityEvent, DeliverySettings, ProviderFetchResult, TicketRecord } from '../protocol'
import { githubTicketKey } from '../core/keys'
import { redactSecrets, truncateText, validateExternalLink } from '../core/security'
import { parseScopeList } from './gitlab'
import { safeFetchText } from './http'

// GitHub REST API (github.com). Pull requests share the issues endpoint and are never imported.
const API = 'https://api.github.com'
const MAX_REPOS = 5
const MAX_PAGES = 2
const PAGE_SIZE = 30
const LOOKBACK_DAYS = 7
// owner: GitHub login rules. repo: letters, digits, '_', '.', '-' but never the '.' or '..' segments.
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_SEGMENT_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

export interface GitHubProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface GitHubIssue {
  id?: number
  number: number
  title?: string
  body?: string | null
  state?: string
  html_url?: string
  updated_at?: string
  user?: { login?: string } | null
  pull_request?: unknown
}

interface GitHubComment {
  id: number
  body?: string | null
  html_url?: string
  issue_url?: string
  updated_at?: string
  created_at?: string
  user?: { login?: string } | null
}

function isValidRepo(entry: string): boolean {
  const parts = entry.split('/')
  return parts.length === 2 && OWNER_PATTERN.test(parts[0]) && REPO_SEGMENT_PATTERN.test(parts[1])
}

// Entries that do not match owner/repo. Any of them rejects the whole scope before a request is made.
export function invalidGitHubRepos(raw: string): string[] {
  return parseScopeList(raw).filter((r) => !isValidRepo(r))
}

export function parseGitHubRepos(raw: string): string[] {
  return parseScopeList(raw)
    .filter(isValidRepo)
    .map((r) => r.toLowerCase())
    .slice(0, MAX_REPOS)
}

// Each path segment is encoded on its own so a crafted value cannot change the request path.
function repoPath(repo: string): string {
  return repo.split('/').map((part) => encodeURIComponent(part)).join('/')
}

export function validateGitHubConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  if (parseGitHubRepos(settings.githubRepos).length === 0) {
    return { ok: false, reason: 'GitHub repo scope is not set (format owner/repo).' }
  }
  if (invalidGitHubRepos(settings.githubRepos).length > 0) {
    return { ok: false, reason: 'GitHub repo scope contains an entry that is not in owner/repo format.' }
  }
  if (!hasToken) return { ok: false, reason: 'The GitHub token is not saved in Orca secrets.' }
  return { ok: true }
}

function pickTimestamp(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function issueNumberFromUrl(url: string | undefined): number | null {
  const match = /\/issues\/(\d+)$/.exec(url ?? '')
  return match ? Number(match[1]) : null
}

export async function fetchGitHub(options: GitHubProviderOptions): Promise<ProviderFetchResult> {
  const repos = parseGitHubRepos(options.settings.githubRepos)
  if (repos.length === 0) throw new Error('GitHub repo scope is not set.')
  if (invalidGitHubRepos(options.settings.githubRepos).length > 0) {
    throw new Error('GitHub repo scope contains an entry that is not in owner/repo format.')
  }
  const token = options.token?.trim()
  if (!token) throw new Error('The GitHub token is not available in Orca secrets.')

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28'
  }
  const extraSecrets = [token]
  const now = Date.now()
  const since = new Date(now - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []

  for (const repo of repos) {
    const issuesSeen = new Set<number>()
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `${API}/repos/${repoPath(repo)}/issues?state=all&sort=updated&direction=desc&since=${encodeURIComponent(since)}&per_page=${PAGE_SIZE}&page=${page}`
      const res = await safeFetchText(url, {
        headers,
        expectedOrigin: API,
        timeoutMs: options.timeoutMs ?? 12_000,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
      const items = JSON.parse(res.text) as GitHubIssue[]
      if (!Array.isArray(items)) break
      for (const item of items) {
        if (!item || typeof item.number !== 'number' || item.pull_request) continue
        issuesSeen.add(item.number)
        collectIssue(repo, item, extraSecrets, now, tickets, events)
      }
      if (items.length < PAGE_SIZE) break
    }

    // Comments are fetched per repo (one page) and kept only for issues seen in this cycle,
    // which also drops comments that belong to pull requests.
    // Comments are paged like issues (bounded by MAX_PAGES, newest first). A full page of comments on
    // pull requests or on issues outside this cycle does not stop the scan: the next page is read.
    if (issuesSeen.size > 0) {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const commentsUrl = `${API}/repos/${repoPath(repo)}/issues/comments?sort=updated&direction=desc&since=${encodeURIComponent(since)}&per_page=${PAGE_SIZE}&page=${page}`
        const res = await safeFetchText(commentsUrl, {
          headers,
          expectedOrigin: API,
          timeoutMs: options.timeoutMs ?? 12_000,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const comments = JSON.parse(res.text) as GitHubComment[]
        if (!Array.isArray(comments)) break
        for (const comment of comments) {
          const number = issueNumberFromUrl(comment?.issue_url)
          if (number === null || !issuesSeen.has(number)) continue
          collectComment(repo, number, comment, extraSecrets, now, events)
        }
        if (comments.length < PAGE_SIZE) break
      }
    }
  }

  return { tickets, events }
}

function collectIssue(
  repo: string,
  issue: GitHubIssue,
  extraSecrets: readonly string[],
  now: number,
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[],
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): void {
  const ticketKey = githubTicketKey(repo, issue.number)
  const closed = issue.state === 'closed'
  const title = truncateText(redactSecrets(issue.title ?? `#${issue.number}`, extraSecrets), 180)
  const updatedAt = pickTimestamp(issue.updated_at, now)
  const issueUrl = validateExternalLink(issue.html_url)
  const author = redactSecrets(issue.user?.login ?? 'GitHub', extraSecrets)
  const stateLabel = closed ? 'Closed' : 'Open'

  tickets.push({
    key: ticketKey,
    title,
    state: stateLabel,
    tone: closed ? 'violet' : 'blue',
    repo,
    url: issueUrl,
    updatedAt
  })

  events.push({
    id: `github:issue:${repo}#${issue.number}:${updatedAt}`,
    provider: 'github',
    ticketKey,
    kind: 'ticket',
    title: closed ? 'Issue closed' : 'Issue updated',
    author,
    subtitle: `${repo} · #${issue.number}`,
    body: truncateText(redactSecrets(`${title}${issue.body ? '\n' + issue.body : ''}`, extraSecrets), 600),
    url: issueUrl,
    repo,
    stateLabel,
    stateTone: closed ? 'violet' : 'blue',
    timestamp: updatedAt
  })
}

function collectComment(
  repo: string,
  issueNumber: number,
  comment: GitHubComment,
  extraSecrets: readonly string[],
  now: number,
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): void {
  const text = truncateText(redactSecrets((comment.body ?? '').trim(), extraSecrets), 900)
  if (!text) return
  const author = redactSecrets(comment.user?.login ?? 'GitHub user', extraSecrets)
  events.push({
    id: `github:comment:${repo}:${comment.id}`,
    provider: 'github',
    ticketKey: githubTicketKey(repo, issueNumber),
    kind: 'comment',
    title: 'New comment',
    author,
    subtitle: `${author} · ${repo} #${issueNumber}`,
    body: text,
    url: validateExternalLink(comment.html_url),
    repo,
    timestamp: pickTimestamp(comment.updated_at ?? comment.created_at, now)
  })
}
