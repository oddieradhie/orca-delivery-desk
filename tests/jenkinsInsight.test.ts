import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import * as workerModule from '../src/worker'
import { DEFAULT_SETTINGS, type DeliverySettings, type JenkinsBuildInsightResult, type AppSnapshot } from '../src/protocol'
import { LIVE_STORAGE_KEY, createEmptyModeState } from '../src/core/store'
import {
  JENKINS_INSIGHT_EXCERPT_LINES,
  JENKINS_INSIGHT_MAX_STAGES,
  JENKINS_INSIGHT_TAIL_BYTES,
  JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES,
  cleanLogLines,
  consoleHtmlToText,
  decodeHtmlEntitiesOnce,
  demoJenkinsBuildInsight,
  fetchJenkinsBuildInsight,
  isJenkinsJobInScope,
  lastNonEmptyLines,
  parsePositiveId,
  readJenkinsStages
} from '../src/providers/jenkinsInsight'
import { redactSecrets } from '../src/core/security'
import { mountTestWorker } from './helpers/mockWorker'

const BASE = 'https://jenkins.example.invalid/jenkins'
const JOB = 'team/dev/api'
const TOKEN = 'jk-synth-token-9f3a'
const BUILD_URL = `${BASE}/job/team/job/dev/job/api/42`

const SETTINGS: Pick<DeliverySettings, 'jenkinsUrl' | 'jenkinsUsername' | 'allowLocalHttp' | 'allowPrivateHttp'> = {
  jenkinsUrl: BASE,
  jenkinsUsername: 'ci-user',
  allowLocalHttp: false,
  allowPrivateHttp: false
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

interface Call {
  method: string
  url: string
}

// Routes requests by URL suffix. Anything not routed is a 404, so a test never reaches a real host.
// The longest matching key wins, so '/wfapi/describe' never shadows '/execution/node/8/wfapi/describe'.
function fakeJenkins(routes: Record<string, (method: string) => Response>) {
  const calls: Call[] = []
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length)
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    calls.push({ method, url })
    const key = keys.find((k) => url.includes(k))
    if (key) return routes[key](method)
    return new Response('not routed', { status: 404 })
  }) as typeof fetch
  return { fetchImpl, calls }
}

function baseOptions(fetchImpl: typeof fetch, overrides: Partial<Parameters<typeof fetchJenkinsBuildInsight>[0]> = {}) {
  return {
    settings: SETTINGS,
    token: TOKEN,
    jobPath: JOB,
    buildNumber: 42,
    fallbackUrl: `${BUILD_URL}/`,
    fetchImpl,
    ...overrides
  }
}

