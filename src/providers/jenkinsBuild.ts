import type {
  ActivityEvent,
  DeliverySettings,
  JenkinsBuildFormResult,
  JenkinsBuildParameterDef,
  JenkinsBuildStartResult
} from '../protocol'
import { parseJenkinsFullNameFromEventId } from '../core/correlate'
import { redactSecrets, validateExternalLink, validateServiceUrl } from '../core/security'
import { PANEL_RESULT_MAX_BYTES, measureJsonBytes } from '../core/store'
import { parseScopeList } from './gitlab'
import { ProviderHttpError, safeFetchText } from './http'
import { normalizeJenkinsJobPath } from './jenkins'

export const JENKINS_BUILD_FORM_TTL_MS = 10 * 60_000
export const JENKINS_BUILD_MAX_STRING_LENGTH = 2000
export const JENKINS_BUILD_QUEUE_DEADLINE_MS = 20_000
export const JENKINS_BUILD_QUEUE_POLL_DELAYS_MS: readonly number[] = [1500, 3000, 4500, 5000, 6000]

export const SUPPORTED_JENKINS_PARAM_TYPES = [
  'BooleanParameterDefinition',
  'ChoiceParameterDefinition',
  'StringParameterDefinition',
  'TextParameterDefinition'
] as const

export type SupportedJenkinsParamType = (typeof SUPPORTED_JENKINS_PARAM_TYPES)[number]

const BUILD_META_TREE =
  '_class,name,fullName,url,buildable,inQueue,lastBuild[number,building],property[parameterDefinitions[name,type,description,choices,defaultParameterValue[value]]]'

export interface JenkinsSelfStartedEntry {
  jobPath: string
  buildNumber?: number
  minBuildNumber?: number
  startedAt: number
}

interface RawJenkinsParamDef {
  name?: unknown
  type?: unknown
  description?: unknown
  choices?: unknown
  defaultParameterValue?: { value?: unknown } | null
}

interface RawJenkinsJobMeta {
  _class?: string
  name?: string
  fullName?: string
  url?: string
  buildable?: boolean
  inQueue?: boolean
  lastBuild?: { number?: number; building?: boolean } | null
  property?: Array<{ parameterDefinitions?: RawJenkinsParamDef[] }> | null
}

interface RawJenkinsQueueItem {
  cancelled?: boolean
  why?: string
  executable?: { number?: number; url?: string } | null
}

function encodeBasicAuth(username: string, token: string): string {
  const value = `${username}:${token}`
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(value)
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
  }
  return Buffer.from(value, 'utf8').toString('base64')
}

export function buildJenkinsBasicHeaders(username: string, token: string, accept = 'application/json'): Record<string, string> {
  return {
    Accept: accept,
    Authorization: `Basic ${encodeBasicAuth(username.trim(), token)}`
  }
}

function encodeJobSegments(jobPath: string): string {
  const normalized = normalizeJenkinsJobPath(jobPath)
  if (!normalized) {
    throw new Error('Jenkins job path contains invalid segments.')
  }
  return normalized
    .split('/')
    .map((s) => `job/${encodeURIComponent(s)}`)
    .join('/')
}

export function safeDecodeJenkinsSegment(seg: string): string {
  try {
    return decodeURIComponent(seg)
  } catch {
    return seg
  }
}

export function decodeJenkinsJobPath(jobPath: string): string {
  return jobPath
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(safeDecodeJenkinsSegment)
    .join('/')
}

export function shortJenkinsJobDisplayName(jobPath: string, branch?: string): string {
  const parts = jobPath.split('/').map((s) => s.trim()).filter(Boolean)
  if (parts.length === 0) return ''
  let seg = safeDecodeJenkinsSegment(parts[parts.length - 1])
  if (parts.length >= 2 && branch && seg === branch.trim()) {
    seg = safeDecodeJenkinsSegment(parts[parts.length - 2])
  }
  const slashIdx = seg.lastIndexOf('/')
  return slashIdx >= 0 ? seg.slice(slashIdx + 1) : seg
}

