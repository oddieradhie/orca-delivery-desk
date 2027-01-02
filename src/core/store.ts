import { mapTicketBucket } from './ticketStatus'
import { canonicalTicketKey } from './keys'
import { PROVIDER_IDS } from '../protocol'
import type {
  ActivityEvent,
  AppSnapshot,
  OrcaBotChatSummary,
  OrcaDestinations,
  ProviderHealth,
  ProviderId,
  TicketOrcaLink,
  TicketRecord
} from '../protocol'

export const LIVE_STORAGE_KEY = 'deliveryDesk.live.v1'
export const DEMO_STORAGE_KEY = 'deliveryDesk.demo.v1'

// Host caps: storage value 256 KiB (UTF-8 JSON), panel post 256 KiB, panel result 1 MiB / 10k objects.
// Keep conservative headroom so the host never drops a message because of envelope/clone overhead.
export const STORAGE_MAX_BYTES = 220 * 1024
export const PANEL_POST_MAX_BYTES = 220 * 1024
export const PANEL_RESULT_MAX_BYTES = 900 * 1024
export const PANEL_MAX_OBJECTS = 8_500

export const MAX_SEEN_PER_PROVIDER = 500
export const MAX_SEEN_UP_TO_PER_PROVIDER = 1000
// Up to 500 discovered GitHub repositories × 3 features (issues, pulls, actions).
export const MAX_BASELINE_SCOPES = 1500
const MAX_EVENTS = 200
const MAX_TICKETS = 300
const MAX_LINKS_PER_TICKET = 20

export function capBaselineScopes(scopes: Iterable<string>, max = MAX_BASELINE_SCOPES): string[] {
  const unique = Array.from(new Set(scopes))
  if (unique.length <= max) return unique
  const keptNonDetail: string[] = []
  const detail: string[] = []
  for (const s of unique) {
    if (s.startsWith('kerjan:detail:')) detail.push(s)
    else keptNonDetail.push(s)
  }
  if (keptNonDetail.length >= max) {
    return keptNonDetail.slice(-max)
  }
  const detailBudget = max - keptNonDetail.length
  return [...keptNonDetail, ...detail.slice(-detailBudget)]
}

export function seenBucketKey(ev: { ticketKey: string | null; repo?: string }): string {
  if (ev.ticketKey) return canonicalTicketKey(ev.ticketKey)
  if (ev.repo) return `repo:${ev.repo.toLowerCase()}`
  return ''
}

export function isBeforeSeenUpTo(
  ev: { ticketKey: string | null; repo?: string; timestamp: number },
  map: Readonly<Record<string, number>> | undefined
): boolean {
  if (!map || !Number.isFinite(ev.timestamp) || ev.timestamp <= 0) return false
  const cutoff = map[seenBucketKey(ev)]
  return typeof cutoff === 'number' && Number.isFinite(cutoff) && cutoff > 0 && ev.timestamp < cutoff
}

function isDoneTicket(t: TicketRecord): boolean {
  const b = t.statusBucket ?? mapTicketBucket({ key: t.key, provider: t.provider, state: t.state, statusCategory: t.statusCategory })
  return b === 'done'
}

// Keep all open tickets first, then newest done tickets, so storage trims done/oldest before open.
function prioritizeTicketsForStorage(raw: readonly TicketRecord[], maxCount = MAX_TICKETS): { kept: TicketRecord[]; droppedOpen: number } {
  const sorted = raw.slice().sort((a, b) => {
    const aDone = isDoneTicket(a) ? 1 : 0
    const bDone = isDoneTicket(b) ? 1 : 0
    if (aDone !== bDone) return aDone - bDone
    return (b.updatedAt || 0) - (a.updatedAt || 0)
  })
  const kept = sorted.slice(0, maxCount)
  const droppedOpen = sorted.slice(maxCount).filter((t) => !isDoneTicket(t)).length
  return { kept, droppedOpen }
}

// Re-keys links to their canonical ticket key. Mis-cased entries merge into the canonical list
// (de-duplicated by link id) instead of being dropped, and each link's own ticketKey is corrected.
export function canonicalLinkMap(src: Record<string, TicketOrcaLink[]>): Record<string, TicketOrcaLink[]> {
  const out: Record<string, TicketOrcaLink[]> = {}
  for (const [rawKey, list] of Object.entries(src)) {
    const key = canonicalTicketKey(rawKey)
    const byId = new Map<string, TicketOrcaLink>()
    for (const link of [...(out[key] ?? []), ...list]) byId.set(link.id, { ...link, ticketKey: key })
    out[key] = Array.from(byId.values()).slice(-MAX_LINKS_PER_TICKET)
  }
  return out
}
const ENCODER = new TextEncoder()

