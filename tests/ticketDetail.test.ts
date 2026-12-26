import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS } from '../src/protocol'
import { TicketDetailCache, fetchLiveTicketDetail } from '../src/core/ticketDetail'
import { adfToText } from '../src/providers/jira'

const LONG_DESC = `Line 1\n${'D'.repeat(1100)}\nLine 3`
const LONG_COMMENT = `Start\n${'C'.repeat(1300)}\nEnd`

describe('full ticket detail fetchers (read-only)', () => {
  test('Jira adfToText preserves lists, line breaks, links, and mentions as plain text', () => {
    const adf = {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'mention', attrs: { text: '@Alex' } },
            { type: 'text', text: ' see ' },
            { type: 'text', text: 'spec', marks: [{ type: 'link', attrs: { href: 'https://example.invalid/spec' } }] },
            { type: 'hardBreak' },
            { type: 'text', text: 'Second line' }
          ]
        },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'alpha' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'beta' }] }] }
          ]
        },
        {
          type: 'orderedList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] }
          ]
        }
      ]
    }
    const text = adfToText(adf)
    assert.ok(text.includes('Hello @Alex see spec (https://example.invalid/spec)\nSecond line'))
    assert.ok(text.includes('- alpha\n- beta'))
    assert.ok(text.includes('1. one\n2. two'))
  })

  test('Kerjan detail returns full description/comments, member names, redacts tokens, calls no write tool, and reports cap', async () => {
    const calls: string[] = []
    const token = 'kj-secret-token-value-123456'
    const fetchImpl: typeof fetch = async (_url, init) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string; params?: { name?: string } }
      calls.push(req.params?.name ?? req.method)
      if (req.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }), { status: 200 })
      }
      if (req.method === 'tools/list') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: {
            tools: [
              { name: 'list_members', inputSchema: { properties: {} } },
              { name: 'get_ticket', inputSchema: { properties: { key: { type: 'string' } }, additionalProperties: false } }
            ]
          }
        }), { status: 200 })
      }
      if (req.params?.name === 'list_members') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { structuredContent: { members: [{ id: 10, name: 'Sarah Chen <sarah@example.invalid>' }] } }
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          structuredContent: {
            ticket: {
              key: 'DEMO-1',
              description: `${LONG_DESC}\nAuthorization: Bearer ${token}`,
              url: 'https://kerjan.example.invalid/tickets/DEMO-1',
              updated_at: '2026-12-26T10:00:00Z'
            },
            comments: [
              { id: 2, author_id: 10, body: 'newer comment', created_at: '2026-12-26T09:00:00Z' },
              { id: 1, author_id: 10, body: `${LONG_COMMENT} ${token}`, created_at: '2026-12-26T08:00:00Z' },
              { id: 3, author_id: 10, body: 'newest comment', created_at: '2026-12-26T10:00:00Z' }
            ]
          }
        }
      }), { status: 200 })
    }

    const res = await fetchLiveTicketDetail({
      request: { ticketKey: 'DEMO-1', provider: 'kerjan' },
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kerjan.example.invalid/mcp' },
      secrets: { kerjan: token, gitlab: null, jenkins: null, jira: null, linear: null, github: null },
      maxComments: 2,
      fetchImpl
    })
    assert.equal(res.ok, true)
    assert.ok(calls.every((c) => !/move_task|add_comment|update_ticket|set_estimate|set_assignee/.test(c)))
    assert.ok((res.description ?? '').length > 1000)
    assert.equal((res.description ?? '').includes(token), false)
    assert.equal(res.comments?.length, 2)
    assert.equal(res.comments?.[0].id, '1')
    assert.ok((res.comments?.[0].body ?? '').length > 1200)
    assert.equal((res.comments?.[0].body ?? '').includes(token), false)
    assert.equal(res.comments?.[0].author.includes('@'), false)
    assert.equal(res.truncated, true)
    assert.match(res.truncatedMessage ?? '', /Showing 2 of 3 comments\. 1 is not shown\./i)
    assert.match(res.truncatedMessage ?? '', /Open in Kerjan/i)
  })

  test('Jira detail paginates comments oldest-first, renders ADF, strips emails, and reports cap', async () => {
    const pages: string[] = []
    const token = 'jira-secret-tok-987654'
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      pages.push(url)
      if (url.includes('/comment?')) {
        if (url.includes('startAt=0')) {
          return new Response(JSON.stringify({
            startAt: 0,
            maxResults: 1,
            total: 3,
            comments: [{
              id: 'c1',
              author: { displayName: 'Rachel Park (rachel@example.invalid)' },
              created: '2026-12-26T08:00:00Z',
              body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: `${LONG_COMMENT} ${token}` }] }] }
            }]
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          startAt: 1,
          maxResults: 1,
          total: 3,
          comments: [{
            id: 'c2',
            author: { displayName: 'Dan Patel' },
            created: '2026-12-26T09:00:00Z',
            body: { type: 'doc', version: 1, content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item one' }] }] }] }] }
          }]
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        fields: {
          updated: '2026-12-26T09:30:00Z',
          description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: LONG_DESC }] }] }
        }
      }), { status: 200 })
    }

    const res = await fetchLiveTicketDetail({
      request: { ticketKey: 'JIRA:SYN-7', provider: 'jira' },
      settings: { ...DEFAULT_SETTINGS, jiraEnabled: true, jiraUrl: 'https://team.atlassian.net', jiraEmail: 'reader@example.invalid', jiraProjects: 'SYN' },
      secrets: { kerjan: null, gitlab: null, jenkins: null, jira: token, linear: null, github: null },
      maxPages: 2,
      maxComments: 2,
      fetchImpl
    })
    assert.equal(res.ok, true)
    assert.ok(pages.length === 3)
    assert.ok((res.description ?? '').length > 1000)
    assert.equal(res.comments?.length, 2)
    assert.equal(res.comments?.[0].author.includes('@'), false)
    assert.equal(res.comments?.[0].body.includes(token), false)
    assert.ok(res.comments?.[1].body.includes('- item one'))
    assert.equal(res.truncated, true)
    assert.match(res.truncatedMessage ?? '', /Showing 2 of 3 comments\. 1 is not shown\./i)
    assert.match(res.truncatedMessage ?? '', /Open in Jira/i)
  })

  test('Linear detail paginates via cursor, redacts tokens, and surfaces cap notice', async () => {
    const token = 'lin_api_synth_secret_12345'
    let page = 0
    const fetchImpl: typeof fetch = async () => {
      page += 1
      if (page === 1) {
        return new Response(JSON.stringify({
          data: {
            issue: {
              url: 'https://linear.app/demo/issue/ENG-42',
              updatedAt: '2026-12-26T09:00:00Z',
              description: LONG_DESC,
              comments: {
                pageInfo: { hasNextPage: true, endCursor: 'cur-1' },
                nodes: [{ id: 'lc1', body: `${LONG_COMMENT} ${token}`, createdAt: '2026-12-26T08:00:00Z', user: { name: 'Dan Patel <dan@example.invalid>' } }]
              }
            }
          }
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        data: {
          issue: {
            url: 'https://linear.app/demo/issue/ENG-42',
            updatedAt: '2026-12-26T09:00:00Z',
            description: LONG_DESC,
            comments: {
              pageInfo: { hasNextPage: true, endCursor: 'cur-2' },
              nodes: [{ id: 'lc2', body: 'second page', createdAt: '2026-12-26T09:00:00Z', user: { name: 'Sarah Chen' } }]
            }
          }
        }
      }), { status: 200 })
    }

    const res = await fetchLiveTicketDetail({
      request: { ticketKey: 'LINEAR:ENG-42', provider: 'linear' },
      settings: { ...DEFAULT_SETTINGS, linearEnabled: true, linearTeams: 'ENG' },
      secrets: { kerjan: null, gitlab: null, jenkins: null, jira: null, linear: token, github: null },
      maxPages: 2,
      fetchImpl
    })
    assert.equal(res.ok, true)
    assert.equal(page, 2)
    assert.ok((res.description ?? '').length > 1000)
    assert.equal(res.comments?.length, 2)
    assert.equal(res.comments?.[0].body.includes(token), false)
    assert.equal(res.comments?.[0].author.includes('@'), false)
    assert.equal(res.truncated, true)
    assert.match(res.truncatedMessage ?? '', /Showing 2 comments\. More exist but are not shown\./i)
    assert.match(res.truncatedMessage ?? '', /Open in Linear/i)
  })

  test('GitHub detail paginates via Link header, marks read-only, handles errors cleanly, and caches per token', async () => {
    const token = 'ghp_synthDetailToken0123456789'
    let callCount = 0
    const fetchImpl: typeof fetch = async (input) => {
      callCount += 1
      const url = String(input)
      if (!url.includes('/comments')) {
        return new Response(JSON.stringify({
          body: LONG_DESC,
          html_url: 'https://github.com/example/synthetic-service/issues/18',
          updated_at: '2026-12-26T10:00:00Z',
          comments: 3
        }), { status: 200 })
      }
      if (url.includes('page=1')) {
        return new Response(JSON.stringify([
          { id: 1, body: `${LONG_COMMENT} ${token}`, created_at: '2026-12-26T08:00:00Z', user: { login: 'octo-reporter' } }
        ]), { status: 200, headers: { Link: '<https://api.github.com/repos/example/synthetic-service/issues/18/comments?per_page=100&page=2>; rel="next"' } })
      }
      return new Response(JSON.stringify([
        { id: 2, body: 'page two', created_at: '2026-12-26T09:00:00Z', user: { login: 'octo-dev' } }
      ]), { status: 200, headers: { Link: '<https://api.github.com/repos/example/synthetic-service/issues/18/comments?per_page=100&page=3>; rel="next"' } })
    }

    const cache = new TicketDetailCache()
    const res = await fetchLiveTicketDetail({
      request: { ticketKey: 'GH:example/synthetic-service#18', provider: 'github' },
      settings: { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/synthetic-service' },
      secrets: { kerjan: null, gitlab: null, jenkins: null, jira: null, linear: null, github: token },
      cache,
      maxPages: 2,
      fetchImpl
    })
    assert.equal(res.ok, true)
    assert.equal(res.commentsReadOnly, true)
    assert.ok((res.description ?? '').length > 1000)
    assert.equal(res.comments?.length, 2)
    assert.equal(res.comments?.[0].body.includes(token), false)
    assert.equal(res.truncated, true)
    assert.match(res.truncatedMessage ?? '', /Open in GitHub/i)

    // Cached hit makes zero extra fetches.
    const beforeCached = callCount
    const cached = await fetchLiveTicketDetail({
      request: { ticketKey: 'GH:example/synthetic-service#18', provider: 'github' },
      settings: { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/synthetic-service' },
      secrets: { kerjan: null, gitlab: null, jenkins: null, jira: null, linear: null, github: token },
      cache,
      fetchImpl
    })
    assert.equal(cached.ok, true)
    assert.equal(callCount, beforeCached)

    // Error returns ok: false cleanly without throwing.
    const errRes = await fetchLiveTicketDetail({
      request: { ticketKey: 'GH:example/synthetic-service#99', provider: 'github' },
      settings: { ...DEFAULT_SETTINGS, githubEnabled: true, githubRepos: 'example/synthetic-service' },
      secrets: { kerjan: null, gitlab: null, jenkins: null, jira: null, linear: null, github: token },
      fetchImpl: async () => new Response('not found', { status: 404 })
    })
    assert.equal(errRes.ok, false)
    assert.match(errRes.message ?? '', /not found/i)
  })

  test('Demo Edit ticket description matches full Demo detail description', async () => {
    const { createDemoTicketDetail } = await import('../src/core/ticketDetail')
    const { DemoTicketWriteStore } = await import('../src/core/ticketWrites')
    const store = new DemoTicketWriteStore()
    const editSnap = store.getOrSeed('DEMO-101', 'kerjan')
    const detail = createDemoTicketDetail('DEMO-101', 'kerjan', undefined)
    assert.equal(editSnap.description, detail.description)
    assert.ok(editSnap.description.length > 800)
  })
})
