import { execFile } from 'node:child_process'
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
}

export type ExecCommandFn = (
  bin: string,
  args: readonly string[],
  options?: { stdin?: string; timeoutMs?: number }
) => Promise<ExecCommandResult>

export interface HostBridgeApi {
  has(method: string): boolean
  call(method: string, params?: unknown): Promise<unknown>
}

export interface OrcaBridgeDeps {
  host: HostBridgeApi
  execFn?: ExecCommandFn
  cliBin?: string
  env?: Record<string, string | undefined>
  now?: () => number
}

const CLI_TIMEOUT_MS = 10_000
const MAX_CLI_BUFFER = 512 * 1024

export const defaultExecFile: ExecCommandFn = (bin, args, options = {}) =>
  new Promise((resolve) => {
    const child = execFile(
      bin,
      [...args],
      {
        shell: false,
        timeout: options.timeoutMs ?? CLI_TIMEOUT_MS,
        maxBuffer: MAX_CLI_BUFFER,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '')
        if (!error) {
          resolve({ code: 0, stdout: out, stderr: err })
          return
        }
        const exitCode = typeof (error as NodeJS.ErrnoException).code === 'number'
          ? Number((error as NodeJS.ErrnoException).code)
          : 1
        const fallbackMsg = err || error.message
        resolve({ code: exitCode || 1, stdout: out, stderr: fallbackMsg })
      }
    )

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore broken pipe; exit handler reports command outcome
      })
      child.stdin.end(options.stdin, 'utf8')
    }
  })

function getCliBin(override?: string, env?: Record<string, string | undefined>): string {
  const candidate = (override ?? env?.ORCA_CLI_COMMAND ?? 'orca').trim()
  return candidate || 'orca'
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
  subject: string
}): string[] {
  const cleanBot = params.botName.trim()
  if (!cleanBot || /[\r\n\0]/.test(cleanBot)) {
    throw new Error('Nama bot tidak valid.')
  }
  const cleanSubject = params.subject.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 140) || 'Pembaruan Delivery Desk'
  const args = ['orchestration', 'send', '--to', `bot:${cleanBot}`]

  if (params.chatMode === 'existing') {
    const cid = (params.chatId ?? '').trim()
    if (!cid || /[\r\n\0]/.test(cid)) {
      throw new Error('ID chat tujuan wajib dipilih untuk mode chat aktif.')
    }
    args.push('--chat', cid)
  } else if (params.chatMode === 'new') {
    args.push('--chat', 'new')
  }
  // chatMode === 'home' omits --chat explicitly ONLY because user selected Home Chat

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

export class OrcaBridge {
  private readonly host: HostBridgeApi
  private readonly execFn: ExecCommandFn
  private readonly cliBin: string
  private readonly env: Record<string, string | undefined>
  private readonly now: () => number

  constructor(deps: OrcaBridgeDeps) {
    this.host = deps.host
    this.execFn = deps.execFn ?? defaultExecFile
    this.env = deps.env ?? process.env
    this.cliBin = getCliBin(deps.cliBin, this.env)
    this.now = deps.now ?? (() => Date.now())
  }

