import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { canonicalTicketKey, githubTicketKey, jiraTicketKey, linearTicketKey, nativeTrackerKey, providerOfTicketKey } from '../src/core/keys'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import { ProviderHttpError, parseRateLimitResetMs } from '../src/providers/http'
import { adfToText, fetchJira, parseJiraProjects, validateJiraConfig } from '../src/providers/jira'
import { fetchLinear, validateLinearConfig } from '../src/providers/linear'
import { GitHubRepoCache, discoverGitHubRepos, fetchGitHub, parseGitHubRepos, testGitHubConnection, validateGitHubConfig } from '../src/providers/github'
import { fetchGitLab } from '../src/providers/gitlab'
import { fetchJenkins } from '../src/providers/jenkins'
import { correlateData } from '../src/core/correlate'

const base = (over: Partial<DeliverySettings>): DeliverySettings => ({ ...DEFAULT_SETTINGS, ...over })

describe('tracker ticket keys', () => {
  test('namespaces Jira, Linear and GitHub keys so plain Kerjan-shaped keys cannot collide', () => {
    assert.equal(jiraTicketKey(' syn-7 '), 'JIRA:SYN-7')
    assert.equal(linearTicketKey('eng-42'), 'LINEAR:ENG-42')
    assert.equal(githubTicketKey('Example/Synthetic-Service', 18), 'GH:example/synthetic-service#18')
    assert.equal(providerOfTicketKey('JIRA:SYN-7'), 'jira')
    assert.equal(providerOfTicketKey('LINEAR:ENG-42'), 'linear')
    assert.equal(providerOfTicketKey('GH:contoh/layanan#18'), 'github')
    assert.equal(providerOfTicketKey('ABC-12'), 'kerjan')
    assert.equal(nativeTrackerKey('JIRA:SYN-7'), 'SYN-7')
    assert.equal(nativeTrackerKey('GH:contoh/layanan#18'), null)
  })
})

describe('tracker configuration validators', () => {
  test('Jira requires a Jira Cloud URL, an email, projects and a token; Data Center is rejected', () => {
    const good = base({ jiraUrl: 'https://nama-situs.atlassian.net', jiraEmail: 'pembaca@example.invalid', jiraProjects: 'SYN' })
    assert.equal(validateJiraConfig(good, true).ok, true)
    assert.equal(validateJiraConfig(good, false).ok, false)
    assert.equal(validateJiraConfig({ ...good, jiraUrl: 'https://jira.example.invalid' }, true).ok, false)
    assert.equal(validateJiraConfig({ ...good, jiraProjects: '' }, true).ok, false)
  })

  test('Linear and GitHub validate scopes and require at least one enabled GitHub feature', () => {
    assert.equal(validateLinearConfig(base({ linearTeams: 'ENG' }), true).ok, true)
    assert.equal(validateLinearConfig(base({ linearTeams: '' }), true).ok, false)
    assert.equal(validateGitHubConfig(base({ githubRepos: 'example/synthetic-service' }), true).ok, true)
    assert.equal(validateGitHubConfig(base({ githubRepos: '' }), true).ok, true)
    assert.equal(validateGitHubConfig(base({ githubRepos: 'bukan-repo' }), true).ok, false)
    assert.equal(
      validateGitHubConfig(
        base({ githubRepos: '', githubIssuesEnabled: false, githubPullsEnabled: false, githubActionsEnabled: false }),
        true
      ).ok,
      false
    )
    assert.equal(
      validateGitHubConfig(
        base({ githubRepos: '', githubIssuesEnabled: false, githubPullsEnabled: true, githubActionsEnabled: false }),
        true
      ).ok,
      true
    )
  })

  test('scope parsers normalise case, drop empties and enforce per-tracker caps', () => {
    assert.deepEqual(parseJiraProjects('syn, LAY,'), ['SYN', 'LAY'])
    assert.deepEqual(parseGitHubRepos('contoh/a, contoh/b'), ['contoh/a', 'contoh/b'])
    assert.ok(parseJiraProjects(Array.from({ length: 20 }, (_, i) => `P${i}`).join(',')).length <= 10)
  })
})

describe('shared helpers', () => {
  test('ADF comment bodies are flattened to plain text', () => {
    const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Halo tim' }] }] }
    assert.ok(adfToText(adf).includes('Halo tim'))
  })

  test('GitHub exhausted rate limit yields a reset delay from x-ratelimit-reset', () => {
    const reset = Math.floor(Date.now() / 1000) + 30
    const ms = parseRateLimitResetMs(new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }))
    assert.ok(ms !== undefined && ms > 20_000 && ms <= 31_000, `got ${ms}`)
    assert.equal(parseRateLimitResetMs(new Headers({ 'x-ratelimit-remaining': '12', 'x-ratelimit-reset': String(reset) })), undefined)
  })
})

describe('GitHub Issues fetch', () => {
  test('skips pull requests and drops comments that belong to them', async () => {
    const issueUrl = (n: number) => `https://api.github.com/repos/example/synthetic-service/issues/${n}`
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/issues/comments')
        ? [
            { id: 901, issue_url: issueUrl(18), body: 'Komentar issue', updated_at: new Date().toISOString(), user: { login: 'pembaca' } },
            { id: 902, issue_url: issueUrl(19), body: 'Komentar PR', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }
          ]
        : [
            { id: 1018, number: 18, title: 'Issue sintetis', state: 'open', html_url: 'https://github.example.invalid/example/synthetic-service/issues/18', updated_at: new Date().toISOString(), user: { login: 'pembaca' } },
            { id: 1019, number: 19, title: 'PR sintetis', state: 'open', pull_request: {}, html_url: 'https://github.example.invalid/example/synthetic-service/pull/19', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }
          ]
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    const result = await fetchGitHub({
      settings: base({ githubEnabled: true, githubRepos: 'example/synthetic-service' }),
      token: 'token-sintetis-uji',
      fetchImpl
    })
    assert.deepEqual(result.tickets.map((t) => t.key), ['GH:example/synthetic-service#18'])
    assert.ok(result.events.every((e) => e.ticketKey !== 'GH:example/synthetic-service#19'))
    assert.ok(result.events.some((e) => e.ticketKey === 'GH:example/synthetic-service#18'))
  })
})

