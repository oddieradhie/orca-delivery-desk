import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult } from '../protocol'
import { extractTicketKeys } from '../core/correlate'
import { formatStatusLabel, formatStatusSuffix } from '../core/ticketStatus'
import {
  extractLogTail,
  redactSecrets,
  sanitizeErrorMessage,
  truncateText,
  validateExternalLink,
  validateServiceUrl
} from '../core/security'
import { parseScopeList } from './gitlab'
import { ProviderHttpError, safeFetchText } from './http'

export const JENKINS_MAX_JOBS = 40
export const JENKINS_MAX_DEPTH = 8
export const JENKINS_MAX_REQUESTS = 60
export const JENKINS_CONCURRENCY = 4

export interface JenkinsProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxJobs?: number
  maxDepth?: number
  maxRequests?: number
  concurrency?: number
}

interface JenkinsChangeItem {
  commitId?: string
  msg?: string
  author?: { fullName?: string }
}

interface JenkinsAction {
  lastBuiltRevision?: {
    SHA1?: string
    branch?: Array<{ name?: string }>
  }
  causes?: Array<{ shortDescription?: string }>
}

interface JenkinsBuild {
  number: number
  result?: string | null
  building?: boolean
  timestamp?: number
  duration?: number
  url?: string
  displayName?: string
  changeSets?: Array<{ items?: JenkinsChangeItem[] }>
  actions?: JenkinsAction[]
}

interface JenkinsJobNode {
  _class?: string
  name?: string
  fullName?: string
  url?: string
  jobs?: JenkinsJobNode[]
  lastBuild?: JenkinsBuild | null
}

interface CandidateBuild {
  fullName: string
  build: JenkinsBuild
  parentIsMultibranch: boolean | null
  timestamp: number
}

const BUILD_TREE =
  'lastBuild[number,result,building,timestamp,duration,url,displayName,changeSets[items[commitId,msg,author[fullName]]],actions[lastBuiltRevision[SHA1,branch[name]],causes[shortDescription]]]'
const NODE_TREE = `_class,name,fullName,url,jobs[_class,name,fullName,url,${BUILD_TREE}],${BUILD_TREE}`

export function normalizeJenkinsJobPath(rawPath: string): string | null {
  const raw = String(rawPath ?? '').trim()
  if (!raw) return null
  if (raw.includes('\\')) return null
  const segments = raw
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
  if (segments.length === 0) return null
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return null
    if (/[\u0000-\u001f\u007f]/.test(seg)) return null
    try {
      const decoded = decodeURIComponent(seg)
      if (decoded === '.' || decoded === '..') return null
      if (decoded.includes('\\')) return null
      if (/[\u0000-\u001f\u007f]/.test(decoded)) return null
      if (decoded.split('/').some((p) => p === '.' || p === '..')) return null
    } catch {
      return null
    }
  }
  return segments.join('/')
}

function encodeJenkinsJobSegments(jobPath: string): string {
  const normalized = normalizeJenkinsJobPath(jobPath)
  if (!normalized) {
    throw new Error('Jenkins job path contains invalid segments.')
  }
  return normalized
    .split('/')
    .map((s) => `job/${encodeURIComponent(s)}`)
    .join('/')
}

export function validateJenkinsConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.jenkinsUrl, {
    allowLocalHttp: settings.allowLocalHttp,
    allowPrivateHttp: settings.allowPrivateHttp,
    label: 'Jenkins URL'
  })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  const jobs = parseScopeList(settings.jenkinsJobs)
  if (jobs.length === 0) {
    return { ok: false, reason: 'Jenkins job scope is not set.' }
  }
  if (jobs.some((j) => normalizeJenkinsJobPath(j) === null)) {
    return { ok: false, reason: 'Jenkins job scope contains an invalid path segment.' }
  }
  if (!hasToken) {
    return { ok: false, reason: 'The Jenkins token is not saved in Orca secrets.' }
  }
  return { ok: true }
}

export function buildJenkinsJobApiUrl(baseUrl: string, jobPath: string): string {
  const prefix = '/' + encodeJenkinsJobSegments(jobPath)
  return `${baseUrl.replace(/\/+$/, '')}${prefix}/api/json?tree=${encodeURIComponent(NODE_TREE)}`
}

export function buildJenkinsBuildLogUrl(baseUrl: string, jobPath: string, buildNumber: number): string | null {
  if (!Number.isInteger(buildNumber) || buildNumber < 1) return null
  const normalized = normalizeJenkinsJobPath(jobPath)
  if (!normalized) return null
  const prefix = '/' + normalized.split('/').map((s) => `job/${encodeURIComponent(s)}`).join('/')
  return `${baseUrl.replace(/\/+$/, '')}${prefix}/${buildNumber}/consoleText`
}