export function parseJenkinsBuildFolders(
  raw: string
): { ok: true; folders: string[] } | { ok: false; error: string } {
  const entries = parseScopeList(raw)
  const folders: string[] = []
  for (const entry of entries) {
    const normalized = normalizeJenkinsJobPath(entry)
    if (!normalized) {
      return {
        ok: false,
        error: `Jenkins build folder "${entry}" contains an invalid path segment.`
      }
    }
    if (!folders.includes(normalized)) {
      folders.push(normalized)
    }
  }
  return { ok: true, folders }
}

export function isJenkinsJobAllowedForBuild(jobPath: string, allowedFoldersRaw: string): boolean {
  const normalizedJob = normalizeJenkinsJobPath(jobPath)
  if (!normalizedJob) return false
  const parsed = parseJenkinsBuildFolders(allowedFoldersRaw)
  if (!parsed.ok || parsed.folders.length === 0) return false
  const jobSegs = normalizedJob.split('/')
  return parsed.folders.some((folder) => {
    const folderSegs = folder.split('/')
    if (folderSegs.length > jobSegs.length) return false
    // Whole path segments, case-sensitive.
    return folderSegs.every((seg, i) => seg === jobSegs[i])
  })
}

export function isProductionJenkinsPath(decodedPath: string): boolean {
  return /(^|[^a-zA-Z0-9])(prod|production)([^a-zA-Z0-9]|$)/i.test(decodedPath)
}

export function extractJenkinsJobPathFromEvent(ev: Pick<ActivityEvent, 'id' | 'provider'>): string | null {
  if (ev.provider !== 'jenkins') return null
  const fullName = parseJenkinsFullNameFromEventId(ev.id)
  if (!fullName) return null
  return normalizeJenkinsJobPath(fullName)
}

export function isJenkinsContainerClass(cls: string | undefined): boolean {
  const lower = (cls ?? '').toLowerCase()
  return lower.includes('folder') || lower.includes('multibranch') || lower.includes('organizationfolder')
}

export function buildJenkinsJobMetaUrl(baseUrl: string, jobPath: string): string {
  const prefix = '/' + encodeJobSegments(jobPath)
  return `${baseUrl.replace(/\/+$/, '')}${prefix}/api/json?tree=${encodeURIComponent(BUILD_META_TREE)}`
}

export function buildJenkinsTriggerUrl(baseUrl: string, jobPath: string, hasParameters: boolean): string {
  const prefix = '/' + encodeJobSegments(jobPath)
  const action = hasParameters ? 'buildWithParameters' : 'build'
  return `${baseUrl.replace(/\/+$/, '')}${prefix}/${action}`
}

export function buildJenkinsQueueItemUrl(baseUrl: string, queueId: string): string | null {
  if (!/^\d+$/.test(queueId)) return null
  return `${baseUrl.replace(/\/+$/, '')}/queue/item/${queueId}/api/json`
}