describe('correlation across trackers', () => {
  const now = Date.now()
  const ticket = (key: string, title: string) => ({
    key, title, state: 'Open', tone: 'blue', repo: '', updatedAt: now, url: ''
  })
  const event = (id: string, provider: string, ticketKey: string | null, body: string) => ({
    id, provider, ticketKey, kind: 'comment', title: 'Komentar', author: 'pembaca', subtitle: 's', body, timestamp: now, url: ''
  })
  const common = { followedKeys: new Set<string>(), existingUnreadById: new Map<string, boolean>(), baselineDone: new Set<string>() }

  test('a plain mention of a key shared by Jira and Linear is ambiguous, not silently attached', () => {
    const res = correlateData({
      ...common,
      rawTickets: [ticket('JIRA:ABC-12', 'Tiket Jira'), ticket('LINEAR:ABC-12', 'Tiket Linear')],
      rawEvents: [event('e1', 'gitlab', null, 'Perbaiki ABC-12')]
    } as never)
    assert.equal(res.events[0].correlation.status, 'ambigu')
  })

  test('a Jira event keeps its namespaced ticket key and resolves as matched', () => {
    const res = correlateData({
      ...common,
      rawTickets: [ticket('JIRA:ABC-12', 'Tiket Jira')],
      rawEvents: [event('e2', 'jira', 'JIRA:ABC-12', 'Status berubah')]
    } as never)
    assert.equal(res.events[0].ticketKey, 'JIRA:ABC-12')
    assert.equal(res.events[0].correlation.status, 'cocok')
  })
})

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

