import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  OrcaAgentSummary,
  OrcaBotChatSummary,
  OrcaBotSummary,
  OrcaDestinations,
  OrcaWorkspaceSummary,
  RuntimeCapabilities,
  SendToOrcaInput,
  SendToOrcaResult,
  TicketOrcaLink
} from '../protocol'
import { redactSecrets, sanitizeErrorMessage } from './security'

export interface ExecCommandResult {
  code: number
  stdout: string
  stderr: string
  timedOut?: boolean
  aborted?: boolean
  error?: string
}

export interface ExecCommandOptions {
  stdin?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export type ExecCommandFn = (
  bin: string,
  args: readonly string[],
  options?: ExecCommandOptions
) => Promise<ExecCommandResult>

export interface HostBridgeApi {
  has(method: string): boolean
  call(method: string, params?: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
}

export interface OrcaBridgeDeps {
  host: HostBridgeApi
  execFn?: ExecCommandFn
  cliBin?: string
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  fileExistsExecutable?: (filePath: string) => boolean
  homeDir?: string
  now?: () => number
  probeCacheTtlMs?: number
}

const CLI_PROBE_TIMEOUT_MS = 4_000
const CLI_RESOLVE_BUDGET_MS = 7_000
const CLI_LIST_TIMEOUT_MS = 6_000
const CLI_SEND_TIMEOUT_MS = 12_000
const MAX_CLI_BUFFER = 512 * 1024
const DEFAULT_PROBE_CACHE_TTL_MS = 60_000

function defaultIsExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export const defaultExecFile: ExecCommandFn = (bin, args, options = {}) =>
  new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ code: -1, stdout: '', stderr: 'Request cancelled.', aborted: true })
      return
    }

    let settled = false
    let timedOut = false
    let aborted = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let killTimer: ReturnType<typeof setTimeout> | null = null

    const child = execFile(
      bin,
      [...args],
      {
        shell: false,
        maxBuffer: MAX_CLI_BUFFER,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (killTimer) clearTimeout(killTimer)
        options.signal?.removeEventListener('abort', onAbort)
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '')
        if (!error) {
          resolve({ code: 0, stdout: out, stderr: err })
          return
        }
        const exitCode =
          typeof (error as NodeJS.ErrnoException).code === 'number'
            ? Number((error as NodeJS.ErrnoException).code)
            : 1
        resolve({
          code: exitCode || 1,
          stdout: out,
          stderr: err || error.message,
          timedOut,
          aborted,
          error: error.message
        })
      }
    )

    const stopChild = () => {
      if (settled) return
      try {
        child.kill('SIGTERM')
      } catch {
        // Ignore kill failure if child already exited
      }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          if (settled) return
          try {
            child.kill('SIGKILL')
          } catch {
            // Ignore kill failure if child already exited
          }
        }, 500)
        killTimer.unref?.()
      }
    }

    const onAbort = () => {
      aborted = true
      stopChild()
    }

    const timeoutMs = options.timeoutMs ?? CLI_LIST_TIMEOUT_MS
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        stopChild()
      }, timeoutMs)
    }

    options.signal?.addEventListener('abort', onAbort, { once: true })

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore broken pipe; exit handler reports command outcome
      })
      child.stdin.end(options.stdin, 'utf8')
    }
  })

export function hasOrchestrationSenderIdentity(
  env: Record<string, string | undefined> = process.env
): boolean {
  // Same caller identity sources the official CLI resolves for `orchestration send`.
  return Boolean(
    (env.ORCA_AGENT_SESSION_ID && env.ORCA_AGENT_SESSION_ID.trim()) ||
      (env.ORCA_TERMINAL_HANDLE && env.ORCA_TERMINAL_HANDLE.trim())
  )
}

export function isLikelyOrcaCliHelp(helpOutput: string): boolean {
  if (!helpOutput) return false
  // Guard against Linux GNOME Orca screen reader (/usr/bin/orca)
  if (/screen\s*reader|braille|speech-dispatcher|at-spi|gnome/i.test(helpOutput)) {
    return false
  }
  return /\borchestration\b/i.test(helpOutput) && /\bplugin\b/i.test(helpOutput)
}

