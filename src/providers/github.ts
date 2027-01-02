import { createHash } from 'node:crypto'
import type {
  ActivityEvent,
  BadgeTone,
  DeliverySettings,
  GitHubDiscoverResult,
  GitHubRepoSummary,
  GitHubTestResult,
  ProviderFetchResult,
  TicketRecord
} from '../protocol'
import { extractTicketKeys, normalizeSha } from '../core/correlate'
import { githubTicketKey } from '../core/keys'
import { redactSecrets, sanitizeErrorMessage, sanitizePersonName, truncateText, validateExternalLink } from '../core/security'
import { formatStatusLabel, formatStatusSuffix, mapTicketBucket } from '../core/ticketStatus'
import { parseScopeList } from './gitlab'
import { ProviderHttpError, safeFetchText } from './http'

// GitHub REST API (github.com). Read-only polling only; no log downloads and no write operations.
const API = 'https://api.github.com'
const API_HEADERS_BASE = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28'
}
const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const DEFAULT_MAX_REPOS_PER_CYCLE = 5
const DEFAULT_DISCOVERY_MAX_PAGES = 5
const DISCOVERY_PER_PAGE = 100
const MAX_PAGES = 2
const PAGE_SIZE = 30
const PR_PAGE_SIZE = 20
const MAX_PR_REVIEWS_FETCH = 5
const RUNS_PAGE_SIZE = 15
const LOOKBACK_DAYS = 7
// owner: GitHub login rules. repo: letters, digits, '_', '.', '-' but never the '.' or '..' segments.
const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_SEGMENT_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

export interface GitHubProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxReposPerCycle?: number
  maxDiscoveryPages?: number
  cache?: GitHubRepoCache
  now?: number
}

interface GitHubUserApi {
  login?: string
  name?: string
}

interface GitHubRepoApi {
  id?: number
  name?: string
  full_name?: string
  private?: boolean
  html_url?: string
}

interface GitHubIssue {
  id?: number
  number: number
  title?: string
  body?: string | null
  state?: string
  html_url?: string
  updated_at?: string
  user?: { login?: string; name?: string } | null
  assignee?: { login?: string; name?: string } | null
  assignees?: Array<{ login?: string; name?: string }> | null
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

interface GitHubPull {
  number: number
  title?: string
  body?: string | null
  state?: string
  draft?: boolean
  html_url?: string
  updated_at?: string
  merged_at?: string | null
  merge_commit_sha?: string | null
  user?: { login?: string } | null
  head?: { ref?: string; sha?: string }
  base?: { ref?: string }
}

interface GitHubReview {
  id: number
  state?: string
  body?: string | null
  html_url?: string
  commit_id?: string
  submitted_at?: string
  user?: { login?: string } | null
}

interface GitHubWorkflowRun {
  id: number
  name?: string
  display_title?: string
  run_number?: number
  status?: string
  conclusion?: string | null
  head_branch?: string
  head_sha?: string
  html_url?: string
  updated_at?: string
  created_at?: string
  actor?: { login?: string } | null
  head_commit?: { message?: string } | null
}

interface CachedRepoList {
  at: number
  repos: GitHubRepoSummary[]
  truncated: boolean
  source: 'user_repos' | 'scope'
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

export class GitHubRepoCache {
  private readonly ttlMs: number
  private generation = 0
  private lastTokenFp: string | null = null
  private userLogin: string | null = null
  private entries = new Map<string, CachedRepoList>()
  private cursors = new Map<string, number>()
  private baselineSeen = new Map<string, Set<string>>()

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = ttlMs
  }

  currentGeneration(): number {
    return this.generation
  }

  private ensureContext(tokenFp: string): void {
    if (this.lastTokenFp !== tokenFp) {
      this.clear()
      this.lastTokenFp = tokenFp
    }
  }

  get(token: string, scopeKey: string, now = Date.now()): CachedRepoList | null {
    this.ensureContext(hashToken(token))
    const entry = this.entries.get(scopeKey)
    if (!entry) return null
    if (now - entry.at >= this.ttlMs) {
      this.entries.delete(scopeKey)
      return null
    }
    return entry
  }

  set(token: string, scopeKey: string, value: Omit<CachedRepoList, 'at'>, now = Date.now()): void {
    this.ensureContext(hashToken(token))
    this.entries.set(scopeKey, { ...value, at: now })
  }

