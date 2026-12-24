import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  hasOrchestrationSenderIdentity,
  OrcaBridge,
  buildOrchestrationSendArgs,
  defaultExecFile,
  isLikelyOrcaCliHelp,
  parseSendReceipt,
  resolveOrcaCliCandidates,
  type ExecCommandFn,
  type ExecCommandResult,
  type HostBridgeApi
} from '../src/core/orcaBridge'

const SENDER_ENV = { ORCA_AGENT_SESSION_ID: 'sess-test' }

const REAL_HELP = [
  'orca',
  '',
  'Usage: orca <command> [options]',
  '',
  'Plugins:',
  '  plugin create             Scaffold a plugin from a template',
  '',
  'Orchestration:',
  '  orchestration send        Ask, hand off or escalate to another agent',
  '',
  'Agents:',
  '  agent send                Send a message to a chat agent, by its Orca session ID (text in argv only)'
].join('\n')

const GNOME_HELP = [
  'orca - GNOME Orca screen reader',
  'Usage: orca [OPTION...]',
  '  --help  Show help for the GNOME screen reader'
].join('\n')

const NO_HOST_FS = {
  platform: 'linux' as const,
  homeDir: '/nonexistent-home-for-tests',
  fileExistsExecutable: () => false
}

function makeHost(
  workspaces: unknown[] = [
    { id: 'ws-1', name: 'demo', kind: 'worktree', hostId: 'ssh:dev-box', path: '/srv/demo', branch: 'main' }
  ],
  launchResult: unknown = { terminalId: 'term_1' }
): HostBridgeApi & { calls: Array<{ method: string; params: unknown }> } {
  const calls: Array<{ method: string; params: unknown }> = []
  return {
    calls,
    has: (m) => m === 'workspace.list' || m === 'agent.launch',
    call: async (method, params) => {
      calls.push({ method, params })
      if (method === 'workspace.list') return { workspaces }
      if (method === 'agent.launch') return launchResult
      throw new Error('unexpected ' + method)
    }
  }
}

function makeCliExec(overrides: {
  hasSenderHelp?: boolean
  hasBotChatsNew?: boolean
  sendOutcome?: { code: number; stdout: string; stderr: string }
  gnomeBins?: string[]
  sendHandler?: (args: readonly string[], options?: { stdin?: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<ExecCommandResult>
} = {}): {
  fn: ExecCommandFn
  calls: Array<{ bin: string; args: readonly string[]; stdin?: string; signal?: AbortSignal }>
} {
  const calls: Array<{ bin: string; args: readonly string[]; stdin?: string; signal?: AbortSignal }> = []
  const fn: ExecCommandFn = async (bin, args, opts) => {
    calls.push({ bin, args, stdin: opts?.stdin, signal: opts?.signal })
    if (args[0] === '--help') {
      if (overrides.gnomeBins?.includes(bin)) return { code: 0, stdout: GNOME_HELP, stderr: '' }
      return { code: 0, stdout: REAL_HELP, stderr: '' }
    }
    if (args[0] === '--version') return { code: 0, stdout: '1.4.316\n', stderr: '' }
    if (args[0] === 'bot' && args[1] === '--help') {
      const extra = overrides.hasBotChatsNew ? '\n  chats new         Create chat\n' : ''
      return { code: 0, stdout: 'Commands:\n  list\n  chats' + extra, stderr: '' }
    }
    if (args[0] === 'orchestration' && args[1] === 'send' && args[2] === '--help') {
      return {
        code: 0,
        stdout: '  --to <address>\n  --chat <id|new>\n  --body-file <path|->\n  --from <handle>\n  only the chat you send from is refused\n',
        stderr: ''
      }
    }
    if (args[0] === 'bot' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [{ id: 'bot-1', name: 'Delivery', agent: 'codex', paused: false, specialty: 'demo', chats: { home: true } }]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'bot' && args[1] === 'chats') {
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: {
            chats: [
              { id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false },
              { id: 'chat-closed', title: 'Lama', lastActivityAt: 300, home: false, closed: true },
              { id: 'chat-home', title: 'Home', lastActivityAt: 100, home: true, closed: false }
            ]
          }
        }),
        stderr: ''
      }
    }
    if (args[0] === 'agent' && args[1] === 'installed') {
      return {
        code: 0,
        stdout: JSON.stringify({ ok: true, result: { agents: [{ id: 'codex', name: 'Codex' }] } }),
        stderr: ''
      }
    }
    if (args[0] === 'orchestration' && args[1] === 'send') {
      if (overrides.sendHandler) return overrides.sendHandler(args, opts)
      return (
        overrides.sendOutcome ?? {
          code: 0,
          stdout: JSON.stringify({ ok: true, result: { messageId: 'msg_1' } }),
          stderr: ''
        }
      )
    }
    if (args[0] === 'agent' && args[1] === 'send') {
      return { code: 1, stdout: '', stderr: 'agent send must never be invoked by the plugin' }
    }
    return { code: 1, stdout: '', stderr: 'unknown command' }
  }
  return { fn, calls }
}

