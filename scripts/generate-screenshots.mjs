// Repeatable screenshot generator for Delivery Desk plugin store assets.
// Uses only Node.js built-ins + chrome-headless-shell (no extra dependencies).
// Captures the real src/panel/index.html powered by the real worker in Demo mode.
//
// Usage:
//   node scripts/generate-screenshots.mjs
// Optional env:
//   CHROME_HEADLESS_SHELL=/path/to/chrome-headless-shell

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { register } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PANEL_DIR = join(ROOT, 'src', 'panel')
const OUT_DIR = join(ROOT, 'assets', 'screenshots')
const ICON_PATH = join(ROOT, 'assets', 'icon.png')

const LOADER_CODE = `
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    if (!/\\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const tsPath = resolvePath(parentDir, specifier + '.ts');
      if (existsSync(tsPath)) return { url: pathToFileURL(tsPath).href, shortCircuit: true };
      const idxPath = resolvePath(parentDir, specifier, 'index.ts');
      if (existsSync(idxPath)) return { url: pathToFileURL(idxPath).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`

register('data:text/javascript,' + encodeURIComponent(LOADER_CODE))

const workerModule = await import(pathToFileURL(join(ROOT, 'src', 'worker.ts')).href)
const { mountTestWorker } = await import(pathToFileURL(join(ROOT, 'tests', 'helpers', 'mockWorker.ts')).href)

function findChromeHeadlessShell() {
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

class CdpClient {
  constructor(url) {
    this.ws = new WebSocket(url)
    this.nextId = 1
    this.pending = new Map()
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'))
        else entry.resolve(msg.result)
      }
    })
  }
  ready() {
    if (this.ws.readyState === WebSocket.OPEN) return Promise.resolve()
    return new Promise((res, rej) => {
      this.ws.addEventListener('open', () => res(), { once: true })
      this.ws.addEventListener('error', (e) => rej(e), { once: true })
    })
  }
  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  close() {
    this.ws.close()
  }
}

function inspectPng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error('Output is not a valid PNG')
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  const textChunks = []
  let off = 8
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.subarray(off + 4, off + 8).toString('ascii')
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') textChunks.push(type)
    if (type === 'IEND') break
    off += 12 + len
  }
  return { width, height, bytes: buf.length, textChunks }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
}

function makePanelInjectionScript(rpcBase) {
  return `<script>
  (() => {
    window.orca = {
      api: { major: 1, minor: 10 },
      on() { return { dispose() {} }; },
      plugin: {
        async request(method, params) {
          const res = await fetch(${JSON.stringify(rpcBase)} + '/__rpc', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ method, params: params ?? undefined })
          });
          if (!res.ok) throw new Error('RPC failed: ' + res.status);
          return res.json();
        },
        on() { return { dispose() {} }; }
      },
      shell: { async openExternal() { return { opened: true }; } }
    };
  })();
  </script>`
}

