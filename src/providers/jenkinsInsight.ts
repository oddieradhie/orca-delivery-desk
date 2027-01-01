import type {
  DeliverySettings,
  JenkinsBuildExcerpt,
  JenkinsBuildInsightResult,
  JenkinsBuildStage
} from '../protocol'
import { redactSecrets, stripAnsi, validateExternalLink, validateServiceUrl } from '../core/security'
import { ProviderHttpError, safeFetchText } from './http'
import { buildJenkinsBasicHeaders } from './jenkinsBuild'
import { normalizeJenkinsJobPath } from './jenkins'
import { parseScopeList } from './gitlab'

export const JENKINS_INSIGHT_DEADLINE_MS = 20_000
export const JENKINS_INSIGHT_MAX_STAGES = 30
export const JENKINS_INSIGHT_EXCERPT_LINES = 20
export const JENKINS_INSIGHT_TAIL_BYTES = 16 * 1024
export const JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES = 256 * 1024
export const JENKINS_INSIGHT_MAX_FAILED_STAGES = 5

const JSON_MAX_BYTES = 512 * 1024
const LOG_READ_SLACK_BYTES = 64 * 1024
const HEAD_MAX_BYTES = 1024 * 1024
const MAX_LINE_CHARS = 400
const MAX_STAGE_NAME_CHARS = 120
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

interface RawStage {
  id?: unknown
  name?: unknown
  status?: unknown
  durationMillis?: unknown
}

interface RawFlowNode {
  id?: unknown
  status?: unknown
}

// Ids come from Jenkins and go into URLs: digits only, no leading zero, no sign.
export function parsePositiveId(raw: unknown): string | null {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  return /^[1-9]\d{0,17}$/.test(s) ? s : null
}

export function isJenkinsJobInScope(jobPath: string, jobsRaw: string): boolean {
  const job = normalizeJenkinsJobPath(jobPath)
  if (!job) return false
  return parseScopeList(jobsRaw).some((scope) => {
    const norm = normalizeJenkinsJobPath(scope)
    return Boolean(norm) && (job === norm || job.startsWith(`${norm}/`))
  })
}