export interface PersistedModeState {
  version: 1
  /** Synthetic demo dataset version (absent = 0.2.0 data). Live state never sets it. */
  datasetVersion?: number
  paused: boolean
  lastPollAt: number | null
  demoSeq: number
  followedKeys: string[]
  seenIds: Record<ProviderId, string[]>
  seenUpTo?: Partial<Record<ProviderId, Record<string, number>>>
  unreadIds: string[]
  baselineDone: ProviderId[]
  baselineScopes?: string[]
  selfStartedJenkinsBuilds?: Array<{
    jobPath: string
    buildNumber?: number
    minBuildNumber?: number
    startedAt: number
  }>
  providerHealth: Record<ProviderId, ProviderHealth>
  events: ActivityEvent[]
  tickets: TicketRecord[]
  links: Record<string, TicketOrcaLink[]>
  secretBindings?: Partial<Record<ProviderId, string>>
  pendingLegacyBindings?: Partial<Record<ProviderId, string>>
  secretKnown?: ProviderId[]
}

export function measureJsonBytes(value: unknown): number {
  const serialized = JSON.stringify(value)
  return serialized === undefined ? 0 : ENCODER.encode(serialized).byteLength
}

// Convert any value into a strict JSON value (matching Zod z.json()):
// - omits object properties whose value is undefined, function, or symbol
// - turns undefined, non-finite numbers, invalid Dates, non-plain objects, and cycles into null
// - converts valid Dates to ISO strings
export function toJsonSafe<T>(value: T): T {
  const convert = (cur: unknown, seen: WeakSet<object>): unknown => {
    if (cur === null || cur === undefined) return null
    const t = typeof cur
    if (t === 'boolean' || t === 'string') return cur
    if (t === 'number') return Number.isFinite(cur) ? cur : null
    if (t !== 'object') return null
    if (cur instanceof Date) return Number.isNaN(cur.getTime()) ? null : cur.toISOString()
    if (seen.has(cur as object)) return null
    seen.add(cur as object)
    try {
      if (Array.isArray(cur)) {
        const out = new Array(cur.length)
        for (let i = 0; i < cur.length; i += 1) {
          out[i] = convert(cur[i], seen)
        }
        return out
      }
      const proto = Object.getPrototypeOf(cur)
      if (proto !== Object.prototype && proto !== null) {
        return null
      }
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
        out[k] = convert(v, seen)
      }
      return out
    } finally {
      seen.delete(cur as object)
    }
  }
  return convert(value, new WeakSet<object>()) as T
}

export function countJsonObjects(value: unknown, maxObjects = Number.MAX_SAFE_INTEGER): number {
  let count = 0
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (cur && typeof cur === 'object') {
      count += 1
      if (count > maxObjects) return count
      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i++) stack.push(cur[i])
      } else {
        for (const v of Object.values(cur as Record<string, unknown>)) stack.push(v)
      }
    }
  }
  return count
}

// Mirrors Orca's structured-clone message meter: tracks UTF-8 string/key bytes plus per-value,
// per-key and per-array-entry overhead, so budget checks include clone overhead, not only JSON text.
export function measureStructuredCloneBytes(value: unknown, stopAfter = Number.MAX_SAFE_INTEGER): number {
  const seen = new WeakSet<object>()
  let total = 0
  let nodes = 0
  const add = (bytes: number) => {
    total = Math.min(stopAfter + 1, total + bytes)
  }
  const visit = (cur: unknown, depth: number): void => {
    if (total > stopAfter) return
    if (cur === null || cur === undefined || typeof cur === 'boolean') {
      add(1)
      return
    }
    if (typeof cur === 'number') {
      add(8)
      return
    }
    if (typeof cur === 'bigint' || typeof cur === 'string') {
      const text = typeof cur === 'string' ? cur : cur.toString()
      add(text.length > stopAfter - total ? stopAfter - total + 1 : ENCODER.encode(text).byteLength)
      return
    }
    if (typeof cur !== 'object') {
      total = stopAfter + 1
      return
    }
    const obj = cur as object
    if (seen.has(obj)) {
      add(8)
      return
    }
    seen.add(obj)
    nodes += 1
    if (nodes > 10_000 || depth > 100) {
      total = stopAfter + 1
      return
    }
    if (obj instanceof Date) {
      add(8)
      return
    }
    if (obj instanceof ArrayBuffer) {
      add(obj.byteLength)
      return
    }
    if (ArrayBuffer.isView(obj)) {
      add(16)
      add(obj.byteLength)
      return
    }
    if (Array.isArray(obj)) {
      add(8)
      for (const entry of obj) {
        add(4)
        visit(entry, depth + 1)
        if (total > stopAfter) return
      }
      return
    }
    for (const key of Object.keys(obj as Record<string, unknown>)) {
      add(4)
      add(ENCODER.encode(key).byteLength)
      visit((obj as Record<string, unknown>)[key], depth + 1)
      if (total > stopAfter) return
    }
  }
  visit(value, 0)
  return total
}