  takeRotationBatch<T>(token: string, scopeKey: string, items: T[], maxPerCycle: number): {
    batch: T[]
    partial: boolean
  } {
    this.ensureContext(hashToken(token))
    if (items.length <= maxPerCycle) {
      this.cursors.set(scopeKey, 0)
      return { batch: items, partial: false }
    }
    const startIndex = (this.cursors.get(scopeKey) ?? 0) % items.length
    const batch: T[] = []
    for (let i = 0; i < maxPerCycle; i++) {
      batch.push(items[(startIndex + i) % items.length])
    }
    this.cursors.set(scopeKey, (startIndex + maxPerCycle) % items.length)
    return { batch, partial: true }
  }

  markBaselinePolled(token: string, scopeKey: string, polledRepos: readonly string[]): void {
    this.ensureContext(hashToken(token))
    let seen = this.baselineSeen.get(scopeKey)
    if (!seen) {
      seen = new Set<string>()
      this.baselineSeen.set(scopeKey, seen)
    }
    for (const r of polledRepos) seen.add(r.toLowerCase())
  }

  isBaselineComplete(token: string, scopeKey: string, allRepos: readonly string[]): boolean {
    this.ensureContext(hashToken(token))
    const seen = this.baselineSeen.get(scopeKey)
    if (!seen) return allRepos.length === 0
    return allRepos.every((r) => seen.has(r.toLowerCase()))
  }

  getUserLogin(token: string): string | null {
    this.ensureContext(hashToken(token))
    return this.userLogin
  }

  setUserLogin(token: string, login: string): void {
    this.ensureContext(hashToken(token))
    this.userLogin = login
  }

  clear(): void {
    this.generation += 1
    this.userLogin = null
    this.entries.clear()
    this.cursors.clear()
    this.baselineSeen.clear()
    this.lastTokenFp = null
  }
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
}

// Each path segment is encoded on its own so a crafted value cannot change the request path.
function repoPath(repo: string): string {
  return repo.split('/').map((part) => encodeURIComponent(part)).join('/')
}

function hasAnyGitHubFeature(settings: DeliverySettings): boolean {
  return Boolean(settings.githubIssuesEnabled || settings.githubPullsEnabled || settings.githubActionsEnabled)
}

export function validateGitHubConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  if (invalidGitHubRepos(settings.githubRepos).length > 0) {
    return { ok: false, reason: 'GitHub repo scope contains an entry that is not in owner/repo format.' }
  }
  if (!hasAnyGitHubFeature(settings)) {
    return { ok: false, reason: 'Enable at least one GitHub feature (Issues, Pull requests, or GitHub Actions).' }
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

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/i.exec(part)
    if (!match) continue
    try {
      const parsed = new URL(match[1])
      if (parsed.origin === API) return parsed.toString()
    } catch {
      return null
    }
  }
  return null
}

function dedupRepos(repos: GitHubRepoSummary[]): GitHubRepoSummary[] {
  const seen = new Set<string>()
  const out: GitHubRepoSummary[] = []
  for (const r of repos) {
    const key = r.fullName.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(r)
  }
  return out
}

function isRateLimitError(err: unknown): boolean {
  return err instanceof ProviderHttpError && (err.status === 429 || (err.status === 403 && err.retryAfterMs !== undefined))
}

// Sanitized summary for per-feature notices: never echoes tokens or HTTP response bodies.
function describeFeatureError(err: unknown): string {
  if (err instanceof ProviderHttpError) {
    if (err.status === 401) return 'HTTP 401 — check that your GitHub token is valid and not expired'
    if (err.status > 0) return `HTTP ${err.status}`
    if (/timed out/i.test(err.message)) return 'request timed out'
    if (/cancelled/i.test(err.message)) return 'request cancelled'
    if (/exceeds the safe limit/i.test(err.message)) return 'response exceeded the safe size limit'
    return 'network error'
  }
  if (err instanceof SyntaxError) return 'invalid JSON response'
  return 'unexpected error'
}

function classifyGitHubError(err: unknown, extraSecrets: readonly string[]): {
  code: 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  message: string
} {
  if (err instanceof ProviderHttpError) {
    if (err.status === 401) {
      return { code: 'unauthorized', message: 'GitHub rejected the token (HTTP 401). Check that the token is valid and not expired.' }
    }
    if (isRateLimitError(err)) {
      return { code: 'rate_limited', message: 'GitHub rate limit reached. Wait before trying again.' }
    }
    if (err.status === 403) {
      return {
        code: 'forbidden',
        message: 'GitHub denied access (HTTP 403). Check repository access and fine-grained PAT read-only permissions (Metadata, Issues, Pull requests, Actions).'
      }
    }
  }
  return { code: 'failed', message: sanitizeErrorMessage(err, extraSecrets) }
}