describe('Jira Cloud fetch', () => {
  const settings = base({
    jiraEnabled: true,
    jiraUrl: 'https://nama-situs.atlassian.net',
    jiraEmail: 'pembaca@example.invalid',
    jiraProjects: 'SYN, LAY'
  })

  test('bounds the JQL to the scoped projects, uses Basic auth, follows nextPageToken and reads ADF comments', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const auths: string[] = []
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      auths.push(new Headers(init?.headers).get('authorization') ?? '')
      const page = bodies.length
      const issue = {
        key: page === 1 ? 'SYN-7' : 'LAY-3',
        fields: {
          summary: page === 1 ? 'Ekspor CSV' : 'Sinkron tagihan',
          status: { name: 'In progress', statusCategory: { key: 'indeterminate' } },
          updated: new Date(Date.now() - page * 1000).toISOString(),
          project: { key: page === 1 ? 'SYN' : 'LAY' },
          comment: {
            comments: [
              {
                id: `c${page}`,
                author: { displayName: 'Sarah' },
                updated: new Date().toISOString(),
                body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Catatan ADF' }] }] }
              }
            ]
          }
        }
      }
      return jsonResponse(
        page === 1 ? { issues: [issue], nextPageToken: 'halaman-2', isLast: false } : { issues: [issue], isLast: true }
      )
    }) as typeof fetch

    const result = await fetchJira({ settings, token: 'token-sintetis-uji', fetchImpl })
    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].jql, 'project in ("SYN", "LAY") AND assignee = currentUser() AND updated >= -7d ORDER BY updated DESC')
    assert.equal(bodies[0].maxResults, 25)
    assert.equal(bodies[1].nextPageToken, 'halaman-2')
    assert.ok(auths.every((a) => a.startsWith('Basic ')))
    assert.equal(Buffer.from(auths[0].slice(6), 'base64').toString(), 'pembaca@example.invalid:token-sintetis-uji')
    assert.deepEqual(result.tickets.map((t) => t.key), ['JIRA:SYN-7', 'JIRA:LAY-3'])
    assert.ok(result.events.some((e) => e.kind === 'comment' && e.body === 'Catatan ADF' && e.ticketKey === 'JIRA:SYN-7'))
  })

  test('stops after the page cap even when Jira keeps returning a token', async () => {
    let searchCalls = 0
    let myselfCalls = 0
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const u = String(input)
      if (u.endsWith('/rest/api/3/myself')) {
        myselfCalls++
        return jsonResponse({ accountId: 'acc-1', displayName: 'Reader' })
      }
      searchCalls++
      return jsonResponse({ issues: [], nextPageToken: `t${searchCalls}`, isLast: false })
    }) as typeof fetch
    const res = await fetchJira({ settings, token: 'token-sintetis-uji', fetchImpl })
    assert.equal(searchCalls, 2)
    assert.equal(myselfCalls, 1)
    assert.deepEqual(res.tickets, [])
  })

  test('detects failed auth on HTTP 200 via X-Seraph-LoginReason and /myself fallback without echoing token or email', async () => {
    const token = 'jira_synth_secret_999'
    const email = 'secret-user@example.invalid'
    const s = { ...settings, jiraEmail: email }

    for (const reason of ['AUTHENTICATED_FAILED', 'AUTHENTICATION_DENIED']) {
      const fetchImpl = (async () =>
        jsonResponse({ issues: [], isLast: true }, 200, { 'x-seraph-loginreason': reason })) as typeof fetch
      const err = await fetchJira({ settings: s, token, fetchImpl }).catch((e: unknown) => e) as Error
      assert.match(err.message, /Jira authentication failed.*email.*classic unscoped API token.*scoped tokens are not supported/i)
      assert.equal(err.message.includes(token), false)
      assert.equal(err.message.includes(email), false)
    }

    // Empty 200 without header triggers GET /rest/api/3/myself; 401/403 becomes auth error.
    for (const myselfStatus of [401, 403]) {
      const seen: string[] = []
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const u = String(input)
        seen.push(u)
        if (u.endsWith('/rest/api/3/myself')) return new Response(`denied ${token} ${email}`, { status: myselfStatus })
        return jsonResponse({ issues: [], isLast: true })
      }) as typeof fetch
      const err = await fetchJira({ settings: s, token, fetchImpl }).catch((e: unknown) => e) as Error
      assert.equal(seen.some((u) => u === 'https://nama-situs.atlassian.net/rest/api/3/myself'), true)
      assert.match(err.message, /Jira authentication failed.*scoped tokens are not supported/i)
      assert.equal(err.message.includes(token), false)
      assert.equal(err.message.includes(email), false)
    }

    // Valid login with genuinely zero issues still succeeds cleanly.
    const okRes = await fetchJira({
      settings: s,
      token,
      fetchImpl: (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/rest/api/3/myself')) return jsonResponse({ accountId: 'acc-ok' })
        return jsonResponse({ issues: [], isLast: true })
      }) as typeof fetch
    })
    assert.deepEqual(okRes.tickets, [])

    // HTTP 200 /myself with HTML, empty body, missing accountId, or blank accountId must fail safely.
    const invalidMyselfBodies: Array<() => Response> = [
      () => new Response('<html><body>SSO login</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      () => new Response('', { status: 200 }),
      () => jsonResponse({ displayName: 'No id' }),
      () => jsonResponse({ accountId: '   ' })
    ]
    for (const makeMe of invalidMyselfBodies) {
      const err = await fetchJira({
        settings: s,
        token,
        fetchImpl: (async (input: RequestInfo | URL) => {
          if (String(input).endsWith('/rest/api/3/myself')) return makeMe()
          return jsonResponse({ issues: [], isLast: true })
        }) as typeof fetch
      }).catch((e: unknown) => e) as Error
      assert.equal(err.message, 'Jira: the response is not valid.')
    }
  })

  test('rejects HTTP 200 bodies missing an issues array and HTML bodies with a controlled error', async () => {
    const cases = [
      () => jsonResponse({ foo: 1 }),
      () => new Response('<html><body>Sign in</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    ]
    for (const makeRes of cases) {
      const err = await fetchJira({
        settings,
        token: 'token-sintetis-uji',
        fetchImpl: (async () => makeRes()) as typeof fetch
      }).catch((e: unknown) => e) as Error
      assert.equal(err.message, 'Jira: the response is not valid.')
    }
  })

  test('sorts comments by created descending before taking 5 newest and converts mention, emoji, and hardBreak ADF nodes', async () => {
    const commentsNewestFirst = Array.from({ length: 8 }, (_, idx) => {
      const num = 8 - idx // 8,7,6,5,4,3,2,1 (newest first!)
      return {
        id: `c${num}`,
        author: { displayName: 'Reviewer' },
        created: new Date(Date.parse('2026-12-20T00:00:00Z') + num * 60_000).toISOString(),
        body: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: `Msg ${num} ` },
                { type: 'mention', attrs: { text: '@Alex' } },
                { type: 'hardBreak' },
                { type: 'emoji', attrs: { text: '✅', shortName: ':white_check_mark:' } },
                { type: 'emoji', attrs: { shortName: ':rocket:' } }
              ]
            }
          ]
        }
      }
    })
    const res = await fetchJira({
      settings,
      token: 'token-sintetis-uji',
      fetchImpl: (async () =>
        jsonResponse({
          issues: [
            {
              key: 'SYN-10',
              fields: {
                summary: 'Order test',
                status: { name: 'Open', statusCategory: { key: 'new' } },
                updated: '2026-12-20T01:00:00Z',
                project: { key: 'SYN' },
                comment: { comments: commentsNewestFirst }
              }
            }
          ],
          isLast: true
        })) as typeof fetch
    })
    const ids = res.events.filter((e) => e.kind === 'comment').map((e) => e.id.split(':').pop()).sort()
    assert.deepEqual(ids, ['c4', 'c5', 'c6', 'c7', 'c8'], 'must keep the 5 newest comments even when returned newest-first')
    const sample = res.events.find((e) => e.id.endsWith(':c8'))!
    assert.equal(sample.body, 'Msg 8 @Alex\n✅:rocket:')
  })
})

describe('Linear fetch rate limits and errors', () => {
  const settings = base({ linearEnabled: true, linearTeams: 'ENG' })
  const rateLimitBody = { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }

  test('a GraphQL RATELIMITED error inside HTTP 400 is a 429 that honours Retry-After', async () => {
    const fetchImpl = (async () =>
      jsonResponse(rateLimitBody, 400, { 'retry-after': '45' })) as typeof fetch
    const err = await fetchLinear({ settings, token: 'lin_api_sintetis', fetchImpl }).catch((e: unknown) => e)
    assert.ok(err instanceof ProviderHttpError)
    assert.equal((err as ProviderHttpError).status, 429)
    assert.equal((err as ProviderHttpError).retryAfterMs, 45_000)
  })

  test('without Retry-After the rate-limit fallback is 60 seconds', async () => {
    const fetchImpl = (async () => jsonResponse(rateLimitBody, 400)) as typeof fetch
    const err = await fetchLinear({ settings, token: 'lin_api_sintetis', fetchImpl }).catch((e: unknown) => e)
    assert.ok(err instanceof ProviderHttpError)
    assert.equal((err as ProviderHttpError).retryAfterMs, 60_000)
  })

  test('other GraphQL errors stay generic and never echo the API key', async () => {
    const token = 'lin_api_sintetis_rahasia'
    const fetchImpl = (async () =>
      jsonResponse({ errors: [{ message: `Akses ditolak untuk ${token}` }] }, 400)) as typeof fetch
    const err = await fetchLinear({ settings, token, fetchImpl }).catch((e: unknown) => e) as Error
    assert.ok(!(err instanceof ProviderHttpError))
    assert.ok(err.message.startsWith('Linear:'))
    assert.ok(!err.message.includes(token))
  })

  test('pages with an end cursor and maps comments to their issue', async () => {
    const cursors: unknown[] = []
    const issue = (identifier: string) => ({
      identifier,
      title: `Judul ${identifier}`,
      updatedAt: new Date().toISOString(),
      url: `https://linear.app/contoh/issue/${identifier}`,
      state: { name: 'Mulai', type: 'started' },
      team: { key: 'ENG' },
      assignee: null,
      comments: { nodes: [{ id: `k-${identifier}`, body: 'Catatan', updatedAt: new Date().toISOString(), user: { name: 'Ben' } }] }
    })
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const vars = (JSON.parse(String(init?.body)) as { variables: { after: unknown } }).variables
      cursors.push(vars.after)
      return vars.after == null
        ? jsonResponse({ data: { issues: { nodes: [issue('ENG-1')], pageInfo: { hasNextPage: true, endCursor: 'kursor-2' } } } })
        : jsonResponse({ data: { issues: { nodes: [issue('ENG-2')], pageInfo: { hasNextPage: false, endCursor: null } } } })
    }) as typeof fetch
    const result = await fetchLinear({ settings, token: 'lin_api_sintetis', fetchImpl })
    assert.deepEqual(cursors, [null, 'kursor-2'])
    assert.deepEqual(result.tickets.map((t) => t.key), ['LINEAR:ENG-1', 'LINEAR:ENG-2'])
    assert.ok(result.events.some((e) => e.kind === 'comment' && e.ticketKey === 'LINEAR:ENG-2'))
  })
})