export function measurePanelPostBytes(eventName: string, payload: unknown, maxBytes = PANEL_POST_MAX_BYTES): number {
  return measureStructuredCloneBytes({ event: eventName, payload }, maxBytes)
}

export function createDefaultHealth(provider: ProviderId): ProviderHealth {
  return {
    provider,
    state: 'unconfigured',
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextRetryAt: null,
    consecutiveErrors: 0,
    lastError: null,
    baselineDone: false,
    itemCount: 0
  }
}

function providerRecord<T>(make: (provider: ProviderId) => T): Record<ProviderId, T> {
  const out = {} as Record<ProviderId, T>
  for (const p of PROVIDER_IDS) out[p] = make(p)
  return out
}

export function createEmptyModeState(): PersistedModeState {
  return {
    version: 1,
    paused: false,
    lastPollAt: null,
    demoSeq: 0,
    followedKeys: [],
    seenIds: providerRecord((): string[] => []),
    unreadIds: [],
    baselineDone: [],
    providerHealth: providerRecord((p) => createDefaultHealth(p)),
    events: [],
    tickets: [],
    links: {}
  }
}

export function normalizeLoadedState(raw: unknown): PersistedModeState {
  const empty = createEmptyModeState()
  if (!raw || typeof raw !== 'object') return empty
  const obj = raw as Partial<PersistedModeState>

  const seenIds = providerRecord((): string[] => [])
  const providerHealth = providerRecord((p) => createDefaultHealth(p))

  for (const p of PROVIDER_IDS) {
    const arr = obj.seenIds?.[p]
    if (Array.isArray(arr)) {
      seenIds[p] = arr.filter((x): x is string => typeof x === 'string').slice(-MAX_SEEN_PER_PROVIDER)
    }
    const h = obj.providerHealth?.[p]
    if (h && typeof h === 'object') {
      providerHealth[p] = {
        ...createDefaultHealth(p),
        ...h,
        provider: p,
        lastError: typeof h.lastError === 'string' ? h.lastError.slice(0, 260) : null
      }
    }
  }

  const events = Array.isArray(obj.events) ? obj.events.slice(0, MAX_EVENTS) : []
  const tickets = Array.isArray(obj.tickets) ? prioritizeTicketsForStorage(obj.tickets, MAX_TICKETS).kept : []
  const followedKeys = Array.isArray(obj.followedKeys)
    ? Array.from(new Set(obj.followedKeys.filter((x): x is string => typeof x === 'string').map(canonicalTicketKey)))
    : []
  const unreadIds = Array.isArray(obj.unreadIds)
    ? Array.from(new Set(obj.unreadIds.filter((x): x is string => typeof x === 'string'))).slice(-MAX_EVENTS)
    : []
  const baselineDone = Array.isArray(obj.baselineDone)
    ? obj.baselineDone.filter((x): x is ProviderId => (PROVIDER_IDS as readonly string[]).includes(x))
    : []
  const baselineScopes = Array.isArray(obj.baselineScopes)
    ? capBaselineScopes(obj.baselineScopes.filter((x): x is string => typeof x === 'string' && x.length > 0))
    : undefined
  const selfStartedJenkinsBuilds = Array.isArray(obj.selfStartedJenkinsBuilds)
    ? obj.selfStartedJenkinsBuilds
        .filter(
          (e) =>
            e &&
            typeof e.jobPath === 'string' &&
            e.jobPath.length > 0 &&
            typeof e.startedAt === 'number' &&
            Number.isFinite(e.startedAt) &&
            Date.now() - e.startedAt <= 60 * 60_000
        )
        .slice(-50)
        .map((e) => ({
          jobPath: clip(e.jobPath, 240),
          ...(typeof e.buildNumber === 'number' && Number.isInteger(e.buildNumber) ? { buildNumber: e.buildNumber } : {}),
          ...(typeof e.minBuildNumber === 'number' && Number.isInteger(e.minBuildNumber) ? { minBuildNumber: e.minBuildNumber } : {}),
          startedAt: e.startedAt
        }))
    : undefined

  const rawLinks: Record<string, TicketOrcaLink[]> = {}
  if (obj.links && typeof obj.links === 'object') {
    for (const [key, list] of Object.entries(obj.links)) {
      if (Array.isArray(list)) {
        rawLinks[key] = list.filter((l): l is TicketOrcaLink => Boolean(l) && typeof l.id === 'string')
      }
    }
  }
  const links = canonicalLinkMap(rawLinks)

  const hasSecretBindings = Boolean(obj.secretBindings && typeof obj.secretBindings === 'object')
  const secretBindings: Partial<Record<ProviderId, string>> | undefined = hasSecretBindings ? {} : undefined
  if (secretBindings && obj.secretBindings && typeof obj.secretBindings === 'object') {
    for (const p of PROVIDER_IDS) {
      const val = (obj.secretBindings as Record<string, unknown>)[p]
      if (typeof val === 'string' && val.trim()) {
        secretBindings[p] = val.trim().slice(0, 300)
      }
    }
  }

  const pendingLegacyBindings: Partial<Record<ProviderId, string>> = {}
  if (obj.pendingLegacyBindings && typeof obj.pendingLegacyBindings === 'object') {
    for (const p of PROVIDER_IDS) {
      const val = (obj.pendingLegacyBindings as Record<string, unknown>)[p]
      if (typeof val === 'string' && val.trim()) {
        pendingLegacyBindings[p] = val.trim().slice(0, 300)
      }
    }
  }

  const secretKnown = Array.isArray(obj.secretKnown)
    ? Array.from(new Set(obj.secretKnown.filter((x): x is ProviderId => (PROVIDER_IDS as readonly string[]).includes(x))))
    : undefined

  let seenUpTo: Partial<Record<ProviderId, Record<string, number>>> | undefined
  if (obj.seenUpTo && typeof obj.seenUpTo === 'object') {
    const out: Partial<Record<ProviderId, Record<string, number>>> = {}
    for (const p of PROVIDER_IDS) {
      const rawMap = (obj.seenUpTo as Record<string, unknown>)[p]
      if (!rawMap || typeof rawMap !== 'object') continue
      const entries: Array<[string, number]> = []
      for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          entries.push([k.slice(0, 160), v])
        }
      }
      if (entries.length > 0) {
        entries.sort((a, b) => b[1] - a[1])
        out[p] = Object.fromEntries(entries.slice(0, MAX_SEEN_UP_TO_PER_PROVIDER))
      }
    }
    if (Object.keys(out).length > 0) seenUpTo = out
  }

  return {
    version: 1,
    ...(typeof obj.datasetVersion === 'number' ? { datasetVersion: obj.datasetVersion } : {}),
    paused: Boolean(obj.paused),
    lastPollAt: typeof obj.lastPollAt === 'number' ? obj.lastPollAt : null,
    demoSeq: typeof obj.demoSeq === 'number' && Number.isFinite(obj.demoSeq) && obj.demoSeq >= 0 ? Math.floor(obj.demoSeq) : 0,
    followedKeys,
    seenIds,
    ...(seenUpTo !== undefined ? { seenUpTo } : {}),
    unreadIds,
    baselineDone,
    ...(baselineScopes !== undefined ? { baselineScopes } : {}),
    providerHealth,
    events,
    tickets,
    links,
    ...(selfStartedJenkinsBuilds && selfStartedJenkinsBuilds.length > 0 ? { selfStartedJenkinsBuilds } : {}),
    ...(secretBindings !== undefined ? { secretBindings } : {}),
    ...(Object.keys(pendingLegacyBindings).length > 0 ? { pendingLegacyBindings } : {}),
    ...(secretKnown !== undefined ? { secretKnown } : {})
  }
}

