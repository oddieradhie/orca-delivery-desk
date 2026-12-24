import type { OrcaWorkerApi, Tone } from 'orca/worker'
import type {
  ActivityEvent,
  AppSnapshot,
  DeliverySettings,
  PollIntervalSec,
  ProviderId,
  SecretSaveResult,
  SecretStatus,
  SettingsUpdateResult
} from './protocol'
import {
  ALLOWED_INTERVALS,
  APP_BRAND,
  APP_VERSION,
  APP_VERSION_LABEL,
  DEFAULT_SETTINGS,
  SECRET_KEYS
} from './protocol'
import { createDemoDataset, createDemoFollowUpEvent } from './core/demo'
import { OrcaBridge } from './core/orcaBridge'
import { PollingCoordinator, type ProviderRunner } from './core/poller'
import { sanitizeErrorMessage, validateServiceUrl } from './core/security'
import {
  DEMO_STORAGE_KEY,
  LIVE_STORAGE_KEY,
  createEmptyModeState,
  normalizeLoadedState,
  trimForPersistence,
  type PersistedModeState
} from './core/store'
import { fetchGitLab, validateGitLabConfig } from './providers/gitlab'
import { fetchJenkins, validateJenkinsConfig } from './providers/jenkins'
import { fetchKerjanMcp, validateKerjanConfig } from './providers/kerjan'

