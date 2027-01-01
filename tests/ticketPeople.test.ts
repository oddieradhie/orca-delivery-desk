import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS } from '../src/protocol'
import { createDemoTicketDetail, fetchLiveTicketDetail } from '../src/core/ticketDetail'
import * as workerModule from '../src/worker'
import { mountTestWorker } from './helpers/mockWorker'

const NO_SECRETS = { kerjan: null, gitlab: null, jenkins: null, jira: null, linear: null, github: null } as const

function rpcReply(id: number, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 })
}

function kerjanFetch(ticket: Record<string, unknown>): typeof fetch {
  return async (_url, init) => {
    const req = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string; params?: { name?: string } }
    if (req.method === 'initialize') return rpcReply(req.id, { protocolVersion: '2025-03-26', capabilities: {} })
    if (req.method === 'tools/list') {
      return rpcReply(req.id, {
        tools: [
          { name: 'list_members', inputSchema: { properties: {} } },
          { name: 'get_ticket', inputSchema: { properties: { key: { type: 'string' } }, additionalProperties: false } }
        ]
      })
    }
    if (req.params?.name === 'list_members') {
      return rpcReply(req.id, { structuredContent: { members: [{ id: 10, name: 'Sarah Chen' }, { id: 11, name: 'Dan Patel' }] } })
    }
    return rpcReply(req.id, { structuredContent: { ticket: { key: 'SYN-1', description: 'Body', ...ticket }, comments: [] } })
  }
}

async function loadKerjan(ticket: Record<string, unknown>) {
  return fetchLiveTicketDetail({
    request: { ticketKey: 'SYN-1', provider: 'kerjan' },
    settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
    secrets: { ...NO_SECRETS, kerjan: 'kj-synthetic-token-123456' },
    fetchImpl: kerjanFetch(ticket)
  })
}