function clip(text: unknown, max: number): string {
  return String(text ?? '').slice(0, max)
}

function capEvent(event: ActivityEvent, bodyMax: number, logMax: number, small = false): ActivityEvent {
  return {
    ...event,
    id: clip(event.id, 300),
    ticketKey: event.ticketKey ? clip(event.ticketKey, 80) : null,
    title: clip(event.title, small ? 120 : 180),
    author: clip(event.author, small ? 80 : 120),
    subtitle: clip(event.subtitle, small ? 120 : 200),
    body: clip(event.body, bodyMax),
    logSnippet: logMax > 0 && event.logSnippet ? clip(event.logSnippet, logMax) : undefined,
    url: event.url ? clip(event.url, 300) : undefined,
    repo: event.repo ? clip(event.repo, 200) : undefined,
    sha: event.sha ? clip(event.sha, 80) : undefined,
    extraShas: event.extraShas?.length ? event.extraShas.slice(0, 4).map((s) => clip(s, 80)) : undefined,
    branch: event.branch ? clip(event.branch, 160) : undefined,
    sourceBranch: event.sourceBranch ? clip(event.sourceBranch, 160) : undefined,
    stateLabel: event.stateLabel ? clip(event.stateLabel, 80) : undefined,
    correlation: {
      ...event.correlation,
      reason: clip(event.correlation?.reason, small ? 160 : 300),
      candidateTicketKeys: event.correlation?.candidateTicketKeys?.slice(0, 20).map((k) => clip(k, 80)),
      matchedBy: event.correlation?.matchedBy?.slice(0, 3)
    }
  }
}