describe('GitHub scope validation and comment paging', () => {
  test('rejects dot segments and malformed owner/repo entries before any request', () => {
    for (const bad of ['contoh/.', 'contoh/..', '../layanan', 'contoh/a/b', 'contoh/layanan dua']) {
      assert.equal(validateGitHubConfig(base({ githubRepos: `example/synthetic-service, ${bad}` }), true).ok, false, bad)
    }
    assert.equal(validateGitHubConfig(base({ githubRepos: 'contoh/layanan.sintetis' }), true).ok, true)
  })

  test('a full first page of comments on other issues does not hide comments on the next page', async () => {
    const issueUrl = (n: number) => `https://api.github.com/repos/example/synthetic-service/issues/${n}`
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      const page = Number(url.searchParams.get('page') ?? '1')
      if (url.pathname.endsWith('/issues/comments')) {
        if (page === 1) {
          const filler = Array.from({ length: 30 }, (_, i) => ({
            id: 2000 + i, issue_url: issueUrl(99), body: 'Di luar siklus', updated_at: new Date().toISOString(), user: { login: 'x' }
          }))
          return jsonResponse(filler)
        }
        return jsonResponse([{ id: 3001, issue_url: issueUrl(18), body: 'Ada di halaman dua', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }])
      }
      return jsonResponse(page === 1
        ? [{ id: 1018, number: 18, title: 'Issue sintetis', state: 'open', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }]
        : [])
    }) as typeof fetch
    const result = await fetchGitHub({
      settings: base({ githubEnabled: true, githubRepos: 'example/synthetic-service' }),
      token: 'token-sintetis-uji',
      fetchImpl
    })
    assert.ok(result.events.some((e) => e.id === 'github:comment:example/synthetic-service:3001'))
    assert.ok(result.events.every((e) => e.ticketKey !== 'GH:example/synthetic-service#99'))
  })
})

describe('correlation of plain keys through the native index', () => {
  const now = Date.now()
  const ticket = (key: string) => ({ key, title: key, state: 'Open', tone: 'blue', repo: '', updatedAt: now, url: '' })
  const note = (id: string, provider: string, body: string) => ({
    id, provider, ticketKey: null, kind: 'note', title: 'Catatan', author: 'pembaca', subtitle: 's', body, timestamp: now, url: ''
  })
  const common = { followedKeys: new Set<string>(), existingUnreadById: new Map<string, boolean>(), baselineDone: new Set<string>() }

  test('a single Jira SYN-7 is matched from plain text', () => {
    const res = correlateData({ ...common, rawTickets: [ticket('JIRA:SYN-7')], rawEvents: [note('n1', 'gitlab', 'Perbaiki SYN-7')] } as never)
    assert.equal(res.events[0].ticketKey, 'JIRA:SYN-7')
    assert.equal(res.events[0].correlation.status, 'cocok')
  })

  test('Kerjan and Jira both holding ABC-12 make a plain mention ambiguous', () => {
    const res = correlateData({
      ...common,
      rawTickets: [ticket('ABC-12'), ticket('JIRA:ABC-12')],
      rawEvents: [note('n2', 'jenkins', 'Build untuk ABC-12 gagal')]
    } as never)
    assert.equal(res.events[0].correlation.status, 'ambigu')
    assert.equal(res.events[0].ticketKey, null)
  })

  test('an unknown plain key is never turned into a candidate ticket', () => {
    const res = correlateData({ ...common, rawTickets: [ticket('JIRA:SYN-7')], rawEvents: [note('n3', 'gitlab', 'Lihat XYZ-99')] } as never)
    assert.equal(res.tickets.some((t) => t.key.includes('XYZ-99')), false)
    assert.equal(res.events[0].correlation.status, 'belum_terhubung')
  })
})

describe('canonical GitHub ticket keys', () => {
  test('mis-cased GitHub keys normalise to one canonical key without changing the number', () => {
    assert.equal(canonicalTicketKey('GH:Example/Synthetic-Service#18'), 'GH:example/synthetic-service#18')
    assert.equal(canonicalTicketKey('jira:syn-7'), 'JIRA:SYN-7')
    assert.equal(canonicalTicketKey(' abc-12 '), 'ABC-12')
    assert.equal(githubTicketKey('Example/Synthetic-Service', 18), canonicalTicketKey('GH:EXAMPLE/synthetic-service#18'))
  })
})

