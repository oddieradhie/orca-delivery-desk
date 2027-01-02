import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import {
  GitLabProjectCache,
  discoverGitLabProjects,
  fetchGitLab,
  parseGitLabScope,
  testGitLabConnection,
  validateGitLabConfig
} from '../src/providers/gitlab'
import { safeFetchText } from '../src/providers/http'
import { buildJenkinsJobApiUrl, fetchJenkins, validateJenkinsConfig } from '../src/providers/jenkins'
import { GitHubRepoCache, fetchGitHub } from '../src/providers/github'
import { fetchJira, validateJiraConfig } from '../src/providers/jira'
import { KERJAN_MAX_RESPONSE_BYTES, KerjanAssigneeCache, fetchKerjanMcp, parseMcpResponseBody, validateKerjanConfig } from '../src/providers/kerjan'
import { fetchLinear } from '../src/providers/linear'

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
      if (req.method === 'tools/list') {
        return makeResponse(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [
                {
                  name: 'list_tickets',
                  inputSchema: { type: 'object', properties: { project: { type: 'string' } }, additionalProperties: false }
                },
                {
                  name: 'get_ticket',
                  inputSchema: { type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false }
                }
              ]
            }
          })
        )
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
      ['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call']
    )
    assert.equal(seen[0].params?.protocolVersion, '2025-03-26')
    assert.equal((seen[0].params?.clientInfo as { version?: string } | undefined)?.version, '0.3.10')
    assert.equal(seen[1].hasId, false)
    assert.equal(seen[3].headers.get('Mcp-Session-Id'), 'sess-1')
    assert.equal(seen[3].headers.get('MCP-Protocol-Version'), '2025-06-18')
    assert.equal(seen[4].headers.get('Mcp-Session-Id'), 'sess-1')
    assert.equal(seen[4].headers.get('MCP-Protocol-Version'), '2025-06-18')
    assert.equal((seen[3].params?.arguments as Record<string, unknown>).project, 'DEMO')
    assert.deepEqual(seen[4].params?.arguments, { key: 'DEMO-101' })

    assert.equal(result.tickets.length, 1)
    assert.equal(result.tickets[0].key, 'DEMO-101')
    assert.equal(result.events.length, 3)
    assert.ok(result.events.some((e) => e.id === 'kerjan:ticket:DEMO-101' && e.kind === 'ticket'))
    const comment = result.events.find((e) => e.kind === 'comment')
    assert.ok(comment)
    assert.ok(!comment.body.includes('supersecret123'))
    assert.ok(result.events.some((e) => e.kind === 'status' && e.subtitle.includes('In progress')))
    assert.match(result.notice ?? '', /not limited to you/i)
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
    const requestedConsoleUrls: string[] = []
    const crossOriginBuildFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.includes('10.0.0.99')) {
        throw new Error('should not fetch cross-origin consoleText')
      }
      if (u.endsWith('/consoleText')) {
        requestedConsoleUrls.push(u)
        return makeResponse('Step 1\nERROR build failed\n', { status: 200, headers: { 'Content-Type': 'text/plain' } })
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
    assert.deepEqual(requestedConsoleUrls, ['http://10.0.0.10:8080/job/team/job/api-service/13/consoleText'])
    assert.match(crossRes.events[0].logSnippet ?? '', /ERROR build failed/)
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

  test('GitLab scope parser supports blank membership, bare groups, group:parent/subgroup, explicit paths, and numeric IDs', () => {
    const blank = parseGitLabScope('')
    assert.equal(blank.ok, true)
    if (blank.ok) assert.deepEqual(blank.entries, [])

    const mixed = parseGitLabScope('my-team, group:parent/subgroup, org/app, org/sub/api, 42, MY-TEAM')
    assert.equal(mixed.ok, true)
    if (mixed.ok) {
      assert.deepEqual(mixed.entries, [
        { kind: 'group', ref: 'my-team' },
        { kind: 'group', ref: 'parent/subgroup' },
        { kind: 'project', ref: 'org/app' },
        { kind: 'project', ref: 'org/sub/api' },
        { kind: 'project', ref: '42' }
      ])
    }

    assert.equal(parseGitLabScope('group:').ok, false)
    assert.equal(parseGitLabScope('group:parent/..').ok, false)
    assert.equal(parseGitLabScope('../escape').ok, false)
    assert.equal(
      validateGitLabConfig({ ...DEFAULT_SETTINGS, gitlabUrl: 'https://gitlab.example.invalid', gitlabProjects: '' }, true).ok,
      true
    )
    assert.equal(
      validateGitLabConfig({ ...DEFAULT_SETTINGS, gitlabUrl: 'https://gitlab.example.invalid', gitlabProjects: 'group:' }, true).ok,
      false
    )
  })

  test('GitLab discovery uses membership=true for blank scope, expands groups safely, paginates, deduplicates, caches, and rotates', async () => {
    const urls: string[] = []
    const cache = new GitLabProjectCache(60_000)

    const fetchMembership: typeof fetch = async (url) => {
      const u = String(url)
      urls.push(u)
      if (u.includes('/api/v4/projects?')) {
        const parsed = new URL(u)
        const page = Number(parsed.searchParams.get('page'))
        if (page === 1) {
          return makeResponse(
            JSON.stringify([
              { id: 1, name: 'one', path_with_namespace: 'team/one' },
              { id: 2, name: 'two', path_with_namespace: 'team/two' }
            ]),
            { headers: { 'x-next-page': '2' } }
          )
        }
        return makeResponse(
          JSON.stringify([
            { id: 2, name: 'two-dup', path_with_namespace: 'team/two' },
            { id: 3, name: 'three', path_with_namespace: 'team/three' }
          ]),
          { headers: { 'x-next-page': '' } }
        )
      }
      if (u.includes('/merge_requests?')) {
        return makeResponse(JSON.stringify([]))
      }
      return makeResponse(JSON.stringify([]))
    }

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: ''
    }

    const disc1 = await discoverGitLabProjects({ settings, token: 'gl-tok-1', fetchImpl: fetchMembership, cache, now: 1_000 })
    assert.equal(disc1.ok, true)
    assert.equal(disc1.source, 'membership')
    assert.equal(disc1.fromCache, false)
    assert.equal(disc1.truncated, false)
    assert.deepEqual(disc1.projects.map((p) => p.pathWithNamespace), ['team/one', 'team/two', 'team/three'])
    assert.ok(urls[0].includes('/api/v4/projects?membership=true'))

    // Cached within TTL: no extra network call.
    const countBeforeCache = urls.length
    const discCached = await discoverGitLabProjects({ settings, token: 'gl-tok-1', fetchImpl: fetchMembership, cache, now: 10_000 })
    assert.equal(discCached.fromCache, true)
    assert.equal(urls.length, countBeforeCache)

    // Token change immediately invalidates cache.
    const discNewTok = await discoverGitLabProjects({ settings, token: 'gl-tok-2', fetchImpl: fetchMembership, cache, now: 10_000 })
    assert.equal(discNewTok.fromCache, false)
    assert.ok(urls.length > countBeforeCache)

    // Bounded rotation avoids starvation across cycles.
    const r1 = await fetchGitLab({ settings, token: 'gl-tok-2', fetchImpl: fetchMembership, cache, maxProjectsPerCycle: 2, now: 11_000 })
    assert.equal(r1.partial, true)
    assert.deepEqual(r1.polledRepos, ['team/one', 'team/two'])
    assert.deepEqual(r1.activeRepos, ['team/one', 'team/two', 'team/three'])
    assert.equal(r1.baselineComplete, false)
    assert.match(r1.notice ?? '', /2 of 3/)

    const r2 = await fetchGitLab({ settings, token: 'gl-tok-2', fetchImpl: fetchMembership, cache, maxProjectsPerCycle: 2, now: 12_000 })
    assert.equal(r2.partial, true)
    assert.deepEqual(r2.polledRepos, ['team/three', 'team/one'])
    assert.equal(r2.baselineComplete, true)

    // Same-origin different base-URL path invalidates GitLabProjectCache immediately.
    const pathCache = new GitLabProjectCache(60_000)
    pathCache.set('https://host.example.invalid/gitlab-a', 'gl-tok-path', '__membership__', {
      projects: [{ id: 1, pathWithNamespace: 'a/one', name: 'one' }],
      truncated: false,
      source: 'membership'
    })
    assert.ok(pathCache.get('https://host.example.invalid/gitlab-a', 'gl-tok-path', '__membership__'))
    assert.equal(pathCache.get('https://host.example.invalid/gitlab-b', 'gl-tok-path', '__membership__'), null)

    // Truncation is surfaced explicitly when page cap is hit.
    const truncFetch: typeof fetch = async () =>
      makeResponse(JSON.stringify([{ id: 10, name: 'p10', path_with_namespace: 'team/p10' }]), { headers: { 'x-next-page': '2' } })
    const discTrunc = await discoverGitLabProjects({
      settings,
      token: 'gl-tok-3',
      fetchImpl: truncFetch,
      cache,
      maxDiscoveryPages: 1
    })
    assert.equal(discTrunc.truncated, true)
    assert.match(discTrunc.message, /page limit/i)

    // Group and group:parent/subgroup expand with include_subgroups=true&with_shared=false.
    const groupUrls: string[] = []
    const groupFetch: typeof fetch = async (url) => {
      groupUrls.push(String(url))
      return makeResponse(JSON.stringify([{ id: 50, name: 'svc', path_with_namespace: 'parent/subgroup/svc' }]))
    }
    const groupDisc = await discoverGitLabProjects({
      settings: { ...settings, gitlabProjects: 'my-group, group:parent/subgroup, 42' },
      token: 'gl-tok-4',
      fetchImpl: groupFetch
    })
    assert.equal(groupDisc.ok, true)
    assert.ok(groupUrls.some((u) => u.includes('/api/v4/groups/my-group/projects?include_subgroups=true&with_shared=false')))
    assert.ok(groupUrls.some((u) => u.includes('/api/v4/groups/parent%2Fsubgroup/projects?include_subgroups=true&with_shared=false')))
    assert.ok(groupDisc.projects.some((p) => p.pathWithNamespace === '42'))

    // testGitLabConnection handles success and permission errors without leaking tokens.
    const okTest = await testGitLabConnection({
      settings,
      token: 'secret-gl-token-xyz',
      fetchImpl: async () => makeResponse(JSON.stringify({ username: 'ci-reader' }))
    })
    assert.equal(okTest.ok, true)
    assert.equal(okTest.username, 'ci-reader')
    assert.ok(!okTest.message.includes('secret-gl-token-xyz'))

    const err403 = await testGitLabConnection({
      settings,
      token: 'secret-gl-token-xyz',
      fetchImpl: async () => makeResponse('forbidden secret-gl-token-xyz', { status: 403 })
    })
    assert.equal(err403.ok, false)
    assert.equal(err403.code, 'forbidden')
    assert.match(err403.message, /read_api/)
    assert.ok(!err403.message.includes('secret-gl-token-xyz'))
  })

  test('Kerjan MCP handles valid 2.2 MB JSON and SSE responses with/without Content-Length without changing safeFetchText defaults', async () => {
    assert.equal(KERJAN_MAX_RESPONSE_BYTES, 4 * 1024 * 1024)

    // Verify default safeFetchText cap for other providers remains 2 MiB.
    await assert.rejects(
      () =>
        safeFetchText('https://gitlab.example.invalid/huge', {
          expectedOrigin: 'https://gitlab.example.invalid',
          fetchImpl: async () =>
            new Response('', { status: 200, headers: { 'Content-Length': String(2 * 1024 * 1024 + 1) } })
        }),
      /2097152 bytes/
    )

    const pad = 'x'.repeat(2_200_000)
    const makeListEnvelope = (id: unknown) =>
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          structuredContent: {
            tickets: [{ key: 'DEMO-201', title: 'Big ticket', status: 'Open', repo: 'reporting-service', description: pad }]
          }
        }
      })

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp'
    }

    for (const mode of ['json', 'sse'] as const) {
      for (const withLength of [false, true]) {
        const fetchImpl: typeof fetch = async (_url, init) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
          if (req.method === 'initialize') {
            return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
          }
          if (req.method === 'notifications/initialized') {
            return new Response('', { status: 202 })
          }
          if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
            const envelope = makeListEnvelope(req.id)
            const body = mode === 'sse' ? `event: message\ndata: ${envelope}\n\n` : envelope
            const headers: Record<string, string> = {
              'Content-Type': mode === 'sse' ? 'text/event-stream' : 'application/json'
            }
            if (withLength) headers['Content-Length'] = String(Buffer.byteLength(body, 'utf8'))
            return makeStreamResponse(body, { chunkSize: 32_768, headers })
          }
          return makeResponse(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              result: { structuredContent: { key: 'DEMO-201', title: 'Big ticket', status: 'Open', repo: 'reporting-service' } }
            })
          )
        }
        const res = await fetchKerjanMcp({ settings, token: 'kj-synth-big', fetchImpl })
        assert.equal(res.tickets.length, 1, `mode=${mode} withLength=${withLength}`)
        assert.equal(res.tickets[0].key, 'DEMO-201')
      }
    }
  })

  test('Kerjan MCP detects truncated/oversized and invalid JSON responses safely and only retries list_tickets with schema-advertised limit', async () => {
    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: 'DEMO'
    }
    const bigBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      result: { structuredContent: { tickets: [{ key: 'DEMO-1', title: 'Huge', description: 'y'.repeat(4_300_000) }] } }
    })

    // Oversized without Content-Length and no limit arg advertised in tools/list -> clear error, no Unterminated string, no guessed args.
    const seenArgs: Array<Record<string, unknown>> = []
    const oversizedFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { project: { type: 'string' } } } }] } }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        seenArgs.push(req.params.arguments ?? {})
        return makeStreamResponse(bigBody, { chunkSize: 65_536, headers: { 'Content-Type': 'application/json' } })
      }
      return makeResponse('{}')
    }
    const sizeErr = await fetchKerjanMcp({ settings, token: 'kj-secret-never-leak', fetchImpl: oversizedFetch }).catch((e: unknown) => e) as Error
    assert.ok(sizeErr instanceof Error)
    assert.match(sizeErr.message, /list_tickets/)
    assert.match(sizeErr.message, /truncated/i)
    assert.match(sizeErr.message, /Narrow the Kerjan project scope/i)
    assert.ok(!/Unterminated string/i.test(sizeErr.message))
    assert.ok(!sizeErr.message.includes('kj-secret-never-leak'))
    assert.ok(!sizeErr.message.includes('yyyyy'))
    assert.deepEqual(seenArgs, [{ project: 'DEMO' }])

    // Oversized with strict schema advertising neither project nor page_size: advises asking admin (not narrowing scope).
    const strictOversizedFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } }))
      }
      return makeStreamResponse(bigBody, { chunkSize: 65_536, headers: { 'Content-Type': 'application/json' } })
    }
    const strictSizeErr = await fetchKerjanMcp({ settings, token: 'kj-secret-never-leak', fetchImpl: strictOversizedFetch }).catch((e: unknown) => e) as Error
    assert.match(strictSizeErr.message, /does not advertise a project filter or page-size parameter/i)

    // Schema-advertised limit retries list_tickets with that exact parameter and succeeds.
    const retryArgs: Array<Record<string, unknown>> = []
    const retryFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [{
              name: 'list_tickets',
              inputSchema: {
                type: 'object',
                properties: {
                  project: { type: 'string' },
                  page_size: { type: 'integer', minimum: 1, maximum: 20 }
                }
              }
            }]
          }
        }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        const args = req.params.arguments ?? {}
        retryArgs.push(args)
        if (!('page_size' in args)) {
          return new Response('', { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(bigBody, 'utf8')) } })
        }
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { tickets: [{ key: 'DEMO-9', title: 'Small page', status: 'Open' }] } } }))
      }
      return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { key: 'DEMO-9', title: 'Small page', status: 'Open' } } }))
    }
    const retried = await fetchKerjanMcp({ settings, token: 'kj-synth', fetchImpl: retryFetch })
    assert.deepEqual(retryArgs, [{ project: 'DEMO' }, { project: 'DEMO', page_size: 20 }])
    assert.deepEqual(retried.tickets.map((t) => t.key), ['DEMO-9'])

    // Corrupt JSON fails cleanly without leaking response body or token.
    const corruptFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      return new Response('{"jsonrpc":"2.0","id":2,"result":"LEAK_CORRUPT_BODY_kj-secret-bad', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const badJsonErr = await fetchKerjanMcp({ settings, token: 'kj-secret-bad', fetchImpl: corruptFetch }).catch((e: unknown) => e) as Error
    assert.ok(badJsonErr instanceof Error)
    assert.match(badJsonErr.message, /list_tickets/)
    assert.match(badJsonErr.message, /invalid or incomplete JSON/i)
    assert.ok(!badJsonErr.message.includes('LEAK_CORRUPT_BODY'))
    assert.ok(!badJsonErr.message.includes('kj-secret-bad'))
  })

  test('Kerjan MCP strict schema without project filters locally, skips other ticket details, rejects corrupt content JSON and mismatched SSE IDs', async () => {
    const strictSettings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: 'DEMO'
    }
    const listCalls: Array<Record<string, unknown>> = []
    const getTicketCalls: Array<Record<string, unknown>> = []

    const strictFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              tools: [
                { name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
                { name: 'get_ticket', inputSchema: { type: 'object', properties: { ticket_key: { type: 'string' } }, additionalProperties: false } }
              ]
            }
          })
        )
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        const args = req.params.arguments ?? {}
        listCalls.push(args)
        if (Object.keys(args).length > 0) {
          throw new Error('unexpected additional properties')
        }
        return makeResponse(
          JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              structuredContent: {
                tickets: [
                  { key: 'DEMO-1', title: 'Match by prefix', status: 'Open' },
                  { key: 'DEMO2-9', title: 'Wrong prefix', status: 'Open' },
                  { key: 'MISC-4', title: 'Match by metadata', status: 'Open', project: 'DEMO' },
                  { key: 'OTHER-2', title: 'Other project', status: 'Open', project: 'OTHER' }
                ]
              }
            }
          })
        )
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        getTicketCalls.push(req.params.arguments ?? {})
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { key: req.params.arguments?.ticket_key, title: 'Detail', status: 'Open' } } }))
      }
      return makeResponse('{}')
    }

    const strictRes = await fetchKerjanMcp({ settings: strictSettings, token: 'kj-synth', fetchImpl: strictFetch })
    assert.deepEqual(listCalls, [{}])
    assert.deepEqual(strictRes.tickets.map((t) => t.key), ['MISC-4', 'DEMO-1'])
    assert.deepEqual(getTicketCalls, [{ ticket_key: 'MISC-4' }, { ticket_key: 'DEMO-1' }])
    assert.match(strictRes.notice ?? '', /filtered 2 of 4/i)

    // Unverifiable scope (no project metadata and no PREFIX-NUM keys) throws instead of silent 0 tickets.
    const unverifiableFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } }))
      }
      return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { tickets: [{ id: '991', title: 'No project' }] } } }))
    }
    await assert.rejects(() => fetchKerjanMcp({ settings: strictSettings, token: 'kj-synth', fetchImpl: unverifiableFetch }), /cannot be verified/i)

    // Nested truncated JSON inside result.content[0].text (100 chars and 2.2 MB) MUST fail instead of returning 0 tickets.
    for (const truncatedText of [
      '{"tickets":[{"key":"DEMO-1","title":"LEAK_NESTED_SECRET_'.padEnd(100, 'a'),
      '{"tickets":[{"key":"DEMO-1","title":"LEAK_NESTED_SECRET_' + 'b'.repeat(2_200_000)
    ]) {
      const nestedBadFetch: typeof fetch = async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
        if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') {
          return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } }))
        }
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: truncatedText }] } }))
      }
      const err = await fetchKerjanMcp({ settings: strictSettings, token: 'kj-secret-nested', fetchImpl: nestedBadFetch }).catch((e: unknown) => e) as Error
      assert.ok(err instanceof Error)
      assert.match(err.message, /invalid or incomplete JSON inside tool content/i)
      assert.ok(!err.message.includes('LEAK_NESTED_SECRET'))
      assert.ok(!err.message.includes('kj-secret-nested'))
    }

    // SSE with corrupt target ID frame must NOT fall back to another request ID's message.
    const sseOtherId = [
      'event: message',
      'data: {"jsonrpc":"2.0","id":99,"result":{"ok":true}}',
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":42,"result":{"broken',
      ''
    ].join('\n')
    assert.throws(() => parseMcpResponseBody(sseOtherId, 'text/event-stream', 42), /invalid or incomplete JSON/i)
    assert.throws(() => parseMcpResponseBody('data: {"jsonrpc":"2.0","id":99,"result":{}}\n\n', 'text/event-stream', 42), /expected request ID/i)
  })

  test('Kerjan MCP honors get_ticket schema with empty scope and skips get_ticket when additionalProperties=false has no properties', async () => {
    const noScopeSettings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: ''
    }

    // Case 1: get_ticket schema has NO properties and additionalProperties=false -> never call get_ticket.
    let noPropGetCalls = 0
    const noPropFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [
              { name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
              { name: 'get_ticket', inputSchema: { type: 'object', additionalProperties: false } }
            ]
          }
        }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        noPropGetCalls += 1
        throw new Error('get_ticket must not be called when schema has no properties and additionalProperties=false')
      }
      return makeResponse(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { structuredContent: { tickets: [{ key: 'DEMO-7', title: 'Summary only', status: 'Open', repo: 'svc' }] } }
      }))
    }
    const noPropRes = await fetchKerjanMcp({ settings: noScopeSettings, token: 'kj-synth', fetchImpl: noPropFetch })
    assert.equal(noPropGetCalls, 0)
    assert.deepEqual(noPropRes.tickets.map((t) => t.key), ['DEMO-7'])

    // Case 2: empty project scope + non-empty list loads tools/list ONCE and uses ticket_key including comments & status_history.
    let toolsListCount = 0
    const ticketKeyCalls: Array<Record<string, unknown>> = []
    const emptyScopeFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        toolsListCount += 1
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [
              { name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
              { name: 'get_ticket', inputSchema: { type: 'object', properties: { ticket_key: { type: 'string' } }, additionalProperties: false } }
            ]
          }
        }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { structuredContent: { tickets: [{ key: 'DEMO-8', title: 'Detail via ticket_key', status: 'Open', repo: 'svc' }] } }
        }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        ticketKeyCalls.push(req.params.arguments ?? {})
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            structuredContent: {
              key: 'DEMO-8',
              title: 'Detail via ticket_key',
              status: 'In progress',
              comments: [{ id: 'c-8', author: 'Sarah', body: 'Checked comment', created_at: '2026-12-20T09:00:00Z' }],
              status_history: [{ id: 'h-8', from: 'Open', to: 'In progress', actor: 'Adam', changed_at: '2026-12-20T08:00:00Z' }]
            }
          }
        }))
      }
      return makeResponse('{}')
    }
    const emptyScopeRes = await fetchKerjanMcp({ settings: noScopeSettings, token: 'kj-synth', fetchImpl: emptyScopeFetch })
    assert.equal(toolsListCount, 1)
    assert.deepEqual(ticketKeyCalls, [{ ticket_key: 'DEMO-8' }])
    assert.equal(emptyScopeRes.events.some((e) => e.kind === 'comment' && e.body === 'Checked comment'), true)
    assert.equal(emptyScopeRes.events.some((e) => e.kind === 'status' && e.subtitle === 'Open → In progress'), true)

    // Case 3: tools/list unsupported -> compatible fallback using { key }.
    const fallbackCalls: Array<Record<string, unknown>> = []
    const fallbackFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } }))
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { structuredContent: { tickets: [{ key: 'DEMO-9', title: 'Fallback key', status: 'Open' }] } }
        }))
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        fallbackCalls.push(req.params.arguments ?? {})
        return makeResponse(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { structuredContent: { key: 'DEMO-9', title: 'Fallback key', status: 'Open', comments: [{ id: 'c-9', author: 'Ben', body: 'Fallback comment' }] } }
        }))
      }
      return makeResponse('{}')
    }
    const fallbackRes = await fetchKerjanMcp({ settings: noScopeSettings, token: 'kj-synth', fetchImpl: fallbackFetch })
    assert.deepEqual(fallbackCalls, [{ key: 'DEMO-9' }])
    assert.equal(fallbackRes.events.some((e) => e.kind === 'comment' && e.body === 'Fallback comment'), true)
  })

  test('GitLab isolates 403/404 per project or group, rejects all-404 with clear text, and keeps 401/429 fatal', async () => {
    const baseSettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'good/app, team/backend'
    }
    const mrResponse = (iid: number) =>
      new Response(JSON.stringify([{ id: iid, iid, title: `MR ${iid}`, state: 'opened', target_branch: 'main', sha: '1112223', author: { name: 'Ben' } }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })

    // 1. One project 404 + one healthy project -> succeeds with healthy MR and clear notice.
    const mixedFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.includes('team%2Fbackend')) {
        return new Response('{"message":"404 Project Not Found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })
      }
      if (u.includes('/approvals')) return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (u.includes('/notes')) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
      return mrResponse(10)
    }
    const mixed = await fetchGitLab({ settings: baseSettings, token: 'gl-synth-mixed', fetchImpl: mixedFetch })
    assert.equal(mixed.events.some((e) => e.repo === 'good/app' && e.mrIid === 10), true)
    assert.deepEqual(mixed.completedScopes, ['gitlab:good/app:mr'])
    assert.deepEqual(mixed.failedFeatures, [{ repo: 'team/backend', kinds: ['mr', 'note'] }])
    assert.match(mixed.notice ?? '', /No GitLab project or group "team\/backend" was found/)
    assert.equal((mixed.notice ?? '').includes('404 Project Not Found'), false)

    // 2. Group 404 alongside healthy project -> discover and fetch both keep healthy project + group notice.
    const groupFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.includes('/groups/missing-group/projects')) {
        return new Response('{"message":"404 Group Not Found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })
      }
      if (u.includes('/approvals')) return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (u.includes('/notes')) return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
      return mrResponse(11)
    }
    const groupSettings = { ...baseSettings, gitlabProjects: 'good/app, group:missing-group' }
    const disc = await discoverGitLabProjects({ settings: groupSettings, token: 'gl-synth-grp', fetchImpl: groupFetch })
    assert.equal(disc.ok, true)
    assert.deepEqual(disc.projects.map((p) => p.pathWithNamespace), ['good/app'])
    assert.match(disc.message, /GitLab group "missing-group" was not found/)

    const groupOnlyDisc = await discoverGitLabProjects({
      settings: { ...baseSettings, gitlabProjects: 'group:missing-group' },
      token: 'gl-synth-grp',
      fetchImpl: groupFetch
    })
    assert.equal(groupOnlyDisc.ok, false)
    assert.match(groupOnlyDisc.message, /GitLab group "missing-group" was not found/)
    assert.equal(groupOnlyDisc.message.includes('404 Group Not Found'), false)

    // 3. All projects 404 -> throws clean English message (not raw JSON).
    await assert.rejects(
      () =>
        fetchGitLab({
          settings: { ...baseSettings, gitlabProjects: 'team/backend' },
          token: 'gl-synth-404',
          fetchImpl: async () => new Response('{"message":"404 Project Not Found"}', { status: 404 })
        }),
      (err: unknown) =>
        err instanceof Error &&
        /No GitLab project or group "team\/backend" was found/.test(err.message) &&
        !err.message.includes('{"message"')
    )

    // 4. 401 and 429 still fail the entire provider immediately.
    for (const fatalStatus of [401, 429]) {
      await assert.rejects(
        () =>
          fetchGitLab({
            settings: baseSettings,
            token: 'gl-synth-fatal',
            fetchImpl: async (url) =>
              String(url).includes('team%2Fbackend')
                ? new Response('fatal', { status: fatalStatus })
                : mrResponse(12)
          }),
        (err: unknown) => err instanceof Error && new RegExp(`HTTP ${fatalStatus}`).test(err.message)
      )
    }

    // 5. testGitLabConnection returns clear 404 message (not raw JSON).
    const test404 = await testGitLabConnection({
      settings: baseSettings,
      token: 'gl-synth-404',
      fetchImpl: async () => new Response('{"message":"404 Not Found"}', { status: 404 })
    })
    assert.equal(test404.ok, false)
    assert.match(test404.message, /HTTP 404.*project or group path/)
    assert.equal(test404.message.includes('group:'), false)
    assert.equal(test404.message.includes('{"message"'), false)
  })

  test('GitLab unprefixed path tries project first and falls back to group only on 404 with caching and shared baseline key', async () => {
    const baseSettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'parent/subgroup'
    }
    const mrRow = (iid: number) =>
      new Response(JSON.stringify([{ id: iid, iid, title: `MR ${iid}`, state: 'opened', target_branch: 'main', sha: 'abc1234', author: { name: 'Ben' } }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    const grpProjects = (items: Array<{ id: number; path: string }>) =>
      new Response(JSON.stringify(items.map((x) => ({ id: x.id, path_with_namespace: x.path, name: x.path }))), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })

    // 1. Valid project path -> NO group lookup.
    const projCalls: string[] = []
    const projRes = await fetchGitLab({
      settings: { ...baseSettings, gitlabProjects: 'team/service' },
      token: 'gl-tok-1',
      fetchImpl: async (url) => {
        const u = String(url)
        projCalls.push(u)
        if (u.includes('/approvals')) return new Response('{}', { status: 200 })
        if (u.includes('/notes')) return new Response('[]', { status: 200 })
        return mrRow(1)
      }
    })
    assert.equal(projRes.events.some((e) => e.repo === 'team/service'), true)
    assert.equal(projCalls.some((u) => u.includes('/groups/')), false)

    // 2. Unprefixed nested group path -> project 404 falls back to group; second poll uses cache (no repeat 404)!
    const cache = new GitLabProjectCache()
    const calls: string[] = []
    const nestedFetch: typeof fetch = async (url) => {
      const u = String(url)
      calls.push(u)
      if (u.endsWith('/projects/parent%2Fsubgroup')) {
        return new Response('{"message":"404 Project Not Found"}', { status: 404 })
      }
      if (u.includes('/groups/parent%2Fsubgroup/projects')) {
        return grpProjects([{ id: 101, path: 'parent/subgroup/api' }, { id: 102, path: 'parent/subgroup/web' }])
      }
      if (u.includes('/approvals')) return new Response('{}', { status: 200 })
      if (u.includes('/notes')) return new Response('[]', { status: 200 })
      return mrRow(2)
    }
    const r1 = await fetchGitLab({ settings: baseSettings, token: 'gl-tok-grp', cache, fetchImpl: nestedFetch })
    assert.deepEqual([...(r1.activeRepos ?? [])].sort(), ['parent/subgroup/api', 'parent/subgroup/web'])
    assert.deepEqual([...(r1.completedScopes ?? [])].sort(), ['gitlab:parent/subgroup/api:mr', 'gitlab:parent/subgroup/web:mr'])
    assert.equal(r1.baselineComplete, true)
    assert.equal(calls.filter((u) => u.endsWith('/projects/parent%2Fsubgroup')).length, 1)

    // Second poll: MUST use cache and NOT repeat failing project lookup!
    calls.length = 0
    await fetchGitLab({ settings: baseSettings, token: 'gl-tok-grp', cache, fetchImpl: nestedFetch })
    assert.equal(calls.some((u) => u.endsWith('/projects/parent%2Fsubgroup')), false, 'second poll must use cached group resolution')

    // Explicit group:parent/subgroup shares the EXACT same baseline state!
    assert.equal(cache.isBaselineComplete('https://gitlab.example.invalid', 'gl-tok-grp', 'group:parent/subgroup', r1.activeRepos ?? []), true)

    // Token change clears cache -> retries project lookup.
    calls.length = 0
    await fetchGitLab({ settings: baseSettings, token: 'gl-tok-grp-NEW', cache, fetchImpl: nestedFetch })
    assert.equal(calls.some((u) => u.endsWith('/projects/parent%2Fsubgroup')), true, 'token change must clear resolution cache')

    // Cached group returning 404 later re-resolves as project in discoverGitLabProjects!
    const reResolveCache = new GitLabProjectCache()
    reResolveCache.setResolvedEntryType('https://gitlab.example.invalid', 'gl-tok-re', 'parent/nowproj', 'group')
    const reDisc = await discoverGitLabProjects({
      settings: { ...baseSettings, gitlabProjects: 'parent/nowproj' },
      token: 'gl-tok-re',
      cache: reResolveCache,
      fetchImpl: async (url) => {
        const u = String(url)
        if (u.includes('/groups/parent%2Fnowproj/projects')) return new Response('not found', { status: 404 })
        if (u.includes('/projects/parent%2Fnowproj')) {
          return new Response(JSON.stringify({ id: 55, path_with_namespace: 'parent/nowproj', name: 'nowproj' }), { status: 200 })
        }
        return new Response('[]', { status: 200 })
      }
    })
    assert.equal(reDisc.ok, true)
    assert.deepEqual(reDisc.projects.map((p) => p.pathWithNamespace), ['parent/nowproj'])
    assert.equal(reResolveCache.getResolvedEntryType('https://gitlab.example.invalid', 'gl-tok-re', 'parent/nowproj'), 'project')

    // 3. Mixed list with one missing entry (both project & group 404) isolates it with clear notice.
    const mixedMissing = await fetchGitLab({
      settings: { ...baseSettings, gitlabProjects: 'good/app, missing/path' },
      token: 'gl-tok-mix',
      fetchImpl: async (url) => {
        const u = String(url)
        if (u.includes('missing%2Fpath')) return new Response('not found', { status: 404 })
        if (u.includes('/approvals')) return new Response('{}', { status: 200 })
        if (u.includes('/notes')) return new Response('[]', { status: 200 })
        return mrRow(3)
      }
    })
    assert.equal(mixedMissing.events.some((e) => e.repo === 'good/app'), true)
    assert.match(mixedMissing.notice ?? '', /No GitLab project or group "missing\/path" was found or the token cannot access it\./)

    // 4. Numeric ID 404, 403, and 500 -> NO group lookup!
    for (const tc of [
      { label: 'numeric 404', scope: '42', status: 404, expectReject: true },
      { label: 'path 403', scope: 'team/secret', status: 403, expectReject: true },
      { label: 'path 500', scope: 'team/broken', status: 500, expectReject: true }
    ]) {
      const seen: string[] = []
      await assert.rejects(
        () =>
          fetchGitLab({
            settings: { ...baseSettings, gitlabProjects: tc.scope },
            token: 'gl-tok-no-fallback',
            fetchImpl: async (url) => {
              seen.push(String(url))
              return new Response('err', { status: tc.status })
            }
          }),
        `${tc.label} should reject`
      )
      assert.equal(seen.some((u) => u.includes('/groups/')), false, `${tc.label} must NOT call /groups/`)
    }
  })

  test('implicit 12-project group rotates identically to group:, preserves multiple implicit groups in key, and omits group: hint on numeric ID and 403', async () => {
    const baseSettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'parent/big-grp'
    }
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1,
      path_with_namespace: `parent/big-grp/p${i}`,
      name: `p${i}`
    }))
    const makeFetch = (): typeof fetch => async (url) => {
      const u = String(url)
      if (u.endsWith('/projects/parent%2Fbig-grp')) return new Response('not found', { status: 404 })
      if (u.includes('/groups/parent%2Fbig-grp/projects')) return new Response(JSON.stringify(twelve), { status: 200 })
      if (u.includes('/approvals')) return new Response('{}', { status: 200 })
      if (u.includes('/notes')) return new Response('[]', { status: 200 })
      return new Response('[]', { status: 200 })
    }

    const runThree = async (scope: string) => {
      const c = new GitLabProjectCache()
      const seq: string[][] = []
      const notices: Array<string | null | undefined> = []
      for (let i = 0; i < 3; i += 1) {
        const res = await fetchGitLab({
          settings: { ...baseSettings, gitlabProjects: scope },
          token: 'gl-rot-tok',
          cache: c,
          maxProjectsPerCycle: 10,
          fetchImpl: makeFetch()
        })
        seq.push(res.polledRepos ?? [])
        notices.push(res.notice)
      }
      return { seq, notices }
    }

    const implicit = await runThree('parent/big-grp')
    const explicit = await runThree('group:parent/big-grp')
    assert.deepEqual(implicit.seq, explicit.seq, 'implicit and explicit group forms must rotate identically across 3 polls')
    assert.deepEqual(implicit.seq[1].slice(0, 2), ['parent/big-grp/p10', 'parent/big-grp/p11'])
    assert.match(implicit.notices[0] ?? '', /Polling 10 of 12 GitLab projects per cycle/)

    // Item 4: Two implicit groups (alpha/grp, beta/grp) both resolve to group: in effective key.
    const multiCache = new GitLabProjectCache()
    const multiFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.endsWith('/projects/alpha%2Fgrp') || u.endsWith('/projects/beta%2Fgrp')) return new Response('not found', { status: 404 })
      if (u.includes('/groups/alpha%2Fgrp/projects')) return new Response(JSON.stringify([{ id: 1, path_with_namespace: 'alpha/grp/a1', name: 'a1' }]), { status: 200 })
      if (u.includes('/groups/beta%2Fgrp/projects')) return new Response(JSON.stringify([{ id: 2, path_with_namespace: 'beta/grp/b1', name: 'b1' }]), { status: 200 })
      if (u.includes('/approvals')) return new Response('{}', { status: 200 })
      if (u.includes('/notes')) return new Response('[]', { status: 200 })
      return new Response('[]', { status: 200 })
    }
    const multiRes = await fetchGitLab({
      settings: { ...baseSettings, gitlabProjects: 'alpha/grp, beta/grp' },
      token: 'gl-multi-tok',
      cache: multiCache,
      fetchImpl: multiFetch
    })
    assert.equal(multiRes.baselineComplete, true)
    assert.equal(
      multiCache.isBaselineComplete('https://gitlab.example.invalid', 'gl-multi-tok', 'group:alpha/grp,group:beta/grp', ['alpha/grp/a1', 'beta/grp/b1']),
      true,
      'both implicit groups must use group: in the shared effective key'
    )

    // Item 6: Numeric ID 404 and path 403 must NOT suggest group:<ref>.
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: '42' },
        token: 'gl-num-404',
        fetchImpl: async () => new Response('not found', { status: 404 })
      }),
      (err: unknown) =>
        err instanceof Error &&
        /project ID "42"/i.test(err.message) &&
        !/group:/i.test(err.message)
    )
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: 'team/private' },
        token: 'gl-path-403',
        fetchImpl: async () => new Response('forbidden', { status: 403 })
      }),
      (err: unknown) =>
        err instanceof Error &&
        /access denied/i.test(err.message) &&
        !/group:/i.test(err.message)
    )
    const err404 = await testGitLabConnection({
      settings: baseSettings,
      token: 'gl-test-404',
      fetchImpl: async () => new Response('not found', { status: 404 })
    })
    assert.equal(err404.ok, false)
    assert.equal(/group:/i.test(err404.message), false)
  })

  test('per-entry cache avoids repeating healthy lookups when a sibling fails, preserves Team/App casing, and formats group 403/401 messages', async () => {
    const baseSettings = {
      ...DEFAULT_SETTINGS,
      gitlabEnabled: true,
      gitlabUrl: 'https://gitlab.example.invalid',
      gitlabProjects: 'good/app, bad/missing'
    }
    const cache = new GitLabProjectCache()
    const hits: string[] = []
    let badMissing = true
    const mixedFetch: typeof fetch = async (url) => {
      const u = String(url)
      hits.push(u)
      if (u.endsWith('/projects/good%2Fapp')) {
        return new Response(JSON.stringify({ id: 1, path_with_namespace: 'good/app', name: 'app' }), { status: 200 })
      }
      if (u.includes('bad%2Fmissing')) {
        if (badMissing) return new Response('not found', { status: 404 })
        if (u.endsWith('/projects/bad%2Fmissing')) {
          return new Response(JSON.stringify({ id: 2, path_with_namespace: 'bad/missing', name: 'missing' }), { status: 200 })
        }
      }
      if (u.includes('/approvals')) return new Response('{}', { status: 200 })
      if (u.includes('/notes')) return new Response('[]', { status: 200 })
      return new Response('[]', { status: 200 })
    }

    await fetchGitLab({ settings: baseSettings, token: 'gl-per-entry', cache, fetchImpl: mixedFetch })
    assert.equal(hits.filter((u) => u.endsWith('/projects/good%2Fapp')).length, 1)

    // Second poll while bad/missing still 404: good/app MUST hit per-entry cache (0 project lookups), bad/missing retried!
    hits.length = 0
    await fetchGitLab({ settings: baseSettings, token: 'gl-per-entry', cache, fetchImpl: mixedFetch })
    assert.equal(hits.filter((u) => u.endsWith('/projects/good%2Fapp')).length, 0, 'healthy entry must stay cached when sibling fails')
    assert.equal(hits.filter((u) => u.endsWith('/projects/bad%2Fmissing')).length, 1, 'failed entry must be retried each poll')

    // Third poll after recovery: bad/missing succeeds and notice clears!
    badMissing = false
    const rec = await fetchGitLab({ settings: baseSettings, token: 'gl-per-entry', cache, fetchImpl: mixedFetch })
    assert.equal(rec.notice, null)

    // Item 4: Saved casing Team/App preserved when API returns lowercase team/app.
    const caseRes = await fetchGitLab({
      settings: { ...baseSettings, gitlabProjects: 'Team/App' },
      token: 'gl-case-tok',
      fetchImpl: async (url) => {
        const u = String(url)
        if (u.endsWith('/projects/Team%2FApp')) {
          return new Response(JSON.stringify({ id: 7, path_with_namespace: 'team/app', name: 'App' }), { status: 200 })
        }
        if (u.includes('/approvals')) return new Response('{}', { status: 200 })
        if (u.includes('/notes')) return new Response('[]', { status: 200 })
        return new Response(JSON.stringify([{ id: 1, iid: 1, title: 'Old MR', state: 'opened', target_branch: 'main', sha: 'aaa', author: { name: 'Ben' } }]), { status: 200 })
      }
    })
    assert.equal(caseRes.events[0]?.repo, 'Team/App')
    assert.equal(caseRes.events[0]?.id.startsWith('gitlab:mr:Team/App:'), true)
    assert.deepEqual(caseRes.completedScopes, ['gitlab:team/app:mr'])

    // Item 5: Group 403 says access denied (never "not found" or group: hint).
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: 'group:private-grp' },
        token: 'gl-grp-403',
        fetchImpl: async () => new Response('forbidden', { status: 403 })
      }),
      (err: unknown) => err instanceof Error && /Access denied to GitLab group "private-grp" \(HTTP 403\)/.test(err.message)
    )
    // Any 401 says token rejected.
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: 'group:private-grp' },
        token: 'gl-grp-401',
        fetchImpl: async () => new Response('unauthorized', { status: 401 })
      }),
      (err: unknown) => err instanceof Error && /rejected the token \(HTTP 401\)/.test(err.message)
    )

    // Blank-scope 401 uses rejected-token message (not raw body) and keeps code "unauthorized" in Discover.
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: '' },
        token: 'gl-blank-401',
        fetchImpl: async () => new Response('{"message":"401 Unauthorized RAW_BODY"}', { status: 401 })
      }),
      (err: unknown) =>
        err instanceof Error &&
        /GitLab rejected the token \(HTTP 401\)/.test(err.message) &&
        !err.message.includes('RAW_BODY')
    )
    const disc401 = await discoverGitLabProjects({
      settings: { ...baseSettings, gitlabProjects: '' },
      token: 'gl-blank-401',
      fetchImpl: async () => new Response('{"message":"401 Unauthorized RAW_BODY"}', { status: 401 })
    })
    assert.equal(disc401.ok, false)
    assert.equal(disc401.code, 'unauthorized')
    assert.match(disc401.message, /GitLab rejected the token \(HTTP 401\)/)
    assert.equal(disc401.message.includes('RAW_BODY'), false)

    // Explicit group 401 in Discover keeps code "unauthorized".
    const grpDisc401 = await discoverGitLabProjects({
      settings: { ...baseSettings, gitlabProjects: 'group:private-grp' },
      token: 'gl-grp-401',
      fetchImpl: async () => new Response('{"message":"401 Unauthorized GRP_RAW"}', { status: 401 })
    })
    assert.equal(grpDisc401.ok, false)
    assert.equal(grpDisc401.code, 'unauthorized')
    assert.match(grpDisc401.message, /rejected the token \(HTTP 401\)/)
    assert.equal(grpDisc401.message.includes('GRP_RAW'), false)

    // Group 401 inside fetchGitLab MR fallback uses rejected-token message (not raw body).
    const fallbackCache = new GitLabProjectCache()
    fallbackCache.setScopeEntry('https://gitlab.example.invalid', 'gl-fb-401', 'project:parent/fb', {
      projects: [{ id: -1, pathWithNamespace: 'parent/fb', name: 'parent/fb' }],
      truncated: false,
      effectiveKind: 'project'
    })
    await assert.rejects(
      () => fetchGitLab({
        settings: { ...baseSettings, gitlabProjects: 'parent/fb' },
        token: 'gl-fb-401',
        cache: fallbackCache,
        fetchImpl: async (url) => {
          if (String(url).includes('/merge_requests')) return new Response('not found', { status: 404 })
          return new Response('{"message":"401 Unauthorized FB_RAW"}', { status: 401 })
        }
      }),
      (err: unknown) =>
        err instanceof Error &&
        /rejected the token \(HTTP 401\)/.test(err.message) &&
        !err.message.includes('FB_RAW')
    )
  })

  test('Kerjan MCP uses whoami + assignee_id when advertised, caches id by URL+token, handles fallbacks/401, drops canceled, sorts, and caps at 20', async () => {
    const baseSettings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: ''
    }

    const makeRpc = (id: unknown, result: unknown) =>
      makeResponse(JSON.stringify({ jsonrpc: '2.0', id, result }))

    const fullTools = [
      { name: 'whoami', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      {
        name: 'list_tickets',
        inputSchema: {
          type: 'object',
          properties: { assignee_id: { type: 'integer' } },
          additionalProperties: false
        }
      },
      { name: 'get_ticket', inputSchema: { type: 'object', additionalProperties: false } }
    ]

    // 1. Calls whoami with no args, passes numeric assignee_id, caches in memory bound to URL + token.
    const cache = new KerjanAssigneeCache()
    let whoamiCalls = 0
    const seenListArgs: Array<Record<string, unknown>> = []
    const whoamiResponses = [
      { id: 42, name: 'Synthetic Alice', email: 'alice-private@example.invalid' },
      { id: 42, name: 'Synthetic Alice', email: 'alice-private@example.invalid' },
      { id: 77, name: 'Synthetic Bob', email: 'bob-private@example.invalid' }
    ]
    const cachedFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id?: unknown
        method?: string
        params?: { name?: string; arguments?: Record<string, unknown> }
      }
      if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') return makeRpc(req.id, { tools: fullTools })
      if (req.method === 'tools/call' && req.params?.name === 'whoami') {
        assert.deepEqual(req.params.arguments, {})
        const payload = whoamiResponses[whoamiCalls++] ?? { id: 99 }
        return makeRpc(req.id, { structuredContent: payload })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        seenListArgs.push(req.params.arguments ?? {})
        return makeRpc(req.id, {
          structuredContent: {
            tickets: [{ id: 10, key: 'DEMO-10', title: 'Mine', status: 'in_progress' }]
          }
        })
      }
      return makeRpc(req.id, {})
    }

    const r1 = await fetchKerjanMcp({ settings: baseSettings, token: 'kj-tok-a', assigneeCache: cache, fetchImpl: cachedFetch })
    assert.equal(r1.notice, null)
    assert.deepEqual(r1.completedScopes, ['kerjan:v030:real-shapes', 'kerjan:assignee:42'])
    assert.equal(whoamiCalls, 1)
    assert.ok(!JSON.stringify(r1).includes('alice-private'))
    assert.ok(!JSON.stringify(r1).includes('Synthetic Alice'))

    // Same URL & token -> cache hit (no extra whoami).
    await fetchKerjanMcp({ settings: baseSettings, token: 'kj-tok-a', assigneeCache: cache, fetchImpl: cachedFetch })
    assert.equal(whoamiCalls, 1)

    // Different URL -> cache cleared & whoami re-called.
    await fetchKerjanMcp({
      settings: { ...baseSettings, kerjanUrl: 'https://kerjan-two.example.invalid/mcp' },
      token: 'kj-tok-a',
      assigneeCache: cache,
      fetchImpl: cachedFetch
    })
    assert.equal(whoamiCalls, 2)

    // Different token -> cache cleared & whoami re-called.
    const r3 = await fetchKerjanMcp({
      settings: { ...baseSettings, kerjanUrl: 'https://kerjan-two.example.invalid/mcp' },
      token: 'kj-tok-b',
      assigneeCache: cache,
      fetchImpl: cachedFetch
    })
    assert.equal(whoamiCalls, 3)
    assert.deepEqual(r3.completedScopes, ['kerjan:v030:real-shapes', 'kerjan:assignee:77'])
    assert.deepEqual(seenListArgs, [{ assignee_id: 42 }, { assignee_id: 42 }, { assignee_id: 42 }, { assignee_id: 77 }])

    // 2. Partial advertisement (only whoami OR only assignee_id) -> never calls whoami, unfiltered with notice.
    for (const tools of [
      [{ name: 'whoami', inputSchema: { type: 'object', properties: {} } }, { name: 'list_tickets', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
      [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { assignee_id: { type: 'integer' } }, additionalProperties: false } }]
    ]) {
      let calledWhoami = false
      const partialArgs: Array<Record<string, unknown>> = []
      const res = await fetchKerjanMcp({
        settings: baseSettings,
        token: 'kj-tok-partial',
        fetchImpl: async (_url, init) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
          if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
          if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
          if (req.method === 'tools/list') return makeRpc(req.id, { tools })
          if (req.method === 'tools/call' && req.params?.name === 'whoami') {
            calledWhoami = true
            return makeRpc(req.id, { structuredContent: { id: 1 } })
          }
          if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
            partialArgs.push(req.params.arguments ?? {})
            return makeRpc(req.id, { structuredContent: { tickets: [{ id: 1, key: 'DEMO-1', title: 'Workspace', status: 'todo' }] } })
          }
          return makeRpc(req.id, {})
        }
      })
      assert.equal(calledWhoami, false)
      assert.deepEqual(partialArgs, [{}])
      assert.equal(res.tickets.length, 1)
      assert.deepEqual(res.completedScopes, ['kerjan:v030:real-shapes', 'kerjan:detail:DEMO-1'])
      assert.match(res.notice ?? '', /not limited to you/i)
    }

    // 3. whoami non-401 failure (500 / RPC error / missing id) when advertised MUST throw (backoff + preserve previous tickets).
    for (const mode of ['http500', 'rpcErr', 'badId'] as const) {
      await assert.rejects(
        () =>
          fetchKerjanMcp({
            settings: baseSettings,
            token: 'kj-tok-fail',
            fetchImpl: async (_url, init) => {
              const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
              if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
              if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
              if (req.method === 'tools/list') return makeRpc(req.id, { tools: fullTools })
              if (req.method === 'tools/call' && req.params?.name === 'whoami') {
                if (mode === 'http500') return new Response('boom', { status: 500 })
                if (mode === 'rpcErr') return makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'unavailable' } }))
                return makeRpc(req.id, { structuredContent: { name: 'No numeric id' } })
              }
              if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
                throw new Error('list_tickets must not be called when advertised whoami fails')
              }
              return makeRpc(req.id, {})
            }
          }),
        /whoami/i,
        `mode=${mode}`
      )
    }

    // 4. whoami HTTP 401 and tools/list HTTP 401 stay authentication errors.
    for (const failOn of ['whoami', 'tools/list'] as const) {
      await assert.rejects(
        () =>
          fetchKerjanMcp({
            settings: baseSettings,
            token: 'kj-tok-401',
            fetchImpl: async (_url, init) => {
              const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
              if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
              if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
              if (req.method === 'tools/list') {
                if (failOn === 'tools/list') return new Response('unauthorized', { status: 401 })
                return makeRpc(req.id, { tools: fullTools })
              }
              if (req.method === 'tools/call' && req.params?.name === 'whoami') {
                return new Response('unauthorized', { status: 401 })
              }
              return makeRpc(req.id, { structuredContent: { tickets: [] } })
            }
          }),
        /HTTP 401|unauthorized|rejected/i
      )
    }

    // 5. Drops canceled_at, sorts in_progress -> todo -> other open -> done, newest updated_at first, fallback highest numeric id, caps at 20.
    const unsortedTickets = [
      { id: 1, key: 'DEMO-1', title: 'Old done', status: 'done', updated_at: '2026-12-01T00:00:00Z' },
      { id: 2, key: 'DEMO-2', title: 'Canceled WIP', status: 'in_progress', updated_at: '2026-12-30T00:00:00Z', canceled_at: '2026-12-30T01:00:00Z' },
      { id: 3, key: 'DEMO-3', title: 'Open review older', status: 'in_review', updated_at: '2026-12-10T00:00:00Z' },
      { id: 4, key: 'DEMO-4', title: 'Open review newer', status: 'in_review', updated_at: '2026-12-20T00:00:00Z' },
      { id: 5, key: 'DEMO-5', title: 'Todo undated low', status: 'todo' },
      { id: 9, key: 'DEMO-9', title: 'Todo undated high', status: 'todo' },
      { id: 6, key: 'DEMO-6', title: 'Todo dated', status: 'todo', updated_at: '2026-12-15T00:00:00Z' },
      { id: 7, key: 'DEMO-7', title: 'WIP older', status: 'in_progress', updated_at: '2026-12-12T00:00:00Z' },
      { id: 8, key: 'DEMO-8', title: 'WIP newest', status: 'in_progress', updated_at: '2026-12-25T00:00:00Z' },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: 100 + i,
        key: `DEMO-${100 + i}`,
        title: `Done ${i}`,
        status: 'done',
        updated_at: `2026-12-${String((i % 9) + 1).padStart(2, '0')}T00:00:00Z`
      }))
    ]
    const sortedRes = await fetchKerjanMcp({
      settings: baseSettings,
      token: 'kj-tok-sort',
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
        if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') return makeRpc(req.id, { tools: fullTools })
        if (req.method === 'tools/call' && req.params?.name === 'whoami') return makeRpc(req.id, { structuredContent: { id: 42 } })
        if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
          return makeRpc(req.id, { structuredContent: { tickets: unsortedTickets } })
        }
        return makeRpc(req.id, {})
      }
    })
    // Default keeps ALL 7 open tickets + up to 20 done tickets (19 non-canceled done = 26 total).
    assert.equal(sortedRes.tickets.length, 26)
    assert.equal(sortedRes.tickets.some((t) => t.key === 'DEMO-2'), false, 'canceled ticket must be dropped')
    assert.deepEqual(
      sortedRes.tickets.slice(0, 7).map((t) => t.key),
      ['DEMO-8', 'DEMO-7', 'DEMO-6', 'DEMO-9', 'DEMO-5', 'DEMO-4', 'DEMO-3']
    )
    assert.equal(sortedRes.tickets[7].state, 'done')

    // Explicit maxTicketDetails: 20 still caps total at 20.
    const cappedRes = await fetchKerjanMcp({
      settings: baseSettings,
      token: 'kj-tok-sort',
      maxTicketDetails: 20,
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
        if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') return makeRpc(req.id, { tools: fullTools })
        if (req.method === 'tools/call' && req.params?.name === 'whoami') return makeRpc(req.id, { structuredContent: { id: 42 } })
        if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
          return makeRpc(req.id, { structuredContent: { tickets: unsortedTickets } })
        }
        return makeRpc(req.id, {})
      }
    })
    assert.equal(cappedRes.tickets.length, 20)
    assert.equal(cappedRes.tickets.some((t) => t.key === 'DEMO-1'), false, 'oldest done ticket should be sliced off at 20')
  })

  test('Kerjan skips get_ticket for unchanged done tickets and respects concurrency bound; Linear uses isMe; GitHub uses /user assignee', async () => {
    const makeRpc = (id: unknown, result: unknown) => makeResponse(JSON.stringify({ jsonrpc: '2.0', id, result }))
    let inFlight = 0
    let maxInFlight = 0
    const detailedKeys: string[] = []
    const kjTools = [
      { name: 'list_tickets', inputSchema: { type: 'object', properties: {} } },
      { name: 'get_ticket', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } }
    ]
    const prev = new Map<string, { state: string; updatedAt: number }>([
      ['DEMO-DONE-SAME', { state: 'done', updatedAt: Date.parse('2026-12-20T00:00:00Z') }]
    ])
    const kjRes = await fetchKerjanMcp({
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      token: 'kj-smart',
      previousTickets: prev,
      detailConcurrency: 2,
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: { key?: string } } }
        if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') return makeRpc(req.id, { tools: kjTools })
        if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
          return makeRpc(req.id, {
            structuredContent: {
              tickets: [
                { key: 'DEMO-OPEN-1', title: 'Open 1', status: 'in_progress', updated_at: '2026-12-20T01:00:00Z' },
                { key: 'DEMO-OPEN-2', title: 'Open 2', status: 'todo', updated_at: '2026-12-20T01:00:00Z' },
                { key: 'DEMO-OPEN-3', title: 'Open 3', status: 'in_review', updated_at: '2026-12-20T01:00:00Z' },
                { key: 'DEMO-DONE-SAME', title: 'Done same', status: 'done', updated_at: '2026-12-20T00:00:00Z' }
              ]
            }
          })
        }
        if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
          detailedKeys.push(String(req.params.arguments?.key))
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise((r) => setTimeout(r, 10))
          inFlight -= 1
          return makeRpc(req.id, { structuredContent: { key: req.params.arguments?.key, title: 'Detail', status: 'in_progress' } })
        }
        return makeRpc(req.id, {})
      }
    })
    assert.equal(kjRes.tickets.length, 4)
    assert.equal(detailedKeys.includes('DEMO-DONE-SAME'), false, 'unchanged done ticket must skip get_ticket')
    assert.equal(detailedKeys.length, 3)
    assert.ok(maxInFlight <= 2, `concurrency bound exceeded: ${maxInFlight}`)

    // Linear sends assignee: { isMe: { eq: true } }.
    let linearQuery = ''
    await fetchLinear({
      settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
      token: 'lin-me',
      fetchImpl: async (_url, init) => {
        linearQuery = String((JSON.parse(String(init?.body ?? '{}')) as { query?: string }).query ?? '')
        return makeResponse(JSON.stringify({ data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }))
      }
    })
    assert.match(linearQuery, /assignee:\s*\{\s*isMe:\s*\{\s*eq:\s*true\s*\}\s*\}/)

    // GitHub resolves GET /user, passes assignee=<login>, caches login, and warns when /user fails (non-401).
    let userCalls = 0
    const issueUrls: string[] = []
    const ghCache = new GitHubRepoCache()
    const ghFetch: typeof fetch = async (url) => {
      const u = String(url)
      if (u.endsWith('/user')) {
        userCalls += 1
        return makeResponse(JSON.stringify({ login: 'octo-me' }))
      }
      if (u.includes('/issues/comments')) return makeResponse('[]')
      issueUrls.push(u)
      return makeResponse(JSON.stringify([
        { number: 1, title: 'Mine', state: 'open', updated_at: new Date().toISOString(), assignee: { login: 'octo-me' } },
        { number: 2, title: 'Other', state: 'open', updated_at: new Date().toISOString(), assignee: { login: 'someone-else' } }
      ]))
    }
    const ghSettings: DeliverySettings = { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/svc', githubIssuesEnabled: true, githubPullsEnabled: false, githubActionsEnabled: false }
    const g1 = await fetchGitHub({ settings: ghSettings, token: 'gh-me-tok', cache: ghCache, fetchImpl: ghFetch })
    assert.equal(userCalls, 1)
    assert.ok(issueUrls[0].includes('assignee=octo-me'))
    assert.deepEqual(g1.tickets.map((t) => t.key), ['GH:example/svc#1'])
    await fetchGitHub({ settings: ghSettings, token: 'gh-me-tok', cache: ghCache, fetchImpl: ghFetch })
    assert.equal(userCalls, 1, 'GitHub login must be cached per token')

    const gFail = await fetchGitHub({
      settings: ghSettings,
      token: 'gh-fail-tok',
      fetchImpl: async (url) => {
        if (String(url).endsWith('/user')) return new Response('err', { status: 500 })
        if (String(url).includes('/issues/comments')) return makeResponse('[]')
        return makeResponse(JSON.stringify([{ number: 3, title: 'Fallback', state: 'open', updated_at: new Date().toISOString() }]))
      }
    })
    assert.equal(gFail.tickets.length, 1)
    assert.match(gFail.notice ?? '', /not limited to you/i)
  })

  test('ticket people (assignee/creator) are resolved via list_members for Kerjan, populated for Jira/Linear/GitHub, redacted, bounded, and never emails', async () => {
    // 1. Kerjan list_members only called when advertised, cached by URL+token, never stores member list or emails.
    const cache = new KerjanAssigneeCache()
    let memberCalls = 0
    const kerjanTools = [
      { name: 'whoami', inputSchema: { type: 'object', properties: {} } },
      { name: 'list_members', inputSchema: { type: 'object', properties: {} } },
      { name: 'list_tickets', inputSchema: { type: 'object', properties: { assignee_id: { type: 'integer' } } } },
      { name: 'get_ticket', inputSchema: { type: 'object', additionalProperties: false } }
    ]
    const makeRpc = (id: unknown, result: unknown) => makeResponse(JSON.stringify({ jsonrpc: '2.0', id, result }))
    const longName = 'Very Long Synthetic Display Name '.repeat(4)
    const kjFetch: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
      if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') return makeRpc(req.id, { tools: kerjanTools })
      if (req.method === 'tools/call' && req.params?.name === 'whoami') return makeRpc(req.id, { structuredContent: { id: 1 } })
      if (req.method === 'tools/call' && req.params?.name === 'list_members') {
        memberCalls += 1
        return makeRpc(req.id, {
          structuredContent: {
            members: [
              { id: 1, name: 'Alice Example', email: 'alice@example.invalid' },
              { id: 2, name: 'bob@example.invalid' },
              { id: 3, name: longName }
            ]
          }
        })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        return makeRpc(req.id, {
          structuredContent: {
            tickets: [
              { id: 10, key: 'DEMO-10', title: 'Assigned', status: 'in_progress', assignee_id: 1, created_by: 3 },
              { id: 11, key: 'DEMO-11', title: 'Email suppressed', status: 'todo', assignee_id: 2, created_by: 999 }
            ]
          }
        })
      }
      return makeRpc(req.id, {})
    }
    const kjSettings: DeliverySettings = { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' }
    const kj1 = await fetchKerjanMcp({ settings: kjSettings, token: 'kj-mem-tok', assigneeCache: cache, fetchImpl: kjFetch })
    assert.equal(memberCalls, 1)
    const t10 = kj1.tickets.find((t) => t.key === 'DEMO-10')!
    const t11 = kj1.tickets.find((t) => t.key === 'DEMO-11')!
    assert.equal(t10.assignee, 'Alice Example')
    assert.ok(t10.creator && t10.creator.length <= 80)
    assert.equal('assignee' in t11, false, 'email must be omitted')
    assert.equal('creator' in t11, false, 'unknown id must be omitted')
    assert.ok(!JSON.stringify(kj1).includes('alice@example.invalid'))
    assert.ok(!JSON.stringify(kj1).includes('bob@example.invalid'))

    // Cache hit for same URL+token; cleared when token changes.
    await fetchKerjanMcp({ settings: kjSettings, token: 'kj-mem-tok', assigneeCache: cache, fetchImpl: kjFetch })
    assert.equal(memberCalls, 1)
    await fetchKerjanMcp({ settings: kjSettings, token: 'kj-mem-tok-2', assigneeCache: cache, fetchImpl: kjFetch })
    assert.equal(memberCalls, 2)

    // 2. Jira populates assignee + creator (or reporter fallback), omits emails.
    const jiraRes = await fetchJira({
      settings: {
        ...DEFAULT_SETTINGS,
        jiraEnabled: true,
        jiraUrl: 'https://demo-site.atlassian.net',
        jiraEmail: 'reader@example.invalid',
        jiraProjects: 'SYN'
      },
      token: 'jira-tok-secret',
      fetchImpl: async () =>
        makeResponse(JSON.stringify({
          isLast: true,
          issues: [
            {
              key: 'SYN-1',
              fields: {
                summary: 'Jira ticket',
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                project: { key: 'SYN' },
                assignee: { displayName: 'Cara Synth' },
                creator: { displayName: 'Dan Synth' }
              }
            },
            {
              key: 'SYN-2',
              fields: {
                summary: 'Fallback reporter',
                status: { name: 'To Do', statusCategory: { key: 'new' } },
                project: { key: 'SYN' },
                assignee: { displayName: 'cara@example.invalid' },
                reporter: { displayName: 'Eve jira-tok-secret' }
              }
            }
          ]
        }))
    })
    assert.equal(jiraRes.tickets[0].assignee, 'Cara Synth')
    assert.equal(jiraRes.tickets[0].creator, 'Dan Synth')
    assert.equal('assignee' in jiraRes.tickets[1], false)
    assert.ok(jiraRes.tickets[1].creator && !jiraRes.tickets[1].creator.includes('jira-tok-secret'))

    // 3. Linear populates assignee + creator, omits when missing.
    const linearRes = await fetchLinear({
      settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
      token: 'lin-tok-secret',
      fetchImpl: async () =>
        makeResponse(JSON.stringify({
          data: {
            issues: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                { id: '1', identifier: 'ENG-1', title: 'Linear item', state: { name: 'Started', type: 'started' }, team: { key: 'ENG' }, assignee: { name: 'Fay Synth' }, creator: { name: 'Gus Synth' } },
                { id: '2', identifier: 'ENG-2', title: 'Unassigned', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ENG' }, assignee: null, creator: { name: 'x@example.invalid' } }
              ]
            }
          }
        }))
    })
    assert.equal(linearRes.tickets[0].assignee, 'Fay Synth')
    assert.equal(linearRes.tickets[0].creator, 'Gus Synth')
    assert.equal('assignee' in linearRes.tickets[1], false)
    assert.equal('creator' in linearRes.tickets[1], false)

    // 4. GitHub populates assignee + creator, omits when absent.
    const ghRes = await fetchGitHub({
      settings: { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/svc', githubIssuesEnabled: true, githubPullsEnabled: false, githubActionsEnabled: false },
      token: 'gh-tok-secret',
      fetchImpl: async (url) => {
        if (String(url).includes('/comments')) return makeResponse('[]')
        return makeResponse(JSON.stringify([
          { number: 12, title: 'Issue twelve', state: 'open', updated_at: new Date().toISOString(), user: { login: 'octo-creator' }, assignee: { login: 'octo-assignee' } },
          { number: 13, title: 'No assignee', state: 'open', updated_at: new Date().toISOString(), user: { login: 'dev@example.invalid' } }
        ]))
      }
    })
    assert.equal(ghRes.tickets[0].assignee, 'octo-assignee')
    assert.equal(ghRes.tickets[0].creator, 'octo-creator')
    assert.equal('assignee' in ghRes.tickets[1], false)
    assert.equal('creator' in ghRes.tickets[1], false)
  })

  test('real Kerjan payload shape: no updated_at never falls back to now, history parsed by field, member IDs resolved (fallback Unknown), all recent done kept, Jenkins labels English', async () => {
    const makeRpc = (id: unknown, result: unknown) => makeResponse(JSON.stringify({ jsonrpc: '2.0', id, result }))
    const now = Date.now()
    const DAY = 24 * 60 * 60 * 1000
    const createdIso = new Date(now - 20 * DAY).toISOString()
    const commentIso = new Date(now - 3 * DAY).toISOString()
    const historyIso = new Date(now - 2 * DAY).toISOString()
    const doneOldIso = new Date(now - 12 * DAY).toISOString()
    const recentDoneIso = (i: number) => new Date(now - (i % 5 + 1) * DAY).toISOString()

    const tools = [
      { name: 'whoami', inputSchema: { type: 'object', properties: {} } },
      { name: 'list_members', inputSchema: { type: 'object', properties: {} } },
      { name: 'list_tickets', inputSchema: { type: 'object', properties: { assignee_id: { type: 'integer' } } } },
      { name: 'get_ticket', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } }
    ]
    const tickets = [
      { id: 1, key: 'KJ-1', kind: 'task', title: 'No updated_at', status: 'in_progress', assignee_id: 1, created_by: 2, created_at: createdIso },
      ...Array.from({ length: 24 }, (_, i) => ({
        id: 100 + i,
        key: `KJ-RD-${i}`,
        kind: 'task',
        title: `Recent done ${i}`,
        status: 'done',
        assignee_id: 1,
        done_at: recentDoneIso(i),
        created_at: createdIso
      })),
      ...Array.from({ length: 25 }, (_, i) => ({
        id: 200 + i,
        key: `KJ-OD-${i}`,
        kind: 'task',
        title: `Old done ${i}`,
        status: 'done',
        assignee_id: 1,
        done_at: doneOldIso,
        created_at: createdIso
      }))
    ]
    const res = await fetchKerjanMcp({
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      token: 'kj-real-shape',
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string; arguments?: { key?: string } } }
        if (req.method === 'initialize') return makeRpc(req.id, { protocolVersion: '2025-03-26' })
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') return makeRpc(req.id, { tools })
        if (req.method === 'tools/call' && req.params?.name === 'whoami') return makeRpc(req.id, { structuredContent: { id: 1 } })
        if (req.method === 'tools/call' && req.params?.name === 'list_members') {
          return makeRpc(req.id, { structuredContent: { members: [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }] } })
        }
        if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
          return makeRpc(req.id, { structuredContent: { tickets } })
        }
        if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
          const key = req.params.arguments?.key
          if (key === 'KJ-1') {
            return makeRpc(req.id, {
              structuredContent: {
                ticket: { id: 1, key: 'KJ-1', title: 'No updated_at', status: 'in_progress', assignee_id: 1, created_by: 2, created_at: createdIso },
                comments: [
                  { id: 'c1', author_id: 2, body: 'Real comment', created_at: commentIso },
                  { id: 'c2', author_id: 999, body: 'Unknown author comment', created_at: createdIso }
                ],
                history: [
                  { id: 'h-created', field: 'created', actor_id: 2, created_at: createdIso },
                  { id: 'h-status', field: 'status', actor_id: 1, old_value: 'todo', new_value: 'in_progress', created_at: historyIso },
                  { id: 'h-assignee', field: 'assignee', actor_id: 2, old_value: 2, new_value: 1, created_at: createdIso },
                  { id: 'h-estimate', field: 'estimate', actor_id: 999, old_value: '2', new_value: '5', created_at: createdIso }
                ]
              }
            })
          }
          return makeRpc(req.id, { structuredContent: { ticket: tickets.find((t) => t.key === key) } })
        }
        return makeRpc(req.id, {})
      }
    })

    // 1. updatedAt is newest real timestamp (historyIso, 2d ago), NEVER now.
    const kj1 = res.tickets.find((t) => t.key === 'KJ-1')!
    assert.equal(kj1.updatedAt, Date.parse(historyIso))
    assert.ok(Date.now() - kj1.updatedAt > DAY)

    // 2. History parsed by field; created skipped; event IDs kept stable.
    const hEvs = res.events.filter((e) => e.ticketKey === 'KJ-1' && e.kind === 'status')
    assert.equal(hEvs.some((e) => e.id.includes('h-created')), false)
    const statusEv = hEvs.find((e) => e.id === 'kerjan:status:KJ-1:h-status')!
    assert.equal(statusEv.title, 'Status: In progress')
    assert.equal(statusEv.subtitle, 'To do → In progress')
    assert.equal(statusEv.author, 'Alice')
    const assignEv = hEvs.find((e) => e.id === 'kerjan:status:KJ-1:h-assignee')!
    assert.equal(assignEv.title, 'Assigned to Alice')
    const estEv = hEvs.find((e) => e.id === 'kerjan:status:KJ-1:h-estimate')!
    assert.equal(estEv.title, 'Changed Estimate')
    assert.equal(estEv.author, 'Unknown')

    // 3. Comments resolve author_id and fall back to Unknown (never Tim).
    const c1 = res.events.find((e) => e.id === 'kerjan:comment:KJ-1:c1')!
    const c2 = res.events.find((e) => e.id === 'kerjan:comment:KJ-1:c2')!
    assert.equal(c1.author, 'Bob')
    assert.equal(c2.author, 'Unknown')

    // 5. All 24 recent done tickets kept + 20 older done tickets capped + 1 open = 45 total.
    assert.equal(res.tickets.filter((t) => t.key.startsWith('KJ-RD-')).length, 24)
    assert.equal(res.tickets.filter((t) => t.key.startsWith('KJ-OD-')).length, 20)

    // 3b. Jenkins labels are English (no Perubahan:/Pemicu:).
    const jkRes = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team/svc' },
      token: 'jk-tok',
      fetchImpl: async () =>
        makeResponse(JSON.stringify({
          name: 'svc',
          url: 'https://jenkins.example.invalid/job/team/job/svc/',
          lastBuild: {
            number: 7,
            result: 'SUCCESS',
            timestamp: now,
            url: 'https://jenkins.example.invalid/job/team/job/svc/7/',
            actions: [{ causes: [{ shortDescription: 'Started by timer' }] }],
            changeSets: [{ items: [{ msg: 'Fix export', commitId: 'abc1234' }] }]
          }
        }))
    })
    assert.match(jkRes.events[0].body, /Changes:/)
    assert.match(jkRes.events[0].body, /Triggered by:/)
    assert.ok(!/Perubahan:|Pemicu:/.test(jkRes.events[0].body))
  })

  test('old tickets returning on new comment do not emit "New ticket" for Jira/Linear and use "Assigned to you" for Kerjan', async () => {
    const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
    const createdOld = ago(30)
    const updatedNow = ago(0)

    const jiraRes = await fetchJira({
      settings: {
        ...DEFAULT_SETTINGS,
        jiraEnabled: true,
        jiraUrl: 'https://synth-team.atlassian.net',
        jiraEmail: 'user@example.invalid',
        jiraProjects: 'SYN'
      },
      token: 'jr-old',
      fetchImpl: async (url) => {
        if (String(url).includes('/myself')) return makeResponse(JSON.stringify({ accountId: 'me' }))
        return makeResponse(JSON.stringify({
          isLast: true,
          issues: [{
            id: '1',
            key: 'SYN-OLD',
            fields: {
              summary: 'Old Jira ticket',
              created: createdOld,
              updated: updatedNow,
              status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
              project: { key: 'SYN' },
              creator: { accountId: 'other', displayName: 'Sari' },
              assignee: { accountId: 'me', displayName: 'Me' },
              comment: {
                comments: [{
                  id: 'c1',
                  created: updatedNow,
                  updated: updatedNow,
                  author: { accountId: 'other', displayName: 'Sari' },
                  body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Checking in' }] }] }
                }]
              }
            }
          }]
        }))
      }
    })
    assert.equal(jiraRes.events.some((e) => e.id === 'jira:ticket:SYN-OLD'), false)
    assert.equal(jiraRes.events.some((e) => e.title === 'New ticket'), false)
    assert.equal(jiraRes.events.some((e) => e.id === 'jira:comment:SYN-OLD:c1'), true)

    const linearRes = await fetchLinear({
      settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
      token: 'ln-old',
      fetchImpl: async () => makeResponse(JSON.stringify({
        data: {
          viewer: { id: 'me' },
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{
              id: 'l-old',
              identifier: 'ENG-OLD',
              title: 'Old Linear ticket',
              url: 'https://linear.app/x/issue/ENG-OLD',
              createdAt: createdOld,
              updatedAt: updatedNow,
              state: { name: 'In Progress', type: 'started' },
              team: { key: 'ENG' },
              creator: { id: 'other', name: 'Sari' },
              assignee: { name: 'Me' },
              comments: {
                nodes: [{ id: 'lc1', body: 'Checking in', createdAt: updatedNow, updatedAt: updatedNow, user: { id: 'other', name: 'Sari' } }]
              }
            }]
          }
        }
      }))
    })
    assert.equal(linearRes.events.some((e) => e.id === 'linear:ticket:ENG-OLD'), false)
    assert.equal(linearRes.events.some((e) => e.title === 'New ticket'), false)
    assert.equal(linearRes.events.some((e) => e.id === 'linear:comment:lc1'), true)

    const kerjanRes = await fetchKerjanMcp({
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      token: 'kj-old',
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown; method?: string; params?: { name?: string } }
        const rpc = (result: unknown) => makeResponse(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }))
        if (req.method === 'initialize') return rpc({ protocolVersion: '2025-03-26' })
        if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
        if (req.method === 'tools/list') {
          return rpc({
            tools: [
              { name: 'whoami', inputSchema: { type: 'object', properties: {} } },
              { name: 'list_tickets', inputSchema: { type: 'object', properties: {} } },
              { name: 'get_ticket', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, additionalProperties: false } }
            ]
          })
        }
        if (req.method === 'tools/call' && req.params?.name === 'whoami') return rpc({ structuredContent: { id: 35 } })
        if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
          return rpc({
            structuredContent: {
              tickets: [{ id: 9, key: 'KJ-OLD', kind: 'task', title: 'Old task', status: 'in_progress', assignee_id: 35, created_by: 10, created_at: createdOld }]
            }
          })
        }
        if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
          return rpc({
            structuredContent: {
              ticket: { id: 9, key: 'KJ-OLD', kind: 'task', title: 'Old task', status: 'in_progress', assignee_id: 35, created_by: 10, created_at: createdOld },
              comments: [],
              history: [{ id: 1, actor_id: 10, field: 'created', old_value: '', new_value: '', created_at: createdOld }]
            }
          })
        }
        return rpc({})
      }
    })
    assert.equal(kerjanRes.events.find((e) => e.id === 'kerjan:ticket:KJ-OLD')?.title, 'Assigned to you')
  })
})