  public async detectCapabilities(): Promise<RuntimeCapabilities> {
    const notes: string[] = []
    let orcaVersion: string | null = null
    let botListAvailable = false
    let botChatsAvailable = false
    let botChatsNewAvailable = false
    let orchestrationSendAvailable = false
    let sendNewChatRequiresSenderIdentity = true

    const hasSenderIdentity = Boolean(
      (this.env.ORCA_SESSION_ID && this.env.ORCA_SESSION_ID.trim()) ||
      (this.env.ORCA_TERMINAL_HANDLE && this.env.ORCA_TERMINAL_HANDLE.trim())
    )

    const verRes = await this.execFn(this.cliBin, ['--version'], { timeoutMs: 5_000 })
    if (verRes.code === 0) {
      const m = verRes.stdout.trim().match(/\b(\d+\.\d+\.\d+)\b/)
      orcaVersion = m ? m[1] : verRes.stdout.trim().slice(0, 32)
    } else {
      notes.push('CLI orca tidak dapat dijalankan dari worker. Gunakan tombol Salin prompt.')
    }

    const botHelp = await this.execFn(this.cliBin, ['bot', '--help'], { timeoutMs: 5_000 })
    if (botHelp.code === 0) {
      botListAvailable = /^\s*list\b/m.test(botHelp.stdout)
      botChatsAvailable = /^\s*chats\b/m.test(botHelp.stdout)
      botChatsNewAvailable = /^\s*chats\s+new\b/m.test(botHelp.stdout)
      if (!botChatsNewAvailable) {
        notes.push(
          `Perintah "orca bot chats new" belum tersedia pada runtime${orcaVersion ? ' ' + orcaVersion : ''}.`
        )
      }
    }

    const sendHelp = await this.execFn(this.cliBin, ['orchestration', 'send', '--help'], { timeoutMs: 5_000 })
    if (sendHelp.code === 0) {
      orchestrationSendAvailable = sendHelp.stdout.includes('--to') && sendHelp.stdout.includes('--body-file')
      sendNewChatRequiresSenderIdentity =
        sendHelp.stdout.includes('--from') || sendHelp.stdout.includes('chat you send from')
    }

    if (!botChatsNewAvailable && !hasSenderIdentity) {
      notes.push(
        'Membuat chat baru via "orchestration send --chat new" dapat ditolak tanpa identitas pengirim. Gunakan chat aktif milik bot atau Salin prompt.'
      )
    }

    const workspaceListAvailable = this.host.has('workspace.list')
    const agentLaunchAvailable = this.host.has('agent.launch')
    if (!workspaceListAvailable || !agentLaunchAvailable) {
      notes.push('API Host Orca untuk daftar workspace atau launch agent tidak tersedia di runtime ini.')
    }

    return {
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
  }

  public async listDestinations(): Promise<OrcaDestinations> {
    const warnings: string[] = []
    const capabilities = await this.detectCapabilities()
    const bots: OrcaBotSummary[] = []
    const agents: OrcaAgentSummary[] = []
    const workspaces: OrcaWorkspaceSummary[] = []

    if (capabilities.botListAvailable) {
      const botRes = await this.execFn(this.cliBin, ['bot', 'list', '--json'], { timeoutMs: 8_000 })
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
        warnings.push('Daftar bot Orca tidak dapat dimuat saat ini.')
      }
    }

    const agentRes = await this.execFn(this.cliBin, ['agent', 'installed', '--json'], { timeoutMs: 8_000 })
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
      warnings.push('Daftar agent terpasang tidak dapat dibaca dari CLI Orca.')
    }

    if (capabilities.workspaceListAvailable) {
      try {
        const wsRes = (await this.host.call('workspace.list', {})) as { workspaces?: unknown }
        if (Array.isArray(wsRes?.workspaces)) {
          for (const w of wsRes.workspaces) {
            if (!w || typeof w !== 'object') continue
            const row = w as Record<string, unknown>
            if (typeof row.id !== 'string' || typeof row.name !== 'string') continue
            workspaces.push({
              id: row.id,
              name: row.name,
              kind: row.kind === 'folder' ? 'folder' : 'worktree',
              path: typeof row.path === 'string' ? row.path : '',
              branch: typeof row.branch === 'string' ? row.branch : null
            })
          }
        }
      } catch (err) {
        warnings.push(`Daftar workspace tidak dapat dibaca: ${sanitizeErrorMessage(err)}`)
      }
    }

