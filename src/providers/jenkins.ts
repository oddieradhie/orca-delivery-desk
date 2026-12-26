import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult } from '../protocol'
import { extractTicketKeys } from '../core/correlate'
import { formatStatusLabel, formatStatusSuffix } from '../core/ticketStatus'
import {
  extractLogTail,
  isSameOrigin,
  redactSecrets,
  truncateText,
  validateExternalLink,
  validateServiceUrl
} from '../core/security'
import { parseScopeList } from './gitlab'
import { safeFetchText } from './http'

export interface JenkinsProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxJobs?: number
  maxDepth?: number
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

const BUILD_TREE =
  'lastBuild[number,result,building,timestamp,duration,url,displayName,changeSets[items[commitId,msg,author[fullName]]],actions[lastBuiltRevision[SHA1,branch[name]],causes[shortDescription]]]'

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
  if (!hasToken) {
    return { ok: false, reason: 'The Jenkins token is not saved in Orca secrets.' }
  }
  return { ok: true }
}

export function buildJenkinsJobApiUrl(baseUrl: string, jobPath: string): string {
  const segments = jobPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => `job/${encodeURIComponent(s)}`)
  const prefix = segments.length > 0 ? '/' + segments.join('/') : ''
  const tree = encodeURIComponent(`_class,name,fullName,url,jobs[_class,name,fullName,url,${BUILD_TREE}],${BUILD_TREE}`)
  return `${baseUrl}${prefix}/api/json?tree=${tree}`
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

function isContainerJob(node: JenkinsJobNode): boolean {
  const cls = (node._class ?? '').toLowerCase()
  return Array.isArray(node.jobs) || cls.includes('multibranch') || cls.includes('folder') || cls.includes('organizationfolder')
}

function deriveRepoAndBranch(fullName: string, explicitBranch?: string): { repo: string; branch?: string } {
  const parts = fullName.split('/').map((p) => p.trim()).filter(Boolean)
  if (parts.length >= 2) {
    const branch = explicitBranch || decodeURIComponent(parts[parts.length - 1])
    const repo = parts.slice(0, -1).join('/')
    return { repo, branch }
  }
  return { repo: fullName || 'jenkins-job', branch: explicitBranch }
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
  const token = options.token?.trim()
  if (!token) {
    throw new Error('The Jenkins token is not available in Orca secrets.')
  }

  const headers = buildAuthHeaders(options.settings.jenkinsUsername, token)
  const extraSecrets = [token]
  const maxJobs = options.maxJobs ?? 40
  const maxDepth = options.maxDepth ?? 3
  const seenJobNames = new Set<string>()
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  let inspectedJobs = 0

  const visitJobNode = async (node: JenkinsJobNode, fallbackPath: string, depth: number): Promise<void> => {
    if (inspectedJobs >= maxJobs) return
    const fullName = node.fullName || fallbackPath
    if (isContainerJob(node) && depth < maxDepth) {
      let children = node.jobs
      if (!children && node.url && isSameOrigin(urlCheck.origin!, node.url)) {
        try {
          const childUrl = `${node.url.replace(/\/+$/, '')}/api/json?tree=${encodeURIComponent(`jobs[_class,name,fullName,url,${BUILD_TREE}]`)}`
          const childRes = await safeFetchText(childUrl, {
            headers,
            expectedOrigin: urlCheck.origin!,
            timeoutMs: options.timeoutMs ?? 12_000,
            extraSecrets,
            fetchImpl: options.fetchImpl
          })
          const parsed = JSON.parse(childRes.text) as JenkinsJobNode
          children = parsed.jobs
        } catch {
          children = []
        }
      }
      for (const child of children ?? []) {
        if (inspectedJobs >= maxJobs) break
        const childPath = child.fullName || (child.name ? `${fullName}/${child.name}` : '')
        if (!childPath) continue
        if (isContainerJob(child) && !child.jobs && child.url && isSameOrigin(urlCheck.origin!, child.url)) {
          await visitJobNode(child, childPath, depth + 1)
        } else {
          await visitJobNode(child, childPath, depth + 1)
        }
      }
      return
    }

    if (seenJobNames.has(fullName)) return
    seenJobNames.add(fullName)
    inspectedJobs += 1

    const build = node.lastBuild
    if (!build || typeof build.number !== 'number') return

    const status = mapBuildResult(build)
    const meta = extractBuildShaAndBranch(build)
    const isMultibranchLeaf = depth > 0
    const derived = isMultibranchLeaf ? deriveRepoAndBranch(fullName, meta.branch) : { repo: fullName, branch: meta.branch }
    const commits = build.changeSets?.flatMap((cs) => cs.items ?? []) ?? []
    const commitMsgs = commits.map((c) => c.msg ?? '').filter(Boolean).join(' | ')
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

    let logSnippet: string | undefined
    const buildUrl = build.url && isSameOrigin(urlCheck.origin!, build.url) ? build.url.replace(/\/+$/, '') : undefined
    if (
      options.settings.fetchBuildLogs &&
      buildUrl &&
      (build.result === 'FAILURE' || build.result === 'UNSTABLE')
    ) {
      try {
        // M3: Stream large console logs through fixed 64 KiB tail ring buffer (with or without Content-Length),
        // then redact secrets strictly before selecting lines or returning snippets.
        const logRes = await safeFetchText(`${buildUrl}/consoleText`, {
          headers: { ...headers, Accept: 'text/plain' },
          expectedOrigin: urlCheck.origin!,
          timeoutMs: options.timeoutMs ?? 8_000,
          maxBytes: 64 * 1024,
          readMode: 'tail',
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const redactedTail = redactSecrets(logRes.text, extraSecrets)
        const snippet = extractLogTail(redactedTail, 16, 1400, extraSecrets)
        if (snippet) logSnippet = snippet
      } catch {
        // Optional console tail; never fail the whole build event
      }
    }

    const durationSec = typeof build.duration === 'number' && build.duration > 0 ? Math.round(build.duration / 1000) : null
    const subParts = [derived.repo]
    if (derived.branch) subParts.push(derived.branch)
    if (durationSec !== null) subParts.push(`${durationSec} s`)

    events.push({
      id: `jenkins:build:${fullName}:${build.number}:${build.building ? 'RUNNING' : (build.result ?? 'UNKNOWN')}`,
      provider: 'jenkins',
      ticketKey: guessedKey,
      kind: 'build',
      title: `Build #${build.number} ${status.titleSuffix}`,
      author: redactSecrets(commitAuthor || derived.repo, extraSecrets),
      subtitle: subParts.join(' · '),
      body: bodyParts.join('\n') || `Build #${build.number} on ${fullName} has status ${status.label}.`,
      logSnippet,
      url: validateExternalLink(build.url),
      repo: derived.repo,
      branch: derived.branch,
      sha: meta.sha,
      buildNumber: build.number,
      stateLabel: status.label,
      stateTone: status.tone,
      timestamp: typeof build.timestamp === 'number' && Number.isFinite(build.timestamp) ? build.timestamp : Date.now()
    })
  }

  for (const jobPath of jobPaths) {
    const apiUrl = buildJenkinsJobApiUrl(urlCheck.url, jobPath)
    const res = await safeFetchText(apiUrl, {
      headers,
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
    const rootNode = JSON.parse(res.text) as JenkinsJobNode
    await visitJobNode(rootNode, jobPath, 0)
  }

  return { tickets: [], events }
}