describe('persisted tracker keys migrate to canonical form without losing links', () => {
  test('mis-cased follow and link keys fold into the canonical key and keep every link', async () => {
    const { normalizeLoadedState } = await import('../src/core/store')
    const link = (id: string, ticketKey: string) => ({
      id, ticketKey, kind: 'bot', targetId: 'bot-1', targetName: 'Delivery', chatId: 'chat-uji', chatTitle: 'Uji',
      messageId: `m-${id}`, targetConfirmed: true, linkedAt: 1
    })
    const state = normalizeLoadedState({
      followedKeys: ['GH:EXAMPLE/synthetic-service#18', 'GH:example/synthetic-service#18', 'jira:syn-7'],
      links: {
        'GH:EXAMPLE/synthetic-service#18': [link('a', 'GH:EXAMPLE/synthetic-service#18')],
        'GH:example/synthetic-service#18': [link('b', 'GH:example/synthetic-service#18')]
      }
    } as never)
    assert.deepEqual(state.followedKeys.sort(), ['GH:example/synthetic-service#18', 'JIRA:SYN-7'])
    const merged = state.links['GH:example/synthetic-service#18']
    assert.deepEqual(merged.map((l) => l.id).sort(), ['a', 'b'])
    assert.ok(merged.every((l) => l.ticketKey === 'GH:example/synthetic-service#18'))
    assert.equal(Object.keys(state.links).length, 1)
  })
})

// Real provider output: events come from fetchGitLab / fetchJenkins fixtures, not hand-written objects.
const GITLAB_SETTINGS = base({ gitlabEnabled: true, gitlabUrl: 'https://gitlab.com', gitlabProjects: 'grup/layanan-laporan' })
const JENKINS_SETTINGS = base({
  jenkinsEnabled: true,
  jenkinsUrl: 'https://jenkins.example.invalid',
  jenkinsJobs: 'tim/layanan-api'
})

function gitlabMrFetch(mr: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/merge_requests?')) return jsonResponse([mr])
    if (url.includes('/approvals')) return jsonResponse({ approved: false, approvals_left: 1 })
    return jsonResponse([])
  }) as typeof fetch
}

function jenkinsJobFetch(displayName: string, commitMsg?: string): typeof fetch {
  const job = {
    _class: 'hudson.model.FreeStyleProject',
    name: 'layanan-api',
    fullName: 'tim/layanan-api',
    url: 'https://jenkins.example.invalid/job/tim/job/layanan-api/',
    lastBuild: {
      number: 412,
      result: 'FAILURE',
      building: false,
      displayName,
      url: 'https://jenkins.example.invalid/job/tim/job/layanan-api/412/',
      timestamp: Date.now(),
      changeSets: commitMsg ? [{ items: [{ msg: commitMsg, author: { fullName: 'Dana' } }] }] : []
    }
  }
  return (async () => jsonResponse(job)) as typeof fetch
}

function correlateWith(rawTickets: Array<{ key: string }>, rawEvents: unknown[]) {
  const now = Date.now()
  return correlateData({
    rawTickets: rawTickets.map((t) => ({ ...t, title: t.key, state: 'Open', tone: 'blue', repo: '', updatedAt: now, url: '' })),
    rawEvents: rawEvents as never,
    followedKeys: new Set<string>(),
    existingUnreadById: new Map<string, boolean>(),
    baselineDone: new Set<string>()
  } as never)
}

describe('real GitLab and Jenkins events with a guessed plain key resolve through the native index', () => {
  test('GitLab SYN-7 (branch only) matches the single Jira ticket, with and without the key in the body', async () => {
    for (const description of ['', 'Lanjutan SYN-7']) {
      const mr = {
        iid: 18, title: 'Perbaikan ekspor', description, source_branch: 'SYN-7-ekspor', target_branch: 'main',
        state: 'opened', updated_at: new Date().toISOString(), web_url: 'https://gitlab.com/grup/layanan-laporan/-/merge_requests/18',
        sha: 'abc1234def5678', author: { name: 'Ben' }
      }
      const events = await fetchGitLab({ settings: GITLAB_SETTINGS, token: 'glpat-sintetis-uji', fetchImpl: gitlabMrFetch(mr) })
      assert.equal(events.events[0].ticketKey, 'SYN-7', 'provider guesses the plain key')
      const res = correlateWith([{ key: 'JIRA:SYN-7' }], events.events)
      const mrEvent = res.events.find((e) => e.provider === 'gitlab' && e.kind === 'mr')!
      assert.equal(mrEvent.ticketKey, 'JIRA:SYN-7', `description=${JSON.stringify(description)}`)
      assert.equal(mrEvent.correlation.status, 'cocok', `description=${JSON.stringify(description)}`)
      assert.equal(res.tickets.some((t) => t.key === 'SYN-7'), false, 'no fictitious plain-key ticket')
    }
  })

  test('Jenkins ENG-42 matches the single Linear ticket, with the key in the body and with the key only guessed from a commit', async () => {
    const variants: Array<[string, string, string | undefined]> = [
      ['key in displayName', '#412 ENG-42 perbaikan', undefined],
      ['key only in commit message', '#412 perbaikan', 'ENG-42 perbaiki ekspor']
    ]
    for (const [label, displayName, commitMsg] of variants) {
      const events = await fetchJenkins({ settings: JENKINS_SETTINGS, token: 'jenkins-sintetis-uji', fetchImpl: jenkinsJobFetch(displayName, commitMsg) })
      const build = events.events.find((e) => e.provider === 'jenkins' && e.kind === 'build')!
      assert.equal(build.ticketKey, 'ENG-42', `${label}: provider guesses the plain key`)
      const res = correlateWith([{ key: 'LINEAR:ENG-42' }], events.events)
      const ev = res.events.find((e) => e.id === build.id)!
      assert.equal(ev.ticketKey, 'LINEAR:ENG-42', label)
      assert.equal(ev.correlation.status, 'cocok', label)
      assert.equal(res.tickets.some((t) => t.key === 'ENG-42'), false, label)
    }
  })

  test('a plain key shared by Kerjan and Jira stays ambiguous for a GitLab event', async () => {
    const mr = {
      iid: 7, title: 'Perbaikan', description: '', source_branch: 'ABC-12-uji', target_branch: 'main',
      state: 'opened', updated_at: new Date().toISOString(), web_url: 'https://gitlab.com/grup/layanan-laporan/-/merge_requests/7',
      sha: 'fedcba9876', author: { name: 'Ben' }
    }
    const events = await fetchGitLab({ settings: GITLAB_SETTINGS, token: 'glpat-sintetis-uji', fetchImpl: gitlabMrFetch(mr) })
    const res = correlateWith([{ key: 'ABC-12' }, { key: 'JIRA:ABC-12' }], events.events)
    const mrEvent = res.events.find((e) => e.provider === 'gitlab' && e.kind === 'mr')!
    assert.equal(mrEvent.correlation.status, 'ambigu')
    assert.equal(mrEvent.ticketKey, null)
  })

  test('an unknown plain key from a GitLab event creates no ticket', async () => {
    const mr = {
      iid: 9, title: 'Perbaikan', description: '', source_branch: 'SYN-99-uji', target_branch: 'main',
      state: 'opened', updated_at: new Date().toISOString(), web_url: 'https://gitlab.com/grup/layanan-laporan/-/merge_requests/9',
      sha: '0123456789', author: { name: 'Ben' }
    }
    const events = await fetchGitLab({ settings: GITLAB_SETTINGS, token: 'glpat-sintetis-uji', fetchImpl: gitlabMrFetch(mr) })
    const res = correlateWith([{ key: 'JIRA:SYN-7' }], events.events)
    assert.equal(res.tickets.some((t) => t.key.includes('SYN-99')), false)
    assert.equal(res.events.find((e) => e.kind === 'mr')!.correlation.status, 'belum_terhubung')
  })
})