function capTicket(ticket: TicketRecord, small = false): TicketRecord {
  return {
    ...ticket,
    key: clip(ticket.key, 80),
    title: clip(ticket.title, small ? 140 : 220),
    state: clip(ticket.state, 80),
    repo: clip(ticket.repo, 200),
    url: ticket.url ? clip(ticket.url, 300) : undefined,
    correlation: {
      ...ticket.correlation,
      reason: clip(ticket.correlation?.reason, small ? 160 : 300),
      candidateTicketKeys: ticket.correlation?.candidateTicketKeys?.slice(0, 20).map((k) => clip(k, 80)),
      matchedBy: ticket.correlation?.matchedBy?.slice(0, 3)
    },
    mr: ticket.mr
      ? {
          ...ticket.mr,
          repo: clip(ticket.mr.repo, 200),
          ...(ticket.mr.sourceBranch ? { sourceBranch: clip(ticket.mr.sourceBranch, 160) } : {}),
          targetBranch: clip(ticket.mr.targetBranch, 160),
          reviewLabel: clip(ticket.mr.reviewLabel, 80),
          sha: ticket.mr.sha ? clip(ticket.mr.sha, 80) : undefined,
          extraShas: ticket.mr.extraShas?.length ? ticket.mr.extraShas.slice(0, 4).map((s) => clip(s, 80)) : undefined,
          url: ticket.mr.url ? clip(ticket.mr.url, 300) : undefined
        }
      : undefined,
    build: ticket.build
      ? {
          ...ticket.build,
          jobName: clip(ticket.build.jobName, 200),
          branch: ticket.build.branch ? clip(ticket.build.branch, 160) : undefined,
          resultLabel: clip(ticket.build.resultLabel, 80),
          sha: ticket.build.sha ? clip(ticket.build.sha, 80) : undefined,
          url: ticket.build.url ? clip(ticket.build.url, 300) : undefined
        }
      : undefined
  }
}

function capLink(link: TicketOrcaLink, small = false): TicketOrcaLink {
  return {
    ...link,
    id: clip(link.id, 120),
    ticketKey: clip(link.ticketKey, 80),
    targetId: clip(link.targetId, 160),
    targetName: clip(link.targetName, small ? 100 : 160),
    chatId: link.chatId ? clip(link.chatId, 200) : undefined,
    chatTitle: link.chatTitle ? clip(link.chatTitle, 180) : undefined,
    messageId: link.messageId ? clip(link.messageId, 160) : undefined,
    recipients: link.recipients?.slice(0, small ? 5 : 20).map((r) => clip(r, small ? 80 : 200)),
    workspaceId: link.workspaceId ? clip(link.workspaceId, 160) : undefined,
    workspaceName: link.workspaceName ? clip(link.workspaceName, 180) : undefined,
    workspaceHost: link.workspaceHost ? clip(link.workspaceHost, 160) : undefined,
    workspacePath: link.workspacePath ? clip(link.workspacePath, 300) : undefined,
    workspaceBranch: link.workspaceBranch ? clip(link.workspaceBranch, 160) : null
  }
}