export function resolveOrcaCliCandidates(deps: {
  cliBin?: string
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  homeDir?: string
  fileExistsExecutable?: (filePath: string) => boolean
}): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (val: string | undefined) => {
    const trimmed = (val ?? '').trim()
    if (!trimmed || /[\r\n\0]/.test(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    candidates.push(trimmed)
  }

  // 1. Explicit override / ORCA_CLI_COMMAND always wins first
  if (deps.cliBin) push(deps.cliBin)
  if (deps.env?.ORCA_CLI_COMMAND) push(deps.env.ORCA_CLI_COMMAND)

  const platform = deps.platform ?? process.platform
  const checkExec = deps.fileExistsExecutable ?? defaultIsExecutable
  const home = deps.homeDir ?? homedir()

  // 2. Known Orca desktop/server CLI locations on Linux/POSIX
  if (platform === 'linux') {
    const knownPaths = [
      join(home, '.config', 'orca', 'cli', 'bin', 'orca-ide'),
      join(home, '.config', 'orca', 'cli', 'bin', 'orca'),
      '/opt/orca-server/bin/orca-ide',
      '/usr/local/bin/orca-ide',
      '/usr/bin/orca-ide'
    ]
    for (const p of knownPaths) {
      if (checkExec(p)) push(p)
    }
    // On Linux `/usr/bin/orca` is commonly the GNOME Orca screen reader. Never probe or run
    // bare `orca` here; use the desktop `orca-ide` shim (or explicit ORCA_CLI_COMMAND) instead.
    push('orca-ide')
  } else {
    push('orca')
    push('orca-ide')
  }

  return candidates
}

function safeJsonParse(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw.trim())
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function buildOrchestrationSendArgs(params: {
  botName: string
  chatMode: 'existing' | 'new' | 'home'
  chatId?: string
  confirmHome?: boolean
  subject: string
}): string[] {
  const cleanBot = params.botName.trim()
  if (!cleanBot || /[\r\n\0]/.test(cleanBot)) {
    throw new Error('Bot name is not valid.')
  }
  const cleanSubject = params.subject.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 140) || 'Delivery Desk update'
  const args = ['orchestration', 'send', '--to', `bot:${cleanBot}`]

  if (params.chatMode === 'existing') {
    const cid = (params.chatId ?? '').trim()
    if (!cid || /[\r\n\0]/.test(cid)) {
      throw new Error('A target chat ID is required for the active chat mode.')
    }
    args.push('--chat', cid)
  } else if (params.chatMode === 'new') {
    args.push('--chat', 'new')
  } else if (params.chatMode === 'home') {
    if (!params.confirmHome) {
      throw new Error('Home Chat must be selected explicitly before sending.')
    }
  }

  args.push('--type', 'handoff', '--subject', cleanSubject, '--body-file', '-', '--json')
  return args
}

export function buildSendCopyPrompt(input: Pick<SendToOrcaInput, 'subject' | 'message'>): string {
  const subj = input.subject.trim()
  const msg = input.message.trim()
  if (!subj) return msg
  if (msg.startsWith(subj)) return msg
  return `${subj}\n\n${msg}`
}

export interface SendReceiptTarget {
  botName?: string
  botId?: string
  chatId?: string
  chatMode?: 'existing' | 'new' | 'home'
}

function normalizeReceiptChatId(value: string): string {
  return value.trim().toLowerCase().replace(/^chat:/, '').replace(/^orca_session_id:/, '')
}

export function chatIdReceiptMatches(receiptChatId: string | undefined, targetChatId: string | undefined): boolean {
  if (!receiptChatId || !targetChatId) return false
  return normalizeReceiptChatId(receiptChatId) === normalizeReceiptChatId(targetChatId)
}

function receiptTargetMatches(addresses: readonly string[], target: SendReceiptTarget | undefined): boolean {
  if (!target) return false
  const expectedChatId = target.chatId ? normalizeReceiptChatId(target.chatId) : ''
  const expectedBotNames = [target.botName, target.botId]
    .map((v) => (v ? v.trim().toLowerCase() : ''))
    .filter(Boolean)
  if (!expectedChatId && expectedBotNames.length === 0) return false

  // When the user picked a specific chat, only that chat's ID/address proves the target.
  // A bot address on the receipt would also match other chats of the same bot.
  if (expectedChatId) {
    return addresses.some((raw) => {
      const address = raw.trim().toLowerCase()
      return (
        address !== '' &&
        (normalizeReceiptChatId(address) === expectedChatId ||
          address === `chat:${expectedChatId}` ||
          address === `orca_session_id:${expectedChatId}`)
      )
    })
  }

  return addresses.some((raw) => {
    const address = raw.trim().toLowerCase()
    return address !== '' && expectedBotNames.some((bot) => address === `bot:${bot}` || address === bot)
  })
}

