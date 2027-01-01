import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { PROVIDER_IDS, PROVIDER_NAMES } from './protocol'
import type {
  ActivityEvent,
  AppSnapshot,
  DeliverySettings,
  GitHubDiscoverResult,
  GitHubTestResult,
  GitLabActionInput,
  GitLabDiscoverResult,
  GitLabTestResult,
  JenkinsBuildFormRequest,
  JenkinsBuildInsightRequest,
  JenkinsBuildInsightResult,
  JenkinsBuildFormResult,
  JenkinsBuildParameterDef,
  JenkinsBuildStartRequest,
  JenkinsBuildStartResult,
  PollIntervalSec,
  ProviderId,
  ProviderPollResult,
  SecretSaveResult,
  SecretStatus,
  SendToOrcaResult,
  SettingsUpdateResult,
  StateChangedSignal,
  TicketOrcaLink,
  TicketSearchRequest,
  TicketSearchResponse
} from './protocol'
import {
  ALLOWED_INTERVALS,
  APP_BRAND,
  APP_VERSION,
  APP_VERSION_LABEL,
  DEFAULT_SETTINGS,
  SECRET_KEYS
} from './protocol'
import {
  DEMO_DATASET_VERSION,
  createDemoBotChats,
  createDemoDataset,
  createDemoDestinations,
  createDemoFollowUpEvent,
  upgradeDemoState
} from './core/demo'
import { canonicalTicketKey, providerOfTicketKey } from './core/keys'
import { OrcaBridge } from './core/orcaBridge'
import { PollingCoordinator, type ProviderRunner } from './core/poller'
import { sanitizeErrorMessage, validateServiceUrl } from './core/security'
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_STORAGE_KEY,
  buildUpdateAvailable,
  checkLatestRelease,
  createEmptyUpdateCheck,
  normalizeStoredUpdateCheck,
  shouldRunUpdateCheck,
  type StoredUpdateCheck
} from './core/updateCheck'
import {
  DEMO_STORAGE_KEY,
  LIVE_STORAGE_KEY,
  boundBotChatsForResult,
  boundDestinationsForResult,
  boundNotifyEventsForPost,
  boundSnapshotForResult,
  createEmptyModeState,
  normalizeLoadedState,
  toJsonSafe,
  trimForPersistence,
  type PersistedModeState
} from './core/store'
import { GitHubRepoCache, discoverGitHubRepos, fetchGitHub, invalidGitHubRepos, parseGitHubRepos, testGitHubConnection, validateGitHubConfig } from './providers/github'
import { GitLabProjectCache, discoverGitLabProjects, fetchGitLab, parseGitLabScope, testGitLabConnection, validateGitLabConfig } from './providers/gitlab'
import { JIRA_CLOUD_URL_ERROR, JiraAccountCache, fetchJira, isAtlassianCloudUrl, validateJiraConfig } from './providers/jira'
import { fetchLinear, validateLinearConfig } from './providers/linear'
import { fetchJenkins, validateJenkinsConfig } from './providers/jenkins'
import {
  JENKINS_BUILD_FORM_TTL_MS,
  decodeJenkinsJobPath,
  extractJenkinsJobPathFromEvent,
  fetchJenkinsJobBuildForm,
  isJenkinsJobAllowedForBuild,
  isProductionJenkinsPath,
  markSelfStartedJenkinsEvents,
  parseJenkinsBuildFolders,
  shortJenkinsJobDisplayName,
  triggerJenkinsBuild,
  validateJenkinsBuildValues
} from './providers/jenkinsBuild'
import { demoJenkinsBuildInsight, fetchJenkinsBuildInsight, isJenkinsJobInScope } from './providers/jenkinsInsight'
import { KerjanAssigneeCache, fetchKerjanMcp, validateKerjanConfig } from './providers/kerjan'
import { WorkViewCache, createDemoWorkView, demoWorkRowByKey, fetchLiveWorkView } from './core/workViews'
import {
  TicketDetailCache,
  createDemoTicketDetail,
  fetchLiveTicketDetail,
  inferDetailSourceFromKey
} from './core/ticketDetail'
import { KerjanSearchIndex, searchTicketsDemo, searchTicketsLive } from './core/ticketSearch'
import {
  DemoTicketWriteStore,
  addLiveTicketComment,
  editLiveTicket,
  getLiveTicketWriteMeta,
  inferWritableProviderFromKey,
  isWritableProvider,
  updateLiveTicketStatus
} from './core/ticketWrites'
import { bucketTone, formatEventTitle, mapTicketBucket } from './core/ticketStatus'
import type {
  TicketCommentInput,
  TicketDetailRequest,
  TicketDetailResponse,
  TicketEditInput,
  TicketStatusInput,
  TicketWriteMeta,
  TicketWriteResult,
  TicketWriteSnapshot
} from './protocol'
import type { WorkViewKind, WorkViewRequest, WorkViewResponse } from './protocol'

const STATUS_BAR_ITEM_ID = 'delivery-desk-unread'

function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value)
}
type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

let activeTimer: ReturnType<typeof setTimeout> | null = null
let activeDeactivate: (() => void) | null = null

function coerceSettings(raw: Record<string, unknown> | null | undefined): DeliverySettings {
  const s = raw ?? {}
  const intervalRaw = Number(s.pollIntervalSec)
  const pollIntervalSec: PollIntervalSec = ALLOWED_INTERVALS.includes(intervalRaw as PollIntervalSec)
    ? (intervalRaw as PollIntervalSec)
    : DEFAULT_SETTINGS.pollIntervalSec

  return {
    pollIntervalSec,
    demoMode: Boolean(s.demoMode),
    allowLocalHttp: Boolean(s.allowLocalHttp),
    allowPrivateHttp: Boolean(s.allowPrivateHttp),
    desktopNotifications: Boolean(s.desktopNotifications),
    fetchBuildLogs: Boolean(s.fetchBuildLogs),
    allowTicketWrites: Boolean(s.allowTicketWrites),
    checkForUpdates: s.checkForUpdates === undefined ? DEFAULT_SETTINGS.checkForUpdates : Boolean(s.checkForUpdates),
    kerjanEnabled: Boolean(s.kerjanEnabled),
    kerjanUrl: typeof s.kerjanUrl === 'string' ? s.kerjanUrl.trim() : DEFAULT_SETTINGS.kerjanUrl,
    kerjanProject: typeof s.kerjanProject === 'string' ? s.kerjanProject.trim() : DEFAULT_SETTINGS.kerjanProject,
    gitlabEnabled: Boolean(s.gitlabEnabled),
    gitlabUrl: typeof s.gitlabUrl === 'string' && s.gitlabUrl.trim() ? s.gitlabUrl.trim() : DEFAULT_SETTINGS.gitlabUrl,
    gitlabProjects: typeof s.gitlabProjects === 'string' ? s.gitlabProjects.trim() : DEFAULT_SETTINGS.gitlabProjects,
    jenkinsEnabled: Boolean(s.jenkinsEnabled),
    jenkinsUrl: typeof s.jenkinsUrl === 'string' ? s.jenkinsUrl.trim() : DEFAULT_SETTINGS.jenkinsUrl,
    jenkinsJobs: typeof s.jenkinsJobs === 'string' ? s.jenkinsJobs.trim() : DEFAULT_SETTINGS.jenkinsJobs,
    jenkinsUsername: typeof s.jenkinsUsername === 'string' ? s.jenkinsUsername.trim() : DEFAULT_SETTINGS.jenkinsUsername,
    jenkinsBuildFolders: typeof s.jenkinsBuildFolders === 'string' ? s.jenkinsBuildFolders.trim() : DEFAULT_SETTINGS.jenkinsBuildFolders,
    jiraEnabled: Boolean(s.jiraEnabled),
    jiraUrl: typeof s.jiraUrl === 'string' ? s.jiraUrl.trim() : DEFAULT_SETTINGS.jiraUrl,
    jiraEmail: typeof s.jiraEmail === 'string' ? s.jiraEmail.trim() : DEFAULT_SETTINGS.jiraEmail,
    jiraProjects: typeof s.jiraProjects === 'string' ? s.jiraProjects.trim() : DEFAULT_SETTINGS.jiraProjects,
    linearEnabled: Boolean(s.linearEnabled),
    linearTeams: typeof s.linearTeams === 'string' ? s.linearTeams.trim() : DEFAULT_SETTINGS.linearTeams,
    githubEnabled: Boolean(s.githubEnabled),
    githubRepos: typeof s.githubRepos === 'string' ? s.githubRepos.trim() : DEFAULT_SETTINGS.githubRepos,
    githubIssuesEnabled: s.githubIssuesEnabled === undefined ? DEFAULT_SETTINGS.githubIssuesEnabled : Boolean(s.githubIssuesEnabled),
    githubPullsEnabled: Boolean(s.githubPullsEnabled),
    githubActionsEnabled: Boolean(s.githubActionsEnabled)
  }
}

function makeSendDedupKey(input: {
  ticketKey: string
  eventId: string
  mode: string
  targetId: string
  targetName: string
  chatMode?: string
  chatId?: string
  workspaceId?: string
  subject: string
  message: string
}): string {
  return [
    input.mode,
    canonicalTicketKey(input.ticketKey),
    input.eventId,
    input.targetId || input.targetName,
    input.chatMode ?? '',
    input.chatId ?? '',
    input.workspaceId ?? '',
    input.subject.trim(),
    String(input.message.trim().length),
    input.message.trim().slice(0, 64)
  ].join('|')
}

export function mergeTicketLink(existing: TicketOrcaLink[], next: TicketOrcaLink): TicketOrcaLink[] {
  // L3: Only deduplicate when a real receipt messageId exists. A new link without an ID is
  // always appended so it is never merged into (or overwrite) an existing link.
  if (!next.messageId) return [...existing, next]
  return [...existing.filter((l) => l.messageId !== next.messageId), next]
}

const SEND_DEADLINE_MS = 24_000