export function trimForPersistence(state: PersistedModeState, maxBytes = STORAGE_MAX_BYTES): PersistedModeState {
  const seenIds = providerRecord((p): string[] =>
    Array.from(new Set((state.seenIds[p] ?? []).map((x) => clip(x, 300)))).slice(-MAX_SEEN_PER_PROVIDER)
  )
  let seenUpTo: Partial<Record<ProviderId, Record<string, number>>> | undefined
  if (state.seenUpTo && typeof state.seenUpTo === 'object') {
    const out: Partial<Record<ProviderId, Record<string, number>>> = {}
    for (const p of PROVIDER_IDS) {
      const m = state.seenUpTo[p]
      if (!m || typeof m !== 'object') continue
      const entries = Object.entries(m)
        .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0)
        .map(([k, v]): [string, number] => [clip(k, 160), v])
      if (entries.length > 0) {
        entries.sort((a, b) => b[1] - a[1])
        out[p] = Object.fromEntries(entries.slice(0, MAX_SEEN_UP_TO_PER_PROVIDER))
      }
    }
    if (Object.keys(out).length > 0) seenUpTo = out
  }
  let followedKeys = Array.from(new Set(state.followedKeys.map((k) => canonicalTicketKey(clip(k, 80))))).slice(0, 200)
  let baselineScopes: string[] | undefined = Array.isArray(state.baselineScopes)
    ? capBaselineScopes(state.baselineScopes.filter((x): x is string => typeof x === 'string' && x.length > 0))
    : undefined
  const selfStartedJenkinsBuilds = Array.isArray(state.selfStartedJenkinsBuilds)
    ? state.selfStartedJenkinsBuilds
        .filter(
          (e) =>
            e &&
            typeof e.jobPath === 'string' &&
            e.jobPath.length > 0 &&
            typeof e.startedAt === 'number' &&
            Number.isFinite(e.startedAt) &&
            Date.now() - e.startedAt <= 60 * 60_000
        )
        .slice(-50)
        .map((e) => ({
          jobPath: clip(e.jobPath, 240),
          ...(typeof e.buildNumber === 'number' && Number.isInteger(e.buildNumber) ? { buildNumber: e.buildNumber } : {}),
          ...(typeof e.minBuildNumber === 'number' && Number.isInteger(e.minBuildNumber) ? { minBuildNumber: e.minBuildNumber } : {}),
          startedAt: e.startedAt
        }))
    : undefined
  const providerHealth = providerRecord(
    (p): ProviderHealth => ({
      ...state.providerHealth[p],
      lastError: state.providerHealth[p].lastError ? clip(state.providerHealth[p].lastError!, 260) : null
    })
  )
  let events: ActivityEvent[] = state.events.slice(0, MAX_EVENTS).map((e) => capEvent(e, 1200, 1600))
  const prioritized = prioritizeTicketsForStorage(state.tickets, MAX_TICKETS)
  let tickets: TicketRecord[] = prioritized.kept.map((t) => capTicket(t))
  let droppedOpenNotice = prioritized.droppedOpen > 0 ? prioritized.droppedOpen : 0
  if (droppedOpenNotice > 0) {
    providerHealth.kerjan.notice = providerHealth.kerjan.notice || `Stored ticket limit reached; ${droppedOpenNotice} open ticket(s) were trimmed.`
  }
  const links: Record<string, TicketOrcaLink[]> = {}
  for (const [k, v] of Object.entries(canonicalLinkMap(state.links))) {
    if (v.length > 0) links[k] = v.slice(-MAX_LINKS_PER_TICKET).map((l) => capLink(l))
  }

  const build = (): PersistedModeState => ({
    version: 1,
    ...(state.datasetVersion !== undefined ? { datasetVersion: state.datasetVersion } : {}),
    paused: state.paused,
    lastPollAt: state.lastPollAt,
    demoSeq: state.demoSeq,
    followedKeys,
    seenIds,
    ...(seenUpTo !== undefined ? { seenUpTo } : {}),
    unreadIds: events.filter((e) => e.unread).map((e) => e.id).slice(0, MAX_EVENTS),
    baselineDone: Array.from(new Set(state.baselineDone)),
    ...(baselineScopes !== undefined ? { baselineScopes } : {}),
    ...(selfStartedJenkinsBuilds && selfStartedJenkinsBuilds.length > 0 ? { selfStartedJenkinsBuilds } : {}),
    providerHealth,
    events,
    tickets,
    links,
    ...(state.secretBindings !== undefined
      ? { secretBindings: { ...state.secretBindings } }
      : {}),
    ...(state.pendingLegacyBindings && Object.keys(state.pendingLegacyBindings).length > 0
      ? { pendingLegacyBindings: { ...state.pendingLegacyBindings } }
      : {}),
    ...(state.secretKnown !== undefined
      ? { secretKnown: Array.from(new Set(state.secretKnown)) }
      : {})
  })
  const fits = (candidate: PersistedModeState) => measureJsonBytes(candidate) <= maxBytes
  let candidate = build()
  if (fits(candidate)) return candidate

  // Shrink long strings first while preserving metadata and ordering.
  events = events.map((e) => capEvent(e, 280, 320, true))
  tickets = tickets.map((t) => capTicket(t, true))
  for (const key of Object.keys(links)) {
    links[key] = links[key].map((l) => capLink(l, true))
  }
  candidate = build()
  if (fits(candidate)) return candidate

  // Trim links before dropping events/tickets so byte checks stay cheap.
  for (const key of Object.keys(links)) {
    if (links[key].length > 5) links[key] = links[key].slice(-5).map((l) => capLink(l, true))
  }
  candidate = build()
  if (fits(candidate)) return candidate

  // Drop log snippets and shrink bodies.
  events = events.map((e) => capEvent(e, 160, 0, true))
  candidate = build()
  if (fits(candidate)) return candidate

  // Drop oldest events (newest-first list preserved), then oldest tickets.
  while (events.length > 0 && !fits(candidate)) {
    events = events.slice(0, Math.max(0, Math.floor(events.length * 0.7)))
    candidate = build()
  }
  while (tickets.length > 0 && !fits(candidate)) {
    const prevLen = tickets.length
    const nextLen = Math.max(0, Math.floor(tickets.length * 0.7))
    const dropped = tickets.slice(nextLen)
    tickets = tickets.slice(0, nextLen)
    const droppedOpenNow = dropped.filter((t) => !isDoneTicket(t)).length
    if (droppedOpenNow > 0 && prevLen > nextLen) {
      droppedOpenNotice += droppedOpenNow
      providerHealth.kerjan.notice = `Stored ticket limit reached; ${droppedOpenNotice} open ticket(s) were trimmed.`
    }
    candidate = build()
  }

  // Trim links map only as needed.
  while (Object.keys(links).length > 0 && !fits(candidate)) {
    const keys = Object.keys(links)
    const drop = Math.max(1, Math.ceil(keys.length * 0.3))
    for (const key of keys.slice(0, drop)) delete links[key]
    candidate = build()
  }
  for (const key of Object.keys(links)) {
    if (links[key].length > 1) links[key] = links[key].slice(-1)
  }
  candidate = build()

  // Last resorts for dedupe bookkeeping.
  while (
    !fits(candidate) &&
    (followedKeys.length > 0 || (baselineScopes !== undefined && baselineScopes.length > 0) || Object.values(seenIds).some((a) => a.length > 0))
  ) {
    if (followedKeys.length > 0) followedKeys = followedKeys.slice(0, Math.floor(followedKeys.length * 0.7))
    if (baselineScopes !== undefined && baselineScopes.length > 0) {
      baselineScopes = baselineScopes.slice(baselineScopes.length - Math.floor(baselineScopes.length * 0.7))
    }
    for (const p of PROVIDER_IDS) {
      if (seenIds[p].length > 0) {
        seenIds[p] = seenIds[p].slice(seenIds[p].length - Math.floor(seenIds[p].length * 0.7))
      }
    }
    candidate = build()
  }
  if (!fits(candidate)) {
    // Guaranteed-small fallback: keep only core flags/health and demo sequence.
    events = []
    tickets = []
    for (const key of Object.keys(links)) delete links[key]
    followedKeys = []
    if (baselineScopes !== undefined) baselineScopes = []
    for (const p of PROVIDER_IDS) seenIds[p] = []
    seenUpTo = undefined
    candidate = build()
  }
  return candidate
}