export function parseSendReceipt(
  parsed: Record<string, unknown> | null,
  target?: SendReceiptTarget
): {
  messageId?: string
  recipients?: string[]
  chatId?: string
  targetConfirmed: boolean
} {
  const result = (parsed?.result ?? null) as Record<string, unknown> | null
  if (!result || typeof result !== 'object') {
    return { targetConfirmed: false }
  }
  const messageId =
    typeof result.messageId === 'string' && result.messageId.trim()
      ? result.messageId.trim()
      : undefined

  let recipients: string[] | undefined
  if (Array.isArray(result.recipients)) {
    const list = result.recipients
      .map((r) => {
        if (typeof r === 'string') return r.trim()
        if (r && typeof r === 'object') {
          const obj = r as Record<string, unknown>
          return String(
            obj.address ?? obj.handle ?? obj.id ?? obj.chatId ?? obj.chat ?? obj.name ?? ''
          ).trim()
        }
        return ''
      })
      .filter(Boolean)
    if (list.length > 0) recipients = list
  }

  const chatId =
    typeof result.chatId === 'string' && result.chatId.trim()
      ? result.chatId.trim()
      : typeof result.chat === 'string' && result.chat.trim()
        ? result.chat.trim()
        : undefined

  // Only the destination ID/address on the receipt can confirm the target; messageId alone
  // proves the CLI accepted a message, not where it landed.
  const targetAddresses: string[] = []
  if (chatId) targetAddresses.push(chatId)
  for (const key of ['to', 'target'] as const) {
    const val = result[key]
    if (typeof val === 'string' && val.trim()) targetAddresses.push(val.trim())
  }
  if (recipients) targetAddresses.push(...recipients)

  const chatIdConflict = Boolean(chatId && target?.chatId && !chatIdReceiptMatches(chatId, target.chatId))

  return {
    messageId,
    recipients,
    chatId,
    targetConfirmed: !chatIdConflict && receiptTargetMatches(targetAddresses, target)
  }
}

export class OrcaBridge {
  private readonly host: HostBridgeApi
  private readonly execFn: ExecCommandFn
  private readonly cliCandidates: string[]
  private readonly env: Record<string, string | undefined>
  private readonly now: () => number
  private readonly probeCacheTtlMs: number

  private resolvedBin: string | null = null
  private cachedProbe: { at: number; caps: RuntimeCapabilities } | null = null
  private probeInFlight: Promise<RuntimeCapabilities> | null = null

  constructor(deps: OrcaBridgeDeps) {
    this.host = deps.host
    this.execFn = deps.execFn ?? defaultExecFile
    this.env = deps.env ?? process.env
    this.cliCandidates = resolveOrcaCliCandidates({
      cliBin: deps.cliBin,
      env: this.env,
      platform: deps.platform,
      homeDir: deps.homeDir,
      fileExistsExecutable: deps.fileExistsExecutable
    })
    this.now = deps.now ?? (() => Date.now())
    this.probeCacheTtlMs = deps.probeCacheTtlMs ?? DEFAULT_PROBE_CACHE_TTL_MS
  }

  public getResolvedCliBin(): string | null {
    return this.resolvedBin
  }

  public invalidateProbeCache(): void {
    this.cachedProbe = null
    this.resolvedBin = null
  }

  private async resolveCliBinary(signal?: AbortSignal): Promise<string | null> {
    if (this.resolvedBin) return this.resolvedBin
    const deadline = Date.now() + CLI_RESOLVE_BUDGET_MS
    for (const candidate of this.cliCandidates) {
      if (signal?.aborted) return null
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      // Verify candidate is actually Orca CLI (and NOT GNOME Orca screen reader on Linux)
      const helpRes = await this.execFn(candidate, ['--help'], {
        timeoutMs: Math.min(CLI_PROBE_TIMEOUT_MS, remaining),
        signal
      })
      if (helpRes.aborted) return null
      if (helpRes.code === 0 && !helpRes.timedOut && isLikelyOrcaCliHelp(helpRes.stdout)) {
        this.resolvedBin = candidate
        return candidate
      }
    }
    return null
  }

  public async detectCapabilities(options?: { force?: boolean; signal?: AbortSignal }): Promise<RuntimeCapabilities> {
    const force = Boolean(options?.force)
    const now = this.now()
    if (!force && this.cachedProbe && now - this.cachedProbe.at < this.probeCacheTtlMs) {
      return this.cachedProbe.caps
    }
    if (!force && this.probeInFlight) {
      return this.probeInFlight
    }

    const run = this.runProbe(options?.signal).finally(() => {
      this.probeInFlight = null
    })
    this.probeInFlight = run
    return run
  }

