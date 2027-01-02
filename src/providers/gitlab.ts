import { createHash } from 'node:crypto'
import type {
  ActivityEvent,
  BadgeTone,
  DeliverySettings,
  GitLabDiscoverResult,
  GitLabProjectSummary,
  GitLabTestResult,
  ProviderFetchResult
} from '../protocol'
import { extractTicketKeys, normalizeSha } from '../core/correlate'
import { redactSecrets, sanitizeErrorMessage, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { ProviderHttpError, safeFetchText } from './http'

const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const DEFAULT_MAX_PROJECTS_PER_CYCLE = 10
const DEFAULT_DISCOVERY_MAX_PAGES = 5
const GITLAB_PER_PAGE = 100
const PATH_SEGMENT_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/

export interface GitLabScopeEntry {
  kind: 'project' | 'group'
  ref: string
}

export interface GitLabProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  perProjectLimit?: number
  maxProjectsPerCycle?: number
  maxDiscoveryPages?: number
  cache?: GitLabProjectCache
  knownRepos?: readonly string[]
  knownEventRepos?: readonly string[]
  now?: number
}

interface GitLabProjectApi {
  id?: number
  name?: string
  path_with_namespace?: string
  web_url?: string
}

interface GitLabUserApi {
  username?: string
  name?: string
}

interface GitLabMergeRequest {
  id?: number
  iid: number
  title?: string
  description?: string
  state?: string
  draft?: boolean
  work_in_progress?: boolean
  source_branch?: string
  target_branch?: string
  sha?: string
  merge_commit_sha?: string | null
  squash_commit_sha?: string | null
  diff_refs?: { head_sha?: string }
  web_url?: string
  updated_at?: string
  merged_at?: string
  created_at?: string
  author?: { name?: string; username?: string }
  references?: { full?: string }
}

interface GitLabNote {
  id: number
  body?: string
  system?: boolean
  author?: { name?: string; username?: string }
  created_at?: string
  updated_at?: string
}

interface GitLabApprovals {
  approved?: boolean
  approved_by?: Array<{ user?: { name?: string; username?: string } }>
}

const GITLAB_UNAUTHORIZED_MESSAGE =
  'GitLab rejected the token (HTTP 401). Check that the token is valid and not expired.'

function gitLabProjectAccessMessage(ref: string, status?: number): string {
  const isNumeric = /^\d+$/.test(ref)
  if (status === 401) {
    return isNumeric
      ? `GitLab rejected the token (HTTP 401) while reading project ID "${ref}". Check that the token is valid and not expired.`
      : `GitLab rejected the token (HTTP 401) while reading project "${ref}". Check that the token is valid and not expired.`
  }
  if (status === 403) {
    return isNumeric
      ? `Access denied to GitLab project ID "${ref}" (HTTP 403). Check that the token has the read_api scope and access to this project.`
      : `Access denied to GitLab project "${ref}" (HTTP 403). Check that the token has the read_api scope and access to this project.`
  }
  return isNumeric
    ? `GitLab project ID "${ref}" was not found or the token cannot access it.`
    : `No GitLab project or group "${ref}" was found or the token cannot access it.`
}

function gitLabGroupAccessMessage(ref: string, status?: number): string {
  if (status === 401) {
    return `GitLab rejected the token (HTTP 401) while reading group "${ref}". Check that the token is valid and not expired.`
  }
  if (status === 403) {
    return `Access denied to GitLab group "${ref}" (HTTP 403). Check that the token has the read_api scope and access to this group.`
  }
  return `GitLab group "${ref}" was not found or the token cannot access it.`
}

function gitLabPathNotFoundMessage(ref: string): string {
  return `No GitLab project or group "${ref}" was found or the token cannot access it.`
}

function isNotFoundError(err: unknown): err is ProviderHttpError {
  return err instanceof ProviderHttpError && err.status === 404
}

function isAccessError(err: unknown): err is ProviderHttpError {
  return err instanceof ProviderHttpError && (err.status === 403 || err.status === 404)
}

function isImplicitPathEntry(rawEntry: string): boolean {
  const trimmed = rawEntry.trim()
  if (/^group:/i.test(trimmed)) return false
  const cleaned = trimmed.replace(/^\/+|\/+$/g, '')
  return cleaned.length > 0 && !/^\d+$/.test(cleaned) && cleaned.includes('/')
}

interface CachedProjectList {
  at: number
  projects: GitLabProjectSummary[]
  truncated: boolean
  source: 'membership' | 'scope'
  notices?: string[]
  effectiveScopeKey?: string
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}

interface CachedScopeEntry {
  at: number
  projects: GitLabProjectSummary[]
  truncated: boolean
  effectiveKind: GitLabScopeEntry['kind']
}

