import type { ActivityEvent, ProviderHealth, ProviderId, TicketOrcaLink, TicketRecord } from '../protocol'

export const LIVE_STORAGE_KEY = 'deliveryDesk.live.v1'
export const DEMO_STORAGE_KEY = 'deliveryDesk.demo.v1'

const MAX_SEEN_PER_PROVIDER = 500
const MAX_EVENTS = 200
const MAX_TICKETS = 120
const MAX_LINKS_PER_TICKET = 20

export interface PersistedModeState {
  version: 1
  paused: boolean
  lastPollAt: number | null
  followedKeys: string[]
  seenIds: Record<ProviderId, string[]>
  unreadIds: string[]
  baselineDone: ProviderId[]
  providerHealth: Record<ProviderId, ProviderHealth>
  events: ActivityEvent[]
  tickets: TicketRecord[]
  links: Record<string, TicketOrcaLink[]>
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

export function createEmptyModeState(): PersistedModeState {
  return {
    version: 1,
    paused: false,
    lastPollAt: null,
    followedKeys: [],
    seenIds: { kerjan: [], gitlab: [], jenkins: [] },
    unreadIds: [],
    baselineDone: [],
    providerHealth: {
      kerjan: createDefaultHealth('kerjan'),
      gitlab: createDefaultHealth('gitlab'),
      jenkins: createDefaultHealth('jenkins')
    },
    events: [],
    tickets: [],
    links: {}
  }
}

export function normalizeLoadedState(raw: unknown): PersistedModeState {
  const empty = createEmptyModeState()
  if (!raw || typeof raw !== 'object') return empty
  const obj = raw as Partial<PersistedModeState>

  const providers: ProviderId[] = ['kerjan', 'gitlab', 'jenkins']
  const seenIds: Record<ProviderId, string[]> = { kerjan: [], gitlab: [], jenkins: [] }
  const providerHealth: Record<ProviderId, ProviderHealth> = {
    kerjan: createDefaultHealth('kerjan'),
    gitlab: createDefaultHealth('gitlab'),
    jenkins: createDefaultHealth('jenkins')
  }

  for (const p of providers) {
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
  const tickets = Array.isArray(obj.tickets) ? obj.tickets.slice(0, MAX_TICKETS) : []
  const followedKeys = Array.isArray(obj.followedKeys)
    ? Array.from(new Set(obj.followedKeys.filter((x): x is string => typeof x === 'string')))
    : []
  const unreadIds = Array.isArray(obj.unreadIds)
    ? Array.from(new Set(obj.unreadIds.filter((x): x is string => typeof x === 'string'))).slice(-MAX_EVENTS)
    : []
  const baselineDone = Array.isArray(obj.baselineDone)
    ? obj.baselineDone.filter((x): x is ProviderId => x === 'kerjan' || x === 'gitlab' || x === 'jenkins')
    : []

  const links: Record<string, TicketOrcaLink[]> = {}
  if (obj.links && typeof obj.links === 'object') {
    for (const [key, list] of Object.entries(obj.links)) {
      if (Array.isArray(list)) {
        links[key] = list.slice(-MAX_LINKS_PER_TICKET)
      }
    }
  }

  return {
    version: 1,
    paused: Boolean(obj.paused),
    lastPollAt: typeof obj.lastPollAt === 'number' ? obj.lastPollAt : null,
    followedKeys,
    seenIds,
    unreadIds,
    baselineDone,
    providerHealth,
    events,
    tickets,
    links
  }
}

export function trimForPersistence(state: PersistedModeState): PersistedModeState {
  const providers: ProviderId[] = ['kerjan', 'gitlab', 'jenkins']
  const seenIds: Record<ProviderId, string[]> = { kerjan: [], gitlab: [], jenkins: [] }
  for (const p of providers) {
    seenIds[p] = Array.from(new Set(state.seenIds[p])).slice(-MAX_SEEN_PER_PROVIDER)
  }

  const events = state.events.slice(0, MAX_EVENTS).map((e) => ({
    ...e,
    // Keep body/log bounded in storage so we never hit Orca storage limits
    body: e.body.slice(0, 1200),
    logSnippet: e.logSnippet ? e.logSnippet.slice(0, 1600) : undefined
  }))

  const unreadSet = new Set(events.filter((e) => e.unread).map((e) => e.id))

  const links: Record<string, TicketOrcaLink[]> = {}
  for (const [k, v] of Object.entries(state.links)) {
    if (v.length > 0) links[k] = v.slice(-MAX_LINKS_PER_TICKET)
  }

  return {
    version: 1,
    paused: state.paused,
    lastPollAt: state.lastPollAt,
    followedKeys: Array.from(new Set(state.followedKeys)).slice(0, 200),
    seenIds,
    unreadIds: Array.from(unreadSet).slice(0, MAX_EVENTS),
    baselineDone: Array.from(new Set(state.baselineDone)),
    providerHealth: state.providerHealth,
    events,
    tickets: state.tickets.slice(0, MAX_TICKETS),
    links
  }
}