  private async runProbe(signal?: AbortSignal): Promise<RuntimeCapabilities> {
    const notes: string[] = []
    let orcaVersion: string | null = null
    let botListAvailable = false
    let botChatsAvailable = false
    let botChatsNewAvailable = false
    let orchestrationSendAvailable = false
    let sendNewChatRequiresSenderIdentity = true

    const hasSenderIdentity = hasOrchestrationSenderIdentity(this.env)

    const probeDeadline = Date.now() + CLI_PROBE_TIMEOUT_MS * 2
    const probeTimeout = () => Math.max(1, Math.min(CLI_PROBE_TIMEOUT_MS, probeDeadline - Date.now()))
    const cliBin = await this.resolveCliBinary(signal)
    if (!cliBin) {
      notes.push('No valid Orca CLI was found (or it was rejected because it is not the Orca CLI). Use the Copy prompt button.')
    } else {
      const [verRes, botHelp, sendHelp] = await Promise.all([
        this.execFn(cliBin, ['--version'], { timeoutMs: probeTimeout(), signal }),
        this.execFn(cliBin, ['bot', '--help'], { timeoutMs: probeTimeout(), signal }),
        this.execFn(cliBin, ['orchestration', 'send', '--help'], { timeoutMs: probeTimeout(), signal })
      ])

      if (verRes.code === 0) {
        const m = verRes.stdout.trim().match(/\b(\d+\.\d+\.\d+)\b/)
        orcaVersion = m ? m[1] : verRes.stdout.trim().slice(0, 32)
      }

      if (botHelp.code === 0) {
        botListAvailable = /^\s*list\b/m.test(botHelp.stdout)
        botChatsAvailable = /^\s*chats\b/m.test(botHelp.stdout)
        botChatsNewAvailable = /^\s*chats\s+new\b/m.test(botHelp.stdout)
        if (!botChatsNewAvailable) {
          notes.push(
            `The "orca bot chats new" command is not available in this runtime${orcaVersion ? ' ' + orcaVersion : ''}.`
          )
        }
      }

      if (sendHelp.code === 0) {
        orchestrationSendAvailable = sendHelp.stdout.includes('--to') && sendHelp.stdout.includes('--body-file')
        sendNewChatRequiresSenderIdentity =
          sendHelp.stdout.includes('--from') || sendHelp.stdout.includes('chat you send from')
      }
    }

    if (!hasSenderIdentity) {
      notes.push(
        'This Orca worker runs without a sender identity (ORCA_AGENT_SESSION_ID/ORCA_TERMINAL_HANDLE). ' +
          'The official "orca orchestration send" command is rejected with no_active_sender_terminal for every mode ' +
          '(active chat, Home Chat, or new chat). The "orca agent send" path is not used because it only accepts the message body through argv ' +
          'so it is not private. Nothing is sent automatically; use the Copy prompt button.'
      )
    }

    const workspaceListAvailable = this.host.has('workspace.list')
    const agentLaunchAvailable = this.host.has('agent.launch')
    if (!workspaceListAvailable || !agentLaunchAvailable) {
      notes.push('The Orca API host for the workspace list or agent launch is not available in this runtime.')
    }

    const caps: RuntimeCapabilities = {
      orcaVersion,
      botListAvailable,
      botChatsAvailable,
      botChatsNewAvailable,
      orchestrationSendAvailable,
      sendNewChatRequiresSenderIdentity,
      hasSenderIdentity,
      workspaceListAvailable,
      agentLaunchAvailable,
      agentInstalledAvailable: false,
      notes
    }

    // Cache positive and negative probe results (including "CLI not found") so repeated
    // panel requests stay well under the 30 s host request deadline.
    if (!signal?.aborted) {
      this.cachedProbe = { at: this.now(), caps }
    }
    return caps
  }

  public async listDestinations(options?: { signal?: AbortSignal }): Promise<OrcaDestinations> {
    const warnings: string[] = []
    const capabilities = { ...(await this.detectCapabilities({ signal: options?.signal })) }
    const bots: OrcaBotSummary[] = []
    const agents: OrcaAgentSummary[] = []
    const workspaces: OrcaWorkspaceSummary[] = []
    const cliBin = this.resolvedBin

    const tasks: Promise<void>[] = []

    if (cliBin && capabilities.botListAvailable) {
      tasks.push(
        (async () => {
          const botRes = await this.execFn(cliBin, ['bot', 'list', '--json'], {
            timeoutMs: CLI_LIST_TIMEOUT_MS,
            signal: options?.signal
          })
          const parsed = safeJsonParse(botRes.stdout)
          if (botRes.code === 0 && parsed?.ok === true) {
            const rawBots = (parsed.result as { bots?: unknown } | undefined)?.bots
            if (Array.isArray(rawBots)) {
              for (const b of rawBots) {
                if (!b || typeof b !== 'object') continue
                const row = b as Record<string, unknown>
                const id = typeof row.id === 'string' ? row.id : ''
                const name = typeof row.name === 'string' ? row.name : ''
                if (!name) continue
                const chatsMeta = row.chats as { home?: boolean } | undefined
                bots.push({
                  id: id || name,
                  name,
                  agent: typeof row.agent === 'string' ? row.agent : '',
                  paused: Boolean(row.paused),
                  specialty: typeof row.specialty === 'string' ? row.specialty.slice(0, 120) : '',
                  hasHome: Boolean(chatsMeta?.home)
                })
              }
            }
          } else {
            warnings.push('The Orca bot list cannot be loaded right now.')
          }
        })()
      )
    }

    if (cliBin) {
      tasks.push(
        (async () => {
          const agentRes = await this.execFn(cliBin, ['agent', 'installed', '--json'], {
            timeoutMs: CLI_LIST_TIMEOUT_MS,
            signal: options?.signal
          })
          const agentParsed = safeJsonParse(agentRes.stdout)
          if (agentRes.code === 0 && agentParsed?.ok === true) {
            capabilities.agentInstalledAvailable = true
            const rawAgents = (agentParsed.result as { agents?: unknown } | undefined)?.agents
            if (Array.isArray(rawAgents)) {
              for (const a of rawAgents) {
                if (!a || typeof a !== 'object') continue
                const row = a as Record<string, unknown>
                if (typeof row.id === 'string' && typeof row.name === 'string') {
                  agents.push({ id: row.id, name: row.name })
                }
              }
            }
          } else if (capabilities.orcaVersion) {
            warnings.push('The installed agent list cannot be read from the Orca CLI.')
          }
        })()
      )
    }

    if (capabilities.workspaceListAvailable) {
      tasks.push(
        (async () => {
          try {
            const wsRes = (await this.host.call('workspace.list', {}, { signal: options?.signal })) as {
              workspaces?: unknown
            }
            if (Array.isArray(wsRes?.workspaces)) {
              for (const w of wsRes.workspaces) {
                if (!w || typeof w !== 'object') continue
                const row = w as Record<string, unknown>
                if (typeof row.id !== 'string' || typeof row.name !== 'string') continue
                workspaces.push({
                  id: row.id,
                  name: row.name,
                  kind: row.kind === 'folder' ? 'folder' : 'worktree',
                  hostId: typeof row.hostId === 'string' && row.hostId.trim() ? row.hostId.trim() : 'local',
                  path: typeof row.path === 'string' ? row.path : '',
                  branch: typeof row.branch === 'string' ? row.branch : null
                })
              }
            }
          } catch (err) {
            warnings.push(`The workspace list cannot be read: ${sanitizeErrorMessage(err)}`)
          }
        })()
      )
    }

    await Promise.all(tasks)
    return { bots, agents, workspaces, capabilities, warnings }
  }