describe('orcaBridge', () => {
  test('builds safe argv without shell interpolation', () => {
    const args = buildOrchestrationSendArgs({
      botName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-123',
      subject: 'DEMO-101 $(rm -rf /); `echo bad`\nline2'
    })
    assert.deepEqual(args, [
      'orchestration',
      'send',
      '--to',
      'bot:Delivery',
      '--chat',
      'chat-123',
      '--type',
      'handoff',
      '--subject',
      'DEMO-101 $(rm -rf /); `echo bad` line2',
      '--body-file',
      '-',
      '--json'
    ])
  })

  test('uses ORCA_CLI_COMMAND first and never offers bare orca on Linux', async () => {
    assert.deepEqual(
      resolveOrcaCliCandidates({
        env: { ORCA_CLI_COMMAND: '/opt/custom/orca-cli' },
        platform: 'linux',
        homeDir: NO_HOST_FS.homeDir,
        fileExistsExecutable: NO_HOST_FS.fileExistsExecutable
      }),
      ['/opt/custom/orca-cli', 'orca-ide']
    )

    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({
      host: makeHost(),
      execFn: fn,
      env: { ORCA_CLI_COMMAND: '/opt/custom/orca-cli' },
      ...NO_HOST_FS
    })
    const dest = await bridge.listDestinations()
    assert.equal(bridge.getResolvedCliBin(), '/opt/custom/orca-cli')
    assert.equal(dest.capabilities.orcaVersion, '1.4.316')
    assert.ok(calls.length > 0)
    assert.ok(calls.every((c) => c.bin === '/opt/custom/orca-cli'))
  })

  test('rejects GNOME Orca help and falls back to orca-ide without probing bare orca', async () => {
    assert.equal(isLikelyOrcaCliHelp(GNOME_HELP), false)
    assert.equal(isLikelyOrcaCliHelp(REAL_HELP), true)

    const { fn, calls } = makeCliExec({ gnomeBins: ['/usr/bin/orca'] })
    const bridge = new OrcaBridge({
      host: makeHost(),
      execFn: fn,
      env: { ORCA_CLI_COMMAND: '/usr/bin/orca' },
      ...NO_HOST_FS
    })
    const dest = await bridge.listDestinations()
    assert.equal(bridge.getResolvedCliBin(), 'orca-ide')
    assert.equal(dest.capabilities.orcaVersion, '1.4.316')
    assert.equal(calls.some((c) => c.bin === 'orca'), false)
    assert.equal(calls.filter((c) => c.bin === '/usr/bin/orca').length, 1)
    assert.ok(calls.some((c) => c.bin === 'orca-ide' && c.args[0] === '--help'))
  })

  test('caches CLI capability probe (positive and negative) within TTL', async () => {
    let now = 1_000
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({
      host: makeHost(),
      execFn: fn,
      env: {},
      ...NO_HOST_FS,
      now: () => now,
      probeCacheTtlMs: 1_000
    })
    await bridge.detectCapabilities()
    const firstCount = calls.length
    await bridge.detectCapabilities()
    assert.equal(calls.length, firstCount)
    now += 1_001
    await bridge.detectCapabilities()
    assert.ok(calls.length > firstCount)

    const failing: ExecCommandFn = async () => ({ code: 1, stdout: '', stderr: 'not found' })
    const failingBridge = new OrcaBridge({
      host: makeHost(),
      execFn: failing,
      env: {},
      ...NO_HOST_FS,
      now: () => now
    })
    const caps1 = await failingBridge.detectCapabilities()
    assert.equal(caps1.orcaVersion, null)
    const caps2 = await failingBridge.detectCapabilities()
    assert.equal(caps2.orcaVersion, null)
    assert.equal(failingBridge.getResolvedCliBin(), null)
  })

  test('defaultExecFile enforces timeout and AbortSignal deadline', async () => {
    const timedOut = await defaultExecFile(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 40
    })
    assert.equal(timedOut.timedOut, true)
    assert.notEqual(timedOut.code, 0)

    const ac = new AbortController()
    const pending = defaultExecFile(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {
      timeoutMs: 5_000,
      signal: ac.signal
    })
    setTimeout(() => ac.abort(), 30)
    const aborted = await pending
    assert.equal(aborted.aborted, true)
    assert.notEqual(aborted.code, 0)
  })

  test('detects 1.4.316 limitations: bot chats new unavailable and filters closed chats', async () => {
    const { fn } = makeCliExec({ hasBotChatsNew: false })
    const bridge = new OrcaBridge({
      host: makeHost(),
      execFn: fn,
      env: {},
      ...NO_HOST_FS
    })

    const dest = await bridge.listDestinations()
    assert.equal(dest.capabilities.orcaVersion, '1.4.316')
    assert.equal(dest.capabilities.botChatsNewAvailable, false)
    assert.equal(dest.capabilities.hasSenderIdentity, false)
    assert.equal(dest.bots.length, 1)
    assert.equal(dest.agents.length, 1)
    assert.equal(dest.workspaces.length, 1)
    assert.equal(dest.workspaces[0].hostId, 'ssh:dev-box')
    assert.equal(dest.workspaces[0].path, '/srv/demo')

    const chatsRes = await bridge.listBotChats('Delivery')
    assert.equal(chatsRes.ok, true)
    assert.equal(chatsRes.canCreateNew, false)
    assert.ok(chatsRes.newChatReason?.includes('1.4.316'))
    // Closed chat must be filtered out
    assert.deepEqual(chatsRes.chats.map((c) => c.id), ['chat-active', 'chat-home'])
  })

  test('refuses all bot orchestration send modes without sender identity before trying CLI', async () => {
    assert.equal(hasOrchestrationSenderIdentity({ ORCA_SESSION_ID: 'not-real-cli-identity' }), false)
    assert.equal(hasOrchestrationSenderIdentity({ ORCA_AGENT_SESSION_ID: 'sess-1' }), true)
    assert.equal(hasOrchestrationSenderIdentity({ ORCA_TERMINAL_HANDLE: 'term_1' }), true)

    const { fn, calls } = makeCliExec({ hasBotChatsNew: false })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {}, ...NO_HOST_FS })
    const base = {
      mode: 'bot' as const,
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      subject: 'DEMO-101 · Build gagal',
      message: 'Isi pesan manual $(literal)'
    }
    const cases = [
      { ...base, chatMode: 'existing' as const, chatId: 'chat-active' },
      { ...base, chatMode: 'home' as const, confirmHome: true },
      { ...base, chatMode: 'new' as const, chatTitle: 'Diskusi Baru' }
    ]
    for (const input of cases) {
      const res = await bridge.sendToOrca(input)
      assert.equal(res.ok, false, `blocked ${input.chatMode}`)
      assert.equal(res.status, 'unsupported', `blocked ${input.chatMode}`)
      assert.equal(res.link, undefined)
      assert.ok(res.reason?.includes('no_active_sender_terminal'), `reason ${input.chatMode}`)
      assert.ok(res.reason?.includes('tidak memiliki identitas pengirim'), `reason ${input.chatMode}`)
      assert.ok(res.reason?.includes('orca agent send'), `agent send evaluation ${input.chatMode}`)
      assert.ok(res.reason?.includes('argv'), `privacy reason ${input.chatMode}`)
      assert.ok(res.reason?.includes('Home Chat tidak diubah'), `home unchanged ${input.chatMode}`)
      assert.ok(res.reason?.includes('Salin prompt'), `prompt fallback ${input.chatMode}`)
      assert.ok(res.copyPrompt.includes('Isi pesan manual $(literal)'))
    }
    // Blocked before any CLI execution at all (no orchestration send, no agent send).
    assert.equal(calls.length, 0)
  })

  test('messageId alone proves acceptance but targetConfirmed only matches receipt ID/address', () => {
    assert.deepEqual(
      parseSendReceipt({
        result: { messageId: ' msg_77 ', recipients: [{ address: 'bot:Delivery' }, 'human'] }
      }),
      {
        messageId: 'msg_77',
        recipients: ['bot:Delivery', 'human'],
        chatId: undefined,
        targetConfirmed: false
      }
    )
    // Bot address alone cannot confirm a chat-specific target.
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', recipients: [{ address: 'bot:Delivery' }] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    // Positive: the chat's own ID (receipt chatId, or chat address in recipients) confirms it.
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', chatId: 'Chat-Active' } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      true
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', recipients: ['orca_session_id:chat-active'] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      true
    )
    // Negative: right bot but a different chat in the receipt is a conflict, never confirmed.
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', chatId: 'chat-other', recipients: ['bot:Delivery', 'chat:chat-other'] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    // Positive without a chat ID target (new/Home Chat): the bot address is the only evidence.
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', recipients: [{ address: 'bot:Delivery' }] } },
        { botName: 'Delivery', chatMode: 'home' }
      ).targetConfirmed,
      true
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', recipients: ['bot:Other'] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77' } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', chatId: 'chat-other' } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', chatId: 'chat-other', recipients: ['bot:Delivery'] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      false
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', chatId: 'chat-active' } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      true
    )
    assert.equal(
      parseSendReceipt(
        { result: { messageId: 'msg_77', recipients: ['orca_session_id:chat-active'] } },
        { botName: 'Delivery', chatId: 'chat-active' }
      ).targetConfirmed,
      true
    )
    assert.deepEqual(parseSendReceipt({ result: { id: 'not-a-message-id' } }), {
      messageId: undefined,
      recipients: undefined,
      chatId: undefined,
      targetConfirmed: false
    })
  })

  test('sends to explicit existing bot chat using stdin and stores messageId-only receipt as unconfirmed target', async () => {
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: SENDER_ENV, ...NO_HOST_FS })

    const res = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-active',
      chatTitle: 'Topik aktif',
      subject: 'DEMO-101',
      message: 'Pesan uji $(literal)'
    })

    assert.equal(res.ok, true)
    assert.equal(res.status, 'sent')
    assert.equal(res.messageId, 'msg_1')
    assert.equal(res.recipients, undefined)
    assert.equal(res.targetConfirmed, false)
    assert.equal(res.link?.chatId, 'chat-active')
    assert.equal(res.link?.messageId, 'msg_1')
    assert.equal(res.link?.targetConfirmed, false)
    const sendCall = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'send' && c.args[2] !== '--help')
    assert.ok(sendCall)
    assert.equal(sendCall.stdin, 'Pesan uji $(literal)')
  })

  test('confirms target only on matching receipt address and rejects mismatched receipt fields', async () => {
    const okExec = makeCliExec({
      sendOutcome: {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: { messageId: 'msg_9', chatId: 'chat-active', recipients: ['bot:Delivery'] }
        }),
        stderr: ''
      }
    })
    const okBridge = new OrcaBridge({ host: makeHost(), execFn: okExec.fn, env: SENDER_ENV, ...NO_HOST_FS })
    const ok = await okBridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-active',
      subject: 'DEMO-101',
      message: 'Halo'
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.targetConfirmed, true)
    assert.equal(ok.link?.targetConfirmed, true)
    assert.equal(ok.link?.messageId, 'msg_9')

    const mismatchExec = makeCliExec({
      sendOutcome: {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: { messageId: 'msg_10', chatId: 'chat-other', recipients: ['bot:Other'] }
        }),
        stderr: ''
      }
    })
    const mismatchBridge = new OrcaBridge({
      host: makeHost(),
      execFn: mismatchExec.fn,
      env: SENDER_ENV,
      ...NO_HOST_FS
    })
    const mismatch = await mismatchBridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-active',
      subject: 'DEMO-101',
      message: 'Halo'
    })
    assert.equal(mismatch.ok, true)
    assert.equal(mismatch.status, 'sent')
    assert.equal(mismatch.messageId, 'msg_10')
    assert.equal(mismatch.targetConfirmed, false)
    assert.equal(mismatch.link?.targetConfirmed, false)
    // Mismatched receipt chatId must not overwrite the explicitly selected destination link.
    assert.equal(mismatch.link?.chatId, 'chat-active')
  })

  test('distinguishes CLI success from receipt ID evidence when receipt has no messageId', async () => {
    const { fn } = makeCliExec({
      sendOutcome: { code: 0, stdout: JSON.stringify({ ok: true, result: {} }), stderr: '' }
    })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: SENDER_ENV, ...NO_HOST_FS })
    const res = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-active',
      subject: 'DEMO-101',
      message: 'Halo'
    })
    assert.equal(res.ok, true)
    assert.equal(res.status, 'sent')
    assert.equal(res.messageId, undefined)
    assert.equal(res.targetConfirmed, false)
    assert.equal(res.link?.targetConfirmed, false)
    assert.equal(res.link?.chatId, 'chat-active')
  })

  test('aborted or timed out sends return uncertain results without automatic retry', async () => {
    const pre = new AbortController()
    pre.abort()
    const preExec = makeCliExec()
    const preBridge = new OrcaBridge({ host: makeHost(), execFn: preExec.fn, env: SENDER_ENV, ...NO_HOST_FS })
    const preRes = await preBridge.sendToOrca(
      {
        mode: 'bot',
        ticketKey: 'DEMO-101',
        eventId: 'e1',
        targetId: 'bot-1',
        targetName: 'Delivery',
        chatMode: 'existing',
        chatId: 'chat-active',
        subject: 'DEMO-101',
        message: 'Halo'
      },
      { signal: pre.signal }
    )
    assert.equal(preRes.ok, false)
    assert.equal(preRes.status, 'failed')
    assert.equal(preExec.calls.some((c) => c.args[0] === 'orchestration' && c.args[1] === 'send' && c.args[2] !== '--help'), false)

    let sendCalls = 0
    const { fn } = makeCliExec({
      sendHandler: async (_args, options) => {
        sendCalls += 1
        return await new Promise<ExecCommandResult>((resolve) => {
          if (options?.signal?.aborted) {
            resolve({ code: -1, stdout: '', stderr: 'dibatalkan', aborted: true })
            return
          }
          options?.signal?.addEventListener('abort', () => {
            resolve({ code: -1, stdout: '', stderr: 'dibatalkan', aborted: true })
          }, { once: true })
        })
      }
    })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: SENDER_ENV, ...NO_HOST_FS })
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 25)
    const res = await bridge.sendToOrca(
      {
        mode: 'bot',
        ticketKey: 'DEMO-101',
        eventId: 'e1',
        targetId: 'bot-1',
        targetName: 'Delivery',
        chatMode: 'existing',
        chatId: 'chat-active',
        subject: 'DEMO-101',
        message: 'Halo'
      },
      { signal: ac.signal }
    )
    assert.equal(res.ok, false)
    assert.equal(res.uncertain, true)
    assert.ok(res.reason?.includes('tidak pasti'))
    assert.equal(sendCalls, 1)
  })

  test('handles sender-identity failure on chatMode=new without claiming sent or falling back to Home', async () => {
    const { fn } = makeCliExec({
      hasBotChatsNew: false,
      sendOutcome: { code: 1, stdout: JSON.stringify({ ok: false, error: { message: 'Missing sender identity for --chat new' } }), stderr: '' }
    })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: SENDER_ENV, ...NO_HOST_FS })

    const res = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'new',
      chatTitle: 'Chat Baru',
      subject: 'DEMO-101',
      message: 'Isi penting'
    })
    assert.equal(res.ok, false)
    assert.equal(res.status, 'unsupported')
    assert.equal(res.link, undefined)
    assert.ok(res.copyPrompt.includes('Isi penting'))
  })

  test('requires explicit Home Chat confirmation and omits --chat for Home', async () => {
    assert.throws(
      () => buildOrchestrationSendArgs({ botName: 'Delivery', chatMode: 'home', confirmHome: false, subject: 'x' }),
      /Home Chat wajib dipilih secara eksplisit/
    )
    const homeArgs = buildOrchestrationSendArgs({
      botName: 'Delivery',
      chatMode: 'home',
      confirmHome: true,
      subject: 'x'
    })
    assert.equal(homeArgs.includes('--chat'), false)

    const { fn } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {}, ...NO_HOST_FS })
    const refused = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'home',
      confirmHome: false,
      subject: 'DEMO-101',
      message: 'Halo',
      demoMode: true
    })
    assert.equal(refused.ok, false)
    assert.equal(refused.status, 'failed')
    const accepted = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'home',
      confirmHome: true,
      subject: 'DEMO-101',
      message: 'Halo',
      demoMode: true
    })
    assert.equal(accepted.status, 'demo_simulated')
    assert.equal(accepted.link?.chatTitle, 'Home Chat (demo)')
  })

  test('rejects empty chatId in existing mode without guessing destination', async () => {
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {}, ...NO_HOST_FS })

    const res = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: '',
      subject: 'DEMO-101',
      message: 'Halo'
    })
    assert.equal(res.ok, false)
    assert.equal(res.status, 'failed')
    assert.equal(calls.some((c) => c.args[0] === 'orchestration' && c.args[1] === 'send' && c.args[2] !== '--help'), false)
  })

  test('launches agent via official host API with verified workspace metadata and simulates safely in demo mode', async () => {
    const { fn, calls } = makeCliExec()
    const host = makeHost()
    const bridge = new OrcaBridge({ host, execFn: fn, env: {}, ...NO_HOST_FS })

    const demoRes = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'chat-active',
      subject: 'DEMO-101',
      message: 'halo',
      demoMode: true
    })
    assert.equal(demoRes.status, 'demo_simulated')
    assert.equal(calls.length, 0)

    const agentRes = await bridge.sendToOrca({
      mode: 'agent',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'codex',
      targetName: 'Codex',
      workspaceId: 'ws-1',
      workspaceName: 'spoofed-name',
      workspaceHost: 'spoofed-host',
      workspacePath: '/spoofed',
      workspaceBranch: 'spoofed-branch',
      subject: 'DEMO-101',
      message: 'Tolong cek'
    })
    assert.equal(agentRes.ok, true)
    assert.equal(agentRes.status, 'sent')
    assert.equal(agentRes.link?.workspaceId, 'ws-1')
    assert.equal(agentRes.link?.workspaceName, 'demo')
    assert.equal(agentRes.link?.workspaceHost, 'ssh:dev-box')
    assert.equal(agentRes.link?.workspacePath, '/srv/demo')
    assert.equal(agentRes.link?.workspaceBranch, 'main')
    assert.equal(host.calls.filter((c) => c.method === 'agent.launch').length, 1)

    const missingWorkspace = await bridge.sendToOrca({
      mode: 'agent',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'codex',
      targetName: 'Codex',
      workspaceId: '',
      subject: 'DEMO-101',
      message: 'Tolong cek'
    })
    assert.equal(missingWorkspace.ok, false)
    assert.equal(missingWorkspace.status, 'failed')

    const unknownWorkspace = await bridge.sendToOrca({
      mode: 'agent',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'codex',
      targetName: 'Codex',
      workspaceId: 'ws-missing',
      subject: 'DEMO-101',
      message: 'Tolong cek'
    })
    assert.equal(unknownWorkspace.ok, false)
    assert.equal(unknownWorkspace.status, 'unsupported')

    const unknownAgent = await bridge.sendToOrca({
      mode: 'agent',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'unknown-agent',
      targetName: 'Unknown',
      workspaceId: 'ws-1',
      subject: 'DEMO-101',
      message: 'Tolong cek'
    })
    assert.equal(unknownAgent.ok, false)
    assert.equal(unknownAgent.status, 'unsupported')
  })
})