describe('v0.3.8 Jenkins stages and failure excerpt helpers', () => {
  test('HTML log text drops the hidden timestamp copy and decodes entities once, so escaped script tags stay plain text', () => {
    const html =
      '<span class="timestamp"><b>02:11:06</b> </span><span style="display: none">[2026-12-31T19:11:06.828Z]</span>' +
      'Step &lt;script&gt;alert(1)&lt;/script&gt; &amp;lt;b&amp;gt; &amp;amp; &#39;ok&#39;'
    const text = consoleHtmlToText(html)
    assert.equal(text.includes('2026-12-31'), false, 'display:none span must be dropped')
    assert.equal(text, "02:11:06 Step <script>alert(1)</script> &lt;b&gt; &amp; 'ok'")
    assert.equal(decodeHtmlEntitiesOnce('&amp;lt;'), '&lt;', 'entities decode exactly once')
    assert.equal(decodeHtmlEntitiesOnce('&#x41;&#66;&nosuch;'), 'AB&nosuch;')
  })

  test('log cleanup redacts the token, strips ANSI and control characters, and drops blank lines', () => {
    const raw = `\u001b[31mERROR\u001b[0m token=${TOKEN}\r\n\n\u0007bell line\u0000\n   \nlast`
    const lines = cleanLogLines(raw, [TOKEN])
    assert.deepEqual(lines, ['ERROR token=[REDACTED]', 'bell line', 'last'])
    assert.equal(lines.join('\n').includes(TOKEN), false)
  })

  test('redaction keeps an exact marker intact and still redacts a value that only starts like one', () => {
    assert.equal(redactSecrets('token=[REDACTED]', []), 'token=[REDACTED]')
    assert.equal(redactSecrets('token=[REDACTED] ok', []).includes(']]'), false)
    assert.equal(redactSecrets('token=[REDACTEDxyz1234]', []).includes('xyz1234'), false, 'a longer value is still redacted')
  })

  test('excerpt keeps only the last 20 non-empty lines', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`)
    const tail = lastNonEmptyLines(lines)
    assert.equal(tail.length, JENKINS_INSIGHT_EXCERPT_LINES)
    assert.equal(tail[0], 'line 30')
    assert.equal(tail[19], 'line 49')
  })

  test('stage list is sanitized, ids are validated as positive integers, and unknown statuses are labeled UNKNOWN', () => {
    const stages = readJenkinsStages(
      [
        { id: '7', name: '<img src=x>Build\u0001 ' + 'x'.repeat(300), status: 'FAILED', durationMillis: 1234.4 },
        { id: '0', name: 'Zero id', status: 'weird value!', durationMillis: -5 },
        { id: '-3', name: '  ', status: 'SUCCESS' },
        'not an object'
      ],
      [TOKEN]
    )
    assert.equal(stages.length, 3)
    assert.equal(stages[0].id, '7')
    assert.equal(stages[0].durationMillis, 1234)
    assert.ok(stages[0].name.length <= 120, 'names are capped')
    assert.equal(stages[0].name.includes('\u0001'), false)
    assert.equal(stages[1].id, '', 'id 0 is not a valid Jenkins id')
    assert.equal(stages[1].status, 'UNKNOWN')
    assert.equal(stages[1].durationMillis, null)
    assert.equal(stages[2].name, 'Unnamed stage')
    assert.equal(parsePositiveId('12'), '12')
    assert.equal(parsePositiveId('012'), null)
    assert.equal(parsePositiveId('1; DROP'), null)
  })

  test('job scope accepts the configured job or folder as whole path segments only', () => {
    assert.equal(isJenkinsJobInScope('team/dev/api', 'team/dev'), true)
    assert.equal(isJenkinsJobInScope('team/dev', 'team/dev'), true)
    assert.equal(isJenkinsJobInScope('team/dev-prod/api', 'team/dev'), false)
    assert.equal(isJenkinsJobInScope('team/dev/api', ''), false)
  })
})

describe('v0.3.8 Jenkins stages and failure excerpt fetch', () => {
  test('stages are mapped and bounded to 30 with the hidden count, and a successful build gets no excerpt', async () => {
    const stages = Array.from({ length: 42 }, (_, i) => ({ id: String(i + 1), name: `Stage ${i + 1}`, status: 'SUCCESS', durationMillis: 1000 }))
    const { fetchImpl, calls } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'SUCCESS' }),
      '/wfapi/describe': () => json({ stages })
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.ok, true)
    assert.equal(out.stages?.items.length, JENKINS_INSIGHT_MAX_STAGES)
    assert.equal(out.stages?.total, 42)
    assert.equal(out.stages?.hidden, 12)
    assert.equal(out.excerpt, undefined, 'no excerpt for SUCCESS')
    assert.equal(calls.every((c) => c.method === 'GET' || c.method === 'HEAD'), true, 'GET and HEAD only')
    assert.equal(calls.every((c) => c.url.startsWith(BASE + '/')), true, 'configured base URL only')
  })

  test('wfapi 404 hides stages without an error, and a failed build still gets its excerpt from the log tail', async () => {
    const logText = Array.from({ length: 30 }, (_, i) => `log ${i + 1}`).join('\n') + '\n'
    const { fetchImpl, calls } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => new Response('', { status: 404 }),
      '/logText/progressiveText': () => {
        // HEAD tells the size; the GET asks for the tail only.
        return new Response(logText, { status: 200, headers: { 'X-Text-Size': String(logText.length) } })
      }
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.ok, true)
    assert.equal(out.stagesUnavailable, true)
    assert.equal(out.stages, undefined)
    assert.equal(out.stagesError, undefined)
    assert.equal(out.excerpt?.source, 'log-tail')
    assert.equal(out.excerpt?.lines.length, JENKINS_INSIGHT_EXCERPT_LINES)
    assert.equal(out.excerpt?.lines[19], 'log 30')
    assert.ok(calls.some((c) => c.method === 'HEAD' && c.url.includes('/logText/progressiveText')), 'HEAD was used for the size')
  })

  test('the excerpt comes from the last FAILED stage and its last FAILED flow node, rendered as text', async () => {
    const stageLog = {
      nodeId: '11',
      text:
        '<span class="timestamp"><b>02:11:06</b> </span><span style="display: none">[2026-12-31T19:11:06.828Z]</span>' +
        'Running tests &lt;script&gt;alert(1)&lt;/script&gt;\nFAIL ledger_test token=' + TOKEN
    }
    const { fetchImpl, calls } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'UNSTABLE' }),
      '/wfapi/describe': () =>
        json({
          stages: [
            { id: '5', name: 'Build', status: 'SUCCESS', durationMillis: 100 },
            { id: '7', name: 'Test', status: 'FAILED', durationMillis: 900 },
            { id: '8', name: 'Package', status: 'FAILED', durationMillis: 50 }
          ]
        }),
      '/execution/node/8/wfapi/describe': () =>
        json({ stageFlowNodes: [{ id: '9', status: 'FAILED' }, { id: '10', status: 'SUCCESS' }, { id: '11', status: 'FAILED' }] }),
      '/execution/node/11/wfapi/log': () => json(stageLog)
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.source, 'failed-stage')
    assert.equal(out.excerpt?.stageName, 'Package')
    assert.equal(out.excerpt?.lines[0], '02:11:06 Running tests <script>alert(1)</script>')
    assert.equal(out.excerpt?.lines[1], 'FAIL ledger_test token=[REDACTED]')
    assert.equal(JSON.stringify(out).includes(TOKEN), false, 'token never appears in the result')
    assert.equal(calls.some((c) => c.url.includes('/execution/node/9/')), false, 'only the last FAILED node is read')
  })

  test('an unbounded log is never downloaded: the fallback reads a fixed window and cancels the rest', async () => {
    let bytesPulled = 0
    const chunk = new Uint8Array(64 * 1024).fill(97) // 'a'
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => new Response('', { status: 404 }),
      '/logText/progressiveText': (method) => {
        if (method === 'HEAD') return new Response(null, { status: 200 })
        // No X-Text-Size: the size is unknown. Serve a 64 MB stream and count what the worker pulls.
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (bytesPulled >= 64 * 1024 * 1024) {
              controller.close()
              return
            }
            bytesPulled += chunk.byteLength
            controller.enqueue(chunk)
          }
        })
        return new Response(body, { status: 200 })
      }
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.partial, true)
    assert.ok(
      bytesPulled <= JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES + chunk.byteLength * 2,
      `pulled ${bytesPulled} bytes; must stay near the ${JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES}-byte window`
    )
    assert.ok(JENKINS_INSIGHT_TAIL_BYTES < JENKINS_INSIGHT_UNKNOWN_SIZE_BYTES)
  })

  test('a known log size is read from the last 16 KB only', async () => {
    const seen: string[] = []
    const size = 50 * 1024 * 1024
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => new Response('', { status: 404 }),
      '/logText/progressiveText': () => {
        return new Response('head cut\nfinal line A\nfinal line B\n', { status: 200, headers: { 'X-Text-Size': String(size) } })
      }
    })
    const wrapped: typeof fetch = async (input, init) => {
      seen.push(String(input))
      return fetchImpl(input, init)
    }
    const out = await fetchJenkinsBuildInsight(baseOptions(wrapped))
    const mid = seen.find((u) => u.includes('start='))
    assert.ok(mid, 'a mid-file GET with start= was made')
    assert.equal(mid!.endsWith(`start=${size - JENKINS_INSIGHT_TAIL_BYTES}`), true)
    assert.equal(out.excerpt?.partial, true)
    assert.equal(out.excerpt?.lines.includes('head cut'), false, 'the cut first line is dropped')
    assert.equal(out.excerpt?.lines[out.excerpt.lines.length - 1], 'final line B')
  })

  test('the full-log link is built from the configured base and the build number, never from a link Jenkins returned', async () => {
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'SUCCESS' }),
      '/wfapi/describe': () => new Response('', { status: 404 })
    })
    const base = { ...SETTINGS, jenkinsUrl: 'https://jenkins.test.invalid/jenkins' }
    const built = 'https://jenkins.test.invalid/jenkins/job/team/job/dev/job/api/42/'
    const own = await fetchJenkinsBuildInsight(baseOptions(fetchImpl, { settings: base, fallbackUrl: built }))
    assert.equal(own.openInJenkinsUrl, built)
    const foreign = await fetchJenkinsBuildInsight(
      baseOptions(fetchImpl, { settings: base, fallbackUrl: 'https://proxy.test.invalid/job/x/42/' })
    )
    assert.equal(foreign.openInJenkinsUrl, built, 'the proxy link is ignored; the configured origin wins')
  })

  test('the failed stage is the first FAILED stage that has a failed node with log text, not the last FAILED one', async () => {
    const { fetchImpl, calls } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () =>
        json({
          stages: [
            { id: '1', name: 'Build & push', status: 'FAILED', durationMillis: 159000 },
            { id: '2', name: 'Diff', status: 'FAILED', durationMillis: 51 },
            { id: '3', name: 'Deploy', status: 'FAILED', durationMillis: 54 }
          ]
        }),
      '/execution/node/1/wfapi/describe': () => json({ stageFlowNodes: [{ id: '5', status: 'FAILED' }] }),
      '/execution/node/5/wfapi/log': () => json({ text: 'Shell Script\nerror: docker push exit code 1' }),
      // Deploy's only node succeeded, so it has no failed node to read.
      '/execution/node/3/wfapi/describe': () => json({ stageFlowNodes: [{ id: '9', status: 'SUCCESS' }] })
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.source, 'failed-stage')
    assert.equal(out.excerpt?.stageName, 'Build & push')
    assert.equal(out.excerpt?.lines.at(-1), 'error: docker push exit code 1')
    assert.equal(calls.some((c) => c.url.includes('/execution/node/2/')), false, 'stages after the first match are not read')
  })

  test('a failed stage with no failed node is skipped and the next failed stage with log text is used', async () => {
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () =>
        json({
          stages: [
            { id: '1', name: 'Diff', status: 'FAILED', durationMillis: 51 },
            { id: '2', name: 'Test', status: 'FAILED', durationMillis: 900 }
          ]
        }),
      '/execution/node/1/wfapi/describe': () => json({ stageFlowNodes: [{ id: '4', status: 'SUCCESS' }] }),
      '/execution/node/2/wfapi/describe': () => json({ stageFlowNodes: [{ id: '6', status: 'FAILED' }] }),
      '/execution/node/6/wfapi/log': () => json({ text: 'ledger_test failed' })
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.stageName, 'Test')
  })

  test('failed stages are described at most five at a time', async () => {
    const stages = Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1), name: `S${i + 1}`, status: 'FAILED', durationMillis: 1 }))
    const routes: Record<string, () => Response> = {
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => json({ stages }),
      '/logText/progressiveText': () => new Response('', { status: 200, headers: { 'X-Text-Size': '0' } })
    }
    for (const st of stages) routes[`/execution/node/${st.id}/wfapi/describe`] = () => json({ stageFlowNodes: [] })
    const { fetchImpl, calls } = fakeJenkins(routes)
    await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    const described = calls.filter((c) => /\/execution\/node\/\d+\/wfapi\/describe/.test(c.url)).length
    assert.equal(described, 5)
  })

  test('a 3 MB log is not refused by its Content-Length: the HEAD and the bounded tail still produce an excerpt', async () => {
    const size = 3 * 1024 * 1024
    const body = 'x\n'.repeat(size / 2)
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => new Response('', { status: 404 }),
      '/logText/progressiveText': (method) => {
        if (method === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'X-Text-Size': String(size), 'Content-Length': String(size) } })
        }
        return new Response('tail line A\ntail line B\n', { status: 200, headers: { 'Content-Length': String(size) } })
      }
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.source, 'log-tail')
    assert.equal(out.excerpt?.lines.at(-1), 'tail line B')
    assert.equal(out.excerpt?.partial, true)
    assert.equal(out.excerpt?.lines.includes('x'), false)
  })

  test('with unknown log size the excerpt is the START of the log and is labelled as such', async () => {
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: false, result: 'FAILURE' }),
      '/wfapi/describe': () => new Response('', { status: 404 }),
      '/logText/progressiveText': (method) => (method === 'HEAD' ? new Response(null, { status: 200 }) : new Response('first line\nsecond line\n', { status: 200 }))
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.excerpt?.source, 'log-head')
    assert.equal(out.excerpt?.lines[0], 'first line')
  })

  test('401 on the build and a 404 build are refused with short messages; no token in the message', async () => {
    const unauth = fakeJenkins({ '/api/json?tree=number,building,result': () => new Response('', { status: 401 }) })
    const a = await fetchJenkinsBuildInsight(baseOptions(unauth.fetchImpl))
    assert.equal(a.ok, false)
    assert.equal(a.code, 'unauthorized')
    const missing = fakeJenkins({ '/api/json?tree=number,building,result': () => new Response('', { status: 404 }) })
    const b = await fetchJenkinsBuildInsight(baseOptions(missing.fetchImpl))
    assert.equal(b.code, 'not_found')
    assert.equal(JSON.stringify([a, b]).includes(TOKEN), false)
  })

  test('other wfapi errors show one stage message and keep the rest of the detail', async () => {
    const { fetchImpl } = fakeJenkins({
      '/api/json?tree=number,building,result': () => json({ number: 42, building: true, result: null }),
      '/wfapi/describe': () => new Response('', { status: 500 })
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl))
    assert.equal(out.ok, true)
    assert.equal(out.running, true)
    assert.equal(out.stages, undefined)
    assert.ok(out.stagesError && out.stagesError.length > 0)
    assert.equal(out.stagesUnavailable, undefined)
  })

  test('one overall deadline stops the reads: a slow Jenkins does not run past it', async () => {
    let clock = 1_000
    const { fetchImpl, calls } = fakeJenkins({
      '/api/json?tree=number,building,result': () => {
        clock += 25_000
        return json({ number: 42, building: false, result: 'SUCCESS' })
      },
      '/wfapi/describe': () => json({ stages: [] })
    })
    const out = await fetchJenkinsBuildInsight(baseOptions(fetchImpl, { nowImpl: () => clock, deadlineMs: 20_000 }))
    assert.equal(out.ok, true, 'the build read succeeded; only the stage read ran out of time')
    assert.equal(out.stagesError, 'Jenkins did not answer in time.')
    assert.equal(calls.length, 1, 'the stage read is not sent once the deadline has passed')
    assert.equal(calls.some((c) => c.url.includes('/logText/')), false)
  })

  test('demo mode decides from the stored demo event state, not its id: a failed build gets the failure excerpt, a successful one only successful stages', () => {
    const failed = demoJenkinsBuildInsight({ stateLabel: 'Failed', buildNumber: 118 })
    assert.equal(failed.result, 'FAILURE')
    assert.equal(failed.excerpt?.lines.length, 4)
    assert.ok(failed.excerpt?.lines.some((l) => l.includes('<script>')), 'demo excerpt is shown as text')
    assert.equal(failed.stages?.items.find((s) => s.name === 'Unit tests')?.status, 'FAILED')

    const ok = demoJenkinsBuildInsight({ stateLabel: 'Succeeded', buildNumber: 119 })
    assert.equal(ok.result, 'SUCCESS')
    assert.equal(ok.excerpt, undefined)
    assert.equal(ok.stages?.items.every((s) => s.status === 'SUCCESS'), true, 'only successful stages')

    const running = demoJenkinsBuildInsight({ stateLabel: 'Running', buildNumber: 120 })
    assert.equal(running.running, true)
    assert.equal(running.excerpt, undefined)

    const simulated = demoJenkinsBuildInsight({ stateLabel: 'Running', buildNumber: 121 })
    assert.equal(simulated.mode, 'demo')
  })

})

describe('v0.3.8 delivery.getJenkinsBuildInsight worker handler', () => {
  test('demo mode answers locally; unknown, non-Jenkins and out-of-scope events are refused without any request', async () => {
    const origFetch = globalThis.fetch
    let networkCalls = 0
    let insightReads = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      networkCalls += 1
      if (String(input).includes('wfapi') || String(input).includes('tree=number,building,result')) insightReads += 1
      return new Response('', { status: 500 })
    }) as typeof fetch
    try {
      const demo = await mountTestWorker(workerModule, { secretProtection: 'os-keyring', settings: { demoMode: true } })
      const snap = await demo.request<AppSnapshot>('delivery.getState')
      const demoEv = snap.events.find((e) => e.provider === 'jenkins' && e.kind === 'build')!
      const demoInsight = await demo.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', { eventId: demoEv.id })
      assert.equal(demoInsight.ok, true)
      assert.equal(demoInsight.mode, 'demo')
      const realFailed = await demo.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', { eventId: 'demo:jenkins:reporting-service:118' })
      assert.equal(realFailed.result, 'FAILURE', 'the real demo failed build is a failure')
      assert.equal(realFailed.stages?.items.find((st) => st.name === 'Unit tests')?.status, 'FAILED')
      assert.equal(realFailed.excerpt?.source, 'failed-stage')
      assert.equal(networkCalls, 0, 'demo mode makes zero requests')
      assert.equal(insightReads, 0)
      await demo.deactivate()

      const liveState = createEmptyModeState()
      liveState.events = [
        {
          id: 'jenkins:build:team/dev/api:42:FAILURE',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #42 failed',
          author: 'team/dev/api',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/api',
          buildNumber: 42,
          url: `${BUILD_URL}/`,
          timestamp: Date.now(),
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        },
        {
          id: 'github:actions:1',
          provider: 'github',
          ticketKey: null,
          kind: 'build',
          title: 'x',
          author: 'x',
          subtitle: 's',
          body: 'b',
          buildNumber: 1,
          timestamp: Date.now(),
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
      const live = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: {
          demoMode: false,
          jenkinsEnabled: true,
          jenkinsUrl: BASE,
          jenkinsJobs: 'team/dev',
          jenkinsUsername: 'ci-user'
        },
        storage: { [LIVE_STORAGE_KEY]: liveState },
        secrets: { 'jenkins.token': TOKEN }
      })
      const unknown = await live.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', { eventId: 'jenkins:build:team/dev/gone:1:FAILURE' })
      assert.equal(unknown.ok, false)
      assert.equal(unknown.code, 'event_not_found')
      const notJenkins = await live.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', { eventId: 'github:actions:1' })
      assert.equal(notJenkins.code, 'event_not_found')
      const empty = await live.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', { eventId: '   ' })
      assert.equal(empty.code, 'missing_event')
      await live.request('delivery.updateSettings', { jenkinsJobs: 'team/other' })
      const outOfScope = await live.request<JenkinsBuildInsightResult>('delivery.getJenkinsBuildInsight', {
        eventId: 'jenkins:build:team/dev/api:42:FAILURE'
      })
      assert.equal(outOfScope.ok, false)
      assert.equal(outOfScope.code, 'out_of_scope')
      assert.equal(insightReads, 0, 'refused events make no insight request')
      await live.deactivate()
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