  public async listBotChats(
    botName: string,
    options?: { signal?: AbortSignal }
  ): Promise<{
    ok: boolean
    chats: OrcaBotChatSummary[]
    reason?: string
    canCreateNew: boolean
    newChatReason?: string
  }> {
    const clean = botName.trim()
    if (!clean || /[\r\n\0]/.test(clean)) {
      return {
        ok: false,
        chats: [],
        reason: 'Bot name is not valid.',
        canCreateNew: false,
        newChatReason: 'Select a valid bot first.'
      }
    }

    const caps = await this.detectCapabilities({ signal: options?.signal })
    const canCreateNew = caps.botChatsNewAvailable || (caps.orchestrationSendAvailable && caps.hasSenderIdentity)
    const newChatReason = canCreateNew
      ? undefined
      : !hasOrchestrationSenderIdentity(this.env)
        ? `This Orca worker${caps.orcaVersion ? ' ' + caps.orcaVersion : ''} has no sender identity (ORCA_AGENT_SESSION_ID/ORCA_TERMINAL_HANDLE); "orca orchestration send" is rejected with no_active_sender_terminal for every mode, including new chats. The "orca agent send" path is not used because it passes the message through argv. Use Copy prompt.`
        : 'Creating new chats is not available in this runtime yet.'

    const cliBin = this.resolvedBin
    if (!cliBin || !caps.botChatsAvailable) {
      return {
        ok: false,
        chats: [],
        reason: 'The "orca bot chats" command is not available in this runtime.',
        canCreateNew,
        newChatReason
      }
    }

    const res = await this.execFn(cliBin, ['bot', 'chats', '--bot', clean, '--json'], {
      timeoutMs: CLI_LIST_TIMEOUT_MS,
      signal: options?.signal
    })
    if (res.aborted) {
      return {
        ok: false,
        chats: [],
        reason: 'The chat list request was cancelled.',
        canCreateNew,
        newChatReason
      }
    }
    const parsed = safeJsonParse(res.stdout)
    if (res.code !== 0 || parsed?.ok !== true) {
      return {
        ok: false,
        chats: [],
        reason: sanitizeErrorMessage(
          (parsed?.error as { message?: string } | undefined)?.message ||
            res.stderr ||
            'Failed to load the bot\'s active chats.'
        ),
        canCreateNew,
        newChatReason
      }
    }

    const rawChats = (parsed.result as { chats?: unknown } | undefined)?.chats
    const chats: OrcaBotChatSummary[] = []
    if (Array.isArray(rawChats)) {
      for (const c of rawChats) {
        if (!c || typeof c !== 'object') continue
        const row = c as Record<string, unknown>
        if (typeof row.id !== 'string' || !row.id) continue
        if (row.closed === true) continue
        chats.push({
          id: row.id,
          title:
            typeof row.title === 'string' && row.title.trim()
              ? row.title.trim()
              : row.home
                ? 'Home Chat'
                : row.id,
          lastActivityAt: typeof row.lastActivityAt === 'number' ? row.lastActivityAt : 0,
          home: row.home === true,
          closed: false,
          lastAsked: typeof row.lastAsked === 'string' ? row.lastAsked.slice(0, 80) : undefined
        })
      }
    }

    chats.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    return { ok: true, chats, canCreateNew, newChatReason }
  }

