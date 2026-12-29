import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type ActivityEvent, type TicketRecord } from '../src/protocol'
import { correlateData } from '../src/core/correlate'
import { DEMO_DATASET_VERSION, createDemoDataset, upgradeDemoState } from '../src/core/demo'
import { normalizeLoadedState, trimForPersistence } from '../src/core/store'
import { fetchGitLab } from '../src/providers/gitlab'
import { fetchGitHub } from '../src/providers/github'

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('v0.3.6 MR/PR sourceBranch and targetBranch', () => {
  test('GitLab maps sourceBranch on MR and note events, redacts secrets, omits empty, and keeps IDs/subtitles unchanged', async () => {
    const now = Date.now()
    const recent = new Date(now - 60_000).toISOString()
    const secret = 'glpat-synth-secret-branch-99'
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/projects/team%2Fapp/merge_requests?')) {
        return jsonRes([
          {
            iid: 11,
            title: 'DEMO-101 add export',
            state: 'opened',
            source_branch: `feature/DEMO-101-${secret}`,
            target_branch: 'development',
            sha: 'abc123456789',
            web_url: 'https://gitlab.example.invalid/team/app/-/merge_requests/11',
            updated_at: recent,
            author: { name: 'Alex' }
          },
          {
            iid: 12,
            title: 'DEMO-102 no source',
            state: 'opened',
            source_branch: '',
            target_branch: 'main',
            sha: 'def123456789',
            web_url: 'https://gitlab.example.invalid/team/app/-/merge_requests/12',
            updated_at: recent,
            author: { name: 'Sam' }
          }
        ])
      }
      if (url.includes('/merge_requests/11/approvals')) return jsonRes({ approved_by: [] })
      if (url.includes('/merge_requests/11/notes')) {
        return jsonRes([{ id: 501, body: 'Looks good', system: false, created_at: recent, author: { name: 'Ben' } }])
      }
      if (url.includes('/merge_requests/12/approvals')) return jsonRes({ approved_by: [] })
      if (url.includes('/merge_requests/12/notes')) return jsonRes([])
      return jsonRes([])
    }

    const res = await fetchGitLab({
      settings: {
        ...DEFAULT_SETTINGS,
        gitlabEnabled: true,
        gitlabUrl: 'https://gitlab.example.invalid',
        gitlabProjects: 'team/app'
      },
      token: secret,
      fetchImpl
    })

    const mr11 = res.events.find((e) => e.kind === 'mr' && e.mrIid === 11)!
    const note11 = res.events.find((e) => e.kind === 'note' && e.mrIid === 11)!
    const mr12 = res.events.find((e) => e.kind === 'mr' && e.mrIid === 12)!
    assert.ok(mr11.sourceBranch && mr11.sourceBranch.includes('feature/DEMO-101-'))
    assert.equal(mr11.sourceBranch!.includes(secret), false, 'secret must be redacted in sourceBranch')
    assert.equal(note11.sourceBranch, mr11.sourceBranch)
    assert.equal(mr11.branch, 'development')
    assert.equal(mr11.subtitle, 'team/app → development')
    assert.equal(mr11.id, 'gitlab:mr:team/app:11:opened:abc123456789')
    assert.equal('sourceBranch' in mr12, false, 'empty sourceBranch must be omitted')
  })

  test('GitHub maps sourceBranch on PR and review events, redacts secrets, omits empty, and keeps IDs/subtitles unchanged', async () => {
    const now = Date.now()
    const recent = new Date(now - 60_000).toISOString()
    const secret = 'ghp_synthSecretBranchToken99'
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/user')) return jsonRes({ login: 'me' })
      if (url.includes('/issues?')) return jsonRes([])
      if (url.includes('/pulls?')) {
        return jsonRes([
          {
            number: 21,
            title: 'DEMO-201 PR with source',
            state: 'open',
            head: { ref: `feat/DEMO-201-${secret}`, sha: '111222333444' },
            base: { ref: 'main' },
            html_url: 'https://github.example.invalid/org/repo/pull/21',
            updated_at: recent,
            user: { login: 'dev' }
          },
          {
            number: 22,
            title: 'DEMO-202 PR missing source',
            state: 'open',
            head: { sha: '555666777888' },
            base: { ref: 'main' },
            html_url: 'https://github.example.invalid/org/repo/pull/22',
            updated_at: recent,
            user: { login: 'dev' }
          }
        ])
      }
      if (url.includes('/pulls/21/reviews')) {
        return jsonRes([{ id: 701, state: 'CHANGES_REQUESTED', body: 'Please rename', submitted_at: recent, user: { login: 'rev' } }])
      }
      if (url.includes('/pulls/22/reviews')) return jsonRes([])
      if (url.includes('/actions/runs')) return jsonRes({ workflow_runs: [] })
      return jsonRes([])
    }

    const res = await fetchGitHub({
      settings: {
        ...DEFAULT_SETTINGS,
        githubEnabled: true,
        githubRepos: 'org/repo',
        githubIssuesEnabled: false,
        githubPullsEnabled: true,
        githubActionsEnabled: false
      },
      token: secret,
      fetchImpl,
      now
    })

    const pr21 = res.events.find((e) => e.kind === 'mr' && e.mrIid === 21)!
    const rev21 = res.events.find((e) => e.kind === 'note' && e.mrIid === 21)!
    const pr22 = res.events.find((e) => e.kind === 'mr' && e.mrIid === 22)!
    assert.ok(pr21.sourceBranch && pr21.sourceBranch.includes('feat/DEMO-201-'))
    assert.equal(pr21.sourceBranch!.includes(secret), false)
    assert.equal(rev21.sourceBranch, pr21.sourceBranch)
    assert.equal(pr21.subtitle, 'org/repo → main')
    assert.equal(pr21.id, 'github:pr:org/repo#21:open:111222333444')
    assert.equal('sourceBranch' in pr22, false)
  })

  test('correlation ignores sourceBranch for ticket matching and never mixes branches between two MRs', () => {
    const now = Date.now()
    const baseTickets: TicketRecord[] = [
      { key: 'DEMO-1', title: 'One', state: 'todo', tone: 'gray', repo: 'app', follow: false, correlation: { status: 'cocok', reason: 'r' }, updatedAt: now },
      { key: 'DEMO-2', title: 'Two', state: 'todo', tone: 'gray', repo: 'app', follow: false, correlation: { status: 'cocok', reason: 'r' }, updatedAt: now }
    ]
    const out = correlateData({
      rawTickets: baseTickets.map(({ follow: _f, correlation: _c, ...rest }) => rest),
      rawEvents: [
        // Ticket matching must NOT use sourceBranch DEMO-2 when event names no ticket in title/subtitle/branch/body.
        {
          id: 'gl:unlinked',
          provider: 'gitlab',
          ticketKey: null,
          kind: 'mr',
          title: 'MR !99 cleanup',
          author: 'A',
          subtitle: 'app → main',
          body: 'No ticket key here',
          repo: 'app',
          sourceBranch: 'feature/DEMO-2-unrelated-branch-name',
          branch: 'main',
          mrIid: 99,
          timestamp: now - 1000
        },
        // Older MR #10 on DEMO-1 has sourceBranch.
        {
          id: 'gl:mr10',
          provider: 'gitlab',
          ticketKey: 'DEMO-1',
          kind: 'mr',
          title: 'MR !10 DEMO-1',
          author: 'A',
          subtitle: 'app → main',
          body: 'DEMO-1',
          repo: 'app',
          sourceBranch: 'feature/DEMO-1-old',
          branch: 'main',
          mrIid: 10,
          timestamp: now - 5000
        },
        // Newer MR #11 on DEMO-1 has NO sourceBranch -> ticket.mr must NOT inherit MR #10's sourceBranch.
        {
          id: 'gl:mr11',
          provider: 'gitlab',
          ticketKey: 'DEMO-1',
          kind: 'mr',
          title: 'MR !11 DEMO-1',
          author: 'A',
          subtitle: 'app → release',
          body: 'DEMO-1',
          repo: 'app',
          branch: 'release',
          mrIid: 11,
          timestamp: now
        }
      ],
      followedKeys: new Set(),
      baselineDone: new Set(['gitlab']),
      existingUnreadById: new Map()
    })

    assert.equal(out.events.find((e) => e.id === 'gl:unlinked')?.ticketKey, null, 'sourceBranch must not match DEMO-2')
    const t1 = out.tickets.find((t) => t.key === 'DEMO-1')!
    assert.equal(t1.mr?.iid, 11)
    assert.equal(t1.mr?.targetBranch, 'release')
    assert.equal(t1.mr?.sourceBranch, undefined, 'newer MR without sourceBranch must not inherit older MR sourceBranch')
  })

  test('store clips sourceBranch to 160, preserves v0.3.5 state without sourceBranch, and upgrade keeps read state', () => {
    const longBranch = 'feature/' + 'a'.repeat(240)
    const now = Date.now()
    const state = normalizeLoadedState({
      events: [
        {
          id: 'gl:long',
          provider: 'gitlab',
          ticketKey: 'DEMO-1',
          kind: 'mr',
          title: 'MR !1',
          author: 'A',
          subtitle: 'app → main',
          body: 'b',
          repo: 'app',
          sourceBranch: longBranch,
          branch: 'main',
          mrIid: 1,
          timestamp: now,
          unread: false,
          correlation: { status: 'cocok', reason: 'r' }
        },
        {
          id: 'gl:v035',
          provider: 'gitlab',
          ticketKey: 'DEMO-2',
          kind: 'mr',
          title: 'MR !2',
          author: 'A',
          subtitle: 'app → main',
          body: 'b',
          repo: 'app',
          branch: 'main',
          mrIid: 2,
          timestamp: now - 1000,
          unread: false,
          correlation: { status: 'cocok', reason: 'r' }
        }
      ] as ActivityEvent[],
      tickets: [
        {
          key: 'DEMO-1',
          title: 'One',
          state: 'todo',
          tone: 'gray',
          repo: 'app',
          follow: false,
          mr: { iid: 1, repo: 'app', sourceBranch: longBranch, targetBranch: 'main', reviewLabel: 'Open', reviewTone: 'blue' },
          correlation: { status: 'cocok', reason: 'r' },
          updatedAt: now
        }
      ]
    })
    const trimmed = trimForPersistence(state)
    assert.equal(trimmed.events.find((e) => e.id === 'gl:long')?.sourceBranch?.length, 160)
    assert.equal(trimmed.events.find((e) => e.id === 'gl:v035')?.sourceBranch, undefined)
    assert.equal(trimmed.tickets[0].mr?.sourceBranch?.length, 160)

    // Upgrading an existing v0.3.5 event that gains sourceBranch keeps unread=false and creates no duplicate.
    const existingUnread = new Map<string, boolean>([['gl:v035', false]])
    const reCorrelated = correlateData({
      rawTickets: [],
      rawEvents: [
        {
          id: 'gl:v035',
          provider: 'gitlab',
          ticketKey: 'DEMO-2',
          kind: 'mr',
          title: 'MR !2',
          author: 'A',
          subtitle: 'app → main',
          body: 'b',
          repo: 'app',
          sourceBranch: 'feature/DEMO-2-added',
          branch: 'main',
          mrIid: 2,
          timestamp: now - 1000
        }
      ],
      followedKeys: new Set(),
      baselineDone: new Set(['gitlab']),
      existingUnreadById: existingUnread
    })
    assert.equal(reCorrelated.events.length, 1)
    assert.equal(reCorrelated.events[0].unread, false)
    assert.equal(reCorrelated.events[0].sourceBranch, 'feature/DEMO-2-added')
  })

  test('demo dataset v4 upgrade adds sourceBranch additively without altering existing fields', () => {
    const now = Date.now()
    const seed = createDemoDataset(now)
    const v3State = normalizeLoadedState({
      datasetVersion: 3,
      events: seed.events.map(({ sourceBranch: _s, ...rest }) => rest),
      tickets: seed.tickets.map((t) => (t.mr ? { ...t, mr: { ...t.mr, sourceBranch: undefined } } : t)),
      followedKeys: ['DEMO-102'],
      unreadIds: seed.events.filter((e) => e.unread).map((e) => e.id)
    })
    const upgraded = upgradeDemoState(v3State, now)
    assert.equal(upgraded.datasetVersion, DEMO_DATASET_VERSION)
    assert.ok(upgraded.events.find((e) => e.id === 'demo:gitlab:31:merged')?.sourceBranch)
    assert.ok(upgraded.events.find((e) => e.id === 'demo:github:example/synthetic-service#24:pr:open')?.sourceBranch)
    assert.ok(upgraded.tickets.find((t) => t.key === 'DEMO-101')?.mr?.sourceBranch)
    assert.deepEqual(upgraded.followedKeys, ['DEMO-102'])
    assert.deepEqual(upgraded.unreadIds, v3State.unreadIds)
  })
})