export function parseJenkinsQueueIdFromLocation(location: string | null | undefined): string | null {
  if (!location || typeof location !== 'string') return null
  try {
    const pathname = new URL(location.trim(), 'https://placeholder.invalid').pathname
    const match = /\/queue\/item\/(\d+)\/?$/.exec(pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}

export function isSupportedJenkinsParamType(type: unknown): type is SupportedJenkinsParamType {
  return typeof type === 'string' && (SUPPORTED_JENKINS_PARAM_TYPES as readonly string[]).includes(type)
}

export function extractJenkinsParameters(
  properties: RawJenkinsJobMeta['property']
):
  | { ok: true; parameters: JenkinsBuildParameterDef[] }
  | {
      ok: false
      code: 'unsupported_parameter' | 'default_too_long' | 'empty_choices'
      message: string
      unsupportedName: string
      unsupportedType: string
    } {
  const out: JenkinsBuildParameterDef[] = []
  const seen = new Set<string>()
  for (const prop of properties ?? []) {
    if (!prop || !Array.isArray(prop.parameterDefinitions)) continue
    for (const def of prop.parameterDefinitions) {
      if (!def || typeof def !== 'object') continue
      const name = typeof def.name === 'string' ? def.name.trim() : ''
      const type = typeof def.type === 'string' ? def.type.trim() : 'Unknown'
      if (!name) continue
      if (!isSupportedJenkinsParamType(type)) {
        // Never inspect or return defaultParameterValue for unsupported types (e.g. password/credentials).
        const t = type || 'Unknown'
        return {
          ok: false,
          code: 'unsupported_parameter',
          unsupportedName: name,
          unsupportedType: t,
          message: `This job uses unsupported parameter "${name}" (${t}). Start it in Jenkins instead.`
        }
      }
      if (seen.has(name)) continue
      seen.add(name)
      const description = typeof def.description === 'string' ? def.description : ''
      if (type === 'BooleanParameterDefinition') {
        const rawVal = def.defaultParameterValue?.value
        const boolVal = rawVal === true || String(rawVal ?? '').toLowerCase() === 'true'
        out.push({ name, type, description, defaultValue: boolVal })
      } else if (type === 'ChoiceParameterDefinition') {
        const choices = Array.isArray(def.choices) ? def.choices.map((c) => String(c)) : []
        if (choices.length === 0) {
          return {
            ok: false,
            code: 'empty_choices',
            unsupportedName: name,
            unsupportedType: type,
            message: `Choice parameter "${name}" has no choices configured. Start this build in Jenkins instead.`
          }
        }
        const rawVal = def.defaultParameterValue?.value
        const rawStr = rawVal !== undefined && rawVal !== null ? String(rawVal) : ''
        const defaultValue = choices.includes(rawStr) ? rawStr : choices[0]
        out.push({ name, type, description, choices, defaultValue })
      } else {
        const rawVal = def.defaultParameterValue?.value
        const strVal = rawVal !== undefined && rawVal !== null ? String(rawVal) : ''
        if (strVal.length > JENKINS_BUILD_MAX_STRING_LENGTH) {
          return {
            ok: false,
            code: 'default_too_long',
            unsupportedName: name,
            unsupportedType: type,
            message: `Default value for parameter "${name}" exceeds the ${JENKINS_BUILD_MAX_STRING_LENGTH}-character limit. Start this build in Jenkins instead.`
          }
        }
        out.push({ name, type, description, defaultValue: strVal })
      }
    }
  }
  return { ok: true, parameters: out }
}

export function validateJenkinsBuildValues(
  definitions: readonly JenkinsBuildParameterDef[],
  rawValues: unknown
): { ok: true; encoded: URLSearchParams } | { ok: false; message: string } {
  if (rawValues === null || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    return { ok: false, message: 'Build parameters must be an object.' }
  }
  const values = rawValues as Record<string, unknown>
  const defByName = new Map(definitions.map((d) => [d.name, d]))
  for (const key of Object.keys(values)) {
    if (!defByName.has(key)) {
      return { ok: false, message: `Unknown build parameter "${key}".` }
    }
  }
  const encoded = new URLSearchParams()
  for (const def of definitions) {
    if (!Object.prototype.hasOwnProperty.call(values, def.name)) {
      return { ok: false, message: `Missing build parameter "${def.name}".` }
    }
    const val = values[def.name]
    if (def.type === 'BooleanParameterDefinition') {
      if (typeof val !== 'boolean') {
        return { ok: false, message: `Parameter "${def.name}" must be true or false.` }
      }
      encoded.append(def.name, val ? 'true' : 'false')
    } else if (def.type === 'ChoiceParameterDefinition') {
      const choices = def.choices ?? []
      if (typeof val !== 'string' || !choices.includes(val)) {
        return { ok: false, message: `Parameter "${def.name}" must be one of the allowed choices.` }
      }
      encoded.append(def.name, val)
    } else {
      if (typeof val !== 'string') {
        return { ok: false, message: `Parameter "${def.name}" must be text.` }
      }
      if (val.length > JENKINS_BUILD_MAX_STRING_LENGTH) {
        return {
          ok: false,
          message: `Parameter "${def.name}" exceeds the ${JENKINS_BUILD_MAX_STRING_LENGTH}-character limit.`
        }
      }
      encoded.append(def.name, val)
    }
  }
  return { ok: true, encoded }
}

export function markSelfStartedJenkinsEvents(
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[],
  entries: JenkinsSelfStartedEntry[] | undefined,
  now = Date.now()
): Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] {
  if (!entries || entries.length === 0) return events
  const active = entries.filter((e) => now - e.startedAt <= 60 * 60_000)
  if (active.length === 0) return events
  // Match ascending by buildNumber so a minBuildNumber-only entry locks onto the FIRST matching build only.
  const matchedIds = new Set<string>()
  const runningCandidates = events
    .filter((ev) => ev.provider === 'jenkins' && ev.kind === 'build' && ev.id.endsWith(':RUNNING') && typeof ev.buildNumber === 'number')
    .sort((a, b) => (a.buildNumber ?? 0) - (b.buildNumber ?? 0))
  for (const ev of runningCandidates) {
    const fullName = parseJenkinsFullNameFromEventId(ev.id)
    if (!fullName || typeof ev.buildNumber !== 'number') continue
    const exactEntry = active.find((entry) => entry.jobPath === fullName && entry.buildNumber === ev.buildNumber)
    if (exactEntry) {
      matchedIds.add(ev.id)
      continue
    }
    const pendingEntry = active.find(
      (entry) =>
        entry.jobPath === fullName &&
        entry.buildNumber === undefined &&
        entry.minBuildNumber !== undefined &&
        ev.buildNumber! >= entry.minBuildNumber
    )
    if (pendingEntry) {
      pendingEntry.buildNumber = ev.buildNumber
      delete pendingEntry.minBuildNumber
      matchedIds.add(ev.id)
    }
  }
  return events.map((ev) => (matchedIds.has(ev.id) ? { ...ev, selfAuthored: true } : ev))
}

export async function fetchJenkinsJobBuildForm(options: {
  settings: DeliverySettings
  token: string
  jobPath: string
  branch?: string
  fallbackUrl?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  maxFormBytes?: number
}): Promise<{
  form?: Omit<JenkinsBuildFormResult, 'ok' | 'canBuild' | 'formId' | 'mode'>
  refusal?: JenkinsBuildFormResult
  openInJenkinsUrl?: string
  lastBuildNumber?: number | null
}> {
  const urlCheck = validateServiceUrl(options.settings.jenkinsUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'Jenkins URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return {
      refusal: {
        ok: false,
        canBuild: false,
        mode: 'live',
        code: 'invalid_url',
        message: urlCheck.error ?? 'Jenkins URL is not valid.'
      }
    }
  }
  const extraSecrets = [options.token]
  const apiUrl = buildJenkinsJobMetaUrl(urlCheck.url, options.jobPath)
  const decodedJobPath = decodeJenkinsJobPath(options.jobPath)
  const shortName = shortJenkinsJobDisplayName(options.jobPath, options.branch)
  let meta: RawJenkinsJobMeta
  try {
    const res = await safeFetchText(apiUrl, {
      headers: buildJenkinsBasicHeaders(options.settings.jenkinsUsername, options.token),
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
    meta = JSON.parse(res.text) as RawJenkinsJobMeta
  } catch (err) {
    const status = err instanceof ProviderHttpError ? err.status : 0
    const openUrl = validateExternalLink(options.fallbackUrl)
    const msg =
      status === 401
        ? 'Jenkins rejected the credentials (HTTP 401). Check your username and API token.'
        : status === 403
          ? 'Jenkins denied reading this job (HTTP 403). Check Job/Read permission.'
          : status === 404
            ? 'Jenkins job was not found (HTTP 404).'
            : status === 429
              ? 'Jenkins rate-limited the request (HTTP 429). Wait a moment before trying again.'
              : redactSecrets(err instanceof Error ? err.message : String(err), extraSecrets)
    return {
      refusal: {
        ok: false,
        canBuild: false,
        mode: 'live',
        code: status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 429 ? 'rate_limited' : 'fetch_failed',
        message: msg,
        jobPath: options.jobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(openUrl ? { openInJenkinsUrl: openUrl } : {})
      }
    }
  }

  const openInJenkinsUrl = validateExternalLink(meta.url ?? options.fallbackUrl)
  if (isJenkinsContainerClass(meta._class)) {
    return {
      refusal: {
        ok: true,
        canBuild: false,
        mode: 'live',
        code: 'is_folder',
        message: 'Cannot start a build on a folder or multibranch project. Choose a specific job or branch.',
        jobPath: options.jobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
      }
    }
  }
  if (meta.buildable === false) {
    return {
      refusal: {
        ok: true,
        canBuild: false,
        mode: 'live',
        code: 'disabled',
        message: 'This Jenkins job is disabled or not buildable.',
        jobPath: options.jobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
      }
    }
  }

  const paramsRes = extractJenkinsParameters(meta.property)
  if (!paramsRes.ok) {
    return {
      refusal: {
        ok: true,
        canBuild: false,
        mode: 'live',
        code: paramsRes.code,
        message: paramsRes.message,
        jobPath: options.jobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
      }
    }
  }

  const isRunning = Boolean(meta.lastBuild?.building || meta.inQueue)
  const lastBuildNumber = typeof meta.lastBuild?.number === 'number' ? meta.lastBuild.number : null
  const form = {
    jobPath: options.jobPath,
    decodedJobPath,
    jobDisplayName: shortName,
    ...(options.branch ? { branch: options.branch } : {}),
    isRunning,
    isProduction: isProductionJenkinsPath(decodedJobPath),
    parameters: paramsRes.parameters,
    ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
  }
  const maxFormBytes = options.maxFormBytes ?? PANEL_RESULT_MAX_BYTES
  if (measureJsonBytes({ ok: true, canBuild: true, mode: 'live', formId: '00000000-0000-0000-0000-000000000000', ...form }) > maxFormBytes) {
    return {
      refusal: {
        ok: true,
        canBuild: false,
        mode: 'live',
        code: 'form_too_large',
        message: 'This job has too many parameters or descriptions to display safely here. Start it in Jenkins instead.',
        jobPath: options.jobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(options.branch ? { branch: options.branch } : {}),
        ...(openInJenkinsUrl ? { openInJenkinsUrl } : {})
      }
    }
  }
  return {
    openInJenkinsUrl,
    lastBuildNumber,
    form
  }
}

export async function triggerJenkinsBuild(options: {
  settings: DeliverySettings
  token: string
  jobPath: string
  encodedParams: URLSearchParams
  hasParameters: boolean
  openInJenkinsUrl?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  queueDeadlineMs?: number
  queuePollDelaysMs?: readonly number[]
  sleepImpl?: (ms: number) => Promise<void>
  nowImpl?: () => number
  onAccepted?: (info: { queueId?: string }) => Promise<void> | void
}): Promise<JenkinsBuildStartResult> {
  const urlCheck = validateServiceUrl(options.settings.jenkinsUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'Jenkins URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    return {
      ok: false,
      mode: 'live',
      code: 'invalid_url',
      message: urlCheck.error ?? 'Jenkins URL is not valid.',
      ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
    }
  }
  const extraSecrets = [options.token]
  const triggerUrl = buildJenkinsTriggerUrl(urlCheck.url, options.jobPath, options.hasParameters)
  const headers = buildJenkinsBasicHeaders(options.settings.jenkinsUsername, options.token, '*/*')
  if (options.hasParameters) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
  }

  let postRes: Awaited<ReturnType<typeof safeFetchText>>
  try {
    // Exactly ONE POST, never retried automatically.
    postRes = await safeFetchText(triggerUrl, {
      method: 'POST',
      headers,
      ...(options.hasParameters ? { body: options.encodedParams.toString() } : {}),
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 15_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })
  } catch (err) {
    const status = err instanceof ProviderHttpError ? err.status : 0
    if (status === 401) {
      return {
        ok: false,
        mode: 'live',
        code: 'unauthorized',
        message: 'Jenkins rejected the credentials (HTTP 401). Check your username and API token.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    if (status === 403) {
      return {
        ok: false,
        mode: 'live',
        code: 'forbidden',
        message: 'Jenkins denied starting this build (HTTP 403). Your API token needs Job/Build permission.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    if (status === 404) {
      return {
        ok: false,
        mode: 'live',
        code: 'not_found',
        message: 'Jenkins job was not found (HTTP 404). Check the job path and try again.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    if (status === 409) {
      return {
        ok: false,
        mode: 'live',
        code: 'conflict',
        message: 'Jenkins could not start the build right now (HTTP 409 conflict). Check Jenkins and try again.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    if (status === 429) {
      return {
        ok: false,
        mode: 'live',
        code: 'rate_limited',
        message: 'Jenkins rate-limited the request (HTTP 429). Wait a moment before trying again.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    if (status === 0 || (status >= 300 && status < 400) || status >= 500) {
      return {
        ok: false,
        mode: 'live',
        code: 'unconfirmed',
        message: 'Jenkins did not confirm the build. Check Jenkins before you try again.',
        ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
      }
    }
    return {
      ok: false,
      mode: 'live',
      code: 'failed',
      message: `Jenkins rejected the build request (HTTP ${status}).`,
      ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
    }
  }

  const queueId = parseJenkinsQueueIdFromLocation(postRes.headers.get('location'))
  if (options.onAccepted) {
    await options.onAccepted({ queueId: queueId ?? undefined })
  }
  if (!queueId) {
    return {
      ok: true,
      mode: 'live',
      status: 'queued',
      message: 'Build queued in Jenkins.',
      ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
    }
  }

  const queueUrl = buildJenkinsQueueItemUrl(urlCheck.url, queueId)
  const delays = options.queuePollDelaysMs ?? JENKINS_BUILD_QUEUE_POLL_DELAYS_MS
  const sleep = options.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const nowFn = options.nowImpl ?? Date.now
  const deadline = nowFn() + (options.queueDeadlineMs ?? JENKINS_BUILD_QUEUE_DEADLINE_MS)

  if (queueUrl) {
    for (let i = 0; i < delays.length; i += 1) {
      const remainingBeforeWait = deadline - nowFn()
      if (remainingBeforeWait <= 0) break
      const waitMs = Math.min(delays[i], remainingBeforeWait)
      if (waitMs > 0) await sleep(waitMs)
      const remainingForRead = deadline - nowFn()
      if (remainingForRead <= 0) break
      try {
        const qRes = await safeFetchText(queueUrl, {
          headers: buildJenkinsBasicHeaders(options.settings.jenkinsUsername, options.token),
          expectedOrigin: urlCheck.origin,
          timeoutMs: Math.min(options.timeoutMs ?? 8_000, 8_000, remainingForRead),
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const qItem = JSON.parse(qRes.text) as RawJenkinsQueueItem
        if (qItem.cancelled) {
          return {
            ok: false,
            mode: 'live',
            code: 'cancelled',
            queueId,
            message: `Queued build (item #${queueId}) was cancelled in Jenkins.`,
            ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
          }
        }
        const buildNum = qItem.executable?.number
        if (typeof buildNum === 'number' && Number.isInteger(buildNum) && buildNum > 0) {
          const buildUrl = validateExternalLink(qItem.executable?.url) ?? options.openInJenkinsUrl
          return {
            ok: true,
            mode: 'live',
            status: 'started',
            queueId,
            buildNumber: buildNum,
            message: `Build #${buildNum} started.`,
            ...(buildUrl ? { openInJenkinsUrl: buildUrl } : {})
          }
        }
      } catch {
        // Queue lookup failure must never turn a confirmed build start into a failure.
        break
      }
    }
  }

  return {
    ok: true,
    mode: 'live',
    status: 'queued',
    queueId,
    message: `Build queued (item #${queueId}).`,
    ...(options.openInJenkinsUrl ? { openInJenkinsUrl: options.openInJenkinsUrl } : {})
  }
}