describe('Linear HTTP and body handling', () => {
  const settings = base({ linearEnabled: true, linearTeams: 'ENG' })
  const call = (fetchImpl: typeof fetch) => fetchLinear({ settings, token: 'lin_api_sintetis', fetchImpl })

  test('HTTP 429 is a rate limit even when the GraphQL body has no code, honouring Retry-After 30', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ errors: [{ message: 'Too many requests' }] }, 429, { 'retry-after': '30' })) as typeof fetch
    const err = await call(fetchImpl).catch((e: unknown) => e)
    assert.ok(err instanceof ProviderHttpError)
    assert.equal((err as ProviderHttpError).status, 429)
    assert.equal((err as ProviderHttpError).retryAfterMs, 30_000)
  })

  test('HTTP 429 without a Retry-After header falls back to 60 seconds', async () => {
    const fetchImpl = (async () => jsonResponse({ errors: [{ message: 'Too many requests' }] }, 429)) as typeof fetch
    const err = await call(fetchImpl).catch((e: unknown) => e)
    assert.ok(err instanceof ProviderHttpError)
    assert.equal((err as ProviderHttpError).retryAfterMs, 60_000)
  })

  test('HTTP 400 with RATELIMITED keeps its 429 classification', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ errors: [{ message: 'Rate limit', extensions: { code: 'RATELIMITED' } }] }, 400)) as typeof fetch
    const err = await call(fetchImpl).catch((e: unknown) => e)
    assert.ok(err instanceof ProviderHttpError)
    assert.equal((err as ProviderHttpError).status, 429)
  })

  test('2xx HTML, empty, invalid JSON and bodies without data.issues fail with a controlled error, never a silent empty success', async () => {
    const leak = 'BODY-MENTAH-RAHASIA'
    const bodies: Array<[string, Response]> = [
      ['html', new Response(`<html><body>${leak}</body></html>`, { status: 200, headers: { 'Content-Type': 'text/html' } })],
      ['kosong', new Response('', { status: 200 })],
      ['json-rusak', new Response(`{${leak}`, { status: 200, headers: { 'Content-Type': 'application/json' } })],
      ['tanpa-issues', jsonResponse({ data: {} })]
    ]
    for (const [label, res] of bodies) {
      const err = await call((async () => res) as typeof fetch).catch((e: unknown) => e) as Error
      assert.ok(err instanceof Error, `${label} must fail`)
      assert.ok(!(err instanceof ProviderHttpError), `${label} is not a rate limit`)
      assert.ok(err.message.startsWith('Linear:'), `${label}: ${err.message}`)
      assert.ok(!err.message.includes(leak), `${label} leaks body`)
    }
  })

  test('a valid response with an empty nodes list succeeds with no tickets', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })) as typeof fetch
    const result = await call(fetchImpl)
    assert.deepEqual(result, { tickets: [], events: [] })
  })
})