    return { bots, agents, workspaces, capabilities, warnings }
  }

  public async listBotChats(botName: string): Promise<{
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
        reason: 'Nama bot tidak valid.',
        canCreateNew: false,
        newChatReason: 'Pilih bot yang valid terlebih dahulu.'
      }
    }

    const caps = await this.detectCapabilities()
    const canCreateNew = caps.botChatsNewAvailable || (caps.orchestrationSendAvailable && caps.hasSenderIdentity)
    const newChatReason = canCreateNew
      ? undefined
      : !caps.botChatsNewAvailable && !caps.hasSenderIdentity
        ? `Chat baru tidak didukung otomatis di runtime${caps.orcaVersion ? ' ' + caps.orcaVersion : ''}: perintah "bot chats new" belum tersedia dan "orchestration send --chat new" membutuhkan identitas pengirim. Gunakan chat aktif atau Salin prompt.`
        : 'Pembuatan chat baru belum tersedia pada runtime ini.'

    if (!caps.botChatsAvailable) {
      return {
        ok: false,
        chats: [],
        reason: 'Perintah "orca bot chats" tidak tersedia pada runtime ini.',
        canCreateNew,
        newChatReason
      }
    }

    const res = await this.execFn(this.cliBin, ['bot', 'chats', '--bot', clean, '--json'], { timeoutMs: 8_000 })
    const parsed = safeJsonParse(res.stdout)
    if (res.code !== 0 || parsed?.ok !== true) {
      return {
        ok: false,
        chats: [],
        reason: sanitizeErrorMessage(
          (parsed?.error as { message?: string } | undefined)?.message || res.stderr || 'Gagal memuat chat aktif milik bot.'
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
          title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : row.home ? 'Home Chat' : row.id,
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

  public async sendToOrca(input: SendToOrcaInput): Promise<SendToOrcaResult> {
    const cleanMessage = input.message.trim()
    const copyPrompt = buildSendCopyPrompt({ subject: input.subject, message: cleanMessage })

    if (!cleanMessage) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Isi pesan masih kosong.',
        copyPrompt
      }
    }

    // Never touch real Orca destinations while in demo mode
    if (input.demoMode) {
      const chatLabel =
        input.mode === 'bot'
          ? input.chatMode === 'new'
            ? input.chatTitle?.trim() || 'Chat baru (demo)'
            : input.chatTitle?.trim() || input.chatId || 'Chat demo'
          : input.workspaceName?.trim() || 'Workspace demo'
      return {
        ok: true,
        status: 'demo_simulated',
        reason: 'Mode demo aktif: pratinjau disimpan sebagai simulasi lokal tanpa mengirim pesan nyata ke Orca.',
        copyPrompt,
        link: {
          id: `demo-link-${this.now()}`,
          ticketKey: input.ticketKey,
          kind: input.mode,
          targetId: input.targetId || input.targetName,
          targetName: input.targetName,
          chatId: input.mode === 'bot' ? (input.chatId || 'demo-chat') : undefined,
          chatTitle: input.mode === 'bot' ? chatLabel : undefined,
          workspaceId: input.mode === 'agent' ? (input.workspaceId || 'demo-ws') : undefined,
          workspaceName: input.mode === 'agent' ? chatLabel : undefined,
          linkedAt: this.now()
        }
      }
    }

    if (input.mode === 'bot') {
      return this.sendToBot(input, cleanMessage, copyPrompt)
    }
    return this.sendToAgent(input, cleanMessage, copyPrompt)
  }

  private async sendToBot(input: SendToOrcaInput, cleanMessage: string, copyPrompt: string): Promise<SendToOrcaResult> {
    const botName = input.targetName.trim()
    if (!botName) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Pilih bot tujuan terlebih dahulu.',
        copyPrompt
      }
    }

    const chatMode = input.chatMode ?? (input.chatId ? 'existing' : 'new')
    const caps = await this.detectCapabilities()

    if (!caps.orchestrationSendAvailable) {
      return {
        ok: false,
        status: 'unsupported',
        reason: 'Perintah resmi "orca orchestration send" tidak tersedia pada runtime ini. Gunakan tombol Salin prompt.',
        copyPrompt
      }
    }

    if (chatMode === 'new') {
      // Strictly avoid resetting Home, guessing destination, or claiming sent!
      if (!caps.botChatsNewAvailable && !caps.hasSenderIdentity) {
        return {
          ok: false,
          status: 'unsupported',
          reason:
            `Runtime Orca${caps.orcaVersion ? ' ' + caps.orcaVersion : ''} belum menyediakan "bot chats new" dan ` +
            'worker tidak memiliki identitas pengirim untuk "orchestration send --chat new". ' +
            'Pesan tidak dikirim dan Home Chat tidak diubah. Gunakan chat aktif milik bot atau tombol Salin prompt.',
          copyPrompt
        }
      }
    }

    if (chatMode === 'existing' && !(input.chatId ?? '').trim()) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Pilih chat aktif milik bot terlebih dahulu (tujuan tidak ditebak otomatis).',
        copyPrompt
      }
    }

    let args: string[]
    try {
      args = buildOrchestrationSendArgs({
        botName,
        chatMode,
        chatId: input.chatId,
        subject: input.subject || `${input.ticketKey} · Delivery Desk`
      })
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reason: sanitizeErrorMessage(err),
        copyPrompt
      }
    }

    const res = await this.execFn(this.cliBin, args, { stdin: cleanMessage, timeoutMs: CLI_TIMEOUT_MS })
    const parsed = safeJsonParse(res.stdout)

    if (res.code !== 0 || parsed?.ok === false) {
      const errMsg = redactSecrets(
        (parsed?.error as { message?: string } | undefined)?.message || res.stderr || 'Pengiriman ditolak oleh runtime Orca.'
      )
      const isIdentityError = /sender|identity|--from|unknown chat|not supported|chat new/i.test(errMsg)
      return {
        ok: false,
        status: isIdentityError ? 'unsupported' : 'failed',
        reason: `${errMsg} Pesan belum terkirim. Gunakan Salin prompt bila perlu.`,
        copyPrompt
      }
    }

    // Extract actual confirmed chat ID when available
    const resultObj = parsed?.result as Record<string, unknown> | undefined
    const confirmedChatId =
      (typeof resultObj?.chatId === 'string' && resultObj.chatId) ||
      (typeof resultObj?.chat === 'string' && resultObj.chat) ||
      (chatMode === 'existing' ? input.chatId : undefined)

    const link: TicketOrcaLink = {
      id: `link-${this.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ticketKey: input.ticketKey,
      kind: 'bot',
      targetId: input.targetId || botName,
      targetName: botName,
      chatId: confirmedChatId,
      chatTitle:
        chatMode === 'home'
          ? 'Home Chat'
          : input.chatTitle?.trim() || (confirmedChatId ? confirmedChatId : 'Chat baru'),
      linkedAt: this.now()
    }

    return { ok: true, status: 'sent', copyPrompt, link }
  }

  private async sendToAgent(input: SendToOrcaInput, cleanMessage: string, copyPrompt: string): Promise<SendToOrcaResult> {
    const agentId = input.targetId.trim()
    const workspaceId = (input.workspaceId ?? '').trim()

    if (!agentId) {
      return { ok: false, status: 'failed', reason: 'Pilih agent tujuan terlebih dahulu.', copyPrompt }
    }
    if (!workspaceId) {
      return {
        ok: false,
        status: 'failed',
        reason: 'Pilih workspace tujuan terlebih dahulu (tidak ditebak otomatis).',
        copyPrompt
      }
    }

    if (!this.host.has('agent.launch')) {
      return {
        ok: false,
        status: 'unsupported',
        reason: 'API Host "agent.launch" tidak tersedia pada runtime ini. Gunakan tombol Salin prompt.',
        copyPrompt
      }
    }

    try {
      const res = (await this.host.call('agent.launch', {
        workspaceId,
        agent: agentId,
        prompt: cleanMessage
      })) as { terminalId?: string } | null

      if (!res || typeof res.terminalId !== 'string' || !res.terminalId) {
        return {
          ok: false,
          status: 'failed',
          reason: 'Orca tidak mengembalikan terminal ID untuk peluncuran agent.',
          copyPrompt
        }
      }

      const link: TicketOrcaLink = {
        id: `link-${this.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ticketKey: input.ticketKey,
        kind: 'agent',
        targetId: agentId,
        targetName: input.targetName || agentId,
        workspaceId,
        workspaceName: input.workspaceName || workspaceId,
        linkedAt: this.now()
      }

      return { ok: true, status: 'sent', copyPrompt, link }
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reason: `${sanitizeErrorMessage(err)} Pesan belum dikirim. Gunakan Salin prompt bila perlu.`,
        copyPrompt
      }
    }
  }
}