describe('ticket detail assignee and creator (v0.3.8)', () => {
  test('Kerjan maps assignee_id and created_by through the member map', async () => {
    const res = await loadKerjan({ assignee_id: 10, created_by: 11 })
    assert.equal(res.ok, true)
    assert.equal(res.assignee, 'Sarah Chen')
    assert.equal(res.creator, 'Dan Patel')
  })

  test('Kerjan null assignee_id is Unassigned; an id missing from the member map is unknown, never a bare number', async () => {
    const unassigned = await loadKerjan({ assignee_id: null, created_by: 10 })
    assert.equal(unassigned.assignee, null)
    assert.equal(unassigned.creator, 'Sarah Chen')

    const unknown = await loadKerjan({ assignee_id: 99, created_by: 98 })
    assert.equal('assignee' in unknown, false)
    assert.equal('creator' in unknown, false)
    assert.doesNotMatch(JSON.stringify(unknown), /"(assignee|creator)":\s*"?(99|98)"?/)
  })

  test('Kerjan name fields win over ids and are sanitized', async () => {
    const res = await loadKerjan({ assignee_name: 'Alex Rivera', assignee_id: null, creator: { name: 'Riley Stone' } })
    assert.equal(res.assignee, 'Alex Rivera')
    assert.equal(res.creator, 'Riley Stone')

    // A name that carries an email address is dropped, so the person is unknown.
    const withEmail = await loadKerjan({ assignee_name: 'alex@example.invalid' })
    assert.equal('assignee' in withEmail, false)
  })

  test('Jira maps assignee (null = Unassigned) and creator falls back to reporter', async () => {
    const jiraFetch = (fields: Record<string, unknown>): typeof fetch => async (input) => {
      const url = String(input)
      if (url.includes('/comment?')) return new Response(JSON.stringify({ startAt: 0, maxResults: 100, total: 0, comments: [] }), { status: 200 })
      return new Response(JSON.stringify({ fields: { description: 'Body', updated: '2026-12-26T10:00:00Z', ...fields } }), { status: 200 })
    }
    const load = (fields: Record<string, unknown>) =>
      fetchLiveTicketDetail({
        request: { ticketKey: 'JIRA:SYN-2', provider: 'jira' },
        settings: { ...DEFAULT_SETTINGS, jiraEnabled: true, jiraUrl: 'https://team.atlassian.net', jiraEmail: 'reader@example.invalid', jiraProjects: 'SYN' },
        secrets: { ...NO_SECRETS, jira: 'jira-synthetic-token-987654' },
        fetchImpl: jiraFetch(fields)
      })

    const assigned = await load({ assignee: { displayName: 'Alex Rivera' }, creator: { displayName: 'Dan Patel' }, reporter: { displayName: 'Other' } })
    assert.equal(assigned.assignee, 'Alex Rivera')
    assert.equal(assigned.creator, 'Dan Patel')

    const fallback = await load({ assignee: null, creator: null, reporter: { displayName: 'Riley Stone' } })
    assert.equal(fallback.assignee, null)
    assert.equal(fallback.creator, 'Riley Stone')
  })

  test('Linear maps assignee and creator names; a missing creator stays unknown', async () => {
    const linearFetch = (issue: Record<string, unknown>): typeof fetch => async () =>
      new Response(JSON.stringify({
        data: { issue: { url: 'https://linear.app/demo/issue/ENG-42', updatedAt: '2026-12-26T09:00:00Z', description: 'Body', comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, ...issue } }
      }), { status: 200 })
    const load = (issue: Record<string, unknown>) =>
      fetchLiveTicketDetail({
        request: { ticketKey: 'LINEAR:ENG-42', provider: 'linear' },
        settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
        secrets: { ...NO_SECRETS, linear: 'lin_api_synthetic_12345' },
        fetchImpl: linearFetch(issue)
      })

    const named = await load({ assignee: { name: 'Alex Rivera' }, creator: { name: 'Dan Patel' } })
    assert.equal(named.assignee, 'Alex Rivera')
    assert.equal(named.creator, 'Dan Patel')

    const unassigned = await load({ assignee: null, creator: null })
    assert.equal(unassigned.assignee, null)
    assert.equal('creator' in unassigned, false)
  })

  test('GitHub joins up to three assignees, then +N; no assignees is Unassigned; creator is the author', async () => {
    const ghFetch = (issue: Record<string, unknown>): typeof fetch => async (input) => {
      const url = String(input)
      if (url.includes('/comments')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify({ body: 'Body', html_url: 'https://github.com/example/synthetic-service/issues/18', updated_at: '2026-12-26T10:00:00Z', comments: 0, user: { login: 'octo-reporter' }, ...issue }), { status: 200 })
    }
    const load = (issue: Record<string, unknown>) =>
      fetchLiveTicketDetail({
        request: { ticketKey: 'GH:example/synthetic-service#18', provider: 'github' },
        settings: { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/synthetic-service' },
        secrets: { ...NO_SECRETS, github: 'ghp_synthDetailToken0123456789' },
        fetchImpl: ghFetch(issue)
      })

    const many = await load({ assignees: [{ login: 'a' }, { login: 'b' }, { login: 'c' }, { login: 'd' }, { login: 'e' }] })
    assert.equal(many.assignee, 'a, b, c +2')
    assert.equal(many.creator, 'octo-reporter')

    const two = await load({ assignees: [{ name: 'Alex Rivera' }, { login: 'sam' }] })
    assert.equal(two.assignee, 'Alex Rivera, sam')

    const none = await load({ assignees: [] })
    assert.equal(none.assignee, null)
  })

  test('Demo tickets show both names, taken from the list row when it has them', () => {
    const fromRow = createDemoTicketDetail('DEMO-1', 'kerjan', { key: 'DEMO-1', title: 'T', state: 'Open', provider: 'kerjan', statusBucket: 'todo', tone: 'gray', repo: '', updatedAt: 1, assignee: 'Alex', creator: 'Sarah' } as never)
    assert.equal(fromRow.assignee, 'Alex')
    assert.equal(fromRow.creator, 'Sarah')
    const bare = createDemoTicketDetail('DEMO-2', 'kerjan', undefined)
    assert.equal(typeof bare.assignee, 'string')
    assert.equal(typeof bare.creator, 'string')
  })

  test('Kerjan created_by is a name when it is a string; a number or numeric string is an id and never shown', async () => {
    const byName = await loadKerjan({ created_by: 'Riley Stone' })
    assert.equal(byName.creator, 'Riley Stone')

    const byNumber = await loadKerjan({ created_by: 11 })
    assert.equal(byNumber.creator, 'Dan Patel')

    const byNumericString = await loadKerjan({ created_by: '11' })
    assert.equal(byNumericString.creator, 'Dan Patel')

    const unknownString = await loadKerjan({ created_by: '99' })
    assert.equal('creator' in unknownString, false)
    assert.doesNotMatch(JSON.stringify(unknownString), /"creator":\s*"99"/)

    const unknownNumber = await loadKerjan({ created_by: 98 })
    assert.equal('creator' in unknownNumber, false)
  })

  test('demo detail names come from the demo row (never a default), and an unassigned demo ticket shows Unassigned', async () => {
    const demo = await mountTestWorker(workerModule, { secretProtection: 'os-keyring', settings: { demoMode: true, allowTicketWrites: true } })
    try {
      const expect: Array<[string, string, string]> = [
        ['DEMO-105', 'Taylor Lin', 'Sarah Chen'],
        ['JIRA:SYN-12', 'Taylor Lin', 'Rachel Park'],
        ['LINEAR:ENG-49', 'Alex Rivera', 'Dan Patel']
      ]
      for (const [ticketKey, assignee, creator] of expect) {
        const res = await demo.request<{ assignee?: string | null; creator?: string }>('delivery.getTicketDetail', { ticketKey })
        assert.equal(res.assignee, assignee, ticketKey)
        assert.equal(res.creator, creator, ticketKey)
      }

      const before = await demo.request<{ assignee?: string | null; creator?: string }>('delivery.getTicketDetail', { ticketKey: 'JIRA:SYN-7' })
      assert.equal(before.assignee, 'Alex Rivera')
      const meta = await demo.request<{ ok: boolean; binding: string; ticket: { assigneeId: string | null } }>('delivery.getTicketWriteMeta', { ticketKey: 'JIRA:SYN-7', provider: 'jira' })
      assert.equal(meta.ok, true, 'demo write meta is available when writes are on')
      const edit = await demo.request<{ ok: boolean; message?: string }>('delivery.editTicket', {
        provider: 'jira',
        ticketKey: 'JIRA:SYN-7',
        binding: meta.binding,
        expected: { assigneeId: meta.ticket.assigneeId },
        changes: { assigneeId: null }
      })
      assert.equal(edit.ok, true, edit.message)
      const after = await demo.request<{ assignee?: string | null; creator?: string }>('delivery.getTicketDetail', { ticketKey: 'JIRA:SYN-7' })
      assert.equal(after.assignee, null, 'unassigned in demo is Unassigned, not a default name')
      assert.equal(after.creator, 'Rachel Park')
    } finally {
      await demo.deactivate()
    }
  })

  test('demo Edit form selects the same assignee as the line: rows with Taylor Lin seed the Taylor Lin option, not Alex Rivera', async () => {
    const demo = await mountTestWorker(workerModule, { secretProtection: 'os-keyring', settings: { demoMode: true, allowTicketWrites: true } })
    try {
      const cases: Array<[string, 'kerjan' | 'jira' | 'linear']> = [['DEMO-105', 'kerjan'], ['DEMO-106', 'kerjan'], ['JIRA:SYN-12', 'jira']]
      for (const [ticketKey, provider] of cases) {
        const meta = await demo.request<{ ok: boolean; ticket?: { assigneeId: string | null; assigneeName?: string }; assignees: Array<{ id: string; name: string }> }>(
          'delivery.getTicketWriteMeta', { ticketKey, provider }
        )
        assert.equal(meta.ok, true, ticketKey)
        assert.equal(meta.ticket?.assigneeName, 'Taylor Lin', ticketKey)
        const selected = meta.assignees.find((a) => a.id === meta.ticket?.assigneeId)
        assert.equal(selected?.name, 'Taylor Lin', ticketKey + ' form selects ' + selected?.name)
        const detail = await demo.request<{ assignee?: string | null }>('delivery.getTicketDetail', { ticketKey })
        assert.equal(detail.assignee, 'Taylor Lin', ticketKey)
      }
    } finally {
      await demo.deactivate()
    }
  })
})
