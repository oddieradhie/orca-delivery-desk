import type { UpdateAvailableInfo } from '../protocol'
import { safeFetchText } from '../providers/http'

export const UPDATE_CHECK_STORAGE_KEY = 'deliveryDesk.updateCheck.v1'
export const UPDATE_CHECK_URL = 'https://api.github.com/repos/oddieradhie/orca-delivery-desk/releases/latest'
export const UPDATE_CHECK_ORIGIN = 'https://api.github.com'
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_CHECK_TIMEOUT_MS = 5_000
export const UPDATE_CHECK_MAX_BYTES = 64 * 1024
export const UPDATE_CHECK_USER_AGENT = 'delivery-desk'
export const UPDATE_CHECK_RELEASE_BASE = 'https://github.com/oddieradhie/orca-delivery-desk/releases/tag/v'

const PLAIN_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const PLAIN_VER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export interface StoredUpdateCheck {
  lastCheckAt: number | null
  latestVersion: string | null
}

export function createEmptyUpdateCheck(): StoredUpdateCheck {
  return { lastCheckAt: null, latestVersion: null }
}

/** Accept only plain vX.Y.Z tags with non-negative integers and no leading zeros/suffixes. */
export function parsePlainReleaseTag(tag: unknown): string | null {
  if (typeof tag !== 'string') return null
  const m = PLAIN_TAG_RE.exec(tag)
  if (!m) return null
  return `${m[1]}.${m[2]}.${m[3]}`
}

/** Numeric comparison of plain X.Y.Z versions (e.g. 0.3.10 > 0.3.9). */
export function compareVersions(a: string, b: string): number {
  const ma = PLAIN_VER_RE.exec(a)
  const mb = PLAIN_VER_RE.exec(b)
  if (!ma || !mb) return 0
  for (let i = 1; i <= 3; i += 1) {
    const na = Number(ma[i])
    const nb = Number(mb[i])
    if (na !== nb) return na > nb ? 1 : -1
  }
  return 0
}

export function normalizeStoredUpdateCheck(raw: unknown): StoredUpdateCheck {
  if (!raw || typeof raw !== 'object') return createEmptyUpdateCheck()
  const obj = raw as Record<string, unknown>
  const lastCheckAt =
    typeof obj.lastCheckAt === 'number' && Number.isFinite(obj.lastCheckAt) && obj.lastCheckAt > 0
      ? obj.lastCheckAt
      : null
  const latestVersion =
    typeof obj.latestVersion === 'string' && PLAIN_VER_RE.test(obj.latestVersion)
      ? obj.latestVersion
      : null
  return { lastCheckAt, latestVersion }
}

export function shouldRunUpdateCheck(stored: StoredUpdateCheck, now = Date.now()): boolean {
  if (stored.lastCheckAt === null) return true
  return now - stored.lastCheckAt >= UPDATE_CHECK_INTERVAL_MS
}

export function buildUpdateAvailable(
  stored: StoredUpdateCheck,
  currentVersion: string
): UpdateAvailableInfo | null {
  if (!stored.latestVersion) return null
  if (!PLAIN_VER_RE.test(stored.latestVersion) || !PLAIN_VER_RE.test(currentVersion)) return null
  if (compareVersions(stored.latestVersion, currentVersion) <= 0) return null
  return {
    version: stored.latestVersion,
    tag: `v${stored.latestVersion}`,
    url: `${UPDATE_CHECK_RELEASE_BASE}${stored.latestVersion}`
  }
}

export type LatestReleaseResult =
  | { ok: true; latestVersion: string }
  | { ok: false }

/**
 * Checks the latest public GitHub release with no credentials, user data, or project data.
 * Never throws: any network, HTTP, size, JSON, draft, prerelease, or tag error returns { ok: false }.
 */
export async function checkLatestRelease(options?: {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<LatestReleaseResult> {
  try {
    const res = await safeFetchText(UPDATE_CHECK_URL, {
      method: 'GET',
      expectedOrigin: UPDATE_CHECK_ORIGIN,
      timeoutMs: options?.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS,
      maxBytes: UPDATE_CHECK_MAX_BYTES,
      readMode: 'head',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': UPDATE_CHECK_USER_AGENT
      },
      fetchImpl: options?.fetchImpl,
      signal: options?.signal
    })
    if (!res.text || res.truncated) return { ok: false }
    const parsed = JSON.parse(res.text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false }
    const obj = parsed as Record<string, unknown>
    if (obj.draft === true || obj.prerelease === true) return { ok: false }
    const latestVersion = parsePlainReleaseTag(obj.tag_name)
    if (!latestVersion) return { ok: false }
    return { ok: true, latestVersion }
  } catch {
    return { ok: false }
  }
}