describe('GitHub discovery, PRs, reviews, Actions, and permission isolation', () => {
  test('discovers /user/repos with Link pagination, dedup, TTL cache, truncation notice, and rotation baseline', async () => {
    const urls: string[] = []
    const cache = new GitHubRepoCache(60_000)
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const u = String(input)
      urls.push(u)
      if (u.includes('/user/repos')) {
        const page = Number(new URL(u).searchParams.get('page') ?? '1')
        if (page === 1) {
          return new Response(
            JSON.stringify([
              { id: 1, name: 'one', full_name: 'example/one', private: true },
              { id: 2, name: 'two', full_name: 'example/two', private: false }
            ]),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                Link: '<https://api.github.com/user/repos?per_page=100&sort=pushed&direction=desc&page=2>; rel="next"'
              }
            }
          )
        }
        return new Response(
          JSON.stringify([
            { id: 2, name: 'two', full_name: 'example/two', private: false },
            { id: 3, name: 'three', full_name: 'example/three', private: true }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    const settings = base({ githubEnabled: true, githubRepos: '', githubIssuesEnabled: true })
    const disc1 = await discoverGitHubRepos({ settings, token: 'gh-synth-1', fetchImpl, cache, now: 1_000 })
    assert.equal(disc1.ok, true)
    assert.equal(disc1.source, 'user_repos')
    assert.equal(disc1.fromCache, false)
    assert.deepEqual(disc1.repos.map((r) => r.fullName), ['example/one', 'example/two', 'example/three'])

    const beforeCache = urls.length
    const discCached = await discoverGitHubRepos({ settings, token: 'gh-synth-1', fetchImpl, cache, now: 5_000 })
    assert.equal(discCached.fromCache, true)
    assert.equal(urls.length, beforeCache)

    // Token change invalidates cache.
    const discNewTok = await discoverGitHubRepos({ settings, token: 'gh-synth-2', fetchImpl, cache, now: 5_000 })
    assert.equal(discNewTok.fromCache, false)

    // Rotation covers all 3 repos across 2 cycles before baselineComplete turns true.
    const r1 = await fetchGitHub({ settings, token: 'gh-synth-2', fetchImpl, cache, maxReposPerCycle: 2, now: 6_000 })
    assert.equal(r1.partial, true)
    assert.deepEqual(r1.polledRepos, ['example/one', 'example/two'])
    assert.deepEqual(r1.activeRepos, ['example/one', 'example/two', 'example/three'])
    assert.equal(r1.baselineComplete, false)
    assert.match(r1.notice ?? '', /2 of 3/)

    const r2 = await fetchGitHub({ settings, token: 'gh-synth-2', fetchImpl, cache, maxReposPerCycle: 2, now: 7_000 })
    assert.deepEqual(r2.polledRepos, ['example/three', 'example/one'])
    assert.equal(r2.baselineComplete, true)

    // Explicit truncation notice when page cap reached.
    const truncFetch = (async () =>
      new Response(JSON.stringify([{ id: 10, name: 'x', full_name: 'example/x' }]), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          Link: '<https://api.github.com/user/repos?page=2>; rel="next"'
        }
      })) as typeof fetch
    const trunc = await discoverGitHubRepos({ settings, token: 'gh-synth-3', fetchImpl: truncFetch, maxDiscoveryPages: 1 })
    assert.equal(trunc.truncated, true)
    assert.match(trunc.message, /page limit/i)

    // testGitHubConnection never leaks token.
    const okConn = await testGitHubConnection({
      token: 'gh-secret-never-leak',
      fetchImpl: async () => new Response(JSON.stringify({ login: 'synth-user' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    assert.equal(okConn.ok, true)
    assert.equal(okConn.username, 'synth-user')
    assert.ok(!okConn.message.includes('gh-secret-never-leak'))
  })

  test('fetches PRs, reviews, and Actions runs without creating fictitious issue tickets, and isolates per-feature 403 permissions', async () => {
    const nowIso = new Date().toISOString()
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const u = String(input)
      if (u.includes('/logs')) throw new Error('must never download workflow logs')
      if (u.includes('/issues')) {
        return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'application/json' } })
      }
      if (u.includes('/pulls/24/reviews')) {
        return jsonResponse([
          { id: 501, state: 'APPROVED', body: 'Looks good', html_url: 'https://github.example.invalid/r/501', submitted_at: nowIso, user: { login: 'rev' } },
          { id: 502, state: 'PENDING', body: 'Draft ignored', submitted_at: nowIso }
        ])
      }
      if (u.includes('/pulls?')) {
        return jsonResponse([
          {
            number: 24,
            title: 'DEMO-101 streaming upload',
            state: 'open',
            draft: false,
            html_url: 'https://github.example.invalid/example/synthetic-service/pull/24',
            updated_at: nowIso,
            user: { login: 'dev' },
            head: { ref: 'feat/DEMO-101', sha: 'abcdef123456' },
            base: { ref: 'main' }
          }
        ])
      }
      if (u.includes('/actions/runs')) {
        return jsonResponse({
          workflow_runs: [
            {
              id: 700,
              name: 'CI',
              display_title: 'DEMO-101 check',
              run_number: 55,
              status: 'completed',
              conclusion: 'failure',
              head_branch: 'feat/DEMO-101',
              head_sha: 'abcdef123456',
              html_url: 'https://github.example.invalid/example/synthetic-service/actions/runs/700',
              updated_at: nowIso,
              actor: { login: 'ci-bot' }
            }
          ]
        })
      }
      return jsonResponse([])
    }) as typeof fetch

    const res = await fetchGitHub({
      settings: base({
        githubEnabled: true,
        githubRepos: 'example/synthetic-service',
        githubIssuesEnabled: true,
        githubPullsEnabled: true,
        githubActionsEnabled: true
      }),
      token: 'gh-synth-all',
      fetchImpl
    })

    // No fictitious GH: issue tickets created for PRs or Actions runs.
    assert.deepEqual(res.tickets, [])
    // Issues 403 yields targeted guidance while PRs, reviews (PENDING skipped), and Actions still succeed!
    assert.match(res.notice ?? '', /Issues permission missing.*Issues: Read-only/i)
    assert.equal(res.events.some((e) => e.kind === 'mr' && e.mrIid === 24 && e.ticketKey === 'DEMO-101'), true)
    assert.equal(res.events.some((e) => e.kind === 'note' && e.stateLabel === 'Approved'), true)
    assert.equal(res.events.some((e) => e.body.includes('Draft ignored')), false)
    assert.equal(res.events.some((e) => e.kind === 'build' && e.stateLabel === 'Failed' && e.buildNumber === 55), true)
  })

  test('surfaces sanitized per-feature notice on Issues 500/401/corrupt JSON while Pulls 200 succeeds', async () => {
    const nowIso = new Date().toISOString()
    const secretToken = 'ghp_synth_secret_no_echo_999'
    const cases: Array<{ name: string; issuesRes: () => Response; match: RegExp }> = [
      {
        name: 'Issues 500',
        issuesRes: () => new Response(`internal secret body ${secretToken} boom`, { status: 500 }),
        match: /Issues failed for example\/app \(HTTP 500\)/
      },
      {
        name: 'Issues 401',
        issuesRes: () => new Response(`bad credentials ${secretToken}`, { status: 401 }),
        match: /Issues failed for example\/app \(HTTP 401/
      },
      {
        name: 'Issues corrupt JSON',
        issuesRes: () => new Response(`{corrupt ${secretToken}`, { status: 200, headers: { 'Content-Type': 'application/json' } }),
        match: /Issues failed for example\/app \(invalid JSON response\)/
      }
    ]

    for (const tc of cases) {
      const fetchImpl = (async (url: string | URL) => {
        const u = String(url)
        if (u.includes('/issues?')) return tc.issuesRes()
        if (u.includes('/pulls/')) return jsonResponse([])
        if (u.includes('/pulls?')) {
          return jsonResponse([
            {
              number: 88,
              title: 'SYN-1 PR still returned',
              state: 'open',
              html_url: 'https://github.com/example/app/pull/88',
              updated_at: nowIso,
              user: { login: 'dev' },
              head: { ref: 'feat/SYN-1', sha: '1234567abcdef' },
              base: { ref: 'main' }
            }
          ])
        }
        return jsonResponse([])
      }) as typeof fetch

      const res = await fetchGitHub({
        settings: base({
          githubEnabled: true,
          githubRepos: 'example/app',
          githubIssuesEnabled: true,
          githubPullsEnabled: true,
          githubActionsEnabled: false
        }),
        token: secretToken,
        fetchImpl
      })

      assert.equal(res.events.some((e) => e.kind === 'mr' && e.mrIid === 88), true, tc.name)
      assert.match(res.notice ?? '', tc.match, tc.name)
      assert.equal((res.notice ?? '').includes(secretToken), false, `${tc.name} must not echo token`)
      assert.equal((res.notice ?? '').includes('internal secret body'), false, `${tc.name} must not echo body`)
      assert.deepEqual(res.failedFeatures, [{ repo: 'example/app', kinds: ['ticket', 'comment'] }], tc.name)
    }

    // Rate limit 429 still throws immediately so poller enters backoff.
    await assert.rejects(
      () =>
        fetchGitHub({
          settings: base({
            githubEnabled: true,
            githubRepos: 'example/app',
            githubIssuesEnabled: true,
            githubPullsEnabled: true
          }),
          token: secretToken,
          fetchImpl: (async () => new Response('rate limit', { status: 429, headers: { 'retry-after': '120' } })) as typeof fetch
        }),
      (err: unknown) => err instanceof Error && /429/.test(err.message)
    )
  })

  test('filters and timestamps GitHub PRs by updated_at while preserving Merged status from merged_at', async () => {
    const now = Date.parse('2026-12-25T10:00:00Z')
    const mergedEightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString()
    const updatedYesterday = new Date(now - 24 * 60 * 60 * 1000).toISOString()
    const staleUpdated = new Date(now - 9 * 24 * 60 * 60 * 1000).toISOString()

    const fetchImpl = (async (url: string | URL) => {
      const u = String(url)
      if (u.includes('/pulls/')) return jsonResponse([])
      if (u.includes('/pulls?')) {
        return jsonResponse([
          {
            number: 101,
            title: 'SYN-1 Merged 8d ago with review yesterday',
            state: 'closed',
            merged_at: mergedEightDaysAgo,
            updated_at: updatedYesterday,
            html_url: 'https://github.com/example/app/pull/101',
            user: { login: 'dev' },
            head: { ref: 'feat/SYN-1', sha: 'aaa11112222' },
            base: { ref: 'main' }
          },
          {
            number: 102,
            title: 'Truly stale merged PR',
            state: 'closed',
            merged_at: mergedEightDaysAgo,
            updated_at: staleUpdated,
            html_url: 'https://github.com/example/app/pull/102',
            user: { login: 'dev' },
            head: { ref: 'old', sha: 'bbb33334444' },
            base: { ref: 'main' }
          }
        ])
      }
      if (u.includes('/actions/runs')) {
        return jsonResponse({
          workflow_runs: [
            {
              id: 500,
              name: 'CI',
              display_title: 'SYN-1 workflow',
              run_number: 55,
              status: 'completed',
              conclusion: 'success',
              head_branch: 'main',
              head_sha: 'aaa11112222',
              html_url: 'https://github.com/example/app/actions/runs/500',
              updated_at: updatedYesterday,
              actor: { login: 'ci-bot' }
            }
          ]
        })
      }
      return jsonResponse([])
    }) as typeof fetch

    const res = await fetchGitHub({
      settings: base({
        githubEnabled: true,
        githubRepos: 'example/app',
        githubIssuesEnabled: false,
        githubPullsEnabled: true,
        githubActionsEnabled: true
      }),
      token: 'gh-synth-time',
      now,
      fetchImpl
    })

    const pr101 = res.events.find((e) => e.kind === 'mr' && e.mrIid === 101)
    assert.ok(pr101, 'old merged PR updated yesterday must be included')
    assert.equal(pr101.stateLabel, 'Merged')
    assert.equal(pr101.timestamp, Date.parse(updatedYesterday))
    assert.equal(res.events.some((e) => e.mrIid === 102), false, 'PR updated >7 days ago must stay excluded')

    // End-to-end correlation with real fetchGitHub output populates ticket.mr/build with provider: 'github'.
    const correlated = correlateData({
      rawTickets: [{ key: 'JIRA:SYN-1', title: 'Primary Jira', state: 'In progress', tone: 'blue', repo: '', updatedAt: now - 3600_000 }],
      rawEvents: res.events,
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })
    assert.equal(correlated.tickets.length, 1)
    assert.equal(correlated.tickets[0].key, 'JIRA:SYN-1')
    assert.equal(correlated.tickets[0].mr?.provider, 'github')
    assert.equal(correlated.tickets[0].mr?.iid, 101)
    assert.equal(correlated.tickets[0].build?.provider, 'github')
    assert.equal(correlated.tickets[0].build?.number, 55)
  })
})
