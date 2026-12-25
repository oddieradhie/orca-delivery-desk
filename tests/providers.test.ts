import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import { validateGitLabConfig, fetchGitLab } from '../src/providers/gitlab'
import { safeFetchText } from '../src/providers/http'
import { buildJenkinsJobApiUrl, fetchJenkins, validateJenkinsConfig } from '../src/providers/jenkins'
import { fetchJira, validateJiraConfig } from '../src/providers/jira'
import { fetchKerjanMcp, parseMcpResponseBody, validateKerjanConfig } from '../src/providers/kerjan'

function makeResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) }
  })
}

function makeStreamResponse(
  text: string,
  options: { chunkSize?: number; headers?: Record<string, string> } = {}
): Response {
  const bytes = new TextEncoder().encode(text)
  const chunkSize = options.chunkSize ?? 8192
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)))
      }
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: options.headers ?? { 'Content-Type': 'text/plain' } })
}

function makeLargeLog(headMarker = 'HEAD_ONLY_MARKER'): string {
  const lines: string[] = [headMarker]
  for (let i = 0; i < 3500; i++) {
    lines.push(`step ${i} ${'x'.repeat(80)}`)
  }
  lines.push('Authorization: Bearer topSecretLeak999999')
  lines.push('TestExportDate FAIL')
  lines.push('Build failed')
  return lines.join('\n') + '\n'
}

