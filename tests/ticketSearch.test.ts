import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import { createDemoDataset } from '../src/core/demo'
import {
  KERJAN_SEARCH_CACHE_TTL_MS,
  KERJAN_SEARCH_PARTIAL_TTL_MS,
  KerjanSearchIndex,
  buildGitHubSearchQuery,
  buildJiraSearchJql,
  searchTicketsDemo,
  searchTicketsLive
} from '../src/core/ticketSearch'
import { findNonJsonPath } from './helpers/mockWorker'

function makeSettings(overrides: Partial<DeliverySettings> = {}): DeliverySettings {
  return {
    ...DEFAULT_SETTINGS,
    kerjanEnabled: false,
    gitlabEnabled: false,
    jenkinsEnabled: false,
    jiraEnabled: false,
    linearEnabled: false,
    githubEnabled: false,
    ...overrides
  }
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

describe('ticketSearch', () => {
  test('Kerjan loads by kind, finds other-assignee/old-Done/no-sprint tickets, supports bare number & exact key, and never calls write tools', async () => {
    const now = Date.now()
    const calls: Array<{ method: string; name?: string; args?: Record<string, unknown> }> = []
    let listCalls = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number
        method: string
        params?: { name?: string; arguments?: Record<string, unknown> }
      }
      calls.push({ method: req.method, name: req.params?.name, args: req.params?.arguments })
      if (req.method === 'initialize') {
        return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26', capabilities: {} } })
      }
      if (req.method === 'notifications/initialized') {
        return new Response('', { status: 202 })
      }
      if (req.method === 'tools/list') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [
              {
                name: 'list_tickets',
                inputSchema: {
                  type: 'object',
                  properties: { kind: { type: 'string', enum: ['task', 'story', 'epic'] }, project: { type: 'string' } },
                  additionalProperties: false
                }
              },
              {
                name: 'get_ticket',
                inputSchema: {
                  type: 'object',
                  properties: { key: { type: 'string' } },
                  additionalProperties: false
                }
              }
            ]
          }
        })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        listCalls += 1
        const kind = req.params.arguments?.kind
        if (kind === 'task') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              structuredContent: {
                tickets: [
                  { key: 'SYN-40', kind: 'task', title: 'Other person old done invoice task', status: 'done', assignee_id: 99, assignee_name: 'Maya', sprint_id: null, created_at: '2024-01-01T00:00:00Z' },
                  { key: 'SYN-401', kind: 'task', title: 'Newer invoice export', status: 'in_progress', assignee_id: 1, sprint_id: 12, created_at: new Date(now - 60_000).toISOString() },
                  { key: 'OTH-99', kind: 'task', title: 'Out of scope invoice item', status: 'todo', project: 'OTH', created_at: new Date(now).toISOString() }
                ]
              }
            }
          })
        }
        if (kind === 'story') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: req.id,
            result: { structuredContent: { tickets: [{ key: 'SYN-7', kind: 'story', title: 'Billing story', status: 'todo', created_at: '2025-05-01T00:00:00Z' }] } }
          })
        }
        return jsonResponse({
          jsonrpc: '2.0',
          id: req.id,
          result: { structuredContent: { tickets: [{ key: 'SYN-1', kind: 'epic', title: 'Invoice epic', status: 'in_progress', created_at: '2025-01-01T00:00:00Z' }] } }
        })
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        const k = String(req.params.arguments?.key ?? '')
        if (k === 'SYN-888') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: req.id,
            result: { structuredContent: { ticket: { key: 'SYN-888', kind: 'task', title: 'Direct fetched ticket', status: 'todo', created_at: '2026-01-01T00:00:00Z' } } }
          })
        }
        return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { isError: true, content: [{ type: 'text', text: 'Not found' }] } })
      }
      throw new Error('Unexpected RPC: ' + req.method)
    }

    const index = new KerjanSearchIndex()
    const settings = makeSettings({
      kerjanEnabled: true,
      kerjanUrl: 'https://kerjan.example.invalid/mcp',
      kerjanProject: 'SYN'
    })
    const secrets = { kerjan: 'kj-tok', gitlab: null, jenkins: null, jira: null, linear: null, github: null }

    // 1. Bare number query: exact numeric match SYN-40 comes before SYN-401, OTH-99 excluded by scope.
    const bare = await searchTicketsLive({
      request: { query: '40' },
      settings,
      secrets,
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now
    })
    assert.equal(findNonJsonPath(bare), null)
    assert.deepEqual(bare.tickets.map((t) => t.displayKey), ['SYN-40', 'SYN-401'])
    assert.equal(bare.tickets[0].assignee, 'Maya')
    assert.equal(listCalls, 3)
    assert.match(bare.sources[0].notice ?? '', /project scope: SYN/i)
    assert.match(bare.sources[0].notice ?? '', /^Limited to project scope: SYN\. Searches key and title only/i)

    // 2. Cached reuse on title search (finds old Done, other assignee, no sprint).
    const byTitle = await searchTicketsLive({
      request: { query: 'invoice' },
      settings,
      secrets,
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now: now + 1000
    })
    assert.equal(listCalls, 3, 'index should be reused within TTL')
    assert.deepEqual(byTitle.tickets.map((t) => t.displayKey), ['SYN-401', 'SYN-1', 'SYN-40'])

    // 3. Exact key direct lookup via get_ticket when missing from index.
    const exact = await searchTicketsLive({
      request: { query: 'SYN-888' },
      settings,
      secrets,
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now: now + 2000
    })
    assert.deepEqual(exact.tickets.map((t) => t.displayKey), ['SYN-888'])

    // 4. Expiry after 5 minutes triggers rebuild.
    await searchTicketsLive({
      request: { query: 'billing' },
      settings,
      secrets,
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now: now + KERJAN_SEARCH_CACHE_TTL_MS + 1000
    })
    assert.equal(listCalls, 6)

    // 5. Scope/token/URL change drops cache.
    await searchTicketsLive({
      request: { query: 'billing' },
      settings: { ...settings, kerjanProject: 'OTHER' },
      secrets,
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now: now + KERJAN_SEARCH_CACHE_TTL_MS + 2000
    })
    assert.equal(listCalls, 9)

    await searchTicketsLive({
      request: { query: 'billing' },
      settings: { ...settings, kerjanProject: 'OTHER' },
      secrets: { ...secrets, kerjan: 'kj-tok-2' },
      bindingErrors: {},
      kerjanIndex: index,
      fetchImpl,
      now: now + KERJAN_SEARCH_CACHE_TTL_MS + 3000
    })
    assert.equal(listCalls, 12)

    // 6. Read-only guarantee: only initialize, notifications/initialized, tools/list, list_tickets, get_ticket.
    for (const c of calls) {
      if (c.method === 'tools/call') {
        assert.ok(c.name === 'list_tickets' || c.name === 'get_ticket', `unexpected tool call: ${c.name}`)
      }
    }
  })

  test('Kerjan concurrent searches share one index load and partial kind failure reports notice without caching partial as complete', async () => {
    let listCalls = 0
    let failStory = true
    const fetchImpl: typeof fetch = async (_input, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } }
      if (req.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } })
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: req.id,
          result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } }] }
        })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        listCalls += 1
        await new Promise((r) => setTimeout(r, 25))
        const kind = req.params.arguments?.kind
        if (kind === 'story' && failStory) return jsonResponse({ jsonrpc: '2.0', id: req.id, error: { message: 'story too large' } })
        return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { tickets: [{ key: `SYN-${kind}`, title: `Ticket ${kind}`, status: 'todo' }] } } })
      }
      throw new Error('Unexpected call')
    }
    const index = new KerjanSearchIndex()
    const settings = makeSettings({ kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' })
    const secrets = { kerjan: 'kj-tok', gitlab: null, jenkins: null, jira: null, linear: null, github: null }

    const [r1, r2] = await Promise.all([
      searchTicketsLive({ request: { query: 'Ticket' }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl }),
      searchTicketsLive({ request: { query: 'task' }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl })
    ])
    assert.equal(listCalls, 3, 'concurrent searches must share one load')
    assert.equal(r1.sources[0].truncated, true)
    assert.match(r1.sources[0].notice ?? '', /partial.*story/i)
    assert.equal(r1.tickets.length, 2)
    assert.equal(r2.tickets.length, 1)

    // Partial load is cached for 30 s so repeated searches do not hammer Kerjan.
    const t0 = Date.now()
    await searchTicketsLive({ request: { query: 'task' }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl, now: t0 + 1000 })
    assert.equal(listCalls, 3, 'partial index should be reused for 30 s')

    // force (Retry) always reloads immediately even inside the 30 s partial TTL.
    failStory = false
    const r3 = await searchTicketsLive({ request: { query: 'story', force: true }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl, now: t0 + 2000 })
    assert.equal(listCalls, 6)
    assert.equal(r3.tickets.length, 1)
    assert.equal(r3.sources[0].truncated, false)

    // Partial TTL expiry also triggers reload automatically.
    failStory = true
    await searchTicketsLive({ request: { query: 'task' }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl, now: t0 + KERJAN_SEARCH_CACHE_TTL_MS + 5000 })
    assert.equal(listCalls, 9)
    failStory = false
    const r4 = await searchTicketsLive({ request: { query: 'story' }, settings, secrets, bindingErrors: {}, kerjanIndex: index, fetchImpl, now: t0 + KERJAN_SEARCH_CACHE_TTL_MS + 5000 + KERJAN_SEARCH_PARTIAL_TTL_MS + 1000 })
    assert.equal(listCalls, 12)
    assert.equal(r4.tickets.length, 1)
  })

  test('Kerjan failed index loads never cause unhandledRejection and recover on next search', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const settings = makeSettings({ kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' })
      const secrets = { kerjan: 'kj-tok', gitlab: null, jenkins: null, jira: null, linear: null, github: null }
      const index = new KerjanSearchIndex()

      // 1. Reject at initialize
      const rInit = await searchTicketsLive({
        request: { query: 'abc' },
        settings,
        secrets,
        bindingErrors: {},
        kerjanIndex: index,
        fetchImpl: async () => { throw new Error('network down at initialize') }
      })
      assert.equal(rInit.sources[0].status, 'error')

      // 2. 401 on tools/call
      const r401 = await searchTicketsLive({
        request: { query: 'abc' },
        settings,
        secrets,
        bindingErrors: {},
        kerjanIndex: index,
        fetchImpl: async (_u, init) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string }
          if (req.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } })
          if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
          if (req.method === 'tools/list') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } }] } })
          return jsonResponse({ error: 'unauthorized' }, 401)
        }
      })
      assert.equal(r401.sources[0].status, 'error')

      // 3. All kinds failing
      const rAll = await searchTicketsLive({
        request: { query: 'abc' },
        settings,
        secrets,
        bindingErrors: {},
        kerjanIndex: index,
        fetchImpl: async (_u, init) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string }
          if (req.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } })
          if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
          if (req.method === 'tools/list') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } }] } })
          return jsonResponse({ jsonrpc: '2.0', id: req.id, error: { message: 'boom' } })
        }
      })
      assert.equal(rAll.sources[0].status, 'error')

      // 4. Recovers once server is back
      const rOk = await searchTicketsLive({
        request: { query: 'abc' },
        settings,
        secrets,
        bindingErrors: {},
        kerjanIndex: index,
        fetchImpl: async (_u, init) => {
          const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string }
          if (req.method === 'initialize') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } })
          if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
          if (req.method === 'tools/list') return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'list_tickets', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } }] } })
          return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { tickets: [{ key: 'SYN-1', title: 'abc recovered', status: 'todo' }] } } })
        }
      })
      assert.equal(rOk.sources[0].status, 'ok')
      assert.equal(rOk.tickets.length, 1)

      await new Promise((r) => setTimeout(r, 20))
      assert.equal(unhandled.length, 0, `unexpected unhandledRejection: ${unhandled.map(String).join(', ')}`)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test('Kerjan exact key reuses load session and reports failed direct lookup notice while staying silent on not found', async () => {
    let initCalls = 0
    let getTicketMode: 'found' | 'not_found' | 'fail' = 'fail'
    const fetchImpl: typeof fetch = async (_u, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string; params?: { name?: string } }
      if (req.method === 'initialize') {
        initCalls += 1
        return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26' } })
      }
      if (req.method === 'notifications/initialized') return new Response('', { status: 202 })
      if (req.method === 'tools/list') {
        return jsonResponse({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [
              { name: 'list_tickets', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } },
              { name: 'get_ticket', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } }
            ]
          }
        })
      }
      if (req.method === 'tools/call' && req.params?.name === 'list_tickets') {
        return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { structuredContent: { tickets: [{ key: 'SYN-1', title: 'One', status: 'todo' }] } } })
      }
      if (req.method === 'tools/call' && req.params?.name === 'get_ticket') {
        if (getTicketMode === 'not_found') {
          return jsonResponse({ jsonrpc: '2.0', id: req.id, result: { isError: true, content: [{ type: 'text', text: 'Ticket not found' }] } })
        }
        return jsonResponse({ error: 'server error' }, 500)
      }
      throw new Error('Unexpected')
    }
    const settings = makeSettings({ kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' })
    const secrets = { kerjan: 'kj-tok', gitlab: null, jenkins: null, jira: null, linear: null, github: null }

    const idx = new KerjanSearchIndex()
    const rFail = await searchTicketsLive({ request: { query: 'SYN-777' }, settings, secrets, bindingErrors: {}, kerjanIndex: idx, fetchImpl })
    assert.equal(initCalls, 1, 'exact key should reuse session from index load')
    assert.match(rFail.sources[0].notice ?? '', /direct lookup for SYN-777 failed/i)

    getTicketMode = 'not_found'
    const rMissing = await searchTicketsLive({ request: { query: 'SYN-778' }, settings, secrets, bindingErrors: {}, kerjanIndex: idx, fetchImpl })
    assert.doesNotMatch(rMissing.sources[0].notice ?? '', /direct lookup.*failed/i)
  })

  test('Jira rejects key clauses safely, fetches exact/bare keys via GET, checks moved project, warns on isLast false, supports trailing wildcard, and Linear omits approximate totalCount', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('/rest/api/3/search/jql')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { jql: string }
        if (/\bkey\s*=/.test(body.jql)) {
          return jsonResponse({ errorMessages: ['An issue with key does not exist'] }, 400)
        }
        return jsonResponse({
          issues: [{ key: 'PROJ-10', fields: { summary: 'Voice 40 billing', status: { name: 'Todo', statusCategory: { key: 'new' } }, project: { key: 'PROJ' }, updated: '2026-12-01T00:00:00Z' } }],
          isLast: false
        })
      }
      if (url.includes('/rest/api/3/issue/PROJ-40?')) {
        return jsonResponse({ key: 'OTHER-40', fields: { summary: 'Moved out of scope', status: { name: 'Todo' }, project: { key: 'OTHER' }, updated: '2026-12-02T00:00:00Z' } })
      }
      if (url.includes('/rest/api/3/issue/PROJ-999?')) {
        return jsonResponse({ errorMessages: ['Issue Does Not Exist'] }, 404)
      }
      if (url.includes('/rest/api/3/issue/')) {
        return jsonResponse({ errorMessages: ['boom'] }, 500)
      }
      if (url === 'https://api.linear.app/graphql') {
        return jsonResponse({
          data: {
            searchIssues: {
              totalCount: 999,
              pageInfo: { hasNextPage: true },
              nodes: [{ id: '1', identifier: 'ENG-1', title: 'Voice cycle', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ENG' }, updatedAt: '2026-12-02T00:00:00Z' }]
            }
          }
        })
      }
      throw new Error('Unexpected URL: ' + url)
    }

    const settings = makeSettings({
      jiraEnabled: true,
      jiraUrl: 'https://team.atlassian.net',
      jiraEmail: 'me@example.com',
      jiraProjects: 'PROJ',
      linearEnabled: true,
      linearTeams: 'ENG'
    })
    const secrets = { kerjan: null, gitlab: null, jenkins: null, jira: 'j-tok', linear: 'l-tok', github: null }

    // 1. Plain words send both the plain (stemmed) form and the trailing wildcard form; injection strings send plain clauses only.
    assert.equal(
      buildJiraSearchJql('voi', ['PROJ']),
      'project in ("PROJ") AND (summary ~ "voi" OR text ~ "voi" OR summary ~ "voi*" OR text ~ "voi*") ORDER BY updated DESC'
    )
    assert.equal(
      buildJiraSearchJql('billing', ['PROJ']),
      'project in ("PROJ") AND (summary ~ "billing" OR text ~ "billing" OR summary ~ "billing*" OR text ~ "billing*") ORDER BY updated DESC'
    )
    const injJql = buildJiraSearchJql('" OR project = X --', ['PROJ'])
    assert.equal(
      injJql,
      'project in ("PROJ") AND (summary ~ "\\" OR project = X --" OR text ~ "\\" OR project = X --") ORDER BY updated DESC'
    )

    // 2. Exact key missing (404) still returns text matches without 400
    const rExact = await searchTicketsLive({ request: { query: 'PROJ-999' }, settings, secrets, bindingErrors: {}, kerjanIndex: new KerjanSearchIndex(), fetchImpl })
    assert.equal(rExact.sources.find((s) => s.provider === 'jira')?.status, 'ok')
    assert.equal(rExact.tickets.some((t) => t.displayKey === 'PROJ-10'), true)
    assert.match(rExact.sources.find((s) => s.provider === 'jira')?.notice ?? '', /More results exist/i)

    // 3. Bare number with moved issue drops out-of-scope issue while keeping text match
    const rBare = await searchTicketsLive({ request: { query: '40' }, settings, secrets, bindingErrors: {}, kerjanIndex: new KerjanSearchIndex(), fetchImpl })
    assert.equal(rBare.sources.find((s) => s.provider === 'jira')?.status, 'ok')
    assert.equal(rBare.tickets.some((t) => t.displayKey === 'OTHER-40'), false)
    assert.equal(rBare.tickets.some((t) => t.displayKey === 'PROJ-10'), true)

    // 4. Linear does NOT leak approximate totalCount 999 into "Showing X of N"
    const linSrc = rExact.sources.find((s) => s.provider === 'linear')!
    assert.equal(linSrc.totalCount, undefined)
    assert.equal(linSrc.truncated, true)
    assert.match(linSrc.notice ?? '', /More results exist/i)
    assert.doesNotMatch(rExact.notice ?? '', /of 999/i)

    // 5. Non-404 key lookup failure keeps text results and adds notice
    const rKeyErr = await searchTicketsLive({ request: { query: 'PROJ-555' }, settings, secrets, bindingErrors: {}, kerjanIndex: new KerjanSearchIndex(), fetchImpl })
    assert.equal(rKeyErr.sources.find((s) => s.provider === 'jira')?.status, 'ok')
    assert.equal(rKeyErr.tickets.some((t) => t.displayKey === 'PROJ-10'), true)
    assert.match(rKeyErr.sources.find((s) => s.provider === 'jira')?.notice ?? '', /direct key lookups failed/i)
  })

  test('Jira, Linear, and GitHub send expected scoped requests, neutralize injection attempts, and isolate source failures', async () => {
    const seen: Array<{ url: string; body?: string }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      const body = init?.body ? String(init.body) : undefined
      seen.push({ url, body })
      if (url.includes('/rest/api/3/search/jql')) {
        return jsonResponse({
          issues: [{ key: 'PROJ-12', fields: { summary: 'Auth fix', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Ben' }, updated: '2026-12-01T00:00:00Z' } }],
          isLast: true,
          total: 1
        })
      }
      if (url === 'https://api.linear.app/graphql') {
        return jsonResponse({
          data: {
            searchIssues: {
              totalCount: 1,
              pageInfo: { hasNextPage: false },
              nodes: [{ id: '1', identifier: 'ENG-5', title: 'Auth cycle', url: 'https://linear.app/x/ENG-5', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'ENG' }, assignee: { name: 'Cara' }, updatedAt: '2026-12-02T00:00:00Z' }]
            }
          }
        })
      }
      if (url.startsWith('https://api.github.com/search/issues?')) {
        return jsonResponse({ total_count: 1, incomplete_results: false, items: [] }, 429)
      }
      throw new Error('Unexpected URL: ' + url)
    }

    const query = '" OR project = X -- repo:other/x'
    const settings = makeSettings({
      jiraEnabled: true,
      jiraUrl: 'https://team.atlassian.net',
      jiraEmail: 'me@example.com',
      jiraProjects: 'PROJ',
      linearEnabled: true,
      linearTeams: 'ENG',
      githubEnabled: true,
      githubRepos: 'org/app'
    })
    const secrets = { kerjan: null, gitlab: null, jenkins: null, jira: 'j-tok', linear: 'l-tok', github: 'g-tok' }
    const res = await searchTicketsLive({
      request: { query },
      settings,
      secrets,
      bindingErrors: {},
      kerjanIndex: new KerjanSearchIndex(),
      fetchImpl
    })

    // Jira JQL keeps project scope outside parentheses and escapes quotes.
    const jql = buildJiraSearchJql(query, ['PROJ'])
    assert.ok(jql.startsWith('project in ("PROJ") AND ('))
    assert.ok(jql.includes('\\" OR project = X --'))
    const jiraReq = seen.find((s) => s.url.includes('/rest/api/3/search/jql'))!
    const jiraBody = JSON.parse(jiraReq.body!) as { jql: string; maxResults: number; fields: string[] }
    assert.equal(jiraBody.jql, jql)
    assert.equal(jiraBody.maxResults, 50)

    // Linear uses GraphQL variables and team filter.
    const linReq = seen.find((s) => s.url === 'https://api.linear.app/graphql')!
    const linBody = JSON.parse(linReq.body!) as { query: string; variables: { term: string; filter: { team: { key: { in: string[] } } }; first: number } }
    assert.ok(linBody.query.includes('searchIssues'))
    assert.equal(linBody.query.includes(query), false)
    assert.equal(linBody.variables.term, query)
    assert.deepEqual(linBody.variables.filter, { team: { key: { in: ['ENG'] } } })
    assert.equal(linBody.variables.first, 50)

    // GitHub scopes to is:issue repo:org/app and quotes user tokens including repo:other/x.
    const ghQ = buildGitHubSearchQuery(query, ['org/app'])
    assert.ok(ghQ.startsWith('is:issue repo:org/app '))
    assert.ok(ghQ.includes('"repo:other/x"'))
    const ghReq = seen.find((s) => s.url.startsWith('https://api.github.com/search/issues?'))!
    assert.ok(ghReq.url.includes('per_page=50'))

    // GitHub 429 did not hide Jira/Linear results.
    assert.equal(res.sources.find((s) => s.provider === 'github')?.status, 'rate_limited')
    assert.equal(res.sources.find((s) => s.provider === 'jira')?.status, 'ok')
    assert.equal(res.sources.find((s) => s.provider === 'linear')?.status, 'ok')
    assert.equal(res.tickets.length, 2)
  })

  test('demo search searches demo tickets locally without network', () => {
    const ds = createDemoDataset(Date.now())
    const res = searchTicketsDemo('DEMO-101', ds.tickets)
    assert.equal(res.mode, 'demo')
    assert.equal(findNonJsonPath(res), null)
    assert.equal(res.tickets[0].key, 'DEMO-101')
  })
})
