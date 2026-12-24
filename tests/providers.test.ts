import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import { fetchGitLab } from '../src/providers/gitlab'
import { buildJenkinsJobApiUrl, fetchJenkins } from '../src/providers/jenkins'
import { fetchKerjanMcp, parseMcpResponseBody } from '../src/providers/kerjan'

function makeResponse(body: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) }
  })
}

describe('providers (synthetic fixtures)', () => {
  test('Kerjan MCP parses list_tickets and get_ticket comments & status history (JSON + SSE)', async () => {
    const sseText = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"tickets\\":[{\\"key\\":\\"DEMO-101\\",\\"title\\":\\"Ekspor CSV\\",\\"status\\":\\"Dikerjakan\\",\\"repo\\":\\"layanan-laporan\\"}]}"}]}}\n\n'
    const parsed = parseMcpResponseBody(sseText, 'text/event-stream') as { result?: unknown }
    assert.ok(parsed.result)

    const seenCalls: string[] = []
    const fetchImpl: typeof fetch = async (url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { params?: { name?: string } }
      seenCalls.push(`${String(url)}:${req.params?.name}`)
      if (req.params?.name === 'list_tickets') {
        return makeResponse(sseText, { headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'sess-1' } })
      }
      return makeResponse(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          result: {
            structuredContent: {
              key: 'DEMO-101',
              title: 'Ekspor CSV',
              status: 'Dikerjakan',
              repo: 'layanan-laporan',
              url: 'https://kerjan.example.invalid/tickets/DEMO-101',
              comments: [
                { id: 'c1', author: 'Sari', body: 'Mohon pakai zona waktu lokal token=supersecret123', created_at: '2026-12-20T09:00:00Z' }
              ],
              status_history: [
                { id: 'h1', from: 'Belum mulai', to: 'Dikerjakan', actor: 'Andi', changed_at: '2026-12-20T08:00:00Z' }
              ]
            }
          }
        })
      )
    }

    const settings: DeliverySettings = {
      ...DEFAULT_SETTINGS,
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: 'DEMO'
    }

    const result = await fetchKerjanMcp({ settings, token: 'tok-synthetic-abc', fetchImpl })
    assert.equal(seenCalls.length, 2)
    assert.equal(result.tickets.length, 1)
    assert.equal(result.tickets[0].key, 'DEMO-101')
    assert.equal(result.events.length, 2)
    const comment = result.events.find((e) => e.kind === 'comment')
    assert.ok(comment)
    assert.ok(!comment.body.includes('supersecret123'))
    assert.ok(result.events.some((e) => e.kind === 'status' && e.subtitle.includes('Dikerjakan')))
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
              author: { name: 'Budi' },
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
            author: { name: 'Budi' }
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
    assert.equal(mr?.stateLabel, 'Perlu revisi')
    assert.equal(mr?.sha, 'f0e1d2c3b4a5')
    const note = res.events.find((e) => e.kind === 'note')
    assert.equal(note?.title, 'Revisi diminta')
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
                  { items: [{ commitId: 'a1b2c3d4e5f6', msg: 'DEMO-101 export fix', author: { fullName: 'Dewi' } }] }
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
    assert.equal(build.stateLabel, 'Gagal')
    assert.equal(build.sha, 'a1b2c3d4e5f6')
    assert.equal(build.branch, 'DEMO-101-csv')
    assert.ok(build.logSnippet?.includes('TestExportDate FAIL'))
    assert.ok(!build.logSnippet?.includes('topSecretLeak999'))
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
  })
})