export function boundSnapshotForResult(
  snapshot: AppSnapshot,
  maxBytes = PANEL_RESULT_MAX_BYTES,
  maxObjects = PANEL_MAX_OBJECTS
): AppSnapshot {
  const fits = (s: AppSnapshot) =>
    measureStructuredCloneBytes(s, maxBytes) <= maxBytes && countJsonObjects(s, maxObjects) <= maxObjects

  let out: AppSnapshot = { ...snapshot }
  if (fits(out)) return out

  const markTruncated = (next: AppSnapshot): AppSnapshot => ({
    ...next,
    truncated: true,
    truncatedNotice: next.truncatedNotice || 'Some data was truncated to fit the Orca response size limit.'
  })

  let events = out.events.map((e) => capEvent(e, 800, 800))
  let tickets = out.tickets.map((t) => capTicket(t))
  let recentNotifications = out.recentNotifications.slice(0, 5).map((e) => capEvent(e, 240, 0, true))
  let links: Record<string, TicketOrcaLink[]> = {}
  for (const [key, list] of Object.entries(canonicalLinkMap(out.links))) {
    links[clip(key, 80)] = list.map((l) => capLink(l))
  }
  out = markTruncated({ ...out, events, tickets, recentNotifications, links })
  if (fits(out)) return out

  // Shed notification mirror and log snippets first.
  recentNotifications = []
  events = events.map((e) => capEvent(e, 400, 0, true))
  out = markTruncated({ ...out, events, recentNotifications })
  if (fits(out)) return out

  // Shrink lists incrementally.
  while (events.length > 0 && !fits(out)) {
    events = events.slice(0, Math.max(0, Math.floor(events.length * 0.65)))
    out = markTruncated({ ...out, events })
  }
  while (tickets.length > 0 && !fits(out)) {
    tickets = tickets.slice(0, Math.max(0, Math.floor(tickets.length * 0.65)))
    out = markTruncated({ ...out, tickets })
  }

  // Shrink link map.
  for (const key of Object.keys(links)) {
    if (links[key].length > 1) links[key] = links[key].slice(-1).map((l) => capLink(l, true))
  }
  out = markTruncated({ ...out, links })
  while (Object.keys(links).length > 0 && !fits(out)) {
    const keys = Object.keys(links)
    const drop = Math.max(1, Math.ceil(keys.length * 0.3))
    for (const key of keys.slice(0, drop)) delete links[key]
    out = markTruncated({ ...out, links })
  }

  if (!fits(out)) {
    // Final fallback: keep flags, settings (bounded), and provider health only.
    const boundedSettings = Object.fromEntries(
      Object.entries(out.settings).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 300) : v])
    ) as AppSnapshot['settings']
    const boundedProviders = Object.fromEntries(
      PROVIDER_IDS.map((p) => [
        p,
        {
          ...out.providers[p],
          lastError: out.providers[p].lastError ? clip(out.providers[p].lastError, 260) : null
        }
      ])
    ) as AppSnapshot['providers']
    out = markTruncated({
      ...out,
      settings: boundedSettings,
      providers: boundedProviders,
      events: [],
      tickets: [],
      links: {},
      recentNotifications: []
    })
  }
  return out
}