export class GitLabProjectCache {
  private readonly ttlMs: number
  private generation = 0
  private lastBaseUrl: string | null = null
  private lastTokenFp: string | null = null
  private entries = new Map<string, CachedProjectList>()
  private scopeEntries = new Map<string, CachedScopeEntry>()
  private cursors = new Map<string, number>()
  private baselineSeen = new Map<string, Set<string>>()
  private resolvedEntryTypes = new Map<string, 'project' | 'group'>()

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = ttlMs
  }

  currentGeneration(): number {
    return this.generation
  }

  private ensureContext(baseUrl: string, tokenFp: string): void {
    if (this.lastBaseUrl !== baseUrl || this.lastTokenFp !== tokenFp) {
      this.clear()
      this.lastBaseUrl = baseUrl
      this.lastTokenFp = tokenFp
    }
  }

  get(baseUrl: string, token: string, scopeKey: string, now = Date.now()): CachedProjectList | null {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    const entry = this.entries.get(scopeKey)
    if (!entry) return null
    if (now - entry.at >= this.ttlMs) {
      this.entries.delete(scopeKey)
      return null
    }
    return entry
  }

  set(baseUrl: string, token: string, scopeKey: string, value: Omit<CachedProjectList, 'at'>, now = Date.now()): void {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    this.entries.set(scopeKey, { ...value, at: now })
  }

  takeRotationBatch<T>(baseUrl: string, token: string, scopeKey: string, items: T[], maxPerCycle: number): {
    batch: T[]
    partial: boolean
    startIndex: number
  } {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    if (items.length <= maxPerCycle) {
      this.cursors.set(scopeKey, 0)
      return { batch: items, partial: false, startIndex: 0 }
    }
    const startIndex = (this.cursors.get(scopeKey) ?? 0) % items.length
    const batch: T[] = []
    for (let i = 0; i < maxPerCycle; i++) {
      batch.push(items[(startIndex + i) % items.length])
    }
    this.cursors.set(scopeKey, (startIndex + maxPerCycle) % items.length)
    return { batch, partial: true, startIndex }
  }

  markBaselinePolled(baseUrl: string, token: string, scopeKey: string, polledRepos: readonly string[]): void {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    let seen = this.baselineSeen.get(scopeKey)
    if (!seen) {
      seen = new Set<string>()
      this.baselineSeen.set(scopeKey, seen)
    }
    for (const r of polledRepos) seen.add(r.toLowerCase())
  }

  isBaselineComplete(baseUrl: string, token: string, scopeKey: string, allRepos: readonly string[]): boolean {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    const seen = this.baselineSeen.get(scopeKey)
    if (!seen) return allRepos.length === 0
    return allRepos.every((r) => seen.has(r.toLowerCase()))
  }

  getResolvedEntryType(baseUrl: string, token: string, ref: string): 'project' | 'group' | null {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    return this.resolvedEntryTypes.get(ref.toLowerCase()) ?? null
  }

  setResolvedEntryType(baseUrl: string, token: string, ref: string, kind: 'project' | 'group'): void {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    this.resolvedEntryTypes.set(ref.toLowerCase(), kind)
  }

  deleteResolvedEntryType(baseUrl: string, token: string, ref: string): void {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    this.resolvedEntryTypes.delete(ref.toLowerCase())
  }

  getScopeEntry(baseUrl: string, token: string, entryKey: string, now = Date.now()): CachedScopeEntry | null {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    const entry = this.scopeEntries.get(entryKey)
    if (!entry) return null
    if (now - entry.at >= this.ttlMs) {
      this.scopeEntries.delete(entryKey)
      return null
    }
    return entry
  }

  setScopeEntry(baseUrl: string, token: string, entryKey: string, value: Omit<CachedScopeEntry, 'at'>, now = Date.now()): void {
    const tokenFp = hashToken(token)
    this.ensureContext(baseUrl, tokenFp)
    this.scopeEntries.set(entryKey, { ...value, at: now })
  }

  clear(): void {
    this.generation += 1
    this.entries.clear()
    this.scopeEntries.clear()
    this.cursors.clear()
    this.baselineSeen.clear()
    this.resolvedEntryTypes.clear()
    this.lastBaseUrl = null
    this.lastTokenFp = null
  }
}