export async function resolveGitHubRepos(options: {
  token: string
  headers: Record<string, string>
  scopeRaw: string
  timeoutMs: number
  fetchImpl?: typeof fetch
  maxDiscoveryPages: number
  cache?: GitHubRepoCache
  refresh?: boolean
  now: number
}): Promise<{ repos: GitHubRepoSummary[]; truncated: boolean; source: 'user_repos' | 'scope'; fromCache: boolean; scopeKey: string; cacheGen?: number }> {
  if (invalidGitHubRepos(options.scopeRaw).length > 0) {
    throw new Error('GitHub repo scope contains an entry that is not in owner/repo format.')
  }
  const explicit = parseGitHubRepos(options.scopeRaw)
  const scopeKey = explicit.length === 0 ? '__user_repos__' : explicit.slice().sort().join(',')
  const source: 'user_repos' | 'scope' = explicit.length === 0 ? 'user_repos' : 'scope'
  const extraSecrets = [options.token]

  if (!options.refresh && options.cache) {
    const cached = options.cache.get(options.token, scopeKey, options.now)
    if (cached) return { ...cached, fromCache: true, scopeKey, cacheGen: options.cache.currentGeneration() }
  }
  // Capture generation after get()/ensureContext() so a new token switch before fetch is allowed to cache,
  // while any clear()/token change during the async fetch blocks stale cache writes.
  if (options.refresh && options.cache) {
    options.cache.get(options.token, scopeKey, options.now)
  }
  const startCacheGen = options.cache?.currentGeneration()

  let repos: GitHubRepoSummary[]
  let truncated = false
  if (explicit.length > 0) {
    repos = explicit.map((fullName) => ({
      id: -1,
      fullName,
      name: fullName.split('/')[1] ?? fullName
    }))
  } else {
    // Blank scope: authenticated repositories allowed by the token (never public-only crawl).
    const collected: GitHubRepoSummary[] = []
    let nextUrl: string | null = `${API}/user/repos?per_page=${DISCOVERY_PER_PAGE}&sort=pushed&direction=desc&page=1`
    for (let page = 1; page <= options.maxDiscoveryPages && nextUrl; page++) {
      const res = await safeFetchText(nextUrl, {
        headers: options.headers,
        expectedOrigin: API,
        timeoutMs: options.timeoutMs,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
      const items = JSON.parse(res.text) as GitHubRepoApi[]
      if (!Array.isArray(items)) {
        throw new Error('GitHub returned an unexpected repository list response.')
      }
      for (const item of items) {
        if (!item || typeof item.full_name !== 'string' || !isValidRepo(item.full_name)) continue
        collected.push({
          id: typeof item.id === 'number' ? item.id : -1,
          fullName: item.full_name.toLowerCase(),
          name: truncateText(redactSecrets(String(item.name ?? item.full_name), extraSecrets), 100),
          private: Boolean(item.private),
          webUrl: validateExternalLink(item.html_url)
        })
      }
      const headerNext = parseNextLink(res.headers.get('link'))
      const hasMore = headerNext !== null || (res.headers.get('link') === null && items.length >= DISCOVERY_PER_PAGE)
      if (!hasMore) break
      if (page === options.maxDiscoveryPages) {
        truncated = true
        break
      }
      nextUrl = headerNext ?? `${API}/user/repos?per_page=${DISCOVERY_PER_PAGE}&sort=pushed&direction=desc&page=${page + 1}`
    }
    repos = dedupRepos(collected)
  }

  if (options.cache && options.cache.currentGeneration() === startCacheGen) {
    options.cache.set(options.token, scopeKey, { repos, truncated, source }, options.now)
  }
  return { repos, truncated, source, fromCache: false, scopeKey, cacheGen: startCacheGen }
}

export async function testGitHubConnection(options: {
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<GitHubTestResult> {
  const token = options.token?.trim()
  if (!token) {
    return { ok: false, code: 'missing_token', message: 'The GitHub token is not saved in Orca secrets.' }
  }
  const extraSecrets = [token]
  try {
    const res = await safeFetchText(`${API}/user`, {
      headers: { ...API_HEADERS_BASE, Authorization: `Bearer ${token}` },
      expectedOrigin: API,
      timeoutMs: options.timeoutMs ?? 10_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
    const user = JSON.parse(res.text) as GitHubUserApi
    const username = truncateText(redactSecrets(String(user?.login ?? user?.name ?? ''), extraSecrets), 80)
    return {
      ok: true,
      username: username || undefined,
      message: username
        ? `Connected to GitHub as ${username} (read-only check).`
        : 'Connected to GitHub (read-only check).'
    }
  } catch (err) {
    const mapped = classifyGitHubError(err, extraSecrets)
    return { ok: false, code: mapped.code, message: mapped.message }
  }
}

export async function discoverGitHubRepos(options: {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxDiscoveryPages?: number
  cache?: GitHubRepoCache
  refresh?: boolean
  now?: number
}): Promise<GitHubDiscoverResult> {
  if (invalidGitHubRepos(options.settings.githubRepos).length > 0) {
    return {
      ok: false,
      code: 'invalid_scope',
      repos: [],
      truncated: false,
      message: 'GitHub repo scope contains an entry that is not in owner/repo format.'
    }
  }
  const token = options.token?.trim()
  if (!token) {
    return { ok: false, code: 'missing_token', repos: [], truncated: false, message: 'The GitHub token is not saved in Orca secrets.' }
  }
  const extraSecrets = [token]
  try {
    const resolved = await resolveGitHubRepos({
      token,
      headers: { ...API_HEADERS_BASE, Authorization: `Bearer ${token}` },
      scopeRaw: options.settings.githubRepos,
      timeoutMs: options.timeoutMs ?? 12_000,
      fetchImpl: options.fetchImpl,
      maxDiscoveryPages: options.maxDiscoveryPages ?? DEFAULT_DISCOVERY_MAX_PAGES,
      cache: options.cache,
      refresh: options.refresh,
      now: options.now ?? Date.now()
    })
    const label = resolved.source === 'user_repos' ? 'repository(ies) accessible to this token' : 'repository(ies) from scope'
    const parts = [`Found ${resolved.repos.length} ${label}${resolved.fromCache ? ' (cached)' : ''}.`]
    if (resolved.truncated) {
      parts.push('Discovery reached the page limit (500 repositories); narrow your repo scope to cover every repository.')
    }
    return {
      ok: true,
      source: resolved.source,
      repos: resolved.repos,
      truncated: resolved.truncated,
      fromCache: resolved.fromCache,
      message: parts.join(' ')
    }
  } catch (err) {
    const mapped = classifyGitHubError(err, extraSecrets)
    return { ok: false, code: mapped.code, repos: [], truncated: false, message: mapped.message }
  }
}

export async function fetchGitHub(options: GitHubProviderOptions): Promise<ProviderFetchResult> {
  if (invalidGitHubRepos(options.settings.githubRepos).length > 0) {
    throw new Error('GitHub repo scope contains an entry that is not in owner/repo format.')
  }
  if (!hasAnyGitHubFeature(options.settings)) {
    throw new Error('Enable at least one GitHub feature (Issues, Pull requests, or GitHub Actions).')
  }
  const token = options.token?.trim()
  if (!token) throw new Error('The GitHub token is not available in Orca secrets.')

  const headers: Record<string, string> = {
    ...API_HEADERS_BASE,
    Authorization: `Bearer ${token}`
  }
  const extraSecrets = [token]
  const now = options.now ?? Date.now()
  const cutoffMs = now - LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  const since = new Date(cutoffMs).toISOString()
  const timeoutMs = options.timeoutMs ?? 12_000
  const maxReposPerCycle = Math.max(1, options.maxReposPerCycle ?? DEFAULT_MAX_REPOS_PER_CYCLE)

  const resolved = await resolveGitHubRepos({
    token,
    headers,
    scopeRaw: options.settings.githubRepos,
    timeoutMs,
    fetchImpl: options.fetchImpl,
    maxDiscoveryPages: options.maxDiscoveryPages ?? DEFAULT_DISCOVERY_MAX_PAGES,
    cache: options.cache,
    now
  })

  const { batch: selectedRepos, partial } = options.cache
    ? options.cache.takeRotationBatch(token, resolved.scopeKey, resolved.repos, maxReposPerCycle)
    : {
        batch: resolved.repos.slice(0, maxReposPerCycle),
        partial: resolved.repos.length > maxReposPerCycle
      }
  const activeRepos = resolved.repos.map((r) => r.fullName)
  const polledRepos: string[] = []
  const baselineReadyRepos: string[] = []
  const completedScopes: string[] = []
  const failedFeatures: Array<{ repo: string; kinds: ActivityEvent['kind'][] }> = []
  const notices: string[] = []
  if (partial) {
    notices.push(`Polling ${selectedRepos.length} of ${resolved.repos.length} GitHub repositories per cycle (rotating).`)
  }
  if (resolved.truncated) {
    notices.push('GitHub repository discovery hit the page limit (500); narrow the repo scope to cover every repository.')
  }

  const tickets: Omit<TicketRecord, 'follow' | 'correlation'>[] = []
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  const enabledCount =
    Number(Boolean(options.settings.githubIssuesEnabled)) +
    Number(Boolean(options.settings.githubPullsEnabled)) +
    Number(Boolean(options.settings.githubActionsEnabled))

  let reposWithHardErrorOnly = 0
  let lastBatchHardError: unknown = null
  let githubLogin: string | null = null
  if (options.settings.githubIssuesEnabled && selectedRepos.length > 0) {
    const resolvedUser = await resolveAuthenticatedGitHubLogin(token, headers, extraSecrets, timeoutMs, options.cache, options.fetchImpl)
    githubLogin = resolvedUser.login
    if (resolvedUser.notice) notices.push(resolvedUser.notice)
  }

  for (const repoObj of selectedRepos) {
    const repo = repoObj.fullName
    polledRepos.push(repo)
    let featureFailures = 0
    let lastHardError: unknown = null

    if (options.settings.githubIssuesEnabled) {
      try {
        await fetchIssuesForRepo(repo, since, githubLogin, headers, extraSecrets, now, timeoutMs, options.fetchImpl, tickets, events)
        completedScopes.push(`github:${repo.toLowerCase()}:issues`)
      } catch (err) {
        if (isRateLimitError(err)) throw err
        featureFailures += 1
        if (err instanceof ProviderHttpError && (err.status === 403 || err.status === 404)) {
          notices.push(`Issues permission missing for ${repo}; grant Issues: Read-only to your GitHub token.`)
        } else {
          lastHardError = err
          lastBatchHardError = err
          failedFeatures.push({ repo, kinds: ['ticket', 'comment'] })
          notices.push(`Issues failed for ${repo} (${describeFeatureError(err)}); kept previous cached items.`)
        }
      }
    }

    if (options.settings.githubPullsEnabled) {
      try {
        await fetchPullsForRepo(repo, cutoffMs, headers, extraSecrets, now, timeoutMs, options.fetchImpl, events, notices)
        completedScopes.push(`github:${repo.toLowerCase()}:pulls`)
      } catch (err) {
        if (isRateLimitError(err)) throw err
        featureFailures += 1
        if (err instanceof ProviderHttpError && (err.status === 403 || err.status === 404)) {
          notices.push(`Pull requests permission missing for ${repo}; grant Pull requests: Read-only to your GitHub token.`)
        } else {
          lastHardError = err
          lastBatchHardError = err
          failedFeatures.push({ repo, kinds: ['mr', 'note'] })
          notices.push(`Pull requests failed for ${repo} (${describeFeatureError(err)}); kept previous cached items.`)
        }
      }
    }

    if (options.settings.githubActionsEnabled) {
      try {
        await fetchActionsForRepo(repo, cutoffMs, headers, extraSecrets, now, timeoutMs, options.fetchImpl, events)
        completedScopes.push(`github:${repo.toLowerCase()}:actions`)
      } catch (err) {
        if (isRateLimitError(err)) throw err
        featureFailures += 1
        if (err instanceof ProviderHttpError && (err.status === 403 || err.status === 404)) {
          notices.push(`Actions permission missing for ${repo}; grant Actions: Read-only to your GitHub token.`)
        } else {
          lastHardError = err
          lastBatchHardError = err
          failedFeatures.push({ repo, kinds: ['build'] })
          notices.push(`Actions failed for ${repo} (${describeFeatureError(err)}); kept previous cached items.`)
        }
      }
    }

    if (lastHardError && featureFailures === enabledCount) {
      reposWithHardErrorOnly += 1
    }
    if (featureFailures === 0) {
      baselineReadyRepos.push(repo)
    }
  }

  if (lastBatchHardError && reposWithHardErrorOnly === selectedRepos.length) {
    throw lastBatchHardError
  }

  let baselineComplete = true
  if (options.cache && options.cache.currentGeneration() === resolved.cacheGen) {
    options.cache.markBaselinePolled(token, resolved.scopeKey, baselineReadyRepos)
    baselineComplete = options.cache.isBaselineComplete(token, resolved.scopeKey, activeRepos)
  } else if (partial || failedFeatures.length > 0 || completedScopes.length < selectedRepos.length * enabledCount) {
    baselineComplete = false
  }

  return {
    tickets,
    events,
    partial,
    polledRepos,
    activeRepos,
    failedFeatures: failedFeatures.length > 0 ? failedFeatures : undefined,
    completedScopes,
    baselineComplete,
    notice: notices.length > 0 ? Array.from(new Set(notices)).join(' ') : null
  }
}

async function resolveAuthenticatedGitHubLogin(
  token: string,
  headers: Record<string, string>,
  extraSecrets: readonly string[],
  timeoutMs: number,
  cache: GitHubRepoCache | undefined,
  fetchImpl: typeof fetch | undefined
): Promise<{ login: string | null; notice?: string }> {
  const cached = cache?.getUserLogin(token)
  if (cached) return { login: cached }
  try {
    const res = await safeFetchText(`${API}/user`, {
      headers,
      expectedOrigin: API,
      timeoutMs,
      extraSecrets,
      fetchImpl
    })
    const parsed = JSON.parse(res.text) as unknown
    const login =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as GitHubUserApi).login === 'string'
        ? (parsed as GitHubUserApi).login!.trim()
        : ''
    if (!login) {
      return {
        login: null,
        notice: 'Could not determine your GitHub username (GET /user returned no login); showing repository issues not limited to you.'
      }
    }
    cache?.setUserLogin(token, login)
    return { login }
  } catch (err) {
    if (err instanceof ProviderHttpError && err.status === 401) throw err
    if (isRateLimitError(err)) throw err
    return {
      login: null,
      notice: 'Could not determine your GitHub username (GET /user failed); showing repository issues not limited to you.'
    }
  }
}

async function fetchIssuesForRepo(
  repo: string,
  since: string,
  assigneeLogin: string | null,
  headers: Record<string, string>,
  extraSecrets: readonly string[],
  now: number,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[],
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): Promise<void> {
  const assigneeLower = assigneeLogin ? assigneeLogin.toLowerCase() : null
  const assigneeParam = assigneeLogin ? `&assignee=${encodeURIComponent(assigneeLogin)}` : ''
  const issuesSeen = new Set<number>()
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${API}/repos/${repoPath(repo)}/issues?state=all&sort=updated&direction=desc&since=${encodeURIComponent(since)}${assigneeParam}&per_page=${PAGE_SIZE}&page=${page}`
    const res = await safeFetchText(url, { headers, expectedOrigin: API, timeoutMs, extraSecrets, fetchImpl })
    const items = JSON.parse(res.text) as GitHubIssue[]
    if (!Array.isArray(items)) break
    for (const item of items) {
      if (!item || typeof item.number !== 'number' || item.pull_request) continue
      if (assigneeLower) {
        const assignedLogins = [
          item.assignee?.login,
          ...(Array.isArray(item.assignees) ? item.assignees.map((a) => a?.login) : [])
        ]
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.toLowerCase())
        if (assignedLogins.length > 0 && !assignedLogins.includes(assigneeLower)) continue
      }
      issuesSeen.add(item.number)
      collectIssue(repo, item, extraSecrets, now, tickets, events)
    }
    if (items.length < PAGE_SIZE) break
  }

  if (issuesSeen.size > 0) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const commentsUrl = `${API}/repos/${repoPath(repo)}/issues/comments?sort=updated&direction=desc&since=${encodeURIComponent(since)}&per_page=${PAGE_SIZE}&page=${page}`
      const res = await safeFetchText(commentsUrl, { headers, expectedOrigin: API, timeoutMs, extraSecrets, fetchImpl })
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

async function fetchPullsForRepo(
  repo: string,
  cutoffMs: number,
  headers: Record<string, string>,
  extraSecrets: readonly string[],
  now: number,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[],
  notices: string[]
): Promise<void> {
  const url = `${API}/repos/${repoPath(repo)}/pulls?state=all&sort=updated&direction=desc&per_page=${PR_PAGE_SIZE}&page=1`
  const res = await safeFetchText(url, { headers, expectedOrigin: API, timeoutMs, extraSecrets, fetchImpl })
  const pulls = JSON.parse(res.text) as GitHubPull[]
  if (!Array.isArray(pulls)) return

  let reviewFetches = 0
  for (const pr of pulls) {
    if (!pr || typeof pr.number !== 'number') continue
    // Filter and timestamp by updated_at so older merged PRs with recent activity/reviews remain visible.
    const updatedAt = pickTimestamp(pr.updated_at ?? pr.merged_at ?? undefined, now)
    if ((pr.updated_at || pr.merged_at) && updatedAt < cutoffMs) continue

    const sha = pr.head?.sha
    const targetBranch = pr.base?.ref ?? 'main'
    const sourceBranch = pr.head?.ref ?? ''
    const safeSourceBranch = sourceBranch.trim() ? redactSecrets(sourceBranch.trim(), extraSecrets) : undefined
    const title = truncateText(redactSecrets(pr.title ?? `PR #${pr.number}`, extraSecrets), 180)
    const author = redactSecrets(pr.user?.login ?? 'GitHub', extraSecrets)
    const webUrl = validateExternalLink(pr.html_url)
    const stateInfo: { key: string; label: string; tone: BadgeTone } = pr.merged_at
      ? { key: 'merged', label: 'Merged', tone: 'violet' }
      : pr.state === 'closed'
        ? { key: 'closed', label: 'Closed', tone: 'gray' }
        : pr.draft
          ? { key: 'draft', label: 'Draft', tone: 'gray' }
          : { key: 'open', label: 'Open', tone: 'blue' }

    const hintKeys = extractTicketKeys([title, sourceBranch, pr.body ?? ''].join(' '))
    const guessedKey = hintKeys.length === 1 ? hintKeys[0] : null

    events.push({
      id: `github:pr:${repo}#${pr.number}:${stateInfo.key}:${(sha ?? '').slice(0, 12)}`,
      provider: 'github',
      ticketKey: guessedKey,
      kind: 'mr',
      title: `PR #${pr.number} · ${stateInfo.label}`,
      author,
      subtitle: `${repo} → ${targetBranch}`,
      body: truncateText(redactSecrets(`${title}${pr.body ? '\n' + pr.body : ''}`, extraSecrets), 800),
      url: webUrl,
      repo,
      branch: targetBranch,
      ...(safeSourceBranch ? { sourceBranch: safeSourceBranch } : {}),
      sha,
      // Only a merged PR has a real merge commit; before that the API reports a test merge (v0.3.9).
      ...(pr.merged_at && normalizeSha(pr.merge_commit_sha) ? { extraShas: [normalizeSha(pr.merge_commit_sha)] } : {}),
      mrIid: pr.number,
      stateLabel: stateInfo.label,
      stateTone: stateInfo.tone,
      timestamp: updatedAt
    })

    if (reviewFetches >= MAX_PR_REVIEWS_FETCH) continue
    reviewFetches += 1
    try {
      const reviewsUrl = `${API}/repos/${repoPath(repo)}/pulls/${pr.number}/reviews?per_page=20`
      const rvRes = await safeFetchText(reviewsUrl, { headers, expectedOrigin: API, timeoutMs, extraSecrets, fetchImpl })
      const reviews = JSON.parse(rvRes.text) as GitHubReview[]
      if (!Array.isArray(reviews)) continue
      for (const rv of reviews) {
        if (!rv || typeof rv.id !== 'number') continue
        const st = String(rv.state ?? '').toUpperCase()
        if (st === 'PENDING' || !st) continue
        const rvMeta: { title: string; label: string; tone: BadgeTone } =
          st === 'APPROVED'
            ? { title: 'Review approved', label: 'Approved', tone: 'green' }
            : st === 'CHANGES_REQUESTED'
              ? { title: 'Changes requested', label: 'Changes requested', tone: 'amber' }
              : st === 'DISMISSED'
                ? { title: 'Review dismissed', label: 'Dismissed', tone: 'gray' }
                : { title: 'PR review comment', label: 'Commented', tone: 'blue' }
        const rvAuthor = redactSecrets(rv.user?.login ?? 'Reviewer', extraSecrets)
        const rvBody = truncateText(redactSecrets((rv.body ?? '').trim() || `Review status: ${rvMeta.label}.`, extraSecrets), 700)
        events.push({
          id: `github:review:${repo}#${pr.number}:${rv.id}`,
          provider: 'github',
          ticketKey: guessedKey,
          kind: 'note',
          title: rvMeta.title,
          author: rvAuthor,
          subtitle: `${rvAuthor} · PR #${pr.number} · ${repo}`,
          body: rvBody,
          url: validateExternalLink(rv.html_url ?? pr.html_url),
          repo,
          branch: targetBranch,
          ...(safeSourceBranch ? { sourceBranch: safeSourceBranch } : {}),
          sha: rv.commit_id ?? sha,
          mrIid: pr.number,
          stateLabel: rvMeta.label,
          stateTone: rvMeta.tone,
          timestamp: pickTimestamp(rv.submitted_at, updatedAt)
        })
      }
    } catch (err) {
      if (isRateLimitError(err)) throw err
      if (!(err instanceof ProviderHttpError && (err.status === 403 || err.status === 404))) {
        notices.push(`Pull request reviews failed for ${repo} #${pr.number} (${describeFeatureError(err)}).`)
      }
      // Keep the PR event intact if its reviews request fails.
    }
  }
}

async function fetchActionsForRepo(
  repo: string,
  cutoffMs: number,
  headers: Record<string, string>,
  extraSecrets: readonly string[],
  now: number,
  timeoutMs: number,
  fetchImpl: typeof fetch | undefined,
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
): Promise<void> {
  const url = `${API}/repos/${repoPath(repo)}/actions/runs?per_page=${RUNS_PAGE_SIZE}`
  const res = await safeFetchText(url, { headers, expectedOrigin: API, timeoutMs, extraSecrets, fetchImpl })
  const payload = JSON.parse(res.text) as { workflow_runs?: GitHubWorkflowRun[] }
  const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : []

  for (const run of runs) {
    if (!run || typeof run.id !== 'number') continue
    const updatedAt = pickTimestamp(run.updated_at ?? run.created_at, now)
    if ((run.updated_at || run.created_at) && updatedAt < cutoffMs) continue

    const wfName = redactSecrets(run.name || 'Workflow', extraSecrets)
    const runNum = typeof run.run_number === 'number' ? run.run_number : run.id
    const conclusion = (run.conclusion ?? '').toLowerCase()
    const status = (run.status ?? '').toLowerCase()
    const stateInfo: { label: string; tone: BadgeTone; suffix: string } =
      status !== 'completed'
        ? { label: 'Running', tone: 'blue', suffix: 'running' }
        : conclusion === 'success'
          ? { label: 'Succeeded', tone: 'green', suffix: 'succeeded' }
          : conclusion === 'action_required'
            ? { label: 'Action required', tone: 'red', suffix: 'action required' }
            : conclusion === 'failure' || conclusion === 'timed_out'
              ? { label: 'Failed', tone: 'red', suffix: conclusion === 'timed_out' ? 'timed out' : 'failed' }
              : conclusion === 'cancelled' || conclusion === 'skipped'
                ? { label: 'Cancelled', tone: 'gray', suffix: conclusion }
                : { label: formatStatusLabel(conclusion, 'Done'), tone: 'gray', suffix: conclusion ? formatStatusSuffix(conclusion) : 'finished' }

    const hintKeys = extractTicketKeys([wfName, run.display_title ?? '', run.head_branch ?? '', run.head_commit?.message ?? ''].join(' '))
    const guessedKey = hintKeys.length === 1 ? hintKeys[0] : null
    const branch = run.head_branch || undefined
    const sha = run.head_sha || undefined
    const bodyLines = [
      run.display_title ? truncateText(redactSecrets(run.display_title, extraSecrets), 260) : '',
      branch ? `Branch: ${branch}` : '',
      sha ? `SHA: ${sha.slice(0, 12)}` : '',
      conclusion ? `Conclusion: ${formatStatusLabel(conclusion)}` : `Status: ${formatStatusLabel(status || 'queued')}`
    ].filter(Boolean)

    events.push({
      id: `github:run:${repo}:${run.id}:${status}:${conclusion}`,
      provider: 'github',
      ticketKey: guessedKey,
      kind: 'build',
      title: `${wfName} #${runNum} ${stateInfo.suffix}`,
      author: redactSecrets(run.actor?.login ?? 'GitHub Actions', extraSecrets),
      subtitle: [repo, branch].filter(Boolean).join(' · '),
      body: bodyLines.join('\n'),
      url: validateExternalLink(run.html_url),
      repo,
      branch,
      sha,
      buildNumber: runNum,
      stateLabel: stateInfo.label,
      stateTone: stateInfo.tone,
      timestamp: updatedAt
    })
  }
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
  const statusCategory = closed ? 'closed' : 'open'
  const statusBucket = mapTicketBucket({ provider: 'github', state: stateLabel, statusCategory })
  const assigneeName = sanitizePersonName(
    issue.assignee?.name || issue.assignee?.login || issue.assignees?.[0]?.name || issue.assignees?.[0]?.login,
    extraSecrets
  )
  const creatorName = sanitizePersonName(issue.user?.name || issue.user?.login, extraSecrets)

  tickets.push({
    key: ticketKey,
    title,
    state: stateLabel,
    provider: 'github',
    statusCategory,
    statusBucket,
    tone: closed ? 'violet' : 'blue',
    repo,
    url: issueUrl,
    ...(assigneeName ? { assignee: assigneeName } : {}),
    ...(creatorName ? { creator: creatorName } : {}),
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