  public async sendToOrca(
    input: SendToOrcaInput,
    options?: { signal?: AbortSignal }
  ): Promise<SendToOrcaResult> {
    const cleanMessage = input.message.trim()
    const copyPrompt = buildSendCopyPrompt({ subject: input.subject, message: cleanMessage })

    if (!cleanMessage) {
      return {
        ok: false,
        status: 'failed',
        reason: 'The message body is still empty.',
        copyPrompt
      }
    }

    if (options?.signal?.aborted) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Sending was cancelled before it started.',
        copyPrompt
      }
    }

    // L4/L5: Destination choices must be explicit even in demo mode.
    if (input.mode === 'bot') {
      if (!input.targetName.trim()) {
        return { ok: false, status: 'failed', reason: 'Select the target bot first.', copyPrompt }
      }
      if (!input.chatMode) {
        return {
          ok: false,
          status: 'failed',
          reason: 'Select the target chat explicitly first (it is not guessed).',
          copyPrompt
        }
      }
      if (input.chatMode === 'home' && !input.confirmHome) {
        return {
          ok: false,
          status: 'failed',
          reason: 'Home Chat must be selected explicitly before sending.',
          copyPrompt
        }
      }
      if (input.chatMode === 'existing' && !(input.chatId ?? '').trim()) {
        return {
          ok: false,
          status: 'failed',
          reason: 'Select one of the bot\'s active chats first (the target is not guessed).',
          copyPrompt
        }
      }
    } else {
      if (!input.targetId.trim()) {
        return { ok: false, status: 'failed', reason: 'Select the target agent first.', copyPrompt }
      }
      if (!(input.workspaceId ?? '').trim()) {
        return {
          ok: false,
          status: 'failed',
          reason: 'Select the target workspace first (it is not guessed).',
          copyPrompt
        }
      }
    }

    if (input.demoMode) {
      const chatLabel =
        input.mode === 'bot'
          ? input.chatMode === 'new'
            ? input.chatTitle?.trim() || 'New chat (demo)'
            : input.chatMode === 'home'
              ? 'Home Chat (demo)'
              : input.chatTitle?.trim() || input.chatId || 'Demo chat'
          : input.workspaceName?.trim() || 'Demo workspace'
      return {
        ok: true,
        status: 'demo_simulated',
        reason: 'Demo mode is on: the preview is saved as a local simulation without sending a real message to Orca.',
        copyPrompt,
        targetConfirmed: true,
        link: {
          id: `demo-link-${this.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ticketKey: input.ticketKey,
          kind: input.mode,
          targetId: input.targetId || input.targetName,
          targetName: input.targetName,
          chatId: input.mode === 'bot' ? (input.chatId || `demo-chat-${this.now()}`) : undefined,
          chatTitle: input.mode === 'bot' ? chatLabel : undefined,
          workspaceId: input.mode === 'agent' ? (input.workspaceId || 'demo-ws') : undefined,
          workspaceName: input.mode === 'agent' ? chatLabel : undefined,
          workspaceHost: input.mode === 'agent' ? (input.workspaceHost || 'demo-local') : undefined,
          workspacePath: input.mode === 'agent' ? (input.workspacePath || '/demo/workspace') : undefined,
          workspaceBranch: input.mode === 'agent' ? (input.workspaceBranch ?? 'demo') : undefined,
          targetConfirmed: true,
          linkedAt: this.now()
        }
      }
    }

    if (input.mode === 'bot') {
      return this.sendToBot(input, cleanMessage, copyPrompt, options?.signal)
    }
    return this.sendToAgent(input, cleanMessage, copyPrompt, options?.signal)
  }

  private async sendToBot(
    input: SendToOrcaInput,
    cleanMessage: string,
    copyPrompt: string,
    signal?: AbortSignal
  ): Promise<SendToOrcaResult> {
    const botName = input.targetName.trim()
    if (!botName) {
      return { ok: false, status: 'failed', reason: 'Select the target bot first.', copyPrompt }
    }

    const chatMode = input.chatMode
    if (!chatMode) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Select the target chat explicitly first (it is not guessed).',
        copyPrompt
      }
    }

    if (chatMode === 'home' && !input.confirmHome) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Home Chat must be selected explicitly before sending.',
        copyPrompt
      }
    }

    // Orca 1.4.316 standard plugin worker has no caller identity; `orchestration send` refuses all
    // chat modes (existing, Home, new) with no_active_sender_terminal. Block before trying the CLI.
    // `orca agent send` is not a private fallback: it only accepts message text in argv (`<text>` or
    // `--text`), which would leak the message in the process list/logs.
    if (!hasOrchestrationSenderIdentity(this.env)) {
      return {
        ok: false,
        status: 'unsupported',
        reason:
          'This Orca worker has no sender identity (ORCA_AGENT_SESSION_ID/ORCA_TERMINAL_HANDLE), so ' +
          '"orca orchestration send" is rejected with no_active_sender_terminal for every mode (active chat, Home Chat, ' +
          'or new chat). The "orca agent send" path is not used because it only accepts the message body through argv, so ' +
          'it is not private. The message was not sent and Home Chat was not changed; use the Copy prompt button.',
        copyPrompt
      }
    }

    const caps = await this.detectCapabilities({ signal })
    const cliBin = this.resolvedBin

    if (signal?.aborted) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Sending was cancelled before the message was sent.',
        copyPrompt
      }
    }

    if (!cliBin || !caps.orchestrationSendAvailable) {
      return {
        ok: false,
        status: 'unsupported',
        reason: 'The official "orca orchestration send" command is not available in this runtime. Use the Copy prompt button.',
        copyPrompt
      }
    }

    if (chatMode === 'new' && !caps.botChatsNewAvailable && !caps.hasSenderIdentity) {
      return {
        ok: false,
        status: 'unsupported',
        reason:
          `This Orca runtime${caps.orcaVersion ? ' ' + caps.orcaVersion : ''} does not provide "bot chats new" yet, and ` +
          'the worker has no sender identity for "orchestration send --chat new". ' +
          'The message was not sent and Home Chat was not changed. Use one of the bot\'s active chats or the Copy prompt button.',
        copyPrompt
      }
    }

    if (chatMode === 'existing' && !(input.chatId ?? '').trim()) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Select one of the bot\'s active chats first (the target is not guessed).',
        copyPrompt
      }
    }

    let args: string[]
    try {
      args = buildOrchestrationSendArgs({
        botName,
        chatMode,
        chatId: input.chatId,
        confirmHome: input.confirmHome,
        subject: input.subject || `${input.ticketKey} · Delivery Desk`
      })
    } catch (err) {
      return { ok: false, status: 'failed', reason: sanitizeErrorMessage(err), copyPrompt }
    }

    let res: ExecCommandResult
    try {
      res = await this.execFn(cliBin, args, {
        stdin: cleanMessage,
        timeoutMs: CLI_SEND_TIMEOUT_MS,
        signal
      })
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        uncertain: true,
        reason: `The send result is uncertain (${sanitizeErrorMessage(err)}). Check the target chat before trying again. There is no automatic resend.`,
        copyPrompt
      }
    }

    if (res.timedOut || res.aborted) {
      return {
        ok: false,
        status: 'failed',
        uncertain: true,
        reason:
          (res.timedOut ? 'Sending timed out.' : 'Sending was cancelled while it was running.') +
          ' The result is uncertain: check the target chat before trying again. There is no automatic resend.',
        copyPrompt
      }
    }

    const parsed = safeJsonParse(res.stdout)
    if (res.code !== 0 || parsed?.ok === false) {
      const errMsg = redactSecrets(
        (parsed?.error as { message?: string } | undefined)?.message ||
          res.stderr ||
          'Sending was rejected by the Orca runtime.'
      )
      const isIdentityError = /sender|identity|--from|unknown chat|not supported|chat new/i.test(errMsg)
      return {
        ok: false,
        status: isIdentityError ? 'unsupported' : 'failed',
        reason: `${errMsg} The message has not been sent. Use Copy prompt if needed.`,
        copyPrompt
      }
    }

    if (!parsed || parsed.ok !== true) {
      return {
        ok: false,
        status: 'failed',
        uncertain: true,
        reason:
          'The Orca CLI finished without a valid JSON receipt. The result is uncertain: check the target chat before trying again. There is no automatic resend.',
        copyPrompt
      }
    }

    // L3: Parse real receipt fields (messageId / recipients) without assuming chatId exists.
    // messageId proves acceptance; targetConfirmed only when a receipt ID/address matches the target.
    const receiptTarget: SendReceiptTarget = {
      botName,
      botId: input.targetId,
      chatId: chatMode === 'existing' ? input.chatId : undefined,
      chatMode
    }
    const receipt = parseSendReceipt(parsed, receiptTarget)
    const receiptChatMatches = chatIdReceiptMatches(receipt.chatId, receiptTarget.chatId)
    const linkChatId =
      receiptChatMatches && receipt.chatId
        ? receipt.chatId
        : chatMode === 'existing'
          ? input.chatId?.trim()
          : undefined
    const targetConfirmed = receipt.targetConfirmed

    const link: TicketOrcaLink = {
      id: `link-${this.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ticketKey: input.ticketKey,
      kind: 'bot',
      targetId: input.targetId || botName,
      targetName: botName,
      chatId: linkChatId,
      chatTitle:
        chatMode === 'home'
          ? 'Home Chat'
          : input.chatTitle?.trim() || (linkChatId ? linkChatId : receipt.messageId ? `Sent (${receipt.messageId})` : 'Bot chat'),
      messageId: receipt.messageId,
      recipients: receipt.recipients,
      targetConfirmed,
      linkedAt: this.now()
    }

    return {
      ok: true,
      status: 'sent',
      copyPrompt,
      messageId: receipt.messageId,
      recipients: receipt.recipients,
      targetConfirmed,
      link
    }
  }

  private async sendToAgent(
    input: SendToOrcaInput,
    cleanMessage: string,
    copyPrompt: string,
    signal?: AbortSignal
  ): Promise<SendToOrcaResult> {
    const agentId = input.targetId.trim()
    const workspaceId = (input.workspaceId ?? '').trim()

    if (!agentId) {
      return { ok: false, status: 'failed', reason: 'Select the target agent first.', copyPrompt }
    }
    if (!workspaceId) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Select the target workspace first (it is not guessed).',
        copyPrompt
      }
    }

    if (!this.host.has('agent.launch') || !this.host.has('workspace.list')) {
      return {
        ok: false,
        status: 'unsupported',
        reason: 'The "agent.launch" or "workspace.list" API host is not available in this runtime. Use the Copy prompt button.',
        copyPrompt
      }
    }

    // L5: Verify workspace and installed agent explicitly; reject unsupported destinations
    let verifiedWorkspace: OrcaWorkspaceSummary | undefined
    try {
      const wsRes = (await this.host.call('workspace.list', {}, { signal })) as { workspaces?: unknown }
      if (Array.isArray(wsRes?.workspaces)) {
        const hit = wsRes.workspaces.find(
          (w) => w && typeof w === 'object' && (w as Record<string, unknown>).id === workspaceId
        ) as Record<string, unknown> | undefined
        if (hit) {
          verifiedWorkspace = {
            id: workspaceId,
            name: typeof hit.name === 'string' ? hit.name : workspaceId,
            kind: hit.kind === 'folder' ? 'folder' : 'worktree',
            hostId: typeof hit.hostId === 'string' && hit.hostId.trim() ? hit.hostId.trim() : 'local',
            path: typeof hit.path === 'string' ? hit.path : '',
            branch: typeof hit.branch === 'string' ? hit.branch : null
          }
        }
      }
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reason: `Failed to verify the workspace: ${sanitizeErrorMessage(err)}`,
        copyPrompt
      }
    }

    if (!verifiedWorkspace) {
      return {
        ok: false,
        status: 'unsupported',
        reason: 'The target workspace was not found in the current Orca workspace list. Select a valid workspace again.',
        copyPrompt
      }
    }

    // Verify agent against installed list when CLI is available
    await this.detectCapabilities({ signal })
    if (signal?.aborted) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Sending was cancelled before the agent was launched.',
        copyPrompt
      }
    }
    if (this.resolvedBin) {
      const agentRes = await this.execFn(this.resolvedBin, ['agent', 'installed', '--json'], {
        timeoutMs: CLI_LIST_TIMEOUT_MS,
        signal
      })
      const parsed = safeJsonParse(agentRes.stdout)
      if (agentRes.code === 0 && parsed?.ok === true) {
        const rawAgents = (parsed.result as { agents?: unknown } | undefined)?.agents
        if (Array.isArray(rawAgents)) {
          const supported = rawAgents.some(
            (a) => a && typeof a === 'object' && (a as Record<string, unknown>).id === agentId
          )
          if (!supported) {
            return {
              ok: false,
              status: 'unsupported',
              reason: `Agent "${agentId}" is not listed as an installed agent in this runtime. Select a supported agent or use Copy prompt.`,
              copyPrompt
            }
          }
        }
      }
    }

    try {
      const res = (await this.host.call(
        'agent.launch',
        {
          workspaceId: verifiedWorkspace.id,
          agent: agentId,
          prompt: cleanMessage
        },
        { signal }
      )) as { terminalId?: string } | null

      if (!res || typeof res.terminalId !== 'string' || !res.terminalId) {
        return {
          ok: false,
          status: 'failed',
          uncertain: true,
          reason:
            'Orca did not return a terminal ID for the agent launch. The result is uncertain: check the workspace before trying again.',
          copyPrompt
        }
      }

      const link: TicketOrcaLink = {
        id: `link-${this.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ticketKey: input.ticketKey,
        kind: 'agent',
        targetId: agentId,
        targetName: input.targetName || agentId,
        workspaceId: verifiedWorkspace.id,
        workspaceName: verifiedWorkspace.name,
        workspaceHost: verifiedWorkspace.hostId,
        workspacePath: verifiedWorkspace.path,
        workspaceBranch: verifiedWorkspace.branch,
        targetConfirmed: true,
        linkedAt: this.now()
      }

      return { ok: true, status: 'sent', copyPrompt, targetConfirmed: true, link }
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        uncertain: true,
        reason: `Failed to launch the agent (${sanitizeErrorMessage(err)}). The result is uncertain: check the workspace before trying again.`,
        copyPrompt
      }
    }
  }
}