function showcaseHtml(mode) {
  const baseCss = `
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      overflow: hidden;
      background: #121318;
      color: #f1f2f7;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .canvas {
      position: relative;
      display: flex;
      flex-direction: column;
      background:
        radial-gradient(900px 560px at 84% 12%, rgba(172, 179, 255, 0.14), transparent 62%),
        radial-gradient(760px 460px at 14% 92%, rgba(109, 219, 180, 0.08), transparent 60%),
        #121318;
    }
    .canvas.shot {
      width: 1280px;
      height: 800px;
      padding: 30px 42px 28px;
      gap: 20px;
    }
    .canvas.cover {
      width: 1600px;
      height: 1000px;
      padding: 58px 64px;
      flex-direction: row;
      align-items: center;
      gap: 48px;
      background:
        radial-gradient(980px 680px at 78% 48%, rgba(172, 179, 255, 0.18), transparent 64%),
        radial-gradient(640px 480px at 14% 18%, rgba(109, 219, 180, 0.09), transparent 58%),
        #111217;
    }
    .heading {
      display: flex;
      flex-direction: column;
      gap: 6px;
      align-items: center;
      text-align: center;
    }
    .eyebrow {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #b5baff;
    }
    .heading h1 {
      margin: 0;
      font-size: 30px;
      line-height: 1.15;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #f1f2f7;
    }
    .stage {
      flex: 1;
      min-height: 0;
      display: flex;
      align-items: stretch;
      justify-content: center;
      gap: 28px;
    }
    .frame {
      position: relative;
      border-radius: 14px;
      border: 1px solid #32343d;
      background: #17181d;
      overflow: hidden;
      box-shadow:
        0 24px 64px rgba(0, 0, 0, 0.56),
        0 2px 10px rgba(0, 0, 0, 0.32),
        0 0 0 1px rgba(255, 255, 255, 0.03) inset;
    }
    .frame iframe {
      border: 0;
      display: block;
      transform-origin: top left;
      background: #17181d;
    }
    .cover-copy {
      width: 490px;
      flex: 0 0 490px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .cover-brand {
      display: flex;
      align-items: center;
      gap: 18px;
    }
    .cover-icon {
      width: 72px;
      height: 72px;
      border-radius: 18px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      border: 1px solid rgba(172, 179, 255, 0.24);
    }
    .cover-kicker {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #b5baff;
    }
    .cover-copy h1 {
      margin: 0;
      font-size: 58px;
      line-height: 1.04;
      font-weight: 700;
      letter-spacing: -0.03em;
      color: #f4f5fa;
    }
    .cover-copy p {
      margin: 0;
      font-size: 22px;
      line-height: 1.42;
      color: #b1b5c7;
      max-width: 470px;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 6px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-radius: 999px;
      background: #1c1e24;
      border: 1px solid #32343d;
      font-size: 14px;
      font-weight: 600;
      color: #e6e8f2;
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
    }
    .cover-stage {
      flex: 1;
      display: flex;
      justify-content: flex-end;
      align-items: center;
      gap: 24px;
    }
  `

  if (mode === 'cover') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas cover">
        <div class="cover-copy">
          <div class="cover-brand">
            <img class="cover-icon" src="/__icon.png" alt="Delivery Desk icon">
            <span class="cover-kicker">Plugin for Orca</span>
          </div>
          <h1>Delivery Desk</h1>
          <p>Your tickets, sprints, merge requests, and builds in one place &mdash; with manual send to Orca.</p>
          <div class="pills">
            <span class="pill"><span class="dot" style="background:#b0a3ff"></span>Kerjan</span>
            <span class="pill"><span class="dot" style="background:#ff9f66"></span>GitLab</span>
            <span class="pill"><span class="dot" style="background:#74c7ff"></span>Jenkins</span>
            <span class="pill"><span class="dot" style="background:#56d6b0"></span>Jira</span>
            <span class="pill"><span class="dot" style="background:#9cb4ff"></span>Linear</span>
            <span class="pill"><span class="dot" style="background:#8ce28a"></span>GitHub</span>
          </div>
        </div>
        <div class="cover-stage">
          <div class="frame" style="width:454px;height:790px;">
            <iframe id="p1" src="/index.html" style="width:454px;height:790px;"></iframe>
          </div>
          <div class="frame" style="width:454px;height:790px;">
            <iframe id="p2" src="/index.html" style="width:454px;height:790px;"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'inbox') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Inbox &amp; Activity</span>
          <h1>Your tickets first, activity one tab away</h1>
        </div>
        <div class="stage">
          <div class="frame" style="width:584px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:584px;height:668px;"></iframe>
          </div>
          <div class="frame" style="width:584px;height:668px;">
            <iframe id="p2" src="/index.html" style="width:584px;height:668px;"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'board') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Board</span>
          <h1>Track work across columns by source or sprint</h1>
        </div>
        <div class="stage">
          <div class="frame" style="width:1196px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:1139px;height:636px;transform:scale(1.05);"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'sprint') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Sprint &amp; Backlog</span>
          <h1>Follow active sprints and un-sprinted backlog</h1>
        </div>
        <div class="stage">
          <div class="frame" style="width:584px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:584px;height:668px;"></iframe>
          </div>
          <div class="frame" style="width:584px;height:668px;">
            <iframe id="p2" src="/index.html" style="width:584px;height:668px;"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'ticket') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Ticket detail</span>
          <h1>Full description and all comments in one view</h1>
        </div>
        <div class="stage" style="gap:36px;">
          <div class="frame" style="width:510px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:590px;height:773px;transform:scale(0.864);"></iframe>
          </div>
          <div class="frame" style="width:510px;height:668px;">
            <iframe id="p2" src="/index.html" style="width:590px;height:773px;transform:scale(0.864);"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'updates') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Optional updates</span>
          <h1>Update tickets when enabled &mdash; off by default</h1>
        </div>
        <div class="stage" style="gap:36px;">
          <div class="frame" style="width:510px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:590px;height:773px;transform:scale(0.864);"></iframe>
          </div>
          <div class="frame" style="width:510px;height:668px;">
            <iframe id="p2" src="/index.html" style="width:590px;height:773px;transform:scale(0.864);"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  if (mode === 'settings') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="canvas shot">
        <div class="heading">
          <span class="eyebrow">Settings</span>
          <h1>Six sources, each with its own check</h1>
        </div>
        <div class="stage" style="gap:36px;">
          <div class="frame" style="width:488px;height:668px;">
            <iframe id="p1" src="/index.html" style="width:600px;height:820px;transform:scale(0.814);"></iframe>
          </div>
          <div class="frame" style="width:488px;height:668px;">
            <iframe id="p2" src="/index.html" style="width:600px;height:820px;transform:scale(0.814);"></iframe>
          </div>
        </div>
      </div>
    </body></html>`
  }

  throw new Error('Unknown mode: ' + mode)
}

async function waitFor(cdp, expr, timeoutMs = 10_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const res = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (res?.result?.value) return true
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error('Timed out waiting for: ' + expr)
}

async function evalInPage(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression: `(() => { ${expression} })()`, returnByValue: true, awaitPromise: true })
  if (res?.exceptionDetails) {
    throw new Error('Page eval failed: ' + (res.exceptionDetails.exception?.description || res.exceptionDetails.text))
  }
  return res?.result?.value
}

async function main() {
  const chromeBin = findChromeHeadlessShell()
  if (!chromeBin) {
    throw new Error('chrome-headless-shell not found. Set CHROME_HEADLESS_SHELL.')
  }

  mkdirSync(OUT_DIR, { recursive: true })

  // Mount the real worker strictly in synthetic Demo mode.
  const worker = await mountTestWorker(workerModule, {
    secretProtection: 'os-keyring',
    settings: {
      demoMode: true,
      pollIntervalSec: 60,
      allowTicketWrites: false,
      kerjanEnabled: true,
      gitlabEnabled: true,
      jenkinsEnabled: true,
      jiraEnabled: true,
      linearEnabled: true,
      githubEnabled: true,
      githubIssuesEnabled: true,
      githubPullsEnabled: true,
      githubActionsEnabled: true
    }
  })

  // Trigger a clean demo snapshot initialization.
  await worker.request('delivery.getState')

  let serverUrl = ''
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/__rpc' && req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const out = await worker.request(body.method, body.params)
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(out ?? null))
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: String(err?.message || err) }))
      }
      return
    }
    if (url.pathname === '/__showcase') {
      const mode = url.searchParams.get('mode') || 'inbox'
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(showcaseHtml(mode))
      return
    }
    if (url.pathname === '/__icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(readFileSync(ICON_PATH))
      return
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '')
    const full = join(PANEL_DIR, rel)
    if (!full.startsWith(PANEL_DIR) || !existsSync(full)) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    const ext = extname(full)
    if (rel === 'index.html') {
      const raw = readFileSync(full, 'utf8')
      const injected = raw.replace('<script src="./app.js"></script>', makePanelInjectionScript(serverUrl) + '<script src="./app.js"></script>')
      res.writeHead(200, { 'Content-Type': MIME['.html'] })
      res.end(injected)
      return
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
    res.end(readFileSync(full))
  })

  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  serverUrl = `http://127.0.0.1:${addr.port}`

  const userDataDir = mkdtempSync(join(tmpdir(), 'dd-shots-'))
  const chrome = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  let stderr = ''
  const debugPort = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('Chromium start timeout: ' + stderr.slice(0, 400))), 15_000)
    chrome.stderr.on('data', (chunk) => {
      stderr += String(chunk)
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
      if (m) {
        clearTimeout(timer)
        res(Number(m[1]))
      }
    })
    chrome.once('exit', (code) => {
      clearTimeout(timer)
      rej(new Error(`Chromium exited early (${code}): ${stderr.slice(0, 400)}`))
    })
  })

  const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  const targets = await targetsRes.json()
  const pageTarget = targets.find((t) => t.type === 'page')
  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl)
  await cdp.ready()
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  const shots = [
    {
      name: 'cover.png',
      mode: 'cover',
      width: 1600,
      height: 1000,
      dpr: 1,
      maxBytes: 1024 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-inbox')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#tab-inbox'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          d1.documentElement.classList.remove('light');
          const d2 = document.getElementById('p2').contentDocument;
          d2.documentElement.classList.remove('light');
          const row = [...d2.querySelectorAll('.item')].find(x => x.textContent.includes('DEMO-101'));
          if (row) row.click();
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p2')?.contentDocument?.querySelector('[data-detail-comments="true"]'))`)
        await evalInPage(cdp, `
          const d2 = document.getElementById('p2').contentDocument;
          const body = d2.querySelector('.detailbody');
          if (body) body.scrollTop = 0;
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 250))
      }
    },
    {
      name: '01-inbox.png',
      mode: 'inbox',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-activity')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#tab-activity'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          d1.documentElement.classList.remove('light');
          const d2 = document.getElementById('p2').contentDocument;
          d2.documentElement.classList.remove('light');
          d2.querySelector('#tab-activity').click();
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#app .item')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#app .item'))`)
        await evalInPage(cdp, `
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 250))
      }
    },
    {
      name: '02-board.png',
      mode: 'board',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-board'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          d1.documentElement.classList.remove('light');
          d1.querySelector('#tab-board').click();
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('.board-col, .work-card'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          if (d1.activeElement && typeof d1.activeElement.blur === 'function') d1.activeElement.blur();
        `)
        await new Promise((r) => setTimeout(r, 300))
      }
    },
    {
      name: '03-sprint-backlog.png',
      mode: 'sprint',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-sprint')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#tab-backlog'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          d1.documentElement.classList.remove('light');
          d1.querySelector('#tab-sprint').click();
          const d2 = document.getElementById('p2').contentDocument;
          d2.documentElement.classList.remove('light');
          d2.querySelector('#tab-backlog').click();
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('.work-card')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('.work-card'))`)
        await evalInPage(cdp, `
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 300))
      }
    },
    {
      name: '04-ticket-detail.png',
      mode: 'ticket',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-inbox')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#tab-inbox'))`)
        await evalInPage(cdp, `
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            d.documentElement.classList.remove('light');
            const row = [...d.querySelectorAll('.item')].find(b => b.textContent.includes('DEMO-101'));
            if (row) row.click();
          }
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('[data-detail-comments="true"]')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('[data-detail-comments="true"]'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          const b1 = d1.querySelector('.detailbody');
          if (b1) b1.scrollTop = 0;

          const d2 = document.getElementById('p2').contentDocument;
          const b2 = d2.querySelector('.detailbody');
          const c2 = d2.querySelector('[data-detail-comments="true"]');
          if (b2 && c2) {
            // Show the end of the description together with the comments and their authors.
            b2.scrollTop = Math.max(0, c2.offsetTop - b2.offsetTop - 130);
          }

          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 250))
      }
    },
    {
      name: '05-ticket-updates.png',
      mode: 'updates',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      beforeNavigate: async () => {
        await worker.request('delivery.updateSettings', { allowTicketWrites: true })
      },
      afterCapture: async () => {
        await worker.request('delivery.updateSettings', { allowTicketWrites: false })
      },
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('#tab-inbox')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#tab-inbox'))`)
        await evalInPage(cdp, `
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            d.documentElement.classList.remove('light');
            const row = [...d.querySelectorAll('.item')].find(b => b.textContent.includes('DEMO-101'));
            if (row) row.click();
          }
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('[data-comment-box="DEMO-101"]')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('[data-action="toggle-edit-ticket"][data-key="DEMO-101"]'))`)
        await evalInPage(cdp, `
          const d2 = document.getElementById('p2').contentDocument;
          d2.querySelector('[data-action="toggle-edit-ticket"][data-key="DEMO-101"]').click();
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p2')?.contentDocument?.querySelector('[data-write-panel="DEMO-101"] [data-action="submit-write-edit"]'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          const b1 = d1.querySelector('.detailbody');
          const c1 = d1.querySelector('[data-detail-comments="true"]');
          if (b1 && c1) b1.scrollTop = Math.max(0, b1.scrollHeight - b1.clientHeight);

          const d2 = document.getElementById('p2').contentDocument;
          const b2 = d2.querySelector('.detailbody');
          const wp2 = d2.querySelector('[data-write-panel="DEMO-101"]');
          if (b2 && wp2) b2.scrollTop = Math.max(0, wp2.offsetTop - b2.offsetTop - 8);

          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 250))
      }
    },
    {
      name: '06-settings.png',
      mode: 'settings',
      width: 1280,
      height: 800,
      dpr: 2,
      maxBytes: 1536 * 1024,
      prepare: async () => {
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('[data-action="open-settings"]')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('[data-action="open-settings"]'))`)
        await evalInPage(cdp, `
          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            d.documentElement.classList.remove('light');
            d.querySelector('[data-action="open-settings"]').click();
          }
        `)
        await waitFor(cdp, `Boolean(document.getElementById('p1')?.contentDocument?.querySelector('[data-action="settings-collapse-all"]')) && Boolean(document.getElementById('p2')?.contentDocument?.querySelector('#settings-head-kerjan'))`)
        await evalInPage(cdp, `
          const d1 = document.getElementById('p1').contentDocument;
          d1.querySelector('[data-action="settings-collapse-all"]').click();

          const d2 = document.getElementById('p2').contentDocument;
          d2.querySelector('[data-action="settings-collapse-all"]').click();
          d2.querySelector('#settings-head-kerjan').click();
          const dr2 = d2.querySelector('.drawer');
          const kerjan = d2.querySelector('[data-provider-card="kerjan"]');
          if (dr2 && kerjan) {
            const topH = d2.querySelector('.drawer .top')?.getBoundingClientRect().height || 52;
            dr2.scrollTop = Math.max(0, kerjan.offsetTop - topH - 12);
          }

          for (const id of ['p1', 'p2']) {
            const d = document.getElementById(id).contentDocument;
            if (d.activeElement && typeof d.activeElement.blur === 'function') d.activeElement.blur();
          }
        `)
        await new Promise((r) => setTimeout(r, 250))
      }
    }
  ]

  const onlyFilter = (process.env.ONLY_SHOTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const selectedShots = onlyFilter.length > 0 ? shots.filter((s) => onlyFilter.includes(s.name)) : shots

  let totalBytes = 0
  try {
    for (const shot of selectedShots) {
      if (shot.beforeNavigate) await shot.beforeNavigate()
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: shot.width,
        height: shot.height,
        deviceScaleFactor: shot.dpr,
        mobile: false
      })
      await cdp.send('Page.navigate', { url: `${serverUrl}/__showcase?mode=${shot.mode}` })
      await new Promise((r) => setTimeout(r, 200))
      await shot.prepare()
      const cap = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
      const buf = Buffer.from(cap.data, 'base64')
      if (shot.afterCapture) await shot.afterCapture()
      const info = inspectPng(buf)
      if (info.width !== shot.width * shot.dpr || info.height !== shot.height * shot.dpr) {
        throw new Error(`${shot.name}: unexpected dimensions ${info.width}x${info.height}`)
      }
      if (info.bytes > shot.maxBytes) {
        throw new Error(`${shot.name}: size ${info.bytes} exceeds limit ${shot.maxBytes}`)
      }
      if (info.textChunks.length > 0) {
        throw new Error(`${shot.name}: unexpected PNG metadata chunks: ${info.textChunks.join(', ')}`)
      }
      const outPath = join(OUT_DIR, shot.name)
      writeFileSync(outPath, buf)
      totalBytes += info.bytes
      console.log(`${shot.name}: ${info.width}x${info.height} ${info.bytes} bytes (${(info.bytes / 1024).toFixed(1)} KB) textChunks=0`)
    }
    if (totalBytes > 8 * 1024 * 1024) {
      throw new Error(`Total image size ${totalBytes} exceeds 8 MB`)
    }
    console.log(`TOTAL: ${totalBytes} bytes (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`)
  } finally {
    cdp.close()
    chrome.kill('SIGTERM')
    await new Promise((r) => server.close(r))
    await worker.deactivate()
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
