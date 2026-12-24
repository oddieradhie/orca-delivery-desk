import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { OrcaBridge, buildOrchestrationSendArgs, type ExecCommandFn, type HostBridgeApi } from '../src/core/orcaBridge'

function makeHost(workspaces: unknown[] = [], launchResult: unknown = { terminalId: 'term_1' }): HostBridgeApi {
  return {
    has: (m) => m === 'workspace.list' || m === 'agent.launch',
    call: async (method) => {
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
} = {}): { fn: ExecCommandFn; calls: Array<{ bin: string; args: readonly string[]; stdin?: string }> } {
  const calls: Array<{ bin: string; args: readonly string[]; stdin?: string }> = []
  const fn: ExecCommandFn = async (bin, args, opts) => {
    calls.push({ bin, args, stdin: opts?.stdin })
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
      return (
        overrides.sendOutcome ?? {
          code: 0,
          stdout: JSON.stringify({ ok: true, result: { chatId: 'chat-active' } }),
          stderr: ''
        }
      )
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

  test('detects 1.4.316 limitations: bot chats new unavailable and filters closed chats', async () => {
    const { fn } = makeCliExec({ hasBotChatsNew: false })
    const bridge = new OrcaBridge({
      host: makeHost([{ id: 'ws-1', name: 'demo', kind: 'worktree', path: '/tmp/demo', branch: 'main' }]),
      execFn: fn,
      env: {}
    })

    const dest = await bridge.listDestinations()
    assert.equal(dest.capabilities.orcaVersion, '1.4.316')
    assert.equal(dest.capabilities.botChatsNewAvailable, false)
    assert.equal(dest.capabilities.hasSenderIdentity, false)
    assert.equal(dest.bots.length, 1)
    assert.equal(dest.agents.length, 1)
    assert.equal(dest.workspaces.length, 1)

    const chatsRes = await bridge.listBotChats('Delivery')
    assert.equal(chatsRes.ok, true)
    assert.equal(chatsRes.canCreateNew, false)
    assert.ok(chatsRes.newChatReason?.includes('1.4.316'))
    // Closed chat must be filtered out
    assert.deepEqual(chatsRes.chats.map((c) => c.id), ['chat-active', 'chat-home'])
  })

  test('refuses chatMode=new without sender identity, never resets Home, returns copyPrompt', async () => {
    const { fn, calls } = makeCliExec({ hasBotChatsNew: false })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {} })

    const res = await bridge.sendToOrca({
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'e1',
      targetId: 'bot-1',
      targetName: 'Delivery',
      chatMode: 'new',
      chatTitle: 'Diskusi Baru',
      subject: 'DEMO-101 · Build gagal',
      message: 'Isi pesan manual'
    })

    assert.equal(res.ok, false)
    assert.equal(res.status, 'unsupported')
    assert.equal(res.link, undefined)
    assert.ok(res.reason?.includes('Home Chat tidak diubah'))
    assert.ok(res.copyPrompt.includes('Isi pesan manual'))
    // Must NEVER call orchestration send (excluding read-only --help probe)!
    assert.equal(calls.some((c) => c.args[0] === 'orchestration' && c.args[1] === 'send' && c.args[2] !== '--help'), false)
  })

  test('sends to explicit existing bot chat using stdin body-file', async () => {
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {} })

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
    assert.equal(res.link?.chatId, 'chat-active')
    const sendCall = calls.find((c) => c.args[0] === 'orchestration' && c.args[1] === 'send' && c.args[2] !== '--help')
    assert.ok(sendCall)
    assert.equal(sendCall.stdin, 'Pesan uji $(literal)')
  })

  test('handles sender-identity failure on chatMode=new without claiming sent or falling back to Home', async () => {
    const { fn } = makeCliExec({
      hasBotChatsNew: false,
      sendOutcome: { code: 1, stdout: JSON.stringify({ ok: false, error: { message: 'Missing sender identity for --chat new' } }), stderr: '' }
    })
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: { ORCA_SESSION_ID: 'sess-test' } })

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

  test('rejects empty chatId in existing mode without guessing destination', async () => {
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {} })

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

  test('launches agent via official host API and simulates safely in demo mode', async () => {
    const { fn, calls } = makeCliExec()
    const bridge = new OrcaBridge({ host: makeHost(), execFn: fn, env: {} })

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
      workspaceName: 'demo-ws',
      subject: 'DEMO-101',
      message: 'Tolong cek'
    })
    assert.equal(agentRes.ok, true)
    assert.equal(agentRes.status, 'sent')
    assert.equal(agentRes.link?.workspaceId, 'ws-1')
  })
})