export default function activate(orca: OrcaWorkerApi): void {
  if (activeDeactivate) {
    activeDeactivate()
  }

  let disposed = false
  let activePollKind: 'none' | 'single' | 'full' = 'none'
  let modeEpoch = 0
  let queuedFullPoll: { manual: boolean; epoch: number } | null = null
  let settingsWriteDepth = 0
  let externalSettingsChangePending = false
  let settingsWriteChain: Promise<void> = Promise.resolve()

  const logWorkerError = (scope: string, err: unknown): void => {
    try {
      const extra = Object.values(secretCache).filter((x): x is string => Boolean(x))
      console.error(`[delivery-desk] ${scope}: ${sanitizeErrorMessage(err, extra)}`)
    } catch {
      // Never let logging throw
    }
  }
  let revision = 0
  let settings: DeliverySettings = { ...DEFAULT_SETTINGS }
  let liveState: PersistedModeState = createEmptyModeState()
  let demoState: PersistedModeState = createEmptyModeState()
  let updateCheck: StoredUpdateCheck = createEmptyUpdateCheck()
  let updateCheckTimer: ReturnType<typeof setTimeout> | null = null
  let updateCheckInFlight = false
  let updateCheckAbort: AbortController | null = null
  let nextPollAt: number | null = null
  let recentNotifications: ActivityEvent[] = []
  let secretProtection: 'os-keyring' | 'unavailable' = 'unavailable'
  const poller = new PollingCoordinator()
  const bridge = new OrcaBridge({ host: orca.host })
  const gitlabCache = new GitLabProjectCache()
  const githubCache = new GitHubRepoCache()
  const kerjanAssigneeCache = new KerjanAssigneeCache()
  const kerjanSearchIndex = new KerjanSearchIndex()
  const jiraAccountCache = new JiraAccountCache()
  const workViewCache = new WorkViewCache()
  const ticketDetailCache = new TicketDetailCache()
  const demoWriteStore = new DemoTicketWriteStore()
  const inFlightTicketWrites = new Set<string>()
  const KEYRING_READ_ERROR = 'The OS keyring could not be read. Retrying automatically.'
  const secretCache = Object.fromEntries(PROVIDER_IDS.map((p) => [p, null])) as Record<ProviderId, string | null>
  const secretGen = Object.fromEntries(PROVIDER_IDS.map((p) => [p, 0])) as Record<ProviderId, number>
  interface StoredJenkinsBuildForm {
    formId: string
    createdAt: number
    mode: 'live' | 'demo'
    jobPath: string
    branch?: string
    openInJenkinsUrl?: string
    lastBuildNumber: number | null
    parameters: JenkinsBuildParameterDef[]
    jenkinsUrl: string
    jenkinsUsername: string
    jenkinsBuildFolders: string
    allowLocalHttp: boolean
    allowPrivateHttp: boolean
    secretGen: number
    boundUrl: string
  }
  const jenkinsBuildForms = new Map<string, StoredJenkinsBuildForm>()
  const inFlightJenkinsBuilds = new Set<string>()
  const pruneExpiredJenkinsForms = (now = Date.now()) => {
    for (const [id, form] of jenkinsBuildForms) {
      if (now - form.createdAt >= JENKINS_BUILD_FORM_TTL_MS) {
        jenkinsBuildForms.delete(id)
      }
    }
  }
  const secretReadState = Object.fromEntries(
    PROVIDER_IDS.map((p) => [p, 'missing'])
  ) as Record<ProviderId, 'loaded' | 'missing' | 'error'>

  // M4: Prevent duplicate sends from double-clicks / retries within worker
  const inFlightSends = new Map<string, Promise<SendToOrcaResult>>()
  const recentSendRequests = new Map<string, { at: number; result: SendToOrcaResult }>()

  const currentModeState = (): PersistedModeState => (settings.demoMode ? demoState : liveState)
  // Demo rows for a key: the mode state first, then the demo work-view row (same names as the board).
  const demoTicketRow = (key: string) => currentModeState().tickets.find((t) => t.key === key) ?? (settings.demoMode ? demoWorkRowByKey(key) : undefined)

  const currentSecretStatus = (): SecretStatus => ({
    protection: secretProtection,
    configured: Object.fromEntries(PROVIDER_IDS.map((p) => [p, Boolean(secretCache[p])])) as SecretStatus['configured']
  })

  const logSafe = (msg: string) => {
    try {
      orca.log(sanitizeErrorMessage(msg, Object.values(secretCache).filter((x): x is string => Boolean(x))))
    } catch {
      // Ignore logging failures
    }
  }

  const promotePendingLegacyBindings = (): boolean => {
    const pending = liveState.pendingLegacyBindings
    if (!pending) return false
    let changed = false
    for (const p of PROVIDER_IDS) {
      const url = pending[p]
      if (!url || !secretCache[p] || secretReadState[p] !== 'loaded') continue
      liveState.secretBindings = liveState.secretBindings ?? {}
      if (!liveState.secretBindings[p]) {
        liveState.secretBindings[p] = url
      }
      delete pending[p]
      changed = true
    }
    if (Object.keys(pending).length === 0) {
      delete liveState.pendingLegacyBindings
    }
    return changed
  }

  const markSecretKnown = (p: ProviderId): boolean => {
    if (!liveState.secretKnown) return false
    if (liveState.secretKnown.includes(p)) return false
    liveState.secretKnown = [...liveState.secretKnown, p]
    return true
  }

  const handlePanel: typeof orca.panels.handle = ((
    name: string,
    fn: (input: unknown, ctx: unknown) => unknown
  ) =>
    orca.panels.handle(name as Parameters<typeof orca.panels.handle>[0], async (input, ctx) => {
      const out = await fn(input, ctx)
      return toJsonSafe(out === undefined ? null : out)
    })) as typeof orca.panels.handle

  const postPanel = (event: string, payload: unknown): void => {
    orca.panels.post(
      event as Parameters<typeof orca.panels.post>[0],
      toJsonSafe(payload === undefined ? null : payload) as Parameters<typeof orca.panels.post>[1]
    )
  }

  const refreshSecretProtection = async (): Promise<'os-keyring' | 'unavailable'> => {
    try {
      if (orca.host.has('secrets.protection')) {
        const prot = (await orca.host.call('secrets.protection', {})) as { status?: string }
        secretProtection = prot?.status === 'os-keyring' ? 'os-keyring' : 'unavailable'
      } else {
        secretProtection = 'os-keyring'
      }
    } catch {
      secretProtection = 'unavailable'
    }
    return secretProtection
  }

  const refreshSecrets = async (targetProviders: readonly ProviderId[] = PROVIDER_IDS): Promise<boolean> => {
    await refreshSecretProtection()

    let recovered = false
    for (const p of targetProviders) {
      const hadToken = Boolean(secretCache[p])
      const startGen = secretGen[p]
      try {
        const val = await orca.secrets.get(SECRET_KEYS[p])
        if (secretGen[p] !== startGen) continue
        if (typeof val === 'string' && val.trim()) {
          secretCache[p] = val.trim()
          secretReadState[p] = 'loaded'
          if (!hadToken) recovered = true
        } else {
          secretCache[p] = null
          secretReadState[p] = 'missing'
        }
      } catch {
        if (secretGen[p] !== startGen) continue
        secretCache[p] = null
        secretReadState[p] = 'error'
      }
    }
    return recovered
  }

  const needsSecretRetry = (p: ProviderId): boolean => {
    if (secretCache[p]) return false
    if (secretReadState[p] === 'error') return true
    if (liveState.secretBindings?.[p]) return true
    return Boolean(liveState.secretKnown?.includes(p))
  }

  const reconcileRecoveredSecrets = async (targetProviders: readonly ProviderId[]): Promise<void> => {
    let stateChanged = promotePendingLegacyBindings()
    for (const p of targetProviders) {
      if (secretCache[p] && markSecretKnown(p)) stateChanged = true
    }
    if (stateChanged) {
      await persistModeState('live')
    }
    syncProviderHealth()
  }

  const retryKeyringProtectionIfUnavailable = async (): Promise<void> => {
    if (secretProtection === 'os-keyring') return
    if ((await refreshSecretProtection()) === 'os-keyring') {
      const recovered = await refreshSecrets(PROVIDER_IDS)
      if (recovered) {
        await reconcileRecoveredSecrets(PROVIDER_IDS)
      } else {
        syncProviderHealth()
      }
    }
  }

  const retryUnreadSecrets = async (targetProviders: readonly ProviderId[]): Promise<void> => {
    await retryKeyringProtectionIfUnavailable()
    const toRetry = targetProviders.filter((p) => isProviderEnabled(p, settings) && needsSecretRetry(p))
    if (toRetry.length === 0) return
    const recovered = await refreshSecrets(toRetry)
    if (recovered) {
      await reconcileRecoveredSecrets(toRetry)
    }
  }

  const isProviderEnabled = (p: ProviderId, s: DeliverySettings): boolean => {
    if (p === 'kerjan') return s.kerjanEnabled
    if (p === 'gitlab') return s.gitlabEnabled
    if (p === 'jenkins') return s.jenkinsEnabled
    if (p === 'jira') return s.jiraEnabled
    if (p === 'linear') return s.linearEnabled
    return s.githubEnabled
  }

  const persistModeState = async (mode: 'live' | 'demo'): Promise<void> => {
    try {
      const key = mode === 'demo' ? DEMO_STORAGE_KEY : LIVE_STORAGE_KEY
      const payload = toJsonSafe(trimForPersistence(mode === 'demo' ? demoState : liveState))
      await orca.storage.set(key, payload as unknown as Parameters<typeof orca.storage.set>[1])
    } catch (err) {
      logSafe(`Failed to save ${mode} state: ${sanitizeErrorMessage(err)}`)
    }
  }

  const buildSnapshot = (): AppSnapshot => {
    const mode = settings.demoMode ? 'demo' : 'live'
    const state = currentModeState()
    const unreadCount = state.events.filter((e) => e.unread).length
    const updateAvailable =
      settings.checkForUpdates && !settings.demoMode
        ? buildUpdateAvailable(updateCheck, APP_VERSION)
        : null
    return boundSnapshotForResult({
      version: APP_VERSION,
      versionLabel: APP_VERSION_LABEL,
      brand: APP_BRAND,
      mode,
      revision,
      settings: { ...settings },
      paused: state.paused,
      polling: poller.isRunning(),
      nextPollAt: state.paused ? null : nextPollAt,
      lastPollAt: state.lastPollAt,
      unreadCount,
      events: state.events,
      tickets: state.tickets,
      links: state.links,
      providers: state.providerHealth,
      secretStatus: currentSecretStatus(),
      recentNotifications: recentNotifications.slice(0, 5),
      ...(updateAvailable ? { updateAvailable } : {})
    })
  }

  const updateStatusBar = async (): Promise<void> => {
    if (!orca.host.has('statusBar.update')) return
    const state = currentModeState()
    const unread = state.events.filter((e) => e.unread).length
    const hasError = PROVIDER_IDS.some(
      (p) => state.providerHealth[p].state === 'error' || state.providerHealth[p].state === 'backoff'
    )
    let tone: StatusBarTone = 'neutral'
    if (hasError) tone = 'warning'
    else if (unread > 0) tone = 'accent'

    const parts = [`${APP_BRAND} ${APP_VERSION_LABEL}`]
    if (settings.demoMode) parts.push('demo mode')
    if (state.paused) parts.push('polling paused')
    parts.push(unread > 0 ? `${unread} unread` : 'no unread activity')
    if (hasError) parts.push('a source has a problem')

    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text: unread > 0 ? String(unread) : '0',
        tone,
        tooltip: parts.join(' · ')
      })
    } catch {
      // Status bar may not be present in headless/test hosts
    }
  }

  // M2: Always emit lightweight change signal (<< 256 KiB post cap) so panel fetches bounded snapshot cleanly
  const broadcastState = async (): Promise<void> => {
    revision += 1
    const state = currentModeState()
    const signal: StateChangedSignal = {
      mode: settings.demoMode ? 'demo' : 'live',
      revision,
      unreadCount: state.events.filter((e) => e.unread).length,
      lastPollAt: state.lastPollAt,
      polling: poller.isRunning()
    }
    try {
      postPanel('delivery.changed', signal)
    } catch {
      // No open panels
    }
    await updateStatusBar()
  }

  const emitNotifications = async (newEvents: ActivityEvent[]): Promise<void> => {
    if (newEvents.length === 0) return
    recentNotifications = [...newEvents, ...recentNotifications].slice(0, 8)
    const bounded = boundNotifyEventsForPost(newEvents)
    if (bounded.length > 0) {
      try {
        postPanel('delivery.notify', { events: bounded })
      } catch {
        // No open panels
      }
    }
    if (settings.desktopNotifications && !settings.demoMode && orca.host.has('notifications.show')) {
      const top = newEvents[0]
      const title =
        newEvents.length > 1
          ? `${APP_BRAND}: ${newEvents.length} new activity`
          : `${APP_BRAND} · ${top.ticketKey ?? top.provider}`
      try {
        await orca.host.call('notifications.show', {
          title,
          body: `${formatEventTitle(top)} (${top.author})`
        })
      } catch {
        // Notification refused/unavailable
      }
    }
  }

  const isConfigurableUrlProvider = (p: ProviderId): boolean =>
    p === 'kerjan' || p === 'gitlab' || p === 'jenkins' || p === 'jira'

  const normalizeBindingUrl = (s: DeliverySettings, p: ProviderId): string | null => {
    if (p === 'kerjan') {
      return validateServiceUrl(s.kerjanUrl, {
        allowLocalHttp: s.allowLocalHttp,
        allowPrivateHttp: s.allowPrivateHttp,
        label: 'Kerjan MCP URL'
      }).url ?? null
    }
    if (p === 'gitlab') {
      return validateServiceUrl(s.gitlabUrl, {
        allowLocalHttp: s.allowLocalHttp,
        allowPrivateHttp: s.allowPrivateHttp,
        label: 'GitLab URL'
      }).url ?? null
    }
    if (p === 'jenkins') {
      return validateServiceUrl(s.jenkinsUrl, {
        allowLocalHttp: s.allowLocalHttp,
        allowPrivateHttp: s.allowPrivateHttp,
        label: 'Jenkins URL'
      }).url ?? null
    }
    if (p === 'jira') {
      return validateServiceUrl(s.jiraUrl, {
        httpsOnly: true,
        label: 'Jira URL'
      }).url ?? null
    }
    return null
  }

  const getTokenBindingError = (p: ProviderId, s: DeliverySettings = settings): string | null => {
    if (!isConfigurableUrlProvider(p) || !secretCache[p]) return null
    const currentUrl = normalizeBindingUrl(s, p)
    if (!currentUrl) return null
    const boundUrl = liveState.secretBindings?.[p]
    if (boundUrl && boundUrl === currentUrl) return null
    if (boundUrl) {
      return `The saved ${PROVIDER_NAMES[p]} token is bound to ${boundUrl}. Replace the token to authorize ${currentUrl}.`
    }
    return `The saved ${PROVIDER_NAMES[p]} token is not authorized for ${currentUrl}. Replace the token to authorize it.`
  }

  const makeRunners = (): Record<ProviderId, ProviderRunner> => {
    const guardConfigured = (
      p: ProviderId,
      base: (s: DeliverySettings, hasSecret: boolean) => { ok: boolean; reason?: string }
    ) => (s: DeliverySettings, hasSecret: boolean) => {
      const cfg = base(s, hasSecret)
      if (!cfg.ok) return cfg
      const bindErr = getTokenBindingError(p, s)
      if (bindErr) return { ok: false, reason: bindErr }
      return cfg
    }

    const guardFetch = (p: ProviderId, fn: () => ReturnType<ProviderRunner['fetch']>) => () => {
      const bindErr = getTokenBindingError(p, settings)
      if (bindErr) return Promise.reject(new Error(bindErr))
      return fn()
    }

    return {
      kerjan: {
        id: 'kerjan',
        isEnabled: (s) => s.kerjanEnabled,
        isConfigured: guardConfigured('kerjan', validateKerjanConfig),
        fetch: guardFetch('kerjan', () => {
          const previousTickets = new Map<string, { state: string; updatedAt: number }>()
          for (const t of liveState.tickets) {
            if (providerOfTicketKey(t.key) === 'kerjan') {
              previousTickets.set(t.key, { state: t.state, updatedAt: t.updatedAt })
            }
          }
          const detailBaselinedKeys = new Set<string>()
          for (const s of liveState.baselineScopes ?? []) {
            if (s.startsWith('kerjan:detail:')) detailBaselinedKeys.add(s.slice('kerjan:detail:'.length))
          }
          return fetchKerjanMcp({
            settings,
            token: secretCache.kerjan,
            assigneeCache: kerjanAssigneeCache,
            previousTickets,
            detailBaselinedKeys
          })
        })
      },
      gitlab: {
        id: 'gitlab',
        isEnabled: (s) => s.gitlabEnabled,
        isConfigured: guardConfigured('gitlab', validateGitLabConfig),
        fetch: guardFetch('gitlab', () => {
          const eventReposByLower = new Map<string, string>()
          const knownByLower = new Map<string, string>()
          for (const ev of liveState.events) {
            if (ev.provider === 'gitlab' && ev.repo) {
              const lower = ev.repo.toLowerCase()
              if (!eventReposByLower.has(lower)) eventReposByLower.set(lower, ev.repo)
              if (!knownByLower.has(lower)) knownByLower.set(lower, ev.repo)
            }
          }
          for (const s of liveState.baselineScopes ?? []) {
            if (s.startsWith('gitlab:')) {
              const lastColon = s.lastIndexOf(':')
              if (lastColon > 'gitlab:'.length) {
                const repo = s.slice('gitlab:'.length, lastColon)
                const lower = repo.toLowerCase()
                if (!knownByLower.has(lower)) knownByLower.set(lower, repo)
              }
            }
          }
          return fetchGitLab({
            settings,
            token: secretCache.gitlab,
            cache: gitlabCache,
            knownRepos: Array.from(knownByLower.values()),
            knownEventRepos: Array.from(eventReposByLower.values())
          })
        })
      },
      jenkins: {
        id: 'jenkins',
        isEnabled: (s) => s.jenkinsEnabled,
        isConfigured: guardConfigured('jenkins', validateJenkinsConfig),
        fetch: guardFetch('jenkins', async () => {
          const res = await fetchJenkins({ settings, token: secretCache.jenkins })
          return {
            ...res,
            events: markSelfStartedJenkinsEvents(res.events, liveState.selfStartedJenkinsBuilds)
          }
        })
      },
      jira: {
        id: 'jira',
        isEnabled: (s) => s.jiraEnabled,
        isConfigured: guardConfigured('jira', validateJiraConfig),
        fetch: guardFetch('jira', () => {
          const previousTickets = new Map<string, { state: string; updatedAt: number }>()
          for (const t of liveState.tickets) {
            if (providerOfTicketKey(t.key) === 'jira') {
              previousTickets.set(t.key, { state: t.state, updatedAt: t.updatedAt })
            }
          }
          const previousEvents = new Map<string, { title: string; author: string; stateLabel?: string; stateTone?: ActivityEvent['stateTone'] }>()
          for (const ev of liveState.events) {
            if (ev.provider === 'jira' && ev.kind === 'status') {
              previousEvents.set(ev.id, { title: ev.title, author: ev.author, stateLabel: ev.stateLabel, stateTone: ev.stateTone })
            }
          }
          return fetchJira({ settings, token: secretCache.jira, accountCache: jiraAccountCache, previousTickets, previousEvents })
        })
      },
      linear: {
        id: 'linear',
        isEnabled: (s) => s.linearEnabled,
        isConfigured: (s, hasSecret) => validateLinearConfig(s, hasSecret),
        fetch: () => {
          const previousTickets = new Map<string, { state: string; updatedAt: number }>()
          for (const t of liveState.tickets) {
            if (providerOfTicketKey(t.key) === 'linear') {
              previousTickets.set(t.key, { state: t.state, updatedAt: t.updatedAt })
            }
          }
          const previousEvents = new Map<string, { title: string; author: string; stateLabel?: string; stateTone?: ActivityEvent['stateTone'] }>()
          for (const ev of liveState.events) {
            if (ev.provider === 'linear' && ev.kind === 'status') {
              previousEvents.set(ev.id, { title: ev.title, author: ev.author, stateLabel: ev.stateLabel, stateTone: ev.stateTone })
            }
          }
          return fetchLinear({ settings, token: secretCache.linear, previousTickets, previousEvents })
        }
      },
      github: {
        id: 'github',
        isEnabled: (s) => s.githubEnabled,
        isConfigured: (s, hasSecret) => validateGitHubConfig(s, hasSecret),
        fetch: () => fetchGitHub({ settings, token: secretCache.github, cache: githubCache })
      }
    }
  }

  const clearUpdateCheckTimer = () => {
    if (updateCheckTimer) {
      clearTimeout(updateCheckTimer)
      updateCheckTimer = null
    }
  }

  const scheduleNextUpdateCheck = () => {
    clearUpdateCheckTimer()
    if (disposed || !settings.checkForUpdates || settings.demoMode) return
    const waitMs =
      updateCheck.lastCheckAt === null
        ? 0
        : Math.max(0, Math.min(UPDATE_CHECK_INTERVAL_MS, updateCheck.lastCheckAt + UPDATE_CHECK_INTERVAL_MS - Date.now()))
    if (waitMs === 0) return
    updateCheckTimer = setTimeout(() => {
      updateCheckTimer = null
      void runUpdateCheckIfDue()
    }, waitMs)
    if (typeof updateCheckTimer === 'object' && updateCheckTimer && 'unref' in updateCheckTimer) {
      updateCheckTimer.unref()
    }
  }

  const runUpdateCheckIfDue = async (): Promise<void> => {
    if (disposed || updateCheckInFlight || !settings.checkForUpdates || settings.demoMode) return
    const now = Date.now()
    if (!shouldRunUpdateCheck(updateCheck, now)) {
      scheduleNextUpdateCheck()
      return
    }
    updateCheckInFlight = true
    const controller = new AbortController()
    updateCheckAbort = controller
    const prevAvailable = buildUpdateAvailable(updateCheck, APP_VERSION)
    try {
      const res = await checkLatestRelease({ signal: controller.signal })
      if (disposed || controller.signal.aborted || !settings.checkForUpdates || settings.demoMode) return
      const nextStored: StoredUpdateCheck = {
        lastCheckAt: now,
        latestVersion: res.ok ? res.latestVersion : updateCheck.latestVersion
      }
      updateCheck = nextStored
      try {
        await orca.storage.set(
          UPDATE_CHECK_STORAGE_KEY,
          toJsonSafe(nextStored) as unknown as Parameters<typeof orca.storage.set>[1]
        )
      } catch {
        // Silent: never affect polling or source health
      }
      if (disposed || !settings.checkForUpdates || settings.demoMode) return
      const nextAvailable = buildUpdateAvailable(updateCheck, APP_VERSION)
      if ((prevAvailable?.version ?? null) !== (nextAvailable?.version ?? null)) {
        try {
          await broadcastState()
        } catch {
          // Silent
        }
      }
    } catch {
      // Silent
    } finally {
      if (updateCheckAbort === controller) updateCheckAbort = null
      updateCheckInFlight = false
      if (!disposed) scheduleNextUpdateCheck()
    }
  }

  const syncUpdateCheckPolicy = () => {
    if (!settings.checkForUpdates || settings.demoMode) {
      clearUpdateCheckTimer()
      updateCheckAbort?.abort()
      updateCheckAbort = null
      return
    }
    if (shouldRunUpdateCheck(updateCheck)) {
      void runUpdateCheckIfDue()
    } else {
      scheduleNextUpdateCheck()
    }
  }

  const clearTimer = () => {
    if (activeTimer) {
      clearTimeout(activeTimer)
      activeTimer = null
    }
  }

  const scheduleNextPoll = () => {
    clearTimer()
    if (disposed) return
    const state = currentModeState()
    if (state.paused) {
      nextPollAt = null
      return
    }
    const waitMs = settings.pollIntervalSec * 1000
    nextPollAt = Date.now() + waitMs
    activeTimer = setTimeout(() => {
      void runPoll(false).catch((err) => {
        logWorkerError('scheduled poll failed', err)
        if (!disposed && activePollKind === 'none') scheduleNextPoll()
      })
    }, waitMs)
  }

  const drainQueuedOrSchedule = () => {
    if (disposed) {
      queuedFullPoll = null
      return
    }
    const pending = queuedFullPoll
    queuedFullPoll = null
    if (pending && pending.epoch === modeEpoch && (pending.manual || !currentModeState().paused)) {
      void runPoll(pending.manual).catch((err) => {
        logWorkerError('queued poll failed', err)
        if (!disposed && activePollKind === 'none') scheduleNextPoll()
      })
      return
    }
    scheduleNextPoll()
  }

  const ensureDemoSeeded = () => {
    if (demoState.events.length === 0 && demoState.tickets.length === 0) {
      const seed = createDemoDataset()
      demoState.tickets = seed.tickets
      demoState.events = seed.events
      demoState.links = seed.links
      demoState.providerHealth = seed.providers
      demoState.baselineDone = [...PROVIDER_IDS]
      demoState.lastPollAt = Date.now()
      demoState.datasetVersion = DEMO_DATASET_VERSION
    }
  }

  const runPoll = async (manual: boolean): Promise<AppSnapshot> => {
    if (disposed) return buildSnapshot()
    if (settings.demoMode) {
      let scheduled = false
      try {
        ensureDemoSeeded()
        // L8: Continue persisted demoSeq across worker restarts (skip already-present IDs too).
        if (manual || demoState.demoSeq === 0) {
          let nextEv: ActivityEvent | null = null
          let advanced = false
          for (let attempt = 0; attempt < 10; attempt++) {
            const candidate = createDemoFollowUpEvent(demoState.demoSeq)
            if (!candidate) break
            if (!demoState.events.some((e) => e.id === candidate.id)) {
              nextEv = candidate
              break
            }
            demoState.demoSeq += 1
            advanced = true
          }
          if (nextEv) {
            demoState.demoSeq += 1
            demoState.events = [nextEv, ...demoState.events]
            if (nextEv.ticketKey === 'DEMO-102' && nextEv.stateLabel === 'Approved') {
              demoState.tickets = demoState.tickets.map((t) =>
                t.key === 'DEMO-102' && t.mr
                  ? { ...t, mr: { ...t.mr, reviewLabel: 'Approved', reviewTone: 'green' }, updatedAt: nextEv.timestamp }
                  : t
              )
            }
            demoState.lastPollAt = Date.now()
            await persistModeState('demo')
            try {
              await emitNotifications([nextEv])
            } catch (err) {
              logWorkerError('demo notification failed', err)
            }
          } else {
            demoState.lastPollAt = Date.now()
            if (advanced) await persistModeState('demo')
          }
        }
        if (!disposed) {
          scheduleNextPoll()
          scheduled = true
        }
        try {
          await broadcastState()
        } catch (err) {
          logWorkerError('demo broadcast failed', err)
        }
      } finally {
        if (!scheduled && !disposed) scheduleNextPoll()
      }
      return buildSnapshot()
    }

    if (poller.isRunning()) {
      if (activePollKind === 'single' && !disposed) {
        queuedFullPoll = { manual: Boolean(queuedFullPoll?.manual || manual), epoch: modeEpoch }
      } else {
        scheduleNextPoll()
      }
      return buildSnapshot()
    }

    await retryUnreadSecrets(PROVIDER_IDS)

    // Re-check lifecycle, mode, pause, and single-flight after awaiting keyring reads.
    if (disposed) return buildSnapshot()
    if (settings.demoMode) {
      scheduleNextPoll()
      return buildSnapshot()
    }
    if (!manual && currentModeState().paused) {
      scheduleNextPoll()
      return buildSnapshot()
    }
    if (poller.isRunning()) {
      if (activePollKind === 'single' && !disposed) {
        queuedFullPoll = { manual: Boolean(queuedFullPoll?.manual || manual), epoch: modeEpoch }
      } else {
        scheduleNextPoll()
      }
      return buildSnapshot()
    }

    activePollKind = 'full'
    let scheduled = false
    try {
      const res = await poller.runOnce({
        manual,
        now: Date.now(),
        settings,
        hasSecret: Object.fromEntries(PROVIDER_IDS.map((p) => [p, Boolean(secretCache[p])])) as Record<ProviderId, boolean>,
        extraSecrets: Object.values(secretCache).filter((x): x is string => Boolean(x)),
        runners: makeRunners(),
        state: liveState
      })

      if (res.skipped) {
        return buildSnapshot()
      }

      await persistModeState('live')
      if (res.newEvents.length > 0) {
        try {
          await emitNotifications(res.newEvents)
        } catch (err) {
          logWorkerError('notification failed', err)
        }
      }
      activePollKind = 'none'
      if (!disposed) {
        scheduleNextPoll()
        scheduled = true
      }
      try {
        await broadcastState()
      } catch (err) {
        logWorkerError('broadcast failed', err)
      }
    } catch (err) {
      logWorkerError('full poll failed', err)
      activePollKind = 'none'
      if (!disposed) {
        scheduleNextPoll()
        scheduled = true
      }
      try {
        await broadcastState()
      } catch (bErr) {
        logWorkerError('failed-poll broadcast failed', bErr)
      }
    } finally {
      activePollKind = 'none'
      if (!scheduled && !disposed) {
        scheduleNextPoll()
      }
    }
    return buildSnapshot()
  }

  const applyConnectionChanges = (changedProviders: readonly ProviderId[]): void => {
    for (const p of changedProviders) {
      workViewCache.clearProvider(p)
      ticketDetailCache.clearProvider(p)
      if (p === 'github') {
        poller.bumpGeneration('github')
        githubCache.clear()
      } else {
        poller.resetProvider(p)
        if (p === 'gitlab') gitlabCache.clear()
        if (p === 'kerjan') {
          kerjanAssigneeCache.clear()
          kerjanSearchIndex.clear()
        }
        if (p === 'jira') jiraAccountCache.clear()
      }
      markProviderNeedsCheck(p)
    }
  }

  const clearProviderTokenData = (p: ProviderId): void => {
    poller.resetProvider(p)
    workViewCache.clearProvider(p)
    ticketDetailCache.clearProvider(p)
    if (p === 'gitlab') gitlabCache.clear()
    if (p === 'github') githubCache.clear()
    if (p === 'kerjan') {
      kerjanAssigneeCache.clear()
      kerjanSearchIndex.clear()
    }
    if (p === 'jira') jiraAccountCache.clear()
    liveState.events = liveState.events.filter((e) => e.provider !== p)
    liveState.tickets = liveState.tickets.filter((t) => providerOfTicketKey(t.key) !== p)
    liveState.unreadIds = liveState.events.filter((e) => e.unread).map((e) => e.id)
    liveState.seenIds[p] = []
    if (liveState.seenUpTo) {
      delete liveState.seenUpTo[p]
      if (Object.keys(liveState.seenUpTo).length === 0) delete liveState.seenUpTo
    }
    liveState.baselineDone = liveState.baselineDone.filter((x) => x !== p)
    liveState.baselineScopes = (liveState.baselineScopes ?? []).filter((s) => !s.startsWith(`${p}:`))
    liveState.providerHealth[p].itemCount = 0
    liveState.providerHealth[p].baselineDone = false
    recentNotifications = recentNotifications.filter((e) => e.provider !== p)
    markProviderNeedsCheck(p)
  }

  const markProviderNeedsCheck = (p: ProviderId): void => {
    const h = liveState.providerHealth[p]
    h.lastSuccessAt = null
    h.nextRetryAt = null
    h.consecutiveErrors = 0
    h.lastError = null
    h.notice = null
    if (h.state === 'ok' || h.state === 'backoff' || h.state === 'error') {
      h.state = 'ready'
    }
  }

  const changedConnectionProviders = (prev: DeliverySettings, next: DeliverySettings): ProviderId[] => {
    const httpFlagsChanged =
      next.allowLocalHttp !== prev.allowLocalHttp || next.allowPrivateHttp !== prev.allowPrivateHttp
    const isHttp = (u: string) => u.trim().toLowerCase().startsWith('http://')
    const out: ProviderId[] = []
    if (
      next.kerjanUrl !== prev.kerjanUrl ||
      next.kerjanProject !== prev.kerjanProject ||
      (httpFlagsChanged && (isHttp(next.kerjanUrl) || isHttp(prev.kerjanUrl)))
    ) {
      out.push('kerjan')
    }
    if (
      next.gitlabUrl !== prev.gitlabUrl ||
      next.gitlabProjects !== prev.gitlabProjects ||
      (httpFlagsChanged && (isHttp(next.gitlabUrl) || isHttp(prev.gitlabUrl)))
    ) {
      out.push('gitlab')
    }
    if (
      next.jenkinsUrl !== prev.jenkinsUrl ||
      next.jenkinsJobs !== prev.jenkinsJobs ||
      next.jenkinsUsername !== prev.jenkinsUsername ||
      next.fetchBuildLogs !== prev.fetchBuildLogs ||
      (httpFlagsChanged && (isHttp(next.jenkinsUrl) || isHttp(prev.jenkinsUrl)))
    ) {
      out.push('jenkins')
    }
    if (
      next.jiraUrl !== prev.jiraUrl ||
      next.jiraEmail !== prev.jiraEmail ||
      next.jiraProjects !== prev.jiraProjects
    ) {
      out.push('jira')
    }
    if (next.linearTeams !== prev.linearTeams) {
      out.push('linear')
    }
    if (
      next.githubRepos !== prev.githubRepos ||
      next.githubIssuesEnabled !== prev.githubIssuesEnabled ||
      next.githubPullsEnabled !== prev.githubPullsEnabled ||
      next.githubActionsEnabled !== prev.githubActionsEnabled
    ) {
      out.push('github')
    }
    return out
  }

  const syncProviderHealth = (runners = makeRunners()): boolean => {
    let needsHttpsNotice = false
    for (const p of PROVIDER_IDS) {
      if (!runners[p].isEnabled(settings)) {
        liveState.providerHealth[p].state = 'disabled'
        liveState.providerHealth[p].lastError = null
        liveState.providerHealth[p].notice = null
        liveState.providerHealth[p].nextRetryAt = null
      } else {
        const cfg = runners[p].isConfigured(settings, Boolean(secretCache[p]))
        if (!cfg.ok) {
          liveState.providerHealth[p].state = 'unconfigured'
          liveState.providerHealth[p].lastError =
            !secretCache[p] && needsSecretRetry(p)
              ? KEYRING_READ_ERROR
              : (cfg.reason ?? null)
          liveState.providerHealth[p].notice = null
          liveState.providerHealth[p].nextRetryAt = null
          if (cfg.reason && /HTTPS/i.test(cfg.reason)) needsHttpsNotice = true
        } else if (
          liveState.providerHealth[p].state === 'disabled' ||
          liveState.providerHealth[p].state === 'unconfigured' ||
          (liveState.providerHealth[p].lastSuccessAt === null && liveState.providerHealth[p].consecutiveErrors === 0)
        ) {
          liveState.providerHealth[p].state = liveState.providerHealth[p].lastSuccessAt ? 'ok' : 'ready'
          liveState.providerHealth[p].lastError = null
        }
      }
    }
    return needsHttpsNotice
  }

  const loadAll = async (): Promise<void> => {
    try {
      const rawSettings = await orca.settings.get()
      settings = coerceSettings(rawSettings as Record<string, unknown>)
    } catch {
      settings = { ...DEFAULT_SETTINGS }
    }

    await refreshSecrets()

    try {
      liveState = normalizeLoadedState(await orca.storage.get(LIVE_STORAGE_KEY))
      poller.seedFromPersisted(liveState)
    } catch {
      liveState = createEmptyModeState()
    }
    // One-time upgrade from v0.2.1 stores lacking baselineScopes: seed only Issues scopes
    // for repos saved in githubRepos when GitHub was already baselined. An explicit empty
    // array means already migrated / token replaced and must never be re-seeded.
    if (liveState.baselineScopes === undefined) {
      if (liveState.baselineDone.includes('github')) {
        liveState.baselineScopes = parseGitHubRepos(settings.githubRepos).map((r) => `github:${r}:issues`)
        await persistModeState('live')
      } else {
        liveState.baselineScopes = []
      }
    }
    // One-time upgrade for legacy GitLab baselineDone stores without per-project gitlab:* scopes:
    // seed only repos that already produced GitLab events so healthy repos keep notifying while
    // inaccessible or newly recovered projects are silently baselined without flooding.
    if (
      liveState.baselineDone.includes('gitlab') &&
      !liveState.baselineScopes.some((s) => s.startsWith('gitlab:'))
    ) {
      const seenRepos = new Set<string>()
      for (const ev of liveState.events) {
        if (ev.provider === 'gitlab' && ev.repo) seenRepos.add(ev.repo.toLowerCase())
      }
      if (seenRepos.size > 0) {
        liveState.baselineScopes = [
          ...liveState.baselineScopes,
          ...Array.from(seenRepos).map((r) => `gitlab:${r}:mr`)
        ]
        await persistModeState('live')
      }
    }
    // One-time upgrade from v0.2.4 stores: Jira and Linear did not emit jira:ticket:<KEY> /
    // linear:ticket:<IDENTIFIER> yet. Seed only those ticket IDs into seenIds once so existing
    // tickets stay silent while read state, follows, links, and new comments/status changes
    // that arrived during the upgrade remain intact.
    let ticketIdsMigrated = false
    for (const p of ['jira', 'linear'] as const) {
      const marker = `${p}:v030:ticket-ids`
      if (liveState.baselineDone.includes(p) && !liveState.baselineScopes.includes(marker)) {
        const seenSet = new Set(liveState.seenIds[p])
        const prefix = p === 'jira' ? 'jira:ticket:' : 'linear:ticket:'
        const stripRe = p === 'jira' ? /^JIRA:/i : /^LINEAR:/i
        for (const t of liveState.tickets) {
          if (providerOfTicketKey(t.key) === p) {
            const raw = t.key.replace(stripRe, '')
            if (raw) seenSet.add(`${prefix}${raw}`)
          }
        }
        for (const ev of liveState.events) {
          if (ev.provider === p && ev.ticketKey) {
            const raw = ev.ticketKey.replace(stripRe, '')
            if (raw) seenSet.add(`${prefix}${raw}`)
          }
        }
        liveState.seenIds[p] = Array.from(seenSet)
        liveState.baselineScopes = [...liveState.baselineScopes, marker]
        ticketIdsMigrated = true
      }
    }
    if (ticketIdsMigrated) {
      await persistModeState('live')
    }

    try {
      demoState = normalizeLoadedState(await orca.storage.get(DEMO_STORAGE_KEY))
    } catch {
      demoState = createEmptyModeState()
    }
    const upgradedDemo = upgradeDemoState(demoState)
    if (upgradedDemo !== demoState) {
      const hadData = demoState.events.length > 0 || demoState.tickets.length > 0
      demoState = upgradedDemo
      if (hadData) await persistModeState('demo')
    }

    if (settings.demoMode) {
      ensureDemoSeeded()
    }

    // Initialize secretKnown once for legacy states lacking the field.
    let liveDirty = false
    if (liveState.secretKnown === undefined) {
      const known = new Set<ProviderId>()
      for (const p of PROVIDER_IDS) {
        if (
          secretReadState[p] === 'loaded' ||
          Boolean(liveState.secretBindings?.[p]) ||
          liveState.providerHealth[p].lastSuccessAt !== null ||
          liveState.baselineDone.includes(p)
        ) {
          known.add(p)
        }
      }
      liveState.secretKnown = Array.from(known)
      liveDirty = true
    } else {
      for (const p of PROVIDER_IDS) {
        if (secretReadState[p] === 'loaded' && markSecretKnown(p)) liveDirty = true
      }
    }

    // One-time legacy migration: bind pre-existing saved tokens ONLY when secretBindings has never
    // been present on the loaded state. Never delete existing bindings during load (only deleteSecret
    // removes a binding). If keyring read failed or returned null at upgrade time, snapshot the
    // loaded URL into pendingLegacyBindings so later URL changes never bind the old token.
    if (liveState.secretBindings === undefined) {
      const nextBindings: Partial<Record<ProviderId, string>> = {}
      const pendingBindings: Partial<Record<ProviderId, string>> = {}
      for (const p of PROVIDER_IDS) {
        if (!isConfigurableUrlProvider(p)) continue
        const curUrl = normalizeBindingUrl(settings, p)
        if (secretReadState[p] === 'loaded' && secretCache[p]) {
          if (curUrl) nextBindings[p] = curUrl
        } else if (curUrl && (secretReadState[p] === 'error' || liveState.secretKnown?.includes(p))) {
          pendingBindings[p] = curUrl
        }
      }
      liveState.secretBindings = nextBindings
      if (Object.keys(pendingBindings).length > 0) {
        liveState.pendingLegacyBindings = pendingBindings
      }
      liveDirty = true
    } else if (promotePendingLegacyBindings()) {
      liveDirty = true
    }

    if (liveDirty) {
      await persistModeState('live')
    }

    try {
      updateCheck = normalizeStoredUpdateCheck(await orca.storage.get(UPDATE_CHECK_STORAGE_KEY))
    } catch {
      updateCheck = createEmptyUpdateCheck()
    }

    syncProviderHealth()

    scheduleNextPoll()
    await broadcastState()
    // Fire-and-forget update check: never delays startup or polling.
    syncUpdateCheckPolicy()
  }

  const initPromise = loadAll()
  const ensureReady = async () => { await initPromise }

  // Commands
  orca.commands.register('delivery-desk.refresh', async () => {
    await ensureReady()
    const snap = await runPoll(true)
    return `${APP_BRAND} ${APP_VERSION_LABEL}: checked. ${snap.unreadCount} unread.`
  })

  const applyPaused = async (paused: boolean): Promise<AppSnapshot> => {
    const state = currentModeState()
    state.paused = paused
    if (state.paused) {
      queuedFullPoll = null
      modeEpoch += 1
    }
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    scheduleNextPoll()
    await broadcastState()
    return buildSnapshot()
  }

  orca.commands.register('delivery-desk.togglePause', async () => {
    await ensureReady()
    const snap = await applyPaused(!currentModeState().paused)
    return snap.paused ? `${APP_BRAND}: polling paused.` : `${APP_BRAND}: polling resumed.`
  })

  orca.commands.register('delivery-desk.status', async () => {
    await ensureReady()
    const snap = buildSnapshot()
    const pStatus = PROVIDER_IDS
      .map((p) => `${p}=${snap.providers[p].state}`)
      .join(', ')
    return `${APP_BRAND} ${APP_VERSION_LABEL} (${snap.mode}): ${snap.unreadCount} unread, polling ${snap.paused ? 'paused' : snap.settings.pollIntervalSec + ' s'} [${pStatus}]`
  })

  // Panel handlers
  handlePanel('delivery.getState', async () => {
    await ensureReady()
    await retryKeyringProtectionIfUnavailable()
    return buildSnapshot()
  })

  handlePanel('delivery.pollNow', async () => {
    await ensureReady()
    return runPoll(true)
  })

  handlePanel('delivery.pollProvider', async (input): Promise<ProviderPollResult> => {
    await ensureReady()
    const provider = input?.provider
    if (!isProviderId(provider)) {
      return {
        ok: false,
        code: 'invalid_provider',
        message: 'Invalid data source.',
        snapshot: buildSnapshot()
      }
    }
    if (settings.demoMode) {
      const now = Date.now()
      demoState.providerHealth[provider].lastAttemptAt = now
      demoState.providerHealth[provider].lastSuccessAt = now
      await persistModeState('demo')
      await broadcastState()
      return {
        ok: true,
        code: 'demo',
        message: `Demo mode: ${PROVIDER_NAMES[provider]} check simulated locally. No real server was contacted.`,
        snapshot: buildSnapshot()
      }
    }
    if (poller.isRunning()) {
      return {
        ok: false,
        code: 'busy',
        message: 'A check is already in progress. Wait for it to finish.',
        snapshot: buildSnapshot()
      }
    }
    const runners = makeRunners()
    const runner = runners[provider]
    if (!runner.isEnabled(settings)) {
      return {
        ok: false,
        code: 'disabled',
        message: `${PROVIDER_NAMES[provider]} is disabled. Turn it on and save settings first.`,
        snapshot: buildSnapshot()
      }
    }
    await retryUnreadSecrets([provider])
    // Re-check lifecycle, mode, single-flight, and enablement after awaiting keyring read.
    if (disposed) {
      return { ok: false, code: 'failed', message: 'Worker stopped.', snapshot: buildSnapshot() }
    }
    if (settings.demoMode) {
      drainQueuedOrSchedule()
      return {
        ok: true,
        code: 'demo',
        message: `Demo mode: ${PROVIDER_NAMES[provider]} check simulated locally. No real server was contacted.`,
        snapshot: buildSnapshot()
      }
    }
    if (poller.isRunning()) {
      return {
        ok: false,
        code: 'busy',
        message: 'A check is already in progress. Wait for it to finish.',
        snapshot: buildSnapshot()
      }
    }
    if (!runner.isEnabled(settings)) {
      drainQueuedOrSchedule()
      return {
        ok: false,
        code: 'disabled',
        message: `${PROVIDER_NAMES[provider]} is disabled. Turn it on and save settings first.`,
        snapshot: buildSnapshot()
      }
    }
    const cfg = runner.isConfigured(settings, Boolean(secretCache[provider]))
    if (!cfg.ok) {
      const reason = !secretCache[provider] && needsSecretRetry(provider)
        ? KEYRING_READ_ERROR
        : (cfg.reason ?? `${PROVIDER_NAMES[provider]} configuration is incomplete.`)
      liveState.providerHealth[provider].state = 'unconfigured'
      liveState.providerHealth[provider].lastError = reason
      liveState.providerHealth[provider].nextRetryAt = null
      await broadcastState()
      return {
        ok: false,
        code: 'unconfigured',
        message: reason,
        snapshot: buildSnapshot()
      }
    }

    activePollKind = 'single'
    try {
      const res = await poller.runOnce({
        manual: true,
        now: Date.now(),
        targetProviders: [provider],
        settings,
        hasSecret: Object.fromEntries(PROVIDER_IDS.map((p) => [p, Boolean(secretCache[p])])) as Record<ProviderId, boolean>,
        extraSecrets: Object.values(secretCache).filter((x): x is string => Boolean(x)),
        runners,
        state: liveState
      })

      if (res.skipped) {
        return {
          ok: false,
          code: 'busy',
          message: 'A check is already in progress. Wait for it to finish.',
          snapshot: buildSnapshot()
        }
      }

      await persistModeState('live')
      if (res.newEvents.length > 0) {
        try {
          await emitNotifications(res.newEvents)
        } catch (err) {
          logWorkerError('single check notification failed', err)
        }
      }
      if (!disposed && !queuedFullPoll && !currentModeState().paused && (nextPollAt === null || nextPollAt <= Date.now())) {
        scheduleNextPoll()
      }
      try {
        await broadcastState()
      } catch (err) {
        logWorkerError('single check broadcast failed', err)
      }

      const h = liveState.providerHealth[provider]
      const result: ProviderPollResult =
        h.state === 'ok'
          ? {
              ok: true,
              message: `Checked ${PROVIDER_NAMES[provider]} (${h.itemCount} item(s)).`,
              snapshot: buildSnapshot()
            }
          : {
              ok: false,
              code: 'failed',
              message: h.lastError ?? `${PROVIDER_NAMES[provider]} check failed.`,
              snapshot: buildSnapshot()
            }
      return result
    } catch (err) {
      logWorkerError('single check failed', err)
      return {
        ok: false,
        code: 'failed',
        message: sanitizeErrorMessage(err, Object.values(secretCache).filter((x): x is string => Boolean(x))),
        snapshot: buildSnapshot()
      }
    } finally {
      activePollKind = 'none'
      drainQueuedOrSchedule()
    }
  })

  handlePanel('delivery.setPaused', async (input) => {
    await ensureReady()
    return applyPaused(Boolean(input?.paused))
  })

  handlePanel('delivery.setInterval', async (input) => {
    await ensureReady()
    const candidate = Number(input?.intervalSec)
    const next: PollIntervalSec = ALLOWED_INTERVALS.includes(candidate as PollIntervalSec)
      ? (candidate as PollIntervalSec)
      : 60
    settings.pollIntervalSec = next
    try {
      await orca.settings.set('pollIntervalSec', next)
    } catch {
      // Keep in-memory if host refuses
    }
    scheduleNextPoll()
    await broadcastState()
    return buildSnapshot()
  })

  handlePanel('delivery.markRead', async (input) => {
    await ensureReady()
    const state = currentModeState()
    const id = String(input?.eventId ?? '')
    for (const ev of state.events) {
      if (ev.id === id) ev.unread = false
    }
    state.unreadIds = state.events.filter((e) => e.unread).map((e) => e.id)
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    await broadcastState()
    return buildSnapshot()
  })

  handlePanel('delivery.markAllRead', async () => {
    await ensureReady()
    const state = currentModeState()
    for (const ev of state.events) ev.unread = false
    state.unreadIds = []
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    await broadcastState()
    return buildSnapshot()
  })

  handlePanel('delivery.toggleFollow', async (input) => {
    await ensureReady()
    const state = currentModeState()
    const key = canonicalTicketKey(String(input?.ticketKey ?? ''))
    if (!key) return buildSnapshot()
    const set = new Set(state.followedKeys)
    if (set.has(key)) set.delete(key)
    else set.add(key)
    state.followedKeys = Array.from(set)
    state.tickets = state.tickets.map((t) => (t.key === key ? { ...t, follow: set.has(key) } : t))
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    await broadcastState()
    return buildSnapshot()
  })

  handlePanel('delivery.updateSettings', async (input): Promise<SettingsUpdateResult> => {
    await ensureReady()
    let resolveTurn!: () => void
    const prevTurn = settingsWriteChain
    settingsWriteChain = new Promise<void>((r) => { resolveTurn = r })
    await prevTurn
    try {
      const prevSettings = settings
      const patch = (input ?? {}) as Partial<DeliverySettings>
      const next = coerceSettings({ ...prevSettings, ...patch })
      const tightenedHttpPolicy =
        (prevSettings.allowPrivateHttp && !next.allowPrivateHttp) ||
        (prevSettings.allowLocalHttp && !next.allowLocalHttp)

      const urlChecks: Array<{
        enabled: boolean
        wasEnabled: boolean
        url: string
        prevUrl: string
        label: string
        httpsOnly?: boolean
      }> = [
        { enabled: next.kerjanEnabled, wasEnabled: prevSettings.kerjanEnabled, url: next.kerjanUrl, prevUrl: prevSettings.kerjanUrl, label: 'Kerjan MCP URL' },
        { enabled: next.gitlabEnabled, wasEnabled: prevSettings.gitlabEnabled, url: next.gitlabUrl, prevUrl: prevSettings.gitlabUrl, label: 'GitLab URL' },
        { enabled: next.jenkinsEnabled, wasEnabled: prevSettings.jenkinsEnabled, url: next.jenkinsUrl, prevUrl: prevSettings.jenkinsUrl, label: 'Jenkins URL' },
        { enabled: next.jiraEnabled, wasEnabled: prevSettings.jiraEnabled, url: next.jiraUrl, prevUrl: prevSettings.jiraUrl, label: 'Jira URL', httpsOnly: true }
      ]
      for (const check of urlChecks) {
        if (check.enabled && check.url) {
          const res = validateServiceUrl(check.url, {
            httpsOnly: check.httpsOnly,
            allowLocalHttp: check.httpsOnly ? false : next.allowLocalHttp,
            allowPrivateHttp: check.httpsOnly ? false : next.allowPrivateHttp,
            label: check.label
          })
          if (!res.ok) {
            const unchangedExisting = check.wasEnabled && check.url === check.prevUrl
            if (tightenedHttpPolicy && !check.httpsOnly && unchangedExisting) {
              continue
            }
            return { ok: false, message: res.error, snapshot: buildSnapshot() }
          }
          if (check.httpsOnly && check.label === 'Jira URL' && !isAtlassianCloudUrl(res.url ?? '')) {
            return { ok: false, message: JIRA_CLOUD_URL_ERROR, snapshot: buildSnapshot() }
          }
        }
      }

      if (next.gitlabEnabled) {
        const scopeCheck = parseGitLabScope(next.gitlabProjects)
        if (!scopeCheck.ok) {
          return { ok: false, message: scopeCheck.error, snapshot: buildSnapshot() }
        }
      }
      if (next.githubEnabled && invalidGitHubRepos(next.githubRepos).length > 0) {
        return { ok: false, message: 'GitHub repo scope contains an entry that is not in owner/repo format.', snapshot: buildSnapshot() }
      }
      if (next.jenkinsBuildFolders) {
        const bfCheck = parseJenkinsBuildFolders(next.jenkinsBuildFolders)
        if (!bfCheck.ok) {
          return { ok: false, message: bfCheck.error, snapshot: buildSnapshot() }
        }
      }

      const changedEntries = (Object.entries(next) as Array<[keyof DeliverySettings, unknown]>).filter(
        ([k, v]) => v !== prevSettings[k]
      )
      const writtenKeys: Array<[keyof DeliverySettings, unknown]> = []
      let writeError: { key: string; reason: string } | null = null
      settingsWriteDepth += 1
      try {
        for (const [key, value] of changedEntries) {
          try {
            await orca.settings.set(
              key,
              toJsonSafe(value) as Parameters<typeof orca.settings.set>[1]
            )
            writtenKeys.push([key, value])
          } catch (err) {
            writeError = { key, reason: sanitizeErrorMessage(err) }
            // Roll back only keys written by this batch while onDidChange is held.
            for (const [prevKey] of writtenKeys.reverse()) {
              try {
                await orca.settings.set(
                  prevKey,
                  toJsonSafe((prevSettings as unknown as Record<string, unknown>)[prevKey]) as Parameters<typeof orca.settings.set>[1]
                )
              } catch {
                // Keep original failure message
              }
            }
            break
          }
        }
      } finally {
        settingsWriteDepth -= 1
      }

      const checkPendingExternalChange = async (baseline: DeliverySettings): Promise<void> => {
        if (!externalSettingsChangePending) return
        externalSettingsChangePending = false
        try {
          const raw = await orca.settings.get()
          const hostNow = coerceSettings(raw as Record<string, unknown>)
          const differs = (Object.keys(DEFAULT_SETTINGS) as Array<keyof DeliverySettings>).some(
            (k) => hostNow[k] !== baseline[k]
          )
          if (differs) {
            await applyExternalSettings(hostNow)
          }
        } catch {
          // Ignore transient read error
        }
      }

      if (writeError) {
        await checkPendingExternalChange(prevSettings)
        const hint = writeError.key === 'gitlabProjects'
          ? ' Use group:<path> or leave the scope blank to keep it shorter (Orca limits string settings to 10,000 characters).'
          : ''
        return {
          ok: false,
          message: `Failed to save setting "${writeError.key}": ${writeError.reason}.${hint}`,
          snapshot: buildSnapshot()
        }
      }

      const changedProviders = changedConnectionProviders(prevSettings, next)
      const modeChanged = next.demoMode !== prevSettings.demoMode
      if (modeChanged) {
        queuedFullPoll = null
        modeEpoch += 1
      }
      settings = next
      applyConnectionChanges(changedProviders)

      if (modeChanged) {
        recentNotifications = []
        if (settings.demoMode) ensureDemoSeeded()
      }

      const needsHttpsNotice = syncProviderHealth()
      const hasBindingMismatch = PROVIDER_IDS.some(
        (p) => makeRunners()[p].isEnabled(settings) && Boolean(getTokenBindingError(p, settings))
      )

      await persistModeState('live')
      if (settings.demoMode) await persistModeState('demo')
      scheduleNextPoll()
      await broadcastState()
      syncUpdateCheckPolicy()

      await checkPendingExternalChange(next)

      const message =
        hasBindingMismatch
          ? 'Settings saved. One or more sources changed base URL and require replacing the saved token before polling resumes.'
          : tightenedHttpPolicy && needsHttpsNotice
            ? 'Settings saved. Polling paused for enabled sources that no longer meet HTTPS or HTTP policy.'
            : 'Settings saved.'
      return { ok: true, message, snapshot: buildSnapshot() }
    } finally {
      resolveTurn()
    }
  })

  const checkGitLabActionTarget = (input?: GitLabActionInput):
    | { ok: true; targetSettings: DeliverySettings }
    | { ok: false; code: 'invalid_url' | 'url_changed' | 'missing_token'; message: string } => {
    const hasExplicitUrl =
      input !== undefined &&
      Object.prototype.hasOwnProperty.call(input, 'gitlabUrl') &&
      input.gitlabUrl !== undefined
    const candidateUrl = hasExplicitUrl ? String(input.gitlabUrl ?? '').trim() : settings.gitlabUrl
    if (!candidateUrl) {
      return { ok: false, code: 'invalid_url', message: 'GitLab URL is not set.' }
    }
    const targetSettings: DeliverySettings = {
      ...settings,
      gitlabUrl: candidateUrl,
      gitlabProjects: typeof input?.gitlabProjects === 'string' ? input.gitlabProjects.trim() : settings.gitlabProjects,
      allowLocalHttp: typeof input?.allowLocalHttp === 'boolean' ? input.allowLocalHttp : settings.allowLocalHttp,
      allowPrivateHttp: typeof input?.allowPrivateHttp === 'boolean' ? input.allowPrivateHttp : settings.allowPrivateHttp
    }
    const targetCheck = validateServiceUrl(targetSettings.gitlabUrl, {
      allowLocalHttp: targetSettings.allowLocalHttp,
      allowPrivateHttp: targetSettings.allowPrivateHttp,
      label: 'GitLab URL'
    })
    if (!targetCheck.ok || !targetCheck.url) {
      return { ok: false, code: 'invalid_url', message: targetCheck.error ?? 'GitLab URL is not valid.' }
    }
    const savedCheck = validateServiceUrl(settings.gitlabUrl, {
      allowLocalHttp: settings.allowLocalHttp,
      allowPrivateHttp: settings.allowPrivateHttp,
      label: 'GitLab URL'
    })
    if (!savedCheck.ok || !savedCheck.url || savedCheck.url !== targetCheck.url) {
      return {
        ok: false,
        code: 'url_changed',
        message: 'The GitLab base URL differs from the saved URL. Save settings first (and update the token if needed) so your saved token is not sent to another server.'
      }
    }
    if (!secretCache.gitlab) {
      return { ok: false, code: 'missing_token', message: 'Save a GitLab read_api token in Orca secrets first.' }
    }
    const bindErr = getTokenBindingError('gitlab', targetSettings)
    if (bindErr) {
      return { ok: false, code: 'url_changed', message: bindErr }
    }
    return { ok: true, targetSettings }
  }

  handlePanel('delivery.testGitLab', async (input): Promise<GitLabTestResult> => {
    await ensureReady()
    if (settings.demoMode) {
      return {
        ok: true,
        demo: true,
        username: 'demo-reader',
        message: 'Demo mode: connection check is simulated locally. No real GitLab server was contacted.'
      }
    }
    const guard = checkGitLabActionTarget(input)
    if (!guard.ok) {
      return { ok: false, code: guard.code, message: guard.message }
    }
    return testGitLabConnection({
      settings: guard.targetSettings,
      token: secretCache.gitlab
    })
  })

  handlePanel('delivery.discoverGitLabProjects', async (input): Promise<GitLabDiscoverResult> => {
    await ensureReady()
    if (settings.demoMode) {
      return {
        ok: true,
        demo: true,
        source: input?.gitlabProjects?.trim() ? 'scope' : 'membership',
        projects: [
          { id: 101, pathWithNamespace: 'demo-team/reporting-service', name: 'reporting-service' },
          { id: 102, pathWithNamespace: 'demo-team/web-app', name: 'web-app' },
          { id: 103, pathWithNamespace: 'demo-team/contact-service', name: 'contact-service' }
        ],
        truncated: false,
        message: 'Demo mode: showing 3 synthetic projects. No real GitLab server was contacted.'
      }
    }
    const guard = checkGitLabActionTarget(input)
    if (!guard.ok) {
      return { ok: false, code: guard.code, projects: [], truncated: false, message: guard.message }
    }
    return discoverGitLabProjects({
      settings: guard.targetSettings,
      token: secretCache.gitlab,
      cache: gitlabCache,
      refresh: Boolean(input?.refresh)
    })
  })

  handlePanel('delivery.testGitHub', async (): Promise<GitHubTestResult> => {
    await ensureReady()
    if (settings.demoMode) {
      return {
        ok: true,
        demo: true,
        username: 'demo-user',
        message: 'Demo mode: connection check is simulated locally. No real GitHub API was contacted.'
      }
    }
    return testGitHubConnection({ token: secretCache.github })
  })

  handlePanel('delivery.discoverGitHubRepos', async (input): Promise<GitHubDiscoverResult> => {
    await ensureReady()
    if (settings.demoMode) {
      return {
        ok: true,
        demo: true,
        source: input?.githubRepos?.trim() ? 'scope' : 'user_repos',
        repos: [
          { id: 201, fullName: 'example/synthetic-service', name: 'synthetic-service', private: false },
          { id: 202, fullName: 'example/reporting-service', name: 'reporting-service', private: true },
          { id: 203, fullName: 'example/web-app', name: 'web-app', private: true }
        ],
        truncated: false,
        message: 'Demo mode: showing 3 synthetic repositories. No real GitHub API was contacted.'
      }
    }
    const targetSettings: DeliverySettings = {
      ...settings,
      githubRepos: typeof input?.githubRepos === 'string' ? input.githubRepos.trim() : settings.githubRepos
    }
    return discoverGitHubRepos({
      settings: targetSettings,
      token: secretCache.github,
      cache: githubCache,
      refresh: Boolean(input?.refresh)
    })
  })

  handlePanel('delivery.saveSecret', async (input): Promise<SecretSaveResult> => {
    await ensureReady()
    const provider = input?.provider
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (!isProviderId(provider)) {
      return { ok: false, code: 'invalid_input', message: 'Invalid data source.' }
    }
    if (!token) {
      return { ok: false, code: 'invalid_input', message: 'Token must not be empty.' }
    }

    const recovered = await refreshSecrets()
    if (recovered) {
      await reconcileRecoveredSecrets(PROVIDER_IDS)
    }
    if (secretProtection !== 'os-keyring') {
      return {
        ok: false,
        code: 'secrets_unavailable',
        message: 'The operating system keyring (OS keyring) is not available. The token was not saved for security reasons.',
        secretStatus: currentSecretStatus()
      }
    }

    let bindingUrl: string | null = null
    if (isConfigurableUrlProvider(provider)) {
      if (typeof input?.targetUrl === 'string' && input.targetUrl.trim()) {
        const check = validateServiceUrl(input.targetUrl.trim(), {
          httpsOnly: provider === 'jira',
          allowLocalHttp:
            provider === 'jira'
              ? false
              : typeof input.allowLocalHttp === 'boolean'
                ? input.allowLocalHttp
                : settings.allowLocalHttp,
          allowPrivateHttp:
            provider === 'jira'
              ? false
              : typeof input.allowPrivateHttp === 'boolean'
                ? input.allowPrivateHttp
                : settings.allowPrivateHttp,
          label: `${PROVIDER_NAMES[provider]} URL`
        })
        if (!check.ok || !check.url) {
          return {
            ok: false,
            code: 'invalid_input',
            message: check.error ?? `${PROVIDER_NAMES[provider]} URL is not valid.`,
            secretStatus: currentSecretStatus()
          }
        }
        if (provider === 'jira' && !isAtlassianCloudUrl(check.url)) {
          return {
            ok: false,
            code: 'invalid_input',
            message: JIRA_CLOUD_URL_ERROR,
            secretStatus: currentSecretStatus()
          }
        }
        bindingUrl = check.url
      } else {
        bindingUrl = normalizeBindingUrl(settings, provider)
      }
    }

    try {
      await orca.secrets.set(SECRET_KEYS[provider], token)
      secretGen[provider] += 1
      secretCache[provider] = token
      secretReadState[provider] = 'loaded'
      liveState.secretKnown = Array.from(new Set([...(liveState.secretKnown ?? []), provider]))
      if (liveState.pendingLegacyBindings) {
        delete liveState.pendingLegacyBindings[provider]
        if (Object.keys(liveState.pendingLegacyBindings).length === 0) delete liveState.pendingLegacyBindings
      }
      if (isConfigurableUrlProvider(provider)) {
        liveState.secretBindings = liveState.secretBindings ?? {}
        if (bindingUrl) liveState.secretBindings[provider] = bindingUrl
        else delete liveState.secretBindings[provider]
      }
      clearProviderTokenData(provider)
      syncProviderHealth()
      await persistModeState('live')
      await broadcastState()
      return {
        ok: true,
        message: `The ${provider} token is saved encrypted in Orca secrets.`,
        secretStatus: currentSecretStatus()
      }
    } catch (err) {
      return {
        ok: false,
        code: 'failed',
        message: `Failed to save the token: ${sanitizeErrorMessage(err, [token])}`,
        secretStatus: currentSecretStatus()
      }
    }
  })

  handlePanel('delivery.deleteSecret', async (input): Promise<SecretSaveResult> => {
    await ensureReady()
    const provider = input?.provider
    if (!isProviderId(provider)) {
      return { ok: false, code: 'invalid_input', message: 'Invalid data source.' }
    }
    try {
      await orca.secrets.delete(SECRET_KEYS[provider])
      secretGen[provider] += 1
      secretCache[provider] = null
      secretReadState[provider] = 'missing'
      if (liveState.secretKnown) {
        liveState.secretKnown = liveState.secretKnown.filter((p) => p !== provider)
      }
      if (liveState.pendingLegacyBindings) {
        delete liveState.pendingLegacyBindings[provider]
        if (Object.keys(liveState.pendingLegacyBindings).length === 0) delete liveState.pendingLegacyBindings
      }
      if (liveState.secretBindings) {
        delete liveState.secretBindings[provider]
      }
      clearProviderTokenData(provider)
      if (makeRunners()[provider].isEnabled(settings)) {
        liveState.providerHealth[provider].state = 'unconfigured'
        liveState.providerHealth[provider].lastError = `The ${provider} token is not saved in Orca secrets.`
      }
      await persistModeState('live')
      await broadcastState()
      return {
        ok: true,
        message: `The ${provider} token was removed from Orca secrets.`,
        secretStatus: currentSecretStatus()
      }
    } catch (err) {
      return {
        ok: false,
        code: 'failed',
        message: `Failed to remove the token: ${sanitizeErrorMessage(err)}`,
        secretStatus: currentSecretStatus()
      }
    }
  })

  // L7: In Demo mode, NEVER read real host bots, chats, agents, or workspaces!
  handlePanel('delivery.listDestinations', async (_input, ctx) => {
    await ensureReady()
    if (settings.demoMode) return createDemoDestinations()
    return boundDestinationsForResult(await bridge.listDestinations({ signal: ctx?.signal }))
  })

  handlePanel('delivery.listBotChats', async (input, ctx) => {
    await ensureReady()
    const botName = String(input?.botName ?? '')
    if (settings.demoMode) return createDemoBotChats(botName)
    return boundBotChatsForResult(await bridge.listBotChats(botName, { signal: ctx?.signal }))
  })

  handlePanel('delivery.sendToOrca', async (input, ctx) => {
    await ensureReady()
    const effectiveDemo = Boolean(settings.demoMode || input?.demoMode)
    const requestId = input?.requestId?.trim()
    const reqKey = requestId || makeSendDedupKey(input)

    // M4: Coalesce concurrent double-clicks / duplicate requestId into the same in-flight send.
    const inflight = inFlightSends.get(reqKey)
    if (inflight) return inflight

    const now = Date.now()
    // Prune stale request cache (> 2 minutes)
    for (const [k, v] of recentSendRequests) {
      if (now - v.at > 120_000) recentSendRequests.delete(k)
    }
    if (requestId) {
      const prior = recentSendRequests.get(requestId)
      if (prior) return prior.result
    }

    const run = (async (): Promise<SendToOrcaResult> => {
      const controller = new AbortController()
      let deadlineHit = false
      const parentSignal = ctx?.signal
      const onParentAbort = () => controller.abort()
      if (parentSignal?.aborted) controller.abort()
      parentSignal?.addEventListener('abort', onParentAbort, { once: true })
      const deadlineTimer = setTimeout(() => {
        deadlineHit = true
        controller.abort()
      }, SEND_DEADLINE_MS)
      try {
        const result = await bridge.sendToOrca(
          { ...input, demoMode: effectiveDemo },
          { signal: controller.signal }
        )
        let finalResult = result
        if (deadlineHit && !result.ok) {
          finalResult = {
            ...result,
            ok: false,
            status: 'failed',
            uncertain: true,
            reason:
              'Sending timed out. The result is uncertain: check the destination before trying again. There is no automatic resend.',
            copyPrompt: result.copyPrompt || input.message
          }
        }
        if (requestId) {
          recentSendRequests.set(requestId, { at: Date.now(), result: finalResult })
        }
        if (finalResult.ok && finalResult.link) {
          const targetState = effectiveDemo ? demoState : liveState
          const key = canonicalTicketKey(finalResult.link.ticketKey)
          const existing = targetState.links[key] ?? []
          targetState.links[key] = mergeTicketLink(existing, finalResult.link)
          await persistModeState(effectiveDemo ? 'demo' : 'live')
          await broadcastState()
        }
        return finalResult
      } finally {
        clearTimeout(deadlineTimer)
        parentSignal?.removeEventListener('abort', onParentAbort)
        inFlightSends.delete(reqKey)
      }
    })()

    inFlightSends.set(reqKey, run)
    return run
  })

  handlePanel('delivery.getWorkView', async (input: WorkViewRequest): Promise<WorkViewResponse> => {
    await ensureReady()
    const validViews: readonly WorkViewKind[] = ['board', 'sprint', 'backlog']
    const view: WorkViewKind = input && validViews.includes(input.view) ? input.view : 'board'
    const req: WorkViewRequest = {
      view,
      source: input?.source ?? 'all',
      sprintId: typeof input?.sprintId === 'string' && input.sprintId.trim() ? input.sprintId.trim() : undefined,
      assignedToMe: typeof input?.assignedToMe === 'boolean' ? input.assignedToMe : view !== 'backlog',
      force: Boolean(input?.force)
    }
    if (settings.demoMode) {
      return createDemoWorkView(req)
    }
    await retryUnreadSecrets(['kerjan', 'jira', 'linear', 'github'])
    const bindingErrors: Partial<Record<ProviderId, string>> = {}
    for (const p of ['kerjan', 'jira'] as const) {
      const err = getTokenBindingError(p, settings)
      if (err) bindingErrors[p] = err
    }
    return fetchLiveWorkView({
      request: req,
      settings,
      secrets: secretCache,
      bindingErrors,
      cache: workViewCache,
      kerjanAssigneeCache
    })
  })

  const applyWrittenTicketToState = async (updated: TicketWriteSnapshot): Promise<void> => {
    const mode = settings.demoMode ? 'demo' : 'live'
    const state = currentModeState()
    const bucket = mapTicketBucket({ provider: updated.provider, state: updated.state })
    const idx = state.tickets.findIndex((t) => t.key === updated.key)
    if (idx >= 0) {
      const prev = state.tickets[idx]
      state.tickets[idx] = {
        ...prev,
        title: updated.title,
        state: updated.state,
        statusBucket: bucket,
        tone: bucketTone(bucket),
        ...(updated.assigneeName ? { assignee: updated.assigneeName } : { assignee: undefined }),
        updatedAt: updated.updatedAt ?? Date.now()
      }
      if (!updated.assigneeName) delete state.tickets[idx].assignee
    }
    workViewCache.clearProvider(updated.provider)
    ticketDetailCache.clearProvider(updated.provider)
    // Never raise unread marks or notifications from the user's own writes.
    await persistModeState(mode)
    await broadcastState()
  }

  const buildWriteCtx = () => {
    const bindingErrors: Partial<Record<ProviderId, string>> = {}
    for (const p of ['kerjan', 'jira'] as const) {
      const err = getTokenBindingError(p, settings)
      if (err) bindingErrors[p] = err
    }
    return {
      settings,
      secrets: secretCache,
      bindingErrors,
      kerjanAssigneeCache
    }
  }

  handlePanel('delivery.getTicketDetail', async (input: TicketDetailRequest): Promise<TicketDetailResponse> => {
    await ensureReady()
    const key = canonicalTicketKey(String(input?.ticketKey ?? ''))
    const prov = input?.provider ?? inferDetailSourceFromKey(key)
    if (!key || !prov) {
      return {
        ok: false,
        mode: settings.demoMode ? 'demo' : 'live',
        ticketKey: key,
        provider: prov ?? 'kerjan',
        message: 'Ticket detail is not supported for this item.'
      }
    }
    if (settings.demoMode) {
      const row = demoTicketRow(key)
      // An assignee written in demo (Edit ticket, or the seeded form) wins over the row.
      const written = demoWriteStore.getWrittenAssignee(key)
      const fallback = written === undefined ? row : { ...(row ?? {}), assignee: written ?? undefined }
      const detail = createDemoTicketDetail(key, prov, fallback, demoWriteStore.getExtraComments(key))
      const editedDesc = demoWriteStore.getEditedDescription(key)
      if (editedDesc !== undefined) detail.description = editedDesc
      return detail
    }
    await retryUnreadSecrets([prov])
    const bindingErrors: Partial<Record<ProviderId, string>> = {}
    if (prov === 'kerjan' || prov === 'jira') {
      const err = getTokenBindingError(prov, settings)
      if (err) bindingErrors[prov] = err
    }
    return fetchLiveTicketDetail({
      request: { ticketKey: key, provider: prov, force: Boolean(input?.force) },
      settings,
      secrets: secretCache,
      bindingErrors,
      cache: ticketDetailCache,
      kerjanAssigneeCache
    })
  })

  handlePanel('delivery.searchTickets', async (input: TicketSearchRequest): Promise<TicketSearchResponse> => {
    await ensureReady()
    const query = String(input?.query ?? '')
    if (settings.demoMode) {
      return toJsonSafe(searchTicketsDemo(query, currentModeState().tickets))
    }
    const enabledSearchProviders: ProviderId[] = []
    if (settings.kerjanEnabled) enabledSearchProviders.push('kerjan')
    if (settings.jiraEnabled) enabledSearchProviders.push('jira')
    if (settings.linearEnabled) enabledSearchProviders.push('linear')
    if (settings.githubEnabled) enabledSearchProviders.push('github')
    if (enabledSearchProviders.length > 0) {
      await retryUnreadSecrets(enabledSearchProviders)
    }
    const bindingErrors: Partial<Record<ProviderId, string>> = {}
    for (const p of ['kerjan', 'jira'] as const) {
      const err = getTokenBindingError(p, settings)
      if (err) bindingErrors[p] = err
    }
    const res = await searchTicketsLive({
      request: { query, force: Boolean(input?.force) },
      settings,
      secrets: secretCache,
      bindingErrors,
      kerjanIndex: kerjanSearchIndex,
      kerjanAssigneeCache,
      githubCache
    })
    return toJsonSafe(res)
  })

  handlePanel('delivery.getTicketWriteMeta', async (input): Promise<TicketWriteMeta> => {
    await ensureReady()
    if (!settings.allowTicketWrites) {
      return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.', canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: settings.demoMode ? 'demo' : 'live' }
    }
    const key = canonicalTicketKey(String(input?.ticketKey ?? ''))
    const prov = input?.provider ?? inferWritableProviderFromKey(key)
    if (!isWritableProvider(prov)) {
      return { ok: false, code: 'unsupported_provider', message: 'Only Kerjan, Jira, and Linear tickets can be updated.', canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: settings.demoMode ? 'demo' : 'live' }
    }
    if (settings.demoMode) {
      const fallback = demoTicketRow(key)
      return demoWriteStore.getMeta(key, prov, fallback)
    }
    await retryUnreadSecrets([prov])
    return getLiveTicketWriteMeta(buildWriteCtx(), key, prov)
  })

  const runTicketWrite = async (
    ticketKeyRaw: unknown,
    providerRaw: unknown,
    fn: () => Promise<TicketWriteResult>
  ): Promise<TicketWriteResult> => {
    await ensureReady()
    if (!settings.allowTicketWrites) {
      return { ok: false, code: 'writes_disabled', message: 'Ticket updates are turned off in Settings.' }
    }
    const lockKey = canonicalTicketKey(String(ticketKeyRaw ?? ''))
    if (lockKey && inFlightTicketWrites.has(lockKey)) {
      return { ok: false, code: 'busy', message: 'An update is already running for this ticket.' }
    }
    if (lockKey) inFlightTicketWrites.add(lockKey)
    try {
      const res = await fn()
      const targetProv = res.ticket?.provider ?? (isWritableProvider(providerRaw) ? providerRaw : null)
      let dirtySeen = false
      if (res.writtenEventIds && res.writtenEventIds.length > 0 && targetProv) {
        const state = currentModeState()
        const seen = new Set(state.seenIds[targetProv])
        for (const eid of res.writtenEventIds) seen.add(eid)
        state.seenIds[targetProv] = Array.from(seen)
        dirtySeen = true
      }
      if (res.ticket) {
        await applyWrittenTicketToState(res.ticket)
      } else if (dirtySeen) {
        await persistModeState(settings.demoMode ? 'demo' : 'live')
      }
      return res
    } finally {
      if (lockKey) inFlightTicketWrites.delete(lockKey)
    }
  }

  handlePanel('delivery.updateTicketStatus', async (input: TicketStatusInput): Promise<TicketWriteResult> => {
    return runTicketWrite(input?.ticketKey, input?.provider, async () => {
      if (!isWritableProvider(input?.provider)) {
        return { ok: false, code: 'unsupported_provider', message: 'Only Kerjan, Jira, and Linear tickets can be updated.' }
      }
      if (settings.demoMode) {
        const key = canonicalTicketKey(String(input.ticketKey ?? ''))
        const fallback = demoTicketRow(key)
        return demoWriteStore.updateStatus(input, fallback)
      }
      await retryUnreadSecrets([input.provider])
      return updateLiveTicketStatus(buildWriteCtx(), input)
    })
  })

  handlePanel('delivery.addTicketComment', async (input: TicketCommentInput): Promise<TicketWriteResult> => {
    return runTicketWrite(input?.ticketKey, input?.provider, async () => {
      if (!isWritableProvider(input?.provider)) {
        return { ok: false, code: 'unsupported_provider', message: 'Only Kerjan, Jira, and Linear tickets can be updated.' }
      }
      if (settings.demoMode) {
        const key = canonicalTicketKey(String(input.ticketKey ?? ''))
        const fallback = demoTicketRow(key)
        return demoWriteStore.addComment(input, fallback)
      }
      await retryUnreadSecrets([input.provider])
      return addLiveTicketComment(buildWriteCtx(), input)
    })
  })

  handlePanel('delivery.editTicket', async (input: TicketEditInput): Promise<TicketWriteResult> => {
    return runTicketWrite(input?.ticketKey, input?.provider, async () => {
      if (!isWritableProvider(input?.provider)) {
        return { ok: false, code: 'unsupported_provider', message: 'Only Kerjan, Jira, and Linear tickets can be updated.' }
      }
      if (settings.demoMode) {
        const key = canonicalTicketKey(String(input.ticketKey ?? ''))
        const fallback = demoTicketRow(key)
        return demoWriteStore.editTicket(input, fallback)
      }
      await retryUnreadSecrets([input.provider])
      return editLiveTicket(buildWriteCtx(), input)
    })
  })

  handlePanel('delivery.getJenkinsBuildForm', async (input: JenkinsBuildFormRequest): Promise<JenkinsBuildFormResult> => {
    await ensureReady()
    pruneExpiredJenkinsForms()
    const eventId = typeof input?.eventId === 'string' ? input.eventId.trim() : ''
    if (!eventId) {
      return { ok: false, canBuild: false, mode: settings.demoMode ? 'demo' : 'live', code: 'missing_event', message: 'Select a Jenkins build event first.' }
    }
    const mode: 'live' | 'demo' = settings.demoMode ? 'demo' : 'live'
    const state = currentModeState()
    const ev = state.events.find((e) => e.id === eventId)
    if (!ev || ev.provider !== 'jenkins' || ev.kind !== 'build') {
      return { ok: false, canBuild: false, mode, code: 'event_not_found', message: 'This Jenkins build event is no longer available.' }
    }

    if (mode === 'demo') {
      const demoJobPath = String(ev.repo ?? '').trim()
      if (!demoJobPath) {
        return { ok: false, canBuild: false, mode, code: 'invalid_job', message: 'Demo build job path is missing.' }
      }
      if (!isJenkinsJobAllowedForBuild(demoJobPath, settings.jenkinsBuildFolders)) {
        return {
          ok: true,
          canBuild: false,
          mode,
          code: 'not_allowed',
          message: 'Starting builds is not allowed for this folder. Add the folder under Folders where builds can be started in Settings.',
          jobPath: demoJobPath,
          decodedJobPath: decodeJenkinsJobPath(demoJobPath),
          jobDisplayName: shortJenkinsJobDisplayName(demoJobPath, ev.branch),
          ...(ev.branch ? { branch: ev.branch } : {})
        }
      }
      const demoParams: JenkinsBuildParameterDef[] = [
        { name: 'DRY_RUN', type: 'BooleanParameterDefinition', description: 'Run checks without deploying.', defaultValue: true },
        { name: 'ENVIRONMENT', type: 'ChoiceParameterDefinition', description: 'Target environment (synthetic demo).', choices: ['dev', 'staging'], defaultValue: 'dev' },
        { name: 'NOTE', type: 'StringParameterDefinition', description: 'Optional reason for this demo build.', defaultValue: '' }
      ]
      const formId = randomUUID()
      const decodedJobPath = decodeJenkinsJobPath(demoJobPath)
      const shortName = shortJenkinsJobDisplayName(demoJobPath, ev.branch)
      jenkinsBuildForms.set(formId, {
        formId,
        createdAt: Date.now(),
        mode: 'demo',
        jobPath: demoJobPath,
        ...(ev.branch ? { branch: ev.branch } : {}),
        lastBuildNumber: typeof ev.buildNumber === 'number' ? ev.buildNumber : null,
        parameters: demoParams,
        jenkinsUrl: '',
        jenkinsUsername: settings.jenkinsUsername,
        jenkinsBuildFolders: settings.jenkinsBuildFolders,
        allowLocalHttp: settings.allowLocalHttp,
        allowPrivateHttp: settings.allowPrivateHttp,
        secretGen: 0,
        boundUrl: ''
      })
      return toJsonSafe({
        ok: true,
        canBuild: true,
        mode: 'demo',
        formId,
        jobPath: demoJobPath,
        decodedJobPath,
        jobDisplayName: shortName,
        ...(ev.branch ? { branch: ev.branch } : {}),
        isRunning: false,
        isProduction: isProductionJenkinsPath(decodedJobPath),
        parameters: demoParams
      })
    }

    // Live mode
    if (!settings.jenkinsEnabled) {
      return { ok: true, canBuild: false, mode, code: 'disabled_source', message: 'Jenkins is turned off in Settings.' }
    }
    if (!settings.jenkinsBuildFolders.trim()) {
      return {
        ok: true,
        canBuild: false,
        mode,
        code: 'not_allowed',
        message: 'Starting Jenkins builds is turned off. Add allowed folders in Settings first.'
      }
    }
    const jobPath = extractJenkinsJobPathFromEvent(ev)
    if (!jobPath) {
      return { ok: false, canBuild: false, mode, code: 'invalid_job', message: 'Could not determine a safe Jenkins job path from the stored event.' }
    }
    if (!isJenkinsJobAllowedForBuild(jobPath, settings.jenkinsBuildFolders)) {
      return {
        ok: true,
        canBuild: false,
        mode,
        code: 'not_allowed',
        message: 'Starting builds is not allowed for this folder.',
        jobPath,
        decodedJobPath: decodeJenkinsJobPath(jobPath),
        jobDisplayName: shortJenkinsJobDisplayName(jobPath, ev.branch),
        ...(ev.branch ? { branch: ev.branch } : {})
      }
    }
    if (!settings.jenkinsUsername.trim()) {
      return {
        ok: true,
        canBuild: false,
        mode,
        code: 'missing_username',
        message: 'Starting Jenkins builds requires a Jenkins username saved in Settings (used with your API token for Basic auth).',
        jobPath,
        decodedJobPath: decodeJenkinsJobPath(jobPath),
        jobDisplayName: shortJenkinsJobDisplayName(jobPath, ev.branch),
        ...(ev.branch ? { branch: ev.branch } : {})
      }
    }
    await retryUnreadSecrets(['jenkins'])
    const token = secretCache.jenkins?.trim() ?? ''
    if (!token) {
      return {
        ok: false,
        canBuild: false,
        mode,
        code: 'missing_token',
        message: needsSecretRetry('jenkins') ? KEYRING_READ_ERROR : 'The Jenkins API token is not saved in Orca secrets.'
      }
    }
    const bindErr = getTokenBindingError('jenkins', settings)
    if (bindErr) {
      return { ok: false, canBuild: false, mode, code: 'token_binding', message: bindErr }
    }
    const urlCheck = validateServiceUrl(settings.jenkinsUrl, {
      allowLocalHttp: settings.allowLocalHttp,
      allowPrivateHttp: settings.allowPrivateHttp,
      label: 'Jenkins URL'
    })
    if (!urlCheck.ok || !urlCheck.url) {
      return { ok: false, canBuild: false, mode, code: 'invalid_url', message: urlCheck.error ?? 'Jenkins URL is not valid.' }
    }

    const startSecretGen = secretGen.jenkins
    const boundUrl = liveState.secretBindings?.jenkins ?? ''
    const fetched = await fetchJenkinsJobBuildForm({
      settings,
      token,
      jobPath,
      branch: ev.branch,
      fallbackUrl: ev.url
    })
    if (fetched.refusal) {
      return toJsonSafe(fetched.refusal)
    }
    if (!fetched.form) {
      return { ok: false, canBuild: false, mode, code: 'fetch_failed', message: 'Could not read Jenkins job parameters.' }
    }
    const formId = randomUUID()
    jenkinsBuildForms.set(formId, {
      formId,
      createdAt: Date.now(),
      mode: 'live',
      jobPath,
      ...(ev.branch ? { branch: ev.branch } : {}),
      ...(fetched.openInJenkinsUrl ? { openInJenkinsUrl: fetched.openInJenkinsUrl } : {}),
      lastBuildNumber: fetched.lastBuildNumber ?? null,
      parameters: fetched.form.parameters ?? [],
      jenkinsUrl: urlCheck.url,
      jenkinsUsername: settings.jenkinsUsername,
      jenkinsBuildFolders: settings.jenkinsBuildFolders,
      allowLocalHttp: settings.allowLocalHttp,
      allowPrivateHttp: settings.allowPrivateHttp,
      secretGen: startSecretGen,
      boundUrl
    })
    return toJsonSafe({
      ok: true,
      canBuild: true,
      mode: 'live',
      formId,
      ...fetched.form
    })
  })

  // v0.3.8: read-only stages and failure excerpt. Only when a build is opened or refreshed; never from the poller.
  handlePanel('delivery.getJenkinsBuildInsight', async (input: JenkinsBuildInsightRequest): Promise<JenkinsBuildInsightResult> => {
    await ensureReady()
    const eventId = typeof input?.eventId === 'string' ? input.eventId.trim() : ''
    const mode: 'live' | 'demo' = settings.demoMode ? 'demo' : 'live'
    const refuse = (code: string, message: string): JenkinsBuildInsightResult => ({ ok: false, mode, eventId, code, message })
    if (!eventId) return refuse('missing_event', 'Select a Jenkins build event first.')
    const ev = currentModeState().events.find((e) => e.id === eventId)
    if (!ev || ev.provider !== 'jenkins' || ev.kind !== 'build') {
      return refuse('event_not_found', 'This Jenkins build event is no longer available.')
    }
    const buildNumber = typeof ev.buildNumber === 'number' && Number.isInteger(ev.buildNumber) && ev.buildNumber > 0 ? ev.buildNumber : null
    if (buildNumber === null) return refuse('invalid_build', 'This event has no build number.')
    if (mode === 'demo') return toJsonSafe({ ...demoJenkinsBuildInsight({ stateLabel: ev.stateLabel, buildNumber }), eventId })

    if (!settings.jenkinsEnabled) return refuse('disabled_source', 'Jenkins is turned off in Settings.')
    const jobPath = extractJenkinsJobPathFromEvent(ev)
    if (!jobPath) return refuse('invalid_job', 'Could not determine a safe Jenkins job path from the stored event.')
    if (!isJenkinsJobInScope(jobPath, settings.jenkinsJobs)) {
      return refuse('out_of_scope', 'This job is no longer in the Jenkins job list in Settings.')
    }
    if (!settings.jenkinsUsername.trim()) {
      return refuse('missing_username', 'Jenkins username is not saved in Settings.')
    }
    await retryUnreadSecrets(['jenkins'])
    const token = secretCache.jenkins?.trim() ?? ''
    if (!token) {
      return refuse('missing_token', needsSecretRetry('jenkins') ? KEYRING_READ_ERROR : 'The Jenkins API token is not saved in Orca secrets.')
    }
    const bindErr = getTokenBindingError('jenkins', settings)
    if (bindErr) return refuse('token_binding', bindErr)
    const fetched = await fetchJenkinsBuildInsight({ settings, token, jobPath, buildNumber, fallbackUrl: ev.url })
    return toJsonSafe({ ...fetched, mode, eventId })
  })

  handlePanel('delivery.startJenkinsBuild', async (input: JenkinsBuildStartRequest): Promise<JenkinsBuildStartResult> => {
    await ensureReady()
    const now = Date.now()
    const formId = typeof input?.formId === 'string' ? input.formId.trim() : ''
    const form = formId ? jenkinsBuildForms.get(formId) : undefined
    if (!form) {
      return {
        ok: false,
        mode: settings.demoMode ? 'demo' : 'live',
        code: 'invalid_form',
        message: 'Build form expired or already used. Reopen Build now and try again.'
      }
    }
    if (now - form.createdAt >= JENKINS_BUILD_FORM_TTL_MS) {
      jenkinsBuildForms.delete(formId)
      return {
        ok: false,
        mode: form.mode,
        code: 'form_expired',
        message: 'Build form expired (older than 10 minutes). Reopen Build now and try again.'
      }
    }

    const mode: 'live' | 'demo' = settings.demoMode ? 'demo' : 'live'
    if (mode !== form.mode) {
      jenkinsBuildForms.delete(formId)
      return { ok: false, mode, code: 'mode_changed', message: 'Mode changed since the form was opened. Reopen Build now.' }
    }

    if (form.jenkinsBuildFolders !== settings.jenkinsBuildFolders || !isJenkinsJobAllowedForBuild(form.jobPath, settings.jenkinsBuildFolders)) {
      jenkinsBuildForms.delete(formId)
      return { ok: false, mode, code: 'settings_changed', message: 'Allowed Jenkins folders changed. Reopen Build now to continue.' }
    }

    if (mode === 'demo') {
      const demoDisplay = shortJenkinsJobDisplayName(form.jobPath, form.branch)
      if (isProductionJenkinsPath(decodeJenkinsJobPath(form.jobPath)) && String(input?.confirmJobName ?? '').trim() !== demoDisplay) {
        return {
          ok: false,
          mode: 'demo',
          code: 'prod_confirm_required',
          message: `Type "${demoDisplay}" to confirm starting this production build.`
        }
      }
      const validated = validateJenkinsBuildValues(form.parameters, input?.values)
      if (!validated.ok) {
        return { ok: false, mode: 'demo', code: 'invalid_values', message: validated.message }
      }
      const jobKey = `demo\0${form.jobPath}`
      if (inFlightJenkinsBuilds.has(jobKey)) {
        return { ok: false, mode: 'demo', code: 'already_starting', message: 'A build start for this job is already in progress.' }
      }
      jenkinsBuildForms.delete(formId)
      inFlightJenkinsBuilds.add(jobKey)
      try {
        const nextNum = (form.lastBuildNumber ?? 118) + 1
        demoState.demoSeq += 1
        demoState.events.unshift({
          id: `demo:jenkins:${form.jobPath}:${nextNum}:simulated`,
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: `Build #${nextNum} started (demo)`,
          author: form.jobPath,
          subtitle: `${form.jobPath}${form.branch ? ' · ' + form.branch : ''} · simulated`,
          body: 'Synthetic demo build started locally. No network request was sent.',
          repo: form.jobPath,
          ...(form.branch ? { branch: form.branch } : {}),
          buildNumber: nextNum,
          stateLabel: 'Running',
          stateTone: 'blue',
          timestamp: Date.now(),
          unread: false,
          selfAuthored: true,
          correlation: { status: 'belum_terhubung', reason: 'Simulated demo build.' }
        })
        await persistModeState('demo')
        await broadcastState()
        return {
          ok: true,
          mode: 'demo',
          status: 'started',
          buildNumber: nextNum,
          message: `Demo mode: simulated build #${nextNum} locally. No request was sent to Jenkins.`
        }
      } finally {
        inFlightJenkinsBuilds.delete(jobKey)
      }
    }

    // Live mode re-checks before POST
    const urlCheck = validateServiceUrl(settings.jenkinsUrl, {
      allowLocalHttp: settings.allowLocalHttp,
      allowPrivateHttp: settings.allowPrivateHttp,
      label: 'Jenkins URL'
    })
    if (
      !settings.jenkinsEnabled ||
      !urlCheck.ok ||
      !urlCheck.url ||
      urlCheck.url !== form.jenkinsUrl ||
      settings.jenkinsUsername !== form.jenkinsUsername ||
      !settings.jenkinsUsername.trim() ||
      settings.allowLocalHttp !== form.allowLocalHttp ||
      settings.allowPrivateHttp !== form.allowPrivateHttp
    ) {
      jenkinsBuildForms.delete(formId)
      return { ok: false, mode: 'live', code: 'settings_changed', message: 'Jenkins settings changed since the form was opened. Reopen Build now.' }
    }
    const token = secretCache.jenkins?.trim() ?? ''
    const boundUrl = liveState.secretBindings?.jenkins ?? ''
    if (
      !token ||
      secretGen.jenkins !== form.secretGen ||
      boundUrl !== form.boundUrl ||
      Boolean(getTokenBindingError('jenkins', settings))
    ) {
      jenkinsBuildForms.delete(formId)
      return { ok: false, mode: 'live', code: 'token_changed', message: 'The Jenkins token changed since the form was opened. Reopen Build now.' }
    }

    const expectedDisplayName = shortJenkinsJobDisplayName(form.jobPath, form.branch)
    if (
      isProductionJenkinsPath(decodeJenkinsJobPath(form.jobPath)) &&
      String(input?.confirmJobName ?? '').trim() !== expectedDisplayName
    ) {
      return {
        ok: false,
        mode: 'live',
        code: 'prod_confirm_required',
        message: `Type "${expectedDisplayName}" to confirm starting this production build.`
      }
    }

    const validated = validateJenkinsBuildValues(form.parameters, input?.values)
    if (!validated.ok) {
      return { ok: false, mode: 'live', code: 'invalid_values', message: validated.message }
    }

    const jobKey = `${form.jenkinsUrl}\0${form.jobPath}`
    if (inFlightJenkinsBuilds.has(jobKey)) {
      return {
        ok: false,
        mode: 'live',
        code: 'already_starting',
        message: 'A build start for this job is already in progress. Wait for it to finish.'
      }
    }

    // Consume formId strictly before the POST so a double click can never send two POSTs.
    jenkinsBuildForms.delete(formId)
    inFlightJenkinsBuilds.add(jobKey)
    let acceptedEntry: { jobPath: string; buildNumber?: number; minBuildNumber?: number; startedAt: number } | null = null
    let res: JenkinsBuildStartResult
    try {
      res = await triggerJenkinsBuild({
        settings,
        token,
        jobPath: form.jobPath,
        encodedParams: validated.encoded,
        hasParameters: form.parameters.length > 0,
        openInJenkinsUrl: form.openInJenkinsUrl,
        onAccepted: async () => {
          const startedAt = Date.now()
          acceptedEntry = {
            jobPath: form.jobPath,
            minBuildNumber: (form.lastBuildNumber ?? 0) + 1,
            startedAt
          }
          const prevList = (liveState.selfStartedJenkinsBuilds ?? []).filter((e) => startedAt - e.startedAt <= 60 * 60_000)
          prevList.push(acceptedEntry)
          liveState.selfStartedJenkinsBuilds = prevList.slice(-50)
          try {
            await persistModeState('live')
          } catch (err) {
            // Never turn an accepted build into an error if saving fails.
            logWorkerError('persist self-started Jenkins build failed', err)
          }
        }
      })
    } finally {
      inFlightJenkinsBuilds.delete(jobKey)
    }

    if (!res.ok && acceptedEntry) {
      liveState.selfStartedJenkinsBuilds = (liveState.selfStartedJenkinsBuilds ?? []).filter((e) => e !== acceptedEntry)
      try {
        await persistModeState('live')
      } catch (err) {
        logWorkerError('cleanup cancelled Jenkins build failed', err)
      }
    } else if (acceptedEntry && res.buildNumber !== undefined) {
      const entry = acceptedEntry as { jobPath: string; buildNumber?: number; minBuildNumber?: number; startedAt: number }
      entry.buildNumber = res.buildNumber
      delete entry.minBuildNumber
      const seen = new Set(liveState.seenIds.jenkins)
      seen.add(`jenkins:build:${form.jobPath}:${res.buildNumber}:RUNNING`)
      liveState.seenIds.jenkins = Array.from(seen)
      try {
        await persistModeState('live')
      } catch (err) {
        logWorkerError('update self-started Jenkins build failed', err)
      }
    }
    if (res.ok) {
      // Poll Jenkins once so the started build appears in Activity without turning start success into a failure.
      if (!poller.isRunning() && !disposed) {
        void (async () => {
          try {
            const runners = makeRunners()
            const pollRes = await poller.runOnce({
              manual: true,
              targetProviders: ['jenkins'],
              settings,
              hasSecret: Object.fromEntries(PROVIDER_IDS.map((p) => [p, Boolean(secretCache[p])])) as Record<ProviderId, boolean>,
              extraSecrets: Object.values(secretCache).filter((x): x is string => Boolean(x)),
              runners,
              state: liveState
            })
            if (pollRes.changed) {
              await persistModeState('live')
              await broadcastState()
            }
          } catch (err) {
            logWorkerError('post-build Jenkins poll failed', err)
          }
        })()
      }
    }
    return toJsonSafe(res)
  })

  handlePanel('delivery.removeLink', async (input) => {
    await ensureReady()
    const state = currentModeState()
    const key = canonicalTicketKey(String(input?.ticketKey ?? ''))
    const linkId = String(input?.linkId ?? '')
    if (key && state.links[key]) {
      state.links[key] = state.links[key].filter((l) => l.id !== linkId)
      if (state.links[key].length === 0) delete state.links[key]
      await persistModeState(settings.demoMode ? 'demo' : 'live')
      await broadcastState()
    }
    return buildSnapshot()
  })

  const applyExternalSettings = async (next: DeliverySettings): Promise<void> => {
    const changedProviders = changedConnectionProviders(settings, next)
    const modeChanged = next.demoMode !== settings.demoMode
    if (modeChanged) {
      queuedFullPoll = null
      modeEpoch += 1
    }
    settings = next
    applyConnectionChanges(changedProviders)
    if (modeChanged) {
      recentNotifications = []
      if (settings.demoMode) ensureDemoSeeded()
    }
    syncProviderHealth()
    scheduleNextPoll()
    await broadcastState()
    syncUpdateCheckPolicy()
  }

  orca.settings.onDidChange(() => {
    if (settingsWriteDepth > 0) {
      externalSettingsChangePending = true
      return
    }
    void (async () => {
      try {
        const raw = await orca.settings.get()
        const next = coerceSettings(raw as Record<string, unknown>)
        if (settingsWriteDepth > 0) {
          externalSettingsChangePending = true
          return
        }
        await applyExternalSettings(next)
      } catch {
        // Ignore transient read error
      }
    })()
  })

  activeDeactivate = () => {
    disposed = true
    queuedFullPoll = null
    modeEpoch += 1
    clearTimer()
    clearUpdateCheckTimer()
    updateCheckAbort?.abort()
    updateCheckAbort = null
    activeDeactivate = null
  }
}

export function deactivate(): void {
  if (activeDeactivate) {
    activeDeactivate()
  }
}
