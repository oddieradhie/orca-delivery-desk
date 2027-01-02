import {
  PROVIDER_IDS,
  type ActivityEvent,
  type DeliverySettings,
  type ProviderFetchResult,
  type ProviderHealth,
  type ProviderId,
  type TicketRecord
} from '../protocol'
import { correlateData, eventBaselineScope } from './correlate'
import { providerOfTicketKey } from './keys'
import { sanitizeErrorMessage } from './security'
import {
  MAX_BASELINE_SCOPES,
  MAX_SEEN_PER_PROVIDER,
  MAX_SEEN_UP_TO_PER_PROVIDER,
  capBaselineScopes,
  isBeforeSeenUpTo,
  seenBucketKey,
  type PersistedModeState
} from './store'

export const BASE_BACKOFF_MS = 30_000
export const MAX_BACKOFF_MS = 15 * 60_000
export const FAILED_FEATURE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export interface ProviderRunner {
  id: ProviderId
  isEnabled(settings: DeliverySettings): boolean
  isConfigured(settings: DeliverySettings, hasSecret: boolean): { ok: boolean; reason?: string }
  fetch(): Promise<ProviderFetchResult>
}

export interface PollCycleOptions {
  manual?: boolean
  now?: number
  targetProviders?: readonly ProviderId[]
  settings: DeliverySettings
  hasSecret: Record<ProviderId, boolean>
  extraSecrets?: readonly string[]
  runners: Record<ProviderId, ProviderRunner>
  state: PersistedModeState
}

export interface PollCycleResult {
  skipped: boolean
  newEvents: ActivityEvent[]
  changed: boolean
  staleProviders?: ProviderId[]
}

export function computeBackoffMs(consecutiveErrors: number, retryAfterMs?: number): number {
  const exp = Math.min(Math.max(1, consecutiveErrors) - 1, 6)
  const calculated = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, exp))
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.max(calculated, Math.ceil(retryAfterMs)))
  }
  return calculated
}

export function extractRetryAfterMs(err: unknown): number | undefined {
  if (err && typeof err === 'object' && 'retryAfterMs' in err) {
    const val = (err as { retryAfterMs?: unknown }).retryAfterMs
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val
  }
  return undefined
}

function emptyByProvider<T>(): Record<ProviderId, T[]> {
  const out = {} as Record<ProviderId, T[]>
  for (const p of PROVIDER_IDS) out[p] = []
  return out
}