function buildAuthHeaders(username: string, token: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const trimmedUser = username.trim()
  if (trimmedUser) {
    const encoded = encodeBase64(`${trimmedUser}:${token}`)
    headers.Authorization = `Basic ${encoded}`
  } else {
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

function encodeBase64(value: string): string {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(value)
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
  }
  return Buffer.from(value, 'utf8').toString('base64')
}

function mapBuildResult(build: JenkinsBuild): { label: string; tone: BadgeTone; titleSuffix: string } {
  if (build.building) return { label: 'Running', tone: 'blue', titleSuffix: 'running' }
  const r = (build.result ?? '').toUpperCase()
  if (r === 'SUCCESS') return { label: 'Succeeded', tone: 'green', titleSuffix: 'succeeded' }
  if (r === 'UNSTABLE') return { label: 'Unstable', tone: 'amber', titleSuffix: 'unstable' }
  if (r === 'ABORTED') return { label: 'Aborted', tone: 'gray', titleSuffix: 'aborted' }
  if (r === 'FAILURE') return { label: 'Failed', tone: 'red', titleSuffix: 'failed' }
  const label = formatStatusLabel(r, 'Done')
  return { label, tone: 'gray', titleSuffix: r ? formatStatusSuffix(r) : 'finished' }
}

function extractBuildShaAndBranch(build: JenkinsBuild): { sha?: string; branch?: string; cause?: string } {
  let sha: string | undefined
  let branch: string | undefined
  let cause: string | undefined

  for (const action of build.actions ?? []) {
    if (!sha && action.lastBuiltRevision?.SHA1) {
      sha = action.lastBuiltRevision.SHA1
    }
    if (!branch && action.lastBuiltRevision?.branch?.[0]?.name) {
      branch = action.lastBuiltRevision.branch[0].name.replace(/^refs\/remotes\/origin\//, '').replace(/^origin\//, '')
    }
    if (!cause && action.causes?.[0]?.shortDescription) {
      cause = action.causes[0].shortDescription
    }
  }

  if (!sha) {
    const firstCommit = build.changeSets?.flatMap((cs) => cs.items ?? [])[0]
    if (firstCommit?.commitId) sha = firstCommit.commitId
  }

  return { sha, branch, cause }
}

function isMultibranchContainer(node: JenkinsJobNode): boolean {
  return (node._class ?? '').toLowerCase().includes('multibranch')
}

function resolveJenkinsChildPath(parentPath: string, child: JenkinsJobNode): string | null {
  const parentNorm = normalizeJenkinsJobPath(parentPath)
  if (!parentNorm) return null
  const parentSegs = parentNorm.split('/')
  if (child.fullName) {
    const candidate = normalizeJenkinsJobPath(child.fullName)
    if (candidate) {
      const candSegs = candidate.split('/')
      const isDirectChild =
        candSegs.length === parentSegs.length + 1 &&
        parentSegs.every((seg, i) => seg.toLowerCase() === candSegs[i].toLowerCase())
      if (isDirectChild) {
        // Preserve parent casing so existing event IDs never shift on case mismatch.
        return [...parentSegs, candSegs[candSegs.length - 1]].join('/')
      }
    }
  }
  if (child.name) {
    const nameNorm = normalizeJenkinsJobPath(child.name)
    if (nameNorm && !nameNorm.includes('/')) {
      return `${parentNorm}/${nameNorm}`
    }
  }
  return null
}

function isContainerJob(node: JenkinsJobNode): boolean {
  const cls = (node._class ?? '').toLowerCase()
  return Array.isArray(node.jobs) || cls.includes('multibranch') || cls.includes('folder') || cls.includes('organizationfolder')
}

export function safeDecodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg)
  } catch {
    return seg
  }
}

function deriveRepoAndBranch(fullName: string, explicitBranch?: string): { repo: string; branch?: string } {
  const parts = fullName.split('/').map((p) => p.trim()).filter(Boolean)
  if (parts.length >= 2) {
    const branch = explicitBranch || safeDecodeSegment(parts[parts.length - 1])
    const repo = parts.slice(0, -1).join('/')
    return { repo, branch }
  }
  return { repo: fullName || 'jenkins-job', branch: explicitBranch }
}

function isFatalJenkinsError(err: unknown): boolean {
  return err instanceof ProviderHttpError && (err.status === 401 || err.status === 429)
}

async function runWithConcurrency<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let idx = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++]
      await fn(current)
    }
  })
  await Promise.all(workers)
}