export function parseScopeList(raw: string): string[] {
  return Array.from(
    new Set(
      String(raw ?? '')
        .split(/[\n,;]+/)
        .map((s) => s.trim().replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
    )
  )
}

function isValidPathSegments(path: string): boolean {
  const parts = path.split('/')
  if (parts.length === 0) return false
  return parts.every((seg) => PATH_SEGMENT_PATTERN.test(seg))
}

export function classifyGitLabScopeEntry(rawEntry: string): { ok: true; entry: GitLabScopeEntry } | { ok: false; error: string } {
  const trimmed = rawEntry.trim()
  if (/^group:/i.test(trimmed)) {
    const inner = trimmed.slice(6).trim().replace(/^\/+|\/+$/g, '')
    if (!inner || !isValidPathSegments(inner)) {
      return { ok: false, error: `Invalid GitLab group scope entry "${trimmed}". Use group:parent/subgroup.` }
    }
    return { ok: true, entry: { kind: 'group', ref: inner } }
  }
  const cleaned = trimmed.replace(/^\/+|\/+$/g, '')
  if (/^\d+$/.test(cleaned)) {
    return { ok: true, entry: { kind: 'project', ref: cleaned } }
  }
  if (!isValidPathSegments(cleaned)) {
    return { ok: false, error: `Invalid GitLab scope entry "${trimmed}".` }
  }
  if (!cleaned.includes('/')) {
    return { ok: true, entry: { kind: 'group', ref: cleaned } }
  }
  return { ok: true, entry: { kind: 'project', ref: cleaned } }
}

export function parseGitLabScope(raw: string): { ok: true; entries: GitLabScopeEntry[]; normalizedKey: string } | { ok: false; error: string } {
  const items = parseScopeList(raw)
  if (items.length === 0) {
    return { ok: true, entries: [], normalizedKey: '__membership__' }
  }
  const entries: GitLabScopeEntry[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const parsed = classifyGitLabScopeEntry(item)
    if (!parsed.ok) return parsed
    const dedupKey = `${parsed.entry.kind}:${parsed.entry.ref.toLowerCase()}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    entries.push(parsed.entry)
  }
  return {
    ok: true,
    entries,
    normalizedKey: entries.map((e) => `${e.kind}:${e.ref.toLowerCase()}`).sort().join(',')
  }
}

export function validateGitLabConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.gitlabUrl, {
    allowLocalHttp: settings.allowLocalHttp,
    allowPrivateHttp: settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  const scope = parseGitLabScope(settings.gitlabProjects)
  if (!scope.ok) return { ok: false, reason: scope.error }
  if (!hasToken) {
    return { ok: false, reason: 'The GitLab token is not saved in Orca secrets.' }
  }
  return { ok: true }
}

function mapReviewStatus(
  mr: GitLabMergeRequest,
  approvals: GitLabApprovals | null,
  notes: GitLabNote[]
): { label: string; tone: BadgeTone } {
  const state = (mr.state ?? '').toLowerCase()
  if (state === 'merged') return { label: 'Merged', tone: 'violet' }
  if (state === 'closed') return { label: 'Closed', tone: 'gray' }
  if (mr.draft || mr.work_in_progress) return { label: 'Draft', tone: 'gray' }

  if (approvals?.approved === true || (approvals?.approved_by && approvals.approved_by.length > 0)) {
    return { label: 'Approved', tone: 'green' }
  }
  const hasRevisionCue = notes.some(
    (n) => !n.system && /\b(revisi|perlu perbaikan|request(?:ed)? changes|ubah|tolong perbaiki|block(?:er)?)\b/i.test(n.body ?? '')
  )
  if (hasRevisionCue) return { label: 'Changes requested', tone: 'amber' }
  return { label: 'Waiting for review', tone: 'blue' }
}

function pickTimestamp(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function isUsefulNote(note: GitLabNote): boolean {
  const body = (note.body ?? '').trim()
  if (!body) return false
  if (!note.system) return true
  return /\b(approved|unapproved|merged|closed|reopened|requested review|marked this merge request as)\b/i.test(body)
}

function toProjectSummary(p: GitLabProjectApi, extraSecrets: readonly string[]): GitLabProjectSummary | null {
  if (!p || typeof p.id !== 'number' || !Number.isFinite(p.id)) return null
  const pathWithNamespace = String(p.path_with_namespace ?? '').trim()
  if (!pathWithNamespace) return null
  return {
    id: p.id,
    pathWithNamespace,
    name: truncateText(redactSecrets(String(p.name ?? pathWithNamespace), extraSecrets), 120),
    webUrl: validateExternalLink(p.web_url)
  }
}

function dedupProjects(projects: GitLabProjectSummary[]): GitLabProjectSummary[] {
  const seen = new Set<string>()
  const out: GitLabProjectSummary[] = []
  for (const p of projects) {
    const key = p.pathWithNamespace ? p.pathWithNamespace.toLowerCase() : `id:${p.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
  }
  return out
}

async function fetchPaginatedProjects(
  buildUrl: (page: number) => string,
  options: {
    headers: Record<string, string>
    origin: string
    timeoutMs: number
    extraSecrets: readonly string[]
    fetchImpl?: typeof fetch
    maxPages: number
  }
): Promise<{ projects: GitLabProjectSummary[]; truncated: boolean }> {
  const collected: GitLabProjectSummary[] = []
  let truncated = false
  let page = 1

  for (let i = 0; i < options.maxPages; i++) {
    const res = await safeFetchText(buildUrl(page), {
      headers: options.headers,
      expectedOrigin: options.origin,
      timeoutMs: options.timeoutMs,
      extraSecrets: options.extraSecrets,
      fetchImpl: options.fetchImpl
    })
    const parsed = JSON.parse(res.text) as unknown
    if (!Array.isArray(parsed)) {
      throw new Error('GitLab returned an unexpected project list response.')
    }
    for (const item of parsed as GitLabProjectApi[]) {
      const summary = toProjectSummary(item, options.extraSecrets)
      if (summary) collected.push(summary)
    }
    const nextHeader = (res.headers.get('x-next-page') ?? '').trim()
    const hasMore = nextHeader ? Number(nextHeader) > page : parsed.length >= GITLAB_PER_PAGE
    if (!hasMore) break
    if (i === options.maxPages - 1) {
      truncated = true
      break
    }
    page = nextHeader ? Number(nextHeader) : page + 1
  }

  return { projects: dedupProjects(collected), truncated }
}

async function expandGitLabGroup(
  ref: string,
  options: {
    baseUrl: string
    headers: Record<string, string>
    origin: string
    timeoutMs: number
    extraSecrets: readonly string[]
    fetchImpl?: typeof fetch
    maxDiscoveryPages: number
  }
): Promise<{ projects: GitLabProjectSummary[]; truncated: boolean }> {
  const encoded = encodeURIComponent(ref)
  return fetchPaginatedProjects(
    (page) =>
      `${options.baseUrl}/api/v4/groups/${encoded}/projects?include_subgroups=true&with_shared=false&archived=false&simple=true&order_by=last_activity_at&sort=desc&per_page=${GITLAB_PER_PAGE}&page=${page}`,
    {
      headers: options.headers,
      origin: options.origin,
      timeoutMs: options.timeoutMs,
      extraSecrets: options.extraSecrets,
      fetchImpl: options.fetchImpl,
      maxPages: options.maxDiscoveryPages
    }
  )
}

async function fetchSingleGitLabProject(
  ref: string,
  options: {
    baseUrl: string
    headers: Record<string, string>
    origin: string
    timeoutMs: number
    extraSecrets: readonly string[]
    fetchImpl?: typeof fetch
    preferredCase?: string
  }
): Promise<GitLabProjectSummary> {
  const encoded = encodeURIComponent(ref)
  const res = await safeFetchText(`${options.baseUrl}/api/v4/projects/${encoded}`, {
    headers: options.headers,
    expectedOrigin: options.origin,
    timeoutMs: options.timeoutMs,
    extraSecrets: options.extraSecrets,
    fetchImpl: options.fetchImpl
  })
  const parsed = JSON.parse(res.text) as GitLabProjectApi
  const apiPath = typeof parsed?.path_with_namespace === 'string' && parsed.path_with_namespace.trim()
    ? parsed.path_with_namespace.trim()
    : ref
  // Preserve saved/known casing when it matches case-insensitively so event IDs and baselines stay stable.
  const preservedPath = options.preferredCase && options.preferredCase.toLowerCase() === apiPath.toLowerCase()
    ? options.preferredCase
    : apiPath
  return {
    id: typeof parsed?.id === 'number' ? parsed.id : -1,
    pathWithNamespace: preservedPath,
    name: typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim() : preservedPath,
    webUrl: validateExternalLink(parsed?.web_url)
  }
}

function buildEffectiveScopeKey(entries: readonly GitLabScopeEntry[]): string {
  if (entries.length === 0) return '__membership__'
  return Array.from(new Set(entries.map((e) => `${e.kind}:${e.ref.toLowerCase()}`))).sort().join(',')
}

async function resolveProjects(options: {
  baseUrl: string
  origin: string
  token: string
  headers: Record<string, string>
  scopeRaw: string
  timeoutMs: number
  fetchImpl?: typeof fetch
  maxDiscoveryPages: number
  cache?: GitLabProjectCache
  refresh?: boolean
  verifyProjects?: boolean
  knownRepos?: readonly string[]
  knownEventRepos?: readonly string[]
  now: number
}): Promise<{ projects: GitLabProjectSummary[]; truncated: boolean; source: 'membership' | 'scope'; fromCache: boolean; scopeKey: string; notices: string[]; failedRepos: string[]; cacheGen?: number; implicitPathRefs: Set<string> }> {
  const parsedScope = parseGitLabScope(options.scopeRaw)
  if (!parsedScope.ok) {
    throw new Error(parsedScope.error)
  }

  const implicitPathRefs = new Set<string>(
    parseScopeList(options.scopeRaw)
      .filter((item) => isImplicitPathEntry(item))
      .map((item) => item.replace(/^\/+|\/+$/g, '').toLowerCase())
  )

  const extraSecrets = [options.token]
  const source: 'membership' | 'scope' = parsedScope.entries.length === 0 ? 'membership' : 'scope'
  if (!options.refresh && options.cache) {
    const cached = options.cache.get(options.baseUrl, options.token, parsedScope.normalizedKey, options.now)
    if (cached) {
      return {
        ...cached,
        fromCache: true,
        scopeKey: cached.effectiveScopeKey ?? parsedScope.normalizedKey,
        notices: cached.notices ?? [],
        cacheGen: options.cache.currentGeneration(),
        failedRepos: [],
        implicitPathRefs
      }
    }
  }
  // Capture generation after get()/ensureContext() so switching to a new token/baseUrl before fetch
  // can cache its own result, while any clear()/change during the async fetch blocks stale writes.
  if (options.refresh && options.cache) {
    options.cache.get(options.baseUrl, options.token, parsedScope.normalizedKey, options.now)
  }
  const startCacheGen = options.cache?.currentGeneration()

  const collected: GitLabProjectSummary[] = []
  const notices: string[] = []
  const failedRepos: string[] = []
  const retainedRepos: string[] = []
  const effectiveEntries: GitLabScopeEntry[] = []
  let truncated = false
  const eventKnownByLower = new Map<string, string>()
  for (const r of options.knownEventRepos ?? []) {
    if (!r) continue
    const lower = r.toLowerCase()
    if (!eventKnownByLower.has(lower)) eventKnownByLower.set(lower, r)
  }
  const knownByLower = new Map<string, string>()
  for (const r of options.knownRepos ?? []) {
    if (!r) continue
    const lower = r.toLowerCase()
    if (!knownByLower.has(lower)) knownByLower.set(lower, r)
  }
  for (const [lower, orig] of eventKnownByLower.entries()) {
    knownByLower.set(lower, orig)
  }
  const preserveKnownCase = (p: GitLabProjectSummary): GitLabProjectSummary => {
    const lower = p.pathWithNamespace.toLowerCase()
    const existing = eventKnownByLower.get(lower) ?? knownByLower.get(lower)
    if (!existing || existing === p.pathWithNamespace) return p
    // Never replace a mixed-case path with a lowercased baselineScopes entry.
    if (!eventKnownByLower.has(lower) && existing === lower && p.pathWithNamespace !== lower) return p
    return { ...p, pathWithNamespace: existing }
  }
  const preferredDirectCase = (entryRef: string): string => {
    const lower = entryRef.toLowerCase()
    return eventKnownByLower.get(lower) ?? entryRef
  }
  const retainKnownMembers = (prefixRef: string) => {
    const prefix = `${prefixRef.toLowerCase()}/`
    for (const [lower, orig] of knownByLower.entries()) {
      if (lower.startsWith(prefix)) {
        failedRepos.push(orig)
        retainedRepos.push(orig)
      }
    }
  }
  const recordFailedGroup = (groupRef: string, errStatus?: number) => {
    notices.push(gitLabGroupAccessMessage(groupRef, errStatus))
    retainKnownMembers(groupRef)
  }
  const recordFailedProject = (entryRef: string, errStatus?: number) => {
    notices.push(gitLabProjectAccessMessage(entryRef, errStatus))
    const existing = knownByLower.get(entryRef.toLowerCase()) ?? entryRef
    failedRepos.push(existing)
    retainedRepos.push(existing)
    if ((errStatus === 403 || errStatus === 404) && !/^\d+$/.test(entryRef)) {
      retainKnownMembers(entryRef)
    }
  }

  if (parsedScope.entries.length === 0) {
    // Blank scope: authenticated membership projects only (never entire public instance).
    let res: { projects: GitLabProjectSummary[]; truncated: boolean }
    try {
      res = await fetchPaginatedProjects(
        (page) =>
          `${options.baseUrl}/api/v4/projects?membership=true&simple=true&archived=false&order_by=last_activity_at&sort=desc&per_page=${GITLAB_PER_PAGE}&page=${page}`,
        {
          headers: options.headers,
          origin: options.origin,
          timeoutMs: options.timeoutMs,
          extraSecrets,
          fetchImpl: options.fetchImpl,
          maxPages: options.maxDiscoveryPages
        }
      )
    } catch (err) {
      if (err instanceof ProviderHttpError && err.status === 401) {
        throw new ProviderHttpError(GITLAB_UNAUTHORIZED_MESSAGE, 401)
      }
      throw err
    }
    collected.push(...res.projects.map(preserveKnownCase))
    truncated = truncated || res.truncated
  } else {
    for (const entry of parsedScope.entries) {
      const lowerRef = entry.ref.toLowerCase()
      const entryCacheKey = `${entry.kind}:${lowerRef}`
      const isImplicitPath = entry.kind === 'project' && implicitPathRefs.has(lowerRef)
      const cachedEntry = !options.refresh && options.cache
        ? options.cache.getScopeEntry(options.baseUrl, options.token, entryCacheKey, options.now)
        : null
      if (cachedEntry) {
        collected.push(...cachedEntry.projects.map(preserveKnownCase))
        truncated = truncated || cachedEntry.truncated
        effectiveEntries.push({ kind: cachedEntry.effectiveKind, ref: entry.ref })
        continue
      }
      const cachedType = isImplicitPath && options.cache
        ? options.cache.getResolvedEntryType(options.baseUrl, options.token, entry.ref)
        : null

      if (entry.kind === 'group') {
        try {
          const res = await expandGitLabGroup(entry.ref, {
            baseUrl: options.baseUrl,
            headers: options.headers,
            origin: options.origin,
            timeoutMs: options.timeoutMs,
            extraSecrets,
            fetchImpl: options.fetchImpl,
            maxDiscoveryPages: options.maxDiscoveryPages
          })
          const normalizedProjects = res.projects.map(preserveKnownCase)
          collected.push(...normalizedProjects)
          truncated = truncated || res.truncated
          effectiveEntries.push(entry)
          if (options.cache && options.cache.currentGeneration() === startCacheGen) {
            options.cache.setScopeEntry(options.baseUrl, options.token, entryCacheKey, {
              projects: normalizedProjects,
              truncated: res.truncated,
              effectiveKind: 'group'
            }, options.now)
          }
        } catch (err) {
          if (err instanceof ProviderHttpError && err.status === 401) {
            throw new ProviderHttpError(gitLabGroupAccessMessage(entry.ref, 401), 401)
          }
          if (isAccessError(err)) {
            recordFailedGroup(entry.ref, err.status)
            effectiveEntries.push(entry)
            continue
          }
          throw err
        }
      } else if (isImplicitPath && cachedType === 'group') {
        // Previously resolved as a group: skip the failing project lookup; re-resolve as project only on 404.
        try {
          const res = await expandGitLabGroup(entry.ref, {
            baseUrl: options.baseUrl,
            headers: options.headers,
            origin: options.origin,
            timeoutMs: options.timeoutMs,
            extraSecrets,
            fetchImpl: options.fetchImpl,
            maxDiscoveryPages: options.maxDiscoveryPages
          })
          const normalizedProjects = res.projects.map(preserveKnownCase)
          collected.push(...normalizedProjects)
          truncated = truncated || res.truncated
          effectiveEntries.push({ kind: 'group', ref: entry.ref })
          if (options.cache && options.cache.currentGeneration() === startCacheGen) {
            options.cache.setScopeEntry(options.baseUrl, options.token, entryCacheKey, {
              projects: normalizedProjects,
              truncated: res.truncated,
              effectiveKind: 'group'
            }, options.now)
          }
        } catch (err) {
          if (isNotFoundError(err)) {
            if (options.cache && options.cache.currentGeneration() === startCacheGen) {
              options.cache.deleteResolvedEntryType(options.baseUrl, options.token, entry.ref)
            }
            try {
              const proj = await fetchSingleGitLabProject(entry.ref, {
                baseUrl: options.baseUrl,
                headers: options.headers,
                origin: options.origin,
                timeoutMs: options.timeoutMs,
                extraSecrets,
                fetchImpl: options.fetchImpl,
                preferredCase: preferredDirectCase(entry.ref)
              })
              if (options.cache && options.cache.currentGeneration() === startCacheGen) {
                options.cache.setResolvedEntryType(options.baseUrl, options.token, entry.ref, 'project')
                options.cache.setScopeEntry(options.baseUrl, options.token, entryCacheKey, {
                  projects: [proj],
                  truncated: false,
                  effectiveKind: 'project'
                }, options.now)
              }
              collected.push(proj)
              effectiveEntries.push(entry)
            } catch (projErr) {
              if (projErr instanceof ProviderHttpError && projErr.status === 401) {
                throw new ProviderHttpError(gitLabProjectAccessMessage(entry.ref, 401), 401)
              }
              if (isNotFoundError(projErr)) {
                recordFailedProject(entry.ref, projErr.status)
                continue
              }
              if (isAccessError(projErr)) {
                recordFailedProject(entry.ref, projErr.status)
                continue
              }
              throw projErr
            }
          } else if (err instanceof ProviderHttpError && err.status === 401) {
            throw new ProviderHttpError(gitLabGroupAccessMessage(entry.ref, 401), 401)
          } else if (isAccessError(err)) {
            recordFailedGroup(entry.ref, err.status)
            effectiveEntries.push({ kind: 'group', ref: entry.ref })
          } else {
            throw err
          }
        }
      } else if (isImplicitPath && options.verifyProjects) {
        // Check project first; only on 404 try it as a group.
        try {
          const proj = await fetchSingleGitLabProject(entry.ref, {
            baseUrl: options.baseUrl,
            headers: options.headers,
            origin: options.origin,
            timeoutMs: options.timeoutMs,
            extraSecrets,
            fetchImpl: options.fetchImpl,
            preferredCase: preferredDirectCase(entry.ref)
          })
          if (options.cache && options.cache.currentGeneration() === startCacheGen) {
            options.cache.setResolvedEntryType(options.baseUrl, options.token, entry.ref, 'project')
            options.cache.setScopeEntry(options.baseUrl, options.token, entryCacheKey, {
              projects: [proj],
              truncated: false,
              effectiveKind: 'project'
            }, options.now)
          }
          collected.push(proj)
          effectiveEntries.push(entry)
        } catch (projErr) {
          if (isNotFoundError(projErr)) {
            try {
              const res = await expandGitLabGroup(entry.ref, {
                baseUrl: options.baseUrl,
                headers: options.headers,
                origin: options.origin,
                timeoutMs: options.timeoutMs,
                extraSecrets,
                fetchImpl: options.fetchImpl,
                maxDiscoveryPages: options.maxDiscoveryPages
              })
              const normalizedProjects = res.projects.map(preserveKnownCase)
              if (options.cache && options.cache.currentGeneration() === startCacheGen) {
                options.cache.setResolvedEntryType(options.baseUrl, options.token, entry.ref, 'group')
                options.cache.setScopeEntry(options.baseUrl, options.token, entryCacheKey, {
                  projects: normalizedProjects,
                  truncated: res.truncated,
                  effectiveKind: 'group'
                }, options.now)
              }
              collected.push(...normalizedProjects)
              truncated = truncated || res.truncated
              effectiveEntries.push({ kind: 'group', ref: entry.ref })
            } catch (grpErr) {
              if (grpErr instanceof ProviderHttpError && grpErr.status === 401) {
                throw new ProviderHttpError(gitLabGroupAccessMessage(entry.ref, 401), 401)
              }
              if (isNotFoundError(grpErr)) {
                recordFailedProject(entry.ref, grpErr.status)
                continue
              }
              if (isAccessError(grpErr)) {
                recordFailedGroup(entry.ref, grpErr.status)
                continue
              }
              throw grpErr
            }
          } else if (projErr instanceof ProviderHttpError && projErr.status === 401) {
            throw new ProviderHttpError(gitLabProjectAccessMessage(entry.ref, 401), 401)
          } else if (isAccessError(projErr)) {
            recordFailedProject(entry.ref, projErr.status)
            continue
          } else {
            throw projErr
          }
        }
      } else {
        // Explicit project path or numeric project ID: preserve directly without extra lookup.
        const isNumeric = /^\d+$/.test(entry.ref)
        const preserved = preferredDirectCase(entry.ref)
        collected.push({
          id: isNumeric ? Number(entry.ref) : -1,
          pathWithNamespace: preserved,
          name: preserved
        })
        effectiveEntries.push(entry)
      }
    }
  }

  const effectiveScopeKey = buildEffectiveScopeKey(effectiveEntries.length > 0 ? effectiveEntries : parsedScope.entries)
  const unique = dedupProjects(collected)
  if (unique.length === 0 && notices.length > 0) {
    throw new Error(notices.join(' '))
  }
  if (failedRepos.length === 0 && options.cache && options.cache.currentGeneration() === startCacheGen) {
    options.cache.set(
      options.baseUrl,
      options.token,
      parsedScope.normalizedKey,
      { projects: unique, truncated, source, notices, effectiveScopeKey },
      options.now
    )
    if (effectiveScopeKey !== parsedScope.normalizedKey) {
      options.cache.set(
        options.baseUrl,
        options.token,
        effectiveScopeKey,
        { projects: unique, truncated, source, notices, effectiveScopeKey },
        options.now
      )
    }
  }
  return { projects: unique, truncated, source, fromCache: false, scopeKey: effectiveScopeKey, notices, failedRepos: Array.from(new Set(retainedRepos.length > 0 ? [...failedRepos, ...retainedRepos] : failedRepos)), cacheGen: startCacheGen, implicitPathRefs }
}

function classifyGitLabError(err: unknown, extraSecrets: readonly string[]): {
  code: 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  message: string
} {
  if (err instanceof ProviderHttpError) {
    if (err.status === 401) {
      return {
        code: 'unauthorized',
        message: GITLAB_UNAUTHORIZED_MESSAGE
      }
    }
    if (err.status === 403) {
      return {
        code: 'forbidden',
        message: 'GitLab denied access (HTTP 403). Make sure the token has the read_api scope and access to the requested group or projects.'
      }
    }
    if (err.status === 404) {
      return {
        code: 'failed',
        message: 'GitLab returned HTTP 404. Check the base URL, project or group path, and token access.'
      }
    }
    if (err.status === 429) {
      return {
        code: 'rate_limited',
        message: 'GitLab rate limit reached (HTTP 429). Wait before trying again.'
      }
    }
  }
  return {
    code: 'failed',
    message: sanitizeErrorMessage(err, extraSecrets)
  }
}

export async function testGitLabConnection(options: {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<GitLabTestResult> {
  const urlCheck = validateServiceUrl(options.settings.gitlabUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { ok: false, code: 'invalid_url', message: urlCheck.error ?? 'GitLab URL is not valid.' }
  }
  const token = options.token?.trim()
  if (!token) {
    return { ok: false, code: 'missing_token', message: 'The GitLab token is not saved in Orca secrets.' }
  }
  const extraSecrets = [token]
  try {
    const res = await safeFetchText(`${urlCheck.url}/api/v4/user`, {
      headers: { Accept: 'application/json', 'PRIVATE-TOKEN': token },
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 10_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
    const user = JSON.parse(res.text) as GitLabUserApi
    const username = truncateText(redactSecrets(String(user?.username ?? user?.name ?? ''), extraSecrets), 80)
    return {
      ok: true,
      username: username || undefined,
      message: username
        ? `Connected to GitLab as ${username} (read-only check).`
        : 'Connected to GitLab (read-only check).'
    }
  } catch (err) {
    const mapped = classifyGitLabError(err, extraSecrets)
    return { ok: false, code: mapped.code, message: mapped.message }
  }
}

export async function discoverGitLabProjects(options: {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxDiscoveryPages?: number
  cache?: GitLabProjectCache
  refresh?: boolean
  now?: number
}): Promise<GitLabDiscoverResult> {
  const urlCheck = validateServiceUrl(options.settings.gitlabUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { ok: false, code: 'invalid_url', projects: [], truncated: false, message: urlCheck.error ?? 'GitLab URL is not valid.' }
  }
  const parsedScope = parseGitLabScope(options.settings.gitlabProjects)
  if (!parsedScope.ok) {
    return { ok: false, code: 'invalid_scope', projects: [], truncated: false, message: parsedScope.error }
  }
  const token = options.token?.trim()
  if (!token) {
    return { ok: false, code: 'missing_token', projects: [], truncated: false, message: 'The GitLab token is not saved in Orca secrets.' }
  }
  const extraSecrets = [token]
  try {
    const resolved = await resolveProjects({
      baseUrl: urlCheck.url,
      origin: urlCheck.origin,
      token,
      headers: { Accept: 'application/json', 'PRIVATE-TOKEN': token },
      scopeRaw: options.settings.gitlabProjects,
      timeoutMs: options.timeoutMs ?? 12_000,
      fetchImpl: options.fetchImpl,
      maxDiscoveryPages: options.maxDiscoveryPages ?? DEFAULT_DISCOVERY_MAX_PAGES,
      cache: options.cache,
      refresh: options.refresh,
      verifyProjects: true,
      now: options.now ?? Date.now()
    })
    const label = resolved.source === 'membership' ? 'membership project(s)' : 'project(s) from scope'
    const parts = [`Found ${resolved.projects.length} ${label}${resolved.fromCache ? ' (cached)' : ''}.`]
    if (resolved.truncated) {
      parts.push('Discovery reached the page limit; narrow your scope to see every project.')
    }
    if (resolved.notices.length > 0) {
      parts.push(...resolved.notices)
    }
    return {
      ok: true,
      source: resolved.source,
      projects: resolved.projects,
      truncated: resolved.truncated,
      fromCache: resolved.fromCache,
      message: parts.join(' ')
    }
  } catch (err) {
    const mapped = classifyGitLabError(err, extraSecrets)
    return { ok: false, code: mapped.code, projects: [], truncated: false, message: mapped.message }
  }
}

export async function fetchGitLab(options: GitLabProviderOptions): Promise<ProviderFetchResult> {
  const urlCheck = validateServiceUrl(options.settings.gitlabUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'GitLab URL is not valid.')
  }
  const parsedScope = parseGitLabScope(options.settings.gitlabProjects)
  if (!parsedScope.ok) {
    throw new Error(parsedScope.error)
  }
  const token = options.token?.trim()
  if (!token) {
    throw new Error('The GitLab token is not available in Orca secrets.')
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'PRIVATE-TOKEN': token
  }
  const extraSecrets = [token]
  const limit = Math.min(30, Math.max(1, options.perProjectLimit ?? 15))
  const maxProjectsPerCycle = Math.max(1, options.maxProjectsPerCycle ?? DEFAULT_MAX_PROJECTS_PER_CYCLE)
  const now = options.now ?? Date.now()

  const resolved = await resolveProjects({
    baseUrl: urlCheck.url,
    origin: urlCheck.origin,
    token,
    headers,
    scopeRaw: options.settings.gitlabProjects,
    timeoutMs: options.timeoutMs ?? 12_000,
    fetchImpl: options.fetchImpl,
    maxDiscoveryPages: options.maxDiscoveryPages ?? DEFAULT_DISCOVERY_MAX_PAGES,
    cache: options.cache,
    verifyProjects: true,
    knownRepos: options.knownRepos,
    knownEventRepos: options.knownEventRepos,
    now
  })

  const { batch: selectedProjects, partial } = options.cache
    ? options.cache.takeRotationBatch(urlCheck.url, token, resolved.scopeKey, resolved.projects, maxProjectsPerCycle)
    : {
        batch: resolved.projects.slice(0, maxProjectsPerCycle),
        partial: resolved.projects.length > maxProjectsPerCycle
      }
  const activeRepos = Array.from(new Set([...resolved.projects.map((p) => p.pathWithNamespace), ...resolved.failedRepos]))
  let effectiveScopeKey = resolved.scopeKey
  let activeProjectsList = [...resolved.projects]
  let scopeListUpdated = false
  let expandedTruncated = resolved.truncated
  let queue: GitLabProjectSummary[] = [...selectedProjects]
  const seenQueueRefs = new Set<string>(queue.map((p) => p.pathWithNamespace.toLowerCase()))
  const resolvedEntryKinds = new Map<string, GitLabScopeEntry['kind']>()
  for (const part of effectiveScopeKey.split(',')) {
    const colon = part.indexOf(':')
    if (colon > 0) {
      const k = part.slice(0, colon)
      const r = part.slice(colon + 1)
      if (k === 'group' || k === 'project') resolvedEntryKinds.set(r, k)
    }
  }

  const notices: string[] = [...resolved.notices]
  if (partial) {
    notices.push(`Polling ${selectedProjects.length} of ${resolved.projects.length} GitLab projects per cycle (rotating).`)
  }
  if (resolved.truncated) {
    notices.push('GitLab project discovery hit the page limit; narrow the scope to cover every project.')
  }

  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  const polledRepos: string[] = []
  const succeededRepos: string[] = []
  const completedScopes: string[] = []
  const failedFeatures: Array<{ repo: string; kinds: ActivityEvent['kind'][] }> =
    resolved.failedRepos.map((repo) => ({ repo, kinds: ['mr', 'note'] }))
  const failedProjectNotices: string[] = []
  let accessFailures = 0
  let totalProjectsPolled = 0

  for (let qi = 0; qi < queue.length; qi += 1) {
    const project = queue[qi]
    const projectRef = project.pathWithNamespace
    const lowerRef = projectRef.toLowerCase()
    const isImplicitPath = resolved.implicitPathRefs.has(lowerRef)
    const encodedProject = encodeURIComponent(projectRef)
    const mrUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=${limit}`
    let mrRes
    try {
      mrRes = await safeFetchText(mrUrl, {
        headers,
        expectedOrigin: urlCheck.origin,
        timeoutMs: options.timeoutMs ?? 12_000,
        extraSecrets,
        fetchImpl: options.fetchImpl
      })
      if (isImplicitPath && options.cache && options.cache.currentGeneration() === resolved.cacheGen) {
        options.cache.setResolvedEntryType(urlCheck.url, token, projectRef, 'project')
      }
      polledRepos.push(projectRef)
      totalProjectsPolled += 1
    } catch (err) {
      if (isImplicitPath && isNotFoundError(err)) {
        // Unprefixed path returned 404 as a project: automatically try it as a group.
        try {
          const grp = await expandGitLabGroup(projectRef, {
            baseUrl: urlCheck.url,
            headers,
            origin: urlCheck.origin,
            timeoutMs: options.timeoutMs ?? 12_000,
            extraSecrets,
            fetchImpl: options.fetchImpl,
            maxDiscoveryPages: options.maxDiscoveryPages ?? DEFAULT_DISCOVERY_MAX_PAGES
          })
          if (options.cache && options.cache.currentGeneration() === resolved.cacheGen) {
            options.cache.setResolvedEntryType(urlCheck.url, token, projectRef, 'group')
          }
          expandedTruncated = expandedTruncated || grp.truncated
          if (grp.truncated && !resolved.truncated) {
            notices.push('GitLab project discovery hit the page limit; narrow the scope to cover every project.')
          }
          // Replace the unprefixed group entry with its resolved projects so activeRepos & cache match group:<path>.
          activeProjectsList = dedupProjects([
            ...activeProjectsList.filter((p) => p.pathWithNamespace.toLowerCase() !== lowerRef),
            ...grp.projects
          ])
          scopeListUpdated = true
          resolvedEntryKinds.set(lowerRef, 'group')
          const updatedEntries = parsedScope.entries.map((e) => {
            const k = resolvedEntryKinds.get(e.ref.toLowerCase()) ?? e.kind
            return { kind: k, ref: e.ref } as GitLabScopeEntry
          })
          effectiveScopeKey = buildEffectiveScopeKey(updatedEntries)
          const idxInActive = activeRepos.findIndex((r) => r.toLowerCase() === lowerRef)
          if (idxInActive >= 0) activeRepos.splice(idxInActive, 1)
          for (const gp of grp.projects) {
            const gLower = gp.pathWithNamespace.toLowerCase()
            if (!activeRepos.some((r) => r.toLowerCase() === gLower)) {
              activeRepos.push(gp.pathWithNamespace)
            }
            if (!seenQueueRefs.has(gLower) && totalProjectsPolled + (queue.length - (qi + 1)) < maxProjectsPerCycle) {
              seenQueueRefs.add(gLower)
              queue.push(gp)
            }
          }
          continue
        } catch (grpErr) {
          if (grpErr instanceof ProviderHttpError && grpErr.status === 401) {
            throw new ProviderHttpError(gitLabGroupAccessMessage(projectRef, 401), 401)
          }
          if (isNotFoundError(grpErr)) {
            accessFailures += 1
            polledRepos.push(projectRef)
            const msg = gitLabPathNotFoundMessage(projectRef)
            failedProjectNotices.push(msg)
            notices.push(msg)
            failedFeatures.push({ repo: projectRef, kinds: ['mr', 'note'] })
            const prefix = `${lowerRef}/`
            for (const kr of options.knownRepos ?? []) {
              if (kr && kr.toLowerCase().startsWith(prefix)) {
                if (!activeRepos.some((r) => r.toLowerCase() === kr.toLowerCase())) activeRepos.push(kr)
                failedFeatures.push({ repo: kr, kinds: ['mr', 'note'] })
              }
            }
            continue
          }
          if (isAccessError(grpErr)) {
            accessFailures += 1
            polledRepos.push(projectRef)
            const msg = gitLabGroupAccessMessage(projectRef, grpErr.status)
            failedProjectNotices.push(msg)
            notices.push(msg)
            failedFeatures.push({ repo: projectRef, kinds: ['mr', 'note'] })
            continue
          }
          throw grpErr
        }
      }
      if (err instanceof ProviderHttpError && err.status === 401) {
        throw new ProviderHttpError(gitLabProjectAccessMessage(projectRef, 401), 401)
      }
      if (isAccessError(err)) {
        accessFailures += 1
        polledRepos.push(projectRef)
        const msg = gitLabProjectAccessMessage(projectRef, err.status)
        failedProjectNotices.push(msg)
        notices.push(msg)
        failedFeatures.push({ repo: projectRef, kinds: ['mr', 'note'] })
        continue
      }
      throw err
    }

    const mrs = JSON.parse(mrRes.text) as GitLabMergeRequest[]
    if (!Array.isArray(mrs)) continue
    succeededRepos.push(projectRef)
    completedScopes.push(`gitlab:${projectRef.toLowerCase()}:mr`)

    for (const mr of mrs) {
      if (!mr || typeof mr.iid !== 'number') continue
      const sha = mr.sha ?? mr.diff_refs?.head_sha ?? undefined
      // After a merge a build runs on the merge or squash commit (v0.3.9): keep those as extra SHAs of this MR.
      const extraShas = Array.from(new Set([mr.merge_commit_sha, mr.squash_commit_sha].map((s) => normalizeSha(s)).filter(Boolean)))
      const repo = projectRef
      const targetBranch = mr.target_branch ?? 'main'
      const sourceBranch = mr.source_branch ?? ''
      const safeSourceBranch = sourceBranch.trim() ? redactSecrets(sourceBranch.trim(), extraSecrets) : undefined
      const title = truncateText(redactSecrets(mr.title ?? `MR !${mr.iid}`, extraSecrets), 180)
      const author = redactSecrets(mr.author?.name ?? mr.author?.username ?? 'Reviewer', extraSecrets)
      const webUrl = validateExternalLink(mr.web_url)
      const updatedAt = pickTimestamp(mr.merged_at ?? mr.updated_at ?? mr.created_at, now)

      let approvals: GitLabApprovals | null = null
      try {
        const apprUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests/${mr.iid}/approvals`
        const apprRes = await safeFetchText(apprUrl, {
          headers,
          expectedOrigin: urlCheck.origin,
          timeoutMs: options.timeoutMs ?? 10_000,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        approvals = JSON.parse(apprRes.text) as GitLabApprovals
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 429) throw err
        // Approvals endpoint may return 403/404 on some tiers or scopes
      }

      let notes: GitLabNote[] = []
      try {
        const notesUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests/${mr.iid}/notes?sort=desc&order_by=updated_at&per_page=10`
        const notesRes = await safeFetchText(notesUrl, {
          headers,
          expectedOrigin: urlCheck.origin,
          timeoutMs: options.timeoutMs ?? 10_000,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const parsedNotes = JSON.parse(notesRes.text)
        if (Array.isArray(parsedNotes)) {
          notes = (parsedNotes as GitLabNote[]).filter(isUsefulNote)
        }
      } catch (err) {
        if (err instanceof ProviderHttpError && err.status === 429) throw err
        // Keep MR event even if notes call fails
      }

      const review = mapReviewStatus(mr, approvals, notes)
      const hintKeys = extractTicketKeys([title, sourceBranch, mr.description ?? ''].join(' '))
      const guessedKey = hintKeys.length === 1 ? hintKeys[0] : null
      const stateTitle =
        mr.state === 'merged'
          ? `MR !${mr.iid} merged`
          : mr.state === 'closed'
            ? `MR !${mr.iid} closed`
            : `MR !${mr.iid} · ${review.label}`

      events.push({
        id: `gitlab:mr:${projectRef}:${mr.iid}:${mr.state ?? 'opened'}:${(sha ?? '').slice(0, 12)}`,
        provider: 'gitlab',
        ticketKey: guessedKey,
        kind: 'mr',
        title: stateTitle,
        author,
        subtitle: `${projectRef} → ${targetBranch}`,
        body: truncateText(redactSecrets(`${title}${mr.description ? '\n' + mr.description : ''}`, extraSecrets), 1000),
        url: webUrl,
        repo,
        branch: targetBranch,
        ...(safeSourceBranch ? { sourceBranch: safeSourceBranch } : {}),
        sha,
        ...(extraShas.length ? { extraShas } : {}),
        mrIid: mr.iid,
        stateLabel: review.label,
        stateTone: review.tone,
        timestamp: updatedAt
      })

      for (const note of notes.slice(0, 5)) {
        const noteAuthor = redactSecrets(note.author?.name ?? note.author?.username ?? 'Reviewer', extraSecrets)
        const noteBody = truncateText(redactSecrets(note.body ?? '', extraSecrets), 900)
        if (!noteBody) continue
        const noteTs = pickTimestamp(note.updated_at ?? note.created_at, updatedAt)
        const noteTitle = note.system
          ? 'Review update'
          : /\b(revisi|perlu perbaikan|request(?:ed)? changes|block)\b/i.test(noteBody)
            ? 'Changes requested'
            : /\b(lgtm|approved|disetujui|ok siap)\b/i.test(noteBody)
              ? 'Review approved'
              : `MR !${mr.iid} note`

        events.push({
          id: `gitlab:note:${projectRef}:${mr.iid}:${note.id}`,
          provider: 'gitlab',
          ticketKey: guessedKey,
          kind: 'note',
          title: noteTitle,
          author: noteAuthor,
          subtitle: `${noteAuthor} · MR !${mr.iid} · ${projectRef}`,
          body: noteBody,
          url: webUrl ? `${webUrl}#note_${note.id}` : undefined,
          repo,
          branch: targetBranch,
          ...(safeSourceBranch ? { sourceBranch: safeSourceBranch } : {}),
          sha,
          mrIid: mr.iid,
          stateLabel: review.label,
          stateTone: review.tone,
          timestamp: noteTs
        })
      }
    }
  }

  if (succeededRepos.length === 0 && (accessFailures > 0 || resolved.notices.length > 0)) {
    throw new Error(Array.from(new Set([...resolved.notices, ...failedProjectNotices])).join(' '))
  }

  if (scopeListUpdated && options.cache && options.cache.currentGeneration() === resolved.cacheGen) {
    const cacheEntry = {
      projects: activeProjectsList,
      truncated: expandedTruncated,
      source: resolved.source,
      notices: resolved.notices,
      effectiveScopeKey
    }
    options.cache.set(urlCheck.url, token, parsedScope.normalizedKey, cacheEntry, now)
    if (effectiveScopeKey !== parsedScope.normalizedKey) {
      options.cache.set(urlCheck.url, token, effectiveScopeKey, cacheEntry, now)
    }
  }

  const finalPartial =
    partial || activeRepos.some((r) => !polledRepos.some((p) => p.toLowerCase() === r.toLowerCase()))
  let baselineComplete = true
  if (options.cache && options.cache.currentGeneration() === resolved.cacheGen) {
    options.cache.markBaselinePolled(urlCheck.url, token, effectiveScopeKey, succeededRepos)
    baselineComplete = options.cache.isBaselineComplete(urlCheck.url, token, effectiveScopeKey, activeRepos)
  } else if (finalPartial || failedFeatures.length > 0) {
    baselineComplete = false
  }

  return {
    tickets: [],
    events,
    partial: finalPartial,
    polledRepos,
    activeRepos,
    failedFeatures: failedFeatures.length > 0 ? failedFeatures : undefined,
    completedScopes,
    baselineComplete,
    notice: notices.length > 0 ? Array.from(new Set(notices)).join(' ') : null
  }
}