export function boundNotifyEventsForPost(
  events: ActivityEvent[],
  maxBytes = PANEL_POST_MAX_BYTES
): ActivityEvent[] {
  const trimmed = events
    .slice(0, 5)
    .map((e) => capEvent(e, 200, 0, true))
  const out: ActivityEvent[] = []
  for (const ev of trimmed) {
    out.push(ev)
    if (measurePanelPostBytes('delivery.notify', { events: out }, maxBytes) > maxBytes) {
      out.pop()
      break
    }
  }
  return out
}

export function boundDestinationsForResult(
  dest: OrcaDestinations,
  maxBytes = PANEL_RESULT_MAX_BYTES,
  maxObjects = PANEL_MAX_OBJECTS
): OrcaDestinations {
  const fits = (value: OrcaDestinations) =>
    measureStructuredCloneBytes(value, maxBytes) <= maxBytes &&
    countJsonObjects(value, maxObjects) <= maxObjects
  let bots = dest.bots.slice(0, 300).map((b) => ({
    id: clip(b.id, 160),
    name: clip(b.name, 160),
    agent: clip(b.agent, 80),
    paused: Boolean(b.paused),
    specialty: clip(b.specialty, 200),
    hasHome: Boolean(b.hasHome)
  }))
  let agents = dest.agents.slice(0, 200).map((a) => ({ id: clip(a.id, 120), name: clip(a.name, 160) }))
  let workspaces = dest.workspaces.slice(0, 300).map((w) => ({
    id: clip(w.id, 160),
    name: clip(w.name, 160),
    kind: w.kind === 'folder' ? ('folder' as const) : ('worktree' as const),
    hostId: clip(w.hostId || 'local', 160),
    path: clip(w.path, 500),
    branch: w.branch ? clip(w.branch, 200) : null
  }))
  let notes = dest.capabilities.notes.slice(0, 20).map((n) => clip(n, 300))
  let warnings = dest.warnings.slice(0, 50).map((w) => clip(w, 300))
  const build = (): OrcaDestinations => ({
    bots,
    agents,
    workspaces,
    capabilities: { ...dest.capabilities, notes },
    warnings
  })
  let out = build()
  while (!fits(out)) {
    if (workspaces.length > 0) workspaces = workspaces.slice(0, Math.floor(workspaces.length / 2))
    else if (bots.length > 0) bots = bots.slice(0, Math.floor(bots.length / 2))
    else if (agents.length > 0) agents = agents.slice(0, Math.floor(agents.length / 2))
    else if (warnings.length > 0) warnings = warnings.slice(0, Math.floor(warnings.length / 2))
    else if (notes.length > 0) notes = notes.slice(0, Math.floor(notes.length / 2))
    else break
    out = build()
  }
  return out
}

export function boundBotChatsForResult<
  T extends {
    ok: boolean
    chats: OrcaBotChatSummary[]
    reason?: string
    canCreateNew: boolean
    newChatReason?: string
  }
>(result: T, maxBytes = PANEL_RESULT_MAX_BYTES, maxObjects = PANEL_MAX_OBJECTS): T {
  const fits = (value: T) =>
    measureStructuredCloneBytes(value, maxBytes) <= maxBytes &&
    countJsonObjects(value, maxObjects) <= maxObjects
  let chats = result.chats.slice(0, 300).map((c) => ({
    id: clip(c.id, 200),
    title: clip(c.title, 200),
    lastActivityAt: typeof c.lastActivityAt === 'number' ? c.lastActivityAt : 0,
    home: Boolean(c.home),
    closed: Boolean(c.closed),
    lastAsked: c.lastAsked ? clip(c.lastAsked, 160) : undefined
  }))
  let reason = result.reason ? clip(result.reason, 500) : undefined
  let newChatReason = result.newChatReason ? clip(result.newChatReason, 500) : undefined
  const build = (): T =>
    ({ ...result, chats, reason, newChatReason }) as T
  let out = build()
  while (!fits(out) && chats.length > 0) {
    chats = chats.slice(0, Math.floor(chats.length / 2))
    out = build()
  }
  if (!fits(out)) {
    reason = undefined
    newChatReason = undefined
    out = build()
  }
  if (!fits(out)) {
    chats = []
    out = build()
  }
  return out
}