describe('providers (synthetic fixtures)', () => {
  test('Kerjan MCP performs initialize handshake, captures session/version, parses multiline SSE and sends only key to get_ticket', async () => {
    const multiline = [
      ': keepalive',
      'event: message',
      'id: 42',
      'data: {"jsonrpc":"2.0","id":42,',
      'data: "result":{"ok":true}}',
      '',
      'data: {"jsonrpc":"2.0","id":43,"result":{"ok":false}}',
      ''
    ].join('\r\n')
    const parsed42 = parseMcpResponseBody(multiline, 'text/event-stream', 42) as {
      id?: number
      result?: { ok?: boolean }
    }
    assert.equal(parsed42.id, 42)
    assert.equal(parsed42.result?.ok, true)

    const seen: Array<{
      method: string
      id?: unknown
      params?: Record<string, unknown>
      headers: Headers
      hasId: boolean
    }> = []

    const fetchImpl: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id?: unknown
        method?: string
        params?: Record<string, unknown>
      }
      const headers = new Headers(init?.headers)
      seen.push({
        method: String(req.method),
        id: req.id,
        params: req.params,
        headers,
        hasId: Object.prototype.hasOwnProperty.call(req, 'id')
      })

      if (req.method === 'initialize') {
        return makeResponse(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              serverInfo: { name: 'kerjan', version: '1.0.0' }
            }
          }),
          { headers: { 'Mcp-Session-Id': 'sess-1' } }
        )
      }
      if (req.method === 'notifications/initialized') {
        return new Response('', { status: 202 })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        const inner = JSON.stringify({
          tickets: [
            {
              key: 'DEMO-101',
              title: 'Ekspor CSV',
              status: 'In progress',
              repo: 'layanan-laporan'
            }
          ]
        })
        const envelope = JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { content: [{ type: 'text', text: inner }] }
        })
        const cut = envelope.indexOf('"result"')
        const sse = [
          'event: message',
          `data: ${envelope.slice(0, cut)}`,
          `data: ${envelope.slice(cut)}`,
          '',
          ''
        ].join('\r\n')
        return makeResponse(sse, { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        return makeResponse(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              structuredContent: {
                key: 'DEMO-101',
                title: 'Ekspor CSV',
                status: 'In progress',
                repo: 'layanan-laporan',
                url: 'https://kerjan.example.invalid/tickets/DEMO-101',
                comments: [
                  { id: 'c1', author: 'Sarah', body: 'Mohon pakai zona waktu lokal token=supersecret123', created_at: '2026-12-20T09:00:00Z' }
                ],
                status_history: [
                  { id: 'h1', from: 'Not started', to: 'In progress', actor: 'Adam', changed_at: '2026-12-20T08:00:00Z' }
                ]
              }
            }
          })
        )
      }
      return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
    }

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: 'DEMO'
    }

    const result = await fetchKerjanMcp({ settings, token: 'tok-synthetic-abc', fetchImpl })
    assert.deepEqual(
      seen.map((s) => s.method),
      ['initialize', 'notifications/initialized', 'tools/call', 'tools/call']
    )
    assert.equal(seen[0].params?.protocolVersion, '2025-03-26')
    assert.equal((seen[0].params?.clientInfo as { version?: string } | undefined)?.version, '0.2.2')
    assert.equal(seen[1].hasId, false)
    assert.equal(seen[2].headers.get('Mcp-Session-Id'), 'sess-1')
    assert.equal(seen[2].headers.get('MCP-Protocol-Version'), '2025-06-18')
    assert.equal(seen[3].headers.get('Mcp-Session-Id'), 'sess-1')
    assert.equal(seen[3].headers.get('MCP-Protocol-Version'), '2025-06-18')
    assert.equal((seen[2].params?.arguments as Record<string, unknown>).project, 'DEMO')
    assert.deepEqual(seen[3].params?.arguments, { key: 'DEMO-101' })

    assert.equal(result.tickets.length, 1)
    assert.equal(result.tickets[0].key, 'DEMO-101')
    assert.equal(result.events.length, 2)
    const comment = result.events.find((e) => e.kind === 'comment')
    assert.ok(comment)
    assert.ok(!comment.body.includes('supersecret123'))
    assert.ok(result.events.some((e) => e.kind === 'status' && e.subtitle.includes('In progress')))
  })

  test('GitLab self-managed fetches MRs, approvals, and notes safely', async () => {
    const fetchImpl: typeof fetch = async (url, init) => {
      const u = String(url)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('PRIVATE-TOKEN'), 'gl-synthetic-token')
      if (u.endsWith('/approvals')) {
        return makeResponse(JSON.stringify({ approved: false, approved_by: [] }))
      }
      if (u.includes('/notes?')) {
        return makeResponse(
          JSON.stringify([
            {
              id: 77,
              body: 'Tolong revisi validasi tanggal akhir.',
              system: false,
              author: { name: 'Ben' },
              created_at: '2026-12-20T10:00:00Z'
            }
          ])
        )
      }
      return makeResponse(
        JSON.stringify([
          {
            iid: 57,
            title: 'DEMO-102 Filter rentang tanggal',
            state: 'opened',
            source_branch: 'feat/DEMO-102-filter',
            target_branch: 'development',
            sha: 'f0e1d2c3b4a5',
            web_url: 'https://gitlab.example.invalid/tim/aplikasi-web/-/merge_requests/57',
            updated_at: '2026-12-20T10:05:00Z',
            author: { name: 'Ben' }
          }
        ])
      )
    }

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'tim/aplikasi-web'
    }

    const res = await fetchGitLab({ settings, token: 'gl-synthetic-token', fetchImpl })
    assert.equal(res.events.length, 2)
    const mr = res.events.find((e) => e.kind === 'mr')
    assert.equal(mr?.ticketKey, 'DEMO-102')
    assert.equal(mr?.stateLabel, 'Changes requested')
    assert.equal(mr?.sha, 'f0e1d2c3b4a5')
    const note = res.events.find((e) => e.kind === 'note')
    assert.equal(note?.title, 'Changes requested')
  })

  test('safeFetchText bounds head streams and keeps 64 KiB tail ring for huge streams with/without Content-Length', async () => {
    const headBody = 'é'.repeat(500) + 'END_MARKER'
    const headRes = await safeFetchText('https://jenkins.example.invalid/head', {
      expectedOrigin: 'https://jenkins.example.invalid',
      maxBytes: 100,
      readMode: 'head',
      fetchImpl: async () => makeStreamResponse(headBody, { chunkSize: 7 })
    })
    assert.equal(headRes.truncated, true)
    assert.ok(Buffer.byteLength(headRes.text, 'utf8') <= 100)
    assert.ok(!headRes.text.includes('END_MARKER'))

    const huge = makeLargeLog('HEAD_ONLY_MARKER')
    for (const withLength of [false, true]) {
      const headers: Record<string, string> = { 'Content-Type': 'text/plain' }
      if (withLength) headers['Content-Length'] = String(Buffer.byteLength(huge, 'utf8'))
      const tailRes = await safeFetchText('https://jenkins.example.invalid/consoleText', {
        expectedOrigin: 'https://jenkins.example.invalid',
        maxBytes: 64 * 1024,
        readMode: 'tail',
        fetchImpl: async () => makeStreamResponse(huge, { chunkSize: 4093, headers })
      })
      assert.equal(tailRes.truncated, true, `truncated with Content-Length=${withLength}`)
      assert.ok(Buffer.byteLength(tailRes.text, 'utf8') <= 64 * 1024)
      assert.ok(tailRes.text.includes('TestExportDate FAIL'), `tail kept with Content-Length=${withLength}`)
      assert.ok(!tailRes.text.includes('HEAD_ONLY_MARKER'), `head dropped with Content-Length=${withLength}`)
      assert.ok(!tailRes.text.startsWith('\uFFFD'), `utf8 boundary clean with Content-Length=${withLength}`)
    }
  })

  test('Jenkins supports multibranch jobs and redacts console log tail', async () => {
    const apiUrl = buildJenkinsJobApiUrl('https://jenkins.example.invalid', 'tim/layanan-laporan')
    assert.ok(apiUrl.includes('/job/tim/job/layanan-laporan/api/json?tree='))

    const fetchImpl: typeof fetch = async (url) => {
      const u = String(url)
      if (u.endsWith('/consoleText')) {
        return new Response(
          'Step 1 ok\nAuthorization: Bearer topSecretLeak999\nTestExportDate FAIL\nBuild failed',
          { status: 200, headers: { 'Content-Type': 'text/plain' } }
        )
      }
      return makeResponse(
        JSON.stringify({
          _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
          name: 'layanan-laporan',
          fullName: 'tim/layanan-laporan',
          jobs: [
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: 'DEMO-101-csv',
              fullName: 'tim/layanan-laporan/DEMO-101-csv',
              url: 'https://jenkins.example.invalid/job/tim/job/layanan-laporan/job/DEMO-101-csv/',
              lastBuild: {
                number: 118,
                result: 'FAILURE',
                building: false,
                timestamp: 1734680000000,
                duration: 42000,
                url: 'https://jenkins.example.invalid/job/tim/job/layanan-laporan/job/DEMO-101-csv/118/',
                actions: [
                  {
                    lastBuiltRevision: {
                      SHA1: 'a1b2c3d4e5f6',
                      branch: [{ name: 'origin/DEMO-101-csv' }]
                    }
                  }
                ],
                changeSets: [
                  { items: [{ commitId: 'a1b2c3d4e5f6', msg: 'DEMO-101 export fix', author: { fullName: 'Dana' } }] }
                ]
              }
            }
          ]
        })
      )
    }

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      jenkinsEnabled: true,
      jenkinsUrl: 'https://jenkins.example.invalid',
      jenkinsJobs: 'tim/layanan-laporan',
      jenkinsUsername: 'ci-reader',
      fetchBuildLogs: true
    }

    const res = await fetchJenkins({ settings, token: 'jk-synthetic-token', fetchImpl })
    assert.equal(res.events.length, 1)
    const build = res.events[0]
    assert.equal(build.ticketKey, 'DEMO-101')
    assert.equal(build.stateLabel, 'Failed')
    assert.equal(build.sha, 'a1b2c3d4e5f6')
    assert.equal(build.branch, 'DEMO-101-csv')
    assert.ok(build.logSnippet?.includes('TestExportDate FAIL'))
    assert.ok(!build.logSnippet?.includes('topSecretLeak999'))
  })

  test('Jenkins opt-in large log works with and without Content-Length and redacts before snippet', async () => {
    const huge = makeLargeLog('HEAD_ONLY_MARKER')
    for (const withLength of [false, true]) {
      const fetchImpl: typeof fetch = async (url) => {
        const u = String(url)
        if (u.endsWith('/consoleText')) {
          const headers: Record<string, string> = { 'Content-Type': 'text/plain' }
          if (withLength) headers['Content-Length'] = String(Buffer.byteLength(huge, 'utf8'))
          return makeStreamResponse(huge, { chunkSize: 3071, headers })
        }
        return makeResponse(
          JSON.stringify({
            _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
            name: 'layanan-laporan',
            fullName: 'tim/layanan-laporan',
            jobs: [
              {
                _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
                name: 'DEMO-101-csv',
                fullName: 'tim/layanan-laporan/DEMO-101-csv',
                url: 'https://jenkins.example.invalid/job/tim/job/layanan-laporan/job/DEMO-101-csv/',
                lastBuild: {
                  number: 118,
                  result: 'FAILURE',
                  building: false,
                  timestamp: 1734680000000,
                  url: 'https://jenkins.example.invalid/job/tim/job/layanan-laporan/job/DEMO-101-csv/118/',
                  actions: [{ lastBuiltRevision: { SHA1: 'a1b2c3d4e5f6' } }]
                }
              }
            ]
          })
        )
      }
      const settings: DeliverySettings = {
        ...DEFAULT_SETTINGS,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: 'tim/layanan-laporan',
        fetchBuildLogs: true
      }
      const res = await fetchJenkins({ settings, token: 'jk-synthetic-token', fetchImpl })
      assert.equal(res.events.length, 1, `event count with Content-Length=${withLength}`)
      const snippet = res.events[0].logSnippet ?? ''
      assert.ok(snippet.includes('TestExportDate FAIL'), `tail kept with Content-Length=${withLength}`)
      assert.ok(!snippet.includes('HEAD_ONLY_MARKER'), `head dropped with Content-Length=${withLength}`)
      assert.ok(!snippet.includes('topSecretLeak999'), `secret redacted with Content-Length=${withLength}`)
      assert.ok(Buffer.byteLength(snippet, 'utf8') <= 1600)
    }
  })

  test('blocks HTTP redirects and cross-origin URLs to protect credentials', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response('', { status: 302, headers: { Location: 'https://other.example.invalid/' } })

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'tim/api'
    }

    let threw = false
    try {
      await fetchGitLab({ settings, token: 'gl-synthetic-token', fetchImpl })
    } catch (err) {
      threw = true
      assert.ok(String(err).includes('redirect'))
    }
    assert.equal(threw, true)

    await assert.rejects(
      () =>
        safeFetchText('https://other.example.invalid/leak', {
          expectedOrigin: 'https://gitlab.example.invalid',
          fetchImpl
        }),
      /cross-origin/i
    )
  })

  test('Jenkins supports private RFC1918 HTTP with :8080 and trailing slash only when allowPrivateHttp is enabled', async () => {
    const seenUrls: string[] = []
    const fetchImpl: typeof fetch = async (url) => {
      const u = String(url)
      seenUrls.push(u)
      if (u.endsWith('/consoleText')) {
        return new Response('step 1 ok\nBuild failed', { status: 200, headers: { 'Content-Type': 'text/plain' } })
      }
      return makeResponse(
        JSON.stringify({
          _class: 'hudson.model.FreeStyleProject',
          name: 'api-service',
          fullName: 'team/api-service',
          url: 'http://10.0.0.10:8080/job/team/job/api-service/',
          lastBuild: {
            number: 12,
            result: 'FAILURE',
            building: false,
            timestamp: 1734680000000,
            url: 'http://10.0.0.10:8080/job/team/job/api-service/12/',
            actions: [{ lastBuiltRevision: { SHA1: 'abc1234def56' } }]
          }
        })
      )
    }

    const baseJenkins: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      jenkinsEnabled: true,
      jenkinsUrl: 'http://10.0.0.10:8080/',
      jenkinsJobs: 'team/api-service',
      jenkinsUsername: 'ci-reader',
      fetchBuildLogs: true
    }

    // Blocked when only allowLocalHttp is enabled; fetch is never called.
    assert.equal(validateJenkinsConfig({ ...baseJenkins, allowLocalHttp: true, allowPrivateHttp: false }, true).ok, false)
    await assert.rejects(
      () => fetchJenkins({ settings: { ...baseJenkins, allowLocalHttp: true, allowPrivateHttp: false }, token: 'tok', fetchImpl }),
      /HTTPS/i
    )
    assert.equal(seenUrls.length, 0)

    // Allowed when only allowPrivateHttp is enabled; no double slash after :8080.
    assert.equal(validateJenkinsConfig({ ...baseJenkins, allowLocalHttp: false, allowPrivateHttp: true }, true).ok, true)
    const res = await fetchJenkins({
      settings: { ...baseJenkins, allowLocalHttp: false, allowPrivateHttp: true },
      token: 'tok-private-synth',
      fetchImpl
    })
    assert.equal(res.events.length, 1)
    assert.equal(res.events[0].buildNumber, 12)
    assert.ok(seenUrls[0].startsWith('http://10.0.0.10:8080/job/team/job/api-service/api/json?tree='))
    assert.ok(!seenUrls[0].includes('8080//job/'))
    assert.equal(seenUrls[1], 'http://10.0.0.10:8080/job/team/job/api-service/12/consoleText')

    // Redirects and cross-origin build URLs remain blocked on private HTTP.
    await assert.rejects(
      () =>
        fetchJenkins({
          settings: { ...baseJenkins, allowPrivateHttp: true },
          token: 'tok-private-synth',
          fetchImpl: async () => new Response('', { status: 302, headers: { Location: 'http://10.0.0.11:8080/' } })
        }),
      /redirect/i
    )
    const crossOriginBuildFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.includes('10.0.0.99')) {
        throw new Error('should not fetch cross-origin consoleText')
      }
      return makeResponse(
        JSON.stringify({
          _class: 'hudson.model.FreeStyleProject',
          name: 'api-service',
          fullName: 'team/api-service',
          url: 'http://10.0.0.10:8080/job/team/job/api-service/',
          lastBuild: {
            number: 13,
            result: 'FAILURE',
            building: false,
            timestamp: 1734680000000,
            url: 'http://10.0.0.99:8080/job/team/job/api-service/13/'
          }
        })
      )
    }
    const crossRes = await fetchJenkins({
      settings: { ...baseJenkins, allowPrivateHttp: true },
      token: 'tok-private-synth',
      fetchImpl: crossOriginBuildFetch
    })
    assert.equal(crossRes.events.length, 1)
    assert.equal(crossRes.events[0].logSnippet, undefined)
  })

  test('configurable sources respect allowPrivateHttp consistently while Jira Cloud stays HTTPS-only', async () => {
    const gitlabPrivate: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'http://192.168.10.20/',
      gitlabProjects: 'group/api'
    }
    assert.equal(validateGitLabConfig(gitlabPrivate, true).ok, false)
    assert.equal(validateGitLabConfig({ ...gitlabPrivate, allowPrivateHttp: true }, true).ok, true)
    await assert.rejects(() => fetchGitLab({ settings: gitlabPrivate, token: 'gl-tok', fetchImpl: async () => makeResponse('[]') }), /HTTPS/i)
    const glRes = await fetchGitLab({
      settings: { ...gitlabPrivate, allowPrivateHttp: true },
      token: 'gl-tok',
      fetchImpl: async () => makeResponse('[]')
    })
    assert.deepEqual(glRes.events, [])

    const kerjanPrivate: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'http://172.16.5.4:8080/mcp'
    }
    assert.equal(validateKerjanConfig(kerjanPrivate, true).ok, false)
    assert.equal(validateKerjanConfig({ ...kerjanPrivate, allowPrivateHttp: true }, true).ok, true)
    await assert.rejects(() => fetchKerjanMcp({ settings: kerjanPrivate, token: 'kj-tok', fetchImpl: async () => makeResponse('{}') }), /HTTPS/i)

    // Cloud endpoints remain HTTPS-only even when both HTTP flags are enabled.
    const jiraHttp: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      allowLocalHttp: true,
      allowPrivateHttp: true,
      jiraEnabled: true,
      jiraUrl: 'http://site-name.atlassian.net',
      jiraEmail: 'reader@example.invalid',
      jiraProjects: 'SYN'
    }
    assert.equal(validateJiraConfig(jiraHttp, true).ok, false)
    await assert.rejects(() => fetchJira({ settings: jiraHttp, token: 'jira-tok', fetchImpl: async () => makeResponse('{}') }), /HTTPS/i)

    const jiraNonCloud: DeliverySettings = { ...jiraHttp, jiraUrl: 'https://10.0.0.5:8080' }
    assert.equal(validateJiraConfig(jiraNonCloud, true).ok, false)
    await assert.rejects(() => fetchJira({ settings: jiraNonCloud, token: 'jira-tok', fetchImpl: async () => makeResponse('{}') }), /atlassian\.net/i)
  })
})