const STATUS_BAR_ITEM_ID = 'delivery-desk-unread'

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
    desktopNotifications: Boolean(s.desktopNotifications),
    fetchBuildLogs: Boolean(s.fetchBuildLogs),
    kerjanEnabled: Boolean(s.kerjanEnabled),
    kerjanUrl: typeof s.kerjanUrl === 'string' ? s.kerjanUrl.trim() : DEFAULT_SETTINGS.kerjanUrl,
    kerjanProject: typeof s.kerjanProject === 'string' ? s.kerjanProject.trim() : DEFAULT_SETTINGS.kerjanProject,
    gitlabEnabled: Boolean(s.gitlabEnabled),
    gitlabUrl: typeof s.gitlabUrl === 'string' && s.gitlabUrl.trim() ? s.gitlabUrl.trim() : DEFAULT_SETTINGS.gitlabUrl,
    gitlabProjects: typeof s.gitlabProjects === 'string' ? s.gitlabProjects.trim() : DEFAULT_SETTINGS.gitlabProjects,
    jenkinsEnabled: Boolean(s.jenkinsEnabled),
    jenkinsUrl: typeof s.jenkinsUrl === 'string' ? s.jenkinsUrl.trim() : DEFAULT_SETTINGS.jenkinsUrl,
    jenkinsJobs: typeof s.jenkinsJobs === 'string' ? s.jenkinsJobs.trim() : DEFAULT_SETTINGS.jenkinsJobs,
    jenkinsUsername: typeof s.jenkinsUsername === 'string' ? s.jenkinsUsername.trim() : DEFAULT_SETTINGS.jenkinsUsername
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  if (activeDeactivate) {
    activeDeactivate()
  }

  let disposed = false
  let settings: DeliverySettings = { ...DEFAULT_SETTINGS }
  let liveState: PersistedModeState = createEmptyModeState()
  let demoState: PersistedModeState = createEmptyModeState()
  let demoSeq = 0
  let nextPollAt: number | null = null
  let recentNotifications: ActivityEvent[] = []
  let secretProtection: 'os-keyring' | 'unavailable' = 'unavailable'
  const poller = new PollingCoordinator()
  const bridge = new OrcaBridge({ host: orca.host })
  const secretCache: Record<ProviderId, string | null> = { kerjan: null, gitlab: null, jenkins: null }

  const currentModeState = (): PersistedModeState => (settings.demoMode ? demoState : liveState)

  const currentSecretStatus = (): SecretStatus => ({
    protection: secretProtection,
    configured: {
      kerjan: Boolean(secretCache.kerjan),
      gitlab: Boolean(secretCache.gitlab),
      jenkins: Boolean(secretCache.jenkins)
    }
  })

  const logSafe = (msg: string) => {
    try {
      orca.log(sanitizeErrorMessage(msg, Object.values(secretCache).filter((x): x is string => Boolean(x))))
    } catch {
      // Ignore logging failures
    }
  }

  const refreshSecrets = async (): Promise<void> => {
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

    for (const p of ['kerjan', 'gitlab', 'jenkins'] as const) {
      try {
        const val = await orca.secrets.get(SECRET_KEYS[p])
        secretCache[p] = typeof val === 'string' && val.trim() ? val.trim() : null
      } catch {
        secretCache[p] = null
      }
    }
  }

  const persistModeState = async (mode: 'live' | 'demo'): Promise<void> => {
    try {
      const key = mode === 'demo' ? DEMO_STORAGE_KEY : LIVE_STORAGE_KEY
      const payload = trimForPersistence(mode === 'demo' ? demoState : liveState)
      await orca.storage.set(key, payload as unknown as Parameters<typeof orca.storage.set>[1])
    } catch (err) {
      logSafe(`Gagal menyimpan state ${mode}: ${sanitizeErrorMessage(err)}`)
    }
  }

  const buildSnapshot = (): AppSnapshot => {
    const mode = settings.demoMode ? 'demo' : 'live'
    const state = currentModeState()
    const unreadCount = state.events.filter((e) => e.unread).length
    return {
      version: APP_VERSION,
      versionLabel: APP_VERSION_LABEL,
      brand: APP_BRAND,
      mode,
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
      recentNotifications: recentNotifications.slice(0, 5)
    }
  }

  const updateStatusBar = async (): Promise<void> => {
    if (!orca.host.has('statusBar.update')) return
    const state = currentModeState()
    const unread = state.events.filter((e) => e.unread).length
    const hasError = (['kerjan', 'gitlab', 'jenkins'] as const).some(
      (p) => state.providerHealth[p].state === 'error' || state.providerHealth[p].state === 'backoff'
    )
    let tone: Tone = 'neutral'
    if (hasError) tone = 'warning'
    else if (unread > 0) tone = 'accent'

    const parts = [`${APP_BRAND} ${APP_VERSION_LABEL}`]
    if (settings.demoMode) parts.push('mode demo')
    if (state.paused) parts.push('polling dijeda')
    parts.push(unread > 0 ? `${unread} belum dibaca` : 'tidak ada aktivitas belum dibaca')
    if (hasError) parts.push('ada gangguan sumber')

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

  const broadcastState = async (): Promise<void> => {
    const snapshot = buildSnapshot()
    try {
      orca.panels.post('delivery.state', snapshot)
    } catch {
      // No open panels
    }
    await updateStatusBar()
  }

  const emitNotifications = async (newEvents: ActivityEvent[]): Promise<void> => {
    if (newEvents.length === 0) return
    recentNotifications = [...newEvents, ...recentNotifications].slice(0, 8)
    try {
      orca.panels.post('delivery.notify', { events: newEvents.slice(0, 5) })
    } catch {
      // No open panels
    }
    if (settings.desktopNotifications && !settings.demoMode && orca.host.has('notifications.show')) {
      const top = newEvents[0]
      const title =
        newEvents.length > 1
          ? `${APP_BRAND}: ${newEvents.length} aktivitas baru`
          : `${APP_BRAND} · ${top.ticketKey ?? top.provider}`
      try {
        await orca.host.call('notifications.show', {
          title,
          body: `${top.title} (${top.author})`
        })
      } catch {
        // Notification refused/unavailable
      }
    }
  }

  const makeRunners = (): Record<ProviderId, ProviderRunner> => ({
    kerjan: {
      id: 'kerjan',
      isEnabled: (s) => s.kerjanEnabled,
      isConfigured: (s, hasSecret) => validateKerjanConfig(s, hasSecret),
      fetch: () => fetchKerjanMcp({ settings, token: secretCache.kerjan })
    },
    gitlab: {
      id: 'gitlab',
      isEnabled: (s) => s.gitlabEnabled,
      isConfigured: (s, hasSecret) => validateGitLabConfig(s, hasSecret),
      fetch: () => fetchGitLab({ settings, token: secretCache.gitlab })
    },
    jenkins: {
      id: 'jenkins',
      isEnabled: (s) => s.jenkinsEnabled,
      isConfigured: (s, hasSecret) => validateJenkinsConfig(s, hasSecret),
      fetch: () => fetchJenkins({ settings, token: secretCache.jenkins })
    }
  })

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
      void runPoll(false)
    }, waitMs)
  }

  const ensureDemoSeeded = () => {
    if (demoState.events.length === 0 && demoState.tickets.length === 0) {
      const seed = createDemoDataset()
      demoState.tickets = seed.tickets
      demoState.events = seed.events
      demoState.links = seed.links
      demoState.providerHealth = seed.providers
      demoState.baselineDone = ['kerjan', 'gitlab', 'jenkins']
      demoState.lastPollAt = Date.now()
    }
  }

  const runPoll = async (manual: boolean): Promise<AppSnapshot> => {
    if (disposed) return buildSnapshot()
    if (settings.demoMode) {
      ensureDemoSeeded()
      if (manual || demoSeq === 0) {
        const nextEv = createDemoFollowUpEvent(demoSeq)
        if (nextEv && !demoState.events.some((e) => e.id === nextEv.id)) {
          demoSeq += 1
          demoState.events = [nextEv, ...demoState.events]
          if (nextEv.ticketKey === 'DEMO-102' && nextEv.stateLabel === 'Disetujui') {
            demoState.tickets = demoState.tickets.map((t) =>
              t.key === 'DEMO-102' && t.mr
                ? { ...t, mr: { ...t.mr, reviewLabel: 'Disetujui', reviewTone: 'green' }, updatedAt: nextEv.timestamp }
                : t
            )
          }
          demoState.lastPollAt = Date.now()
          await persistModeState('demo')
          await emitNotifications([nextEv])
        } else {
          demoState.lastPollAt = Date.now()
        }
      }
      scheduleNextPoll()
      await broadcastState()
      return buildSnapshot()
    }

    const res = await poller.runOnce({
      manual,
      now: Date.now(),
      settings,
      hasSecret: {
        kerjan: Boolean(secretCache.kerjan),
        gitlab: Boolean(secretCache.gitlab),
        jenkins: Boolean(secretCache.jenkins)
      },
      extraSecrets: Object.values(secretCache).filter((x): x is string => Boolean(x)),
      runners: makeRunners(),
      state: liveState
    })

    if (!res.skipped) {
      await persistModeState('live')
      if (res.newEvents.length > 0) {
        await emitNotifications(res.newEvents)
      }
    }

    scheduleNextPoll()
    await broadcastState()
    return buildSnapshot()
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

    try {
      demoState = normalizeLoadedState(await orca.storage.get(DEMO_STORAGE_KEY))
    } catch {
      demoState = createEmptyModeState()
    }

    if (settings.demoMode) {
      ensureDemoSeeded()
    }

    // Initialize disabled/unconfigured health states cleanly for live mode
    const runners = makeRunners()
    for (const p of ['kerjan', 'gitlab', 'jenkins'] as const) {
      if (!runners[p].isEnabled(settings)) {
        liveState.providerHealth[p].state = 'disabled'
      } else {
        const cfg = runners[p].isConfigured(settings, Boolean(secretCache[p]))
        if (!cfg.ok) {
          liveState.providerHealth[p].state = 'unconfigured'
          liveState.providerHealth[p].lastError = cfg.reason ?? null
        } else if (liveState.providerHealth[p].lastSuccessAt === null && liveState.providerHealth[p].consecutiveErrors === 0) {
          liveState.providerHealth[p].state = 'ready'
          liveState.providerHealth[p].lastError = null
        }
      }
    }

    await broadcastState()
    scheduleNextPoll()
  }

  const initPromise = loadAll()

  const ensureReady = async () => {
    await initPromise
  }

  // Commands
  orca.commands.register('delivery-desk.refresh', async () => {
    await ensureReady()
    const snap = await runPoll(true)
    return `${APP_BRAND} ${APP_VERSION_LABEL}: diperiksa. ${snap.unreadCount} belum dibaca.`
  })

  orca.commands.register('delivery-desk.togglePause', async () => {
    await ensureReady()
    const state = currentModeState()
    state.paused = !state.paused
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    scheduleNextPoll()
    await broadcastState()
    return state.paused ? `${APP_BRAND}: polling dijeda.` : `${APP_BRAND}: polling dilanjutkan.`
  })

  orca.commands.register('delivery-desk.status', async () => {
    await ensureReady()
    const snap = buildSnapshot()
    const pStatus = (['kerjan', 'gitlab', 'jenkins'] as const)
      .map((p) => `${p}=${snap.providers[p].state}`)
      .join(', ')
    return `${APP_BRAND} ${APP_VERSION_LABEL} (${snap.mode}): ${snap.unreadCount} belum dibaca, polling ${snap.paused ? 'dijeda' : snap.settings.pollIntervalSec + ' dtk'} [${pStatus}]`
  })

  // Panel handlers
  orca.panels.handle('delivery.getState', async () => {
    await ensureReady()
    return buildSnapshot()
  })

  orca.panels.handle('delivery.pollNow', async () => {
    await ensureReady()
    return runPoll(true)
  })

  orca.panels.handle('delivery.setPaused', async (input) => {
    await ensureReady()
    const state = currentModeState()
    state.paused = Boolean(input?.paused)
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    scheduleNextPoll()
    await broadcastState()
    return buildSnapshot()
  })

  orca.panels.handle('delivery.setInterval', async (input) => {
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

  orca.panels.handle('delivery.markRead', async (input) => {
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

  orca.panels.handle('delivery.markAllRead', async () => {
    await ensureReady()
    const state = currentModeState()
    for (const ev of state.events) ev.unread = false
    state.unreadIds = []
    await persistModeState(settings.demoMode ? 'demo' : 'live')
    await broadcastState()
    return buildSnapshot()
  })

  orca.panels.handle('delivery.toggleFollow', async (input) => {
    await ensureReady()
    const state = currentModeState()
    const key = String(input?.ticketKey ?? '').trim().toUpperCase()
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

  orca.panels.handle('delivery.updateSettings', async (input): Promise<SettingsUpdateResult> => {
    await ensureReady()
    const patch = (input ?? {}) as Partial<DeliverySettings>
    const next = coerceSettings({ ...settings, ...patch })

    // Validate enabled provider URLs before persisting
    const urlChecks: Array<{ enabled: boolean; url: string; label: string }> = [
      { enabled: next.kerjanEnabled, url: next.kerjanUrl, label: 'URL Kerjan MCP' },
      { enabled: next.gitlabEnabled, url: next.gitlabUrl, label: 'URL GitLab' },
      { enabled: next.jenkinsEnabled, url: next.jenkinsUrl, label: 'URL Jenkins' }
    ]
    for (const check of urlChecks) {
      if (check.enabled && check.url) {
        const res = validateServiceUrl(check.url, { allowLocalHttp: next.allowLocalHttp, label: check.label })
        if (!res.ok) {
          return { ok: false, message: res.error, snapshot: buildSnapshot() }
        }
      }
    }

    const modeChanged = next.demoMode !== settings.demoMode
    settings = next

    for (const [key, value] of Object.entries(next)) {
      try {
        await orca.settings.set(key, value)
      } catch {
        // Ignore single-key refusal in partial mock hosts
      }
    }

    if (modeChanged) {
      recentNotifications = []
      if (settings.demoMode) ensureDemoSeeded()
    }

    const runners = makeRunners()
    for (const p of ['kerjan', 'gitlab', 'jenkins'] as const) {
      if (!runners[p].isEnabled(settings)) {
        liveState.providerHealth[p].state = 'disabled'
        liveState.providerHealth[p].lastError = null
        liveState.providerHealth[p].nextRetryAt = null
      } else {
        const cfg = runners[p].isConfigured(settings, Boolean(secretCache[p]))
        if (!cfg.ok) {
          liveState.providerHealth[p].state = 'unconfigured'
          liveState.providerHealth[p].lastError = cfg.reason ?? null
        } else if (liveState.providerHealth[p].state === 'disabled' || liveState.providerHealth[p].state === 'unconfigured') {
          liveState.providerHealth[p].state = liveState.providerHealth[p].lastSuccessAt ? 'ok' : 'ready'
          liveState.providerHealth[p].lastError = null
        }
      }
    }

    await persistModeState('live')
    if (settings.demoMode) await persistModeState('demo')
    scheduleNextPoll()
    await broadcastState()

    return { ok: true, message: 'Pengaturan disimpan.', snapshot: buildSnapshot() }
  })

  orca.panels.handle('delivery.saveSecret', async (input): Promise<SecretSaveResult> => {
    await ensureReady()
    const provider = input?.provider
    const token = typeof input?.token === 'string' ? input.token.trim() : ''
    if (provider !== 'kerjan' && provider !== 'gitlab' && provider !== 'jenkins') {
      return { ok: false, code: 'invalid_input', message: 'Sumber data tidak valid.' }
    }
    if (!token) {
      return { ok: false, code: 'invalid_input', message: 'Token tidak boleh kosong.' }
    }

    await refreshSecrets()
    if (secretProtection !== 'os-keyring') {
      return {
        ok: false,
        code: 'secrets_unavailable',
        message: 'Penyimpanan rahasia sistem operasi (OS keyring) tidak tersedia. Token tidak disimpan demi keamanan.',
        secretStatus: currentSecretStatus()
      }
    }

    try {
      await orca.secrets.set(SECRET_KEYS[provider], token)
      secretCache[provider] = token
      const runner = makeRunners()[provider]
      if (runner.isEnabled(settings)) {
        const cfg = runner.isConfigured(settings, true)
        if (cfg.ok) {
          liveState.providerHealth[provider].state = liveState.providerHealth[provider].lastSuccessAt ? 'ok' : 'ready'
          liveState.providerHealth[provider].lastError = null
        } else {
          liveState.providerHealth[provider].state = 'unconfigured'
          liveState.providerHealth[provider].lastError = cfg.reason ?? null
        }
      }
      await broadcastState()
      return {
        ok: true,
        message: `Token ${provider} disimpan secara terenkripsi di Orca secrets.`,
        secretStatus: currentSecretStatus()
      }
    } catch (err) {
      return {
        ok: false,
        code: 'failed',
        message: `Gagal menyimpan token: ${sanitizeErrorMessage(err, [token])}`,
        secretStatus: currentSecretStatus()
      }
    }
  })

  orca.panels.handle('delivery.deleteSecret', async (input): Promise<SecretSaveResult> => {
    await ensureReady()
    const provider = input?.provider
    if (provider !== 'kerjan' && provider !== 'gitlab' && provider !== 'jenkins') {
      return { ok: false, code: 'invalid_input', message: 'Sumber data tidak valid.' }
    }
    try {
      await orca.secrets.delete(SECRET_KEYS[provider])
      secretCache[provider] = null
      if (makeRunners()[provider].isEnabled(settings)) {
        liveState.providerHealth[provider].state = 'unconfigured'
        liveState.providerHealth[provider].lastError = `Token ${provider} belum disimpan di Orca secrets.`
      }
      await broadcastState()
      return {
        ok: true,
        message: `Token ${provider} dihapus dari Orca secrets.`,
        secretStatus: currentSecretStatus()
      }
    } catch (err) {
      return {
        ok: false,
        code: 'failed',
        message: `Gagal menghapus token: ${sanitizeErrorMessage(err)}`,
        secretStatus: currentSecretStatus()
      }
    }
  })

  orca.panels.handle('delivery.listDestinations', async () => {
    await ensureReady()
    return bridge.listDestinations()
  })

  orca.panels.handle('delivery.listBotChats', async (input) => {
    await ensureReady()
    return bridge.listBotChats(String(input?.botName ?? ''))
  })

  orca.panels.handle('delivery.sendToOrca', async (input) => {
    await ensureReady()
    const effectiveDemo = Boolean(settings.demoMode || input?.demoMode)
    const result = await bridge.sendToOrca({ ...input, demoMode: effectiveDemo })
    if (result.ok && result.link) {
      const targetState = effectiveDemo ? demoState : liveState
      const key = result.link.ticketKey.toUpperCase()
      const existing = targetState.links[key] ?? []
      // Deduplicate same bot+chat or agent+workspace link
      const filtered = existing.filter((l) => {
        if (l.kind !== result.link!.kind) return true
        if (l.kind === 'bot') return l.targetName !== result.link!.targetName || l.chatId !== result.link!.chatId
        return l.targetId !== result.link!.targetId || l.workspaceId !== result.link!.workspaceId
      })
      targetState.links[key] = [...filtered, result.link]
      await persistModeState(effectiveDemo ? 'demo' : 'live')
      await broadcastState()
    }
    return result
  })

  orca.panels.handle('delivery.removeLink', async (input) => {
    await ensureReady()
    const state = currentModeState()
    const key = String(input?.ticketKey ?? '').trim().toUpperCase()
    const linkId = String(input?.linkId ?? '')
    if (key && state.links[key]) {
      state.links[key] = state.links[key].filter((l) => l.id !== linkId)
      if (state.links[key].length === 0) delete state.links[key]
      await persistModeState(settings.demoMode ? 'demo' : 'live')
      await broadcastState()
    }
    return buildSnapshot()
  })

  // Listen to external setting changes from Orca Settings UI
  orca.settings.onDidChange(() => {
    void (async () => {
      try {
        const raw = await orca.settings.get()
        settings = coerceSettings(raw as Record<string, unknown>)
        if (settings.demoMode) ensureDemoSeeded()
        scheduleNextPoll()
        await broadcastState()
      } catch {
        // Ignore transient read error
      }
    })()
  })

  activeDeactivate = () => {
    disposed = true
    clearTimer()
    activeDeactivate = null
  }
}

export function deactivate(): void {
  if (activeDeactivate) {
    activeDeactivate()
  }
}