export async function fetchJenkins(options: JenkinsProviderOptions): Promise<ProviderFetchResult> {
  const urlCheck = validateServiceUrl(options.settings.jenkinsUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'Jenkins URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'Jenkins URL is not valid.')
  }
  const jobPaths = parseScopeList(options.settings.jenkinsJobs)
  if (jobPaths.length === 0) {
    throw new Error('Jenkins job scope is not set.')
  }
  const normalizedScopes: string[] = []
  for (const jp of jobPaths) {
    const norm = normalizeJenkinsJobPath(jp)
    if (!norm) {
      throw new Error(`Jenkins job scope "${jp}" contains an invalid path segment.`)
    }
    if (!normalizedScopes.includes(norm)) normalizedScopes.push(norm)
  }
  const token = options.token?.trim()
  if (!token) {
    throw new Error('The Jenkins token is not available in Orca secrets.')
  }

  const headers = buildAuthHeaders(options.settings.jenkinsUsername, token)
  const extraSecrets = [token]
  const timeoutMs = options.timeoutMs ?? 12_000
  const maxJobs = Math.max(1, options.maxJobs ?? JENKINS_MAX_JOBS)
  const maxDepth = Math.max(0, options.maxDepth ?? JENKINS_MAX_DEPTH)
  const maxRequests = Math.max(1, options.maxRequests ?? JENKINS_MAX_REQUESTS)
  const concurrency = Math.max(1, Math.min(options.concurrency ?? JENKINS_CONCURRENCY, 8))

  let requestCount = 0
  let requestCapHit = false
  const visitedContainers = new Set<string>()
  const completedFolders = new Set<string>()
  const unreachedFolders = new Set<string>()
  const candidates = new Map<string, CandidateBuild>()
  const failedFolders: Array<{ path: string; reason: string; rootScope: string }> = []

  interface QueueItem {
    path: string
    depth: number
    rootScope: string
    isRoot: boolean
  }

  const nextLevel: QueueItem[] = normalizedScopes.map((p) => ({
    path: p,
    depth: 0,
    rootScope: p,
    isRoot: true
  }))

  const processNode = (
    node: JenkinsJobNode,
    path: string,
    depth: number,
    rootScope: string,
    parentIsMultibranch: boolean | null,
    enqueue: QueueItem[]
  ): void => {
    const fullName = normalizeJenkinsJobPath(path)
    if (!fullName) {
      return
    }
    if (isContainerJob(node)) {
      if (visitedContainers.has(fullName)) return
      if (depth >= maxDepth) return
      if (Array.isArray(node.jobs)) {
        visitedContainers.add(fullName)
        completedFolders.add(fullName.toLowerCase())
        const childParentIsMb = isMultibranchContainer(node)
        for (const child of node.jobs) {
          if (!child || typeof child !== 'object') continue
          const childPath = resolveJenkinsChildPath(fullName, child)
          if (!childPath) continue
          if (isContainerJob(child) && !Array.isArray(child.jobs)) {
            if (!visitedContainers.has(childPath)) {
              enqueue.push({ path: childPath, depth: depth + 1, rootScope, isRoot: false })
            }
          } else {
            processNode(child, childPath, depth + 1, rootScope, childParentIsMb, enqueue)
          }
        }
      } else {
        enqueue.push({ path: fullName, depth, rootScope, isRoot: false })
      }
      return
    }

    const build = node.lastBuild
    if (!build || typeof build.number !== 'number') return
    const existing = candidates.get(fullName)
    if (existing) {
      // Prefer known parent container classification over unknown single-job scope.
      if (existing.parentIsMultibranch === null && parentIsMultibranch !== null) {
        existing.parentIsMultibranch = parentIsMultibranch
      }
      return
    }
    const ts = typeof build.timestamp === 'number' && Number.isFinite(build.timestamp) ? build.timestamp : Date.now()
    candidates.set(fullName, {
      fullName,
      build,
      parentIsMultibranch,
      timestamp: ts
    })
  }

  let fatalError: unknown = null
  let currentLevel: QueueItem[] = nextLevel
  while (currentLevel.length > 0 && !fatalError && !requestCapHit) {
    const batch: QueueItem[] = []
    for (const item of currentLevel) {
      if (!item.isRoot && visitedContainers.has(item.path)) continue
      batch.push(item)
    }
    const upcoming: QueueItem[] = []
    await runWithConcurrency(batch, concurrency, async (item) => {
      if (fatalError) return
      if (!item.isRoot && visitedContainers.has(item.path)) return
      if (requestCount >= maxRequests) {
        requestCapHit = true
        if (!completedFolders.has(item.path.toLowerCase())) {
          unreachedFolders.add(item.path)
        }
        return
      }
      requestCount += 1
      visitedContainers.add(item.path)
      let parsed: JenkinsJobNode
      try {
        const apiUrl = buildJenkinsJobApiUrl(urlCheck.url!, item.path)
        const res = await safeFetchText(apiUrl, {
          headers,
          expectedOrigin: urlCheck.origin!,
          timeoutMs,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        parsed = JSON.parse(res.text) as JenkinsJobNode
      } catch (err) {
        if (item.isRoot || isFatalJenkinsError(err)) {
          fatalError = err
          return
        }
        const reason = sanitizeErrorMessage(err instanceof Error ? err.message : String(err), extraSecrets)
        failedFolders.push({ path: item.path, reason, rootScope: item.rootScope })
        return
      }
      // Always anchor paths to the requested/configured path so hostile server fullName values cannot escape scope or shift ID casing.
      if (Array.isArray(parsed.jobs)) {
        const baseFull = item.path
        completedFolders.add(baseFull.toLowerCase())
        const childParentIsMb = isMultibranchContainer(parsed)
        for (const child of parsed.jobs) {
          if (!child || typeof child !== 'object') continue
          const childPath = resolveJenkinsChildPath(baseFull, child)
          if (!childPath) continue
          if (isContainerJob(child) && !Array.isArray(child.jobs)) {
            if (item.depth + 1 < maxDepth && !visitedContainers.has(childPath)) {
              upcoming.push({ path: childPath, depth: item.depth + 1, rootScope: item.rootScope, isRoot: false })
            }
          } else {
            processNode(child, childPath, item.depth + 1, item.rootScope, childParentIsMb, upcoming)
          }
        }
      } else {
        const baseFull = item.path
        if (!isContainerJob(parsed)) {
          const parts = baseFull.split('/').map((p) => p.trim()).filter(Boolean)
          const folderKey = parts.length >= 2 ? parts.slice(0, -1).join('/').toLowerCase() : baseFull.toLowerCase()
          completedFolders.add(folderKey)
          processNode(parsed, baseFull, item.depth, item.rootScope, null, upcoming)
        }
      }
    })
    if (requestCapHit) {
      for (const item of upcoming) {
        if (!completedFolders.has(item.path.toLowerCase())) {
          unreachedFolders.add(item.path)
        }
      }
      break
    }
    currentLevel = upcoming
  }

  if (fatalError) {
    throw fatalError
  }

  // Keep the most recent maxJobs builds by build timestamp.
  const sortedCandidates = Array.from(candidates.values()).sort((a, b) => {
    if (a.timestamp !== b.timestamp) return b.timestamp - a.timestamp
    return a.fullName.localeCompare(b.fullName)
  })
  const kept = sortedCandidates.slice(0, maxJobs)
  const jobCapHit = sortedCandidates.length > maxJobs

  // Fetch optional console log tails ONLY for kept builds, built strictly from configured base URL + job path.
  const logByFullName = new Map<string, string>()
  if (options.settings.fetchBuildLogs) {
    const needLogs = kept.filter((c) => c.build.result === 'FAILURE' || c.build.result === 'UNSTABLE')
    await runWithConcurrency(needLogs, concurrency, async (c) => {
      const logUrl = buildJenkinsBuildLogUrl(urlCheck.url!, c.fullName, c.build.number)
      if (!logUrl) return
      try {
        const logRes = await safeFetchText(logUrl, {
          headers: { ...headers, Accept: 'text/plain' },
          expectedOrigin: urlCheck.origin!,
          timeoutMs: Math.min(timeoutMs, 8_000),
          maxBytes: 64 * 1024,
          readMode: 'tail',
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const redactedTail = redactSecrets(logRes.text, extraSecrets)
        const snippet = extractLogTail(redactedTail, 16, 1400, extraSecrets)
        if (snippet) logByFullName.set(c.fullName, snippet)
      } catch {
        // Optional console tail; never fail the whole build event
      }
    })
  }

  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = kept.map((c) => {
    const build = c.build
    const fullName = c.fullName
    const status = mapBuildResult(build)
    const meta = extractBuildShaAndBranch(build)
    const parts = fullName.split('/').map((p) => p.trim()).filter(Boolean)
    const lastDecoded = parts.length >= 2 ? safeDecodeSegment(parts[parts.length - 1]) : ''
    const isBranchJob =
      parts.length >= 2 &&
      (c.parentIsMultibranch === true ||
        (c.parentIsMultibranch === null && Boolean(meta.branch) && lastDecoded === meta.branch))
    const derived = isBranchJob ? deriveRepoAndBranch(fullName, meta.branch) : { repo: fullName, branch: meta.branch }
    const commits = build.changeSets?.flatMap((cs) => cs.items ?? []) ?? []
    const commitMsgs = commits.map((cm) => cm.msg ?? '').filter(Boolean).join(' | ')
    const commitAuthor = commits[0]?.author?.fullName

    const hintText = [fullName, build.displayName ?? '', meta.branch ?? '', meta.cause ?? '', commitMsgs].join(' ')
    const hintKeys = extractTicketKeys(hintText)
    const guessedKey = hintKeys.length === 1 ? hintKeys[0] : null

    const bodyParts = [
      commitMsgs ? `Changes: ${truncateText(redactSecrets(commitMsgs, extraSecrets), 450)}` : '',
      meta.cause ? `Triggered by: ${truncateText(redactSecrets(meta.cause, extraSecrets), 220)}` : '',
      derived.branch ? `Branch: ${derived.branch}` : '',
      meta.sha ? `SHA: ${meta.sha.slice(0, 12)}` : ''
    ].filter(Boolean)

    const durationSec = typeof build.duration === 'number' && build.duration > 0 ? Math.round(build.duration / 1000) : null
    const subParts = [derived.repo]
    if (derived.branch) subParts.push(derived.branch)
    if (durationSec !== null) subParts.push(`${durationSec} s`)

    return {
      id: `jenkins:build:${fullName}:${build.number}:${build.building ? 'RUNNING' : (build.result ?? 'UNKNOWN')}`,
      provider: 'jenkins',
      ticketKey: guessedKey,
      kind: 'build',
      title: `Build #${build.number} ${status.titleSuffix}`,
      author: redactSecrets(commitAuthor || derived.repo, extraSecrets),
      subtitle: subParts.join(' · '),
      body: bodyParts.join('\n') || `Build #${build.number} on ${fullName} has status ${status.label}.`,
      logSnippet: logByFullName.get(fullName),
      url: validateExternalLink(build.url),
      repo: derived.repo,
      branch: derived.branch,
      sha: meta.sha,
      buildNumber: build.number,
      stateLabel: status.label,
      stateTone: status.tone,
      timestamp: c.timestamp
    }
  })

  const notices: string[] = []
  const failedOrUnreachedPaths = new Map<string, string>()
  for (const ff of failedFolders) {
    failedOrUnreachedPaths.set(ff.path.toLowerCase(), ff.path)
  }
  for (const uf of unreachedFolders) {
    const key = uf.toLowerCase()
    if (!failedOrUnreachedPaths.has(key)) failedOrUnreachedPaths.set(key, uf)
  }
  for (const ff of failedFolders.slice(0, 3)) {
    notices.push(`Could not read Jenkins folder "${ff.path}": ${ff.reason}`)
  }
  if (failedFolders.length > 3) {
    notices.push(`${failedFolders.length - 3} more Jenkins folder(s) could not be read.`)
  }
  if (requestCapHit) {
    notices.push(`Reached Jenkins request limit (${maxRequests} requests); some folders were not checked.`)
  }
  if (jobCapHit) {
    notices.push(`Showing the ${maxJobs} most recent of ${sortedCandidates.length} Jenkins builds.`)
  }
  const candidateKeysLower = Array.from(candidates.keys()).map((k) => k.toLowerCase())
  const incompleteKeysLower = Array.from(failedOrUnreachedPaths.keys())
  for (const scope of normalizedScopes) {
    const scopeLower = scope.toLowerCase()
    const hasBuild = candidateKeysLower.some((k) => k === scopeLower || k.startsWith(`${scopeLower}/`))
    const hasIncomplete = incompleteKeysLower.some((k) => k === scopeLower || k.startsWith(`${scopeLower}/`))
    if (!hasBuild && !hasIncomplete && !requestCapHit) {
      notices.push(`No builds found in ${scope}. Check the job or folder path.`)
    }
  }

  const completedScopes = Array.from(completedFolders).map((f) => `jenkins:folder:${f}`)
  const failedFeatures = Array.from(failedOrUnreachedPaths.values()).map((repo) => ({
    repo,
    kinds: ['build' as const]
  }))

  return {
    tickets: [],
    events,
    activeRepos: normalizedScopes.map((s) => s.toLowerCase()),
    completedScopes,
    ...(failedFeatures.length > 0 ? { failedFeatures } : {}),
    ...(notices.length > 0 ? { notice: notices.join(' ') } : {})
  }
}
