import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { correlateData } from '../src/core/correlate'
import { githubTicketKey, jiraTicketKey, linearTicketKey, nativeTrackerKey, providerOfTicketKey } from '../src/core/keys'
import { DEFAULT_SETTINGS, type DeliverySettings } from '../src/protocol'
import { parseRateLimitResetMs } from '../src/providers/http'
import { adfToText, parseJiraProjects, validateJiraConfig } from '../src/providers/jira'
import { validateLinearConfig } from '../src/providers/linear'
import { fetchGitHub, parseGitHubRepos, validateGitHubConfig } from '../src/providers/github'

const base = (over: Partial<DeliverySettings>): DeliverySettings => ({ ...DEFAULT_SETTINGS, ...over })

describe('tracker ticket keys', () => {
  test('namespaces Jira, Linear and GitHub keys so plain Kerjan-shaped keys cannot collide', () => {
    assert.equal(jiraTicketKey(' syn-7 '), 'JIRA:SYN-7')
    assert.equal(linearTicketKey('eng-42'), 'LINEAR:ENG-42')
    assert.equal(githubTicketKey('Contoh/Layanan-Sintetis', 18), 'GH:contoh/layanan-sintetis#18')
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

  test('Linear and GitHub reject empty scopes', () => {
    assert.equal(validateLinearConfig(base({ linearTeams: 'ENG' }), true).ok, true)
    assert.equal(validateLinearConfig(base({ linearTeams: '' }), true).ok, false)
    assert.equal(validateGitHubConfig(base({ githubRepos: 'contoh/layanan-sintetis' }), true).ok, true)
    assert.equal(validateGitHubConfig(base({ githubRepos: 'bukan-repo' }), true).ok, false)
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
    const issueUrl = (n: number) => `https://api.github.com/repos/contoh/layanan-sintetis/issues/${n}`
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/issues/comments')
        ? [
            { id: 901, issue_url: issueUrl(18), body: 'Komentar issue', updated_at: new Date().toISOString(), user: { login: 'pembaca' } },
            { id: 902, issue_url: issueUrl(19), body: 'Komentar PR', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }
          ]
        : [
            { id: 1018, number: 18, title: 'Issue sintetis', state: 'open', html_url: 'https://github.example.invalid/contoh/layanan-sintetis/issues/18', updated_at: new Date().toISOString(), user: { login: 'pembaca' } },
            { id: 1019, number: 19, title: 'PR sintetis', state: 'open', pull_request: {}, html_url: 'https://github.example.invalid/contoh/layanan-sintetis/pull/19', updated_at: new Date().toISOString(), user: { login: 'pembaca' } }
          ]
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    const result = await fetchGitHub({
      settings: base({ githubEnabled: true, githubRepos: 'contoh/layanan-sintetis' }),
      token: 'token-sintetis-uji',
      fetchImpl
    })
    assert.deepEqual(result.tickets.map((t) => t.key), ['GH:contoh/layanan-sintetis#18'])
    assert.ok(result.events.every((e) => e.ticketKey !== 'GH:contoh/layanan-sintetis#19'))
    assert.ok(result.events.some((e) => e.ticketKey === 'GH:contoh/layanan-sintetis#18'))
  })
})

describe('correlation across trackers', () => {
  const now = Date.now()
  const ticket = (key: string, title: string) => ({
    key, title, state: 'Terbuka', tone: 'blue', repo: '', updatedAt: now, url: ''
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
