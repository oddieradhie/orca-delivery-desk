import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type AppSnapshot, type OrcaDestinations } from '../src/protocol'
import { findNonJsonPath } from './helpers/mockWorker'

const ROOT = resolve(import.meta.dirname ?? '.', '..')

function findChromeHeadlessShell(): string | null {
  const fromEnv = process.env.CHROME_HEADLESS_SHELL || process.env.CHROME_PATH
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const cache = join(homedir(), '.cache', 'ms-playwright')
  if (!existsSync(cache)) return null
  for (const entry of readdirSync(cache)) {
    if (!entry.startsWith('chromium_headless_shell-')) continue
    const bin = join(cache, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
    if (existsSync(bin)) return bin
  }
  return null
}

const CHROME = findChromeHeadlessShell()

class CdpClient {
  private ws: WebSocket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  constructor(url: string) {
    this.ws = new WebSocket(url)
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number
        result?: unknown
        error?: { message?: string }
      }
      if (typeof msg.id !== 'number') return
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(msg.error.message ?? 'CDP error'))
      else entry.resolve(msg.result)
    })
  }

  connect(): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) {
        resolvePromise()
        return
      }
      this.ws.addEventListener('open', () => resolvePromise(), { once: true })
      this.ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true })
    })
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolvePromise, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolvePromise(v as T),
        reject
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T }
      exceptionDetails?: { text?: string; exception?: { description?: string } }
    }>('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          'Runtime.evaluate failed'
      )
    }
    return res.result?.value as T
  }

  close(): void {
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

interface PageHandle {
  cdp: CdpClient
  evaluate<T = unknown>(expression: string): Promise<T>
  close(): Promise<void>
}

function makeSnapshot(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  const now = 1_700_000_000_000
  const event = {
    id: 'demo:kerjan:DEMO-101:c1',
    provider: 'kerjan' as const,
    ticketKey: 'DEMO-101',
    kind: 'comment' as const,
    title: 'New comment',
    author: 'Sarah',
    subtitle: 'Sari · Ekspor CSV',
    body: 'Bisakah kolom tanggal memakai zona waktu lokal?',
    url: 'https://kerjan.example.invalid/tickets/DEMO-101',
    repo: 'layanan-laporan',
    timestamp: now,
    unread: true,
    correlation: { status: 'cocok' as const, reason: 'Terhubung melalui key.', matchedBy: ['key' as const] }
  }
  const ticket = {
    key: 'DEMO-101',
    title: 'Ekspor CSV',
    state: 'In progress',
    tone: 'blue' as const,
    repo: 'layanan-laporan',
    url: 'https://kerjan.example.invalid/tickets/DEMO-101',
    follow: true,
    correlation: { status: 'cocok' as const, reason: 'Terhubung melalui key.', matchedBy: ['key' as const] },
    updatedAt: now
  }
  return {
    version: '0.3.8',
    versionLabel: 'v0.3.8',
    brand: 'Delivery Desk',
    mode: 'live',
    revision: 1,
    settings: { ...DEFAULT_SETTINGS },
    paused: false,
    polling: false,
    nextPollAt: null,
    lastPollAt: now,
    unreadCount: 1,
    events: [event],
    tickets: [ticket],
    links: {},
    providers: {
      kerjan: {
        provider: 'kerjan',
        state: 'ok',
        lastAttemptAt: now,
        lastSuccessAt: now,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: true,
        itemCount: 1
      },
      gitlab: {
        provider: 'gitlab',
        state: 'disabled',
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: false,
        itemCount: 0
      },
      jenkins: {
        provider: 'jenkins',
        state: 'disabled',
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: false,
        itemCount: 0
      },
      jira: {
        provider: 'jira',
        state: 'disabled',
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: false,
        itemCount: 0
      },
      linear: {
        provider: 'linear',
        state: 'disabled',
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: false,
        itemCount: 0
      },
      github: {
        provider: 'github',
        state: 'disabled',
        lastAttemptAt: null,
        lastSuccessAt: null,
        nextRetryAt: null,
        consecutiveErrors: 0,
        lastError: null,
        baselineDone: false,
        itemCount: 0
      }
    },
    secretStatus: { protection: 'os-keyring', configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false } },
    recentNotifications: [],
    ...overrides
  }
}

const DESTINATIONS: OrcaDestinations = {
  bots: [
    { id: 'bot-1', name: 'Delivery', agent: 'codex', paused: false, specialty: 'Tiket', hasHome: true },
    { id: 'bot-2', name: 'Bot B', agent: 'codex', paused: false, specialty: 'Review', hasHome: true }
  ],
  agents: [
    { id: 'codex', name: 'Codex' },
    { id: 'opencode', name: 'OpenCode' }
  ],
  workspaces: [
    {
      id: 'ws-1',
      name: 'layanan-api',
      kind: 'worktree',
      hostId: 'ssh:dev',
      path: '/srv/layanan-api',
      branch: 'feature/x'
    }
  ],
  capabilities: {
    orcaVersion: '1.4.316',
    botListAvailable: true,
    botChatsAvailable: true,
    botChatsNewAvailable: false,
    orchestrationSendAvailable: true,
    sendNewChatRequiresSenderIdentity: true,
    hasSenderIdentity: true,
    workspaceListAvailable: true,
    agentLaunchAvailable: true,
    agentInstalledAvailable: true,
    notes: []
  },
  warnings: []
}

function makeInjection(snapshot: AppSnapshot, scenarioJs: string): string {
  return `
window.__calls = [];
window.__handlers = {};
window.__pluginListeners = {};
window.__handlers['delivery.getState'] = async function () { return window.__snapshot; };
window.__snapshot = ${JSON.stringify(snapshot)};
window.__emitPlugin = function (event, payload) {
  (window.__pluginListeners[event] || []).forEach(function (fn) { fn(payload); });
};
${findNonJsonPath.toString()}
window.orca = {
  api: { major: 1, minor: 10 },
  on: function () { return { dispose: function () {} }; },
  plugin: {
    request: async function (name, input, options) {
      if (input !== undefined) {
        var badInput = findNonJsonPath(input);
        if (badInput) {
          window.__calls.push({
            name: name,
            input: null,
            invalidInput: badInput,
            timeoutMs: options && typeof options.timeoutMs === 'number' ? options.timeoutMs : null,
            hasSignal: Boolean(options && options.signal),
            signalAborted: options && options.signal ? Boolean(options.signal.aborted) : null
          });
          throw new Error('input: Invalid input');
        }
      }
      window.__calls.push({
        name: name,
        input: input === undefined ? null : JSON.parse(JSON.stringify(input)),
        timeoutMs: options && typeof options.timeoutMs === 'number' ? options.timeoutMs : null,
        hasSignal: Boolean(options && options.signal),
        signalAborted: options && options.signal ? Boolean(options.signal.aborted) : null
      });
      if (window.__handlers[name]) return await window.__handlers[name](input, options);
      if (name === 'delivery.getState') return window.__snapshot;
      return null;
    },
    on: function (event, fn) {
      (window.__pluginListeners[event] = window.__pluginListeners[event] || []).push(fn);
      return { dispose: function () {} };
    }
  },
  shell: { openExternal: async function () { return { opened: true }; } }
};
${scenarioJs}
`
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function waitFor<T>(page: PageHandle, expression: string, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      const value = await page.evaluate<T>(expression)
      if (value) return value
    } catch (err) {
      lastError = err
    }
    await sleep(25)
  }
  throw new Error(`waitFor timed out: ${expression}${lastError ? ` (${String(lastError)})` : ''}`)
}

async function click(page: PageHandle, selector: string): Promise<void> {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing selector: ' + ${JSON.stringify(selector)});
    if (el.disabled) throw new Error('disabled selector: ' + ${JSON.stringify(selector)});
    el.click();
  })()`)
}

async function selectValue(page: PageHandle, id: string, value: string): Promise<void> {
  await page.evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(id)});
    if (!el) throw new Error('missing select: ' + ${JSON.stringify(id)});
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
}

async function isDisabled(page: PageHandle, selector: string): Promise<boolean> {
  return Boolean(
    await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      return el ? Boolean(el.disabled) : null;
    })()`)
  )
}

describe('panel interactions in mock headless Chromium', { skip: CHROME ? false : 'chrome-headless-shell not found' }, () => {
  let chromeProc: ChildProcess | null = null
  let debugPort = 0
  let profileDir = ''
  let staticServer: Server | null = null
  let panelUrl = ''
  let chromeStderr = ''

  before(async () => {
    staticServer = createServer((req, res) => {
      const urlPath = decodeURIComponent(String(req.url ?? '/').split('?')[0])
      const target = resolve(ROOT, '.' + urlPath)
      if (!target.startsWith(ROOT) || !existsSync(target)) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const ext = extname(target)
      const type =
        ext === '.html' ? 'text/html; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : ext === '.css' ? 'text/css; charset=utf-8' : 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': type })
      res.end(readFileSync(target))
    })
    await new Promise<void>((r) => staticServer!.listen(0, '127.0.0.1', r))
    const addr = staticServer.address() as { port: number }
    panelUrl = `http://127.0.0.1:${addr.port}/src/panel/index.html`

    const freePort = await new Promise<number>((r) => {
      const tmp = createServer()
      tmp.listen(0, '127.0.0.1', () => {
        const p = (tmp.address() as { port: number }).port
        tmp.close(() => r(p))
      })
    })
    debugPort = freePort
    profileDir = mkdtempSync(join(tmpdir(), 'delivery-desk-chrome-'))
    chromeProc = spawn(
      CHROME!,
      [
        '--headless',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profileDir}`,
        'about:blank'
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    )
    chromeProc.stderr?.on('data', (chunk) => {
      chromeStderr += String(chunk)
    })
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`)
        if (res.ok) return
      } catch {
        // not ready yet
      }
      await sleep(50)
    }
    throw new Error('chrome-headless-shell did not start: ' + chromeStderr.slice(0, 500))
  })

  after(async () => {
    if (chromeProc) {
      chromeProc.kill('SIGTERM')
      await sleep(100)
      if (!chromeProc.killed) chromeProc.kill('SIGKILL')
    }
    if (staticServer) await new Promise<void>((r) => staticServer!.close(() => r()))
    if (profileDir) rmSync(profileDir, { recursive: true, force: true })
  })

  async function openPage(snapshot: AppSnapshot, scenarioJs = ''): Promise<PageHandle> {
    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
    if (!res.ok) throw new Error('cannot create Chrome target: ' + res.status)
    const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
    const cdp = new CdpClient(info.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: makeInjection(snapshot, scenarioJs)
    })
    await cdp.send('Page.navigate', { url: panelUrl })
    const page: PageHandle = {
      cdp,
      evaluate: (expr) => cdp.evaluate(expr),
      close: async () => {
        cdp.close()
        await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
      }
    }
    await waitFor(page, 'Boolean(document.querySelector("header.bar"))')
    return page
  }

  async function openComposeReady(page: PageHandle): Promise<void> {
    const hasOpen = await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-action="open-compose"]\'))')
    if (!hasOpen) {
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      await click(page, '#items .item')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-compose"]\'))')
    }
    await click(page, '[data-action="open-compose"]')
    await waitFor(page, 'document.querySelectorAll("#composeBot option").length > 1')
  }

  test('requires explicit bot, Home Chat, agent and workspace selections with host/path/branch in dropdown and preview', async () => {
    const scenario = `
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function (input) {
  return {
    ok: true,
    canCreateNew: false,
    chats: [
      { id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false },
      { id: 'chat-home', title: 'Home Chat', lastActivityAt: 100, home: true, closed: false }
    ]
  };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      const initialBot = await page.evaluate<string>('document.getElementById("composeBot").value')
      assert.equal(initialBot, '')
      const initialChatDisabled = await page.evaluate<boolean>('document.getElementById("composeChat").disabled')
      assert.equal(initialChatDisabled, true)
      assert.equal(await isDisabled(page, '[data-action="compose-preview"]'), true)

      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 4')
      // Chat selection must stay empty (never auto-picked Home or first active chat).
      assert.equal(await page.evaluate<string>('document.getElementById("composeChat").value'), '')
      assert.equal(await isDisabled(page, '[data-action="compose-preview"]'), true)
      const optionValues = await page.evaluate<string[]>(
        'Array.from(document.querySelectorAll("#composeChat option")).map(function (o) { return o.value; })'
      )
      assert.ok(optionValues.includes('__home__'))
      assert.ok(optionValues.includes('chat-active'))

      await selectValue(page, 'composeChat', '__home__')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      const previewText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(previewText.includes('Delivery → Home Chat (explicit)'))
      assert.ok(!previewText.includes('Chat not selected'))

      await click(page, '[data-action="back-compose"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="compose-mode"][data-mode="agent"]\'))')
      await click(page, '[data-action="compose-mode"][data-mode="agent"]')
      await waitFor(page, 'Boolean(document.getElementById("composeAgent"))')
      assert.equal(await page.evaluate<string>('document.getElementById("composeAgent").value'), '')
      assert.equal(await page.evaluate<string>('document.getElementById("composeWorkspace").value'), '')
      assert.equal(await isDisabled(page, '[data-action="compose-preview"]'), true)
      const wsOptionText = await page.evaluate<string>(
        'Array.from(document.querySelectorAll("#composeWorkspace option")).map(function (o) { return o.textContent; }).join(" | ")'
      )
      assert.ok(wsOptionText.includes('layanan-api'))
      assert.ok(wsOptionText.includes('ssh:dev'))
      assert.ok(wsOptionText.includes('feature/x'))
      assert.ok(wsOptionText.includes('/srv/layanan-api'))

      await selectValue(page, 'composeAgent', 'codex')
      await selectValue(page, 'composeWorkspace', 'ws-1')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      const agentPreview = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(agentPreview.includes('Codex → layanan-api'))
      assert.ok(agentPreview.includes('Host: ssh:dev'))
      assert.ok(agentPreview.includes('Branch: feature/x'))
      assert.ok(agentPreview.includes('/srv/layanan-api'))
    } finally {
      await page.close()
    }
  })

  test('ignores stale listBotChats response after switching bot', async () => {
    const scenario = `
window.__resolveSlowA = null;
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = function (input) {
  if (input && input.botName === 'Delivery') {
    return new Promise(function (resolve) {
      window.__resolveSlowA = function () {
        resolve({
          ok: true,
          canCreateNew: false,
          chats: [{ id: 'chat-a-slow', title: 'Chat A lambat', lastActivityAt: 100, home: false, closed: false }]
        });
      };
    });
  }
  return Promise.resolve({
    ok: true,
    canCreateNew: false,
    chats: [{ id: 'chat-b-fast', title: 'Chat B cepat', lastActivityAt: 200, home: false, closed: false }]
  });
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'Boolean(window.__resolveSlowA)')
      await selectValue(page, 'composeBot', 'Bot B')
      await waitFor(
        page,
        'Array.from(document.querySelectorAll("#composeChat option")).some(function (o) { return o.value === "chat-b-fast"; })'
      )
      // Resolve the stale first bot request AFTER the second bot's chats are visible.
      await page.evaluate('window.__resolveSlowA()')
      await sleep(120)
      const optionValues = await page.evaluate<string[]>(
        'Array.from(document.querySelectorAll("#composeChat option")).map(function (o) { return o.value; })'
      )
      assert.ok(optionValues.includes('chat-b-fast'))
      assert.equal(optionValues.includes('chat-a-slow'), false)
      assert.equal(await page.evaluate<string>('document.getElementById("composeBot").value'), 'Bot B')
    } finally {
      await page.close()
    }
  })

  test('visible panel chrome is English: base, settings, compose and preview have no Indonesian UI words', async () => {
    // UI words only: sample data such as chat titles or event text is not checked here.
    const UI_WORDS = /\b(tidak|belum|pilih|salin|kirim|tautan|pengaturan|sintetis|terkirim|semua|diikuti|dibaca|selesai|dengan|untuk|yang|atau|sudah|memuat|tutup|buka|simpan|hapus|kembali|penerima|subjek|batal|memeriksa|lepas|umum|ganti|masukkan|tinjau|lanjutkan|jeda|aktifkan|izinkan|kredensial|peringatan|riwayat|tersimpan|tanpa)\b/i
    const scenario = `
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Synthetic topic', lastActivityAt: 200, home: false, closed: false }] };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      const visible = () => page.evaluate<string>('document.getElementById("app").innerText')
      const checks: Array<[string, string]> = []
      checks.push(['base', await visible()])
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Settings")')
      checks.push(['settings', await visible()])
      await click(page, '[data-action="close-layer"]')
      await openComposeReady(page)
      checks.push(['compose', await visible()])
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      checks.push(['preview', await visible()])
      for (const [where, text] of checks) {
        const hit = UI_WORDS.exec(text)
        assert.equal(hit, null, `Indonesian UI word "${hit?.[0]}" visible in ${where}`)
      }
    } finally {
      await page.close()
    }
  })

  test('send-confirm prevents double-click duplicates, passes deadline/signal, and shows timeout as uncertain without retry', async () => {
    const scenario = `
window.__sendCalls = [];
window.__resolveSend = null;
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return {
    ok: true,
    canCreateNew: false,
    chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }]
  };
};
window.__handlers['delivery.sendToOrca'] = function (input, options) {
  window.__sendCalls.push({
    input: input,
    timeoutMs: options && options.timeoutMs,
    hasSignal: Boolean(options && options.signal),
    signalAborted: options && options.signal ? Boolean(options.signal.aborted) : null
  });
  return new Promise(function (resolve) {
    window.__resolveSend = function () {
      resolve({
        ok: true,
        status: 'sent',
        messageId: 'msg-99',
        recipients: ['bot:Delivery'],
        targetConfirmed: true,
        copyPrompt: 'DEMO-101\\n\\nPesan',
        link: { id: 'link-1', ticketKey: 'DEMO-101', kind: 'bot', targetId: 'bot-1', targetName: 'Delivery', chatId: 'chat-active', messageId: 'msg-99', targetConfirmed: true, linkedAt: 1 }
      });
    };
  });
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      // Two rapid clicks: second must not start another request.
      await page.evaluate(`(() => {
        const btn = document.querySelector('[data-action="send-confirm"]');
        btn.click();
        const again = document.querySelector('[data-action="send-confirm"]');
        if (again) again.click();
      })()`)
      await waitFor(page, 'window.__sendCalls.length === 1')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-action="send-confirm"]\') !== null'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-action="send-confirm"]\').disabled'), true)
      await sleep(80)
      assert.equal(await page.evaluate<number>('window.__sendCalls.length'), 1)
      const call = await page.evaluate<{ timeoutMs: number; hasSignal: boolean; signalAborted: boolean }>(
        'window.__sendCalls[0]'
      )
      assert.equal(call.timeoutMs, 25_000)
      assert.equal(call.hasSignal, true)
      assert.equal(call.signalAborted, false)

      await page.evaluate('window.__resolveSend()')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Sent successfully")')
      const resultText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(resultText.includes('Receipt messageId'))
      assert.ok(resultText.includes('msg-99'))
      assert.ok(resultText.includes('Recipients'))
    } finally {
      await page.close()
    }

    // Timeout/error -> uncertain result, no automatic retry.
    const timeoutScenario = `
window.__sendCalls = [];
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function (input, options) {
  window.__sendCalls.push({ input: input, timeoutMs: options && options.timeoutMs, hasSignal: Boolean(options && options.signal) });
  throw Object.assign(new Error('Batas waktu host'), { code: 'timeout' });
};
`
    const timeoutPage = await openPage(makeSnapshot(), timeoutScenario)
    try {
      await openComposeReady(timeoutPage)
      await selectValue(timeoutPage, 'composeBot', 'Delivery')
      await waitFor(timeoutPage, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(timeoutPage, 'composeChat', 'chat-active')
      await waitFor(timeoutPage, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(timeoutPage, '[data-action="compose-preview"]')
      await waitFor(timeoutPage, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      await click(timeoutPage, '[data-action="send-confirm"]')
      await waitFor(timeoutPage, 'document.getElementById("layer").innerText.includes("Result uncertain")')
      const text = await timeoutPage.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(text.includes('Result uncertain'))
      assert.ok(text.includes('There is no automatic resend'))
      assert.equal(await timeoutPage.evaluate<boolean>('document.querySelector(\'[data-action="send-confirm"]\') !== null'), false)
      await sleep(150)
      assert.equal(await timeoutPage.evaluate<number>('window.__sendCalls.length'), 1)
    } finally {
      await timeoutPage.close()
    }
  })

  test('result drawer distinguishes success without ID evidence and shows receipt note', async () => {
    const scenario = `
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function () {
  return { ok: true, status: 'sent', targetConfirmed: false, copyPrompt: 'DEMO-101\\n\\nPesan' };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Sent (no ID proof)")')
      const text = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(text.includes('Sent (no ID proof)'))
      assert.ok(text.includes('The CLI receipt did not return proof of the target chat ID.'))
      assert.ok(text.includes('Sent successfully'))
    } finally {
      await page.close()
    }
  })

  test('result drawer distinguishes receipt messageId acceptance from confirmed target and mismatch', async () => {
    const scenario = `
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function () {
  return { ok: true, status: 'sent', messageId: 'msg-only', targetConfirmed: false, copyPrompt: 'DEMO-101\\n\\nPesan' };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Sent (target not confirmed)")')
      const text = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(text.includes('Sent (target not confirmed)'))
      assert.ok(text.includes('Receipt messageId:'))
      assert.ok(text.includes('msg-only'))
      assert.ok(text.includes('The receipt proves delivery, but the target ID or address on it does not match the selected target or is missing.'))
      assert.equal(text.includes('Sent (no ID proof)'), false)
    } finally {
      await page.close()
    }

    const confirmedScenario = scenario
      .replace("msg-only", "msg-confirmed")
      .replace("targetConfirmed: false", "targetConfirmed: true")
    const confirmedPage = await openPage(makeSnapshot(), confirmedScenario)
    try {
      await openComposeReady(confirmedPage)
      await selectValue(confirmedPage, 'composeBot', 'Delivery')
      await waitFor(confirmedPage, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(confirmedPage, 'composeChat', 'chat-active')
      await waitFor(confirmedPage, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(confirmedPage, '[data-action="compose-preview"]')
      await waitFor(confirmedPage, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      await click(confirmedPage, '[data-action="send-confirm"]')
      await waitFor(confirmedPage, 'document.getElementById("layer").innerText.includes("Sent and target confirmed")')
      const text = await confirmedPage.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(text.includes('Sent and target confirmed'))
      assert.ok(text.includes('msg-confirmed'))
      assert.equal(text.includes('not confirmed'), false)
    } finally {
      await confirmedPage.close()
    }
  })

  test('compose freezes source event/ticket/subject/mode when polling inserts B before A with selectedEventId null', async () => {
    const scenario = `
window.__sendCalls = [];
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function (input, options) {
  window.__sendCalls.push({ input: input, timeoutMs: options && options.timeoutMs, hasSignal: Boolean(options && options.signal) });
  return { ok: true, status: 'sent', messageId: 'msg-freeze', targetConfirmed: true, copyPrompt: 'x' };
};
`
    const snapshotA = makeSnapshot()
    const eventA = snapshotA.events[0]
    const ticketA = snapshotA.tickets[0]
    const page = await openPage(snapshotA, scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      // Polling inserts B before A while selectedEventId is still null and compose stays open.
      const snapshotB = makeSnapshot({
        revision: 2,
        unreadCount: 2,
        events: [
          {
            ...eventA,
            id: 'event-B',
            ticketKey: 'DEMO-102',
            title: 'Aktivitas B baru',
            subtitle: 'B · baru masuk',
            body: 'Isi B yang tidak boleh masuk ke draft A',
            timestamp: eventA.timestamp + 10_000
          },
          eventA
        ],
        tickets: [
          {
            ...ticketA,
            key: 'DEMO-102',
            title: 'Tiket B',
            updatedAt: ticketA.updatedAt + 10_000
          },
          ticketA
        ]
      })
      await page.evaluate(
        `window.__snapshot = ${JSON.stringify(snapshotB)}; window.__emitPlugin('delivery.changed', { mode: 'live', revision: 2, unreadCount: 2, lastPollAt: ${Date.now()}, polling: false });`
      )
      await waitFor(page, 'document.querySelector(".list") && document.querySelector(".list").innerText.includes("Aktivitas B baru")')

      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      let layerText = await page.evaluate<string>('document.getElementById("layer").innerText')
      let msgValue = await page.evaluate<string>('document.getElementById("previewMsg").value')
      assert.ok(msgValue.includes('New comment'), 'preview keeps event A message')
      assert.ok(msgValue.includes('Bisakah kolom tanggal'), 'preview keeps event A body')
      assert.equal(msgValue.includes('Aktivitas B baru'), false)
      assert.equal(layerText.includes('Aktivitas B baru'), false)

      // Another poll inserting C before B/A must not affect the already-open preview/send payload.
      const snapshotC = makeSnapshot({
        revision: 3,
        unreadCount: 3,
        events: [
          {
            ...eventA,
            id: 'event-C',
            ticketKey: 'DEMO-103',
            title: 'Aktivitas C terbaru',
            subtitle: 'C · terbaru',
            body: 'Isi C yang tidak boleh masuk ke draft A',
            timestamp: eventA.timestamp + 20_000
          },
          ...snapshotB.events
        ],
        tickets: [
          { ...ticketA, key: 'DEMO-103', title: 'Tiket C', updatedAt: ticketA.updatedAt + 20_000 },
          ...snapshotB.tickets
        ]
      })
      await page.evaluate(
        `window.__snapshot = ${JSON.stringify(snapshotC)}; window.__emitPlugin('delivery.changed', { mode: 'live', revision: 3, unreadCount: 3, lastPollAt: ${Date.now()}, polling: false });`
      )
      await waitFor(page, 'document.querySelector(".list") && document.querySelector(".list").innerText.includes("Aktivitas C terbaru")')

      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 1')
      const payload = await page.evaluate<{
        ticketKey: string
        eventId: string
        subject: string
        message: string
        demoMode: boolean
      }>('window.__sendCalls[0].input')
      assert.equal(payload.eventId, eventA.id)
      assert.equal(payload.ticketKey, 'DEMO-101')
      assert.ok(payload.subject.includes('New comment'))
      assert.ok(payload.message.includes('Bisakah kolom tanggal'))
      assert.equal(payload.message.includes('Aktivitas B baru'), false)
      assert.equal(payload.message.includes('Aktivitas C terbaru'), false)
      assert.equal(payload.demoMode, false)
    } finally {
      await page.close()
    }
  })

  async function emitSnapshot(page: PageHandle, snapshot: AppSnapshot): Promise<void> {
    await page.evaluate(
      `window.__snapshot = ${JSON.stringify(snapshot)}; window.__emitPlugin('delivery.changed', { mode: 'live', revision: ${snapshot.revision}, unreadCount: ${snapshot.unreadCount}, lastPollAt: ${Date.now()}, polling: false });`
    )
  }

  // Select target from the links drawer through to the preview, choosing the existing chat.
  async function chooseLinkedTargetAndPreview(page: PageHandle): Promise<void> {
    await click(page, '#layer [data-action="open-compose"]')
    await waitFor(page, 'document.querySelectorAll("#composeBot option").length > 1')
    await selectValue(page, 'composeBot', 'Delivery')
    await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
    await selectValue(page, 'composeChat', 'chat-active')
    await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
    await click(page, '[data-action="compose-preview"]')
    await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
  }

  const LINK_A = {
    id: 'link-a1',
    ticketKey: 'DEMO-101',
    kind: 'bot' as const,
    targetId: 'Delivery',
    targetName: 'Delivery',
    chatId: 'chat-active',
    chatTitle: 'Topik aktif',
    messageId: 'msg-old',
    targetConfirmed: true,
    linkedAt: 1_700_000_000_000
  }

  const LINKS_SCENARIO = `
window.__sendCalls = [];
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function (input) {
  window.__sendCalls.push({ input: input });
  return { ok: true, status: 'sent', messageId: 'msg-links', targetConfirmed: true, copyPrompt: 'x' };
};
`

  test('links drawer and Select target stay on ticket A when polling inserts B first and A later disappears', async () => {
    const snapshotA = makeSnapshot({ links: { 'DEMO-101': [LINK_A] } })
    const eventA = snapshotA.events[0]
    const ticketA = snapshotA.tickets[0]
    const eventB = {
      ...eventA,
      id: 'event-B',
      ticketKey: 'DEMO-102',
      title: 'Aktivitas B baru',
      subtitle: 'B · baru masuk',
      body: 'Isi B yang tidak boleh masuk ke draft A',
      timestamp: eventA.timestamp + 10_000
    }
    const ticketB = { ...ticketA, key: 'DEMO-102', title: 'Tiket B', updatedAt: ticketA.updatedAt + 10_000 }
    const page = await openPage(snapshotA, LINKS_SCENARIO)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      await click(page, '#items .item')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-links"]\'))')
      await click(page, '[data-action="open-links"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("DEMO-101 · Ekspor CSV")')

      // Poll inserts B before A while selectedEventId is still null.
      await emitSnapshot(page, makeSnapshot({ revision: 2, unreadCount: 2, events: [eventB, eventA], tickets: [ticketB, ticketA], links: snapshotA.links }))
      await waitFor(page, 'document.querySelector(".list") && document.querySelector(".list").innerText.includes("Aktivitas B baru")')
      let layerText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(layerText.includes('DEMO-101 · Ekspor CSV'), 'links drawer stays on ticket A')
      assert.equal(layerText.includes('Tiket B'), false)

      // A disappears from the snapshot. Select target must keep A, not fall back to B.
      await emitSnapshot(page, makeSnapshot({ revision: 3, unreadCount: 2, events: [eventB], tickets: [ticketB], links: {} }))
      await waitFor(page, 'document.querySelector(".list") && !document.querySelector(".list").innerText.includes("Komentar baru")')

      await chooseLinkedTargetAndPreview(page)
      const msgValue = await page.evaluate<string>('document.getElementById("previewMsg").value')
      assert.ok(msgValue.includes('Bisakah kolom tanggal'), 'preview keeps event A body')
      assert.equal(msgValue.includes('Isi B'), false)

      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 1')
      const payload = await page.evaluate<{ ticketKey: string; eventId: string; message: string }>('window.__sendCalls[0].input')
      assert.equal(payload.ticketKey, 'DEMO-101')
      assert.equal(payload.eventId, eventA.id)
      assert.ok(payload.message.includes('Bisakah kolom tanggal'))
      assert.equal(payload.message.includes('Aktivitas B baru'), false)
    } finally {
      await page.close()
    }
  })

  test('remove-link keeps the links drawer and the next Select target on ticket A after polling inserts B first', async () => {
    const scenario = `${LINKS_SCENARIO}
window.__handlers['delivery.removeLink'] = async function () {
  window.__snapshot = Object.assign({}, window.__snapshot, { links: {} });
  return window.__snapshot;
};
`
    const snapshotA = makeSnapshot({ links: { 'DEMO-101': [LINK_A] } })
    const eventA = snapshotA.events[0]
    const ticketA = snapshotA.tickets[0]
    const eventB = {
      ...eventA,
      id: 'event-B',
      ticketKey: 'DEMO-102',
      title: 'Aktivitas B baru',
      body: 'Isi B yang tidak boleh masuk',
      timestamp: eventA.timestamp + 10_000
    }
    const ticketB = { ...ticketA, key: 'DEMO-102', title: 'Tiket B', updatedAt: ticketA.updatedAt + 10_000 }
    const page = await openPage(snapshotA, scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      await click(page, '#items .item')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-links"]\'))')
      await click(page, '[data-action="open-links"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("DEMO-101 · Ekspor CSV")')

      await emitSnapshot(page, makeSnapshot({ revision: 2, unreadCount: 2, events: [eventB, eventA], tickets: [ticketB, ticketA], links: snapshotA.links }))
      await waitFor(page, 'document.querySelector(".list") && document.querySelector(".list").innerText.includes("Aktivitas B baru")')

      await click(page, '#layer [data-action="remove-link"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("No related chat yet")')
      const layerText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(layerText.includes('DEMO-101 · Ekspor CSV'), 'links drawer after remove-link stays on ticket A')
      assert.equal(layerText.includes('Tiket B'), false)
      const removed = await page.evaluate<{ ticketKey: string; linkId: string }>(
        'window.__calls.find(function (c) { return c.name === "delivery.removeLink"; }).input'
      )
      assert.equal(removed.ticketKey, 'DEMO-101')
      assert.equal(removed.linkId, 'link-a1')

      await chooseLinkedTargetAndPreview(page)
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 1')
      const payload = await page.evaluate<{ ticketKey: string; eventId: string; message: string }>('window.__sendCalls[0].input')
      assert.equal(payload.ticketKey, 'DEMO-101')
      assert.equal(payload.eventId, eventA.id)
      assert.equal(payload.message.includes('Isi B'), false)
    } finally {
      await page.close()
    }
  })

  test('Related chat opened from the send result stays on ticket A and Select target keeps A after polling inserts B first', async () => {
    const scenario = `
window.__sendCalls = [];
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function (input) {
  window.__sendCalls.push({ input: input });
  const link = { id: 'link-result-a', ticketKey: 'DEMO-101', kind: 'bot', targetId: 'Delivery', targetName: 'Delivery', chatId: 'chat-active', chatTitle: 'Topik hasil kirim', messageId: 'msg-result', targetConfirmed: true, linkedAt: 1700000000000 };
  window.__snapshot = Object.assign({}, window.__snapshot, { links: { 'DEMO-101': [link] } });
  return { ok: true, status: 'sent', messageId: 'msg-result', targetConfirmed: true, copyPrompt: 'x', link: link };
};
`
    const snapshotA = makeSnapshot()
    const eventA = snapshotA.events[0]
    const ticketA = snapshotA.tickets[0]
    const eventB = {
      ...eventA,
      id: 'event-B',
      ticketKey: 'DEMO-102',
      title: 'Aktivitas B baru',
      subtitle: 'B · baru masuk',
      body: 'Isi B yang tidak boleh masuk ke draft A',
      timestamp: eventA.timestamp + 10_000
    }
    const ticketB = { ...ticketA, key: 'DEMO-102', title: 'Tiket B', updatedAt: ticketA.updatedAt + 10_000 }
    const page = await openPage(snapshotA, scenario)
    try {
      // Send A to the result drawer while selectedEventId is still null.
      await openComposeReady(page)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, '!!document.querySelector("#layer [data-action=\\"open-links\\"]")')

      // Poll inserts B before A while the result drawer is open.
      await emitSnapshot(
        page,
        makeSnapshot({
          revision: 2,
          unreadCount: 2,
          events: [eventB, eventA],
          tickets: [ticketB, ticketA],
          links: { 'DEMO-101': [{ id: 'link-result-a', ticketKey: 'DEMO-101', kind: 'bot', targetId: 'Delivery', targetName: 'Delivery', chatId: 'chat-active', chatTitle: 'Topik hasil kirim', messageId: 'msg-result', targetConfirmed: true, linkedAt: 1700000000000 }] }
        })
      )
      await waitFor(page, 'document.querySelector(".list") && document.querySelector(".list").innerText.includes("Aktivitas B baru")')

      // Related chat from the result drawer must show A's link and A's ticket.
      await click(page, '#layer [data-action="open-links"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Topik hasil kirim")')
      const linksText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(linksText.includes('DEMO-101 · Ekspor CSV'), 'Related chat from result shows ticket A')
      assert.equal(linksText.includes('Tiket B'), false)

      await chooseLinkedTargetAndPreview(page)
      const msgValue = await page.evaluate<string>('document.getElementById("previewMsg").value')
      assert.ok(msgValue.includes('Bisakah kolom tanggal'), 'draft keeps event A body')
      assert.equal(msgValue.includes('Isi B'), false)

      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 2')
      const payload = await page.evaluate<{ ticketKey: string; eventId: string; message: string }>('window.__sendCalls[1].input')
      assert.equal(payload.ticketKey, 'DEMO-101')
      assert.equal(payload.eventId, eventA.id)
      assert.ok(payload.message.includes('Bisakah kolom tanggal'))
      assert.equal(payload.message.includes('Aktivitas B baru'), false)
    } finally {
      await page.close()
    }
  })

  test('preview shows clear no-sender-identity warning and Copy prompt fallback for impacted modes', async () => {
    const blockedDestinations = {
      ...DESTINATIONS,
      capabilities: { ...DESTINATIONS.capabilities, hasSenderIdentity: false, notes: [] }
    }
    const scenario = `
window.__sendCalls = [];
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(blockedDestinations)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return { ok: true, canCreateNew: false, chats: [{ id: 'chat-active', title: 'Topik aktif', lastActivityAt: 200, home: false, closed: false }] };
};
window.__handlers['delivery.sendToOrca'] = async function (input) {
  window.__sendCalls.push(input);
  return {
    ok: false,
    status: 'unsupported',
    copyPrompt: 'DEMO-101\\n\\nPesan',
    reason: 'This Orca worker has no sender identity; no_active_sender_terminal for every mode. Use Copy prompt.'
  };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await openComposeReady(page)
      const composeText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(composeText.includes('no_active_sender_terminal'))
      assert.ok(composeText.includes('has no sender identity'))
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 2')
      await selectValue(page, 'composeChat', 'chat-active')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("[data-action=\\"send-confirm\\"]"))')
      const previewText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(previewText.includes('no_active_sender_terminal'))
      assert.ok(previewText.includes('orca agent send'))
      assert.ok(previewText.includes('argv'))
      assert.ok(previewText.includes('Copy prompt'))
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-action="copy-preview"]\'))'), true)
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'document.getElementById("layer").innerText.includes("Not supported by runtime")')
      const resultText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.ok(resultText.includes('Not supported by runtime'))
      assert.ok(resultText.includes('Copy prompt'))
      assert.equal(await page.evaluate<number>('window.__sendCalls.length'), 1)
    } finally {
      await page.close()
    }
  })
  test('filter chips for Jira, Linear and GitHub Issues narrow the Inbox to one tracker', async () => {
    const now = 1_700_000_000_000
    const ev = (id: string, provider: 'jira' | 'linear' | 'github', ticketKey: string, title: string) => ({
      id, provider, ticketKey, kind: 'comment', title, author: 'Sarah', subtitle: title, body: title, url: null,
      repo: '', timestamp: now, unread: true, correlation: { status: 'cocok', reason: 'Tercatat langsung.', matchedBy: ['key'] }
    }) as unknown as AppSnapshot['events'][number]
    const page = await openPage(makeSnapshot({
      events: [ev('e-jira', 'jira', 'JIRA:SYN-7', 'Catatan Jira'), ev('e-linear', 'linear', 'LINEAR:ENG-42', 'Catatan Linear'), ev('e-gh', 'github', 'GH:example/synthetic-service#18', 'Catatan GitHub')],
      tickets: [],
      unreadCount: 3
    }))
    await click(page, '[data-action="tab"][data-tab="activity"]')
    await click(page, '[data-action="open-filters"]')
    await waitFor(page, 'Boolean(document.querySelector(\'[data-action="set-filter"][data-filter="Jira"]\'))')
    await click(page, '[data-action="set-filter"][data-filter="Jira"]')
    await waitFor(page, 'document.querySelectorAll("#items .item").length === 1 && document.querySelector("#items .item").textContent.includes("JIRA:SYN-7")')

    await click(page, '[data-action="open-filters"]')
    await waitFor(page, 'Boolean(document.querySelector(\'[data-action="set-filter"][data-filter="GitHub"]\'))')
    await click(page, '[data-action="set-filter"][data-filter="GitHub"]')
    await waitFor(page, 'document.querySelectorAll("#items .item").length === 1 && document.querySelector("#items .item").textContent.includes("GH:example/synthetic-service#18")')

    await click(page, '[data-action="open-filters"]')
    await waitFor(page, 'Boolean(document.querySelector(\'[data-action="set-filter"][data-filter="Linear"]\'))')
    await click(page, '[data-action="set-filter"][data-filter="Linear"]')
    await waitFor(page, 'document.querySelectorAll("#items .item").length === 1 && document.querySelector("#items .item").textContent.includes("LINEAR:ENG-42")')
    await page.close()
  })

  test('settings drawer shows Jira, Linear and GitHub Issues secret fields and saves a GitHub token through the bridge', async () => {
    const page = await openPage(
      makeSnapshot({
        secretStatus: {
          protection: 'os-keyring',
          configured: { kerjan: false, gitlab: false, jenkins: false, jira: true, linear: false, github: false }
        } as AppSnapshot['secretStatus']
      }),
      `window.__handlers['delivery.saveSecret'] = async function () { return { ok: true, snapshot: window.__snapshot }; };`
    )
    await click(page, '[data-action="open-settings"]')
    await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-input="github"]\'))')
    const fields = await page.evaluate<string>(
      'Array.from(document.querySelectorAll("[data-secret-input]")).map(function (el) { return el.getAttribute("data-secret-input"); }).join(",")'
    )
    for (const id of ['jira', 'linear', 'github']) assert.ok(fields.includes(id), `missing secret field ${id}`)
    assert.equal(await page.evaluate<boolean>('document.body.textContent.includes("saved encrypted in the OS keyring")'), true)

    await page.evaluate(`(() => {
      const el = document.querySelector('[data-secret-input="github"]');
      el.value = 'ghp_sintetis_uji';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await click(page, '[data-action="save-secret"][data-provider="github"]')
    const call = await waitFor<{ name: string; input: { provider: string } }>(
      page,
      'window.__calls.find(function (c) { return c.name === "delivery.saveSecret"; })'
    )
    assert.equal(call.input.provider, 'github')
    await page.close()
  })

  test('settings drawer shows allowPrivateHttp warning, persistent error for rejected settings, and saves Jenkins :8080/ URL', async () => {
    const scenario = `
window.__handlers['delivery.updateSettings'] = async function (patch) {
  if (!patch.allowPrivateHttp && patch.jenkinsEnabled && String(patch.jenkinsUrl || '').startsWith('http://')) {
    return {
      ok: false,
      message: 'Jenkins URL must use HTTPS (HTTP is only allowed for loopback addresses with Allow local HTTP, or literal private IPv4 addresses 10.0.0.0/8, 172.16.0.0/12, or 192.168.0.0/16 with Allow HTTP for private networks).',
      snapshot: window.__snapshot
    };
  }
  window.__snapshot = Object.assign({}, window.__snapshot, { settings: Object.assign({}, window.__snapshot.settings, patch) });
  return { ok: true, message: 'Settings saved.', snapshot: window.__snapshot };
};
`
    const page = await openPage(makeSnapshot(), scenario)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="settings-expand-all"]\'))')
      await click(page, '[data-action="settings-expand-all"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-setting="allowPrivateHttp"]\'))')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-setting="allowLocalHttp"]\').checked'), false)
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-setting="allowPrivateHttp"]\').checked'), false)

      const drawerText = await page.evaluate<string>('document.getElementById("layer").innerText')
      assert.match(drawerText, /Allow HTTP for private networks/i)
      assert.match(drawerText, /does not encrypt credentials or traffic/i)
      assert.match(drawerText, /trusted network or VPN/i)
      assert.match(drawerText, /prefer HTTPS/i)

      // Rejected save keeps drawer open and shows persistent inline alert banner.
      await page.evaluate(`(() => {
        const cb = document.querySelector('[data-setting="jenkinsEnabled"]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
        const url = document.querySelector('[data-setting="jenkinsUrl"]');
        url.value = 'http://10.0.0.10:8080/';
        url.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-settings-error="true"]\'))')
      const errText = await page.evaluate<string>('document.querySelector(\'[data-settings-error="true"]\').innerText')
      assert.match(errText, /Jenkins URL must use HTTPS/i)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(".drawer"))'), true)

      // Enabling allowPrivateHttp independently and saving Jenkins :8080/ succeeds and closes drawer.
      await page.evaluate(`(() => {
        const priv = document.querySelector('[data-setting="allowPrivateHttp"]');
        priv.checked = true;
        priv.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, '!document.querySelector(".drawer")')
      const savedPatch = await page.evaluate<{ allowLocalHttp: boolean; allowPrivateHttp: boolean; jenkinsUrl: string }>(
        'window.__calls.filter(function (c) { return c.name === "delivery.updateSettings"; }).pop().input'
      )
      assert.equal(savedPatch.allowLocalHttp, false)
      assert.equal(savedPatch.allowPrivateHttp, true)
      assert.equal(savedPatch.jenkinsUrl, 'http://10.0.0.10:8080/')
    } finally {
      await page.close()
    }
  })

  test('Settings shows * Required legend, conditional markers, Token saved reuse, and How to get a token guides for all six sources', async () => {
    const scenario = `
window.__handlers['delivery.updateSettings'] = async function (patch) {
  window.__snapshot = Object.assign({}, window.__snapshot, { settings: Object.assign({}, window.__snapshot.settings, patch) });
  return { ok: true, message: 'Settings saved.', snapshot: window.__snapshot };
};
`
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/old',
        jenkinsEnabled: false,
        jiraEnabled: false,
        linearEnabled: false,
        githubEnabled: false
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(snap, scenario)
    try {
      // Narrow drawer check (340px wide)
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-required-legend="true"]\'))')

      const legendText = await page.evaluate<string>('document.querySelector(\'[data-required-legend="true"]\').innerText')
      assert.match(legendText, /\*\s*Required/i)

      // Kerjan enabled + token saved: kerjanUrl required, kerjanProject optional, token input NOT required.
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="kerjanUrl"]\').getAttribute("aria-required")'), 'true')
      assert.equal(await page.evaluate<string | null>('document.querySelector(\'[data-setting="kerjanProject"]\').getAttribute("aria-required")'), null)
      assert.equal(await page.evaluate<string | null>('document.querySelector(\'[data-secret-input="kerjan"]\').getAttribute("aria-required")'), null)
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-token-status="kerjan"]\').innerText'), /Token saved/i)
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-token-status="kerjan"]\').innerText'), /blank to keep it/i)

      // GitLab enabled + NO token saved: gitlabUrl required, gitlabProjects optional (NO *), token input required.
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabUrl"]\').getAttribute("aria-required")'), 'true')
      assert.equal(await page.evaluate<string | null>('document.querySelector(\'[data-setting="gitlabProjects"]\').getAttribute("aria-required")'), null)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').getAttribute("aria-required")'), 'true')

      // Disabled sources show no aria-required markers until enabled.
      for (const field of ['jiraUrl', 'jiraEmail', 'jiraProjects', 'linearTeams', 'githubRepos', 'jenkinsUrl', 'jenkinsJobs']) {
        assert.equal(await page.evaluate<string | null>(`document.querySelector('[data-setting="${field}"]').getAttribute("aria-required")`), null, `${field} disabled`)
      }

      // Enabling Jira, Linear, GitHub, Jenkins marks exact validator-required fields and keeps optional fields unmarked.
      for (const toggle of ['jiraEnabled', 'linearEnabled', 'githubEnabled', 'jenkinsEnabled']) {
        await page.evaluate(`(() => { const el = document.querySelector('[data-setting="${toggle}"]'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); })()`)
      }
      for (const field of ['jiraUrl', 'jiraEmail', 'jiraProjects', 'linearTeams', 'jenkinsUrl', 'jenkinsJobs']) {
        assert.equal(await page.evaluate<string>(`document.querySelector('[data-setting="${field}"]').getAttribute("aria-required")`), 'true', `${field} enabled`)
      }
      assert.equal(await page.evaluate<string | null>('document.querySelector(\'[data-setting="githubRepos"]\').getAttribute("aria-required")'), null)
      assert.equal(await page.evaluate<string | null>('document.querySelector(\'[data-setting="jenkinsUsername"]\').getAttribute("aria-required")'), null)

      // All six sources have collapsible How to get a token guides.
      const guideCount = await page.evaluate<number>('document.querySelectorAll("details[data-token-help]").length')
      assert.equal(guideCount, 6)
      await page.evaluate(`(() => {
        document.querySelector('details[data-token-help="jira"]').open = true;
        document.querySelector('details[data-token-help="kerjan"]').open = true;
        document.querySelector('details[data-token-help="gitlab"]').open = true;
      })()`)
      assert.match(await page.evaluate<string>('document.querySelector(\'details[data-token-help="jira"]\').innerText'), /classic \(unscoped\)|api\.atlassian\.com/i)
      assert.match(await page.evaluate<string>('document.querySelector(\'details[data-token-help="kerjan"]\').innerText'), /administrator/i)
      assert.match(await page.evaluate<string>('document.querySelector(\'details[data-token-help="gitlab"]\').innerText'), /read_api/i)

      // Narrow drawer (340px) has no horizontal overflow.
      const overflow = await page.evaluate<boolean>(
        'document.querySelector(".drawer").scrollWidth > document.querySelector(".drawer").clientWidth + 1'
      )
      assert.equal(overflow, false, 'drawer should not overflow horizontally at 340px')

      // Changing scope with saved token and saving never calls saveSecret or deleteSecret.
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-setting="kerjanProject"]');
        inp.value = 'DEMO-NEW';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, '!document.querySelector(".drawer")')
      const secretCalls = await page.evaluate<number>(
        'window.__calls.filter(function (c) { return c.name === "delivery.saveSecret" || c.name === "delivery.deleteSecret"; }).length'
      )
      assert.equal(secretCalls, 0)
    } finally {
      await page.close()
    }
  })

  test('GitLab Test connection and Discover projects protect against accidental all on deselect and ignore stale responses', async () => {
    const scenario = `
window.__resolveSlowDiscover = null;
window.__handlers['delivery.testGitLab'] = async function () {
  return { ok: true, username: 'synth-reader', message: 'Connected to GitLab as synth-reader (read-only check).' };
};
window.__handlers['delivery.discoverGitLabProjects'] = function (input) {
  if (input && input.gitlabProjects === 'stale-trigger') {
    return new Promise(function (resolve) {
      window.__resolveSlowDiscover = function () {
        resolve({ ok: true, source: 'scope', projects: [{ id: 99, pathWithNamespace: 'stale/project', name: 'project' }], truncated: false, message: 'Stale.' });
      };
    });
  }
  return Promise.resolve({
    ok: true,
    source: 'membership',
    projects: [
      { id: 1, pathWithNamespace: 'team/api', name: 'api' },
      { id: 2, pathWithNamespace: 'team/web', name: 'web' }
    ],
    truncated: false,
    message: 'Found 2 membership project(s).'
  });
};
`
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/original'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: true, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(snap, scenario)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\'))')
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="gitlab-test"]\'))')

      await click(page, '[data-action="gitlab-test"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-gitlab-test-status="ok"]\'))')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-gitlab-test-status="ok"]\').innerText'), /synth-reader/)

      await click(page, '[data-action="gitlab-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-gitlab-project]").length === 2')

      // Deselect all and click Apply: previous scope must be kept (never blanked accidentally).
      await click(page, '[data-action="gitlab-clear-all"]')
      await click(page, '[data-action="gitlab-apply-projects"]')
      await waitFor(page, 'document.querySelector(\'[data-gitlab-apply-status="error"]\')')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/original')

      // Selecting one project and clicking Apply updates draft cleanly.
      await page.evaluate(`(() => {
        const cb = document.querySelector('[data-gitlab-project="team/api"]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await click(page, '[data-action="gitlab-apply-projects"]')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/api')

      // Stale discovery response after URL edit is ignored.
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-setting="gitlabProjects"]');
        inp.value = 'stale-trigger';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="gitlab-discover"]')
      await waitFor(page, 'Boolean(window.__resolveSlowDiscover)')
      await page.evaluate(`(() => {
        const url = document.querySelector('[data-setting="gitlabUrl"]');
        url.value = 'https://other.example.invalid';
        url.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await page.evaluate('window.__resolveSlowDiscover()')
      await sleep(100)
      assert.equal(await page.evaluate<boolean>('document.body.innerText.includes("stale/project")'), false)
    } finally {
      await page.close()
    }
  })

  test('Save token distinguishes from Save settings, preserves drafts, labels stale saved-settings errors after refresh, and keeps real failures visible', async () => {
    const scenario = `
window.__failNextSecret = false;
window.__handlers['delivery.saveSecret'] = async function (input) {
  if (window.__failNextSecret) {
    window.__failNextSecret = false;
    return { ok: false, code: 'secrets_unavailable', message: 'OS keyring unavailable for test.' };
  }
  const configured = Object.assign({}, window.__snapshot.secretStatus.configured, { [input.provider]: true });
  window.__snapshot = Object.assign({}, window.__snapshot, {
    secretStatus: { protection: 'os-keyring', configured: configured }
  });
  return {
    ok: true,
    message: 'Token saved in Orca secrets.',
    secretStatus: window.__snapshot.secretStatus
  };
};
window.__handlers['delivery.updateSettings'] = async function (patch) {
  const nextSettings = Object.assign({}, window.__snapshot.settings, patch);
  const nextProviders = Object.assign({}, window.__snapshot.providers);
  if (nextSettings.jenkinsEnabled && nextSettings.jenkinsJobs) {
    nextProviders.jenkins = Object.assign({}, nextProviders.jenkins, { state: 'ready', lastError: null });
  }
  if (nextSettings.gitlabEnabled) {
    nextProviders.gitlab = Object.assign({}, nextProviders.gitlab, { state: 'ready', lastError: null });
  }
  window.__snapshot = Object.assign({}, window.__snapshot, { settings: nextSettings, providers: nextProviders });
  return { ok: true, message: 'Settings saved.', snapshot: window.__snapshot };
};
`
    const baseSnap = makeSnapshot()
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: '',
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: ''
      },
      providers: {
        ...baseSnap.providers,
        gitlab: {
          ...baseSnap.providers.gitlab,
          state: 'unconfigured',
          lastError: 'GitLab project scope is not set.'
        },
        jenkins: {
          ...baseSnap.providers.jenkins,
          state: 'unconfigured',
          lastError: 'Jenkins job scope is not set.'
        }
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(snap, scenario)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\'))')

      // Button says Save token (distinct from Save settings).
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').innerText.trim()'),
        'Save token'
      )
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-secret"][data-provider="jenkins"]\').innerText.trim()'),
        'Save token'
      )
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-settings"]\').innerText.trim()'),
        'Save settings'
      )

      // Fill GitLab scope & Jenkins job scope drafts and save GitLab token.
      await page.evaluate(`(() => {
        const gl = document.querySelector('[data-setting="gitlabProjects"]');
        gl.value = 'team/api-project';
        gl.dispatchEvent(new Event('input', { bubbles: true }));
        const glTok = document.querySelector('[data-secret-input="gitlab"]');
        glTok.value = 'gl-synth-ux-tok';
        glTok.dispatchEvent(new Event('input', { bubbles: true }));
        const jk = document.querySelector('[data-setting="jenkinsJobs"]');
        jk.value = 'team/api-service';
        jk.dispatchEvent(new Event('input', { bubbles: true }));
        const jkTok = document.querySelector('[data-secret-input="jenkins"]');
        jkTok.value = 'jk-synth-ux-tok';
        jkTok.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)

      await click(page, '[data-action="save-secret"][data-provider="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-feedback="gitlab"]\'))')

      // Never auto-saves settings; draft preserved; button flips to Replace token.
      const updateCallsAfterToken = await page.evaluate<number>(
        'window.__calls.filter(function (c) { return c.name === "delivery.updateSettings"; }).length'
      )
      assert.equal(updateCallsAfterToken, 0)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/api-project')
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').innerText.trim()'),
        'Replace token'
      )
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-secret-feedback="gitlab"]\').innerText'),
        /Token saved\. Click Save settings to apply your changes\./
      )
      // Stale saved error is labeled as Saved settings status (not .provider-err).
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-provider-error="gitlab"]\'))'), false)
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-saved-status="gitlab"]\').innerText'),
        /Saved settings status:/
      )

      // Required-scope source (Jenkins): Save token shows same clear notice & labels stale job scope error.
      await click(page, '[data-action="save-secret"][data-provider="jenkins"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-feedback="jenkins"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="jenkinsJobs"]\').value'), 'team/api-service')
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-provider-error="jenkins"]\'))'), false)
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-saved-status="jenkins"]\').innerText'),
        /Saved settings status:.*Jenkins job scope is not set/
      )

      // Incoming delivery.changed refresh keeps drafts intact and keeps stale errors labeled as saved-settings status.
      await emitSnapshot(page, makeSnapshot({
        ...snap,
        revision: 2,
        secretStatus: {
          protection: 'os-keyring',
          configured: { kerjan: false, gitlab: true, jenkins: true, jira: false, linear: false, github: false }
        }
      }))
      await sleep(80)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/api-project')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="jenkinsJobs"]\').value'), 'team/api-service')
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-provider-error="jenkins"]\'))'), false)
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-saved-status="jenkins"]\').innerText'),
        /Saved settings status:/
      )

      // Real token save failure is NEVER hidden.
      await page.evaluate(`(() => {
        window.__failNextSecret = true;
        const inp = document.querySelector('[data-secret-input="jira"]');
        inp.value = 'jira-synth-fail';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-secret"][data-provider="jira"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-feedback="jira"].provider-err\'))')
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-secret-feedback="jira"]\').innerText'),
        /OS keyring unavailable/
      )

      // Click Save settings, reopen Settings: saved scopes appear cleanly with Token saved & Replace token.
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, '!document.querySelector(".drawer")')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-setting="gitlabProjects"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/api-project')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="jenkinsJobs"]\').value'), 'team/api-service')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-token-status="gitlab"]\').innerText'), /Token saved/i)
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').innerText.trim()'),
        'Replace token'
      )
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="save-secret"][data-provider="jenkins"]\').innerText.trim()'),
        'Replace token'
      )
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-saved-status="jenkins"]\'))'), false)
    } finally {
      await page.close()
    }
  })

  test('changing GitLab URL clears stale Test/Discover DOM immediately without losing focus, and delete token while dirty shows Token removed', async () => {
    const scenario = `
window.__handlers['delivery.testGitLab'] = async function () {
  return { ok: true, username: 'synth-reader', message: 'Connected to GitLab as synth-reader (read-only check).' };
};
window.__handlers['delivery.discoverGitLabProjects'] = async function () {
  return {
    ok: true,
    source: 'membership',
    projects: [{ id: 1, pathWithNamespace: 'team/api', name: 'api' }],
    truncated: false,
    message: 'Found 1 membership project(s).'
  };
};
window.__handlers['delivery.deleteSecret'] = async function (input) {
  const configured = Object.assign({}, window.__snapshot.secretStatus.configured, { [input.provider]: false });
  window.__snapshot = Object.assign({}, window.__snapshot, {
    secretStatus: { protection: 'os-keyring', configured: configured }
  });
  return {
    ok: true,
    message: 'The ' + input.provider + ' token was removed from Orca secrets.',
    secretStatus: window.__snapshot.secretStatus
  };
};
`
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/api'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: true, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(snap, scenario)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\'))')
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="gitlab-test"]\'))')
      await click(page, '[data-action="gitlab-test"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-gitlab-test-status="ok"]\'))')
      await click(page, '[data-action="gitlab-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-gitlab-project]").length === 1')

      // Focus GitLab URL input and edit it: stale test/discover DOM clears immediately and input keeps focus.
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-setting="gitlabUrl"]');
        inp.focus();
        inp.value = 'https://other.example.invalid';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-gitlab-test-status]\'))'), false)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-gitlab-discovery]\'))'), false)
      assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-setting")'), 'gitlabUrl')

      // Delete token while draft is dirty: MUST show removed message, never "Token saved".
      await click(page, '[data-action="delete-secret"][data-provider="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-feedback="gitlab"]\'))')
      const fbText = await page.evaluate<string>('document.querySelector(\'[data-secret-feedback="gitlab"]\').innerText')
      assert.match(fbText, /removed/i)
      assert.equal(/Token saved/i.test(fbText), false)
    } finally {
      await page.close()
    }
  })

  test('renders all six generic SVG icons consistently across Inbox, filters, Settings, and footer at 320/412/820 px in dark and light themes', async () => {
    const now = 1_700_000_000_000
    const ev = (id: string, provider: 'kerjan' | 'gitlab' | 'jenkins' | 'jira' | 'linear' | 'github', key: string) => ({
      id,
      provider,
      ticketKey: key,
      kind: 'comment' as const,
      title: `Activity ${provider}`,
      author: 'Sarah',
      subtitle: `${provider} · synthetic`,
      body: `Sample ${provider}`,
      repo: 'example/synthetic-service',
      timestamp: now,
      unread: true,
      correlation: { status: 'cocok' as const, reason: 'Matched by key.', matchedBy: ['key' as const] }
    })
    const snap = makeSnapshot({
      events: [
        ev('e1', 'kerjan', 'DEMO-1'),
        ev('e2', 'gitlab', 'DEMO-2'),
        ev('e3', 'jenkins', 'DEMO-3'),
        ev('e4', 'jira', 'JIRA:SYN-1'),
        ev('e5', 'linear', 'LINEAR:ENG-1'),
        ev('e6', 'github', 'GH:example/synthetic-service#1')
      ],
      unreadCount: 6
    })
    const page = await openPage(snap)
    try {
      await click(page, '[data-action="tab"][data-tab="activity"]')
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`(() => {
          document.documentElement.classList.remove('dark', 'light');
          document.documentElement.classList.add('${theme}');
        })()`)
        for (const width of [320, 412, 820]) {
          await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
          await sleep(30)
          const check = await page.evaluate<{
            overflow: boolean
            inboxMarks: string[]
            footerItems: number
            footerDots: number
            footerSvgs: number
            hasBrandLogo: boolean
          }>(`(() => {
            const app = document.getElementById('app');
            const inboxMarks = Array.from(document.querySelectorAll('#items [data-provider-mark]')).map(el => el.getAttribute('data-provider-mark'));
            return {
              overflow: app.scrollWidth > app.clientWidth + 1,
              inboxMarks,
              footerItems: document.querySelectorAll('.foot [data-footer-provider]').length,
              footerDots: document.querySelectorAll('.foot .dot').length,
              footerSvgs: document.querySelectorAll('.foot .prov-mini svg').length,
              hasBrandLogo: app.innerHTML.includes('#fc6d26')
            };
          })()`)
          assert.equal(check.overflow, false, `overflow at ${width}px ${theme}`)
          assert.deepEqual(check.inboxMarks.sort(), ['github', 'gitlab', 'jenkins', 'jira', 'kerjan', 'linear'])
          assert.equal(check.footerItems, 6)
          assert.equal(check.footerDots, 6)
          assert.equal(check.footerSvgs, 6)
          assert.equal(check.hasBrandLogo, false)
        }
      }

      // Filter drawer and Settings drawer show all six generic provider icons with accessible labels.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 900, deviceScaleFactor: 1, mobile: false })
      await click(page, '[data-action="open-filters"]')
      await waitFor(page, 'document.querySelectorAll("#layer [data-provider-mark]").length === 6')
      await click(page, '[data-action="close-layer"]')

      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'document.querySelectorAll("#layer .provider-card [data-provider-mark]").length === 6')
      const expectedColors = {
        dark: {
          kerjan: { bg: 'rgb(48, 42, 82)', fg: 'rgb(203, 184, 255)' },
          gitlab: { bg: 'rgb(66, 43, 31)', fg: 'rgb(255, 176, 120)' },
          jenkins: { bg: 'rgb(31, 52, 71)', fg: 'rgb(133, 203, 255)' },
          jira: { bg: 'rgb(27, 54, 58)', fg: 'rgb(108, 227, 227)' },
          linear: { bg: 'rgb(41, 48, 82)', fg: 'rgb(179, 194, 255)' },
          github: { bg: 'rgb(31, 56, 43)', fg: 'rgb(124, 227, 171)' }
        },
        light: {
          kerjan: { bg: 'rgb(238, 234, 255)', fg: 'rgb(86, 58, 176)' },
          gitlab: { bg: 'rgb(255, 240, 229)', fg: 'rgb(184, 69, 15)' },
          jenkins: { bg: 'rgb(229, 243, 255)', fg: 'rgb(14, 90, 158)' },
          jira: { bg: 'rgb(226, 247, 247)', fg: 'rgb(10, 104, 110)' },
          linear: { bg: 'rgb(232, 236, 255)', fg: 'rgb(52, 68, 176)' },
          github: { bg: 'rgb(229, 247, 237)', fg: 'rgb(20, 107, 63)' }
        }
      } as const
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`(() => {
          document.documentElement.classList.remove('dark', 'light');
          document.documentElement.classList.add('${theme}');
        })()`)
        const computed = await page.evaluate<Record<string, { bg: string; fg: string }>>(`(() => {
          const out = {};
          for (const el of document.querySelectorAll('#layer .provider-card [data-provider-mark]')) {
            const p = el.getAttribute('data-provider-mark');
            const cs = getComputedStyle(el);
            out[p] = { bg: cs.backgroundColor, fg: cs.color };
          }
          return out;
        })()`)
        const uniqueFg = new Set(Object.values(computed).map((c) => c.fg))
        const uniqueBg = new Set(Object.values(computed).map((c) => c.bg))
        assert.equal(uniqueFg.size, 6, `all six icon foregrounds must be distinct in ${theme}`)
        assert.equal(uniqueBg.size, 6, `all six icon backgrounds must be distinct in ${theme}`)
        for (const p of ['kerjan', 'gitlab', 'jenkins', 'jira', 'linear', 'github'] as const) {
          assert.deepEqual(computed[p], expectedColors[theme][p], `${p} computed color in ${theme}`)
        }
      }
      const settingOverflow = await page.evaluate<boolean>(
        'document.querySelector(".drawer").scrollWidth > document.querySelector(".drawer").clientWidth + 1'
      )
      assert.equal(settingOverflow, false)
    } finally {
      await page.close()
    }
  })

  test('GitHub Settings supports independent feature toggles, Test connection, Discover repositories, deselect guard, and feature PAT docs', async () => {
    const scenario = `
window.__handlers['delivery.testGitHub'] = async function () {
  return { ok: true, username: 'synth-gh', message: 'Connected to GitHub as synth-gh (read-only check).' };
};
window.__handlers['delivery.discoverGitHubRepos'] = async function () {
  return {
    ok: true,
    source: 'user_repos',
    repos: [
      { id: 1, fullName: 'example/one', name: 'one', private: true },
      { id: 2, fullName: 'example/two', name: 'two', private: false }
    ],
    truncated: false,
    message: 'Found 2 repository(ies) accessible to this token.'
  };
};
`
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        githubEnabled: true,
        githubRepos: 'example/original',
        githubIssuesEnabled: true,
        githubPullsEnabled: false,
        githubActionsEnabled: false
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: false, jenkins: false, jira: false, linear: false, github: true }
      }
    })
    const page = await openPage(snap, scenario)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-section"][data-section="github"]\'))')
      await click(page, '[data-action="toggle-section"][data-section="github"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="github-test"]\'))')

      // Independent defaults: Issues on, PRs off, Actions off.
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-setting="githubIssuesEnabled"]\').checked'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-setting="githubPullsEnabled"]\').checked'), false)
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-setting="githubActionsEnabled"]\').checked'), false)

      // Open GitHub token guide and verify feature permissions & docs links.
      await page.evaluate('document.querySelector(\'details[data-token-help="github"]\').open = true;')
      const guide = await page.evaluate<string>('document.querySelector(\'details[data-token-help="github"]\').innerText')
      for (const word of ['Metadata', 'Issues', 'Pull requests', 'Actions']) {
        assert.ok(guide.includes(word), `missing ${word} in GitHub token guide`)
      }

      await click(page, '[data-action="github-test"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-github-test-status="ok"]\'))')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-github-test-status="ok"]\').innerText'), /synth-gh/)

      await click(page, '[data-action="github-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-github-repo]").length === 2')

      // Deselect all + Apply keeps previous scope (no accidental switch to all repos).
      await click(page, '[data-action="github-clear-all"]')
      await click(page, '[data-action="github-apply-repos"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-github-apply-status="error"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="githubRepos"]\').value'), 'example/original')

      // Select one repo + Apply updates draft cleanly.
      await page.evaluate(`(() => {
        const cb = document.querySelector('[data-github-repo="example/one"]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await click(page, '[data-action="github-apply-repos"]')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="githubRepos"]\').value'), 'example/one')

      // Changing repo scope clears stale discovery DOM without losing focus.
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-setting="githubRepos"]');
        inp.focus();
        inp.value = 'example/changed';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-github-discovery]\'))'), false)
      assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-setting")'), 'githubRepos')
    } finally {
      await page.close()
    }
  })

  test('Settings per-source Check polls only target source, preserves drafts/focus/scroll, blocks dirty target only, and header uses Check all', async () => {
    const scenario = `
window.__resolveKerjanCheck = null;
window.__pollProviderCalls = [];
window.__handlers['delivery.pollProvider'] = function (input) {
  window.__pollProviderCalls.push(input.provider);
  if (input.provider === 'kerjan') {
    return new Promise(function (resolve) {
      window.__resolveKerjanCheck = function () {
        const nextProviders = Object.assign({}, window.__snapshot.providers, {
          kerjan: Object.assign({}, window.__snapshot.providers.kerjan, { state: 'ok', lastError: null, itemCount: 2 })
        });
        window.__snapshot = Object.assign({}, window.__snapshot, { providers: nextProviders });
        resolve({ ok: true, message: 'Checked Kerjan (2 item(s)).', snapshot: window.__snapshot });
      };
    });
  }
  return Promise.resolve({ ok: false, code: 'failed', message: 'GitLab HTTP 500.', snapshot: window.__snapshot });
};
window.__handlers['delivery.pollNow'] = async function () {
  return window.__snapshot;
};
window.__handlers['delivery.toggleFollow'] = async function (input) {
  const tickets = window.__snapshot.tickets.map(function (t) {
    return t.key === input.ticketKey ? Object.assign({}, t, { follow: !t.follow }) : t;
  });
  window.__snapshot = Object.assign({}, window.__snapshot, { tickets: tickets });
  return window.__snapshot;
};
`
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/api'
      }
    })
    const page = await openPage(snap, scenario)
    try {
      // Header uses Check all (English) and follow toast is English.
      assert.equal(await page.evaluate<string>('document.querySelector(\'header [data-action="poll-now"]\').getAttribute("aria-label")'), 'Check all')
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      await click(page, '#items .item')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-follow"]\'))')
      await click(page, '[data-action="toggle-follow"]')
      await waitFor(page, 'document.getElementById("toast").innerText.length > 0')
      const followToast = await page.evaluate<string>('document.getElementById("toast").innerText')
      assert.match(followToast, /Following|Stopped following/)
      assert.equal(/Mengikuti|Berhenti/i.test(followToast), false)

      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'document.querySelectorAll(\'[data-action="check-provider"]\').length === 6')

      // Global Check now button removed from Settings.
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'#layer [data-action="poll-now"]\'))'), false)

      // Accessible Check <Provider> buttons exist for all 6 sources without narrow overflow.
      for (const label of ['Check Kerjan', 'Check GitLab', 'Check Jenkins', 'Check Jira', 'Check Linear', 'Check GitHub']) {
        assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('#layer [aria-label="${label}"]'))`), true, `missing ${label}`)
      }
      assert.equal(
        await page.evaluate<boolean>('document.querySelector(".drawer").scrollWidth > document.querySelector(".drawer").clientWidth + 1'),
        false
      )

      // Dirty GitLab draft blocks Check GitLab only — does NOT block Check Kerjan, and preserves GitLab draft!
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-setting="gitlabProjects"]');
        inp.value = 'team/unsaved';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="check-provider"][data-provider="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-provider-check-feedback="gitlab"]\'))')
      assert.match(
        await page.evaluate<string>('document.querySelector(\'[data-provider-check-feedback="gitlab"]\').innerText'),
        /Save settings before checking/i
      )
      assert.equal(await page.evaluate<number>('window.__pollProviderCalls.length'), 0)

      // Check Kerjan shows Checking…, marks aria-disabled against double-click, keeps keyboard focus on the SAME button node during and after, keeps GitLab draft, and updates status.
      await page.evaluate(`(() => {
        const btn = document.querySelector('[data-action="check-provider"][data-provider="kerjan"]');
        btn.focus();
        window.__kerjanCheckBtn = btn;
      })()`)
      await click(page, '[data-action="check-provider"][data-provider="kerjan"]')
      await waitFor(page, 'Boolean(window.__resolveKerjanCheck)')
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="check-provider"][data-provider="kerjan"]\').innerText.trim()'),
        'Checking…'
      )
      assert.equal(
        await page.evaluate<string>('document.querySelector(\'[data-action="check-provider"][data-provider="kerjan"]\').getAttribute("aria-disabled")'),
        'true'
      )
      assert.equal(
        await page.evaluate<boolean>('document.activeElement === window.__kerjanCheckBtn'),
        true,
        'keyboard focus must stay on the same Check button while checking'
      )
      await page.evaluate('window.__resolveKerjanCheck()')
      await waitFor(page, 'document.querySelector(\'[data-provider-check-feedback="kerjan"]\').innerText.includes("Checked Kerjan")')
      assert.equal(
        await page.evaluate<boolean>('document.activeElement === window.__kerjanCheckBtn'),
        true,
        'keyboard focus must remain on the same Check button after checking'
      )
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/unsaved')
      assert.deepEqual(await page.evaluate<string[]>('window.__pollProviderCalls'), ['kerjan'])

      // Header Check all still triggers global delivery.pollNow.
      await click(page, '[data-action="close-layer"]')
      await click(page, 'header [data-action="poll-now"]')
      await waitFor(page, 'window.__calls.some(function (c) { return c.name === "delivery.pollNow"; })')
    } finally {
      await page.close()
    }
  })

  test('renders GitHub PR and GitHub Actions labels and links in ticket timeline and compose prompt', async () => {
    const now = Date.now()
    const prUrl = 'https://github.com/example/app/pull/24'
    const runUrl = 'https://github.com/example/app/actions/runs/55'
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, jiraEnabled: true, githubEnabled: true },
      tickets: [
        {
          key: 'JIRA:SYN-1',
          title: 'Add streaming CSV validation',
          state: 'In review',
          tone: 'blue',
          repo: 'example/app',
          url: 'https://example.atlassian.net/browse/SYN-1',
          follow: false,
          mr: {
            provider: 'github',
            iid: 24,
            repo: 'example/app',
            targetBranch: 'main',
            reviewLabel: 'Approved',
            reviewTone: 'green',
            sha: 'aaa11112222',
            url: prUrl
          },
          build: {
            provider: 'github',
            number: 55,
            jobName: 'example/app',
            branch: 'main',
            resultLabel: 'Failed',
            resultTone: 'red',
            sha: 'aaa11112222',
            url: runUrl
          },
          correlation: { status: 'cocok', reason: 'Linked through key and SHA.', matchedBy: ['key', 'sha'] },
          updatedAt: now - 60_000
        }
      ],
      events: [
        {
          id: 'gh-pr-24',
          provider: 'github',
          ticketKey: 'JIRA:SYN-1',
          kind: 'mr',
          title: 'PR #24 · Approved',
          author: 'sample-dev',
          subtitle: 'example/app → main',
          body: 'SYN-1 PR body',
          url: prUrl,
          repo: 'example/app',
          branch: 'main',
          sha: 'aaa11112222',
          mrIid: 24,
          stateLabel: 'Approved',
          stateTone: 'green',
          timestamp: now - 60_000,
          unread: true,
          correlation: { status: 'cocok', reason: 'Linked through key.', matchedBy: ['key'] }
        }
      ]
    })

    const page = await openPage(snap, `
window.__handlers['delivery.markRead'] = async function () { return window.__snapshot; };
window.__handlers['delivery.listDestinations'] = async function () { return ${JSON.stringify(DESTINATIONS)}; };
window.__handlers['delivery.listBotChats'] = async function () {
  return {
    ok: true,
    canCreateNew: false,
    chats: [
      { id: 'chat-home', title: 'Home Chat', lastActivityAt: 100, home: true, closed: false }
    ]
  };
};
`)
    try {
      await click(page, '.item')
      await waitFor(page, 'Boolean(document.querySelector(".track"))')
      const trackText = await page.evaluate<string>('document.querySelector(".track").innerText')
      assert.match(trackText, /GitHub PR · #24/)
      assert.match(trackText, /GitHub Actions · #55/)
      assert.equal(/GitLab|Jenkins/.test(trackText), false)
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('.track [data-url="${prUrl}"]'))`), true)
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('.track [data-url="${runUrl}"]'))`), true)

      await openComposeReady(page)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-draft-check="includeMr"]\'))')
      const checksText = await page.evaluate<string>('document.querySelector(".checks").innerText')
      assert.match(checksText, /PR #24/)
      assert.match(checksText, /Run #55/)
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'document.querySelectorAll("#composeChat option").length >= 3')
      await selectValue(page, 'composeChat', '__home__')
      await click(page, '[data-action="tab"][data-tab="activity"]')
      await waitFor(page, '!document.querySelector(\'[data-action="compose-preview"]\').disabled')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.getElementById("previewMsg"))')
      const prompt = await page.evaluate<string>('document.getElementById("previewMsg").value')
      assert.match(prompt, new RegExp(`GitHub PR #24 · Approved \\(aaa1111\\) · ${prUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      assert.match(prompt, new RegExp(`GitHub Actions #55 · Failed \\(aaa1111\\) · ${runUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    } finally {
      await page.close()
    }
  })

  test('Settings shows Report an issue and Contribute on GitHub links via openExternal, Beta badges only on Jira and Linear, and no overflow at 320/340 px', async () => {
    const page = await openPage(makeSnapshot(), `
window.__openedUrls = [];
window.orca.shell.openExternal = async function (url) {
  window.__openedUrls.push(url);
  return { opened: true };
};
`)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-settings-links="true"]\'))')

      // Exactly Jira and Linear carry Beta badges.
      const betaProviders = await page.evaluate<string[]>(
        'Array.from(document.querySelectorAll("[data-beta-badge]")).map(function (el) { return el.getAttribute("data-beta-badge"); })'
      )
      assert.deepEqual(betaProviders.sort(), ['jira', 'linear'])
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-beta-badge="jira"]\').innerText.trim()'), 'Beta')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-beta-badge="linear"]\').innerText.trim()'), 'Beta')

      // Both bottom links exist outside provider cards, with exact URLs and openExternal wiring.
      const links = await page.evaluate<Array<{ text: string; url: string; insideCard: boolean }>>(
        `Array.from(document.querySelectorAll('[data-settings-links="true"] button[data-action="open-external"]')).map(function (b) {
          return { text: b.innerText.trim(), url: b.getAttribute('data-url'), insideCard: Boolean(b.closest('.provider-card')) };
        })`
      )
      assert.deepEqual(links, [
        { text: 'Report an issue', url: 'https://github.com/oddieradhie/orca-delivery-desk/issues', insideCard: false },
        { text: 'Contribute on GitHub', url: 'https://github.com/oddieradhie/orca-delivery-desk', insideCard: false }
      ])

      await click(page, '[data-settings-links="true"] [data-url="https://github.com/oddieradhie/orca-delivery-desk/issues"]')
      await click(page, '[data-settings-links="true"] [data-url="https://github.com/oddieradhie/orca-delivery-desk"]')
      await waitFor(page, 'window.__openedUrls.length === 2')
      assert.deepEqual(await page.evaluate<string[]>('window.__openedUrls'), [
        'https://github.com/oddieradhie/orca-delivery-desk/issues',
        'https://github.com/oddieradhie/orca-delivery-desk'
      ])

      // Zero horizontal overflow at both 320 px and 340 px.
      for (const width of [320, 340]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
        const overflow = await page.evaluate<boolean>(
          'document.querySelector(".drawer").scrollWidth > document.querySelector(".drawer").clientWidth + 1'
        )
        assert.equal(overflow, false, `Settings drawer must not overflow at ${width}px`)
      }
    } finally {
      await page.close()
    }
  })

  test('rejected Save settings and Save token show visible errors, keep draft and typed token, redact token, and recover keyring without restart', async () => {
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/original'
      },
      secretStatus: {
        protection: 'unavailable',
        configured: { kerjan: false, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(
      snap,
      `
      window.__unhandled = [];
      window.addEventListener('unhandledrejection', function (e) { window.__unhandled.push(String(e.reason)); });
      window.__prot = 'unavailable';
      window.__handlers['delivery.getState'] = async function () {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.secretStatus.protection = window.__prot;
        return copy;
      };
      window.__handlers['delivery.updateSettings'] = async function () {
        throw new Error('delivery.updateSettings answered with a non-JSON value');
      };
      window.__handlers['delivery.saveSecret'] = async function (input) {
        throw new Error('Rejected secret ' + input.token);
      };
      `
    )
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-settings"]\'))')
      // Initially Save token disabled when keyring unavailable.
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\'))')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled'), true)
      await click(page, '[data-action="close-layer"]')

      // Keyring recovers -> reopening Settings re-fetches getState and enables Save token without restart!
      await page.evaluate('window.__prot = "os-keyring"')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled === false')

      // Edit draft scope + type token -> rejected Save settings keeps both and displays banner error.
      await page.evaluate(`(() => {
        const scope = document.querySelector('[data-setting="gitlabProjects"]');
        scope.value = 'team/draft-kept';
        scope.dispatchEvent(new Event('input', { bubbles: true }));
        const tok = document.querySelector('[data-secret-input="gitlab"]');
        tok.value = 'glpat-SECRET-XYZ-999';
        tok.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-settings-error="true"]\'))')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-settings-error="true"]\').textContent'), /non-JSON value/)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/draft-kept')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').value'), 'glpat-SECRET-XYZ-999')

      // Rejected Save token keeps typed token and redacts it from visible error text!
      await click(page, '[data-action="save-secret"][data-provider="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-feedback="gitlab"]\'))')
      const errTxt = await page.evaluate<string>('document.querySelector(\'[data-secret-feedback="gitlab"]\').textContent')
      assert.equal(errTxt.includes('glpat-SECRET-XYZ-999'), false, 'typed token must NEVER appear in error message')
      assert.equal(errTxt.includes('[redacted]'), true)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').value'), 'glpat-SECRET-XYZ-999')
      assert.equal(await page.evaluate<number>('window.__unhandled.length'), 0, 'zero unhandled rejections')
    } finally {
      await page.close()
    }
  })

  test('Settings drawer never slides/shakes on project/repo ticks, toggle, or Check; Apply feedback is visible without scrolling at 412x800, 412x500, and 1280x800', async () => {
    const projects = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      pathWithNamespace: `team/service-${i + 1}`,
      name: `service-${i + 1}`
    }))
    const repos = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      fullName: `example/repo-${i + 1}`,
      private: false
    }))
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/original',
        githubEnabled: true,
        githubRepos: 'example/original'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: true, jenkins: false, jira: false, linear: false, github: true }
      }
    })
    const page = await openPage(
      snap,
      `
      window.__projects = ${JSON.stringify(projects)};
      window.__repos = ${JSON.stringify(repos)};
      window.__handlers['delivery.discoverGitLabProjects'] = async function () {
        return { ok: true, source: 'membership', projects: window.__projects, truncated: false, fromCache: false, message: 'Found 40 membership project(s).' };
      };
      window.__handlers['delivery.discoverGitHubRepos'] = async function () {
        return { ok: true, source: 'user', repos: window.__repos, truncated: false, fromCache: false, message: 'Found 40 repository(ies).' };
      };
      window.__handlers['delivery.pollProvider'] = async function () {
        return { ok: true, code: 'ok', message: 'Checked GitLab.', snapshot: window.__snapshot };
      };
      `
    )
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-settings"]\'))')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="settings-expand-all"]\'))')
      await click(page, '[data-action="settings-expand-all"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="gitlab-discover"]\'))')

      // Mark the exact drawer DOM node and discover 40 projects.
      await page.evaluate('window.__drawerRef = document.querySelector(".drawer");')
      await click(page, '[data-action="gitlab-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-gitlab-project]").length === 40')

      // Scroll outer drawer and inner list, then tick multiple projects:
      // same .drawer node, no drawer-enter animation, scrollTop unchanged, focus stays on checkbox, button label updates!
      await page.evaluate(`(() => {
        const dr = document.querySelector('.drawer');
        const list = document.querySelector('[data-gitlab-discovery] .gitlab-project-list');
        list.scrollTop = 240;
        dr.scrollTop = 420;
        window.__outerBefore = dr.scrollTop;
        window.__innerBefore = list.scrollTop;
      })()`)
      for (const idx of [10, 11, 12]) {
        await page.evaluate(`(() => {
          const cb = document.querySelector('[data-gitlab-project="team/service-${idx}"]');
          cb.focus({ preventScroll: true });
          window.__outerBefore = document.querySelector('.drawer').scrollTop;
          window.__innerBefore = document.querySelector('[data-gitlab-discovery] .gitlab-project-list').scrollTop;
          cb.checked = true;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        })()`)
        assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerRef'), true, 'drawer node must NOT be replaced')
        assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer").classList.contains("drawer-enter")'), false, 'drawer must NOT replay slide animation')
        assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-gitlab-project")'), `team/service-${idx}`, 'focus stays on ticked checkbox')
        assert.equal(await page.evaluate<boolean>('Math.abs(document.querySelector(".drawer").scrollTop - window.__outerBefore) <= 1'), true, 'outer scrollTop unchanged')
        assert.equal(await page.evaluate<boolean>('Math.abs(document.querySelector("[data-gitlab-discovery] .gitlab-project-list").scrollTop - window.__innerBefore) <= 1'), true, 'inner list scrollTop unchanged')
      }
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="gitlab-apply-projects"]\').textContent'), 'Apply 3 selected')

      // Toggle a source on/off and run Check -> same .drawer node, no slide animation, scrollTop preserved!
      await page.evaluate(`(() => {
        const chk = document.querySelector('[data-setting="kerjanEnabled"]');
        chk.focus();
        chk.checked = true;
        chk.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerRef'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer").classList.contains("drawer-enter")'), false)

      await click(page, '[data-action="check-provider"][data-provider="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-provider-check-feedback="gitlab"]\'))')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerRef'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer").classList.contains("drawer-enter")'), false)

      // Check Apply visibility without scrolling at all 3 required sizes: 412x800, 412x500, 1280x800!
      for (const [w, h] of [[412, 800], [412, 500], [1280, 800]]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
        await page.evaluate(`(() => {
          const btn = document.querySelector('[data-action="gitlab-apply-projects"]');
          btn.scrollIntoView({ block: 'center' });
        })()`)
        await click(page, '[data-action="gitlab-apply-projects"]')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-gitlab-apply-status="ok"]\'))')
        const visible = await page.evaluate<boolean>(`(() => {
          const msg = document.querySelector('[data-gitlab-apply-status="ok"]');
          const dr = document.querySelector('.drawer');
          const footer = dr.querySelector('.drawer-footer');
          const mr = msg.getBoundingClientRect();
          const topBound = dr.querySelector('.top').getBoundingClientRect().bottom;
          const bottomBound = footer ? footer.getBoundingClientRect().top : window.innerHeight;
          return mr.height > 0 && mr.top >= topBound - 2 && mr.bottom <= bottomBound + 2;
        })()`)
        assert.equal(visible, true, `Apply confirmation must be visible without scrolling at ${w}x${h}`)
      }

      // GitHub discovery tick keeps same .drawer node and updates Apply button count label.
      await click(page, '[data-action="github-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-github-repo]").length === 40')
      await page.evaluate(`(() => {
        const cb = document.querySelector('[data-github-repo="example/repo-5"]');
        cb.focus();
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerRef'), true)
      assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-github-repo")'), 'example/repo-5')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="github-apply-repos"]\').textContent'), 'Apply 1 selected')
    } finally {
      await page.close()
    }
  })

  test('Check refreshes Settings drawer in place when keyring protection flips in either direction, preserving draft, typed token, scroll, and focus', async () => {
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/original'
      },
      secretStatus: {
        protection: 'unavailable',
        configured: { kerjan: false, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(
      snap,
      `
      window.__prot = 'unavailable';
      window.__handlers['delivery.getState'] = async function () {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.secretStatus.protection = window.__prot;
        return copy;
      };
      window.__handlers['delivery.pollProvider'] = async function () {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.secretStatus.protection = window.__prot;
        return { ok: true, code: 'ok', message: 'Checked.', snapshot: copy };
      };
      `
    )
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-settings"]\'))')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\'))')
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\'))')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled'), true)

      // Type a draft scope and token while unavailable, scroll down, then flip protection to os-keyring and run Check.
      await page.evaluate(`(() => {
        window.__drawerNode = document.querySelector('.drawer');
        const tok = document.querySelector('[data-secret-input="gitlab"]');
        tok.value = 'glpat-keep-me';
        tok.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.drawer').scrollTop = 260;
        window.__scrollBefore = document.querySelector('.drawer').scrollTop;
        window.__prot = 'os-keyring';
      })()`)
      await click(page, '[data-action="check-provider"][data-provider="kerjan"]')
      await waitFor(page, 'document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled === false')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerNode'), true)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').value'), 'glpat-keep-me')
      assert.equal(await page.evaluate<boolean>('Math.abs(document.querySelector(".drawer").scrollTop - window.__scrollBefore) <= 1'), true)

      // Flip back to unavailable and run Check again -> Save token disables immediately in place!
      await page.evaluate('window.__prot = "unavailable"')
      await click(page, '[data-action="check-provider"][data-provider="kerjan"]')
      await waitFor(page, 'document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled === true')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".drawer") === window.__drawerNode'), true)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').value'), 'glpat-keep-me')
    } finally {
      await page.close()
    }
  })

  test('when focused Save token button becomes disabled after refresh, focus moves to a stable enabled control in the same provider card', async () => {
    const snap = makeSnapshot({
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/original'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: false, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      }
    })
    const page = await openPage(
      snap,
      `
      window.__handlers['delivery.pollProvider'] = async function () {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.secretStatus.protection = 'unavailable';
        return { ok: true, code: 'ok', message: 'Checked.', snapshot: copy };
      };
      `
    )
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-settings"]\'))')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\'))')
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\'))')

      // Focus GitLab's Save token button, then trigger incoming snapshot with protection = unavailable.
      await page.evaluate(`(() => {
        const btn = document.querySelector('[data-action="save-secret"][data-provider="gitlab"]');
        btn.focus({ preventScroll: true });
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.secretStatus.protection = 'unavailable';
        window.__handlers['delivery.getState'] = async function () { return copy; };
        window.__emitPlugin('delivery.state', copy);
      })()`)
      await waitFor(page, 'document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').disabled === true')
      const inSameCard = await page.evaluate<boolean>(`(() => {
        const a = document.activeElement;
        const card = a && a.closest('[data-provider-card="gitlab"]');
        return Boolean(card && a && !a.disabled);
      })()`)
      assert.equal(inSameCard, true, 'focus must move to an enabled control inside the same provider card')
    } finally {
      await page.close()
    }
  })

  test('Inbox and Tickets lists scroll above the footer at 340-1400 px and long detail scrolls at height 500', async () => {
    const now = 1_700_000_000_000
    const longBody = Array.from({ length: 40 }, (_, i) => `Detail paragraph ${i + 1}: synthetic long line content for scrolling verification.`).join('\n\n')
    const events = Array.from({ length: 60 }, (_, i) => ({
      id: `scroll:kerjan:DEMO-${i + 1}:c1`,
      provider: 'kerjan' as const,
      ticketKey: `DEMO-${i + 1}`,
      kind: 'comment' as const,
      title: `Comment ${i + 1}`,
      author: 'Sarah',
      subtitle: `Sarah · Ticket ${i + 1}`,
      body: i === 0 ? longBody : `Synthetic event body ${i + 1}`,
      url: `https://kerjan.example.invalid/tickets/DEMO-${i + 1}`,
      repo: 'reporting-service',
      timestamp: now - i * 60_000,
      unread: i < 5,
      correlation: { status: 'cocok' as const, reason: 'Matched by key.', matchedBy: ['key' as const] }
    }))
    const tickets = Array.from({ length: 60 }, (_, i) => ({
      key: `DEMO-${i + 1}`,
      title: `Synthetic ticket ${i + 1}`,
      state: i % 3 === 0 ? 'In progress' : 'Todo',
      tone: (i % 3 === 0 ? 'blue' : 'gray') as 'blue' | 'gray',
      repo: 'reporting-service',
      url: `https://kerjan.example.invalid/tickets/DEMO-${i + 1}`,
      follow: false,
      correlation: { status: 'cocok' as const, reason: 'Matched by key.', matchedBy: ['key' as const] },
      updatedAt: now - i * 60_000
    }))

    const page = await openPage(makeSnapshot({ events, tickets, unreadCount: 5 }))
    try {
      await waitFor(page, 'document.querySelectorAll(".list .item").length === 60')
      for (const width of [340, 600, 700, 1000, 1400]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
        for (const tabId of ['inbox', 'activity'] as const) {
          await page.evaluate(`(() => {
            const btn = document.querySelector('[data-action="tab"][data-tab="${tabId}"]');
            if (btn) btn.click();
          })()`)
          await waitFor(page, 'document.querySelectorAll(".list .item").length === 60')
          const metrics = await page.evaluate<{
            clientHeight: number
            scrollHeight: number
            scrollTop: number
            lastBottom: number
            footTop: number
          }>(`(() => {
            const list = document.querySelector('.list');
            list.scrollTop = 1000000;
            const last = list.querySelector('.item:last-child').getBoundingClientRect();
            const foot = document.querySelector('.foot').getBoundingClientRect();
            return {
              clientHeight: list.clientHeight,
              scrollHeight: list.scrollHeight,
              scrollTop: list.scrollTop,
              lastBottom: last.bottom,
              footTop: foot.top
            };
          })()`)
          const tabLabel = tabId === 'inbox' ? 'Inbox' : 'Activity'
          assert.ok(metrics.scrollHeight > metrics.clientHeight, `${tabLabel} at ${width}px must overflow (${metrics.scrollHeight} <= ${metrics.clientHeight})`)
          assert.ok(metrics.scrollTop > 0, `${tabLabel} at ${width}px must scroll (scrollTop=${metrics.scrollTop})`)
          assert.ok(metrics.lastBottom <= metrics.footTop + 1, `${tabLabel} at ${width}px last item must end above footer (${metrics.lastBottom} > ${metrics.footTop})`)
        }
      }

      // Check detail pane scrolling at short panel height (500 px).
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 500, deviceScaleFactor: 1, mobile: false })
      await page.evaluate(`(() => {
        const tab0 = document.querySelector('[data-action="tab"][data-tab="activity"]');
        if (tab0) tab0.click();
      })()`)
      await waitFor(page, 'document.querySelectorAll(".list .item").length === 60')
      await page.evaluate(`document.querySelector('.list .item').click()`)
      await waitFor(page, 'document.querySelector(".detailbody").scrollHeight > document.querySelector(".detailbody").clientHeight')
      const detailMetrics = await page.evaluate<{
        scrollHeight: number
        clientHeight: number
        scrollTop: number
        bodyBottom: number
        actionTop: number
      }>(`(() => {
        const body = document.querySelector('.detailbody');
        body.scrollTop = 1000000;
        const bodyRect = body.getBoundingClientRect();
        const actionRect = document.querySelector('.action').getBoundingClientRect();
        return {
          scrollHeight: body.scrollHeight,
          clientHeight: body.clientHeight,
          scrollTop: body.scrollTop,
          bodyBottom: bodyRect.bottom,
          actionTop: actionRect.top
        };
      })()`)
      assert.ok(detailMetrics.scrollTop > 0, 'detailbody must scroll at height 500')
      assert.ok(detailMetrics.bodyBottom <= detailMetrics.actionTop + 1, 'detailbody must end above action bar')
    } finally {
      await page.close()
    }
  })

  test('Settings accordion starts collapsed, supports keyboard/bulk toggles, preserves state, auto-expands errors, and fits 340/600/1000 px light & dark', async () => {
    const now = 1_700_000_000_000
    const snap = makeSnapshot({
      paused: false,
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        jiraEnabled: false,
        linearEnabled: false,
        githubEnabled: false,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: 'team/app'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: true, jenkins: true, jira: false, linear: false, github: false }
      }
    })
    // Kerjan ok WITH lastSuccessAt -> Connected; GitLab ok WITHOUT lastSuccessAt -> NEVER "Connected"!
    snap.providers.kerjan = { ...snap.providers.kerjan, state: 'ok', lastSuccessAt: now }
    snap.providers.gitlab = { ...snap.providers.gitlab, state: 'ok', lastSuccessAt: null }
    snap.providers.jenkins = { ...snap.providers.jenkins, state: 'error', lastSuccessAt: null, lastError: 'HTTP 502' }
    snap.providers.jira = { ...snap.providers.jira, state: 'unconfigured', lastSuccessAt: null }
    snap.providers.linear = { ...snap.providers.linear, state: 'disabled', lastSuccessAt: null }
    snap.providers.github = { ...snap.providers.github, state: 'polling', lastSuccessAt: null }

    const scenario = `
      window.__savedPatches = [];
      window.__handlers['delivery.updateSettings'] = async function (patch) {
        window.__savedPatches.push(JSON.parse(JSON.stringify(patch)));
        if (window.__failSaveJenkins) {
          return { ok: false, message: 'Jenkins base URL must use HTTPS.', snapshot: window.__snapshot };
        }
        return { ok: true, message: 'Settings saved.', snapshot: Object.assign({}, window.__snapshot, { settings: Object.assign({}, window.__snapshot.settings, patch) }) };
      };
      window.__handlers['delivery.pollProvider'] = async function (input) {
        if (window.__failCheck === input.provider) {
          return { ok: false, code: 'error', message: 'Kerjan check failed (HTTP 503).', snapshot: window.__snapshot };
        }
        return { ok: true, code: 'ok', message: 'Checked.', snapshot: window.__snapshot };
      };
      window.__handlers['delivery.saveSecret'] = async function (input) {
        return { ok: false, code: 'failed', message: 'GitLab token rejected by keyring.', secretStatus: window.__snapshot.secretStatus };
      };
      window.__handlers['delivery.discoverGitLabProjects'] = async function () {
        return {
          ok: true,
          message: 'Found 2 projects.',
          projects: [
            { id: 1, pathWithNamespace: 'team/alpha', name: 'alpha' },
            { id: 2, pathWithNamespace: 'team/beta', name: 'beta' }
          ],
          truncated: false,
          source: 'membership'
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-settings"]\'))')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'document.querySelectorAll(\'[data-action="toggle-section"]\').length === 8')

      // 1. All 8 sections start collapsed, hidden content is unfocusable, footer links stay visible.
      const initCheck = await page.evaluate<{
        allCollapsed: boolean
        hiddenAllTrue: boolean
        ariaControlsOk: boolean
        checkInsideToggle: boolean
        footerLinksVisible: boolean
        kerjanStatus: string
        gitlabStatus: string
        jenkinsStatus: string
        jiraStatus: string
        linearStatus: string
        githubStatus: string
        kerjanOnOff: string
        linearOnOff: string
        jiraBeta: boolean
        linearBeta: boolean
        kerjanIcon: boolean
        focusStaysOut: boolean
        dotCount: number
      }>(`(() => {
        const toggles = Array.from(document.querySelectorAll('[data-action="toggle-section"]'));
        const panels = Array.from(document.querySelectorAll('.acc-panel'));
        const allCollapsed = toggles.length === 8 && toggles.every(t => t.getAttribute('aria-expanded') === 'false');
        const hiddenAllTrue = panels.length === 8 && panels.every(p => p.hidden === true);
        const ariaControlsOk = toggles.every(t => {
          const id = t.getAttribute('aria-controls');
          return id && Boolean(document.getElementById(id));
        });
        const checkInsideToggle = Array.from(document.querySelectorAll('[data-action="check-provider"]')).some(b => Boolean(b.closest('[data-action="toggle-section"]')));
        const links = document.querySelector('[data-settings-links="true"]');
        const footerLinksVisible = Boolean(links && links.getBoundingClientRect().height > 0);
        const statusOf = (p) => (document.querySelector('[data-provider-head-actions="' + p + '"] .tag') || {}).textContent || '';
        const onOffOf = (p) => (document.querySelector('[data-provider-onoff="' + p + '"]') || {}).textContent || '';
        const hiddenInp = document.querySelector('[data-setting="gitlabUrl"]');
        hiddenInp.focus();
        const focusStaysOut = document.activeElement !== hiddenInp;
        const dotCount = document.querySelectorAll('[data-provider-head-actions] .tag .dot').length;
        return {
          allCollapsed,
          hiddenAllTrue,
          ariaControlsOk,
          checkInsideToggle,
          footerLinksVisible,
          kerjanStatus: statusOf('kerjan'),
          gitlabStatus: statusOf('gitlab'),
          jenkinsStatus: statusOf('jenkins'),
          jiraStatus: statusOf('jira'),
          linearStatus: statusOf('linear'),
          githubStatus: statusOf('github'),
          kerjanOnOff: onOffOf('kerjan'),
          linearOnOff: onOffOf('linear'),
          jiraBeta: Boolean(document.querySelector('[data-beta-badge="jira"]')),
          linearBeta: Boolean(document.querySelector('[data-beta-badge="linear"]')),
          kerjanIcon: Boolean(document.querySelector('[data-provider-card="kerjan"] .mark svg')),
          focusStaysOut,
          dotCount
        };
      })()`)
      assert.equal(initCheck.allCollapsed, true)
      assert.equal(initCheck.hiddenAllTrue, true)
      assert.equal(initCheck.ariaControlsOk, true)
      assert.equal(initCheck.checkInsideToggle, false, 'Check button must not be nested inside toggle button')
      assert.equal(initCheck.footerLinksVisible, true)
      assert.equal(initCheck.kerjanStatus, 'Connected')
      assert.equal(initCheck.gitlabStatus, 'Ready to check', 'ok without lastSuccessAt must never show Connected')
      assert.equal(initCheck.jenkinsStatus, 'Error')
      assert.equal(initCheck.jiraStatus, 'Not set up')
      assert.equal(initCheck.linearStatus, 'Off')
      assert.equal(initCheck.githubStatus, 'Checking')
      assert.equal(initCheck.kerjanOnOff, 'On')
      assert.equal(initCheck.linearOnOff, 'Off')
      assert.equal(initCheck.jiraBeta, true)
      assert.equal(initCheck.linearBeta, true)
      assert.equal(initCheck.kerjanIcon, true)
      assert.equal(initCheck.focusStaysOut, true, 'hidden panel content must not be focusable')
      assert.equal(initCheck.dotCount, 6, 'status badges must have color dot + text')

      // 2. Keyboard Enter and Space toggle section and keep focus on exact header button.
      await page.evaluate(`(() => {
        const btn = document.querySelector('[data-action="toggle-section"][data-section="polling"]');
        window.__drawerRef = document.querySelector('.drawer');
        btn.focus();
      })()`)
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="toggle-section"][data-section="polling"]\').getAttribute("aria-expanded")'), 'true')
      assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-section")'), 'polling')

      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 })
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="toggle-section"][data-section="polling"]\').getAttribute("aria-expanded")'), 'false')
      assert.equal(await page.evaluate<string>('document.activeElement && document.activeElement.getAttribute("data-section")'), 'polling')

      // Clear initial open-animation class once observed so later checks prove toggles never re-add it.
      await page.evaluate(`document.querySelector('.drawer').classList.remove('drawer-enter');`)
      // 3. Layout check at 340, 600, 1000 px in both dark and light themes (collapsed and expanded).
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`document.documentElement.classList.toggle('light', ${theme === 'light'});`)
        for (const width of [340, 445, 600, 1000]) {
          await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
          for (const expand of [false, true]) {
            await click(page, expand ? '[data-action="settings-expand-all"]' : '[data-action="settings-collapse-all"]')
            const ov = await page.evaluate<{ scrollW: number; clientW: number; drawerSame: boolean; noEnter: boolean }>(`(() => {
              const dr = document.querySelector('.drawer');
              return { scrollW: dr.scrollWidth, clientW: dr.clientWidth, drawerSame: dr === window.__drawerRef, noEnter: !dr.classList.contains('drawer-enter') };
            })()`)
            assert.equal(ov.drawerSame, true, 'drawer node must not be replaced')
            assert.equal(ov.noEnter, true, 'drawer must not replay slide animation')
            assert.ok(ov.scrollW <= ov.clientW + 1, `overflow in ${theme} ${width}px expand=${expand}: ${ov.scrollW} > ${ov.clientW}`)
          }
        }
      }
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false })

      // 4. Draft, typed token, discovery list & ticks survive collapse; dirty header badge shows; open state survives in-place refresh.
      await click(page, '[data-action="settings-collapse-all"]')
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      await click(page, '[data-action="gitlab-discover"]')
      await waitFor(page, 'document.querySelectorAll("[data-gitlab-project]").length === 2')
      await page.evaluate(`(() => {
        const proj = document.querySelector('[data-setting="gitlabProjects"]');
        proj.value = 'team/draft-scope';
        proj.dispatchEvent(new Event('input', { bubbles: true }));
        const tok = document.querySelector('[data-secret-input="gitlab"]');
        tok.value = 'gl-typed-keep';
        tok.dispatchEvent(new Event('input', { bubbles: true }));
        const cb = document.querySelector('[data-gitlab-project="team/alpha"]');
        cb.checked = true;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      // Collapse GitLab and verify dirty badge + preserved values.
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-section-dirty="gitlab"]\').textContent'), 'Unsaved changes')
      // Open Kerjan only, then trigger incoming delivery.state snapshot -> Kerjan stays open, GitLab stays collapsed!
      await click(page, '[data-action="toggle-section"][data-section="kerjan"]')
      await page.evaluate(`(() => {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.revision = 2;
        window.__handlers['delivery.getState'] = async function () { return copy; };
        window.__emitPlugin('delivery.state', copy);
      })()`)
      await waitFor(page, 'window.__snapshot && window.__snapshot.revision >= 1')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="toggle-section"][data-section="kerjan"]\').getAttribute("aria-expanded")'), 'true')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\').getAttribute("aria-expanded")'), 'false')

      // Expand GitLab and verify draft, typed token, discovery list, and ticked box are all intact!
      await click(page, '[data-action="toggle-section"][data-section="gitlab"]')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-setting="gitlabProjects"]\').value'), 'team/draft-scope')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-secret-input="gitlab"]\').value'), 'gl-typed-keep')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-gitlab-project="team/alpha"]\').checked'), true)

      // 5. Auto-expand on failing Check, failing Save token, and failing Save settings.
      await click(page, '[data-action="settings-collapse-all"]')
      await page.evaluate('window.__failCheck = "kerjan";')
      await click(page, '[data-action="check-provider"][data-provider="kerjan"]')
      await waitFor(page, 'document.querySelector(\'[data-action="toggle-section"][data-section="kerjan"]\').getAttribute("aria-expanded") === "true"')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-provider-check-feedback="kerjan"]\').textContent'), /HTTP 503/)

      // Failing Save token auto-expands GitLab even if collapsed.
      await click(page, '[data-action="settings-collapse-all"]')
      await page.evaluate('document.querySelector(\'[data-action="save-secret"][data-provider="gitlab"]\').click();')
      await waitFor(page, 'document.querySelector(\'[data-action="toggle-section"][data-section="gitlab"]\').getAttribute("aria-expanded") === "true"')
      assert.match(await page.evaluate<string>('document.querySelector(\'[data-provider-status-slot="gitlab"]\').textContent'), /rejected by keyring/)

      // Failing Save settings mentioning Jenkins auto-expands Jenkins even when collapsed.
      await click(page, '[data-action="settings-collapse-all"]')
      await page.evaluate('window.__failSaveJenkins = true;')
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, 'document.querySelector(\'[data-action="toggle-section"][data-section="jenkins"]\').getAttribute("aria-expanded") === "true"')

      // Successful Save settings while collapsed STILL saves values from collapsed sections!
      await click(page, '[data-action="settings-collapse-all"]')
      await page.evaluate('window.__failSaveJenkins = false;')
      await click(page, '[data-action="save-settings"]')
      await waitFor(page, '!document.querySelector(".drawer")')
      const lastSaved = await page.evaluate<{ gitlabProjects?: string }>('window.__savedPatches[window.__savedPatches.length - 1]')
      assert.equal(lastSaved.gitlabProjects, 'team/draft-scope')
    } finally {
      await page.close()
    }
  })

  test('countdown shows Paused only when paused, Pending when unpaused without schedule, and refetches once when stuck at 0 s', async () => {
    const snap = makeSnapshot({
      paused: false,
      polling: false,
      nextPollAt: null
    })
    const scenario = `
      window.__getStateCalls = 0;
      window.__handlers['delivery.getState'] = async function () {
        window.__getStateCalls += 1;
        return JSON.parse(JSON.stringify(window.__snapshot));
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.getElementById("nextTick"))')
      assert.equal(await page.evaluate<string>('document.getElementById("nextTick").textContent'), 'Pending')

      // Paused shows "Paused".
      await page.evaluate(`(() => {
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.paused = true;
        copy.nextPollAt = null;
        window.__snapshot = copy;
        window.__emitPlugin('delivery.state', copy);
      })()`)
      await waitFor(page, 'document.getElementById("nextTick").textContent === "Paused"')

      // Stuck at 0 s while unpaused triggers a SINGLE refetch after ~3 s (no request loop).
      await page.evaluate(`(() => {
        window.__getStateCalls = 0;
        const copy = JSON.parse(JSON.stringify(window.__snapshot));
        copy.paused = false;
        copy.polling = false;
        copy.nextPollAt = Date.now() - 500;
        window.__snapshot = copy;
        window.__emitPlugin('delivery.state', copy);
      })()`)
      await waitFor(page, 'document.getElementById("nextTick").textContent === "0 s"')
      await waitFor(page, 'window.__getStateCalls === 1', 5500)
      await new Promise((r) => setTimeout(r, 1400))
      assert.equal(await page.evaluate<number>('window.__getStateCalls'), 1, 'must refetch only once per stale nextPollAt (no loop)')
    } finally {
      await page.close()
    }
  })

  test('C1 tabs (Inbox, Board, Sprint, Backlog, Activity), Inbox dashboard counts/filter/people/order, Activity hides plain ticket events, and unread badge moves to Activity', async () => {
    const now = Date.now()
    const day = 24 * 60 * 60 * 1000
    const snap = makeSnapshot({
      unreadCount: 3,
      tickets: [
        { key: 'DEMO-1', title: 'Done old (9d)', state: 'Done', provider: 'kerjan', statusBucket: 'done', tone: 'green', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 9 * day },
        { key: 'DEMO-2', title: 'Done recent (2d)', state: 'Done', provider: 'kerjan', statusBucket: 'done', tone: 'green', repo: '', follow: false, assignee: 'Alex', creator: 'Sarah', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 2 * day },
        { key: 'JIRA:SYN-1', title: 'Todo Jira', state: 'To Do', provider: 'jira', statusCategory: 'new', statusBucket: 'todo', tone: 'gray', repo: '', follow: false, assignee: 'Alex', creator: 'Dan', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 10_000 },
        { key: 'LINEAR:ENG-2', title: 'Review Linear', state: 'In Review', provider: 'linear', statusCategory: 'started', statusBucket: 'review', tone: 'amber', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 5_000 },
        { key: 'GH:example/svc#9', title: 'WIP GitHub', state: 'Open', provider: 'github', statusCategory: 'open', statusBucket: 'in_progress', tone: 'blue', repo: 'example/svc', follow: false, assignee: 'Alex', creator: 'octo', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 1_000 }
      ],
      events: [
        { id: 'ev-plain', provider: 'kerjan', ticketKey: 'DEMO-2', kind: 'ticket', title: 'Ticket done', author: 'Sarah', subtitle: 'plain repeat', body: 'repeat', timestamp: now - 1000, unread: true, correlation: { status: 'cocok', reason: 'r' } },
        { id: 'ev-comment', provider: 'jira', ticketKey: 'JIRA:SYN-1', kind: 'comment', title: 'New comment', author: 'Dan', subtitle: 'SYN-1', body: 'Real comment', timestamp: now - 2000, unread: true, correlation: { status: 'cocok', reason: 'r' } },
        { id: 'ev-mr', provider: 'gitlab', ticketKey: null, kind: 'mr', title: 'MR !9 opened', author: 'Ben', subtitle: 'repo', body: 'Unlinked MR', timestamp: now - 3000, unread: true, correlation: { status: 'belum_terhubung', reason: 'none' } }
      ]
    })
    const page = await openPage(snap)
    try {
      await waitFor(page, 'document.querySelectorAll(\'[role="tab"]\').length === 5')
      const tabOrder = await page.evaluate<string[]>('Array.from(document.querySelectorAll(\'[role="tab"]\')).map(b => b.getAttribute("data-tab"))')
      assert.deepEqual(tabOrder, ['inbox', 'board', 'sprint', 'backlog', 'activity'])

      // Unread badge sits on Activity tab ONLY (count 3, matching unreadCount incl. kind="ticket").
      assert.equal(await page.evaluate<string>('document.querySelector("#tab-inbox .num") ? document.querySelector("#tab-inbox .num").textContent : ""'), '')
      assert.equal(await page.evaluate<string>('document.querySelector("#tab-activity .num").textContent'), '3')

      // Inbox counts exclude 9-day-old Done ticket, rows ordered in_progress -> review -> todo -> done.
      const stats = await page.evaluate<string[]>('Array.from(document.querySelectorAll(".stat-btn .stat-num")).map(el => el.textContent)')
      assert.deepEqual(stats, ['1', '1', '1', '1'])
      const rowKeys = await page.evaluate<string[]>('Array.from(document.querySelectorAll("#items .item")).map(el => el.getAttribute("data-key"))')
      assert.deepEqual(rowKeys, ['GH:example/svc#9', 'LINEAR:ENG-2', 'JIRA:SYN-1', 'DEMO-2'])
      const rowText = await page.evaluate<string>('document.querySelector("#items").innerText')
      assert.match(rowText, /GitHub/)
      assert.match(rowText, /Linear/)
      assert.match(rowText, /Jira/)
      assert.match(rowText, /Kerjan/)
      assert.match(rowText, /Assigned to Alex/)
      assert.match(rowText, /Created by Dan/)

      // Filter button toggles pressed state and filters rows.
      await click(page, '.stat-btn[data-status="review"]')
      assert.equal(await page.evaluate<string>('document.querySelector(\'.stat-btn[data-status="review"]\').getAttribute("aria-pressed")'), 'true')
      assert.equal(await page.evaluate<number>('document.querySelectorAll("#items .item").length'), 1)
      await click(page, '.stat-btn[data-status="review"]')
      assert.equal(await page.evaluate<number>('document.querySelectorAll("#items .item").length'), 4)

      // Source filter updates counts and rows together.
      await click(page, '[data-action="open-filters"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="set-filter"][data-filter="Jira"]\'))')
      await click(page, '[data-action="set-filter"][data-filter="Jira"]')
      assert.deepEqual(await page.evaluate<string[]>('Array.from(document.querySelectorAll(".stat-btn .stat-num")).map(el => el.textContent)'), ['0', '0', '1', '0'])
      assert.equal(await page.evaluate<number>('document.querySelectorAll("#items .item").length'), 1)
      await click(page, '[data-action="open-filters"]')
      await click(page, '[data-action="set-filter"][data-filter="All"]')

      // Activity tab shows all events (including kind="ticket") so Activity, unread count, and notifications agree.
      await click(page, '#tab-activity')
      await waitFor(page, 'document.querySelectorAll("#items .item").length === 3')
      const actText = await page.evaluate<string>('document.querySelector("#items").innerText')
      assert.ok(actText.includes('Ticket done'), 'kind=ticket event must appear in Activity')
      assert.ok(actText.includes('New comment'))
      assert.ok(actText.includes('MR !9 opened'))

      // Keyboard ArrowRight switches tab from inbox -> board.
      await click(page, '#tab-inbox')
      await page.evaluate('document.getElementById("tab-inbox").focus();')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
      assert.equal(await page.evaluate<string>('document.querySelector("#tab-board").getAttribute("aria-selected")'), 'true')

      // Narrow 340 px dark & light has zero app overflow and all 5 tabs reachable.
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`document.documentElement.classList.toggle('light', ${theme === 'light'});`)
        for (const width of [340, 445, 600, 1000]) {
          await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
          const check = await page.evaluate<{ overflow: boolean; navFullWidth: boolean; clippedTab: string | null }>(`(() => {
            const app = document.getElementById("app");
            const nav = document.querySelector(".nav");
            const navRect = nav.getBoundingClientRect();
            const appRect = app.getBoundingClientRect();
            let clippedTab = null;
            for (const b of nav.querySelectorAll('[role="tab"]')) {
              const r = b.getBoundingClientRect();
              if (r.right > navRect.right + 1 || r.left < navRect.left - 1) clippedTab = b.getAttribute('data-tab');
            }
            return {
              overflow: app.scrollWidth > app.clientWidth + 1,
              navFullWidth: navRect.width >= appRect.width - 2,
              clippedTab
            };
          })()`)
          assert.equal(check.overflow, false, `overflow at ${width}px ${theme}`)
          assert.equal(check.navFullWidth, true, `tab bar must span full panel width at ${width}px ${theme}`)
          assert.equal(check.clippedTab, null, `tab ${check.clippedTab} must not be cut off at ${width}px ${theme}`)
        }
      }
    } finally {
      await page.close()
    }
  })

  test('C2 Board, Sprint, Backlog views render, ignore stale responses, keep custom columns, and work at 340/600/1000 px dark & light', async () => {
    const now = Date.now()
    const snap = makeSnapshot()
    const scenario = `
      window.__workCalls = 0;
      window.__staleResolved = false;
      window.__handlers['delivery.getWorkView'] = async function (input) {
        window.__workCalls += 1;
        const callNo = window.__workCalls;
        const view = input.view;
        const baseSprints = [
          { id: 'kerjan:12', name: 'Sprint 12', state: 'active', startDate: '2026-12-20', endDate: '2027-01-03', goal: 'Ship export.' },
          { id: 'linear:c48', name: 'Cycle 48', state: 'active', startDate: '2026-12-21', endDate: '2027-01-04', team: 'ENG' }
        ];
        if (view === 'board' && input.force && callNo === 2) {
          await new Promise(r => setTimeout(r, 180));
          window.__staleResolved = true;
          return {
            view: 'board',
            source: input.source || 'all',
            assignedToMe: Boolean(input.assignedToMe),
            generatedAt: ${now},
            sources: [{ provider: 'kerjan', status: 'ok', sprints: baseSprints, tickets: [], totalCount: 1, truncated: false }],
            sprints: baseSprints,
            tickets: [{ key: 'STALE-1', title: 'Stale board card', state: 'To do', statusBucket: 'todo', provider: 'kerjan', tone: 'gray', updatedAt: ${now}, assignedToMe: true }],
            totalCount: 1,
            truncated: false
          };
        }
        const tickets = view === 'backlog'
          ? [{ key: 'DEMO-99', title: 'Backlog item', state: 'Backlog', statusBucket: 'todo', provider: 'kerjan', tone: 'gray', updatedAt: ${now}, assignedToMe: false }]
          : [
              { key: 'DEMO-1', title: 'Todo card', state: 'To do', statusBucket: 'todo', provider: 'kerjan', tone: 'gray', sprintId: 'kerjan:12', updatedAt: ${now}, assignedToMe: true },
              { key: 'DEMO-2', title: 'Blocked card', state: 'Blocked', statusBucket: 'other', provider: 'kerjan', tone: 'red', sprintId: 'kerjan:12', updatedAt: ${now}, assignedToMe: true },
              { key: 'DEMO-3', title: 'Done card', state: 'Done', statusBucket: 'done', provider: 'kerjan', tone: 'green', sprintId: 'kerjan:12', updatedAt: ${now}, assignedToMe: true }
            ];
        return {
          view,
          source: input.source || 'all',
          assignedToMe: Boolean(input.assignedToMe),
          generatedAt: ${now},
          sources: [
            { provider: 'kerjan', status: 'ok', sprints: baseSprints, tickets, totalCount: tickets.length, truncated: false },
            { provider: 'jira', status: 'error', message: 'Jira timeout', sprints: [], tickets: [], totalCount: 0, truncated: false },
            { provider: 'github', status: view === 'board' ? 'ok' : 'unsupported', message: view === 'board' ? '' : 'GitHub Issues appear in Inbox and Board only.', sprints: [], tickets: [], totalCount: 0, truncated: false }
          ],
          sprints: baseSprints,
          selectedSprintId: view === 'sprint' ? 'kerjan:12' : undefined,
          sprintProgress: view === 'sprint' ? { done: 1, total: 3 } : undefined,
          tickets,
          totalCount: tickets.length,
          truncated: false
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.querySelector("#tab-board"))')
      await click(page, '#tab-board')
      await waitFor(page, 'document.querySelectorAll(".board-col").length === 5')
      // Custom status column "Blocked" kept its real name; Jira error banner has Check button.
      assert.ok(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-board-col="other:blocked"]\'))'))
      assert.match(await page.evaluate<string>('document.querySelector("#workViewSlot").innerText'), /Jira timeout/)
      assert.ok(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-action="work-check-source"][data-provider="jira"]\'))'))

      // Responsive check across 340, 600, 1000 px dark & light.
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`document.documentElement.classList.toggle('light', ${theme === 'light'});`)
        for (const width of [340, 445, 600, 1000]) {
          await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
          const ok = await page.evaluate<boolean>('document.getElementById("app").scrollWidth <= document.getElementById("app").clientWidth + 1')
          assert.equal(ok, true, `Board overflow at ${width}px ${theme}`)
        }
      }

      // Trigger a slow Board refresh (call #2), switch to Sprint immediately, and confirm late Board response is ignored.
      await click(page, '[data-action="work-refresh"]')
      await click(page, '#tab-sprint')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-sprint-summary="true"]\'))')
      await waitFor(page, 'window.__staleResolved === true', 2000)
      const spText = await page.evaluate<string>('document.querySelector("#workViewSlot").innerText')
      assert.ok(!spText.includes('STALE-1'), 'late response from previous view/request must be ignored')
      assert.match(spText, /1 \/ 3 done/)
      assert.match(spText, /Cycle: Cycle 48/)
      assert.match(spText, /GitHub Issues appear in Inbox and Board only/)

      // Backlog tab defaults Assigned to me OFF and shows backlog card.
      await click(page, '#tab-backlog')
      await waitFor(page, 'document.querySelector("#workViewSlot").innerText.includes("Backlog item")')
      assert.equal(await page.evaluate<boolean>('document.querySelector(\'[data-work-mine="backlog"]\').checked'), false)

      // Clicking a card opens detail and Back returns to Backlog.
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-99"]')
      await waitFor(page, 'document.querySelector(".detail h2").textContent.includes("Backlog item")')
      assert.match(await page.evaluate<string>('document.querySelector(".back").textContent'), /Back to Backlog/)
    } finally {
      await page.close()
    }
  })

  test('C2 fixes: sprint picker groups active/planned/newest 10 closed keeping selected, long GH key wraps without col scrollbar, and 340 px Done is reachable', async () => {
    const now = Date.now()
    const snap = makeSnapshot()
    const scenario = `
      const sprints = [
        ...Array.from({ length: 9 }, (_, i) => ({ id: 'kerjan:a' + i, name: 'Active ' + i, state: 'active', startDate: '2026-12-' + String(10 + i).padStart(2, '0') })),
        { id: 'kerjan:p1', name: 'Planned 1', state: 'future', startDate: '2027-01-10' },
        ...Array.from({ length: 23 }, (_, i) => ({ id: 'kerjan:c' + (i + 1), name: 'Closed ' + (i + 1), state: 'closed', endDate: '2026-0' + (i < 9 ? '1' : '2') + '-' + String((i % 28) + 1).padStart(2, '0') }))
      ];
      window.__handlers['delivery.getWorkView'] = async function (input) {
        const view = input.view;
        return {
          view,
          source: input.source || 'all',
          assignedToMe: Boolean(input.assignedToMe),
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [], tickets: [], totalCount: 1, truncated: false }],
          sprints,
          selectedSprintId: input.sprintId || 'kerjan:c1',
          sprintProgress: view === 'sprint' ? { done: 0, total: 1 } : undefined,
          tickets: [
            { key: 'GH:example/very-long-repository-name#18', title: 'Long key ticket', state: 'To do', statusBucket: 'todo', provider: 'github', tone: 'gray', updatedAt: ${now}, assignedToMe: true }
          ],
          totalCount: 1,
          truncated: false
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.querySelector("#tab-sprint"))')
      await click(page, '#tab-sprint')
      await waitFor(page, 'document.querySelectorAll("#workSprintSel optgroup").length === 3')
      const groups = await page.evaluate<Array<{ label: string; count: number; hasSelectedOldest: boolean }>>(`
        Array.from(document.querySelectorAll("#workSprintSel optgroup")).map(g => ({
          label: g.label,
          count: g.querySelectorAll("option").length,
          hasSelectedOldest: Boolean(g.querySelector('option[value="kerjan:c1"]'))
        }))
      `)
      assert.equal(groups[0].label, 'Active')
      assert.equal(groups[0].count, 9)
      assert.equal(groups[1].label, 'Planned')
      assert.equal(groups[1].count, 1)
      assert.equal(groups[2].label, 'Closed (newest 10)')
      assert.equal(groups[2].count, 11, '10 newest closed plus the selected oldest closed sprint')
      assert.equal(groups[2].hasSelectedOldest, true)

      // Board at 1000 px: long GitHub key wraps inside card without adding horizontal scrollbar to column body.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector(".work-card-key"))')
      const colCheck = await page.evaluate<{ hScroll: boolean; timeWrapped: boolean }>(`(() => {
        const body = document.querySelector('[data-board-col="todo"] .board-col-body');
        const time = document.querySelector('.work-card-time');
        return {
          hScroll: body.scrollWidth > body.clientWidth + 1,
          timeWrapped: time.getClientRects().length > 1
        };
      })()`)
      assert.equal(colCheck.hScroll, false, 'column body must not have horizontal scrollbar for long GH key')
      assert.equal(colCheck.timeWrapped, false, 'timestamp must stay on one line')

      // At 340 px: column switcher hides native scrollbar and Done button is reachable.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 800, deviceScaleFactor: 1, mobile: false })
      const sw = await page.evaluate<{ scrollbarWidth: string; doneExists: boolean; doneVisibleAfterScroll: boolean }>(`(() => {
        const bar = document.querySelector('.board-switch');
        const done = bar.querySelector('[data-col="done"]');
        if (done) done.scrollIntoView({ inline: 'end' });
        const barR = bar.getBoundingClientRect();
        const doneR = done ? done.getBoundingClientRect() : null;
        return {
          scrollbarWidth: getComputedStyle(bar).scrollbarWidth,
          doneExists: Boolean(done),
          doneVisibleAfterScroll: Boolean(doneR && doneR.right <= barR.right + 1 && doneR.left >= barR.left - 1)
        };
      })()`)
      assert.equal(sw.scrollbarWidth, 'none')
      assert.equal(sw.doneExists, true)
      assert.equal(sw.doneVisibleAfterScroll, true)
    } finally {
      await page.close()
    }
  })

  test('Part D UI: hides write controls when off; shows controls when on, confirms Kerjan Done, keeps drafts across tabs, handles conflicts, fits 340/1000 px dark & light', async () => {
    const snapOff = makeSnapshot()
    const pOff = await openPage(snapOff)
    try {
      await waitFor(pOff, 'Boolean(document.querySelector("#items .item"))')
      assert.equal(await pOff.evaluate<number>('document.querySelectorAll(".quick-status-btn").length'), 0)
      await click(pOff, '#items .item')
      await waitFor(pOff, 'Boolean(document.querySelector(".detail h2"))')
      assert.equal(await pOff.evaluate<boolean>('Boolean(document.querySelector(".write-panel"))'), false)
    } finally {
      await pOff.close()
    }

    const snapOn = makeSnapshot({
      settings: { ...makeSnapshot().settings, allowTicketWrites: true },
      tickets: [
        { key: 'DEMO-1', title: 'Task one', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: Date.now() }
      ]
    })
    const scenario = `
      let firstEdit = true;
      window.__handlers['delivery.getTicketWriteMeta'] = async () => ({
        ok: true,
        binding: 'b1',
        ticket: { key: 'DEMO-1', provider: 'kerjan', title: 'Task one', description: 'Body', descriptionEditable: true, state: 'in_progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex', assigneeSupported: true, unassignAllowed: false, kind: 'task' },
        canChangeStatus: true,
        statusOptions: [{ id: 'todo', label: 'To do', category: 'todo' }, { id: 'done', label: 'Done', category: 'done', confirmFinal: true }],
        canComment: true,
        canEdit: true,
        assignees: [{ id: '7', name: 'Alex' }],
        mode: 'demo'
      });
      window.__handlers['delivery.updateTicketStatus'] = async (input) => ({
        ok: true,
        message: 'Status updated to ' + input.statusId + '.',
        ticket: { key: 'DEMO-1', provider: 'kerjan', title: 'Task one', description: 'Body', descriptionEditable: true, state: input.statusId, estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex', assigneeSupported: true, unassignAllowed: false, kind: 'task' },
        statusOptions: []
      });
      window.__handlers['delivery.editTicket'] = async (input) => {
        if (firstEdit) {
          firstEdit = false;
          return {
            ok: false,
            code: 'conflict',
            message: 'Someone else changed one or more fields.',
            conflicts: [{ field: 'title', label: 'Title', expected: 'Task one', current: 'Server title', yours: input.changes.title }],
            ticket: { key: 'DEMO-1', provider: 'kerjan', title: 'Server title', description: 'Body', descriptionEditable: true, state: 'in_progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex', assigneeSupported: true, unassignAllowed: false, kind: 'task' }
          };
        }
        return {
          ok: true,
          message: 'Saved Title.',
          savedFields: ['title'],
          ticket: { key: 'DEMO-1', provider: 'kerjan', title: input.changes.title, description: 'Body', descriptionEditable: true, state: 'in_progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex', assigneeSupported: true, unassignAllowed: false, kind: 'task' }
        };
      };
    `
    const page = await openPage(snapOn, scenario)
    try {
      await waitFor(page, 'document.querySelectorAll(".quick-status-btn").length === 1')
      // Click ticket -> open Edit ticket form.
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="toggle-edit-ticket"][data-key="DEMO-1"]\'))')
      await click(page, '[data-action="toggle-edit-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector("#writeStatusSel"))')

      // Selecting Kerjan Done asks for confirmation before sending.
      await page.evaluate(`const s = document.querySelector("#writeStatusSel"); s.value = "done"; s.dispatchEvent(new Event("change", { bubbles: true }));`)
      await click(page, '[data-action="submit-write-status"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="confirm-status-done"]\'))')
      await click(page, '[data-action="cancel-status-done"]')

      // Type a comment draft, switch tab away and back, confirm Draft badge shows and draft survives.
      await page.evaluate(`const ta = document.querySelector('[data-write-field="comment"]'); ta.value = "Keep this draft"; ta.dispatchEvent(new Event("input", { bubbles: true }));`)
      await click(page, '#tab-activity')
      await click(page, '#tab-inbox')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-draft-badge="DEMO-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-write-field="comment"]\').value'), 'Keep this draft')

      // Edit conflict shows both values and resolves with Save my values.
      await page.evaluate(`const ti = document.querySelector('[data-write-field="title"]'); ti.value = "My title"; ti.dispatchEvent(new Event("input", { bubbles: true }));`)
      await click(page, '[data-action="submit-write-edit"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-conflict="true"]\'))')
      const cText = await page.evaluate<string>('document.querySelector(\'[data-write-conflict="true"]\').innerText')
      assert.match(cText, /Server title/)
      assert.match(cText, /My title/)
      await click(page, '[data-action="resolve-conflict-mine"]')
      await waitFor(page, 'document.querySelector(\'[data-write-feedback="true"]\')?.innerText.includes("Saved Title.")')

      // Responsive layout check at 340 and 1000 px, dark and light.
      for (const theme of ['dark', 'light'] as const) {
        await page.evaluate(`document.documentElement.classList.toggle('light', ${theme === 'light'});`)
        for (const width of [340, 1000]) {
          await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
          assert.equal(await page.evaluate<boolean>('document.getElementById("app").scrollWidth <= document.getElementById("app").clientWidth + 1'), true, `write panel overflow at ${width}px ${theme}`)
        }
      }
    } finally {
      await page.close()
    }
  })

  test('Settings header and footer share consistent status wording (Error, Not set up, Off)', async () => {
    const base = makeSnapshot()
    const snap = makeSnapshot({
      providers: {
        ...base.providers,
        kerjan: { ...base.providers.kerjan, state: 'error', lastError: 'boom' },
        jira: { ...base.providers.jira, state: 'unconfigured' },
        linear: { ...base.providers.linear, state: 'disabled' }
      }
    })
    const page = await openPage(snap)
    try {
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-settings-section="kerjan"]\'))')
      const labels = await page.evaluate<Array<{ id: string; head: string; foot: string }>>(`
        ['kerjan', 'jira', 'linear'].map(id => {
          const sec = document.querySelector('[data-settings-section="' + id + '"]');
          const footEl = document.querySelector('[data-footer-provider="' + id + '"]');
          return {
            id,
            head: sec.querySelector('.acc-head .tag')?.textContent?.trim() || '',
            foot: footEl?.getAttribute('title') || ''
          };
        })
      `)
      assert.equal(labels[0].head, 'Error')
      assert.match(labels[0].foot, /^Kerjan: Error/)
      assert.equal(labels[1].head, 'Not set up')
      assert.match(labels[1].foot, /^Jira: Not set up/)
      assert.equal(labels[2].head, 'Off')
      assert.match(labels[2].foot, /^Linear: Off/)
    } finally {
      await page.close()
    }
  })

  test('Sprint shows per-source progress when multiple sources report progress, and Back restores Board/Sprint/Backlog scroll positions', async () => {
    const now = Date.now()
    const snap = makeSnapshot()
    const scenario = `
      const manyCards = Array.from({ length: 24 }, (_, i) => ({
        key: 'DEMO-' + (i + 1),
        title: 'Scroll card ' + (i + 1),
        state: 'To do',
        statusBucket: 'todo',
        provider: 'kerjan',
        tone: 'gray',
        sprintId: 'kerjan:1',
        updatedAt: ${now},
        assignedToMe: true
      }));
      window.__handlers['delivery.getWorkView'] = async function (input) {
        return {
          view: input.view,
          source: input.source || 'all',
          assignedToMe: Boolean(input.assignedToMe),
          generatedAt: ${now},
          sources: [
            { provider: 'kerjan', status: 'ok', sprints: [], tickets: [], totalCount: 24, truncated: false, ...(input.view === 'sprint' ? { sprintProgress: { done: 1, total: 3 } } : {}) },
            { provider: 'jira', status: 'ok', sprints: [], tickets: [], totalCount: 0, truncated: false, ...(input.view === 'sprint' ? { sprintProgress: { done: 2, total: 8, partial: true } } : {}) }
          ],
          sprints: [{ id: 'kerjan:1', name: 'Sprint 1', state: 'active' }],
          selectedSprintId: 'kerjan:1',
          tickets: manyCards,
          totalCount: 24,
          truncated: false
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 600, deviceScaleFactor: 1, mobile: false })
      await click(page, '#tab-sprint')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-sprint-progress-multi="true"]\'))')
      const mp = await page.evaluate<string>('document.querySelector(\'[data-sprint-progress-multi="true"]\').innerText')
      assert.match(mp, /Kerjan: 1 \/ 3 done/)
      assert.match(mp, /Jira: 2 \/ 8 done \(partial\)/)

      // Scroll Sprint, open a ticket, click Back -> scrollTop restored.
      await page.evaluate('document.querySelector(".work-scroll").scrollTop = 220;')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-15"]')
      await waitFor(page, 'Boolean(document.querySelector(".back"))')
      await click(page, '.back')
      await waitFor(page, 'Boolean(document.querySelector(".work-scroll"))')
      assert.ok((await page.evaluate<number>('document.querySelector(".work-scroll").scrollTop')) > 100)

      // Scroll Board column, open a ticket, click Back -> column scrollTop restored.
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-board-col="todo"] .board-col-body\'))')
      await page.evaluate('document.querySelector(\'[data-board-col="todo"] .board-col-body\').scrollTop = 200;')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-15"]')
      await waitFor(page, 'Boolean(document.querySelector(".back"))')
      await click(page, '.back')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-board-col="todo"] .board-col-body\'))')
      assert.ok((await page.evaluate<number>('document.querySelector(\'[data-board-col="todo"] .board-col-body\').scrollTop')) > 100)
    } finally {
      await page.close()
    }
  })

  test('closable detail pane at 1000 and 340 px: opens closed, click opens, Close/Escape gives full width and restores row focus, poll does not reopen, draft survives', async () => {
    const tickets = Array.from({ length: 20 }, (_, i) => ({
      key: `DEMO-${i + 1}`,
      title: `Ticket ${i + 1}`,
      state: 'in_progress',
      provider: 'kerjan' as const,
      statusBucket: 'in_progress' as const,
      tone: 'blue' as const,
      repo: '',
      follow: false,
      assignee: 'Alex',
      correlation: { status: 'cocok' as const, reason: 'r' },
      updatedAt: Date.now() - i * 1000
    }))
    const snap = makeSnapshot({
      settings: { ...makeSnapshot().settings, allowTicketWrites: true },
      tickets
    })
    const scenario = `
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true,
          provider: 'kerjan',
          key: input.ticketKey,
          mode: 'live',
          statuses: [{ id: 'in_progress', label: 'In progress', category: 'in_progress' }],
          currentStatusId: 'in_progress',
          canComment: true,
          canEditTitle: true,
          canEditDescription: true,
          currentTitle: 'Ticket 1',
          currentDescription: 'Desc 1',
          assignees: [{ id: '35', name: 'Alex' }],
          currentAssigneeId: '35'
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      // Wide (1000 px): starts closed, full width, no detail column visible, no row selected.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      const initWide = await page.evaluate<{ detailDisplay: string; asideW: number; pageW: number; activeCount: number }>(`
        (() => {
          const p = document.querySelector('.page').getBoundingClientRect();
          const a = document.querySelector('aside').getBoundingClientRect();
          const d = getComputedStyle(document.querySelector('.detail')).display;
          return { detailDisplay: d, asideW: Math.round(a.width), pageW: Math.round(p.width), activeCount: document.querySelectorAll('#items .item.active').length };
        })()
      `)
      assert.equal(initWide.detailDisplay, 'none')
      assert.ok(Math.abs(initWide.asideW - initWide.pageW) <= 2, `expected full-width list (${initWide.asideW} vs ${initWide.pageW})`)
      assert.equal(initWide.activeCount, 0)

      // Poll does not reopen detail pane.
      await emitSnapshot(page, snap)
      assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none')

      // Switching tabs keeps closed state.
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector("#items"))')
      assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none')
      await click(page, '#tab-inbox')
      await waitFor(page, 'Boolean(document.querySelector("#items .item"))')
      assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none')

      // Scroll down, click DEMO-10 -> opens detail with Close button visible and Back hidden.
      await page.evaluate('document.getElementById("items").scrollTop = 180;')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-10"]')
      await waitFor(page, 'document.querySelector(".detail h2") && document.querySelector(".detail h2").textContent.includes("Ticket 10")')
      const openWide = await page.evaluate<{ closeDisplay: string; backDisplay: string; detailDisplay: string }>(`
        (() => ({
          closeDisplay: getComputedStyle(document.querySelector('.detail-close')).display,
          backDisplay: getComputedStyle(document.querySelector('.back')).display,
          detailDisplay: getComputedStyle(document.querySelector('.detail')).display
        }))()
      `)
      assert.equal(openWide.detailDisplay, 'flex')
      assert.notEqual(openWide.closeDisplay, 'none')
      assert.equal(openWide.backDisplay, 'none')

      // Type a comment draft; Escape inside textarea must NOT close detail pane.
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="DEMO-10"]\'))')
      await page.evaluate(`
        const ta = document.querySelector('[data-write-field="comment"][data-key="DEMO-10"]');
        ta.focus();
        ta.value = 'Unsent draft note';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      `)
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
      assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'flex')

      // Click Close details -> full width, focus back on DEMO-10 row, scroll preserved.
      const scrollBeforeClose = await page.evaluate<number>('document.getElementById("items").scrollTop')
      await click(page, '[data-action="close-detail"]')
      await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "none"')
      const afterClose = await page.evaluate<{ asideW: number; pageW: number; focusedKey: string | null; scrollTop: number; activeCount: number }>(`
        (() => ({
          asideW: Math.round(document.querySelector('aside').getBoundingClientRect().width),
          pageW: Math.round(document.querySelector('.page').getBoundingClientRect().width),
          focusedKey: document.activeElement ? document.activeElement.getAttribute('data-key') : null,
          scrollTop: document.getElementById('items').scrollTop,
          activeCount: document.querySelectorAll('#items .item.active').length
        }))()
      `)
      assert.ok(Math.abs(afterClose.asideW - afterClose.pageW) <= 2)
      assert.equal(afterClose.focusedKey, 'DEMO-10')
      assert.equal(afterClose.activeCount, 0)
      assert.equal(afterClose.scrollTop, scrollBeforeClose)

      // Poll does not reopen after closing.
      await emitSnapshot(page, snap)
      assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none')

      // Reopen DEMO-10 -> unsent comment draft survives.
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-10"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="DEMO-10"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-10"]\').value'), 'Unsent draft note')

      // Pressing Escape on a non-field button inside .detail closes the pane and moves focus back to DEMO-10.
      await page.evaluate('document.querySelector(".detail-close").focus();')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
      await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "none"')
      assert.equal(await page.evaluate<string>('document.activeElement.getAttribute("data-key")'), 'DEMO-10')

      // Narrow (340 px): clicking opens detail with Back visible and Close hidden (never both).
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 700, deviceScaleFactor: 1, mobile: false })
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "flex"')
      const openNarrow = await page.evaluate<{ closeDisplay: string; backDisplay: string }>(`
        (() => ({
          closeDisplay: getComputedStyle(document.querySelector('.detail-close')).display,
          backDisplay: getComputedStyle(document.querySelector('.back')).display
        }))()
      `)
      assert.equal(openNarrow.closeDisplay, 'none')
      assert.notEqual(openNarrow.backDisplay, 'none')
      await click(page, '.back')
      await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "none"')
    } finally {
      await page.close()
    }
  })

  test('write form preserves focus/caret/select across poll, shows unlisted current assignee, and supports keyboard open/type/tab/save/cancel', async () => {
    const snap = makeSnapshot({
      settings: { ...makeSnapshot().settings, allowTicketWrites: true },
      tickets: [
        { key: 'DEMO-1', title: 'Task one', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: '', follow: false, assignee: 'Ghost Person', correlation: { status: 'cocok', reason: 'r' }, updatedAt: Date.now() }
      ]
    })
    const scenario = `
      window.__saved = [];
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true,
          provider: 'kerjan',
          key: input.ticketKey,
          mode: 'live',
          statusOptions: [
            { id: 'in_progress', label: 'In progress', category: 'in_progress' },
            { id: 'done', label: 'Done', category: 'done', confirmFinal: true }
          ],
          canChangeStatus: true,
          canComment: true,
          canEdit: true,
          ticket: {
            key: input.ticketKey,
            provider: 'kerjan',
            title: 'Task one',
            description: 'Desc',
            descriptionEditable: true,
            state: 'in_progress',
            estimate: 2,
            estimateSupported: true,
            estimateLabel: 'Estimate (hours)',
            assigneeId: '777',
            assigneeName: 'Ghost Person',
            assigneeSupported: true,
            unassignAllowed: true,
            updatedAt: Date.now()
          },
          assignees: [{ id: '35', name: 'Alex' }],
          binding: { provider: 'kerjan', ticketKey: input.ticketKey, baseUrl: 'https://kerjan.example.invalid/mcp', tokenHash: 'h1' }
        };
      };
      window.__handlers['delivery.addTicketComment'] = async function (input) {
        window.__saved.push({ kind: 'comment', body: input.body });
        return { ok: true, message: 'Comment added.' };
      };
      window.__handlers['delivery.editTicket'] = async function (input) {
        window.__saved.push({ kind: 'edit', changes: input.changes });
        return { ok: true, message: 'Saved Title.' };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\'))')
      // Open via keyboard (focus row + Enter).
      await page.evaluate('document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\').focus();')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\'))')
      // Open Edit ticket form to inspect the unlisted assignee select.
      await click(page, '[data-action="toggle-edit-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="assigneeId"][data-key="DEMO-1"]\'))')

      // Item 4: current assignee missing from list is shown instead of Unassigned.
      const assigneeVal = await page.evaluate<{ value: string; label: string }>(`
        (() => {
          const sel = document.querySelector('[data-write-field="assigneeId"][data-key="DEMO-1"]');
          return { value: sel.value, label: sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : '' };
        })()
      `)
      assert.equal(assigneeVal.value, '777')
      assert.equal(assigneeVal.label, 'Ghost Person')

      // Item 2: poll preserves focus, caret in middle of text, and text composition while unread badge updates.
      await page.evaluate(`
        window.__taRef = document.querySelector('[data-write-field="comment"][data-key="DEMO-1"]');
        window.__taRef.focus();
        window.__taRef.value = 'Hello world';
        window.__taRef.setSelectionRange(5, 5);
        window.__taRef.dispatchEvent(new Event('input', { bubbles: true }));
      `)
      const updatedSnap = makeSnapshot({
        ...snap,
        revision: 2,
        unreadCount: 1,
        events: [{
          id: 'ev-new-unread',
          provider: 'kerjan',
          ticketKey: 'DEMO-1',
          kind: 'comment',
          title: 'Peer reply',
          author: 'Sari',
          subtitle: 'Sari · DEMO-1',
          body: 'New incoming comment',
          timestamp: Date.now(),
          unread: true,
          isBaseline: false,
          correlation: { status: 'cocok', reason: 'r' }
        }]
      })
      await emitSnapshot(page, updatedSnap)
      const afterTaPoll = await page.evaluate<{ sameNode: boolean; focused: boolean; start: number; end: number; value: string; badge: string }>(`
        (() => {
          const ta = document.querySelector('[data-write-field="comment"][data-key="DEMO-1"]');
          const b = document.querySelector('#tab-activity .num');
          return {
            sameNode: ta === window.__taRef,
            focused: document.activeElement === ta,
            start: ta.selectionStart,
            end: ta.selectionEnd,
            value: ta.value,
            badge: b ? b.textContent : ''
          };
        })()
      `)
      assert.equal(afterTaPoll.sameNode, true)
      assert.equal(afterTaPoll.focused, true)
      assert.equal(afterTaPoll.start, 5)
      assert.equal(afterTaPoll.end, 5)
      assert.equal(afterTaPoll.value, 'Hello world')
      assert.equal(afterTaPoll.badge, '1')

      // Item 2: poll keeps exact status <select> node focused (does not close open select).
      await page.evaluate(`
        window.__selRef = document.querySelector('#writeStatusSel');
        window.__selRef.focus();
      `)
      await emitSnapshot(page, { ...updatedSnap, revision: 3 })
      const afterSelPoll = await page.evaluate<{ sameNode: boolean; focused: boolean }>(`
        (() => ({
          sameNode: document.querySelector('#writeStatusSel') === window.__selRef,
          focused: document.activeElement === window.__selRef
        }))()
      `)
      assert.equal(afterSelPoll.sameNode, true)
      assert.equal(afterSelPoll.focused, true)

      // Item 6: keyboard navigation & save & cancel (Tab between fields, Enter to save comment, cancel Done confirm).
      await page.evaluate('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\').focus();')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      assert.equal(await page.evaluate<string>('document.activeElement.getAttribute("data-action")'), 'submit-write-comment')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await waitFor(page, 'window.__saved.length === 1')
      assert.equal(await page.evaluate<string>('window.__saved[0].body'), 'Hello world')

      // Cancel Done confirmation via keyboard.
      await selectValue(page, 'writeStatusSel', 'done')
      await click(page, '[data-action="submit-write-status"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="cancel-status-done"]\'))')
      await page.evaluate('document.querySelector(\'[data-action="cancel-status-done"]\').focus();')
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await waitFor(page, '!document.querySelector(\'[data-action="cancel-status-done"]\')')
    } finally {
      await page.close()
    }
  })

  test('switching tabs (click, active tab click, arrow keys) closes detail pane across all 5 tabs at 1000 and 340 px and keeps drafts with Draft badge', async () => {
    const snap = makeSnapshot({
      settings: { ...makeSnapshot().settings, allowTicketWrites: true },
      tickets: [
        { key: 'DEMO-1', title: 'Ticket One', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: Date.now() }
      ]
    })
    const scenario = `
      window.__handlers['delivery.getWorkView'] = async function (input) {
        return {
          ok: true,
          view: input.view,
          mode: 'live',
          fetchedAt: Date.now(),
          columns: [
            { id: 'todo', label: 'To do', tickets: [] },
            { id: 'in_progress', label: 'In progress', tickets: [{ key: 'DEMO-1', title: 'Ticket One', state: 'in_progress', statusBucket: 'in_progress', provider: 'kerjan', tone: 'blue', updatedAt: Date.now() }] }
          ],
          tickets: [{ key: 'DEMO-1', title: 'Ticket One', state: 'in_progress', statusBucket: 'in_progress', provider: 'kerjan', tone: 'blue', updatedAt: Date.now() }],
          sprints: [],
          notices: [],
          truncated: false
        };
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true,
          provider: 'kerjan',
          key: input.ticketKey,
          mode: 'live',
          statusOptions: [],
          canChangeStatus: false,
          canComment: true,
          canEdit: false,
          ticket: { key: input.ticketKey, provider: 'kerjan', title: 'Ticket One', description: '', descriptionEditable: false, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: Date.now() },
          assignees: [],
          binding: { provider: 'kerjan', ticketKey: input.ticketKey, baseUrl: 'https://kerjan.example.invalid/mcp', tokenHash: 'h1' }
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      const tabs = ['inbox', 'board', 'sprint', 'backlog', 'activity'] as const
      for (const width of [1000, 340]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
        await click(page, '#tab-inbox')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\'))')

        // Click every tab while detail is open -> closes detail and clears selection.
        for (const t of tabs) {
          await click(page, '#tab-inbox')
          await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\'))')
          await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
          await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "flex"')
          await click(page, `#tab-${t}`)
          await waitFor(page, `document.querySelector("#tab-${t}").getAttribute("aria-selected") === "true" && getComputedStyle(document.querySelector(".detail")).display === "none"`, 3000)
          assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none', `width=${width} click tab=${t} must close detail`)
        }

        // ArrowRight from Inbox with detail open closes detail and moves to Board.
        await click(page, '#tab-inbox')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\'))')
        await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
        await waitFor(page, 'getComputedStyle(document.querySelector(".detail")).display === "flex"')
        await page.evaluate('document.getElementById("tab-inbox").focus();')
        await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
        await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
        await waitFor(page, 'document.querySelector("#tab-board").getAttribute("aria-selected") === "true" && getComputedStyle(document.querySelector(".detail")).display === "none"')
        assert.equal(await page.evaluate<string>('getComputedStyle(document.querySelector(".detail")).display'), 'none', `width=${width} ArrowRight must close detail`)
      }

      // Unsaved draft: switching tabs never blocks, shows Draft badge on row and board card, and draft survives on reopen.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '#tab-inbox')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\'))')
      await page.evaluate(`
        const ta = document.querySelector('[data-write-field="comment"][data-key="DEMO-1"]');
        ta.value = 'Keep me on tab switch';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      `)
      await click(page, '#tab-board')
      await waitFor(page, 'document.querySelector("#tab-board").getAttribute("aria-selected") === "true" && getComputedStyle(document.querySelector(".detail")).display === "none"')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-draft-badge="DEMO-1"]\'))')
      await click(page, '#tab-inbox')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-draft-badge="DEMO-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="DEMO-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\'))')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\').value'), 'Keep me on tab switch')
    } finally {
      await page.close()
    }
  })

  test('unsent draft inside Orca-like <iframe sandbox="allow-scripts"> never locks tab or ticket switching, shows Draft badge, and preserves text', async () => {
    const snap = makeSnapshot({
      settings: { ...makeSnapshot().settings, allowTicketWrites: true },
      tickets: [
        { key: 'DEMO-1', title: 'Ticket One', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: Date.now() },
        { key: 'DEMO-2', title: 'Ticket Two', state: 'todo', provider: 'kerjan', statusBucket: 'todo', tone: 'gray', repo: '', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: Date.now() - 1000 }
      ]
    })
    const htmlRaw = readFileSync(resolve(ROOT, 'src/panel/index.html'), 'utf8')
    const cssRaw = readFileSync(resolve(ROOT, 'src/panel/styles.css'), 'utf8')
    const jsRaw = readFileSync(resolve(ROOT, 'src/panel/app.js'), 'utf8')
    const bridgeJs = `
      window.addEventListener('message', function (ev) {
        if (!ev.data || ev.data.type !== 'dd-test-eval') return;
        let ok = true, result = null, error = null;
        try { result = (0, eval)(ev.data.code); } catch (e) { ok = false; error = String(e); }
        parent.postMessage({ type: 'dd-test-res', id: ev.data.id, ok, result, error }, '*');
      });
    `
    const scenarioJs = `
      window.__sent = [];
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true,
          provider: 'kerjan',
          key: input.ticketKey,
          mode: 'live',
          statusOptions: [],
          canChangeStatus: false,
          canComment: true,
          canEdit: false,
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: '', descriptionEditable: false, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: Date.now() },
          assignees: [],
          binding: { provider: 'kerjan', ticketKey: input.ticketKey, baseUrl: 'https://kerjan.example.invalid/mcp', tokenHash: 'h1' }
        };
      };
      window.__handlers['delivery.addTicketComment'] = async function (input) {
        window.__sent.push(input.body);
        return { ok: true, message: 'Comment added.' };
      };
    `
    const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script')
    const srcdoc = htmlRaw
      .replace(/<link[^>]*styles\.css[^>]*>/i, () => `<style>${cssRaw}</style>`)
      .replace(/<script[^>]*app\.js[^>]*><\/script>/i, () =>
        `<script>${safeScript(makeInjection(snap, scenarioJs))}</script>` +
        `<script>${safeScript(bridgeJs)}</script>` +
        `<script>${safeScript(jsRaw)}</script>`
      )
    const hostHtml = `<!doctype html><html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="width:1000px;height:800px;border:0"></iframe><script>
      const f = document.getElementById('f');
      window.__results = {};
      window.__seq = 0;
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'dd-test-res') window.__results[ev.data.id] = ev.data;
      });
      window.__sendEval = (code) => {
        const id = ++window.__seq;
        f.contentWindow.postMessage({ type: 'dd-test-eval', id, code }, '*');
        return id;
      };
      f.srcdoc = ${safeScript(JSON.stringify(srcdoc))};
    </script></body></html>`

    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
    const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
    const cdp = new CdpClient(info.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Page.navigate', { url: 'about:blank' })
    const ft = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
    await cdp.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: hostHtml })

    const evalInFrame = async <T = unknown>(code: string): Promise<T> => {
      const id = await cdp.evaluate<number>(`window.__sendEval(${JSON.stringify(code)})`)
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const r = await cdp.evaluate<{ ok: boolean; result: T; error: string | null } | null>(`window.__results[${id}] || null`)
        if (r) {
          if (!r.ok) throw new Error(r.error || 'frame eval failed')
          return r.result
        }
        await sleep(20)
      }
      throw new Error('frame eval timeout: ' + code.slice(0, 80))
    }
    const waitFrame = async (expr: string) => {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        if (await evalInFrame<boolean>(`Boolean(${expr})`)) return
        await sleep(25)
      }
      throw new Error('frame waitFor timeout: ' + expr)
    }

    try {
      await waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\')')
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\').click()')
      await waitFrame('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\')')
      await evalInFrame(`
        const ta = document.querySelector('[data-write-field="comment"][data-key="DEMO-1"]');
        ta.value = 'Keep in sandboxed iframe';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      `)

      // Switch tab (no window.confirm stubbed — native confirm returns false inside sandbox="allow-scripts"!).
      await evalInFrame('document.querySelector("#tab-activity").click()')
      await waitFrame('document.querySelector("#tab-activity").getAttribute("aria-selected") === "true" && getComputedStyle(document.querySelector(".detail")).display === "none"')

      // Back to Inbox -> Draft badge is shown on DEMO-1.
      await evalInFrame('document.querySelector("#tab-inbox").click()')
      await waitFrame('document.querySelector(\'[data-draft-badge="DEMO-1"]\')')

      // Open DEMO-2 -> switches cleanly without getting stuck on DEMO-1.
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-2"]\').click()')
      await waitFrame('document.querySelector(".detail h2") && document.querySelector(".detail h2").textContent.includes("Ticket Two")')

      // Come back to DEMO-1 -> unsent comment text is still there.
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="DEMO-1"]\').click()')
      await waitFrame('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\')')
      const kept = await evalInFrame<string>('document.querySelector(\'[data-write-field="comment"][data-key="DEMO-1"]\').value')
      assert.equal(kept, 'Keep in sandboxed iframe')

      // Sending clears the Draft badge.
      await evalInFrame('document.querySelector(\'[data-action="submit-write-comment"][data-key="DEMO-1"]\').click()')
      await waitFrame('!document.querySelector(\'[data-draft-badge="DEMO-1"]\')')
    } finally {
      cdp.close()
      await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
    }
  })

  test('Update available mark and Settings header dot render cleanly at 1000 and 340 px inside sandboxed iframe, with version-built link', async () => {
    const htmlRaw = readFileSync(resolve(ROOT, 'src/panel/index.html'), 'utf8')
    const cssRaw = readFileSync(resolve(ROOT, 'src/panel/styles.css'), 'utf8')
    const jsRaw = readFileSync(resolve(ROOT, 'src/panel/app.js'), 'utf8')
    const bridgeJs = `
      window.addEventListener('message', function (ev) {
        if (!ev.data || ev.data.type !== 'dd-test-eval') return;
        let ok = true, result = null, error = null;
        try { result = (0, eval)(ev.data.code); } catch (e) { ok = false; error = String(e); }
        parent.postMessage({ type: 'dd-test-res', id: ev.data.id, ok, result, error }, '*');
      });
    `
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, checkForUpdates: true },
      updateAvailable: {
        version: '0.3.8',
        tag: 'v0.3.8',
        url: 'https://evil.example.invalid/should-not-be-used'
      }
    })
    const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script')
    const srcdoc = htmlRaw
      .replace(/<link[^>]*styles\.css[^>]*>/i, () => `<style>${cssRaw}</style>`)
      .replace(/<script[^>]*app\.js[^>]*><\/script>/i, () =>
        `<script>${safeScript(makeInjection(snap, 'window.__openedUrls = []; window.orca.shell.openExternal = async (u) => { window.__openedUrls.push(u); return { opened: true }; };'))}</script>` +
        `<script>${safeScript(bridgeJs)}</script>` +
        `<script>${safeScript(jsRaw)}</script>`
      )
    const hostHtml = `<!doctype html><html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="width:1000px;height:800px;border:0"></iframe><script>
      const f = document.getElementById('f');
      window.__results = {};
      window.__seq = 0;
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'dd-test-res') window.__results[ev.data.id] = ev.data;
      });
      window.__sendEval = (code) => {
        const id = ++window.__seq;
        f.contentWindow.postMessage({ type: 'dd-test-eval', id, code }, '*');
        return id;
      };
      f.srcdoc = ${safeScript(JSON.stringify(srcdoc))};
    </script></body></html>`

    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
    const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
    const cdp = new CdpClient(info.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Page.navigate', { url: 'about:blank' })
    const ft = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
    await cdp.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: hostHtml })

    const evalInFrame = async <T = unknown>(code: string): Promise<T> => {
      const id = await cdp.evaluate<number>(`window.__sendEval(${JSON.stringify(code)})`)
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const r = await cdp.evaluate<{ ok: boolean; result: T; error: string | null } | null>(`window.__results[${id}] || null`)
        if (r) {
          if (!r.ok) throw new Error(r.error || 'frame eval failed')
          return r.result
        }
        await sleep(20)
      }
      throw new Error('frame eval timeout: ' + code.slice(0, 80))
    }
    const waitFrame = async (expr: string) => {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        if (await evalInFrame<boolean>(`Boolean(${expr})`)) return
        await sleep(25)
      }
      throw new Error('frame waitFor timeout: ' + expr)
    }

    try {
      await waitFrame('document.querySelector(\'[data-action="open-settings"]\')')
      const headerState = await evalInFrame<{ aria: string | null; hasDot: boolean; overflow: boolean }>(`(() => {
        const btn = document.querySelector('[data-action="open-settings"]');
        return {
          aria: btn.getAttribute('aria-label'),
          hasDot: Boolean(btn.querySelector('[data-update-dot="true"]')),
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1
        };
      })()`)
      assert.equal(headerState.hasDot, true)
      assert.equal(headerState.aria, 'Settings (update available: v0.3.8)')
      assert.equal(headerState.overflow, false)

      await evalInFrame('document.querySelector(\'[data-action="open-settings"]\').click()')
      await waitFrame('document.querySelector(\'[data-update-mark="true"]\')')

      for (const width of [1000, 340]) {
        await cdp.evaluate(`document.getElementById('f').style.width = '${width}px'`)
        await sleep(80)
        const check = await evalInFrame<{
          mark: string
          notice: string
          linkUrl: string | null
          overflow: boolean
          drawerOverflow: boolean
          hasCheckbox: boolean
        }>(`(() => {
          const mark = document.querySelector('[data-update-mark="true"]').textContent.trim();
          const notice = document.querySelector('[data-update-notice="true"]').textContent;
          const btn = document.querySelector('[data-update-notice="true"] [data-action="open-external"]');
          const drawer = document.querySelector('.drawer');
          return {
            mark,
            notice,
            linkUrl: btn ? btn.getAttribute('data-url') : null,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            drawerOverflow: drawer ? drawer.scrollWidth > drawer.clientWidth + 1 : false,
            hasCheckbox: Boolean(document.querySelector('input[data-setting="checkForUpdates"]'))
          };
        })()`)
        assert.equal(check.mark, 'Update available: v0.3.8')
        assert.ok(check.notice.includes('Orca installs updates from its catalog. To update now: Orca Settings > Plugins > Delivery Desk > Check for update. A new version can take a while to appear there.'))
        assert.equal(check.linkUrl, 'https://github.com/oddieradhie/orca-delivery-desk/releases/tag/v0.3.8')
        assert.equal(check.overflow, false, `horizontal overflow at ${width}px`)
        assert.equal(check.drawerOverflow, false, `drawer overflow at ${width}px`)
        assert.equal(check.hasCheckbox, true)
      }

      // Clicking "What's new" opens the version-built release URL through openExternal.
      await evalInFrame('document.querySelector(\'[data-update-notice="true"] [data-action="open-external"]\').click()')
      await waitFrame('window.__openedUrls.length === 1')
      const opened = await evalInFrame<string[]>('window.__openedUrls')
      assert.deepEqual(opened, ['https://github.com/oddieradhie/orca-delivery-desk/releases/tag/v0.3.8'])
    } finally {
      cdp.close()
      await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
    }
  })

  test('ticket detail v0.3.2 in sandboxed iframe: full description & comments, Edit ticket toggle, comment box below comments, draft/focus/caret/scroll kept across broadcast, late response dropped, Board & Inbox, 340 px', async () => {
    const htmlRaw = readFileSync(resolve(ROOT, 'src/panel/index.html'), 'utf8')
    const cssRaw = readFileSync(resolve(ROOT, 'src/panel/styles.css'), 'utf8')
    const jsRaw = readFileSync(resolve(ROOT, 'src/panel/app.js'), 'utf8')
    const bridgeJs = `
      window.addEventListener('message', function (ev) {
        if (!ev.data || ev.data.type !== 'dd-test-eval') return;
        let ok = true, result = null, error = null;
        try { result = (0, eval)(ev.data.code); } catch (e) { ok = false; error = String(e); }
        parent.postMessage({ type: 'dd-test-res', id: ev.data.id, ok, result, error }, '*');
      });
    `
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, allowTicketWrites: true, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      tickets: [
        { key: 'TK-1', title: 'Ticket One', state: 'In progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now },
        { key: 'TK-2', title: 'Ticket Two', state: 'To do', provider: 'kerjan', statusBucket: 'todo', tone: 'gray', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 1000 }
      ],
      events: [
        { id: 'kerjan:comment:TK-1:c2', provider: 'kerjan', ticketKey: 'TK-1', kind: 'comment', title: 'New comment', author: 'Sarah', subtitle: 's', body: 'Second comment', stateLabel: 'In progress', stateTone: 'blue', timestamp: now, unread: true, isBaseline: false, correlation: { status: 'cocok', reason: 'r' } }
      ]
    })
    const scenarioJs = `
      window.__resolveLateA = null;
      window.__detailCalls = [];
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        window.__detailCalls.push(input.ticketKey);
        if (input.ticketKey === 'TK-1' && window.__delayA) {
          return new Promise((resolve) => { window.__resolveLateA = resolve; });
        }
        if (input.ticketKey === 'TK-2') {
          return Promise.resolve({
            ok: true, mode: 'live', ticketKey: 'TK-2', provider: 'kerjan',
            description: 'DESC_FOR_TK2',
            comments: [{ id: 't2c1', author: 'Ben', createdAt: ${now - 5000}, body: 'Comment on TK-2' }],
            totalComments: 1
          });
        }
        return Promise.resolve({
          ok: true, mode: 'live', ticketKey: 'TK-1', provider: 'kerjan',
          description: 'FULL_DESCRIPTION_LINE_1\\nhttps://example.invalid/' + 'a'.repeat(45),
          comments: [
            { id: 'c1', author: 'Alex Rivera', createdAt: ${now - 10000}, body: 'First comment body' },
            { id: 'c2', author: 'Sarah Chen', createdAt: ${now - 2000}, body: 'Second comment body\\nwith break' }
          ],
          totalComments: 2
        });
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true, binding: 'b1', mode: 'live',
          canChangeStatus: true, statusOptions: [{ id: 'todo', label: 'To do', category: 'todo' }],
          canComment: true, canEdit: true, assignees: [{ id: '1', name: 'Alex Rivera' }],
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'Initial desc', descriptionEditable: true, state: 'in_progress', estimate: 2, estimateSupported: true, assigneeId: '1', assigneeSupported: true, unassignAllowed: false, updatedAt: ${now} }
        };
      };
      window.__handlers['delivery.getWorkView'] = async function () {
        const rows = window.__snapshot.tickets.map((t) => Object.assign({}, t, { assignedToMe: true }));
        return {
          view: 'board', source: 'all', assignedToMe: true, generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [], tickets: rows, totalCount: rows.length, truncated: false }],
          sprints: [], tickets: rows, totalCount: rows.length, truncated: false
        };
      };
    `
    const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script')
    const srcdoc = htmlRaw
      .replace(/<link[^>]*styles\.css[^>]*>/i, () => `<style>${cssRaw}</style>`)
      .replace(/<script[^>]*app\.js[^>]*><\/script>/i, () =>
        `<script>${safeScript(makeInjection(snap, scenarioJs))}</script>` +
        `<script>${safeScript(bridgeJs)}</script>` +
        `<script>${safeScript(jsRaw)}</script>`
      )
    const hostHtml = `<!doctype html><html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="width:1000px;height:800px;border:0"></iframe><script>
      const f = document.getElementById('f');
      window.__results = {};
      window.__seq = 0;
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'dd-test-res') window.__results[ev.data.id] = ev.data;
      });
      window.__sendEval = (code) => {
        const id = ++window.__seq;
        f.contentWindow.postMessage({ type: 'dd-test-eval', id, code }, '*');
        return id;
      };
      f.srcdoc = ${safeScript(JSON.stringify(srcdoc))};
    </script></body></html>`

    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
    const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
    const cdp = new CdpClient(info.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Page.navigate', { url: 'about:blank' })
    const ft = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
    await cdp.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: hostHtml })

    const evalInFrame = async <T = unknown>(code: string): Promise<T> => {
      const id = await cdp.evaluate<number>(`window.__sendEval(${JSON.stringify(code)})`)
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const r = await cdp.evaluate<{ ok: boolean; result: T; error: string | null } | null>(`window.__results[${id}] || null`)
        if (r) {
          if (!r.ok) throw new Error(r.error || 'frame eval failed')
          return r.result
        }
        await sleep(20)
      }
      throw new Error('frame eval timeout: ' + code.slice(0, 80))
    }
    const waitFrame = async (expr: string) => {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        if (await evalInFrame<boolean>(`Boolean(${expr})`)) return
        await sleep(25)
      }
      throw new Error('frame waitFor timeout: ' + expr)
    }

    try {
      // 1. Open TK-1 from Inbox: all comments shown, no redundant event card, Edit form closed, no Load controls, comment box below comments.
      await waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
      await waitFrame('document.querySelectorAll(".detail-comment").length === 2')
      const layout = await evalInFrame<{
        authors: string[]
        hasEventCard: boolean
        editFormOpen: boolean
        hasLoadControls: boolean
        commentBoxBelowComments: boolean
      }>(`(() => {
        const commentsBox = document.querySelector('[data-detail-comments="true"]');
        const composer = document.querySelector('[data-comment-box="TK-1"]');
        return {
          authors: Array.from(document.querySelectorAll('.detail-comment-author')).map(e => e.textContent.trim()),
          hasEventCard: Boolean(document.querySelector('.detail .event')),
          editFormOpen: Boolean(document.querySelector('[data-write-panel="TK-1"]')),
          hasLoadControls: document.body.textContent.includes('Load controls'),
          commentBoxBelowComments: Boolean(commentsBox && composer && (commentsBox.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING))
        };
      })()`)
      assert.deepEqual(layout.authors, ['Alex Rivera', 'Sarah Chen'])
      assert.equal(layout.hasEventCard, false)
      assert.equal(layout.editFormOpen, false)
      assert.equal(layout.hasLoadControls, false)
      assert.equal(layout.commentBoxBelowComments, true)

      // 2. Typing safety: focus, caret, draft, and scroll survive a broadcast.
      await cdp.evaluate(`document.getElementById('f').focus()`)
      await evalInFrame(`
        window.focus();
        const db = document.querySelector('.detailbody');
        db.scrollTop = 40;
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.focus();
        ta.value = 'Draft comment here';
        ta.setSelectionRange(5, 5);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        window.__emitPlugin('delivery.state', Object.assign({}, window.__snapshot, { revision: 99 }));
      `)
      await sleep(60)
      const afterBroadcast = await evalInFrame<{ activeTag: string; focused: boolean; val: string; pos: number; scrollTop: number }>(`(() => {
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        return {
          activeTag: document.activeElement ? (document.activeElement.tagName + ':' + (document.activeElement.getAttribute && document.activeElement.getAttribute('data-write-field'))) : 'none',
          focused: document.activeElement === ta,
          val: ta ? ta.value : '',
          pos: ta ? ta.selectionStart : -1,
          scrollTop: document.querySelector('.detailbody').scrollTop
        };
      })()`)
      assert.equal(afterBroadcast.focused, true, 'active=' + afterBroadcast.activeTag)
      assert.equal(afterBroadcast.val, 'Draft comment here')
      assert.equal(afterBroadcast.pos, 5)
      assert.equal(afterBroadcast.scrollTop, 40)

      // 3. Open Edit ticket -> edit -> Cancel keeps draft and shows Draft badge.
      await evalInFrame('document.querySelector(\'[data-action="toggle-edit-ticket"][data-key="TK-1"]\').click()')
      await waitFrame('document.querySelector(\'[data-write-field="title"][data-key="TK-1"]\')')
      await evalInFrame(`
        const inp = document.querySelector('[data-write-field="title"][data-key="TK-1"]');
        inp.value = 'Modified title draft';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-action="cancel-edit-ticket"][data-key="TK-1"]').click();
      `)
      await waitFrame('!document.querySelector(\'[data-write-panel="TK-1"]\')')
      const draftVisible = await evalInFrame<boolean>('Boolean(document.querySelector(\'[data-draft-badge="TK-1"]\'))')
      assert.equal(draftVisible, true)

      // 4. Late answer dropped when switching tickets quickly.
      await evalInFrame('window.__delayA = true; document.querySelector(\'[data-action="retry-ticket-detail"][data-key="TK-1"]\')?.click() || document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click();')
      await sleep(30)
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-2"]\').click()')
      await waitFrame('document.querySelector(".detail").textContent.includes("DESC_FOR_TK2")')
      await evalInFrame('if (window.__resolveLateA) window.__resolveLateA({ ok: true, mode: "live", ticketKey: "TK-1", provider: "kerjan", description: "STALE_TK1_LEAK", comments: [] });')
      await sleep(50)
      const detailText = await evalInFrame<string>('document.querySelector(".detail").textContent')
      assert.ok(detailText.includes('DESC_FOR_TK2'))
      assert.equal(detailText.includes('STALE_TK1_LEAK'), false)

      // 5. Open from Board and check 340 px overflow.
      await evalInFrame('document.querySelector("#tab-board").click()')
      await waitFrame('document.querySelector(\'.work-card[data-key="TK-1"]\')')
      await cdp.evaluate(`document.getElementById('f').style.width = '340px'`)
      await evalInFrame('window.__delayA = false; document.querySelector(\'.work-card[data-key="TK-1"]\').click()')
      await waitFrame('document.querySelector(".detail").textContent.includes("FULL_DESCRIPTION_LINE_1")')
      const narrowOverflow = await evalInFrame<boolean>('document.documentElement.scrollWidth > window.innerWidth + 1')
      assert.equal(narrowOverflow, false)

      // 6. Updates off shows hint and Open Settings button.
      await evalInFrame(`
        window.__emitPlugin('delivery.state', Object.assign({}, window.__snapshot, {
          settings: Object.assign({}, window.__snapshot.settings, { allowTicketWrites: false })
        }));
      `)
      await waitFrame('document.querySelector(\'[data-comment-disabled="true"]\')')
    } finally {
      cdp.close()
      await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
    }
  })

  test('replacing or deleting a token clears only that provider detail, drops late old-token answer, reloads write controls, keeps drafts, and ignores failed save', async () => {
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        allowTicketWrites: true,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        jiraEnabled: true,
        jiraUrl: 'https://team.atlassian.net',
        jiraEmail: 'user@example.invalid',
        jiraProjects: 'SYN'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: true, linear: false, github: false }
      },
      tickets: [
        { key: 'TK-1', title: 'Kerjan One', state: 'In progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now },
        { key: 'JIRA:SYN-1', title: 'Jira One', state: 'In progress', provider: 'jira', statusBucket: 'in_progress', tone: 'blue', repo: 'SYN', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 1000 }
      ]
    })
    const scenario = `
      window.__detailCalls = [];
      window.__metaCalls = [];
      window.__tokenMode = 'old';
      window.__failSave = false;
      window.__holdOld = false;
      window.__resolveOld = null;
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        window.__detailCalls.push({ key: input.ticketKey, mode: window.__tokenMode });
        if (input.ticketKey === 'JIRA:SYN-1') {
          return Promise.resolve({ ok: true, mode: 'live', ticketKey: 'JIRA:SYN-1', provider: 'jira', description: 'JIRA_KEEP_ME', comments: [], totalComments: 0 });
        }
        if (window.__holdOld) {
          window.__holdOld = false;
          return new Promise((resolve) => { window.__resolveOld = resolve; });
        }
        const desc = window.__tokenMode === 'new' ? 'NEW_TOKEN_DETAIL' : 'OLD_TOKEN_DETAIL';
        return Promise.resolve({ ok: true, mode: 'live', ticketKey: 'TK-1', provider: 'kerjan', description: desc, comments: [], totalComments: 0 });
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        window.__metaCalls.push({ key: input.ticketKey, mode: window.__tokenMode });
        return {
          ok: true, binding: 'b-' + window.__tokenMode, mode: 'live',
          canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
          ticket: { key: input.ticketKey, provider: input.ticketKey.startsWith('JIRA:') ? 'jira' : 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
        };
      };
      window.__handlers['delivery.saveSecret'] = async function () {
        if (window.__failSave) return { ok: false, code: 'failed', message: 'Keyring rejected token.' };
        window.__tokenMode = 'new';
        return { ok: true, message: 'Token saved.', secretStatus: window.__snapshot.secretStatus };
      };
      window.__handlers['delivery.deleteSecret'] = async function () {
        return { ok: true, message: 'Token removed.', secretStatus: { protection: 'os-keyring', configured: Object.assign({}, window.__snapshot.secretStatus.configured, { kerjan: false }) } };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      // 1. Open Kerjan ticket TK-1, type comment + edit drafts.
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'document.querySelector(".detail").textContent.includes("OLD_TOKEN_DETAIL")')
      await waitFor(page, 'window.__metaCalls.length === 1')
      await page.evaluate(`
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.value = 'Keep my comment draft';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      `)
      await click(page, '[data-action="toggle-edit-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="title"][data-key="TK-1"]\'))')
      await page.evaluate(`
        const ti = document.querySelector('[data-write-field="title"][data-key="TK-1"]');
        ti.value = 'Keep my title draft';
        ti.dispatchEvent(new Event('input', { bubbles: true }));
      `)

      // 2. Failed saveSecret changes nothing (OLD_TOKEN_DETAIL stays).
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector("#settings-head-kerjan"))')
      await click(page, '#settings-head-kerjan')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-input="kerjan"]\'))')
      await page.evaluate(`(() => {
        window.__failSave = true;
        const inp = document.querySelector('[data-secret-input="kerjan"]');
        inp.value = 'bad-tok';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-secret"][data-provider="kerjan"]')
      await waitFor(page, 'document.body.textContent.includes("Keyring rejected token.")')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".detail").textContent.includes("OLD_TOKEN_DETAIL")'), true)
      assert.equal(await page.evaluate<number>('window.__metaCalls.length'), 1)

      // 3. Successful saveSecret replaces token -> old text gone, write controls reloaded, drafts kept!
      await page.evaluate(`(() => {
        window.__failSave = false;
        const inp = document.querySelector('[data-secret-input="kerjan"]');
        inp.value = 'new-tok';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-secret"][data-provider="kerjan"]')
      await waitFor(page, 'document.querySelector(".detail").textContent.includes("NEW_TOKEN_DETAIL")')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".detail").textContent.includes("OLD_TOKEN_DETAIL")'), false)
      assert.equal(await page.evaluate<number>('window.__metaCalls.length'), 2)
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\').value'), 'Keep my comment draft')
      assert.equal(await page.evaluate<string>('document.querySelector(\'[data-write-field="title"][data-key="TK-1"]\').value'), 'Keep my title draft')

      // 4. Delete Kerjan token clears Kerjan detail immediately while Jira ticket detail stays untouched.
      await click(page, '[data-action="close-layer"]')
      await click(page, '[data-action="choose-ticket"][data-key="JIRA:SYN-1"]')
      await waitFor(page, 'document.querySelector(".detail").textContent.includes("JIRA_KEEP_ME")')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="delete-secret"][data-provider="kerjan"]\'))')
      await click(page, '[data-action="delete-secret"][data-provider="kerjan"]')
      await waitFor(page, 'document.body.textContent.includes("Token removed.")')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".detail").textContent.includes("JIRA_KEEP_ME")'), true)

      // 5. Late answer from an in-flight old-token detail request is dropped after saveSecret.
      await click(page, '[data-action="close-layer"]')
      await page.evaluate('window.__holdOld = true; window.__tokenMode = "old";')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(window.__resolveOld)')
      await click(page, '[data-action="open-settings"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-secret-input="kerjan"]\'))')
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-secret-input="kerjan"]');
        inp.value = 'newer-tok';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="save-secret"][data-provider="kerjan"]')
      await waitFor(page, 'document.querySelector(".detail").textContent.includes("NEW_TOKEN_DETAIL")')
      await page.evaluate('window.__resolveOld({ ok: true, mode: "live", ticketKey: "TK-1", provider: "kerjan", description: "STALE_OLD_TOKEN_LEAK", comments: [], totalComments: 0 });')
      await sleep(50)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".detail").textContent.includes("NEW_TOKEN_DETAIL")'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".detail").textContent.includes("STALE_OLD_TOKEN_LEAK")'), false)
    } finally {
      await page.close()
    }
  })

  test('comment controls lifecycle in sandboxed iframe: turn updates on in Settings, replace token while loading, change URL while loading, failed controls Retry without loop, plain broadcasts add no requests', async () => {
    const htmlRaw = readFileSync(resolve(ROOT, 'src/panel/index.html'), 'utf8')
    const cssRaw = readFileSync(resolve(ROOT, 'src/panel/styles.css'), 'utf8')
    const jsRaw = readFileSync(resolve(ROOT, 'src/panel/app.js'), 'utf8')
    const bridgeJs = `
      window.addEventListener('message', function (ev) {
        if (!ev.data || ev.data.type !== 'dd-test-eval') return;
        let ok = true, result = null, error = null;
        try { result = (0, eval)(ev.data.code); } catch (e) { ok = false; error = String(e); }
        parent.postMessage({ type: 'dd-test-res', id: ev.data.id, ok, result, error }, '*');
      });
    `
    const now = Date.now()
    const makeFrameSnap = (allowTicketWrites: boolean, kerjanUrl: string) => makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        allowTicketWrites,
        kerjanEnabled: true,
        kerjanUrl
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      },
      tickets: [
        { key: 'TK-1', title: 'Kerjan One', state: 'In progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now }
      ]
    })
    const openSandboxed = async (initialSnap: ReturnType<typeof makeSnapshot>) => {
      const scenarioJs = `
        window.__detailCalls = [];
        window.__metaCalls = [];
        window.__sentComments = [];
        window.__holdDetail = false;
        window.__holdMeta = false;
        window.__failMeta = false;
        window.__detailResolvers = [];
        window.__metaResolvers = [];
        window.__tokenVer = 'v1';
        window.__handlers['delivery.getState'] = async function () {
          return JSON.parse(JSON.stringify(window.__snapshot));
        };
        window.__handlers['delivery.getTicketDetail'] = function (input) {
          const url = window.__snapshot.settings.kerjanUrl;
          window.__detailCalls.push({ key: input.ticketKey, url, ver: window.__tokenVer });
          if (window.__holdDetail) {
            return new Promise((resolve) => { window.__detailResolvers.push({ resolve, url, ver: window.__tokenVer }); });
          }
          return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'DESC_' + url + '_' + window.__tokenVer, comments: [], totalComments: 0, updatedAt: ${now} });
        };
        window.__handlers['delivery.getTicketWriteMeta'] = function (input) {
          const url = window.__snapshot.settings.kerjanUrl;
          const ver = window.__tokenVer;
          window.__metaCalls.push({ key: input.ticketKey, url, ver });
          if (window.__holdMeta) {
            return new Promise((resolve) => { window.__metaResolvers.push({ resolve, url, ver }); });
          }
          if (window.__failMeta) {
            return Promise.resolve({ ok: false, code: 'failed', message: 'Controls temporarily unavailable.', canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: 'live' });
          }
          return Promise.resolve({
            ok: true, binding: 'b-' + url + '-' + ver, mode: 'live',
            canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
            ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
          });
        };
        window.__handlers['delivery.addTicketComment'] = async function (input) {
          window.__sentComments.push(input);
          return { ok: true, message: 'Comment added.' };
        };
        window.__handlers['delivery.saveSecret'] = async function () {
          window.__tokenVer = 'v2';
          return { ok: true, message: 'Token saved.', secretStatus: window.__snapshot.secretStatus };
        };
        window.__handlers['delivery.updateSettings'] = async function (patch) {
          window.__snapshot = Object.assign({}, window.__snapshot, {
            settings: Object.assign({}, window.__snapshot.settings, patch)
          });
          return { ok: true, message: 'Settings saved.', snapshot: JSON.parse(JSON.stringify(window.__snapshot)) };
        };
      `
      const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script')
      const srcdoc = htmlRaw
        .replace(/<link[^>]*styles\.css[^>]*>/i, () => `<style>${cssRaw}</style>`)
        .replace(/<script[^>]*app\.js[^>]*><\/script>/i, () =>
          `<script>${safeScript(makeInjection(initialSnap, scenarioJs))}</script>` +
          `<script>${safeScript(bridgeJs)}</script>` +
          `<script>${safeScript(jsRaw)}</script>`
        )
      const hostHtml = `<!doctype html><html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="width:1000px;height:800px;border:0"></iframe><script>
        const f = document.getElementById('f');
        window.__results = {};
        window.__seq = 0;
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'dd-test-res') window.__results[ev.data.id] = ev.data;
        });
        window.__sendEval = (code) => {
          const id = ++window.__seq;
          f.contentWindow.postMessage({ type: 'dd-test-eval', id, code }, '*');
          return id;
        };
        f.srcdoc = ${safeScript(JSON.stringify(srcdoc))};
      </script></body></html>`
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
      const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
      const cdp = new CdpClient(info.webSocketDebuggerUrl)
      await cdp.connect()
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Page.navigate', { url: 'about:blank' })
      const ft = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
      await cdp.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: hostHtml })
      const evalInFrame = async <T = unknown>(code: string): Promise<T> => {
        const id = await cdp.evaluate<number>(`window.__sendEval(${JSON.stringify(code)})`)
        const deadline = Date.now() + 4000
        while (Date.now() < deadline) {
          const r = await cdp.evaluate<{ ok: boolean; result: T; error: string | null } | null>(`window.__results[${id}] || null`)
          if (r) {
            if (!r.ok) throw new Error(r.error || 'frame eval failed')
            return r.result
          }
          await sleep(20)
        }
        throw new Error('frame eval timeout: ' + code.slice(0, 80))
      }
      const waitFrame = async (expr: string) => {
        const deadline = Date.now() + 4000
        while (Date.now() < deadline) {
          if (await evalInFrame<boolean>(`Boolean(${expr})`)) return
          await sleep(25)
        }
        throw new Error('frame waitFor timeout: ' + expr)
      }
      const close = async () => {
        cdp.close()
        await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
      }
      return { evalInFrame, waitFrame, close }
    }
    const sendComment = async (
      f: { evalInFrame: <T = unknown>(c: string) => Promise<T>; waitFrame: (e: string) => Promise<void> },
      text: string,
      expectedCount: number
    ) => {
      await f.waitFrame('document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\') && !document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\').disabled')
      await f.evalInFrame(`(() => {
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.value = ${JSON.stringify(text)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-action="submit-write-comment"][data-key="TK-1"]').click();
      })()`)
      await f.waitFrame(`window.__sentComments.length === ${expectedCount}`)
    }

    // 1. Ticket open with updates off -> turn on in Settings -> save -> return without reopening -> send comment;
    //    also verify turning updates off clears controls and shows hint while keeping typed draft.
    {
      const f = await openSandboxed(makeFrameSnap(false, 'https://kj1.example.invalid/mcp'))
      try {
        await f.waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
        await f.evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
        await f.waitFrame('document.querySelector(\'[data-comment-disabled="true"]\')')
        await f.evalInFrame('document.querySelector(\'.detail [data-action="open-settings"]\').click()')
        await f.waitFrame('document.querySelector(\'[data-setting="allowTicketWrites"]\')')
        await f.evalInFrame(`(() => {
          const cb = document.querySelector('[data-setting="allowTicketWrites"]');
          cb.checked = true;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
          document.querySelector('[data-action="save-settings"]').click();
        })()`)
        await f.waitFrame('!document.querySelector(".drawer")')
        await sendComment(f, 'Hello after turning updates on', 1)
        const sent = await f.evalInFrame<Array<{ body: string; binding: string }>>('window.__sentComments')
        assert.equal(sent[0].body, 'Hello after turning updates on')
        assert.equal(sent[0].binding, 'b-https://kj1.example.invalid/mcp-v1')

        // Keep draft when updates turn off and back on.
        await f.evalInFrame(`(() => {
          const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
          ta.value = 'Draft kept across toggle';
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          window.__snapshot = Object.assign({}, window.__snapshot, {
            settings: Object.assign({}, window.__snapshot.settings, { allowTicketWrites: false })
          });
          window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
        })()`)
        await f.waitFrame('document.querySelector(\'[data-comment-disabled="true"]\')')
        await f.evalInFrame(`(() => {
          window.__snapshot = Object.assign({}, window.__snapshot, {
            settings: Object.assign({}, window.__snapshot.settings, { allowTicketWrites: true })
          });
          window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
        })()`)
        await f.waitFrame('document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\') && !document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\').disabled')
        assert.equal(await f.evalInFrame<string>('document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\').value'), 'Draft kept across toggle')
      } finally {
        await f.close()
      }
    }

    // 2. Token replaced while write controls are loading.
    {
      const f = await openSandboxed(makeFrameSnap(true, 'https://kj2.example.invalid/mcp'))
      try {
        await f.waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
        await f.evalInFrame('window.__holdMeta = true; document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
        await f.waitFrame('window.__metaResolvers.length === 1')
        const loadingState = await f.evalInFrame<{ disabled: boolean; checking: boolean }>(`(() => ({
          disabled: document.querySelector('[data-action="submit-write-comment"][data-key="TK-1"]').disabled,
          checking: document.querySelector('[data-comment-box="TK-1"]').textContent.includes('Checking permissions…')
        }))()`)
        assert.equal(loadingState.disabled, true)
        assert.equal(loadingState.checking, true)

        await f.evalInFrame('document.querySelector(\'[data-action="open-settings"]\').click()')
        await f.waitFrame('document.querySelector("#settings-head-kerjan")')
        await f.evalInFrame('document.querySelector("#settings-head-kerjan").click()')
        await f.waitFrame('document.querySelector(\'[data-secret-input="kerjan"]\')')
        await f.evalInFrame(`(() => {
          const inp = document.querySelector('[data-secret-input="kerjan"]');
          inp.value = 'tok-v2';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-action="save-secret"][data-provider="kerjan"]').click();
        })()`)
        await f.waitFrame('window.__metaResolvers.length === 2')
        // Drop old in-flight answer, apply new one.
        await f.evalInFrame(`(() => {
          window.__metaResolvers[0].resolve({ ok: true, binding: 'b-old-dropped', mode: 'live', canChangeStatus: false, statusOptions: [], canComment: false, commentBlockedReason: 'OLD_BLOCKED', canEdit: false, assignees: [] });
          window.__metaResolvers[1].resolve({
            ok: true, binding: 'b-v2', mode: 'live',
            canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
            ticket: { key: 'TK-1', provider: 'kerjan', title: 'TK-1', description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
          });
          document.querySelector('[data-action="close-layer"]').click();
        })()`)
        await f.waitFrame('!document.querySelector(".drawer")')
        await sendComment(f, 'Sent with new token', 1)
        const sent = await f.evalInFrame<Array<{ body: string; binding: string }>>('window.__sentComments')
        assert.equal(sent[0].binding, 'b-v2')
        assert.equal(await f.evalInFrame<boolean>('document.querySelector(".detail").textContent.includes("OLD_BLOCKED")'), false)
      } finally {
        await f.close()
      }
    }

    // 3. Source URL changed while BOTH detail and controls are loading.
    {
      const f = await openSandboxed(makeFrameSnap(true, 'https://kj-old.example.invalid/mcp'))
      try {
        await f.waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
        await f.evalInFrame('window.__holdDetail = true; window.__holdMeta = true; document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
        await f.waitFrame('window.__detailResolvers.length === 1 && window.__metaResolvers.length === 1')
        await f.evalInFrame('document.querySelector(\'[data-action="open-settings"]\').click()')
        await f.waitFrame('document.querySelector("#settings-head-kerjan")')
        await f.evalInFrame('document.querySelector("#settings-head-kerjan").click()')
        await f.waitFrame('document.querySelector(\'[data-setting="kerjanUrl"]\')')
        await f.evalInFrame(`(() => {
          const inp = document.querySelector('[data-setting="kerjanUrl"]');
          inp.value = 'https://kj-new.example.invalid/mcp';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-action="save-settings"]').click();
        })()`)
        await f.waitFrame('!document.querySelector(".drawer") && window.__detailResolvers.length === 2 && window.__metaResolvers.length === 2')
        await f.evalInFrame(`(() => {
          window.__detailResolvers[0].resolve({ ok: true, mode: 'live', ticketKey: 'TK-1', provider: 'kerjan', description: 'OLD_URL_DETAIL', comments: [], totalComments: 0 });
          window.__metaResolvers[0].resolve({ ok: true, binding: 'b-old-url', mode: 'live', canChangeStatus: false, statusOptions: [], canComment: false, commentBlockedReason: 'OLD_URL_BLOCKED', canEdit: false, assignees: [] });
          window.__detailResolvers[1].resolve({ ok: true, mode: 'live', ticketKey: 'TK-1', provider: 'kerjan', description: 'NEW_URL_DETAIL', comments: [], totalComments: 0, updatedAt: ${now} });
          window.__metaResolvers[1].resolve({
            ok: true, binding: 'b-new-url', mode: 'live',
            canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
            ticket: { key: 'TK-1', provider: 'kerjan', title: 'TK-1', description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
          });
        })()`)
        await f.waitFrame('document.querySelector(".detail").textContent.includes("NEW_URL_DETAIL")')
        assert.equal(await f.evalInFrame<boolean>('document.querySelector(".detail").textContent.includes("OLD_URL_DETAIL")'), false)
        assert.equal(await f.evalInFrame<boolean>('document.querySelector(".detail").textContent.includes("OLD_URL_BLOCKED")'), false)
        await sendComment(f, 'Sent after URL change', 1)
        const sent = await f.evalInFrame<Array<{ body: string; binding: string }>>('window.__sentComments')
        assert.equal(sent[0].binding, 'b-new-url')
      } finally {
        await f.close()
      }
    }

    // 4. Controls request fails: Retry shown, only one request over several broadcasts, Retry works.
    {
      const f = await openSandboxed(makeFrameSnap(true, 'https://kj4.example.invalid/mcp'))
      try {
        await f.waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
        await f.evalInFrame('window.__failMeta = true; document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
        await f.waitFrame('document.querySelector(\'[data-action="retry-write-meta"][data-key="TK-1"]\')')
        assert.equal(await f.evalInFrame<boolean>('Boolean(document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\'))'), false)
        assert.equal(await f.evalInFrame<number>('window.__metaCalls.length'), 1)
        await f.evalInFrame(`(() => {
          for (let i = 1; i <= 3; i++) {
            window.__emitPlugin('delivery.state', Object.assign({}, JSON.parse(JSON.stringify(window.__snapshot)), { revision: 100 + i }));
          }
        })()`)
        await sleep(60)
        assert.equal(await f.evalInFrame<number>('window.__metaCalls.length'), 1)
        await f.evalInFrame('window.__failMeta = false; document.querySelector(\'[data-action="retry-write-meta"][data-key="TK-1"]\').click()')
        await sendComment(f, 'Sent after Retry', 1)
        assert.equal(await f.evalInFrame<number>('window.__metaCalls.length'), 2)
      } finally {
        await f.close()
      }
    }

    // 5. Plain broadcasts with everything loaded: no extra detail or controls requests.
    {
      const f = await openSandboxed(makeFrameSnap(true, 'https://kj5.example.invalid/mcp'))
      try {
        await f.waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
        await f.evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
        await f.waitFrame('document.querySelector(".detail").textContent.includes("DESC_https://kj5.example.invalid/mcp_v1") && document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\') && !document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\').disabled')
        assert.equal(await f.evalInFrame<number>('window.__detailCalls.length'), 1)
        assert.equal(await f.evalInFrame<number>('window.__metaCalls.length'), 1)
        await f.evalInFrame(`(() => {
          for (let i = 1; i <= 3; i++) {
            window.__emitPlugin('delivery.state', Object.assign({}, JSON.parse(JSON.stringify(window.__snapshot)), { revision: 200 + i }));
          }
        })()`)
        await sleep(60)
        assert.equal(await f.evalInFrame<number>('window.__detailCalls.length'), 1)
        assert.equal(await f.evalInFrame<number>('window.__metaCalls.length'), 1)
        await sendComment(f, 'Sent after plain broadcasts', 1)
      } finally {
        await f.close()
      }
    }
  })

  test('failed ticket detail reload in sandboxed iframe: shows stale warning with Retry above old content, no loop for same updatedAt, retries on newer updatedAt and Retry, keeps draft/focus/caret/scroll, and keeps comment-sent confirmation', async () => {
    const htmlRaw = readFileSync(resolve(ROOT, 'src/panel/index.html'), 'utf8')
    const cssRaw = readFileSync(resolve(ROOT, 'src/panel/styles.css'), 'utf8')
    const jsRaw = readFileSync(resolve(ROOT, 'src/panel/app.js'), 'utf8')
    const bridgeJs = `
      window.addEventListener('message', function (ev) {
        if (!ev.data || ev.data.type !== 'dd-test-eval') return;
        let ok = true, result = null, error = null;
        try { result = (0, eval)(ev.data.code); } catch (e) { ok = false; error = String(e); }
        parent.postMessage({ type: 'dd-test-res', id: ev.data.id, ok, result, error }, '*');
      });
    `
    const t0 = Date.now() - 10_000
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        allowTicketWrites: true,
        kerjanEnabled: true,
        kerjanUrl: 'https://kj-reload.example.invalid/mcp'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      },
      tickets: [
        { key: 'TK-1', title: 'Kerjan One', state: 'In progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: t0 }
      ]
    })
    const scenarioJs = `
      window.__detailCalls = 0;
      window.__detailInputs = [];
      window.__detailMode = 'v1';
      window.__detailCached = null;
      window.__sentComments = [];
      window.__handlers['delivery.getState'] = async function () {
        return JSON.parse(JSON.stringify(window.__snapshot));
      };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        window.__detailCalls += 1;
        window.__detailInputs.push({ ticketKey: input.ticketKey, force: Boolean(input.force) });
        if (!input.force && window.__detailCached) {
          return window.__detailCached;
        }
        if (window.__detailMode === 'fail') {
          return { ok: false, mode: 'live', code: 'error', message: 'Upstream HTTP 503' };
        }
        const label = window.__detailMode === 'v2' ? 'REFRESHED_DESC_V2' : 'INITIAL_DESC_V1';
        const cBody = window.__detailMode === 'v2' ? 'Refreshed comment v2' : 'Initial comment v1';
        const longLines = '\\n' + Array.from({ length: 18 }, (_, i) => 'Detail line ' + (i + 1)).join('\\n');
        const out = {
          ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan',
          description: label + longLines,
          comments: [{ id: 'c1', author: 'Sarah Chen', createdAt: ${t0}, body: cBody }],
          totalComments: 1,
          updatedAt: window.__snapshot.tickets[0].updatedAt
        };
        window.__detailCached = out;
        return out;
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true, binding: 'b-reload', mode: 'live',
          canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${t0} }
        };
      };
      window.__handlers['delivery.addTicketComment'] = async function (input) {
        window.__sentComments.push(input);
        return { ok: true, message: 'Comment added.' };
      };
    `
    const safeScript = (s: string) => s.replace(/<\/script/gi, '<\\/script')
    const srcdoc = htmlRaw
      .replace(/<link[^>]*styles\.css[^>]*>/i, () => `<style>${cssRaw}</style>`)
      .replace(/<script[^>]*app\.js[^>]*><\/script>/i, () =>
        `<script>${safeScript(makeInjection(snap, scenarioJs))}</script>` +
        `<script>${safeScript(bridgeJs)}</script>` +
        `<script>${safeScript(jsRaw)}</script>`
      )
    const hostHtml = `<!doctype html><html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="width:1000px;height:600px;border:0"></iframe><script>
      const f = document.getElementById('f');
      window.__results = {};
      window.__seq = 0;
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'dd-test-res') window.__results[ev.data.id] = ev.data;
      });
      window.__sendEval = (code) => {
        const id = ++window.__seq;
        f.contentWindow.postMessage({ type: 'dd-test-eval', id, code }, '*');
        return id;
      };
      f.srcdoc = ${safeScript(JSON.stringify(srcdoc))};
    </script></body></html>`
    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })
    const info = (await res.json()) as { id: string; webSocketDebuggerUrl: string }
    const cdp = new CdpClient(info.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Page.navigate', { url: 'about:blank' })
    const ft = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }
    await cdp.send('Page.setDocumentContent', { frameId: ft.frameTree.frame.id, html: hostHtml })

    const evalInFrame = async <T = unknown>(code: string): Promise<T> => {
      const id = await cdp.evaluate<number>(`window.__sendEval(${JSON.stringify(code)})`)
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        const r = await cdp.evaluate<{ ok: boolean; result: T; error: string | null } | null>(`window.__results[${id}] || null`)
        if (r) {
          if (!r.ok) throw new Error(r.error || 'frame eval failed')
          return r.result
        }
        await sleep(20)
      }
      throw new Error('frame eval timeout: ' + code.slice(0, 80))
    }
    const waitFrame = async (expr: string) => {
      const deadline = Date.now() + 4000
      while (Date.now() < deadline) {
        if (await evalInFrame<boolean>(`Boolean(${expr})`)) return
        await sleep(25)
      }
      throw new Error('frame waitFor timeout: ' + expr)
    }

    try {
      // 1. Open TK-1 with initial content and focus/draft/caret/scroll.
      await waitFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\')')
      await evalInFrame('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
      await waitFrame('document.querySelector(".detail").textContent.includes("INITIAL_DESC_V1") && document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\') && !document.querySelector(\'[data-action="submit-write-comment"][data-key="TK-1"]\').disabled')
      assert.equal(await evalInFrame<number>('window.__detailCalls'), 1)

      await cdp.evaluate(`document.getElementById('f').focus()`)
      const beforeFail = await evalInFrame<{ scrollTop: number; taOffset: number }>(`(() => {
        window.focus();
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.focus();
        ta.value = 'Keep my draft';
        ta.setSelectionRange(6, 6);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const db = document.querySelector('.detailbody');
        return {
          scrollTop: db.scrollTop,
          taOffset: ta.getBoundingClientRect().top - db.getBoundingClientRect().top
        };
      })()`)

      // 2. Newer updatedAt arrives while reload fails -> warning line above old text, 1 request over several broadcasts, draft/focus/caret kept and visible anchor stays steady.
      const t1 = t0 + 5000
      await evalInFrame(`(() => {
        window.__detailMode = 'fail';
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 2,
          tickets: [Object.assign({}, window.__snapshot.tickets[0], { updatedAt: ${t1} })]
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFrame('document.querySelector(\'[data-detail-reload-error="true"]\')')
      const errCheck = await evalInFrame<{
        bannerText: string
        bannerBeforeDesc: boolean
        hasOldDesc: boolean
        hasOldComment: boolean
        hasRetry: boolean
        focused: boolean
        val: string
        pos: number
        scrollTop: number
        taOffset: number
      }>(`(() => {
        const banner = document.querySelector('[data-detail-reload-error="true"]');
        const desc = document.querySelector('[data-detail-description="true"]');
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        const db = document.querySelector('.detailbody');
        return {
          bannerText: banner.textContent,
          bannerBeforeDesc: Boolean(banner && desc && (banner.compareDocumentPosition(desc) & Node.DOCUMENT_POSITION_FOLLOWING)),
          hasOldDesc: document.querySelector('.detail').textContent.includes('INITIAL_DESC_V1'),
          hasOldComment: document.querySelector('.detail').textContent.includes('Initial comment v1'),
          hasRetry: Boolean(banner.querySelector('[data-action="retry-ticket-detail"]')),
          focused: document.activeElement === ta,
          val: ta.value,
          pos: ta.selectionStart,
          scrollTop: db.scrollTop,
          taOffset: ta.getBoundingClientRect().top - db.getBoundingClientRect().top
        };
      })()`)
      assert.match(errCheck.bannerText, /could not refresh/i)
      assert.match(errCheck.bannerText, /out of date/i)
      assert.match(errCheck.bannerText, /Upstream HTTP 503/)
      assert.equal(errCheck.bannerBeforeDesc, true)
      assert.equal(errCheck.hasOldDesc, true)
      assert.equal(errCheck.hasOldComment, true)
      assert.equal(errCheck.hasRetry, true)
      assert.equal(errCheck.focused, true)
      assert.equal(errCheck.val, 'Keep my draft')
      assert.equal(errCheck.pos, 6)
      assert.ok(errCheck.scrollTop >= beforeFail.scrollTop)
      assert.ok(Math.abs(errCheck.taOffset - beforeFail.taOffset) <= 1, `ta offset drifted: before=${beforeFail.taOffset}, after=${errCheck.taOffset}`)
      assert.equal(await evalInFrame<number>('window.__detailCalls'), 2)

      // 3. Several broadcasts with the same updatedAt trigger NO extra request.
      await evalInFrame(`(() => {
        for (let i = 1; i <= 3; i++) {
          window.__emitPlugin('delivery.state', Object.assign({}, JSON.parse(JSON.stringify(window.__snapshot)), { revision: 10 + i }));
        }
      })()`)
      await sleep(80)
      assert.equal(await evalInFrame<number>('window.__detailCalls'), 2)

      // 4. A still newer updatedAt triggers ONE more attempt.
      const t2 = t1 + 5000
      await evalInFrame(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 20,
          tickets: [Object.assign({}, window.__snapshot.tickets[0], { updatedAt: ${t2} })]
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFrame('window.__detailCalls === 3')
      await sleep(60)
      assert.equal(await evalInFrame<number>('window.__detailCalls'), 3)
      assert.equal(await evalInFrame<boolean>('Boolean(document.querySelector(\'[data-detail-reload-error="true"]\'))'), true)

      // 5. Retry succeeds, removes the line, updates content, keeps draft/focus/caret and adjusts scroll for the removed banner.
      const beforeRetry = await evalInFrame<{ scrollTop: number; bannerHeight: number; descOffset: number }>(`(() => {
        const db = document.querySelector('.detailbody');
        db.scrollTop = 40;
        const banner = document.querySelector('[data-detail-reload-error="true"]');
        const desc = document.querySelector('[data-detail-description="true"]');
        return {
          scrollTop: db.scrollTop,
          bannerHeight: banner.getBoundingClientRect().height,
          descOffset: desc.getBoundingClientRect().top - db.getBoundingClientRect().top
        };
      })()`)
      await evalInFrame(`(() => {
        window.__detailMode = 'v2';
        document.querySelector('[data-detail-reload-error="true"] [data-action="retry-ticket-detail"]').click();
      })()`)
      await waitFrame('document.querySelector(".detail").textContent.includes("REFRESHED_DESC_V2")')
      const afterRetry = await evalInFrame<{ hasErr: boolean; val: string; hasNewComment: boolean; scrollTop: number; descOffset: number }>(`(() => {
        const db = document.querySelector('.detailbody');
        const desc = document.querySelector('[data-detail-description="true"]');
        return {
          hasErr: Boolean(document.querySelector('[data-detail-reload-error="true"]')),
          val: document.querySelector('[data-write-field="comment"][data-key="TK-1"]').value,
          hasNewComment: document.querySelector('.detail').textContent.includes('Refreshed comment v2'),
          scrollTop: db.scrollTop,
          descOffset: desc.getBoundingClientRect().top - db.getBoundingClientRect().top
        };
      })()`)
      assert.equal(afterRetry.hasErr, false)
      assert.equal(afterRetry.val, 'Keep my draft')
      assert.equal(afterRetry.hasNewComment, true)
      assert.ok(afterRetry.scrollTop <= beforeRetry.scrollTop && afterRetry.descOffset >= 0, `unexpected retry scroll: before=${JSON.stringify(beforeRetry)} after=${JSON.stringify(afterRetry)}`)

      // 6. Comment sent, reload failed: confirmation says comment was sent, box empty, reload error line shown above old content.
      await evalInFrame(`(() => {
        window.__detailMode = 'fail';
        document.querySelector('[data-action="submit-write-comment"][data-key="TK-1"]').click();
      })()`)
      await waitFrame('window.__sentComments.length === 1 && document.querySelector(\'[data-detail-reload-error="true"]\') && document.querySelector(\'[data-write-feedback="true"]\')')
      const afterSend = await evalInFrame<{ fb: string; boxVal: string; hasOldDesc: boolean; errText: string }>(`(() => ({
        fb: document.querySelector('[data-write-feedback="true"]').textContent,
        boxVal: document.querySelector('[data-write-field="comment"][data-key="TK-1"]').value,
        hasOldDesc: document.querySelector('.detail').textContent.includes('REFRESHED_DESC_V2'),
        errText: document.querySelector('[data-detail-reload-error="true"]').textContent
      }))()`)
      assert.match(afterSend.fb, /Comment added/i)
      assert.equal(afterSend.boxVal, '')
      assert.equal(afterSend.hasOldDesc, true)
      assert.match(afterSend.errText, /could not refresh/i)
      assert.match(afterSend.errText, /Upstream HTTP 503/)
      assert.doesNotMatch(afterSend.fb, /again|retry|resend/i)

      // 7. No horizontal overflow at 340 px while the reload warning line is shown.
      await cdp.evaluate(`document.getElementById('f').style.width = '340px'`)
      await sleep(50)
      const narrow = await evalInFrame<{ docOverflow: boolean; bodyOverflow: boolean }>(`(() => {
        const db = document.querySelector('.detailbody');
        return {
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          bodyOverflow: db ? db.scrollWidth > db.clientWidth + 1 : false
        };
      })()`)
      assert.equal(narrow.docOverflow, false)
      assert.equal(narrow.bodyOverflow, false)

      // 8. Close and reopen after a failed reload: request carries force=true,
      //    line returns if it fails again, and disappears with new text if it succeeds.
      await evalInFrame('document.querySelector(\'[data-action="close-detail"]\').click()')
      await waitFrame('!document.querySelector(\'[data-detail-reload-error="true"]\')')
      const beforeReopenFail = await evalInFrame<number>('window.__detailInputs.length')
      await evalInFrame('window.__detailMode = "fail"; document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
      await waitFrame(`window.__detailInputs.length === ${beforeReopenFail + 1} && document.querySelector('[data-detail-reload-error="true"]')`)
      assert.equal(await evalInFrame<boolean>('window.__detailInputs[window.__detailInputs.length - 1].force'), true)

      await evalInFrame('document.querySelector(\'[data-action="close-detail"]\').click()')
      await waitFrame('!document.querySelector(\'[data-detail-reload-error="true"]\')')
      const beforeReopenOk = await evalInFrame<number>('window.__detailInputs.length')
      await evalInFrame('window.__detailMode = "v2"; document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').click()')
      await waitFrame(`window.__detailInputs.length === ${beforeReopenOk + 1} && !document.querySelector('[data-detail-reload-error="true"]') && document.querySelector('.detail').textContent.includes('REFRESHED_DESC_V2')`)
      assert.equal(await evalInFrame<boolean>('window.__detailInputs[window.__detailInputs.length - 1].force'), true)
    } finally {
      cdp.close()
      await fetch(`http://127.0.0.1:${debugPort}/json/close/${info.id}`).catch(() => undefined)
    }
  })

  test('v0.3.4 readable status labels across row, card, Board custom column dedup, detail, History, quick menu, search, and Send to Orca', async () => {
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, allowTicketWrites: true, kerjanEnabled: true, kerjanUrl: 'https://kj.example.invalid/mcp' },
      tickets: [
        { key: 'TK-1', title: 'Export tenant_id CSV', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now },
        { key: 'TK-2', title: 'Client follow up', state: 'waiting_for_customer', provider: 'kerjan', statusBucket: 'other', tone: 'gray', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 1000 },
        { key: 'TK-3', title: 'Second wait ticket', state: 'Waiting for customer', provider: 'kerjan', statusBucket: 'other', tone: 'gray', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now - 2000 }
      ],
      events: [
        {
          id: 'kerjan:status:TK-1:h1',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          kind: 'status',
          title: 'Status: in_progress',
          author: 'Sarah',
          subtitle: 'todo → in_progress',
          body: 'Status changed from todo to in_progress.\nKeep tenant_id unchanged.',
          stateLabel: 'in_progress',
          stateTone: 'blue',
          timestamp: now,
          unread: true,
          isBaseline: false,
          correlation: { status: 'cocok', reason: 'r' }
        }
      ]
    })
    const scenario = `
      window.__handlers['delivery.getWorkView'] = async function () {
        const rows = window.__snapshot.tickets.map((t) => Object.assign({}, t, { assignedToMe: true }));
        return {
          view: 'board', source: 'all', assignedToMe: true, generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [], tickets: rows, totalCount: rows.length, truncated: false }],
          sprints: [], tickets: rows, totalCount: rows.length, truncated: false
        };
      };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        return { ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Check tenant_id not_found', comments: [], totalComments: 0, updatedAt: ${now} };
      };
      window.__handlers['delivery.listDestinations'] = async function () {
        return {
          bots: [],
          agents: [{ id: 'agent-1', name: 'Test Agent' }],
          workspaces: [{ id: 'ws-1', name: 'svc', kind: 'worktree', hostId: 'local', path: '/tmp/svc', branch: 'main' }],
          capabilities: {
            orcaVersion: 'test',
            botListAvailable: true,
            botChatsAvailable: true,
            botChatsNewAvailable: false,
            orchestrationSendAvailable: false,
            sendNewChatRequiresSenderIdentity: true,
            hasSenderIdentity: false,
            workspaceListAvailable: true,
            agentLaunchAvailable: true,
            agentInstalledAvailable: true,
            notes: []
          },
          warnings: []
        };
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true, binding: 'b1', mode: 'live',
          canChangeStatus: true,
          statusOptions: [{ id: 'in_review', label: 'in_review', category: 'review' }],
          canComment: false, canEdit: false, assignees: [],
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: false, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      // 1. Inbox row shows "In progress" (no raw "in_progress").
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      const rowText = await page.evaluate<string>('document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\').textContent')
      assert.ok(rowText.includes('In progress'))
      assert.equal(rowText.includes('in_progress'), false)

      // 2. Search matches both "in_progress" and "in progress".
      for (const q of ['in_progress', 'in progress']) {
        await page.evaluate(`(() => {
          const inp = document.getElementById('searchInput');
          inp.value = ${JSON.stringify(q)};
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        })()`)
        await sleep(30)
        assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))'), true, `search ${q} should match TK-1`)
      }
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)

      // 3. Quick status menu shows "In review" (not raw "in_review").
      await click(page, '[data-action="open-quick-status"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.quick-status-opt\'))')
      const optText = await page.evaluate<string>('document.querySelector(\'.quick-status-opt\').textContent')
      assert.equal(optText.trim(), 'In review')
      await click(page, '[data-action="close-quick-status"]')

      // 4. Detail badge, History drawer, and note with tenant_id untouched.
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail [data-action="open-history"]\'))')
      const detailText = await page.evaluate<string>('document.querySelector(".detail").textContent')
      assert.ok(detailText.includes('In progress'))
      assert.equal(detailText.includes('in_progress'), false)
      assert.ok(detailText.includes('tenant_id'))

      await click(page, '[data-action="open-history"]')
      await waitFor(page, 'Boolean(document.querySelector(".drawer"))')
      const histText = await page.evaluate<string>('document.querySelector(".drawer").textContent')
      assert.ok(histText.includes('Status: In progress'))
      assert.ok(histText.includes('Status changed from To do to In progress.'))
      assert.ok(histText.includes('tenant_id'))
      assert.equal(histText.includes('in_progress'), false)
      await click(page, '[data-action="close-layer"]')

      // 4b. Send to Orca compose title and preview prompt show "In progress" and keep tenant_id unchanged.
      await click(page, '[data-action="open-compose"]')
      await waitFor(page, 'Boolean(document.querySelector(".drawer .focus"))')
      const composeTitle = await page.evaluate<string>('document.querySelector(".drawer .focus").textContent')
      assert.ok(composeTitle.includes('Status: In progress'))
      assert.equal(composeTitle.includes('in_progress'), false)
      await click(page, '[data-action="compose-mode"][data-mode="agent"]')
      await waitFor(page, 'Boolean(document.querySelector("#composeAgent option[value=\\"agent-1\\"]"))')
      await page.evaluate(`(() => {
        const ag = document.querySelector('#composeAgent');
        ag.value = 'agent-1';
        ag.dispatchEvent(new Event('change', { bubbles: true }));
        const ws = document.querySelector('#composeWorkspace');
        ws.value = 'ws-1';
        ws.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="compose-preview"]:not([disabled])\'))')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector("#previewSubject"))')
      const preview = await page.evaluate<{ subject: string; message: string }>(`(() => ({
        subject: document.querySelector('#previewSubject').value,
        message: document.querySelector('#previewMsg').value
      }))()`)
      assert.ok(preview.subject.includes('Status: In progress'))
      assert.equal(preview.subject.includes('in_progress'), false)
      assert.ok(preview.message.includes('Status: In progress'))
      assert.ok(preview.message.includes('Status changed from To do to In progress.'))
      assert.ok(preview.message.includes('tenant_id'))
      assert.equal(preview.message.includes('in_progress'), false)
      await click(page, '[data-action="close-layer"]')

      // 5. Board card & custom column deduplication ("waiting_for_customer" + "Waiting for customer" -> ONE column).
      await click(page, '#tab-board')
      await waitFor(page, 'document.querySelectorAll(".board-col").length > 0')
      const boardInfo = await page.evaluate<{ colHeads: string[]; tk1Card: string }>(`(() => ({
        colHeads: Array.from(document.querySelectorAll('.board-col-head')).map((el) => el.textContent.trim()),
        tk1Card: document.querySelector('.work-card[data-key="TK-1"]').textContent
      }))()`)
      assert.ok(boardInfo.tk1Card.includes('In progress'))
      assert.equal(boardInfo.tk1Card.includes('in_progress'), false)
      const waitCols = boardInfo.colHeads.filter((h) => h.includes('Waiting for customer'))
      assert.equal(waitCols.length, 1, 'duplicate Waiting for customer columns: ' + JSON.stringify(boardInfo.colHeads))
      assert.ok(waitCols[0].includes('2'))
      assert.equal(boardInfo.colHeads.some((h) => h.includes('waiting_for_customer')), false)
    } finally {
      await page.close()
    }
  })

  test('strict JSON request bridge: Board/Sprint/Backlog load (no sprint and selected sprint) and Send to Orca works in bot (new/existing) and agent modes', async () => {
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, kerjanEnabled: true, kerjanUrl: 'https://kj.example.invalid/mcp' },
      tickets: [
        { key: 'TK-1', title: 'Strict JSON check', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: now }
      ],
      events: [
        {
          id: 'kerjan:status:TK-1:h1',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          kind: 'status',
          title: 'Status: In progress',
          author: 'Sarah',
          subtitle: 'To do → In progress',
          body: 'Moved to In progress.',
          stateLabel: 'In progress',
          stateTone: 'blue',
          timestamp: now,
          unread: true,
          isBaseline: false,
          correlation: { status: 'cocok', reason: 'r' }
        }
      ]
    })
    const scenario = `
      window.__workCalls = [];
      window.__sendCalls = [];
      window.__handlers['delivery.getWorkView'] = async function (input) {
        window.__workCalls.push(input);
        const rows = window.__snapshot.tickets.map((t) => Object.assign({}, t, { assignedToMe: true, sprintId: 'kerjan:12' }));
        return {
          view: input.view,
          source: input.source,
          assignedToMe: input.assignedToMe,
          selectedSprintId: input.sprintId || 'kerjan:12',
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [{ id: 'kerjan:12', name: 'Sprint 12', state: 'active' }, { id: 'kerjan:13', name: 'Sprint 13', state: 'future' }], tickets: rows, totalCount: rows.length, truncated: false }],
          sprints: [{ id: 'kerjan:12', name: 'Sprint 12', state: 'active' }, { id: 'kerjan:13', name: 'Sprint 13', state: 'future' }],
          tickets: rows,
          totalCount: rows.length,
          truncated: false
        };
      };
      window.__handlers['delivery.listDestinations'] = async function () {
        return {
          bots: [{ id: 'bot-1', name: 'Delivery', agent: 'a1', paused: false, hasHome: true }],
          agents: [{ id: 'agent-1', name: 'Test Agent' }],
          workspaces: [{ id: 'ws-1', name: 'svc', kind: 'worktree', hostId: 'local', path: '/tmp/svc', branch: 'main' }],
          capabilities: {
            orcaVersion: '1.4.316',
            botListAvailable: true,
            botChatsAvailable: true,
            botChatsNewAvailable: true,
            orchestrationSendAvailable: true,
            sendNewChatRequiresSenderIdentity: true,
            hasSenderIdentity: true,
            workspaceListAvailable: true,
            agentLaunchAvailable: true,
            agentInstalledAvailable: true,
            notes: []
          },
          warnings: []
        };
      };
      window.__handlers['delivery.listBotChats'] = async function () {
        return {
          ok: true,
          chats: [{ id: 'chat-existing', title: 'Existing Thread', lastActivityAt: ${now}, home: false, closed: false }],
          canCreateNew: true,
          newChatReason: ''
        };
      };
      window.__handlers['delivery.sendToOrca'] = async function (input) {
        window.__sendCalls.push(input);
        return {
          ok: true,
          status: 'sent',
          targetConfirmed: true,
          messageId: 'msg-ok-' + window.__sendCalls.length,
          copyPrompt: input.message
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      // 1. Board, Sprint, Backlog with NO sprint selected.
      await waitFor(page, 'Boolean(document.querySelector("#tab-board"))')
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector(\'.work-card[data-key="TK-1"]\'))')
      await click(page, '#tab-sprint')
      await waitFor(page, 'window.__workCalls.some((c) => c.view === "sprint") && Boolean(document.querySelector(".work-card[data-key=\\"TK-1\\"]"))')
      await click(page, '#tab-backlog')
      await waitFor(page, 'window.__workCalls.some((c) => c.view === "backlog") && Boolean(document.querySelector("#workViewSlot"))')
      assert.equal(await page.evaluate<string>('document.querySelector("#workViewSlot").textContent').then((t) => t.includes('Invalid input')), false)

      // 2. Board and Sprint WITH a sprint selected.
      await click(page, '#tab-sprint')
      await waitFor(page, 'Boolean(document.querySelector("#workSprintSel option[value=\\"kerjan:13\\"]"))')
      await page.evaluate(`(() => {
        const sel = document.querySelector('#workSprintSel');
        sel.value = 'kerjan:13';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor(page, 'window.__workCalls.some((c) => c.view === "sprint" && c.sprintId === "kerjan:13")')
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector("#workSprintSel option[value=\\"kerjan:13\\"]"))')
      await page.evaluate(`(() => {
        const sel = document.querySelector('#workSprintSel');
        sel.value = 'kerjan:13';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`)
      await waitFor(page, 'window.__workCalls.some((c) => c.view === "board" && c.sprintId === "kerjan:13")')

      // 3. Send to Orca: bot mode (new chat).
      await click(page, '#tab-inbox')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="open-compose"]:not([disabled])\'))')
      await click(page, '[data-action="open-compose"]')
      await waitFor(page, 'Boolean(document.querySelector("#composeBot option[value=\\"Delivery\\"]"))')
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'Boolean(document.querySelector("#composeChat option[value=\\"__new__\\"]"))')
      await selectValue(page, 'composeChat', '__new__')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="compose-preview"]:not([disabled])\'))')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="send-confirm"]:not([disabled])\'))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 1 && document.body.textContent.includes("Sent successfully")')
      await click(page, '[data-action="close-layer"]')

      // 4. Send to Orca: bot mode (existing chat).
      await click(page, '[data-action="open-compose"]')
      await waitFor(page, 'Boolean(document.querySelector("#composeBot option[value=\\"Delivery\\"]"))')
      await selectValue(page, 'composeBot', 'Delivery')
      await waitFor(page, 'Boolean(document.querySelector("#composeChat option[value=\\"chat-existing\\"]"))')
      await selectValue(page, 'composeChat', 'chat-existing')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="compose-preview"]:not([disabled])\'))')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="send-confirm"]:not([disabled])\'))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 2 && document.body.textContent.includes("Sent successfully")')
      await click(page, '[data-action="close-layer"]')

      // 5. Send to Orca: agent mode.
      await click(page, '[data-action="open-compose"]')
      await click(page, '[data-action="compose-mode"][data-mode="agent"]')
      await waitFor(page, 'Boolean(document.querySelector("#composeAgent option[value=\\"agent-1\\"]"))')
      await selectValue(page, 'composeAgent', 'agent-1')
      await selectValue(page, 'composeWorkspace', 'ws-1')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="compose-preview"]:not([disabled])\'))')
      await click(page, '[data-action="compose-preview"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="send-confirm"]:not([disabled])\'))')
      await click(page, '[data-action="send-confirm"]')
      await waitFor(page, 'window.__sendCalls.length === 3 && document.body.textContent.includes("Sent successfully")')

      const calls = await page.evaluate<Array<{ name: string; invalidInput?: string; hasSignal?: boolean; timeoutMs?: number | null }>>(
        'window.__calls'
      )
      assert.equal(calls.some((c) => Boolean(c.invalidInput)), false, 'unexpected invalid inputs: ' + JSON.stringify(calls.filter((c) => c.invalidInput)))
      const sendCalls = calls.filter((c) => c.name === 'delivery.sendToOrca')
      assert.equal(sendCalls.length, 3)
      assert.equal(sendCalls.every((c) => c.hasSignal === true && typeof c.timeoutMs === 'number'), true)
    } finally {
      await page.close()
    }
  })

  function makeScrollFixture(opts?: { width?: number; height?: number }) {
    const now = Date.now() - 60_000
    const comments = Array.from({ length: 14 }, (_, i) => ({
      id: `c${i + 1}`,
      author: `Author ${i + 1}`,
      createdAt: now - (14 - i) * 60_000,
      body: `Comment body number ${i + 1}. ` + 'Detailed discussion line for scrolling. '.repeat(4)
    }))
    const tickets = Array.from({ length: 18 }, (_, i) => ({
      key: `TK-${i + 1}`,
      title: `Scroll ticket ${i + 1}`,
      state: 'in_progress',
      provider: 'kerjan' as const,
      statusBucket: 'in_progress' as const,
      tone: 'blue' as const,
      repo: 'svc',
      follow: false,
      assignee: 'Alex',
      correlation: { status: 'cocok' as const, reason: 'r' },
      updatedAt: now - i * 1000
    }))
    const events = Array.from({ length: 18 }, (_, i) => ({
      id: `kerjan:comment:TK-${i + 1}:e${i + 1}`,
      provider: 'kerjan' as const,
      ticketKey: `TK-${i + 1}`,
      kind: 'comment' as const,
      title: `New comment ${i + 1}`,
      author: `User ${i + 1}`,
      subtitle: `Sub ${i + 1}`,
      body: `Event body ${i + 1}`,
      stateLabel: 'In progress',
      stateTone: 'blue' as const,
      timestamp: now - i * 1000,
      unread: true,
      isBaseline: false,
      correlation: { status: 'cocok' as const, reason: 'r' }
    }))
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        allowTicketWrites: true,
        kerjanEnabled: true,
        kerjanUrl: 'https://kj-scroll.example.invalid/mcp'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      },
      tickets,
      events
    })
    const scenario = `
      window.__detailCalls = 0;
      window.__detailDesc = 'Initial description line 1\\nInitial description line 2';
      window.__detailComments = ${JSON.stringify(comments)};
      window.__handlers['delivery.getState'] = async function () {
        return JSON.parse(JSON.stringify(window.__snapshot));
      };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        window.__detailCalls += 1;
        return {
          ok: true,
          mode: 'live',
          ticketKey: input.ticketKey,
          provider: 'kerjan',
          description: window.__detailDesc,
          comments: window.__detailComments,
          totalComments: window.__detailComments.length,
          updatedAt: (window.__snapshot.tickets.find((t) => t.key === input.ticketKey) || {}).updatedAt || ${now}
        };
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true, binding: 'b-sc', mode: 'live',
          canChangeStatus: false, statusOptions: [], canComment: true, canEdit: true, assignees: [],
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${now} }
        };
      };
      window.__handlers['delivery.getWorkView'] = async function (input) {
        const rows = window.__snapshot.tickets.map((t) => Object.assign({}, t, { assignedToMe: true, sprintId: input.view === 'backlog' ? undefined : 'kerjan:12' }));
        return {
          view: input.view,
          source: input.source,
          assignedToMe: input.assignedToMe,
          selectedSprintId: input.view === 'backlog' ? undefined : 'kerjan:12',
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [{ id: 'kerjan:12', name: 'Sprint 12', state: 'active' }], tickets: rows, totalCount: rows.length, truncated: false }],
          sprints: input.view === 'backlog' ? [] : [{ id: 'kerjan:12', name: 'Sprint 12', state: 'active' }],
          tickets: rows,
          totalCount: rows.length,
          truncated: false
        };
      };
    `
    return { now, snap, scenario, width: opts?.width ?? 1000, height: opts?.height ?? 600 }
  }

  test('auto refresh v0.3.5: unchanged snapshot keeps detail scroll, comment DOM node, and text selection', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c8"]\'))')

      const before = await page.evaluate<{ scrollTop: number; selText: string }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        body.scrollTop = Math.max(0, c8.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 120);
        window.__savedNode = c8;
        const textNode = c8.querySelector('.detail-text').firstChild;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 12);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return { scrollTop: body.scrollTop, selText: sel.toString() };
      })()`)
      assert.ok(before.scrollTop > 100)
      assert.equal(before.selText.length, 12)

      await page.evaluate(`window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));`)
      await sleep(80)

      const after = await page.evaluate<{ scrollTop: number; sameNode: boolean; selText: string }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        return {
          scrollTop: body.scrollTop,
          sameNode: c8 === window.__savedNode,
          selText: window.getSelection().toString()
        };
      })()`)
      assert.equal(after.scrollTop, before.scrollTop)
      assert.equal(after.sameNode, true)
      assert.equal(after.selText, before.selText)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: new comment at end keeps scroll, shows polite "1 new comment" button, click reveals it and hides button', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c3"]\'))')
      const scrollBefore = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c3 = document.querySelector('[data-comment-id="c3"]');
        body.scrollTop = Math.max(0, c3.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 80);
        return body.scrollTop;
      })()`)

      const newer = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__detailComments = window.__detailComments.concat([{
          id: 'c15',
          author: 'Late Author',
          createdAt: ${newer},
          body: 'Brand new trailing comment 15'
        }]);
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 2,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c15"]\'))')
      await sleep(60)

      const mid = await page.evaluate<{ scrollTop: number; btnText: string; ariaLive: string | null }>(`(() => {
        const btn = document.querySelector('[data-action="scroll-new-comments"]');
        const live = btn && btn.closest('[aria-live]');
        return {
          scrollTop: document.querySelector('.detailbody').scrollTop,
          btnText: btn ? btn.textContent.trim() : '',
          ariaLive: live ? live.getAttribute('aria-live') : null
        };
      })()`)
      assert.equal(mid.scrollTop, scrollBefore)
      assert.equal(mid.btnText, '1 new comment')
      assert.equal(mid.ariaLive, 'polite')

      await click(page, '[data-action="scroll-new-comments"]')
      await waitFor(page, '!document.querySelector(\'[data-action="scroll-new-comments"]\')')
      const c15Visible = await page.evaluate<boolean>(`(() => {
        const b = document.querySelector('.detailbody').getBoundingClientRect();
        const r = document.querySelector('[data-comment-id="c15"]').getBoundingClientRect();
        return r.bottom > b.top && r.top < b.bottom;
      })()`)
      assert.equal(c15Visible, true)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: longer description and comment inserted above keep visible comment offset within 1 px', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c8"]\'))')
      const offsetBefore = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        body.scrollTop = Math.max(0, c8.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 90);
        return c8.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)

      const newer = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__detailDesc = Array.from({ length: 18 }, (_, i) => 'Expanded description paragraph ' + (i + 1) + ' with extra text').join('\\n');
        window.__detailComments = [{
          id: 'c0',
          author: 'Top Author',
          createdAt: ${newer},
          body: 'Inserted above visible comment\\nLine 2\\nLine 3\\nLine 4'
        }].concat(window.__detailComments);
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 3,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c0"]\'))')
      const offsetAfter = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        return c8.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)
      assert.ok(Math.abs(offsetAfter - offsetBefore) <= 1, `offset drifted: before=${offsetBefore}, after=${offsetAfter}`)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: Board, Sprint, and Backlog keep open detail anchor at 412 px width', async () => {
    const fx = makeScrollFixture({ width: 412, height: 640 })
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      let tick = 1
      for (const tab of ['board', 'sprint', 'backlog']) {
        await click(page, `#tab-${tab}`)
        await waitFor(page, 'Boolean(document.querySelector(\'.work-card[data-key="TK-1"]\'))')
        await click(page, '.work-card[data-key="TK-1"]')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c7"]\'))')
        const offsetBefore = await page.evaluate<number>(`(() => {
          const body = document.querySelector('.detailbody');
          const c7 = document.querySelector('[data-comment-id="c7"]');
          body.scrollTop = Math.max(0, c7.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 80);
          return c7.getBoundingClientRect().top - body.getBoundingClientRect().top;
        })()`)
        const newer = fx.now + tick * 15_000
        tick += 1
        await page.evaluate(`(() => {
          window.__detailDesc += '\\nAdded line for ${tab}';
          window.__snapshot = Object.assign({}, window.__snapshot, {
            revision: ${tick},
            tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
          });
          window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
        })()`)
        await waitFor(page, `document.querySelector('.detail').textContent.includes('Added line for ${tab}')`)
        const offsetAfter = await page.evaluate<number>(`(() => {
          const body = document.querySelector('.detailbody');
          const c7 = document.querySelector('[data-comment-id="c7"]');
          return c7.getBoundingClientRect().top - body.getBoundingClientRect().top;
        })()`)
        assert.ok(Math.abs(offsetAfter - offsetBefore) <= 1, `${tab} offset drifted: before=${offsetBefore}, after=${offsetAfter}`)
        assert.equal(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, `overflow on ${tab} at 412 px`)
        await click(page, '[data-action="close-detail"]')
      }
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: Inbox and Activity list scroll keep anchor row in place when item inserted at top', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      // Inbox
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-8"]\'))')
      const inboxBefore = await page.evaluate<number>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-ticket"][data-key="TK-8"]');
        list.scrollTop = Math.max(0, row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 80);
        return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      })()`)
      const newer = fx.now + 20_000
      await page.evaluate(`(() => {
        const newTicket = { key: 'TK-99', title: 'Brand new top ticket', state: 'in_progress', provider: 'kerjan', statusBucket: 'in_progress', tone: 'blue', repo: 'svc', follow: false, assignee: 'Alex', correlation: { status: 'cocok', reason: 'r' }, updatedAt: ${newer} };
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 5,
          tickets: [newTicket].concat(window.__snapshot.tickets)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-99"]\'))')
      const inboxAfter = await page.evaluate<number>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-ticket"][data-key="TK-8"]');
        return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      })()`)
      assert.ok(Math.abs(inboxAfter - inboxBefore) <= 1, `Inbox anchor drifted: before=${inboxBefore}, after=${inboxAfter}`)

      // Activity
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="kerjan:comment:TK-8:e8"]\'))')
      const actBefore = await page.evaluate<number>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-event"][data-id="kerjan:comment:TK-8:e8"]');
        list.scrollTop = Math.max(0, row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 80);
        return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      })()`)
      await page.evaluate(`(() => {
        const newEv = { id: 'kerjan:comment:TK-99:top', provider: 'kerjan', ticketKey: 'TK-99', kind: 'comment', title: 'Top activity', author: 'Zoe', subtitle: 'New', body: 'Hello', stateLabel: 'In progress', stateTone: 'blue', timestamp: ${newer + 1000}, unread: true, isBaseline: false, correlation: { status: 'cocok', reason: 'r' } };
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 6,
          events: [newEv].concat(window.__snapshot.events)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="kerjan:comment:TK-99:top"]\'))')
      const actAfter = await page.evaluate<number>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-event"][data-id="kerjan:comment:TK-8:e8"]');
        return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      })()`)
      assert.ok(Math.abs(actAfter - actBefore) <= 1, `Activity anchor drifted: before=${actBefore}, after=${actAfter}`)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: draft, focus, and caret survive refresh with content change', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\'))')
      await page.evaluate(`(() => {
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.focus();
        ta.value = 'Draft stays intact';
        ta.setSelectionRange(5, 5);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      const newer = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__detailDesc = 'Updated description during typing';
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 4,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'document.querySelector(".detail").textContent.includes("Updated description during typing")')
      const stateAfter = await page.evaluate<{ focused: boolean; val: string; pos: number }>(`(() => {
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        return { focused: document.activeElement === ta, val: ta.value, pos: ta.selectionStart };
      })()`)
      assert.equal(stateAfter.focused, true)
      assert.equal(stateAfter.val, 'Draft stays intact')
      assert.equal(stateAfter.pos, 5)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5: new comment event with unchanged updatedAt causes exactly one detail reload', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'window.__detailCalls === 1 && Boolean(document.querySelector(\'[data-comment-id="c1"]\'))')

      await page.evaluate(`(() => {
        window.__detailComments = window.__detailComments.concat([{ id: 'c-same-ts', author: 'Peer', createdAt: ${fx.now}, body: 'Comment without updatedAt bump' }]);
        const newEv = { id: 'kerjan:comment:TK-1:c-same-ts', provider: 'kerjan', ticketKey: 'TK-1', kind: 'comment', title: 'New comment', author: 'Peer', subtitle: 's', body: 'Comment without updatedAt bump', stateLabel: 'In progress', stateTone: 'blue', timestamp: ${fx.now}, unread: true, isBaseline: false, correlation: { status: 'cocok', reason: 'r' } };
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 9,
          events: [newEv].concat(window.__snapshot.events)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'window.__detailCalls === 2 && Boolean(document.querySelector(\'[data-comment-id="c-same-ts"]\'))')

      // Repeated broadcasts with the same comment event ID must NOT trigger another reload.
      await page.evaluate(`(() => {
        for (let i = 1; i <= 3; i++) {
          window.__emitPlugin('delivery.state', Object.assign({}, JSON.parse(JSON.stringify(window.__snapshot)), { revision: 10 + i }));
        }
      })()`)
      await sleep(80)
      assert.equal(await page.evaluate<number>('window.__detailCalls'), 2)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5b: edited comment (middle, anchor, first, last) plus appended comment keep order, text, scroll anchor, and zero errors', async () => {
    const cases: Array<{ label: string; editId: string; anchorId: string }> = [
      { label: 'middle', editId: 'c2', anchorId: 'c8' },
      { label: 'anchor', editId: 'c8', anchorId: 'c8' },
      { label: 'first', editId: 'c1', anchorId: 'c8' },
      { label: 'last', editId: 'c14', anchorId: 'c8' }
    ]
    for (const tc of cases) {
      const fx = makeScrollFixture()
      const page = await openPage(fx.snap, fx.scenario)
      try {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
        await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
        await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c14"]\'))')
        await page.evaluate(`window.__errs=[];window.addEventListener('unhandledrejection',e=>window.__errs.push(String(e.reason)));window.addEventListener('error',e=>window.__errs.push(e.message));`)
        const offsetBefore = await page.evaluate<number>(`(() => {
          const body = document.querySelector('.detailbody');
          const el = document.querySelector('[data-comment-id="${tc.anchorId}"]');
          body.scrollTop = Math.max(0, el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 90);
          return el.getBoundingClientRect().top - body.getBoundingClientRect().top;
        })()`)

        const marker = `EDITED_${tc.label.toUpperCase()}_BODY`
        const newer = fx.now + 10_000
        await page.evaluate(`(() => {
          window.__detailComments = window.__detailComments
            .map((c) => c.id === '${tc.editId}' ? Object.assign({}, c, { body: '${marker}\\nExtra edited line' }) : c)
            .concat([{ id: 'c15', author: 'Late', createdAt: ${newer}, body: 'Appended last comment' }]);
          window.__snapshot = Object.assign({}, window.__snapshot, {
            revision: 9,
            tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
          });
          window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
        })()`)
        await sleep(250)
        const r = await page.evaluate<{ errs: string[]; ids: string; want: string; body: string; offsetAfter: number }>(`(() => {
          const body = document.querySelector('.detailbody');
          const el = document.querySelector('[data-comment-id="${tc.anchorId}"]');
          return {
            errs: window.__errs,
            ids: Array.from(document.querySelectorAll('[data-comment-id]')).map((e) => e.getAttribute('data-comment-id')).join(','),
            want: window.__detailComments.map((c) => c.id).join(','),
            body: document.querySelector('.detail-comments').textContent,
            offsetAfter: el ? el.getBoundingClientRect().top - body.getBoundingClientRect().top : -9999
          };
        })()`)
        assert.deepEqual(r.errs, [], `${tc.label}: unexpected errors`)
        assert.equal(r.ids, r.want, `${tc.label}: ids mismatch`)
        assert.ok(r.body.includes(marker), `${tc.label}: edited body missing`)
        assert.ok(Math.abs(r.offsetAfter - offsetBefore) <= 1, `${tc.label}: offset drifted before=${offsetBefore} after=${r.offsetAfter}`)
      } finally {
        await page.close()
      }
    }
  })

  test('auto refresh v0.3.5b: deleted and reordered comments update cleanly without errors', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c8"]\'))')
      await page.evaluate(`window.__errs=[];window.addEventListener('unhandledrejection',e=>window.__errs.push(String(e.reason)));window.addEventListener('error',e=>window.__errs.push(e.message));`)
      const newer = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__detailComments = window.__detailComments
          .filter((c) => c.id !== 'c3' && c.id !== 'c10')
          .map((c) => c.id === 'c5' ? Object.assign({}, c, { body: 'Edited while reordered' }) : c)
          .reverse();
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 9,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(250)
      const r = await page.evaluate<{ errs: string[]; ids: string; want: string; body: string }>(`({
        errs: window.__errs,
        ids: Array.from(document.querySelectorAll('[data-comment-id]')).map((e) => e.getAttribute('data-comment-id')).join(','),
        want: window.__detailComments.map((c) => c.id).join(','),
        body: document.querySelector('.detail-comments').textContent
      })`)
      assert.deepEqual(r.errs, [])
      assert.equal(r.ids, r.want)
      assert.ok(r.body.includes('Edited while reordered'))
      assert.equal(r.body.includes('Comment body number 3.'), false)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5b: Inbox and Activity at scrollTop 0 stay at top and show new top item', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      // Inbox
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      const newer = fx.now + 20_000
      await page.evaluate(`(() => {
        const list = document.getElementById('items');
        list.scrollTop = 0;
        const nt = Object.assign({}, window.__snapshot.tickets[0], { key: 'TK-99', title: 'New top ticket', updatedAt: ${newer} });
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 5, tickets: [nt].concat(window.__snapshot.tickets) });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-99"]\'))')
      const inboxRes = await page.evaluate<{ scrollTop: number; visible: boolean }>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-ticket"][data-key="TK-99"]');
        const lr = list.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        return { scrollTop: list.scrollTop, visible: rr.top >= lr.top - 1 && rr.bottom <= lr.bottom + 1 };
      })()`)
      assert.equal(inboxRes.scrollTop, 0)
      assert.equal(inboxRes.visible, true)

      // Activity
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="kerjan:comment:TK-1:e1"]\'))')
      await page.evaluate(`(() => {
        const list = document.getElementById('items');
        list.scrollTop = 0;
        const ev = { id: 'kerjan:comment:TK-99:top', provider: 'kerjan', ticketKey: 'TK-99', kind: 'comment', title: 'New top activity', author: 'Zoe', subtitle: 'New', body: 'Hello', stateLabel: 'In progress', stateTone: 'blue', timestamp: ${newer + 1000}, unread: true, isBaseline: false, correlation: { status: 'cocok', reason: 'r' } };
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 6, events: [ev].concat(window.__snapshot.events) });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="kerjan:comment:TK-99:top"]\'))')
      const actRes = await page.evaluate<{ scrollTop: number; visible: boolean }>(`(() => {
        const list = document.getElementById('items');
        const row = document.querySelector('[data-action="choose-event"][data-id="kerjan:comment:TK-99:top"]');
        const lr = list.getBoundingClientRect();
        const rr = row.getBoundingClientRect();
        return { scrollTop: list.scrollTop, visible: rr.top >= lr.top - 1 && rr.bottom <= lr.bottom + 1 };
      })()`)
      assert.equal(actRes.scrollTop, 0)
      assert.equal(actRes.visible, true)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5b: detail at scrollTop 0 stays at 0 with longer title and with reload error banner', async () => {
    const fx = makeScrollFixture()
    const scenario = fx.scenario + `
      window.__failDetail = false;
      const origDetail = window.__handlers['delivery.getTicketDetail'];
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        if (window.__failDetail) return { ok: false, error: 'Upstream HTTP 503' };
        return origDetail(input);
      };
    `
    const page = await openPage(fx.snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c8"]\'))')
      await page.evaluate(`document.querySelector('.detailbody').scrollTop = 0`)

      // Longer title at top
      const t1 = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 9,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { title: 'A much longer title '.repeat(20), updatedAt: ${t1} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, `document.querySelector('#detailHeadSlot').textContent.includes('A much longer title')`)
      await sleep(80)
      assert.equal(await page.evaluate<number>(`document.querySelector('.detailbody').scrollTop`), 0)

      // Reload error banner at top
      const t2 = fx.now + 20_000
      await page.evaluate(`(() => {
        window.__failDetail = true;
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 10,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${t2} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, `Boolean(document.querySelector('[data-detail-reload-error="true"]'))`)
      await sleep(80)
      const afterBanner = await page.evaluate<{ scrollTop: number; visible: boolean }>(`(() => {
        const body = document.querySelector('.detailbody');
        const banner = document.querySelector('[data-detail-reload-error="true"]');
        const br = body.getBoundingClientRect();
        const er = banner.getBoundingClientRect();
        return { scrollTop: body.scrollTop, visible: er.top >= br.top - 1 && er.bottom <= br.bottom + 1 };
      })()`)
      assert.equal(afterBanner.scrollTop, 0)
      assert.equal(afterBanner.visible, true)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5b: throw inside in-place comment patch falls back to full detail render keeping scroll anchor', async () => {
    const fx = makeScrollFixture()
    const page = await openPage(fx.snap, fx.scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c14"]\'))')
      await page.evaluate(`(() => {
        window.__errs = [];
        window.addEventListener('unhandledrejection', (e) => window.__errs.push(String(e.reason)));
        window.addEventListener('error', (e) => window.__errs.push(e.message));
        const origInsertBefore = Node.prototype.insertBefore;
        window.__injectedThrow = false;
        Node.prototype.insertBefore = function (newNode, refNode) {
          if (!window.__injectedThrow && this.classList && this.classList.contains('detail-comments')) {
            window.__injectedThrow = true;
            throw new Error('simulated DOM error');
          }
          return origInsertBefore.call(this, newNode, refNode);
        };
      })()`)
      const offsetBefore = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        body.scrollTop = Math.max(0, c8.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 90);
        return c8.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)
      const newer = fx.now + 10_000
      await page.evaluate(`(() => {
        window.__detailComments = window.__detailComments.concat([{ id: 'c15', author: 'Fallback', createdAt: ${newer}, body: 'Recovered via fallback' }]);
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 9,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${newer} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(250)
      const r = await page.evaluate<{ threw: boolean; errs: string[]; ids: string; want: string; offsetAfter: number }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c8 = document.querySelector('[data-comment-id="c8"]');
        return {
          threw: window.__injectedThrow,
          errs: window.__errs,
          ids: Array.from(document.querySelectorAll('[data-comment-id]')).map((e) => e.getAttribute('data-comment-id')).join(','),
          want: window.__detailComments.map((c) => c.id).join(','),
          offsetAfter: c8 ? c8.getBoundingClientRect().top - body.getBoundingClientRect().top : -9999
        };
      })()`)
      assert.equal(r.threw, true)
      assert.deepEqual(r.errs, [])
      assert.equal(r.ids, r.want)
      assert.ok(Math.abs(r.offsetAfter - offsetBefore) <= 1, `offset drifted: before=${offsetBefore} after=${r.offsetAfter}`)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5c: unchanged refresh keeps DOM nodes and text selection when description and comment contain quotes', async () => {
    const fx = makeScrollFixture()
    const scenario = fx.scenario.replace(
      "window.__detailDesc = 'Initial description line 1\\nInitial description line 2';",
      "window.__detailDesc = \"It's a \\\"quoted\\\" description line 1\\nLine 2\";"
    ) + `
      window.__detailComments = window.__detailComments.map((c) =>
        c.id === 'c2' ? Object.assign({}, c, { body: "Author's \\"quoted\\" comment body for selection" }) : c
      );
    `
    const page = await openPage(fx.snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c2"]\'))')

      const before = await page.evaluate<{ selText: string }>(`(() => {
        const desc = document.querySelector('[data-detail-description] .detail-text');
        const c2 = document.querySelector('[data-comment-id="c2"]');
        window.__savedDescNode = desc;
        window.__savedCommentNode = c2;
        const tn = c2.querySelector('.detail-text').firstChild;
        const range = document.createRange();
        range.setStart(tn, 0);
        range.setEnd(tn, 17);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return { selText: sel.toString() };
      })()`)
      assert.equal(before.selText, 'Author\'s "quoted"')

      // Trigger first refresh right after opening (before any __ddHtml exists on initial renderDetail nodes).
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 2 });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(120)

      // Also force a detail reload with identical quoted description & comment.
      const tSame = fx.now
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 3,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${tSame + 1} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'window.__detailCalls === 2')
      await sleep(80)

      const after = await page.evaluate<{ sameDesc: boolean; sameComment: boolean; selText: string }>(`(() => ({
        sameDesc: document.querySelector('[data-detail-description] .detail-text') === window.__savedDescNode,
        sameComment: document.querySelector('[data-comment-id="c2"]') === window.__savedCommentNode,
        selText: window.getSelection().toString()
      }))()`)
      assert.equal(after.sameDesc, true, 'quoted description node was replaced')
      assert.equal(after.sameComment, true, 'quoted comment node was replaced')
      assert.equal(after.selText, before.selText, 'selection inside quoted comment was lost')
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5c: own comment post hides new-comment button, keeps scroll, and still counts peer comment arriving together', async () => {
    const fx = makeScrollFixture()
    const scenario = fx.scenario + `
      window.__addPeerWithOwn = false;
      window.__handlers['delivery.addTicketComment'] = async function (input) {
        const ts = ${fx.now + 10_000};
        window.__detailComments = window.__detailComments.concat([{ id: 'c-own-' + ts, author: 'Me', createdAt: ts, body: input.body }]);
        if (window.__addPeerWithOwn) {
          window.__detailComments = window.__detailComments.concat([{ id: 'c-peer-' + ts, author: 'Peer', createdAt: ts + 1, body: 'Peer reply arriving at same time' }]);
        }
        return {
          ok: true,
          message: 'Comment added.',
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ts }
        };
      };
    `
    const page = await openPage(fx.snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\'))')

      const offsetBefore = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c3 = document.querySelector('[data-comment-id="c3"]');
        body.scrollTop = Math.max(0, c3.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 80);
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.value = 'My own posted comment';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return c3.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)
      await click(page, '[data-action="submit-write-comment"][data-key="TK-1"]')
      await waitFor(page, `document.querySelector('.detail-comments').textContent.includes('My own posted comment')`)
      await sleep(80)

      const ownOnly = await page.evaluate<{ hasBtn: boolean; offsetAfter: number; scrollTop: number }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c3 = document.querySelector('[data-comment-id="c3"]');
        return {
          hasBtn: Boolean(document.querySelector('[data-action="scroll-new-comments"]')),
          offsetAfter: c3.getBoundingClientRect().top - body.getBoundingClientRect().top,
          scrollTop: body.scrollTop
        };
      })()`)
      assert.equal(ownOnly.hasBtn, false, 'own comment must not show new comment button')
      assert.ok(ownOnly.scrollTop > 100, `own post threw reader to top: scrollTop=${ownOnly.scrollTop}`)
      assert.ok(Math.abs(ownOnly.offsetAfter - offsetBefore) <= 1, `offset drifted: before=${offsetBefore} after=${ownOnly.offsetAfter}`)

      // Second post where a peer comment arrives in the exact same reload -> shows "1 new comment" (not 2).
      await page.evaluate(`(() => {
        window.__addPeerWithOwn = true;
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.value = 'Second own comment';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await click(page, '[data-action="submit-write-comment"][data-key="TK-1"]')
      await waitFor(page, `document.querySelector('.detail-comments').textContent.includes('Peer reply arriving at same time')`)
      await sleep(80)
      const btnText = await page.evaluate<string>(`(() => {
        const btn = document.querySelector('[data-action="scroll-new-comments"]');
        return btn ? btn.textContent.trim() : '';
      })()`)
      assert.equal(btnText, '1 new comment')
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5c: failed comment post keeps scroll and typed text, and detail status change keeps scroll', async () => {
    const fx = makeScrollFixture()
    const scenario = fx.scenario + `
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true, binding: 'b-sc', mode: 'live',
          canChangeStatus: true,
          statusOptions: [{ id: 'in_progress', label: 'In progress', confirmFinal: false }, { id: 'in_review', label: 'In review', confirmFinal: false }],
          canComment: true, canEdit: true, assignees: [],
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: 'in_progress', estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${fx.now} }
        };
      };
      window.__handlers['delivery.addTicketComment'] = async function () {
        return { ok: false, message: 'Server rejected comment.' };
      };
      window.__handlers['delivery.updateTicketStatus'] = async function (input) {
        return {
          ok: true,
          message: 'Status updated.',
          ticket: { key: input.ticketKey, provider: 'kerjan', title: input.ticketKey, description: 'd', descriptionEditable: true, state: input.statusId, estimate: null, estimateSupported: false, assigneeId: null, assigneeSupported: false, unassignAllowed: false, updatedAt: ${fx.now + 5000} }
        };
      };
    `
    const page = await openPage(fx.snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="TK-1"]\'))')

      const beforeFail = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c6 = document.querySelector('[data-comment-id="c6"]');
        body.scrollTop = Math.max(0, c6.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 80);
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        ta.value = 'Keep this failed draft';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return c6.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)
      await click(page, '[data-action="submit-write-comment"][data-key="TK-1"]')
      await waitFor(page, `document.querySelector('.detail').textContent.includes('Server rejected comment.')`)
      const afterFail = await page.evaluate<{ val: string; scrollTop: number; offsetAfter: number }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c6 = document.querySelector('[data-comment-id="c6"]');
        const ta = document.querySelector('[data-write-field="comment"][data-key="TK-1"]');
        return { val: ta.value, scrollTop: body.scrollTop, offsetAfter: c6.getBoundingClientRect().top - body.getBoundingClientRect().top };
      })()`)
      assert.equal(afterFail.val, 'Keep this failed draft')
      assert.ok(afterFail.scrollTop > 100, `failed post reset scroll to ${afterFail.scrollTop}`)
      assert.ok(Math.abs(afterFail.offsetAfter - beforeFail) <= 1, `failed post offset drifted: before=${beforeFail} after=${afterFail.offsetAfter}`)

      // Status change from detail keeps scroll position.
      await click(page, '[data-action="toggle-edit-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'#writeStatusSel\'))')
      const beforeStatus = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.detailbody');
        const c6 = document.querySelector('[data-comment-id="c6"]');
        body.scrollTop = Math.max(0, c6.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 80);
        const sel = document.querySelector('#writeStatusSel');
        sel.value = 'in_review';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return c6.getBoundingClientRect().top - body.getBoundingClientRect().top;
      })()`)
      await click(page, '[data-action="submit-write-status"][data-key="TK-1"]')
      await waitFor(page, `document.querySelector('.detail').textContent.includes('Status updated.')`)
      const afterStatus = await page.evaluate<{ scrollTop: number; offsetAfter: number }>(`(() => {
        const body = document.querySelector('.detailbody');
        const c6 = document.querySelector('[data-comment-id="c6"]');
        return { scrollTop: body.scrollTop, offsetAfter: c6.getBoundingClientRect().top - body.getBoundingClientRect().top };
      })()`)
      assert.ok(afterStatus.scrollTop > 100, `status change reset scroll to ${afterStatus.scrollTop}`)
      assert.ok(Math.abs(afterStatus.offsetAfter - beforeStatus) <= 1, `status change offset drifted: before=${beforeStatus} after=${afterStatus.offsetAfter}`)
    } finally {
      await page.close()
    }
  })

  test('auto refresh v0.3.5c: throwing patch logs one console.warn without ticket or comment text', async () => {
    const fx = makeScrollFixture()
    const secretTicketText = 'PRIVATE_TICKET_TITLE_TOKEN'
    const secretCommentText = 'PRIVATE_COMMENT_BODY_TOKEN'
    const snap = makeSnapshot({
      ...fx.snap,
      tickets: fx.snap.tickets.map((t, i) => i === 0 ? { ...t, title: secretTicketText } : t)
    })
    const scenario = fx.scenario + `
      window.__warns = [];
      const origWarn = console.warn;
      console.warn = function () {
        window.__warns.push(Array.from(arguments).map(String).join(' '));
        return origWarn.apply(console, arguments);
      };
      window.__detailComments = window.__detailComments.map((c, i) => i === 0 ? Object.assign({}, c, { body: '${secretCommentText}' }) : c);
    `
    const page = await openPage(snap, scenario)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: fx.width, height: fx.height, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="TK-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="TK-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-comment-id="c14"]\'))')
      await page.evaluate(`(() => {
        const origInsertBefore = Node.prototype.insertBefore;
        window.__injectedThrow = false;
        Node.prototype.insertBefore = function (newNode, refNode) {
          if (!window.__injectedThrow && this.classList && this.classList.contains('detail-comments')) {
            window.__injectedThrow = true;
            throw new Error('simulated DOM error');
          }
          return origInsertBefore.call(this, newNode, refNode);
        };
        window.__detailComments = window.__detailComments.concat([{ id: 'c15', author: 'Fallback', createdAt: ${fx.now + 10_000}, body: 'Recovered' }]);
        window.__snapshot = Object.assign({}, window.__snapshot, {
          revision: 9,
          tickets: window.__snapshot.tickets.map((t, i) => i === 0 ? Object.assign({}, t, { updatedAt: ${fx.now + 10_000} }) : t)
        });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(200)
      const r = await page.evaluate<{ threw: boolean; warns: string[] }>('({ threw: window.__injectedThrow, warns: window.__warns })')
      assert.equal(r.threw, true)
      assert.equal(r.warns.length, 1, `expected 1 warning, got: ${JSON.stringify(r.warns)}`)
      assert.match(r.warns[0], /simulated DOM error/)
      assert.equal(r.warns[0].includes(secretTicketText), false)
      assert.equal(r.warns[0].includes(secretCommentText), false)
      assert.equal(r.warns[0].includes('TK-1'), false)
    } finally {
      await page.close()
    }
  })

  test('ticket search v0.3.5: all four tabs search, Activity filters locally only, stale answer dropped, focus/caret/scroll kept, HTML escaped, clear restores Board, open searched ticket survives refresh', async () => {
    const now = Date.now() - 30_000
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        kerjanProject: 'SYN'
      },
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      },
      tickets: [
        {
          key: 'SYN-1',
          title: 'Loaded billing ticket',
          state: 'in_progress',
          provider: 'kerjan',
          statusBucket: 'in_progress',
          tone: 'blue',
          repo: 'svc',
          follow: false,
          assignee: 'Me',
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now
        }
      ],
      events: [
        {
          id: 'kerjan:comment:SYN-1:e1',
          provider: 'kerjan',
          ticketKey: 'SYN-1',
          kind: 'comment',
          title: 'Loaded comment',
          author: 'Me',
          subtitle: 'Sub',
          body: 'Body',
          stateLabel: 'In progress',
          stateTone: 'blue',
          timestamp: now,
          unread: true,
          isBaseline: false,
          correlation: { status: 'cocok', reason: 'r' }
        }
      ]
    })
    const scenario = `
      window.__xss = 0;
      window.__searchCalls = [];
      window.__releaseSlow = null;
      window.__handlers['delivery.getState'] = async function () { return JSON.parse(JSON.stringify(window.__snapshot)); };
      window.__handlers['delivery.getWorkView'] = async function (input) {
        const rows = Array.from({ length: 18 }, (_, i) => ({
          key: 'SYN-' + (i + 1),
          title: 'Board card ' + (i + 1),
          state: 'todo',
          statusBucket: 'todo',
          tone: 'gray',
          provider: 'kerjan',
          assignedToMe: true,
          updatedAt: ${now} - i * 1000
        }));
        return {
          view: input.view,
          source: input.source,
          assignedToMe: true,
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [], tickets: rows, totalCount: rows.length, truncated: false }],
          sprints: [],
          tickets: rows,
          totalCount: rows.length,
          truncated: false
        };
      };
      window.__handlers['delivery.searchTickets'] = async function (input) {
        window.__searchCalls.push(input.query);
        if (input.query === 'slowold') {
          await new Promise((r) => { window.__releaseSlow = r; });
          return {
            query: 'slowold',
            mode: 'live',
            generatedAt: ${now},
            sources: [{ provider: 'kerjan', status: 'ok', truncated: false }],
            tickets: [{ key: 'SYN-999', displayKey: 'SYN-999', title: 'STALE OLD RESULT', state: 'done', statusBucket: 'done', tone: 'green', provider: 'kerjan', updatedAt: ${now} }],
            totalCount: 1,
            truncated: false
          };
        }
        return {
          query: input.query,
          mode: 'live',
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', notice: 'Searches key and title only, not description or comments.', truncated: false }],
          tickets: [
            { key: 'SYN-1', displayKey: 'SYN-1', title: 'Loaded billing ticket', state: 'in_progress', statusBucket: 'in_progress', tone: 'blue', provider: 'kerjan', updatedAt: ${now} },
            { key: 'SYN-40', displayKey: 'SYN-40', title: 'Billing <img src=x onerror="window.__xss=1"> old done', state: 'done', statusBucket: 'done', tone: 'green', provider: 'kerjan', assignee: 'Maya', updatedAt: ${now - 86400_000} }
          ],
          totalCount: 2,
          truncated: false
        };
      };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        return {
          ok: true,
          mode: 'live',
          ticketKey: input.ticketKey,
          provider: 'kerjan',
          description: 'Full description for ' + input.ticketKey,
          comments: [{ id: 'sc1', author: 'Maya', createdAt: ${now}, body: 'Full comment for ' + input.ticketKey }],
          totalComments: 1,
          updatedAt: ${now}
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      // 1. Inbox at 1280 px: loaded match + All tickets group without duplicate SYN-1, HTML escaped, focus & caret kept.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
      await waitFor(page, 'Boolean(document.getElementById("searchInput"))')
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.focus();
        inp.value = 'billing';
        inp.setSelectionRange(4, 4);
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-searched-ticket"][data-key="SYN-40"]\'))')
      const inboxCheck = await page.evaluate<{
        allHead: boolean
        dupCount: number
        xss: number
        focused: boolean
        caret: number
        noOverflow: boolean
        hasImg: boolean
      }>(`(() => {
        const inp = document.getElementById('searchInput');
        return {
          allHead: Boolean(document.querySelector('[data-search-all-head="true"]')),
          dupCount: document.querySelectorAll('[data-action="choose-searched-ticket"][data-key="SYN-1"]').length,
          xss: window.__xss,
          focused: document.activeElement === inp,
          caret: inp.selectionStart,
          noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
          hasImg: Boolean(document.querySelector('[data-key="SYN-40"] img'))
        };
      })()`)
      assert.equal(inboxCheck.allHead, true)
      assert.equal(inboxCheck.dupCount, 0, 'SYN-1 already in loaded matches must not duplicate under All tickets')
      assert.equal(inboxCheck.xss, 0)
      assert.equal(inboxCheck.hasImg, false)
      assert.equal(inboxCheck.focused, true)
      assert.equal(inboxCheck.caret, 4)
      assert.equal(inboxCheck.noOverflow, true)

      // 2. Open searched ticket SYN-40 -> full description + comment shown, survives auto refresh even though not in snapshot.
      await click(page, '[data-action="choose-searched-ticket"][data-key="SYN-40"]')
      await waitFor(page, `document.querySelector('.detail').textContent.includes('Full comment for SYN-40')`)
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 2 });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(100)
      assert.equal(await page.evaluate<boolean>(`document.querySelector('.detail').textContent.includes('Full description for SYN-40')`), true)
      assert.equal(await page.evaluate<boolean>(`window.__snapshot.tickets.some((t) => t.key === 'SYN-40')`), false)

      // 3. Stale response for older query is ignored.
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'slowold';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'typeof window.__releaseSlow === "function"')
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'billing';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'window.__searchCalls.filter((x) => x === "billing").length >= 2')
      await page.evaluate('window.__releaseSlow()')
      await sleep(120)
      assert.equal(await page.evaluate<boolean>(`document.body.textContent.includes('STALE OLD RESULT')`), false)

      // 4. Activity tab keeps filtering activity only (no new searchTickets calls).
      const callsBeforeAct = await page.evaluate<number>('window.__searchCalls.length')
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.getElementById("searchInput"))')
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'actonly';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await sleep(450)
      assert.equal(await page.evaluate<number>('window.__searchCalls.length'), callsBeforeAct)

      // 5. Board, Sprint, Backlog have search boxes; clearing restores Board view with saved scroll; 340 px no overflow.
      await click(page, '[data-action="clear-search"]')
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector(\'.board-col[data-board-col="todo"] .board-col-body\'))')
      const boardScrollBefore = await page.evaluate<number>(`(() => {
        const b = document.querySelector('.board-col[data-board-col="todo"] .board-col-body');
        b.scrollTop = 180;
        return b.scrollTop;
      })()`)
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'billing';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-work-search-results="true"] [data-key="SYN-40"]\'))')
      // Check 340 px horizontal overflow on search results.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 700, deviceScaleFactor: 1, mobile: false })
      await sleep(50)
      assert.equal(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, 'overflow at 340 px')

      // Clear via Escape -> Board returns with scroll position restored.
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.focus();
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'.board-col[data-board-col="todo"] .board-col-body\'))')
      assert.equal(await page.evaluate<number>(`document.querySelector('.board-col[data-board-col="todo"] .board-col-body').scrollTop`), boardScrollBefore)

      for (const tab of ['sprint', 'backlog']) {
        await click(page, `#tab-${tab}`)
        await waitFor(page, 'Boolean(document.getElementById("searchInput"))')
      }
    } finally {
      await page.close()
    }
  })

  test('ticket search v0.3.5 part 3 fix: mode or connection change with active query re-runs search instead of showing false empty state', async () => {
    const now = Date.now() - 30_000
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...DEFAULT_SETTINGS, demoMode: false, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      secretStatus: { protection: 'os-keyring', configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false } },
      tickets: [],
      events: []
    })
    const scenario = `
      window.__searchModes = [];
      window.__handlers['delivery.getState'] = async function () { return JSON.parse(JSON.stringify(window.__snapshot)); };
      window.__handlers['delivery.searchTickets'] = async function (input) {
        window.__searchModes.push(window.__snapshot.mode);
        return {
          query: input.query,
          mode: window.__snapshot.mode,
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', truncated: false }],
          tickets: [{
            key: window.__snapshot.mode === 'demo' ? 'DEMO-101' : 'SYN-1',
            displayKey: window.__snapshot.mode === 'demo' ? 'DEMO-101' : 'SYN-1',
            title: window.__snapshot.mode === 'demo' ? 'Demo match result' : 'Live match result',
            state: 'todo',
            statusBucket: 'todo',
            tone: 'gray',
            provider: 'kerjan',
            updatedAt: ${now}
          }],
          totalCount: 1,
          truncated: false
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.getElementById("searchInput"))')
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'match';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, `document.body.textContent.includes('Live match result')`)

      // Switch mode to demo while query stays in the box.
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, { mode: 'demo', revision: 2 });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, `document.body.textContent.includes('Demo match result')`)
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('[data-search-empty="true"]'))`), false)
      assert.deepEqual(await page.evaluate<string[]>('window.__searchModes'), ['live', 'demo'])
    } finally {
      await page.close()
    }
  })

  test('ticket search v0.3.5 cleanup: native search clear hidden, no repeated source prefix in notice, Follow hidden outside Inbox snapshot and kept for Inbox', async () => {
    const now = Date.now() - 30_000
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...DEFAULT_SETTINGS, demoMode: false, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp', kerjanProject: 'SYN' },
      secretStatus: { protection: 'os-keyring', configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false } },
      tickets: [
        {
          key: 'SYN-1',
          title: 'Inbox ticket',
          state: 'in_progress',
          provider: 'kerjan',
          statusBucket: 'in_progress',
          tone: 'blue',
          repo: 'svc',
          follow: false,
          assignee: 'Me',
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now
        }
      ],
      events: []
    })
    const scenario = `
      window.__followCalls = [];
      window.__handlers['delivery.getState'] = async function () { return JSON.parse(JSON.stringify(window.__snapshot)); };
      window.__handlers['delivery.toggleFollow'] = async function (input) {
        window.__followCalls.push(input.ticketKey);
        window.__snapshot = Object.assign({}, window.__snapshot, {
          tickets: window.__snapshot.tickets.map((t) => t.key === input.ticketKey ? Object.assign({}, t, { follow: !t.follow }) : t)
        });
        return JSON.parse(JSON.stringify(window.__snapshot));
      };
      window.__handlers['delivery.getWorkView'] = async function (input) {
        const rows = [{ key: 'SYN-90', title: 'Board only ticket', state: 'todo', statusBucket: 'todo', tone: 'gray', provider: 'kerjan', assignedToMe: true, updatedAt: ${now} }];
        return {
          view: input.view,
          source: input.source,
          assignedToMe: true,
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', sprints: [], tickets: rows, totalCount: 1, truncated: false }],
          sprints: [],
          tickets: rows,
          totalCount: 1,
          truncated: false
        };
      };
      window.__handlers['delivery.searchTickets'] = async function (input) {
        return {
          query: input.query,
          mode: 'live',
          generatedAt: ${now},
          sources: [{ provider: 'kerjan', status: 'ok', notice: 'Searches key and title only, not description or comments.', truncated: false }],
          tickets: [{ key: 'SYN-77', displayKey: 'SYN-77', title: 'Search only ticket', state: 'done', statusBucket: 'done', tone: 'green', provider: 'kerjan', updatedAt: ${now} }],
          totalCount: 1,
          truncated: false
        };
      };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        return { ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'desc', comments: [], totalComments: 0, updatedAt: ${now} };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.getElementById("searchInput"))')

      // Item 2: stylesheet hides the browser's native ::-webkit-search-cancel-button (Blink does not expose UA shadow pseudos via getComputedStyle).
      const hasNativeCancelRule = await page.evaluate<boolean>(`(() => {
        for (const sheet of Array.from(document.styleSheets)) {
          let rules = [];
          try { rules = Array.from(sheet.cssRules || []); } catch { continue; }
          for (const rule of rules) {
            if (rule.selectorText && rule.selectorText.includes('::-webkit-search-cancel-button') &&
              (rule.style.display === 'none' || rule.style.getPropertyValue('-webkit-appearance') === 'none')) {
              return true;
            }
          }
        }
        return false;
      })()`)
      assert.equal(hasNativeCancelRule, true, 'missing CSS rule hiding ::-webkit-search-cancel-button')

      // Item 4a: Inbox ticket STILL shows Follow and works.
      await click(page, '[data-action="choose-ticket"][data-key="SYN-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail [data-action="toggle-follow"][data-key="SYN-1"]\'))')
      await click(page, '.detail [data-action="toggle-follow"][data-key="SYN-1"]')
      await waitFor(page, 'window.__followCalls.length === 1 && window.__followCalls[0] === "SYN-1"')

      // Item 3 & 4b: searched ticket not in snapshot shows NO repeated "Kerjan: Kerjan" and hides Follow.
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'only';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-searched-ticket"][data-key="SYN-77"]\'))')
      const noticeText = await page.evaluate<string>(`(document.querySelector('[data-search-notice="true"]') || {}).textContent || ''`)
      assert.equal(/Kerjan:\s*Kerjan/i.test(noticeText), false, `repeated provider name in notice: ${noticeText}`)
      await click(page, '[data-action="choose-searched-ticket"][data-key="SYN-77"]')
      await waitFor(page, `document.querySelector('.detail h2').textContent.includes('Search only ticket')`)
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('.detail [data-action="toggle-follow"]'))`), false, 'Follow must be hidden for searched ticket not in snapshot')

      // Item 4c: Board ticket not in snapshot also hides Follow.
      await click(page, '[data-action="clear-search"]')
      await click(page, '#tab-board')
      await waitFor(page, 'Boolean(document.querySelector(\'.work-card[data-key="SYN-90"]\'))')
      await click(page, '.work-card[data-key="SYN-90"]')
      await waitFor(page, `document.querySelector('.detail h2').textContent.includes('Board only ticket')`)
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('.detail [data-action="toggle-follow"]'))`), false, 'Follow must be hidden for Board ticket not in snapshot')
    } finally {
      await page.close()
    }
  })

  test('frozen detail pane v0.3.5: dropping open Inbox ticket removes Follow button, keeps node/text/draft/scroll, moves focus if Follow focused, and restores Follow when ticket returns', async () => {
    const now = Date.now() - 30_000
    const ticket = {
      key: 'SYN-1',
      title: 'Frozen pane ticket',
      state: 'in_progress',
      provider: 'kerjan' as const,
      statusBucket: 'in_progress' as const,
      tone: 'blue' as const,
      repo: 'svc',
      follow: false,
      assignee: 'Me',
      correlation: { status: 'cocok' as const, reason: 'r' },
      updatedAt: now
    }
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...DEFAULT_SETTINGS,
        demoMode: false,
        kerjanEnabled: true,
        kerjanUrl: 'https://kerjan.example.invalid/mcp',
        kerjanProject: 'SYN',
        allowTicketWrites: true
      },
      secretStatus: { protection: 'os-keyring', configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false } },
      tickets: [ticket],
      events: []
    })
    const scenario = `
      window.__handlers['delivery.getState'] = async function () { return JSON.parse(JSON.stringify(window.__snapshot)); };
      window.__handlers['delivery.getTicketDetail'] = async function (input) {
        return {
          ok: true,
          mode: 'live',
          ticketKey: input.ticketKey,
          provider: 'kerjan',
          description: 'SYN frozen description text',
          comments: [{ id: 'c1', author: 'Peer', createdAt: ${now}, body: 'SYN comment stays visible' }],
          totalComments: 1,
          updatedAt: ${now}
        };
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async function (input) {
        return {
          ok: true,
          binding: 'b-syn',
          mode: 'live',
          canChangeStatus: false,
          statusOptions: [],
          canComment: true,
          canEdit: false,
          assignees: [],
          ticket: {
            key: input.ticketKey,
            provider: 'kerjan',
            title: 'Frozen pane ticket',
            description: 'SYN frozen description text',
            descriptionEditable: false,
            state: 'in_progress',
            estimate: null,
            estimateSupported: false,
            assigneeId: null,
            assigneeSupported: false,
            unassignAllowed: false,
            updatedAt: ${now}
          }
        };
      };
    `
    const page = await openPage(snap, scenario)
    try {
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-ticket"][data-key="SYN-1"]\'))')
      await click(page, '[data-action="choose-ticket"][data-key="SYN-1"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="comment"][data-key="SYN-1"]\'))')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail [data-action="toggle-follow"][data-key="SYN-1"]\'))')

      // Save .detail node, type draft in comment box, and focus Follow to verify focus handoff on removal.
      await page.evaluate(`(() => {
        window.__savedDetailNode = document.querySelector('.detail');
        const ta = document.querySelector('[data-write-field="comment"][data-key="SYN-1"]');
        ta.value = 'My unsent draft';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.detail [data-action="toggle-follow"][data-key="SYN-1"]').focus();
      })()`)

      // Poll drops SYN-1 from snapshot.
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 2, tickets: [] });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await sleep(80)

      const dropped = await page.evaluate<{
        sameDetail: boolean
        hasFollow: boolean
        hasDesc: boolean
        draftVal: string
        activeAction: string | null
      }>(`(() => ({
        sameDetail: document.querySelector('.detail') === window.__savedDetailNode,
        hasFollow: Boolean(document.querySelector('.detail [data-action="toggle-follow"]')),
        hasDesc: document.querySelector('.detail').textContent.includes('SYN frozen description text'),
        draftVal: document.querySelector('[data-write-field="comment"][data-key="SYN-1"]').value,
        activeAction: document.activeElement ? document.activeElement.getAttribute('data-action') : null
      }))()`)
      assert.equal(dropped.sameDetail, true, 'frozen .detail node must stay mounted')
      assert.equal(dropped.hasFollow, false, 'Follow button must be removed when ticket leaves snapshot')
      assert.equal(dropped.hasDesc, true)
      assert.equal(dropped.draftVal, 'My unsent draft')
      assert.equal(dropped.activeAction, 'close-detail')

      // Poll restores SYN-1 to snapshot -> Follow button returns cleanly.
      await page.evaluate(`(() => {
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 3, tickets: [${JSON.stringify(ticket)}] });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));
      })()`)
      await waitFor(page, 'Boolean(document.querySelector(\'.detail [data-action="toggle-follow"][data-key="SYN-1"]\'))')
    } finally {
      await page.close()
    }
  })

  test('v0.3.6 MR branches: row, event card, and step show source → target, wrap long names, keep Build as Branch:, escape HTML, support fallback & search, no overflow at 320 px and wide', async () => {
    const now = Date.now() - 30_000
    const longBranch = 'feature/DEMO-102-a-very-long-description-of-the-change'
    const xssBranch = 'feat/<img src=x onerror="window.__xss=1">'
    const snap = makeSnapshot({
      mode: 'live',
      tickets: [
        {
          key: 'DEMO-102',
          title: 'Date range filter',
          state: 'In review',
          provider: 'kerjan',
          statusBucket: 'review',
          tone: 'amber',
          repo: 'web-app',
          follow: false,
          mr: {
            provider: 'gitlab',
            iid: 57,
            repo: 'web-app',
            sourceBranch: longBranch,
            targetBranch: 'development',
            reviewLabel: 'Changes requested',
            reviewTone: 'amber',
            sha: 'f0e1d2c3b4a5',
            url: 'https://gitlab.example.invalid/demo-team/web-app/-/merge_requests/57'
          },
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now
        }
      ],
      events: [
        {
          id: 'gl:57',
          provider: 'gitlab',
          ticketKey: 'DEMO-102',
          kind: 'mr',
          title: 'MR !57 open',
          author: 'Alex',
          subtitle: 'web-app → development',
          body: 'Long branch MR',
          url: 'https://gitlab.example.invalid/demo-team/web-app/-/merge_requests/57',
          repo: 'web-app',
          sourceBranch: longBranch,
          branch: 'development',
          sha: 'f0e1d2c3b4a5',
          mrIid: 57,
          stateLabel: 'Changes requested',
          stateTone: 'amber',
          timestamp: now,
          unread: true,
          correlation: { status: 'cocok', reason: 'r' }
        },
        {
          id: 'gl:old',
          provider: 'gitlab',
          ticketKey: null,
          kind: 'mr',
          title: 'MR !10 legacy',
          author: 'Sam',
          subtitle: 'api-service → main',
          body: 'No sourceBranch stored',
          url: 'https://gitlab.example.invalid/demo-team/api-service/-/merge_requests/10',
          repo: 'api-service',
          branch: 'main',
          mrIid: 10,
          timestamp: now - 5000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'gl:xss',
          provider: 'gitlab',
          ticketKey: null,
          kind: 'mr',
          title: 'MR !11 xss',
          author: 'Sam',
          subtitle: 'sec-service → main',
          body: 'Branch has HTML',
          url: 'https://gitlab.example.invalid/demo-team/sec-service/-/merge_requests/11',
          repo: 'sec-service',
          sourceBranch: xssBranch,
          branch: 'main',
          mrIid: 11,
          timestamp: now - 10_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jk:99',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #99 passed',
          author: 'web-app',
          subtitle: 'web-app · ok',
          body: 'Build ok',
          url: 'https://jenkins.example.invalid/job/web-app/99/',
          repo: 'web-app',
          branch: 'main',
          buildNumber: 99,
          timestamp: now - 15_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
    })
    const page = await openPage(snap, `window.__xss = 0;`)
    try {
      for (const width of [320, 1280]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
        await click(page, '#tab-activity')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="gl:57"]\'))')
        const listCheck = await page.evaluate<{
          rowText: string
          titleAttr: string
          srText: string
          oldText: string
          xss: number
          hasImg: boolean
          noOverflow: boolean
        }>(`(() => {
          const r57 = document.querySelector('[data-action="choose-event"][data-id="gl:57"]');
          const pair = r57.querySelector('.branch-pair');
          const sr = pair.querySelector('.sr-only');
          const old = document.querySelector('[data-action="choose-event"][data-id="gl:old"] .sub');
          return {
            rowText: r57.textContent,
            titleAttr: pair.getAttribute('title') || '',
            srText: sr ? sr.textContent : '',
            oldText: old ? old.textContent : '',
            xss: window.__xss,
            hasImg: Boolean(document.querySelector('[data-id="gl:xss"] img')),
            noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
          };
        })()`)
        assert.equal(listCheck.xss, 0)
        assert.equal(listCheck.hasImg, false)
        assert.ok(listCheck.rowText.includes('web-app'))
        assert.ok(listCheck.rowText.includes('development'))
        assert.equal(listCheck.titleAttr, `${longBranch} → development`)
        assert.equal(listCheck.srText, `from ${longBranch} to development`)
        assert.equal(listCheck.oldText, 'api-service → main')
        assert.equal(listCheck.oldText.includes('undefined'), false)
        assert.equal(listCheck.noOverflow, true, `overflow at ${width} px`)
      }

      // Open MR event card and ticket activity step -> full source and target wrapped, Build keeps "Branch: main".
      await click(page, '[data-action="choose-event"][data-id="gl:57"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail .event\'))')
      const detailCheck = await page.evaluate<{
        eventFoot: string
        stepText: string
        hasNoBranchLabel: boolean
      }>(`(() => ({
        eventFoot: document.querySelector('.detail .event .event-foot').textContent,
        stepText: document.querySelector('.detail .track').textContent,
        hasNoBranchLabel: !document.querySelector('.detail .event .event-foot').textContent.includes('Branch:')
      }))()`)
      assert.equal(detailCheck.hasNoBranchLabel, true)
      assert.ok(detailCheck.eventFoot.includes(longBranch))
      assert.ok(detailCheck.eventFoot.includes('development'))
      assert.ok(detailCheck.stepText.includes(longBranch))
      assert.ok(detailCheck.stepText.includes('development'))

      // Build event keeps "Branch: main".
      await click(page, '[data-action="choose-event"][data-id="jk:99"]')
      await waitFor(page, `document.querySelector('.detail .event .event-foot').textContent.includes('Branch: main')`)

      // Activity search matches sourceBranch.
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'very-long-description';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'document.querySelectorAll(\'[data-action="choose-event"]\').length === 1')
      assert.equal(await page.evaluate<string>(`document.querySelector('[data-action="choose-event"]').getAttribute('data-id')`), 'gl:57')
    } finally {
      await page.close()
    }
  })

  test('v0.3.6 Jenkins build display shortens folder paths with decoded title, avoids duplicate branch, escapes XSS, handles bad %, searches decoded path, and fits 320 px', async () => {
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: { ...makeSnapshot().settings, demoMode: false, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid' },
      tickets: [
        {
          key: 'SYN-1',
          title: 'Build display check',
          state: 'In progress',
          tone: 'blue',
          repo: 'sample-service',
          follow: false,
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now,
          build: {
            provider: 'jenkins',
            number: 12,
            jobName: 'team-folder/group%2Fsample-service',
            branch: 'main',
            resultLabel: 'Succeeded',
            resultTone: 'green'
          }
        }
      ],
      events: [
        {
          id: 'jk:enc',
          provider: 'jenkins',
          ticketKey: 'SYN-1',
          kind: 'build',
          title: 'Build #12 succeeded',
          author: 'team-folder/group%2Fsample-service',
          subtitle: 'team-folder/group%2Fsample-service · main · 120 s',
          body: 'Build ok',
          url: 'https://jenkins.example.invalid/job/team-folder/job/group%252Fsample-service/12/',
          repo: 'team-folder/group%2Fsample-service',
          branch: 'main',
          buildNumber: 12,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now,
          unread: true,
          correlation: { status: 'cocok', reason: 'r' }
        },
        {
          id: 'jk:plain',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #21 succeeded',
          author: 'team-folder/deploy-api',
          subtitle: 'team-folder/deploy-api · main · 120 s',
          body: 'Plain job ok',
          repo: 'team-folder/deploy-api',
          branch: 'main',
          buildNumber: 21,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now - 1000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jk:plain-nobranch',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #23 succeeded',
          author: 'team-folder/cleanup-job',
          subtitle: 'team-folder/cleanup-job · 30 s',
          body: 'Plain job without branch',
          repo: 'team-folder/cleanup-job',
          buildNumber: 23,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now - 2000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jk:single',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #13 failed',
          author: 'team-folder/sample-service/main',
          subtitle: 'team-folder/sample-service/main · main · 45 s',
          body: 'Build failed',
          repo: 'team-folder/sample-service/main',
          branch: 'main',
          buildNumber: 13,
          stateLabel: 'Failed',
          stateTone: 'red',
          timestamp: now - 10_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jk:badpct',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #14 failed',
          author: 'team-folder/bad%ZZ-job',
          subtitle: 'team-folder/bad%ZZ-job · main · 15 s',
          body: 'Bad pct',
          repo: 'team-folder/bad%ZZ-job',
          branch: 'main',
          buildNumber: 14,
          timestamp: now - 20_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jk:xss',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #15 failed',
          author: 'team/<img src=x onerror="window.__xss++">',
          subtitle: 'team/<img src=x onerror="window.__xss++"> · main',
          body: 'XSS check',
          repo: 'team/<img src=x onerror="window.__xss++">',
          branch: 'main',
          buildNumber: 15,
          timestamp: now - 30_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
    })
    const page = await openPage(snap, `window.__xss = 0;`)
    try {
      for (const width of [320, 1280]) {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
        await click(page, '#tab-activity')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jk:enc"]\'))')
        const check = await page.evaluate<{
          encSub: string
          encTitle: string
          plainSub: string
          plainTitle: string
          plainNoBranchSub: string
          singleSub: string
          singleTitle: string
          badPctSub: string
          xss: number
          hasImg: boolean
          noOverflow: boolean
        }>(`(() => {
          const enc = document.querySelector('[data-action="choose-event"][data-id="jk:enc"] .sub');
          const plain = document.querySelector('[data-action="choose-event"][data-id="jk:plain"] .sub');
          const plainNb = document.querySelector('[data-action="choose-event"][data-id="jk:plain-nobranch"] .sub');
          const single = document.querySelector('[data-action="choose-event"][data-id="jk:single"] .sub');
          const badPct = document.querySelector('[data-action="choose-event"][data-id="jk:badpct"] .sub');
          return {
            encSub: enc.textContent,
            encTitle: enc.getAttribute('title') || '',
            plainSub: plain.textContent,
            plainTitle: plain.getAttribute('title') || '',
            plainNoBranchSub: plainNb.textContent,
            singleSub: single.textContent,
            singleTitle: single.getAttribute('title') || '',
            badPctSub: badPct.textContent,
            xss: window.__xss,
            hasImg: Boolean(document.querySelector('[data-id="jk:xss"] img')),
            noOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1
          };
        })()`)
        assert.equal(check.encSub, 'sample-service · main · 120 s')
        assert.equal(check.encTitle, 'team-folder/group/sample-service')
        assert.equal(check.plainSub, 'deploy-api · main · 120 s')
        assert.equal(check.plainTitle, 'team-folder/deploy-api')
        assert.equal(check.plainNoBranchSub, 'cleanup-job · 30 s')
        assert.equal(check.singleSub, 'sample-service · main · 45 s')
        assert.equal(check.singleTitle, 'team-folder/sample-service/main')
        assert.equal(check.badPctSub, 'bad%ZZ-job · main · 15 s')
        assert.equal(check.xss, 0)
        assert.equal(check.hasImg, false)
        assert.equal(check.noOverflow, true, `overflow at ${width} px`)
      }

      // Open event detail -> card author line and ticket build step show shortened name with decoded title.
      await click(page, '[data-action="choose-event"][data-id="jk:enc"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail .event\'))')
      const detail = await page.evaluate<{
        authorText: string
        authorTitle: string
        stepSub: string
        stepTitle: string
      }>(`(() => {
        const by = document.querySelector('.detail .event .by');
        const byStrong = by.querySelector('strong');
        const steps = Array.from(document.querySelectorAll('.detail .track .step'));
        const buildStep = steps[steps.length - 1];
        const buildSubEl = buildStep.querySelector('.s');
        return {
          authorText: byStrong.textContent,
          authorTitle: by.getAttribute('title') || '',
          stepSub: buildSubEl.textContent,
          stepTitle: buildSubEl.getAttribute('title') || ''
        };
      })()`)
      assert.equal(detail.authorText, 'sample-service')
      assert.equal(detail.authorTitle, 'team-folder/group/sample-service')
      assert.equal(detail.stepSub, 'sample-service · main')
      assert.equal(detail.stepTitle, 'team-folder/group/sample-service')

      // Activity search finds decoded path.
      await page.evaluate(`(() => {
        const inp = document.getElementById('searchInput');
        inp.value = 'group/sample-service';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await waitFor(page, 'document.querySelectorAll(\'[data-action="choose-event"]\').length === 1')
      assert.equal(await page.evaluate<string>(`document.querySelector('[data-action="choose-event"]').getAttribute('data-id')`), 'jk:enc')
    } finally {
      await page.close()
    }
  })

  test('v0.3.7 Jenkins Build now dialog: button gating, Cancel focus, Escape return, Enter blocked, XSS-safe descriptions, prod confirm, refresh survival, result, and 320 px', async () => {
    const now = Date.now()
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsUsername: 'ci-user',
        jenkinsBuildFolders: 'team/dev, team/prod'
      },
      tickets: [
        {
          key: 'SYN-77',
          title: 'Deploy service',
          state: 'In progress',
          tone: 'blue',
          repo: 'team/dev/deploy-api',
          follow: false,
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now,
          build: {
            provider: 'jenkins',
            number: 10,
            jobName: 'team/dev/deploy-api',
            branch: 'main',
            resultLabel: 'Succeeded',
            resultTone: 'green'
          }
        }
      ],
      events: [
        {
          id: 'jenkins:build:team/dev/deploy-api:10:SUCCESS',
          provider: 'jenkins',
          ticketKey: 'SYN-77',
          kind: 'build',
          title: 'Build #10 succeeded',
          author: 'team/dev/deploy-api',
          subtitle: 'team/dev/deploy-api · main · 120 s',
          body: 'Build ok',
          repo: 'team/dev/deploy-api',
          branch: 'main',
          buildNumber: 10,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now,
          unread: false,
          correlation: { status: 'cocok', reason: 'r' }
        },
        {
          id: 'jenkins:build:team/prod/release-api:11:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #11 succeeded',
          author: 'team/prod/release-api',
          subtitle: 'team/prod/release-api · main · 60 s',
          body: 'Prod build',
          repo: 'team/prod/release-api',
          branch: 'main',
          buildNumber: 11,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now - 10_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'jenkins:build:team/dev-prod/other-api:12:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #12 succeeded',
          author: 'team/dev-prod/other-api',
          subtitle: 'team/dev-prod/other-api · main',
          body: 'Disallowed similar prefix',
          repo: 'team/dev-prod/other-api',
          branch: 'main',
          buildNumber: 12,
          stateLabel: 'Succeeded',
          stateTone: 'green',
          timestamp: now - 20_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
    })
    const initScript = `
      window.__xss = 0;
      window.__startCalls = [];
      window.__handlers['delivery.getJenkinsBuildForm'] = async function (input) {
        if (input.eventId.includes('team/prod/release-api')) {
          return {
            ok: true,
            canBuild: true,
            mode: 'live',
            formId: 'form-prod',
            jobPath: 'team/prod/release-api',
            decodedJobPath: 'team/prod/release-api',
            jobDisplayName: 'release-api',
            branch: 'main',
            isRunning: true,
            isProduction: true,
            parameters: [
              { name: 'NOTE', type: 'StringParameterDefinition', description: 'Prod note <img src=x onerror="window.__xss++">', defaultValue: 'init' }
            ]
          };
        }
        return {
          ok: true,
          canBuild: true,
          mode: 'live',
          formId: 'form-dev',
          jobPath: 'team/dev/deploy-api',
          decodedJobPath: 'team/dev/deploy-api',
          jobDisplayName: 'deploy-api',
          branch: 'main',
          isRunning: false,
          isProduction: false,
          parameters: [
            { name: 'DRY_RUN', type: 'BooleanParameterDefinition', description: 'Dry run check', defaultValue: true },
            { name: 'ENV', type: 'ChoiceParameterDefinition', description: 'Target env', choices: ['dev', 'qa'], defaultValue: 'dev' },
            { name: 'TAG', type: 'StringParameterDefinition', description: '<b>Plain text</b> <img src=x onerror="window.__xss++">', defaultValue: 'v1' },
            { name: 'NOTES', type: 'TextParameterDefinition', description: 'Multiline notes', defaultValue: 'line1' }
          ]
        };
      };
      window.__handlers['delivery.startJenkinsBuild'] = async function (input, options) {
        window.__startCalls.push({ input, timeoutMs: options && options.timeoutMs });
        if (window.__startMode === 'throw') {
          throw new Error('Host timeout');
        }
        if (window.__startMode === 'forbidden') {
          return { ok: false, mode: 'live', code: 'forbidden', message: 'HTTP 403 Job/Build required.' };
        }
        if (window.__startMode === 'invalid_values') {
          return { ok: false, mode: 'live', code: 'invalid_values', message: 'Parameter TAG is invalid.' };
        }
        if (window.__startMode === 'delay') {
          return new Promise((resolve) => { window.__resolveDelayedStart = resolve; });
        }
        return { ok: true, mode: 'live', status: 'started', buildNumber: 11, queueId: '77', message: 'Build #11 started.' };
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev-prod/other-api:12:SUCCESS"]\'))')

      // Disallowed similar prefix has NO Build now button.
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev-prod/other-api:12:SUCCESS"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail .event\'))')
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('[data-action="open-jenkins-build"]'))`), false)

      // Open allowed dev job -> button present in both event card and ticket build step.
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:10:SUCCESS"]')
      await waitFor(page, 'document.querySelectorAll(\'[data-action="open-jenkins-build"]\').length === 2')
      await click(page, '.detail .event [data-action="open-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-param="TAG"]\'))')

      // Focus starts on Cancel, XSS description stays escaped.
      const openCheck = await page.evaluate<{ activeCancel: boolean; xss: number; hasImg: boolean; pathText: string }>(`(() => ({
        activeCancel: Boolean(document.activeElement && document.activeElement.getAttribute('data-jk-cancel') === 'true'),
        xss: window.__xss,
        hasImg: Boolean(document.querySelector('[data-jenkins-build-dialog] img')),
        pathText: document.querySelector('[data-jk-decoded-path]').textContent
      }))()`)
      assert.equal(openCheck.activeCancel, true)
      assert.equal(openCheck.xss, 0)
      assert.equal(openCheck.hasImg, false)
      assert.equal(openCheck.pathText, 'team/dev/deploy-api')

      // Type in TAG and press Enter -> must NOT submit!
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-jk-param="TAG"]');
        inp.focus();
        inp.value = 'v2-typed';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`)
      assert.equal(await page.evaluate<number>('window.__startCalls.length'), 0)

      // Auto refresh while dialog is open keeps typed value.
      await page.evaluate(`window.__emitPlugin('delivery.changed', { mode: 'live', revision: 2, unreadCount: 0, lastPollAt: ${Date.now()}, polling: false })`)
      await page.evaluate(`new Promise((r) => setTimeout(r, 80))`)
      assert.equal(await page.evaluate<string>(`document.querySelector('[data-jk-param="TAG"]').value`), 'v2-typed')

      // Escape closes dialog and restores focus to Build now button.
      await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
      await waitFor(page, '!document.querySelector(\'[data-jenkins-build-dialog]\')')
      assert.equal(await page.evaluate<string>(`document.activeElement && document.activeElement.getAttribute('data-action')`), 'open-jenkins-build')

      // Reopen, check 320 px, submit, and confirm result shown in dialog.
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '.detail .event [data-action="open-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-param="TAG"]\'))')
      assert.equal(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, 'overflow at 320 px')
      await click(page, '[data-action="submit-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-result]\'))')
      const afterStart = await page.evaluate<{ result: string; cancelLabel: string; hasStartBtn: boolean; timeoutMs: number | null; count: number }>(`(() => ({
        result: document.querySelector('[data-jk-result]').textContent,
        cancelLabel: document.querySelector('[data-jk-cancel="true"]').textContent,
        hasStartBtn: Boolean(document.querySelector('[data-action="submit-jenkins-build"]')),
        timeoutMs: window.__startCalls[0] && window.__startCalls[0].timeoutMs,
        count: window.__startCalls.length
      }))()`)
      assert.equal(afterStart.result, 'Build #11 started.')
      assert.equal(afterStart.cancelLabel, 'Close')
      assert.equal(afterStart.hasStartBtn, false)
      assert.equal(afterStart.timeoutMs, 60000)
      assert.equal(afterStart.count, 1)

      // Late response from closed dialog must NOT overwrite second dialog, and shows a toast with the first job name.
      await click(page, '[data-jk-cancel="true"]')
      await waitFor(page, '!document.querySelector(\'[data-jenkins-build-dialog]\')')
      await page.evaluate(`window.__startMode = 'delay'`)
      await click(page, '.detail .event [data-action="open-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-param="TAG"]\'))')
      await click(page, '[data-action="submit-jenkins-build"]')
      await waitFor(page, 'window.__startCalls.length === 2')
      await click(page, '[data-jk-cancel="true"]')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/prod/release-api:11:SUCCESS"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail .event [data-action="open-jenkins-build"]\'))')
      await click(page, '.detail .event [data-action="open-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-prod-warning]\'))')
      await page.evaluate(`window.__resolveDelayedStart({ ok: true, mode: 'live', status: 'started', buildNumber: 99, message: 'Build #99 started.' })`)
      await page.evaluate(`new Promise((r) => setTimeout(r, 50))`)
      const staleCheck = await page.evaluate<{ hasResult: boolean; toastText: string }>(`(() => ({
        hasResult: Boolean(document.querySelector('[data-jk-result]')),
        toastText: document.getElementById('toast').textContent || ''
      }))()`)
      assert.equal(staleCheck.hasResult, false, 'first job result must not bleed into second dialog')
      assert.ok(staleCheck.toastText.includes('deploy-api') && staleCheck.toastText.includes('Build #99 started.'), `unexpected toast: ${staleCheck.toastText}`)

      // Production warning check & thrown error -> unconfirmed + Start build disabled, NO Reopen form.
      assert.equal(await page.evaluate<boolean>(`document.querySelector('[data-action="submit-jenkins-build"]').disabled`), true)
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-jk-confirm-prod="true"]');
        inp.value = 'release-api';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      assert.equal(await page.evaluate<boolean>(`document.querySelector('[data-action="submit-jenkins-build"]').disabled`), false)
      await page.evaluate(`window.__startMode = 'throw'`)
      await click(page, '[data-action="submit-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-result]\'))')
      const errCheck = await page.evaluate<{ text: string; startDisabled: boolean; hasReopen: boolean; sentConfirm: string | undefined }>(`(() => ({
        text: document.querySelector('[data-jk-result]').textContent,
        startDisabled: document.querySelector('[data-action="submit-jenkins-build"]').disabled,
        hasReopen: Boolean(document.querySelector('[data-action="reopen-jenkins-build"]')),
        sentConfirm: window.__startCalls[2] && window.__startCalls[2].input && window.__startCalls[2].input.confirmJobName
      }))()`)
      assert.equal(errCheck.text, 'Jenkins did not confirm the build. Check Jenkins before you try again.')
      assert.equal(errCheck.startDisabled, true)
      assert.equal(errCheck.hasReopen, false, 'unconfirmed must not offer Reopen form')
      assert.equal(errCheck.sentConfirm, 'release-api')

      // Reopen form after consumed error (403) preserves valid typed values; invalid_values keeps Start build.
      await click(page, '[data-jk-cancel="true"]')
      await waitFor(page, '!document.querySelector(\'[data-jenkins-build-dialog]\')')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:10:SUCCESS"]')
      await waitFor(page, 'Boolean(document.querySelector(\'.detail .event [data-action="open-jenkins-build"]\'))')
      await click(page, '.detail .event [data-action="open-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-param="TAG"]\'))')
      await page.evaluate(`(() => {
        const inp = document.querySelector('[data-jk-param="TAG"]');
        inp.value = 'keep-me';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        window.__startMode = 'invalid_values';
      })()`)
      await click(page, '[data-action="submit-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-result]\'))')
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('[data-action="submit-jenkins-build"]') && !document.querySelector('[data-action="submit-jenkins-build"]').disabled)`), true, 'invalid_values keeps Start build enabled')

      await page.evaluate(`window.__startMode = 'forbidden'`)
      await click(page, '[data-action="submit-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="reopen-jenkins-build"]\'))')
      assert.equal(await page.evaluate<boolean>(`Boolean(document.querySelector('[data-action="submit-jenkins-build"]'))`), false, '403 replaces Start build with Reopen form')
      await click(page, '[data-action="reopen-jenkins-build"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-jk-param="TAG"]\'))')
      assert.equal(await page.evaluate<string>(`document.querySelector('[data-jk-param="TAG"]').value`), 'keep-me', 'Reopen form keeps valid typed values')
      assert.equal(await page.evaluate<number>('window.__xss'), 0)
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 Jenkins stages and failure excerpt: text-only render, refresh keeps the reading position and stops on close', { timeout: 40_000 }, async () => {
    const now = Date.now()
    const failedId = 'jenkins:build:team/dev/deploy-api:42:FAILURE'
    const runningId = 'jenkins:build:team/dev/deploy-api:43:RUNNING'
    const snap = makeSnapshot({
      mode: 'live',
      settings: {
        ...makeSnapshot().settings,
        demoMode: false,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.test.invalid',
        jenkinsUsername: 'ci-user',
        jenkinsJobs: 'team/dev'
      },
      events: [
        {
          id: failedId,
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #42 failed',
          author: 'team/dev/deploy-api',
          subtitle: 'Failed',
          body: 'Build #42 failed',
          repo: 'team/dev/deploy-api',
          branch: 'main',
          buildNumber: 42,
          url: 'https://jenkins.test.invalid/job/team/job/dev/job/deploy-api/42/',
          timestamp: now - 20_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: runningId,
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #43 running',
          author: 'team/dev/deploy-api',
          subtitle: 'Running',
          body: 'Build #43 running',
          repo: 'team/dev/deploy-api',
          branch: 'main',
          buildNumber: 43,
          url: 'https://jenkins.test.invalid/job/team/job/dev/job/deploy-api/43/',
          timestamp: now - 10_000,
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
    })
    const initScript = `
      window.__xss = 0;
      window.__insightCalls = [];
      window.__handlers['delivery.getJenkinsBuildInsight'] = async function (input) {
        window.__insightCalls.push(input.eventId);
        if (input.eventId.endsWith(':RUNNING')) {
          const n = window.__insightCalls.filter((id) => id === input.eventId).length;
          const items = Array.from({ length: 60 }, (_, i) => ({
            id: String(i + 1),
            name: 'Step ' + (i + 1),
            status: i === 59 && n < 2 ? 'IN_PROGRESS' : 'SUCCESS',
            durationMillis: 1000 * (i + 1)
          }));
          return { ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true,
            stages: { items: items, total: 60, hidden: 0 } };
        }
        return {
          ok: true, mode: 'live', eventId: input.eventId, buildNumber: 42, result: 'FAILURE', running: false,
          stages: {
            items: [
              { id: '1', name: '<img src=x onerror="window.__xss++">Checkout', status: 'SUCCESS', durationMillis: 1200 },
              { id: '2', name: 'Unit tests', status: 'FAILED', durationMillis: 23000 }
            ],
            total: 32,
            hidden: 30
          },
          excerpt: {
            source: 'failed-stage',
            stageName: 'Unit tests',
            lines: ['<img src=x onerror="window.__xss++">', '<script>window.__xss++</script>', 'ERROR: exit code 1']
          },
          openInJenkinsUrl: 'https://jenkins.test.invalid/job/team/job/dev/job/deploy-api/42/'
        };
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="' + failedId + '"]\'))')
      const before = await page.evaluate<number>('window.__insightCalls.length')
      assert.equal(before, 0, 'no insight request until a build is opened')

      await click(page, '[data-action="choose-event"][data-id="' + failedId + '"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-excerpt"))')
      const excerptText = await page.evaluate<string>('document.querySelector(".jk-excerpt").textContent')
      assert.ok(excerptText.includes('<img src=x onerror="window.__xss++">'), 'excerpt shows the markup as text')
      assert.equal(await page.evaluate<number>('window.__xss'), 0, 'no log or stage text ran as HTML')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-insight") !== null && document.querySelector(".jk-insight").textContent.includes("Last lines of failed stage: Unit tests")'), true)
      assert.equal(await page.evaluate<number>('document.querySelectorAll(".jk-stage").length'), 2)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-insight").textContent.includes("30 more stages are not shown.")'), true)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-insight").textContent.includes("Failed")'), true, 'status is text, not color alone')
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(\'[data-action="open-external"][data-url$="/console"]\'))'), true)
      assert.equal(await page.evaluate<number>('window.__insightCalls.length'), 1, 'a failed build is read once, not polled')

      // Running build: refresh every ~5 s, keeps the stage list position, stops on close.
      await click(page, '[data-action="close-detail"]')
      await click(page, '[data-action="choose-event"][data-id="' + runningId + '"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-stages"))')
      await page.evaluate('document.querySelector(".jk-stages").scrollTop = 120')
      await waitFor(page, 'document.querySelector(".jk-stages").textContent.includes("Step 60") && window.__insightCalls.filter((id) => id.endsWith(":RUNNING")).length >= 2', 9_000)
      const scrollAfterRefresh = await page.evaluate<number>('document.querySelector(".jk-stages").scrollTop')
      assert.ok(Math.abs(scrollAfterRefresh - 120) <= 2, 'refresh keeps the reading position (' + scrollAfterRefresh + ')')

      await click(page, '[data-action="close-detail"]')
      const atClose = await page.evaluate<number>('window.__insightCalls.length')
      await sleep(5_600)
      assert.equal(await page.evaluate<number>('window.__insightCalls.length'), atClose, 'no refresh after the detail is closed')
    } finally {
      await page.close()
    }
  })

  // v0.3.8 review fixes: one section per detail, error and focus handling, redraws, navigation and refresh guards.
  const JK_HIDDEN_INIT = 'window.__hidden = false; Object.defineProperty(document, "hidden", { configurable: true, get: function () { return window.__hidden; } });';
  const JK_STEP_ROWS = (statusOf: string) =>
    `Array.from({ length: 60 }, (_, i) => ({ id: String(i + 1), name: 'Step ' + (i + 1), status: i === 0 ? '${statusOf}' : 'SUCCESS', durationMillis: 1000 * (i + 1) }))`;

  function jkInsightSnapshot(): AppSnapshot {
    const now = Date.now();
    const base = makeSnapshot();
    const ev = (id: string, n: number, result: string, ticketKey: string | null) => ({
      id,
      provider: 'jenkins' as const,
      ticketKey,
      kind: 'build' as const,
      title: 'Build #' + n,
      author: 'team/dev/deploy-api',
      subtitle: 'Build #' + n,
      body: 'Build #' + n + ' ' + result,
      repo: 'team/dev/deploy-api',
      branch: 'main',
      buildNumber: n,
      url: 'https://jenkins.test.invalid/job/team/job/dev/job/deploy-api/' + n + '/',
      timestamp: now - n * 1000,
      unread: false,
      correlation: { status: 'belum_terhubung' as const, reason: 'r' }
    });
    return makeSnapshot({
      mode: 'live',
      settings: {
        ...base.settings,
        demoMode: false,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.test.invalid',
        jenkinsUsername: 'ci-user',
        jenkinsJobs: 'team/dev'
      },
      events: [
        ev('jenkins:build:team/dev/deploy-api:42:FAILURE', 42, 'FAILURE', null),
        ev('jenkins:build:team/dev/deploy-api:43:RUNNING', 43, 'RUNNING', null),
        {
          id: 'kerjan:status:TK-1:h1',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          kind: 'status',
          title: 'Status: in_progress',
          author: 'Sarah',
          subtitle: 'todo → in_progress',
          body: 'Status changed from todo to in_progress.',
          stateLabel: 'in_progress',
          stateTone: 'blue',
          timestamp: now - 90_000,
          unread: false,
          isBaseline: false,
          correlation: { status: 'cocok', reason: 'r' }
        }
      ] as AppSnapshot['events']
    });
  }

  test('v0.3.8 review: one Jenkins section per detail (no endless requests), a running build keeps refreshing after an error and Try again is not doubled', { timeout: 40_000 }, async () => {
    const snap = jkInsightSnapshot()
    const initScript = JK_HIDDEN_INIT + `
      window.__jkCalls = {};
      window.__jkRelease = null;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        const id = input.eventId;
        window.__jkCalls[id] = (window.__jkCalls[id] || 0) + 1;
        const n = window.__jkCalls[id];
        if (id.endsWith(':FAILURE')) {
          return Promise.resolve({ ok: true, mode: 'live', eventId: id, buildNumber: 42, result: 'FAILURE', running: false,
            stages: { items: [{ id: '1', name: 'Build', status: 'FAILED', durationMillis: 5 }], total: 1, hidden: 0 },
            excerpt: { source: 'failed-stage', stageName: 'Build', lines: ['boom'] } });
        }
        if (n === 2) return Promise.resolve({ ok: false, mode: 'live', eventId: id, code: 'fetch_failed', message: 'Jenkins returned HTTP 500.' });
        if (n === 3) return new Promise(function (resolve) { window.__jkRelease = function () { resolve({ ok: true, mode: 'live', eventId: id, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'Checkout', status: 'SUCCESS', durationMillis: 2000 }], total: 1, hidden: 0 } }); }; });
        return Promise.resolve({ ok: true, mode: 'live', eventId: id, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'Checkout', status: 'SUCCESS', durationMillis: 2000 }], total: 1, hidden: 0 } });
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]')
      await waitFor(page, 'document.querySelectorAll(".jk-insight-slot").length === 1 && Boolean(document.querySelector(".jk-insight .jk-excerpt"))')
      await sleep(1_500)
      assert.equal(await page.evaluate<number>('document.querySelectorAll(".jk-insight-slot").length'), 1, 'one Jenkins section per detail')
      assert.equal(await page.evaluate<number>('window.__jkCalls["jenkins:build:team/dev/deploy-api:42:FAILURE"]'), 1, 'a finished build is read once')

      // Running build: first reply good, second reply an error that keeps the stages and shows Try again.
      await click(page, '[data-action="close-detail"]')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-stages"))')
      await waitFor(page, 'Boolean(document.querySelector(".jk-insight-error button[data-action=\\"jk-insight-retry\\"]"))', 12_000)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(".jk-stages"))'), true, 'last good stages are kept on error')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-insight-error").textContent.includes("HTTP 500")'), true)

      // Try again starts one request; a second click while it is pending does not start another.
      const base = await page.evaluate<number>('window.__jkCalls["jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await click(page, '.jk-insight-error button[data-action="jk-insight-retry"]')
      await waitFor(page, 'window.__jkRelease !== null')
      await click(page, '.jk-insight-error button[data-action="jk-insight-retry"]')
      await sleep(400)
      assert.equal(await page.evaluate<number>('window.__jkCalls["jenkins:build:team/dev/deploy-api:43:RUNNING"]'), base + 1, 'Try again never overlaps')
      await page.evaluate('window.__jkRelease()')
      await waitFor(page, 'document.querySelector(".jk-insight-error") === null')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: focus on the stage list and text selection in the excerpt survive a refresh and a normal poll redraw', { timeout: 40_000 }, async () => {
    const snap = jkInsightSnapshot()
    const initScript = JK_HIDDEN_INIT + `
      window.__jkCalls = 0;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        if (input.eventId.endsWith(':RUNNING')) {
          window.__jkCalls += 1;
          const st = window.__jkCalls < 2 ? 'IN_PROGRESS' : 'SUCCESS';
          const items = ${JK_STEP_ROWS('IN_PROGRESS').replace("i === 0 ? 'IN_PROGRESS'", "i === 0 ? st")};
          return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: items, total: 60, hidden: 0 } });
        }
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 42, result: 'FAILURE', running: false,
          stages: { items: [{ id: '1', name: 'Build', status: 'FAILED', durationMillis: 5 }], total: 1, hidden: 0 },
          excerpt: { source: 'failed-stage', stageName: 'Build', lines: Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)) } });
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-stages"))')
      await page.evaluate('document.querySelector(".jk-stages").focus()')
      await waitFor(page, 'document.activeElement && document.activeElement.classList.contains("jk-stages") && window.__jkCalls >= 2', 9_000)
      assert.equal(await page.evaluate<boolean>('document.activeElement.classList.contains("jk-stages")'), true, 'focus is restored on the stage list after a refresh')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-stages").textContent.includes("Success")'), true)

      await click(page, '[data-action="close-detail"]')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-excerpt"))')
      await page.evaluate('(() => { const pre = document.querySelector(".jk-excerpt"); pre.scrollTop = 150; window.__pre = pre; const r = document.createRange(); r.selectNodeContents(pre); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      // A Kerjan URL change is a source-signature change, which takes the full detail redraw path.
      await page.evaluate('window.__emitPlugin("delivery.state", Object.assign({}, window.__snapshot, { settings: Object.assign({}, window.__snapshot.settings, { kerjanUrl: "https://kerjan.test.invalid" }) }))')
      await sleep(300)
      await sleep(300)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-excerpt") === window.__pre'), true, 'the section node is carried over the redraw')
      assert.ok(Math.abs((await page.evaluate<number>('document.querySelector(".jk-excerpt").scrollTop')) - 150) <= 2, 'excerpt scroll survives the redraw')
      assert.equal(await page.evaluate<boolean>('window.getSelection().toString().length > 0'), true, 'text selection survives the redraw')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: leaving a running build for a non-build item drops it; coming back reads it again and shows the real state', { timeout: 40_000 }, async () => {
    const snap = jkInsightSnapshot()
    const initScript = JK_HIDDEN_INIT + `
      window.__jkCalls = 0;
      window.__jkRelease = null;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        window.__jkCalls += 1;
        const n = window.__jkCalls;
        if (n === 1) return new Promise(function (resolve) { window.__jkRelease = function () { resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: [], total: 0, hidden: 0 } }); }; });
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: 'SUCCESS', running: false, stages: { items: [{ id: '1', name: 'Done step', status: 'SUCCESS', durationMillis: 9 }], total: 1, hidden: 0 } });
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'window.__jkRelease !== null')
      await click(page, '[data-action="choose-event"][data-id="kerjan:status:TK-1:h1"]')
      await waitFor(page, 'Boolean(document.querySelector(".detail")) && !document.querySelector(".jk-insight-slot")')
      await page.evaluate('window.__jkRelease()')
      await sleep(200)
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'document.querySelector(".jk-insight") !== null && document.querySelector(".jk-insight").textContent.includes("Done step")', 6_000)
      assert.equal(await page.evaluate<number>('window.__jkCalls'), 2, 'the build is read again when it is opened again')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-insight").textContent.includes("In progress")'), false, 'no stale In progress')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: a refresh does not run while the window is hidden, and a refresh of a changed selection waits for the selection to end', { timeout: 40_000 }, async () => {
    const snap = jkInsightSnapshot()
    const initScript = JK_HIDDEN_INIT + `
      window.__jkCalls = 0;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        window.__jkCalls += 1;
        const st = window.__jkCalls < 3 ? 'IN_PROGRESS' : 'SUCCESS';
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'Build step', status: st, durationMillis: 1000 }], total: 1, hidden: 0 } });
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'document.querySelector(".jk-stages") !== null')

      // Hidden: no refresh while hidden, even past the 5 s interval.
      await page.evaluate('window.__hidden = true; document.dispatchEvent(new Event("visibilitychange"))')
      const hiddenAt = await page.evaluate<number>('window.__jkCalls')
      await sleep(5_600)
      assert.equal(await page.evaluate<number>('window.__jkCalls'), hiddenAt, 'no request while hidden')

      // Visible again: refresh now.
      await page.evaluate('window.__hidden = false; document.dispatchEvent(new Event("visibilitychange"))')
      await waitFor(page, 'window.__jkCalls === ' + (hiddenAt + 1), 3_000)

      // Selection held: a changed reply does not rewrite the text under the selection until the selection ends.
      await page.evaluate('(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector(".jk-stage-name")); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      await page.evaluate('window.__hidden = true; document.dispatchEvent(new Event("visibilitychange"))')
      await page.evaluate('window.__hidden = false; document.dispatchEvent(new Event("visibilitychange"))')
      await waitFor(page, 'window.__jkCalls >= ' + (hiddenAt + 2), 3_000)
      await sleep(200)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-stages").textContent.includes("IN_PROGRESS") || document.querySelector(".jk-stages").textContent.includes("In progress")'), true, 'selected text is not rewritten')
      await page.evaluate('window.getSelection().removeAllRanges(); document.dispatchEvent(new Event("selectionchange"))')
      await waitFor(page, 'document.querySelector(".jk-stages").textContent.includes("Succeeded") || document.querySelector(".jk-stages").textContent.includes("Success")', 3_000)
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: a late reply for a build that is no longer open is ignored', { timeout: 40_000 }, async () => {
    const snap = jkInsightSnapshot()
    const initScript = JK_HIDDEN_INIT + `
      window.__jkRelease = null;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        if (input.eventId.endsWith(':RUNNING')) {
          return new Promise(function (resolve) {
            window.__jkRelease = function () { resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'LATE-RUN-STAGE', status: 'SUCCESS', durationMillis: 1 }], total: 1, hidden: 0 } }); };
          });
        }
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 42, result: 'FAILURE', running: false, stages: { items: [{ id: '1', name: 'OPEN-BUILD-STAGE', status: 'FAILED', durationMillis: 1 }], total: 1, hidden: 0 }, excerpt: { source: 'failed-stage', stageName: 'OPEN-BUILD-STAGE', lines: ['open build line'] } });
      };
    `
    const page = await openPage(snap, initScript)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'window.__jkRelease !== null')
      await click(page, '[data-action="close-detail"]')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-excerpt"))')
      await page.evaluate('window.__jkRelease()')
      await sleep(300)
      const text = await page.evaluate<string>('document.querySelector(".detail").textContent')
      assert.equal(text.includes('LATE-RUN-STAGE'), false, 'the stale reply never shows under the other build')
      assert.equal(text.includes('OPEN-BUILD-STAGE'), true)
    } finally {
      await page.close()
    }
  })

  function jkTicketSnapshot(): AppSnapshot {
    const snap = jkInsightSnapshot()
    const now = Date.now()
    snap.events = snap.events.map((e) =>
      e.id.endsWith(':FAILURE') || e.id === 'kerjan:status:TK-1:h1' ? { ...e, ticketKey: 'SYN-77' } : e
    )
    snap.tickets = [
      {
        key: 'SYN-77',
        title: 'Deploy service',
        state: 'In progress',
        tone: 'blue',
        repo: 'team/dev/deploy-api',
        follow: false,
        correlation: { status: 'cocok', reason: 'r' },
        updatedAt: now,
        build: {
          provider: 'jenkins',
          number: 42,
          jobName: 'team/dev/deploy-api',
          branch: 'main',
          resultLabel: 'Failed',
          resultTone: 'red'
        }
      }
    ] as AppSnapshot['tickets']
    return snap
  }

  test('v0.3.8 review: a ticket-linked build card keeps excerpt scroll, selection and focus across a head-slot poll redraw', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 42, result: 'FAILURE', running: false,
          stages: { items: [{ id: '1', name: 'Build', status: 'FAILED', durationMillis: 5 }], total: 1, hidden: 0 },
          excerpt: { source: 'failed-stage', stageName: 'Build', lines: Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)) } });
      };
    `)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:42:FAILURE"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-excerpt"))')
      await page.evaluate('(() => { const pre = document.querySelector(".jk-excerpt"); window.__jkPre = pre; pre.scrollTop = 150; pre.focus(); const r = document.createRange(); r.selectNodeContents(pre); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      await page.evaluate('window.__snapshot.tickets[0].title = "Deploy service v2"; window.__emitPlugin("delivery.state", Object.assign({}, window.__snapshot))')
      await waitFor(page, 'document.querySelector(".detail") !== null && document.querySelector(".detail").textContent.includes("Deploy service v2")', 4_000)
      await sleep(200)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-excerpt") === window.__jkPre'), true, 'the section node is kept')
      assert.ok(Math.abs((await page.evaluate<number>('document.querySelector(".jk-excerpt").scrollTop')) - 150) <= 2, 'scroll kept')
      assert.equal(await page.evaluate<boolean>('window.getSelection().toString().length > 0'), true, 'selection kept')
      assert.equal(await page.evaluate<boolean>('document.activeElement === window.__jkPre'), true, 'focus kept')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: the ticket build step keeps its excerpt scroll and selection across a timeline redraw', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 42, result: 'FAILURE', running: false,
          stages: { items: [{ id: '1', name: 'Build', status: 'FAILED', durationMillis: 5 }], total: 1, hidden: 0 },
          excerpt: { source: 'failed-stage', stageName: 'Build', lines: Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)) } });
      };
    `)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="kerjan:status:TK-1:h1"]\'))')
      await click(page, '[data-action="choose-event"][data-id="kerjan:status:TK-1:h1"]')
      await waitFor(page, 'Boolean(document.querySelector(".jk-excerpt"))')
      await page.evaluate('(() => { const pre = document.querySelector(".jk-excerpt"); window.__jkPre = pre; pre.scrollTop = 150; const r = document.createRange(); r.selectNodeContents(pre); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      // The ticket's build result changes: only the ticket build step redraws.
      await page.evaluate('window.__snapshot.tickets[0].build.resultLabel = "Succeeded"; window.__snapshot.tickets[0].build.resultTone = "green"; window.__emitPlugin("delivery.state", Object.assign({}, window.__snapshot))')
      await waitFor(page, 'document.querySelector(".detail") !== null && document.querySelector(".detail").textContent.includes("Succeeded")', 4_000)
      await sleep(200)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".jk-excerpt") === window.__jkPre'), true, 'timeline redraw keeps the section node')
      assert.ok(Math.abs((await page.evaluate<number>('document.querySelector(".jk-excerpt").scrollTop')) - 150) <= 2, 'scroll kept')
      assert.equal(await page.evaluate<boolean>('window.getSelection().toString().length > 0'), true, 'selection kept')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: a running build keeps refreshing after an error, on the longer delay', { timeout: 50_000 }, async () => {
    const page = await openPage(jkInsightSnapshot(), JK_HIDDEN_INIT + `
      window.__jkCalls = 0;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        window.__jkCalls += 1;
        if (window.__jkCalls === 2) return Promise.resolve({ ok: false, mode: 'live', eventId: input.eventId, code: 'fetch_failed', message: 'Jenkins returned HTTP 500.' });
        return Promise.resolve({ ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'Checkout', status: 'SUCCESS', durationMillis: 1 }], total: 1, hidden: 0 } });
      };
    `)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'window.__jkCalls === 2 && Boolean(document.querySelector(".jk-insight-error"))', 9_000)
      // After the error the build is still running: the next request comes on the longer delay (about 15 s).
      await waitFor(page, 'window.__jkCalls >= 3', 22_000)
      assert.equal(await page.evaluate<boolean>('Boolean(document.querySelector(".jk-stages"))'), true, 'the stages from before the error stay')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 review: showing the page again while a running build request is in flight sends no second request', { timeout: 40_000 }, async () => {
    const page = await openPage(jkInsightSnapshot(), JK_HIDDEN_INIT + `
      window.__jkCalls = 0;
      window.__jkRelease = null;
      window.__handlers['delivery.getJenkinsBuildInsight'] = function (input) {
        window.__jkCalls += 1;
        const n = window.__jkCalls;
        const reply = { ok: true, mode: 'live', eventId: input.eventId, buildNumber: 43, result: null, running: true, stages: { items: [{ id: '1', name: 'Checkout', status: 'SUCCESS', durationMillis: 1 }], total: 1, hidden: 0 } };
        if (n === 2) return new Promise(function (resolve) { window.__jkRelease = function () { resolve(reply); }; });
        return Promise.resolve(reply);
      };
    `)
    try {
      await click(page, '#tab-activity')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]\'))')
      await click(page, '[data-action="choose-event"][data-id="jenkins:build:team/dev/deploy-api:43:RUNNING"]')
      await waitFor(page, 'window.__jkRelease !== null', 9_000)
      await page.evaluate('window.__hidden = true; document.dispatchEvent(new Event("visibilitychange"))')
      await page.evaluate('window.__hidden = false; document.dispatchEvent(new Event("visibilitychange"))')
      await sleep(400)
      assert.equal(await page.evaluate<number>('window.__jkCalls'), 2, 'no second request while one is in flight')
      await page.evaluate('window.__jkRelease()')
      await sleep(200)
      assert.equal(await page.evaluate<number>('window.__jkCalls'), 2)
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: row values first, then the detail shows Unassigned and an escaped creator, without moving the reading position', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        return new Promise(function (resolve) {
          window.__jkRelease = function () {
            resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
              assignee: null, creator: '<img src=x onerror="window.__xss=1">Dan Patel' });
          };
        });
      };
    `)
    try {
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'document.querySelector(".detail .s") !== null && typeof window.__jkRelease === "function"')
      assert.equal(await page.evaluate<string>('document.querySelector(".ticket-people").textContent'), '', 'the slot is reserved but empty until the detail loads')
      const before = await page.evaluate<number>('document.querySelector(".detail .s").getBoundingClientRect().top')
      await waitFor(page, 'typeof window.__jkRelease === "function"')
      await page.evaluate('window.__jkRelease()')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Created by")', 6_000)
      const text = await page.evaluate<string>('document.querySelector(".ticket-people").textContent')
      assert.equal(text, 'Unassigned · Created by <img src=x onerror="window.__xss=1">Dan Patel', 'null assignee is Unassigned, creator is shown as text')
      assert.equal(await page.evaluate<boolean>('document.querySelector(".ticket-people img") === null'), true, 'creator is never parsed as HTML')
      assert.equal(await page.evaluate<boolean>('window.__xss === undefined'), true)
      await sleep(200)
      const after = await page.evaluate<number>('document.querySelector(".detail .s").getBoundingClientRect().top')
      assert.ok(Math.abs(after - before) <= 2, 'the line appearing does not move the text below it (' + before + ' -> ' + after + ')')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: an edit to the assignee shows the new name without reopening the ticket', { timeout: 40_000 }, async () => {
    const snap = jkTicketSnapshot()
    snap.settings = { ...snap.settings, allowTicketWrites: true }
    const page = await openPage(snap, JK_HIDDEN_INIT + `
      window.__assignee = 'Alex Rivera';
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
          assignee: window.__assignee, creator: 'Dan Patel' });
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async () => ({
        ok: true, binding: 'b1',
        ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex Rivera', assigneeSupported: true, unassignAllowed: false, kind: 'task' },
        canChangeStatus: false, statusOptions: [], canComment: false, canEdit: true,
        assignees: [{ id: '7', name: 'Alex Rivera' }, { id: '8', name: 'Riley Stone' }], mode: 'live'
      });
      window.__handlers['delivery.editTicket'] = async () => {
        window.__assignee = 'Riley Stone';
        return { ok: true, message: 'Saved.', savedFields: ['assigneeId'], ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '8', assigneeName: 'Riley Stone', assigneeSupported: true, unassignAllowed: false, kind: 'task' } };
      };
    `)
    try {
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Alex Rivera")', 6_000)
      await click(page, '[data-action="toggle-edit-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="assigneeId"]\'))')
      await page.evaluate(`const sel = document.querySelector('[data-write-field="assigneeId"]'); sel.value = "8"; sel.dispatchEvent(new Event("change", { bubbles: true }));`)
      await click(page, '[data-action="submit-write-edit"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Riley Stone")', 8_000)
      assert.equal(await page.evaluate<boolean>('document.querySelector(".ticket-people").textContent.includes("Alex Rivera")'), false)
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: long names wrap at 320 px without horizontal overflow', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
          assignee: 'Maximiliana Wolfeschlegelsteinhausenbergerdorff Longname-Without-Spaces-At-All-Ever', creator: 'Dan Patel' });
      };
    `)
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: false })
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Created by")', 6_000)
      const overflow = await page.evaluate<boolean>('document.querySelector(".detail").scrollWidth > document.querySelector(".detail").clientWidth + 1')
      assert.equal(overflow, false, 'detail must not overflow at 320px')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: focus on Follow and a selected title survive the detail load that adds the line', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        return new Promise(function (resolve) {
          window.__jkRelease = function () {
            resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
              assignee: null, creator: 'Dan Patel' });
          };
        });
      };
    `)
    try {
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'typeof window.__jkRelease === "function" && Boolean(document.querySelector(\'[data-action="toggle-follow"]\'))')
      await page.evaluate('(() => { const b = document.querySelector(\'[data-action="toggle-follow"]\'); b.focus(); const h = document.querySelector(".detail h2"); const r = document.createRange(); r.selectNodeContents(h); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      await page.evaluate('window.__jkRelease()')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Created by")', 6_000)
      await sleep(150)
      assert.equal(await page.evaluate<boolean>('document.activeElement === document.querySelector(\'[data-action="toggle-follow"]\')'), true, 'focus kept on Follow')
      assert.equal(await page.evaluate<boolean>('window.getSelection().toString().includes("Deploy service")'), true, 'selected title kept')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: focus and selection survive a reload that changes the assignee, and the new name shows', { timeout: 40_000 }, async () => {
    const page = await openPage(jkTicketSnapshot(), JK_HIDDEN_INIT + `
      window.__assignee = 'Alex Rivera';
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
          assignee: window.__assignee, creator: 'Dan Patel' });
      };
    `)
    try {
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Alex Rivera")', 6_000)
      await page.evaluate('(() => { const b = document.querySelector(\'[data-action="toggle-follow"]\'); b.focus(); const h = document.querySelector(".detail h2"); const r = document.createRange(); r.selectNodeContents(h); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); })()')
      await page.evaluate(`window.__assignee = 'Riley Stone';
        window.__snapshot = Object.assign({}, window.__snapshot, { revision: 20, tickets: window.__snapshot.tickets.map((t) => Object.assign({}, t, { updatedAt: Date.now() + 1000 })) });
        window.__emitPlugin('delivery.state', JSON.parse(JSON.stringify(window.__snapshot)));`)
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Riley Stone")', 6_000)
      assert.equal(await page.evaluate<boolean>('document.activeElement === document.querySelector(\'[data-action="toggle-follow"]\')'), true, 'focus kept on Follow')
      assert.equal(await page.evaluate<boolean>('window.getSelection().toString().includes("Deploy service")'), true, 'selected title kept')
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line: when the reload after an edit fails, the line shows the row assignee, not the old detail', { timeout: 40_000 }, async () => {
    const snap = jkTicketSnapshot()
    snap.settings = { ...snap.settings, allowTicketWrites: true }
    const page = await openPage(snap, JK_HIDDEN_INIT + `
      window.__assignee = 'Alex Rivera';
      window.__failDetail = false;
      window.__handlers['delivery.getTicketDetail'] = function (input) {
        if (window.__failDetail) return Promise.resolve({ ok: false, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', message: 'Upstream HTTP 503' });
        return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
          assignee: window.__assignee, creator: 'Dan Patel' });
      };
      window.__handlers['delivery.getTicketWriteMeta'] = async () => ({
        ok: true, binding: 'b1',
        ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex Rivera', assigneeSupported: true, unassignAllowed: false, kind: 'task' },
        canChangeStatus: false, statusOptions: [], canComment: false, canEdit: true,
        assignees: [{ id: '7', name: 'Alex Rivera' }, { id: '8', name: 'Riley Stone' }], mode: 'live'
      });
      window.__handlers['delivery.editTicket'] = async () => {
        window.__assignee = 'Riley Stone';
        window.__failDetail = true;
        window.__snapshot = Object.assign({}, window.__snapshot, { tickets: window.__snapshot.tickets.map((t) => Object.assign({}, t, { assignee: 'Riley Stone' })) });
        return { ok: true, message: 'Saved.', savedFields: ['assigneeId'], ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '8', assigneeName: 'Riley Stone', assigneeSupported: true, unassignAllowed: false, kind: 'task' } };
      };
    `)
    try {
      await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Alex Rivera")', 6_000)
      await click(page, '[data-action="toggle-edit-ticket"][data-key="SYN-77"]')
      await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="assigneeId"]\'))')
      await page.evaluate(`const sel = document.querySelector('[data-write-field="assigneeId"]'); sel.value = "8"; sel.dispatchEvent(new Event("change", { bubbles: true }));`)
      await click(page, '[data-action="submit-write-edit"]')
      await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent.includes("Assigned to Riley Stone")', 8_000)
      await sleep(300)
      const text = await page.evaluate<string>('document.querySelector(".ticket-people").textContent')
      assert.equal(text.includes('Alex Rivera'), false, 'the old detail assignee is not kept: ' + text)
      assert.equal(text.includes('Riley Stone'), true)
    } finally {
      await page.close()
    }
  })

  test('v0.3.8 people line after an edit whose reload fails: a saved assignee changes only the assignee, a title-only edit changes nothing, unassign shows Unassigned', { timeout: 60_000 }, async () => {
    const cases: Array<{ kind: 'assignee' | 'title' | 'unassign'; expected: string }> = [
      { kind: 'assignee', expected: 'Assigned to Riley Stone · Created by Dan Patel' },
      { kind: 'title', expected: 'Assigned to Alex Rivera · Created by Dan Patel' },
      { kind: 'unassign', expected: 'Unassigned · Created by Dan Patel' }
    ]
    for (const c of cases) {
      const snap = jkTicketSnapshot()
      snap.settings = { ...snap.settings, allowTicketWrites: true }
      const page = await openPage(snap, JK_HIDDEN_INIT + `
        window.__assignee = 'Alex Rivera';
        window.__failDetail = false;
        window.__handlers['delivery.getTicketDetail'] = function (input) {
          if (window.__failDetail) return Promise.resolve({ ok: false, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', message: 'Upstream HTTP 503' });
          return Promise.resolve({ ok: true, mode: 'live', ticketKey: input.ticketKey, provider: 'kerjan', description: 'Body', comments: [], totalComments: 0,
            assignee: window.__assignee, creator: 'Dan Patel' });
        };
        window.__handlers['delivery.getTicketWriteMeta'] = async () => ({
          ok: true, binding: 'b1',
          ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex Rivera', assigneeSupported: true, unassignAllowed: true, kind: 'task' },
          canChangeStatus: false, statusOptions: [], canComment: false, canEdit: true,
          assignees: [{ id: '7', name: 'Alex Rivera' }, { id: '8', name: 'Riley Stone' }], mode: 'live'
        });
        window.__handlers['delivery.editTicket'] = async (input) => {
          const ch = input.changes;
          window.__failDetail = true;
          if (Object.prototype.hasOwnProperty.call(ch, 'assigneeId') && ch.assigneeId !== '7') {
            window.__assignee = ch.assigneeId ? 'Riley Stone' : null;
            return { ok: true, message: 'Saved.', savedFields: ['assigneeId'], ticket: { key: 'SYN-77', provider: 'kerjan', title: 'Deploy service', description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: ch.assigneeId ? '8' : null, assigneeName: ch.assigneeId ? 'Riley Stone' : undefined, assigneeSupported: true, unassignAllowed: true, kind: 'task' } };
          }
          return { ok: true, message: 'Saved.', savedFields: ['title'], ticket: { key: 'SYN-77', provider: 'kerjan', title: ch.title, description: 'Body', descriptionEditable: true, state: 'In progress', estimate: 4, estimateSupported: true, estimateLabel: 'Estimate (hours)', assigneeId: '7', assigneeName: 'Alex Rivera', assigneeSupported: true, unassignAllowed: true, kind: 'task' } };
        };
      `)
      try {
        await click(page, '[data-action="choose-ticket"][data-key="SYN-77"]')
        await waitFor(page, 'document.querySelector(".ticket-people") !== null && document.querySelector(".ticket-people").textContent === "Assigned to Alex Rivera · Created by Dan Patel"', 6_000)
        await click(page, '[data-action="toggle-edit-ticket"][data-key="SYN-77"]')
        await waitFor(page, 'Boolean(document.querySelector(\'[data-write-field="assigneeId"]\'))')
        if (c.kind === 'title') {
          await page.evaluate(`const ti = document.querySelector('[data-write-field="title"]'); ti.value = "Renamed only"; ti.dispatchEvent(new Event("input", { bubbles: true }));`)
        } else {
          const v = c.kind === 'assignee' ? '8' : '';
          await page.evaluate(`const sel = document.querySelector('[data-write-field="assigneeId"]'); sel.value = "${v}"; sel.dispatchEvent(new Event("change", { bubbles: true }));`)
        }
        await click(page, '[data-action="submit-write-edit"]')
        await waitFor(page, 'window.__failDetail === true', 8_000)
        await sleep(400)
        const text = await page.evaluate<string>('document.querySelector(".ticket-people").textContent')
        assert.equal(text, c.expected, c.kind)
      } finally {
        await page.close()
      }
    }
  })
})