// Decodes entities in one pass, so "&amp;lt;" becomes "&lt;" and never "<".
export function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g, (whole: string, body: string) => {
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

// Jenkins wfapi log text is HTML. Hidden spans (the timestamp copy) are dropped, tags are removed,
// and entities are decoded last, so decoded "<script>" stays plain text.
export function consoleHtmlToText(html: string): string {
  const withoutHidden = html.replace(/<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*\bstyle\s*=\s*["'][^"']*display:\s*none[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/g, '')
  return decodeHtmlEntitiesOnce(withoutHidden.replace(/<\/?[a-zA-Z][^>]*>/g, ''))
}

// Redacts the token, strips ANSI and control characters, and drops blank lines.
export function cleanLogLines(text: string, secrets: readonly string[]): string[] {
  return redactSecrets(text, secrets)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\t/g, '  ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '').trimEnd())
    .filter((line) => line.trim().length > 0)
    .map((line) => (line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS - 1) + '…' : line))
}

function sanitizeLabel(raw: unknown, secrets: readonly string[], maxChars: number): string {
  const text = typeof raw === 'string' ? raw : ''
  const clean = redactSecrets(stripAnsi(text), secrets).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > maxChars ? clean.slice(0, maxChars - 1) + '…' : clean
}

function sanitizeStatus(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  return /^[A-Z_]{1,40}$/.test(s) ? s : 'UNKNOWN'
}

// Every stage, sanitized. Used to pick the failed stage; the panel gets the bounded view.
export function readJenkinsStages(raw: unknown, secrets: readonly string[]): JenkinsBuildStage[] {
  if (!Array.isArray(raw)) return []
  const out: JenkinsBuildStage[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const s = item as RawStage
    const duration = typeof s.durationMillis === 'number' && Number.isFinite(s.durationMillis) && s.durationMillis >= 0
      ? Math.round(s.durationMillis)
      : null
    out.push({
      id: parsePositiveId(s.id) ?? '',
      name: sanitizeLabel(s.name, secrets, MAX_STAGE_NAME_CHARS) || 'Unnamed stage',
      status: sanitizeStatus(s.status),
      durationMillis: duration
    })
  }
  return out
}

export function boundJenkinsStages(all: JenkinsBuildStage[]): { items: JenkinsBuildStage[]; total: number; hidden: number } {
  return {
    items: all.slice(0, JENKINS_INSIGHT_MAX_STAGES),
    total: all.length,
    hidden: Math.max(0, all.length - JENKINS_INSIGHT_MAX_STAGES)
  }
}

export function lastNonEmptyLines(lines: string[]): string[] {
  return lines.slice(-JENKINS_INSIGHT_EXCERPT_LINES)
}

function jobUrlPrefix(jobPath: string): string | null {
  const normalized = normalizeJenkinsJobPath(jobPath)
  if (!normalized) return null
  return normalized.split('/').map((s) => `job/${encodeURIComponent(s)}`).join('/')
}

function httpCodeMessage(status: number): { code: string; message: string } {
  if (status === 401) return { code: 'unauthorized', message: 'Jenkins rejected the credentials (HTTP 401). Check your username and API token.' }
  if (status === 403) return { code: 'forbidden', message: 'Jenkins denied reading this build (HTTP 403). Check Job/Read permission.' }
  if (status === 404) return { code: 'not_found', message: 'Jenkins build was not found (HTTP 404).' }
  if (status === 429) return { code: 'rate_limited', message: 'Jenkins rate-limited the request (HTTP 429). Try again in a moment.' }
  return { code: 'fetch_failed', message: 'Could not read this build from Jenkins. Try again.' }
}

function shortReadError(err: unknown, secrets: readonly string[]): string {
  if (err instanceof ProviderHttpError && err.status > 0) return httpCodeMessage(err.status).message
  const raw = err instanceof Error ? err.message : String(err)
  return redactSecrets(raw, secrets).slice(0, 160) || 'Could not read this build from Jenkins. Try again.'
}

export interface JenkinsInsightFetchOptions {
  settings: Pick<DeliverySettings, 'jenkinsUrl' | 'jenkinsUsername' | 'allowLocalHttp' | 'allowPrivateHttp'>
  token: string
  jobPath: string
  buildNumber: number
  fallbackUrl?: string
  fetchImpl?: typeof fetch
  deadlineMs?: number
  nowImpl?: () => number
}

type InsightFetched = Omit<JenkinsBuildInsightResult, 'mode' | 'eventId'>

// GET and HEAD only, same origin only, one overall deadline, and every body read is bounded.
export async function fetchJenkinsBuildInsight(options: JenkinsInsightFetchOptions): Promise<InsightFetched> {
  const secrets = [options.token]
  const urlCheck = validateServiceUrl(options.settings.jenkinsUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'Jenkins URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return { ok: false, code: 'invalid_url', message: urlCheck.error ?? 'Jenkins URL is not valid.' }
  }
  const prefix = jobUrlPrefix(options.jobPath)
  if (!prefix) return { ok: false, code: 'invalid_job', message: 'Could not determine a safe Jenkins job path.' }
  const buildUrl = `${urlCheck.url.replace(/\/+$/, '')}/${prefix}/${options.buildNumber}`
  const headers = buildJenkinsBasicHeaders(options.settings.jenkinsUsername, options.token)
  const now = options.nowImpl ?? Date.now
  const deadline = now() + (options.deadlineMs ?? JENKINS_INSIGHT_DEADLINE_MS)
  // Built from the configured base, never from links Jenkins returns (they can name another origin behind a proxy).
  const openInJenkinsUrl = validateExternalLink(`${buildUrl}/`)

  const get: InsightGet = (url, opts) => {
    const left = deadline - now()
    if (left <= 0) throw new ProviderHttpError('Jenkins did not answer in time.', 0)
    return safeFetchText(url, {
      method: opts.method ?? 'GET',
      headers: { ...headers, Accept: opts.accept ?? 'application/json' },
      expectedOrigin: urlCheck.origin!,
      timeoutMs: Math.min(8_000, left),
      maxBytes: opts.maxBytes,
      cutOversize: opts.cutOversize,
      extraSecrets: secrets,
      fetchImpl: options.fetchImpl
    })
  }

  let meta: { building?: unknown; result?: unknown; number?: unknown }
  try {
    const res = await get(`${buildUrl}/api/json?tree=number,building,result`, { maxBytes: JSON_MAX_BYTES })
    meta = JSON.parse(res.text) as typeof meta
  } catch (err) {
    const status = err instanceof ProviderHttpError ? err.status : 0
    const mapped = status > 0 ? httpCodeMessage(status) : { code: 'fetch_failed', message: shortReadError(err, secrets) }
    return { ok: false, code: mapped.code, message: mapped.message, ...(openInJenkinsUrl ? { openInJenkinsUrl } : {}) }
  }
  const result = typeof meta.result === 'string' && meta.result ? meta.result.toUpperCase() : null
  const running = meta.building === true
  const failed = result === 'FAILURE' || result === 'UNSTABLE'

  let allStages: JenkinsBuildStage[] = []
  let stagesUnavailable = false
  let stagesError: string | undefined
  try {
    const res = await get(`${buildUrl}/wfapi/describe`, { maxBytes: JSON_MAX_BYTES })
    if (res.truncated) throw new Error('Stage list is too large to read.')
    allStages = readJenkinsStages((JSON.parse(res.text) as { stages?: unknown }).stages, secrets)
  } catch (err) {
    if (err instanceof ProviderHttpError && err.status === 404) stagesUnavailable = true
    else stagesError = shortReadError(err, secrets)
  }

  let excerpt: JenkinsBuildExcerpt | undefined
  let excerptError: string | undefined
  if (failed) {
    try {
      excerpt = await readFailedStageExcerpt(allStages, buildUrl, get, secrets)
    } catch {
      // Fall through to the log tail; the failed-stage read is only the first choice.
    }
    if (!excerpt) {
      try {
        excerpt = await readLogTailExcerpt(buildUrl, get, secrets)
      } catch (err) {
        excerptError = shortReadError(err, secrets)
      }
    }
  }

  const stages = stagesUnavailable || stagesError ? undefined : boundJenkinsStages(allStages)
  return {
    ok: true,
    buildNumber: options.buildNumber,
    result,
    running,
    ...(stages ? { stages } : {}),
    ...(stagesUnavailable ? { stagesUnavailable: true } : {}),
    ...(stagesError ? { stagesError } : {}),
    ...(excerpt ? { excerpt } : {}),
    ...(excerptError ? { excerptError } : {}),
    ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
  }
}

type InsightGet = (
  url: string,
  opts: { method?: 'GET' | 'HEAD'; maxBytes: number; accept?: string; cutOversize?: boolean }
) => Promise<{ text: string; truncated?: boolean; headers: Headers }>

async function readFailedStageExcerpt(
  stages: JenkinsBuildStage[],
  buildUrl: string,
  get: InsightGet,
  secrets: readonly string[]
): Promise<JenkinsBuildExcerpt | undefined> {
  // wfapi also marks stages SKIPPED after a failure as FAILED, so take the first one that really has a failed node with log text.
  const failed = stages.filter((s) => s.status === 'FAILED' && s.id).slice(0, JENKINS_INSIGHT_MAX_FAILED_STAGES)
  for (const stage of failed) {
    const desc = await get(`${buildUrl}/execution/node/${stage.id}/wfapi/describe`, { maxBytes: JSON_MAX_BYTES })
    if (desc.truncated) continue
    const flow = (JSON.parse(desc.text) as { stageFlowNodes?: unknown }).stageFlowNodes
    const nodes = Array.isArray(flow)
      ? (flow as RawFlowNode[]).filter((n) => n && typeof n === 'object' && parsePositiveId(n.id) && n.status === 'FAILED')
      : []
    const nodeId = nodes.length ? parsePositiveId(nodes[nodes.length - 1].id) : null
    if (!nodeId) continue
    const logRes = await get(`${buildUrl}/execution/node/${nodeId}/wfapi/log`, { maxBytes: JSON_MAX_BYTES })
    if (logRes.truncated) continue
    const text = (JSON.parse(logRes.text) as { text?: unknown }).text
    if (typeof text !== 'string') continue
    const lines = lastNonEmptyLines(cleanLogLines(consoleHtmlToText(text), secrets))
    if (lines.length > 0) return { source: 'failed-stage', stageName: stage.name, lines }
  }
  return undefined
}

async function readLogTailExcerpt(buildUrl: string, get: InsightGet, secrets: readonly string[]): Promise<JenkinsBuildExcerpt | undefined> {
  const logUrl = `${buildUrl}/logText/progressiveText`
  const head = await get(logUrl, { method: 'HEAD', maxBytes: HEAD_MAX_BYTES, accept: 'text/plain' })
  const sizeRaw = (head.headers.get('x-text-size') ?? '').trim()
  if (/^\d+$/.test(sizeRaw)) {
    const size = Number(sizeRaw)
    const start = Math.max(0, size - JENKINS_INSIGHT_TAIL_BYTES)
    const res = await get(`${logUrl}?start=${start}`, {
      maxBytes: JENKINS_INSIGHT_TAIL_BYTES + LOG_READ_SLACK_BYTES,
      accept: 'text/plain',
      cutOversize: true
    })
    // The first line of a mid-file read is usually cut, so it is dropped.
    const body = start > 0 && res.text.includes('\n') ? res.text.slice(res.text.indexOf('\n') + 1) : res.text
    const lines = lastNonEmptyLines(cleanLogLines(body, secrets))
    return lines.length ? { source: 'log-tail', lines, partial: start > 0 } : undefined
  }
  // Size unknown: only the start of the log can be read within the bound. Labelled as the start, never as the tail.
  const res = await get(logUrl, { maxBytes: JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES, accept: 'text/plain', cutOversize: true })
  const lines = lastNonEmptyLines(cleanLogLines(res.text, secrets))
  return lines.length ? { source: 'log-head', lines, partial: true } : undefined
}

const DEMO_EXCERPT_LINES = [
  'SYN: 2 of 48 tests failed in suite "ledger"',
  'SYN: AssertionError: expected status 200, got 500',
  'SYN: text shown as text: <script>alert("demo")</script>',
  'SYN: ERROR: exit code 1'
]

// Synthetic data for demo mode, decided from the stored demo event's state label. No network.
export function demoJenkinsBuildInsight(ev: { stateLabel?: string; buildNumber?: number }): JenkinsBuildInsightResult {
  const label = String(ev.stateLabel ?? '').trim().toLowerCase()
  const buildNumber = typeof ev.buildNumber === 'number' ? ev.buildNumber : undefined
  const stage = (id: string, name: string, status: string, durationMillis: number | null): JenkinsBuildStage => ({ id, name, status, durationMillis })
  if (label === 'running') {
    return {
      ok: true,
      mode: 'demo',
      buildNumber,
      result: null,
      running: true,
      stages: boundJenkinsStages([
        stage('101', 'Checkout', 'SUCCESS', 1200),
        stage('102', 'Build', 'IN_PROGRESS', 64000),
        stage('103', 'Unit tests', 'NOT_EXECUTED', null)
      ])
    }
  }
  if (label === 'failed' || label === 'unstable') {
    const unstable = label === 'unstable'
    return {
      ok: true,
      mode: 'demo',
      buildNumber,
      result: unstable ? 'UNSTABLE' : 'FAILURE',
      running: false,
      stages: boundJenkinsStages([
        stage('101', 'Checkout', 'SUCCESS', 1200),
        stage('102', 'Build', 'SUCCESS', 64000),
        stage('103', 'Unit tests', unstable ? 'UNSTABLE' : 'FAILED', 23000),
        stage('104', 'Package', 'NOT_EXECUTED', null),
        stage('105', 'Deploy to staging', 'NOT_EXECUTED', null)
      ]),
      excerpt: { source: 'failed-stage', stageName: 'Unit tests', lines: DEMO_EXCERPT_LINES }
    }
  }
  if (label === 'succeeded' || label === 'success') {
    return {
      ok: true,
      mode: 'demo',
      buildNumber,
      result: 'SUCCESS',
      running: false,
      stages: boundJenkinsStages([
        stage('101', 'Checkout', 'SUCCESS', 1200),
        stage('102', 'Build', 'SUCCESS', 64000),
        stage('103', 'Unit tests', 'SUCCESS', 23000),
        stage('104', 'Package', 'SUCCESS', 9000),
        stage('105', 'Deploy to staging', 'SUCCESS', 12000)
      ])
    }
  }
  // Unknown or simulated state: no invented result and no excerpt.
  return { ok: true, mode: 'demo', buildNumber, result: null, running: false, stages: boundJenkinsStages([]) }
}