export class PollingCoordinator {
  private inFlight: Promise<PollCycleResult> | null = null
  private providerGen: Record<ProviderId, number> = {
    kerjan: 0, gitlab: 0, jenkins: 0, jira: 0, linear: 0, github: 0
  }
  private lastRawTickets: Record<ProviderId, Omit<TicketRecord, 'follow' | 'correlation'>[]> = emptyByProvider()
  private lastRawEvents: Record<ProviderId, Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]> =
    emptyByProvider()

  public isRunning(): boolean {
    return this.inFlight !== null
  }

  public bumpGeneration(provider: ProviderId): void {
    this.providerGen[provider] += 1
  }

  public resetCache(): void {
    for (const p of PROVIDER_IDS) this.providerGen[p] += 1
    this.lastRawTickets = emptyByProvider()
    this.lastRawEvents = emptyByProvider()
  }

  public resetProvider(provider: ProviderId): void {
    this.providerGen[provider] += 1
    this.lastRawTickets[provider] = []
    this.lastRawEvents[provider] = []
  }

  public seedFromPersisted(state: PersistedModeState): void {
    for (const p of PROVIDER_IDS) {
      this.lastRawEvents[p] = state.events
        .filter((e) => e.provider === p)
        .map(({ unread: _u, isBaseline: _b, correlation: _c, ...rest }) => rest)
      this.lastRawTickets[p] = state.tickets
        .filter((t) => providerOfTicketKey(t.key) === p)
        .map(({ follow: _f, correlation: _c, mr: _m, build: _b, ...rest }) => rest)
    }
  }

  public async runOnce(options: PollCycleOptions): Promise<PollCycleResult> {
    if (this.inFlight) {
      return { skipped: true, newEvents: [], changed: false }
    }
    const promise = this.executeCycle(options).finally(() => {
      this.inFlight = null
    })
    this.inFlight = promise
    return promise
  }

  private async executeCycle(options: PollCycleOptions): Promise<PollCycleResult> {
    const { state, settings, runners, hasSecret, manual = false, now = Date.now(), extraSecrets = [], targetProviders } = options
    if (state.paused && !manual) {
      return { skipped: true, newEvents: [], changed: false }
    }

    const providers: readonly ProviderId[] = PROVIDER_IDS
    const targets = targetProviders ? new Set<ProviderId>(targetProviders) : new Set<ProviderId>(providers)
    const isFullPoll = targets.size === providers.length
    const previousUnreadById = new Map<string, boolean>()
    for (const ev of state.events) {
      previousUnreadById.set(ev.id, ev.unread)
    }
    // Also mark IDs already recorded in seenIds as known (read if not in unreadIds)
    const unreadSet = new Set(state.unreadIds)
    for (const p of providers) {
      for (const id of state.seenIds[p]) {
        if (!previousUnreadById.has(id)) {
          previousUnreadById.set(id, unreadSet.has(id))
        }
      }
    }

    const baselineBefore = new Set<ProviderId>(state.baselineDone)
    const baselineScopesBefore = new Set<string>(state.baselineScopes ?? [])
    const usesScopedBaseline = new Set<ProviderId>()
    const unscopedRebaseline = new Set<ProviderId>()
    const staleProviders = new Set<ProviderId>()
    const newlyDiscovered: ActivityEvent[] = []
    let changed = false

    // Execute each targeted provider independently so failures stay isolated
    await Promise.all(
      providers.map(async (p) => {
        if (!targets.has(p)) return
        const runner = runners[p]
        const health: ProviderHealth = state.providerHealth[p]

        if (!runner.isEnabled(settings)) {
          if (health.state !== 'disabled' || health.lastError !== null || health.notice) {
            health.state = 'disabled'
            health.lastError = null
            health.notice = null
            health.nextRetryAt = null
            changed = true
          }
          this.lastRawEvents[p] = []
          this.lastRawTickets[p] = []
          return
        }

        const configCheck = runner.isConfigured(settings, hasSecret[p])
        if (!configCheck.ok) {
          health.state = 'unconfigured'
          health.lastError = configCheck.reason ?? null
          health.nextRetryAt = null
          changed = true
          return
        }

        if (!manual && health.nextRetryAt !== null && now < health.nextRetryAt) {
          health.state = 'backoff'
          return
        }

        health.state = 'polling'
        health.lastAttemptAt = now
        const startGen = this.providerGen[p]

        try {
          const result = await runner.fetch()
          if (this.providerGen[p] !== startGen) {
            staleProviders.add(p)
            if (health.state === 'polling') {
              health.state = health.lastSuccessAt !== null ? 'ok' : 'ready'
            }
            return
          }
          if (Array.isArray(result.completedScopes)) {
            if (p === 'github' || p === 'gitlab' || p === 'jenkins') {
              usesScopedBaseline.add(p)
            } else {
              const rebaselineScopes = result.completedScopes.filter((s) => !s.startsWith('kerjan:detail:'))
              if (
                rebaselineScopes.length > 0 &&
                !rebaselineScopes.every((s) => baselineScopesBefore.has(s))
              ) {
                unscopedRebaseline.add(p)
              }
            }
          }
          const failedByRepo = new Map<string, Set<ActivityEvent['kind']>>()
          for (const ff of result.failedFeatures ?? []) {
            const key = ff.repo.toLowerCase()
            let set = failedByRepo.get(key)
            if (!set) {
              set = new Set<ActivityEvent['kind']>()
              failedByRepo.set(key, set)
            }
            for (const kind of ff.kinds) set.add(kind)
          }
          const failedCutoffMs = now - FAILED_FEATURE_CACHE_MAX_AGE_MS

          if (result.partial && result.polledRepos) {
            const polled = new Set(result.polledRepos.map((r) => r.toLowerCase()))
            const active = result.activeRepos ? new Set(result.activeRepos.map((r) => r.toLowerCase())) : null
            const keptEvents = this.lastRawEvents[p].filter((e) => {
              if (!e.repo) return false
              const repoLower = e.repo.toLowerCase()
              if (active && !active.has(repoLower)) return false
              if (!polled.has(repoLower)) return true
              return Boolean(failedByRepo.get(repoLower)?.has(e.kind)) && e.timestamp >= failedCutoffMs
            })
            const keptTickets = this.lastRawTickets[p].filter((t) => {
              if (!t.repo) return false
              const repoLower = t.repo.toLowerCase()
              if (active && !active.has(repoLower)) return false
              if (!polled.has(repoLower)) return true
              return Boolean(failedByRepo.get(repoLower)?.has('ticket')) && t.updatedAt >= failedCutoffMs
            })
            this.lastRawEvents[p] = [...result.events, ...keptEvents]
            this.lastRawTickets[p] = [...result.tickets, ...keptTickets]
          } else if (failedByRepo.size > 0) {
            const active = result.activeRepos ? new Set(result.activeRepos.map((r) => r.toLowerCase())) : null
            const matchesActive = (repoLower: string): boolean => {
              if (!active) return true
              if (active.has(repoLower)) return true
              if (p === 'jenkins') {
                for (const a of active) {
                  if (repoLower.startsWith(`${a}/`) || a.startsWith(`${repoLower}/`)) return true
                }
              }
              return false
            }
            const matchesFailed = (repoLower: string, kind: ActivityEvent['kind']): boolean => {
              if (failedByRepo.get(repoLower)?.has(kind)) return true
              if (p === 'jenkins') {
                for (const [fk, kinds] of failedByRepo) {
                  if (kinds.has(kind) && repoLower.startsWith(`${fk}/`)) return true
                }
              }
              return false
            }
            const keptEvents = this.lastRawEvents[p].filter((e) => {
              if (!e.repo) return false
              const repoLower = e.repo.toLowerCase()
              if (!matchesActive(repoLower)) return false
              return matchesFailed(repoLower, e.kind) && e.timestamp >= failedCutoffMs
            })
            const keptTickets = this.lastRawTickets[p].filter((t) => {
              if (!t.repo) return false
              const repoLower = t.repo.toLowerCase()
              if (!matchesActive(repoLower)) return false
              return matchesFailed(repoLower, 'ticket') && t.updatedAt >= failedCutoffMs
            })
            this.lastRawEvents[p] = [...result.events, ...keptEvents]
            this.lastRawTickets[p] = [...result.tickets, ...keptTickets]
          } else {
            this.lastRawTickets[p] = result.tickets
            if (Array.isArray(result.retainedTicketKeys) && result.retainedTicketKeys.length > 0) {
              const retained = new Set(result.retainedTicketKeys.map((k) => k.toUpperCase()))
              const freshIds = new Set(result.events.map((e) => e.id))
              const kept = this.lastRawEvents[p].filter(
                (e) => e.ticketKey && retained.has(e.ticketKey.toUpperCase()) && !freshIds.has(e.id)
              )
              this.lastRawEvents[p] = [...result.events, ...kept]
            } else {
              this.lastRawEvents[p] = result.events
            }
          }

          if (Array.isArray(result.completedScopes)) {
            const nextScopes = new Set(state.baselineScopes ?? [])
            if (p === 'kerjan') {
              // Do NOT prune kerjan:detail:<KEY> by list membership: an older Done ticket that temporarily
              // drops out of the top-20 window must not lose its detail baseline and silence future peer comments.
              // capBaselineScopes drops oldest kerjan:detail:* entries first while keeping all other scopes intact.
              for (const s of Array.from(nextScopes)) {
                if (s.startsWith('kerjan:assignee:')) {
                  nextScopes.delete(s)
                }
              }
            }
            if ((p === 'github' || p === 'gitlab') && result.activeRepos) {
              const prefix = `${p}:`
              const activeSet = new Set(result.activeRepos.map((r) => r.toLowerCase()))
              for (const s of Array.from(nextScopes)) {
                if (!s.startsWith(prefix)) continue
                const lastColon = s.lastIndexOf(':')
                const repo = lastColon > prefix.length ? s.slice(prefix.length, lastColon).toLowerCase() : ''
                if (!activeSet.has(repo)) nextScopes.delete(s)
              }
            }
            if (p === 'jenkins' && result.activeRepos) {
              const activeList = result.activeRepos.map((r) => r.toLowerCase())
              const inJenkinsScope = (folder: string): boolean =>
                activeList.some((sc) => folder === sc || folder.startsWith(`${sc}/`) || sc.startsWith(`${folder}/`))
              for (const s of Array.from(nextScopes)) {
                if (s.startsWith('jenkins:scope:')) {
                  nextScopes.delete(s)
                  continue
                }
                if (!s.startsWith('jenkins:folder:')) continue
                const folder = s.slice('jenkins:folder:'.length).toLowerCase()
                if (!inJenkinsScope(folder)) nextScopes.delete(s)
              }
            }
            for (const s of result.completedScopes) nextScopes.add(s)
            state.baselineScopes = capBaselineScopes(nextScopes, MAX_BASELINE_SCOPES)
          }

          health.state = 'ok'
          health.lastSuccessAt = now
          health.nextRetryAt = null
          health.consecutiveErrors = 0
          health.lastError = null
          health.notice = result.notice ?? null
          const isBaselineComplete = result.baselineComplete !== false
          if (isBaselineComplete) {
            health.baselineDone = true
            if (!state.baselineDone.includes(p)) {
              state.baselineDone.push(p)
            }
          } else if (!baselineBefore.has(p)) {
            health.baselineDone = false
          }
          health.itemCount = this.lastRawEvents[p].length
          changed = true
        } catch (err) {
          if (this.providerGen[p] !== startGen) {
            staleProviders.add(p)
            if (health.state === 'polling') {
              health.state = health.lastSuccessAt !== null ? 'ok' : 'ready'
            }
            return
          }
          health.consecutiveErrors += 1
          const retryMs = computeBackoffMs(health.consecutiveErrors, extractRetryAfterMs(err))
          health.state = health.consecutiveErrors > 0 ? 'backoff' : 'error'
          health.nextRetryAt = now + retryMs
          health.lastError = sanitizeErrorMessage(err, extraSecrets)
          changed = true
        }
      })
    )

    if (isFullPoll) {
      state.lastPollAt = now
    }

    const allRawTickets = PROVIDER_IDS.flatMap((p) => this.lastRawTickets[p])
    const allRawEvents = PROVIDER_IDS.flatMap((p) => this.lastRawEvents[p])

    // Deduplicate raw events by ID (keep newest timestamp)
    const dedupMap = new Map<string, Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>>()
    for (const ev of allRawEvents) {
      const prev = dedupMap.get(ev.id)
      if (!prev || ev.timestamp >= prev.timestamp) {
        dedupMap.set(ev.id, ev)
      }
    }

    const effectiveBaselineDone = new Set<ProviderId>(baselineBefore)
    for (const p of unscopedRebaseline) effectiveBaselineDone.delete(p)

    // Upgrade from v0.3.5 straight to v0.3.7: if Jenkins is in baselineDone and no jenkins:folder:*
    // scope exists yet, seed baselineScopesBefore from stored Jenkins event IDs so builds finishing
    // during the upgrade still notify, while folders without stored events stay silent once.
    // A v0.3.6 state (which already has jenkins:folder:*) is left untouched.
    if (
      baselineBefore.has('jenkins') &&
      !Array.from(baselineScopesBefore).some((s) => s.startsWith('jenkins:folder:'))
    ) {
      for (const ev of state.events) {
        if (ev.provider !== 'jenkins') continue
        const scope = eventBaselineScope(ev)
        if (scope) baselineScopesBefore.add(scope)
      }
      for (const id of state.seenIds.jenkins) {
        const scope = eventBaselineScope({ provider: 'jenkins', kind: 'build', repo: '', id })
        if (scope) baselineScopesBefore.add(scope)
      }
    }

    // Jira/Linear "Ticket updated" that comes with its ticket's "New ticket" in this same poll, and that "New ticket"
    // was not known before: stored as read and seen, never notified. The ticket's own notification is "New ticket".
    // A self-authored "New ticket" never notifies, so its "Ticket updated" must still notify (e.g. reassigned to me).
    const rawIds = new Set(dedupMap.keys())
    const quietIds = new Set<string>()
    for (const ev of dedupMap.values()) {
      if (ev.title !== 'Ticket updated' || (ev.provider !== 'jira' && ev.provider !== 'linear')) continue
      const newTicketId = `${ev.provider}:ticket:${String(ev.ticketKey).replace(/^(JIRA|LINEAR):/, '')}`
      if (rawIds.has(newTicketId) && !previousUnreadById.has(newTicketId) && !dedupMap.get(newTicketId)?.selfAuthored) {
        quietIds.add(ev.id)
        previousUnreadById.set(ev.id, false)
      }
    }
    const seenUpToBefore = state.seenUpTo
    const correlated = correlateData({
      rawTickets: allRawTickets,
      rawEvents: Array.from(dedupMap.values()),
      followedKeys: new Set(state.followedKeys),
      existingUnreadById: previousUnreadById,
      baselineDone: effectiveBaselineDone,
      baselineScopes: baselineScopesBefore,
      scopedBaselineProviders: usesScopedBaseline,
      seenUpTo: seenUpToBefore
    })

    // Record seen IDs and collect truly new post-baseline events only for targeted, non-stale providers
    for (const p of providers) {
      if (!targets.has(p) || staleProviders.has(p)) continue
      const prevSeenIds = state.seenIds[p]
      const seenSet = new Set(prevSeenIds)
      const currentEvents: ActivityEvent[] = []
      const currentIdSet = new Set<string>()
      const bucketMaxTs = new Map<string, number>()

      for (const ev of correlated.events) {
        if (ev.provider !== p) continue
        currentEvents.push(ev)
        currentIdSet.add(ev.id)
        if (Number.isFinite(ev.timestamp) && ev.timestamp > 0) {
          const b = seenBucketKey(ev)
          const prevMax = bucketMaxTs.get(b) ?? 0
          if (ev.timestamp > prevMax) bucketMaxTs.set(b, ev.timestamp)
        }
        if (!seenSet.has(ev.id) && !isBeforeSeenUpTo(ev, seenUpToBefore?.[p])) {
          seenSet.add(ev.id)
          const scopeKey = usesScopedBaseline.has(p) ? eventBaselineScope(ev) : null
          const baselined =
            scopeKey !== null
              ? baselineScopesBefore.has(scopeKey)
              : !unscopedRebaseline.has(p) && baselineBefore.has(p)
          if (baselined && !ev.selfAuthored && !quietIds.has(ev.id)) {
            newlyDiscovered.push(ev)
          }
        }
      }

      const hasSeenUpTo = Boolean(seenUpToBefore?.[p] && Object.keys(seenUpToBefore[p]!).length > 0)
      if (seenSet.size <= MAX_SEEN_PER_PROVIDER && !hasSeenUpTo) {
        state.seenIds[p] = Array.from(seenSet)
      } else {
        // Keep per-ticket high-water marks (seenUpTo) and all boundary IDs (timestamp >= cutoff)
        // at the END of seenIds so MAX_SEEN_PER_PROVIDER and trimForPersistence never evict them.
        const nextMap: Record<string, number> = { ...(state.seenUpTo?.[p] ?? {}) }
        for (const [b, ts] of bucketMaxTs) {
          const prev = nextMap[b] ?? 0
          if (ts > prev) nextMap[b] = ts
        }
        const boundaryEvents: ActivityEvent[] = []
        const nonBoundaryEvents: ActivityEvent[] = []
        for (const ev of currentEvents) {
          const b = seenBucketKey(ev)
          const cutoff = nextMap[b] ?? 0
          if (cutoff > 0 && Number.isFinite(ev.timestamp) && ev.timestamp > 0 && ev.timestamp < cutoff) {
            nonBoundaryEvents.push(ev)
          } else {
            boundaryEvents.push(ev)
          }
        }
        const tsById = new Map<string, number>()
        for (const ev of currentEvents) tsById.set(ev.id, ev.timestamp)
        const uniqueBoundary = Array.from(new Set(boundaryEvents.map((ev) => ev.id))).sort(
          (a, b) => (tsById.get(a) ?? 0) - (tsById.get(b) ?? 0)
        )
        // If boundary IDs alone exceed MAX_SEEN_PER_PROVIDER, advance seenUpTo just past the dropped
        // boundary timestamp ONLY for those dropped tickets so they never re-notify on later polls/restarts.
        if (uniqueBoundary.length > MAX_SEEN_PER_PROVIDER) {
          const droppedIds = new Set(uniqueBoundary.slice(0, uniqueBoundary.length - MAX_SEEN_PER_PROVIDER))
          const evById = new Map<string, ActivityEvent>()
          for (const ev of boundaryEvents) evById.set(ev.id, ev)
          for (const id of droppedIds) {
            const ev = evById.get(id)
            if (ev && Number.isFinite(ev.timestamp) && ev.timestamp > 0) {
              const b = seenBucketKey(ev)
              const prev = nextMap[b] ?? 0
              if (ev.timestamp + 1 > prev) nextMap[b] = ev.timestamp + 1
            }
          }
        }
        const boundarySet = new Set(uniqueBoundary)
        const nonBoundarySet = new Set<string>()
        const uniqueNonBoundary: string[] = []
        for (const ev of nonBoundaryEvents.slice().sort((a, b) => a.timestamp - b.timestamp)) {
          if (!boundarySet.has(ev.id) && !nonBoundarySet.has(ev.id)) {
            nonBoundarySet.add(ev.id)
            uniqueNonBoundary.push(ev.id)
          }
        }
        const filteredPrev = prevSeenIds.filter((id) => !currentIdSet.has(id) && !boundarySet.has(id) && !nonBoundarySet.has(id))
        state.seenIds[p] = [...filteredPrev, ...uniqueNonBoundary, ...uniqueBoundary].slice(-MAX_SEEN_PER_PROVIDER)

        const entries = Object.entries(nextMap)
        const capped = entries.length > MAX_SEEN_UP_TO_PER_PROVIDER
          ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN_UP_TO_PER_PROVIDER))
          : nextMap
        state.seenUpTo = { ...(state.seenUpTo ?? {}), [p]: capped }
      }
    }

    // Preserve previous events for providers currently in backoff/error so the inbox doesn't suddenly go empty
    state.events = correlated.events
    state.tickets = correlated.tickets
    state.unreadIds = correlated.events.filter((e) => e.unread).map((e) => e.id)

    return {
      skipped: false,
      newEvents: newlyDiscovered,
      changed,
      ...(staleProviders.size > 0 ? { staleProviders: Array.from(staleProviders) } : {})
    }
  }
}