describe('v0.3.10 fix round 1: a new ticket gives one event', () => {
  const base = Date.now() - 3_600_000
  const at = (ms: number) => new Date(base + ms).toISOString()

  test('a new Jira or Linear ticket updated 5 ms after creation gives one event, and a later update gives "Ticket updated"', async () => {
    const jiraFirst = await fetchJira({
      settings: { ...DEFAULT_SETTINGS, jiraEnabled: true, jiraUrl: 'https://synth-team.atlassian.net', jiraEmail: 'user@example.invalid', jiraProjects: 'SYN' },
      token: 'jr-new',
      fetchImpl: async (url) => {
        if (String(url).includes('/myself')) return makeResponse(JSON.stringify({ accountId: 'me' }))
        return makeResponse(JSON.stringify({ isLast: true, issues: [{ id: '1', key: 'SYN-NEW', fields: {
          summary: 'New Jira ticket', created: at(0), updated: at(5),
          status: { name: 'To Do', statusCategory: { key: 'new' } }, project: { key: 'SYN' },
          creator: { accountId: 'other', displayName: 'Sari' }
        } }] }))
      }
    })
    const jiraKey = 'JIRA:SYN-NEW'
    assert.deepEqual(jiraFirst.events.filter((e) => e.ticketKey === jiraKey).map((e) => e.title), ['New ticket'])

    const jiraLater = await fetchJira({
      settings: { ...DEFAULT_SETTINGS, jiraEnabled: true, jiraUrl: 'https://synth-team.atlassian.net', jiraEmail: 'user@example.invalid', jiraProjects: 'SYN' },
      token: 'jr-new',
      previousTickets: new Map([[jiraKey, { state: 'To Do', updatedAt: base + 5 }]]),
      fetchImpl: async (url) => {
        if (String(url).includes('/myself')) return makeResponse(JSON.stringify({ accountId: 'me' }))
        return makeResponse(JSON.stringify({ isLast: true, issues: [{ id: '1', key: 'SYN-NEW', fields: {
          summary: 'New Jira ticket, edited', created: at(0), updated: at(60_000),
          status: { name: 'To Do', statusCategory: { key: 'new' } }, project: { key: 'SYN' },
          creator: { accountId: 'other', displayName: 'Sari' }
        } }] }))
      }
    })
    // The New ticket event keeps its stable id (the store dedupes it); the later change adds only Ticket updated.
    assert.deepEqual(jiraLater.events.filter((e) => e.ticketKey === jiraKey && e.title !== 'New ticket').map((e) => e.title), ['Ticket updated'])
    assert.deepEqual(jiraLater.events.filter((e) => e.title === 'New ticket').map((e) => e.id), ['jira:ticket:SYN-NEW'])

    const linearIssue = (updated: number) => ({
      id: 'l-new', identifier: 'ENG-NEW', title: 'New Linear ticket', url: 'https://linear.app/x/issue/ENG-NEW',
      createdAt: at(0), updatedAt: at(updated), state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ENG' },
      creator: { id: 'other', name: 'Sari' }, assignee: { name: 'Me' }, comments: { nodes: [] }
    })
    const linearBody = (updated: number) => async () => makeResponse(JSON.stringify({
      data: { viewer: { id: 'me' }, issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [linearIssue(updated)] } }
    }))
    const linearFirst = await fetchLinear({ settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' }, token: 'ln-new', fetchImpl: linearBody(5) })
    assert.deepEqual(linearFirst.events.filter((e) => e.ticketKey === 'LINEAR:ENG-NEW').map((e) => e.title), ['New ticket'])
    const linearLater = await fetchLinear({
      settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
      token: 'ln-new',
      previousTickets: new Map([['LINEAR:ENG-NEW', { state: 'Todo', updatedAt: base + 5 }]]),
      fetchImpl: linearBody(60_000)
    })
    assert.deepEqual(linearLater.events.filter((e) => e.ticketKey === 'LINEAR:ENG-NEW' && e.title !== 'New ticket').map((e) => e.title), ['Ticket updated'])
    assert.deepEqual(linearLater.events.filter((e) => e.title === 'New ticket').map((e) => e.id), ['linear:ticket:ENG-NEW'])
  })
})
