import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type ActivityEvent, type TicketRecord } from '../src/protocol'
import { compareEventRepo, correlateData } from '../src/core/correlate'
import { createEmptyModeState, normalizeLoadedState, trimForPersistence } from '../src/core/store'
import { fetchGitLab } from '../src/providers/gitlab'
import { fetchGitHub } from '../src/providers/github'

// Synthetic names and SHAs only (public repo).
const API = 'demo-group/backend/demo-api'
const WORKER = 'demo-group/backend/demo-worker'
const API_ENCODED = 'ci/dev/new/demo-group%2Fbackend%2Fdemo-api'
const WORKER_ENCODED = 'ci/dev/new/demo-group%2Fbackend%2Fdemo-worker'
const OTHER_ENCODED = 'ci/dev/new/other-group%2Fteam%2Fapi'
const HEAD = '1a2b3c4d5e6f'
const MERGE = '2b3c4d5e6f70'
const SQUASH = '3c4d5e6f7081'
const OTHER = '4d5e6f708192'
const TS = 1_000_000

type RawEvent = Parameters<typeof correlateData>[0]['rawEvents'][number]
type RawTicket = Parameters<typeof correlateData>[0]['rawTickets'][number]

function ticketRow(key: string, repo: string): RawTicket {
  return { key, title: 'Change', state: 'In progress', tone: 'blue', repo, updatedAt: TS }
}

function mrEvent(
  id: string,
  repo: string,
  iid: number,
  sha: string,
  timestamp: number,
  opts: { branch?: string; extraShas?: string[]; provider?: 'gitlab' | 'github' } = {}
): RawEvent {
  return {
    id,
    provider: opts.provider ?? 'gitlab',
    ticketKey: null,
    kind: 'mr',
    title: 'DEMO-1 change',
    author: 'Dev',
    subtitle: `${repo} → ${opts.branch ?? 'development'}`,
    body: 'MR',
    repo,
    branch: opts.branch ?? 'development',
    sha,
    mrIid: iid,
    stateLabel: 'Open',
    stateTone: 'blue',
    timestamp,
    ...(opts.extraShas ? { extraShas: opts.extraShas } : {})
  }
}

function buildEvent(id: string, repo: string, sha: string, timestamp: number, buildNumber: number): RawEvent {
  return {
    id,
    provider: 'jenkins',
    ticketKey: null,
    kind: 'build',
    title: 'DEMO-1 build',
    author: 'ci',
    subtitle: repo,
    body: 'build',
    repo,
    branch: 'development',
    sha,
    buildNumber,
    stateLabel: 'Succeeded',
    stateTone: 'green',
    timestamp
  }
}

function run(rawEvents: RawEvent[], rawTickets: RawTicket[] = [ticketRow('DEMO-1', API)]) {
  return correlateData({
    rawTickets,
    rawEvents,
    followedKeys: new Set(),
    existingUnreadById: new Map(),
    baselineDone: new Set()
  })
}

function correlationOf(res: ReturnType<typeof run>, id: string) {
  const ev = res.events.find((e) => e.id === id)
  assert.ok(ev, `event ${id} missing`)
  return ev.correlation
}

function bannerOf(res: ReturnType<typeof run>, key = 'DEMO-1') {
  return res.tickets.find((t) => t.key === key)?.correlation.status
}

function jsonRes(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('v0.3.9 merge commit SHA and encoded Jenkins repo', () => {
  test('squash merge: a build on the squash commit is not a mismatch', () => {
    const res = run([
      mrEvent('mr', API, 1, HEAD, TS + 10, { extraShas: [SQUASH] }),
      buildEvent('b', API, SQUASH, TS + 20, 9)
    ])
    assert.equal(correlationOf(res, 'b').status, 'cocok')
  })

  test('both cases together: encoded Jenkins repo on the merge commit is not a mismatch', () => {
    const res = run([
      mrEvent('mr', API, 1, HEAD, TS + 10, { extraShas: [MERGE] }),
      buildEvent('b', API_ENCODED, MERGE, TS + 20, 9)
    ])
    assert.equal(correlationOf(res, 'b').status, 'cocok')
  })

  test('each case alone: merge commit with a plain repo, and head SHA with an encoded repo', () => {
    const merged = run([mrEvent('mr', API, 1, HEAD, TS + 10, { extraShas: [MERGE] }), buildEvent('b', API, MERGE, TS + 20, 9)])
    assert.equal(correlationOf(merged, 'b').status, 'cocok')
    const encoded = run([mrEvent('mr', API, 1, HEAD, TS + 10), buildEvent('b', API_ENCODED, HEAD, TS + 20, 9)])
    assert.equal(correlationOf(encoded, 'b').status, 'cocok')
  })

  test('real mismatches still warn: another repo, another SHA, and an encoded segment naming another repo', () => {
    const cases: Array<[string, RawEvent]> = [
      ['another repo', buildEvent('b', 'other-group/team/api', HEAD, TS + 20, 9)],
      ['another SHA', buildEvent('b', API, OTHER, TS + 20, 9)],
      ['encoded segment naming another repo', buildEvent('b', OTHER_ENCODED, HEAD, TS + 20, 9)],
      ['encoded segment naming the worker repo', buildEvent('b', WORKER_ENCODED, HEAD, TS + 20, 9)]
    ]
    for (const [label, build] of cases) {
      const res = run([mrEvent('mr', API, 1, HEAD, TS + 10, { extraShas: [MERGE] }), build])
      assert.equal(correlationOf(res, 'b').status, 'tidak_cocok', label)
    }
  })

  test('MR before or after the build gives the same result, matching and mismatching', () => {
    const mr = mrEvent('mr', API, 1, HEAD, TS + 10, { extraShas: [MERGE] })
    const matching = buildEvent('b', API_ENCODED, MERGE, TS + 20, 9)
    const mismatching = buildEvent('b', API, OTHER, TS + 20, 9)
    for (const build of [matching, mismatching]) {
      const before = correlationOf(run([mr, build]), 'b').status
      const after = correlationOf(run([build, mr]), 'b').status
      assert.equal(after, before)
    }
    assert.equal(correlationOf(run([mr, matching]), 'b').status, 'cocok')
    assert.equal(correlationOf(run([matching, mr]), 'b').status, 'cocok')
  })

  test('invalid percent encoding names no repo and does not throw', () => {
    const build = buildEvent('b', 'ci/dev/new/%E0%A4%A', HEAD, TS + 20, 9)
    assert.doesNotThrow(() => run([mrEvent('mr', API, 1, HEAD, TS + 10), build]))
    assert.equal(correlationOf(run([mrEvent('mr', API, 1, HEAD, TS + 10), build]), 'b').status, 'tidak_cocok')
  })

  test('extra SHAs belong to one MR: another MR of the ticket does not inherit them', () => {
    // MR !2 is the only MR known for the ticket; the merge commit of MR !1 must not clear it.
    const res = run([mrEvent('mr2', API, 2, OTHER, TS + 10), buildEvent('b', API, MERGE, TS + 20, 9)])
    assert.equal(correlationOf(res, 'b').status, 'tidak_cocok')
  })

  test('plain repo paths are not loosened: different namespaces still mismatch', () => {
    const jenkins = (repo: string) => ({ provider: 'jenkins' as const, repo })
    assert.equal(compareEventRepo(jenkins('team-a/api'), 'team-b/api'), 'mismatch')
    assert.equal(compareEventRepo(jenkins('other/team/api'), 'team/api'), 'mismatch')
    assert.equal(compareEventRepo(jenkins('ci/dev/team%2Fapi'), 'team/api'), 'match')
    assert.equal(compareEventRepo({ provider: 'github', repo: 'ci/dev/team%2Fapi' }, 'team/api'), 'mismatch')
  })
})

describe('v0.3.9 tickets with several MRs', () => {
  test('two repos: each build matches its own MR, in every event order', () => {
    const mrApi = mrEvent('mr-api', API, 1, HEAD, TS + 10)
    const mrWorker = mrEvent('mr-worker', WORKER, 2, OTHER, TS + 30)
    const buildApi = buildEvent('b-api', API, HEAD, TS + 20, 9)
    const buildWorker = buildEvent('b-worker', WORKER, OTHER, TS + 40, 10)
    const orders: RawEvent[][] = [
      [mrApi, mrWorker, buildApi, buildWorker],
      [buildWorker, buildApi, mrWorker, mrApi],
      [buildApi, mrApi, buildWorker, mrWorker]
    ]
    for (const events of orders) {
      const res = run(events, [ticketRow('DEMO-1', API)])
      assert.equal(correlationOf(res, 'b-api').status, 'cocok')
      assert.equal(bannerOf(res), 'cocok')
      const worker = correlationOf(res, 'b-worker')
      assert.equal(worker.status, 'cocok')
      assert.ok(!worker.reason.includes('Different repo'), 'ticket repo alone must not warn')
    }
  })

  test('two MRs in one repo (development and master): each build matches its own MR', () => {
    const mrDev = mrEvent('mr-dev', API, 1, HEAD, TS + 10, { branch: 'development' })
    const mrMaster = mrEvent('mr-master', API, 2, OTHER, TS + 30, { branch: 'master' })
    const buildDev = buildEvent('b-dev', API, HEAD, TS + 20, 9)
    const buildMaster = buildEvent('b-master', API, OTHER, TS + 40, 10)
    for (const events of [[mrDev, mrMaster, buildDev, buildMaster], [buildMaster, buildDev, mrMaster, mrDev]]) {
      const res = run(events)
      assert.equal(correlationOf(res, 'b-dev').status, 'cocok')
      assert.equal(bannerOf(res), 'cocok')
      assert.equal(correlationOf(res, 'b-master').status, 'cocok')
    }
  })

  test('a merge commit of an older MR clears its build even when a newer MR exists in the same repo', () => {
    const older = mrEvent('mr-old', API, 1, HEAD, TS + 10, { extraShas: [SQUASH] })
    const newer = mrEvent('mr-new', API, 2, OTHER, TS + 30, { branch: 'master' })
    for (const events of [[older, newer, buildEvent('b', API, SQUASH, TS + 40, 9)], [buildEvent('b', API, SQUASH, TS + 40, 9), newer, older]]) {
      const res = run(events)
      assert.equal(correlationOf(res, 'b').status, 'cocok')
    }
  })

  test('a build that matches no MR still warns and names the closest MR', () => {
    const mrApi = mrEvent('mr-api', API, 1, HEAD, TS + 10)
    const mrWorker = mrEvent('mr-worker', WORKER, 2, OTHER, TS + 30)
    // Repo of the API MR, SHA of the worker MR: never combined.
    const repoFromOneSha = run([mrApi, mrWorker, buildEvent('b', API, OTHER, TS + 40, 9)])
    const c1 = correlationOf(repoFromOneSha, 'b')
    assert.equal(c1.status, 'tidak_cocok')
    assert.ok(c1.reason.includes(`does not match MR (${HEAD.slice(0, 7)})`), c1.reason)
    // Repo of the worker MR, SHA of the API MR: the closest is the worker MR in the same repo.
    const shaFromOther = run([mrApi, mrWorker, buildEvent('b', WORKER, HEAD, TS + 40, 9)])
    const c2 = correlationOf(shaFromOther, 'b')
    assert.equal(c2.status, 'tidak_cocok')
    assert.ok(c2.reason.includes(`does not match MR (${OTHER.slice(0, 7)})`), c2.reason)
    // Unknown SHA in a known repo.
    const unknown = run([mrApi, mrWorker, buildEvent('b', API, '9f8e7d6c5b4a', TS + 40, 9)])
    assert.equal(correlationOf(unknown, 'b').status, 'tidak_cocok')
  })

  test('the MR shown on the ticket is the newest, whatever the order', () => {
    const mrApi = mrEvent('mr-api', API, 1, HEAD, TS + 10)
    const mrWorker = mrEvent('mr-worker', WORKER, 2, OTHER, TS + 30)
    for (const events of [[mrApi, mrWorker], [mrWorker, mrApi]]) {
      const ticket = run(events).tickets.find((t) => t.key === 'DEMO-1')
      assert.equal(ticket?.mr?.iid, 2)
    }
  })
})

describe('v0.3.9 extra SHAs in the store and providers', () => {
  test('extra SHAs survive trimming and a reload, and are capped like other SHAs', () => {
    const state = createEmptyModeState()
    const event: ActivityEvent = {
      id: 'gitlab:mr:team/app:11:merged:1a2b3c4d5e6f',
      provider: 'gitlab',
      ticketKey: 'DEMO-1',
      kind: 'mr',
      title: 'MR !11 merged',
      author: 'Dev',
      subtitle: 'team/app → development',
      body: 'MR',
      repo: 'team/app',
      sha: HEAD,
      extraShas: [MERGE, SQUASH, OTHER, '5e6f708192a3', '6f70819'],
      mrIid: 11,
      timestamp: TS,
      unread: false,
      correlation: { status: 'cocok', reason: 'r' }
    }
    state.events = [event]
    state.tickets = [
      {
        key: 'DEMO-1',
        title: 'Change',
        state: 'Done',
        tone: 'violet',
        repo: 'team/app',
        follow: false,
        correlation: { status: 'cocok', reason: 'r' },
        updatedAt: TS,
        mr: { iid: 11, repo: 'team/app', targetBranch: 'development', reviewLabel: 'Merged', reviewTone: 'violet', sha: HEAD, extraShas: [MERGE] }
      }
    ]
    const reloaded = normalizeLoadedState(JSON.parse(JSON.stringify(trimForPersistence(state))))
    assert.deepEqual(reloaded.events[0].extraShas, [MERGE, SQUASH, OTHER, '5e6f708192a3'].map((s) => s.slice(0, 80)).slice(0, 4))
    assert.equal(reloaded.events[0].sha, HEAD)
    assert.deepEqual(reloaded.tickets[0].mr?.extraShas, [MERGE])
  })

  test('GitLab MR carries its merge and squash commit as extra SHAs', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString()
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/projects/team%2Fapp/merge_requests?')) {
        return jsonRes([
          {
            iid: 11,
            title: 'DEMO-101 merged',
            state: 'merged',
            source_branch: 'feature/DEMO-101',
            target_branch: 'development',
            sha: HEAD,
            merge_commit_sha: MERGE,
            squash_commit_sha: SQUASH,
            web_url: 'https://gitlab.example.invalid/team/app/-/merge_requests/11',
            updated_at: recent,
            author: { name: 'Alex' }
          },
          {
            iid: 12,
            title: 'DEMO-102 open',
            state: 'opened',
            source_branch: 'feature/DEMO-102',
            target_branch: 'development',
            sha: OTHER,
            merge_commit_sha: null,
            squash_commit_sha: null,
            web_url: 'https://gitlab.example.invalid/team/app/-/merge_requests/12',
            updated_at: recent,
            author: { name: 'Sam' }
          }
        ])
      }
      if (url.includes('/approvals')) return jsonRes({ approved_by: [] })
      return jsonRes([])
    }
    const res = await fetchGitLab({
      settings: { ...DEFAULT_SETTINGS, gitlabEnabled: true, gitlabUrl: 'https://gitlab.example.invalid', gitlabProjects: 'team/app' },
      token: 'glpat-synth-test-token',
      fetchImpl
    })
    const merged = res.events.find((e) => e.kind === 'mr' && e.mrIid === 11)!
    const open = res.events.find((e) => e.kind === 'mr' && e.mrIid === 12)!
    assert.equal(merged.sha, HEAD, 'the head SHA stays the shown SHA')
    assert.deepEqual(merged.extraShas, [MERGE, SQUASH])
    assert.equal('extraShas' in open, false)
  })

  test('GitHub PR carries its merge commit only once merged; a test merge before that is not a build SHA', async () => {
    const recent = new Date(Date.now() - 60_000).toISOString()
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/user')) return jsonRes({ login: 'me' })
      if (url.includes('/issues?')) return jsonRes([])
      if (url.includes('/pulls?')) {
        return jsonRes([
          {
            number: 31,
            title: 'DEMO-301 merged',
            state: 'closed',
            merged_at: recent,
            head: { ref: 'feat/DEMO-301', sha: HEAD },
            base: { ref: 'main' },
            merge_commit_sha: MERGE,
            html_url: 'https://github.example.invalid/org/repo/pull/31',
            updated_at: recent,
            user: { login: 'dev' }
          },
          {
            number: 32,
            title: 'DEMO-302 open',
            state: 'open',
            merged_at: null,
            head: { ref: 'feat/DEMO-302', sha: OTHER },
            base: { ref: 'main' },
            merge_commit_sha: SQUASH,
            html_url: 'https://github.example.invalid/org/repo/pull/32',
            updated_at: recent,
            user: { login: 'dev' }
          }
        ])
      }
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
      token: 'ghp_synth_test_token',
      fetchImpl,
      now: Date.now()
    })
    const merged = res.events.find((e) => e.kind === 'mr' && e.mrIid === 31)!
    const open = res.events.find((e) => e.kind === 'mr' && e.mrIid === 32)!
    assert.equal(merged.sha, HEAD)
    assert.deepEqual(merged.extraShas, [MERGE])
    assert.equal('extraShas' in open, false)
  })
})

describe('v0.3.9 fix round 1', () => {
  const noteEvent = (id: string, repo: string, iid: number, sha: string, timestamp: number): RawEvent => ({
    id,
    provider: 'gitlab',
    ticketKey: null,
    kind: 'note',
    title: 'DEMO-1 review',
    author: 'Rev',
    subtitle: repo,
    body: 'review',
    repo,
    branch: 'development',
    sha,
    mrIid: iid,
    timestamp
  })

  test('1. an MR in another repo is not flagged while another MR of the ticket is in ticket.repo, in any order', () => {
    const mrApi = mrEvent('mr-api', API, 1, HEAD, TS + 10)
    const mrWorker = mrEvent('mr-worker', WORKER, 2, OTHER, TS + 30)
    for (const events of [[mrApi, mrWorker], [mrWorker, mrApi]]) {
      const res = run(events)
      assert.equal(correlationOf(res, 'mr-worker').status, 'cocok')
      assert.equal(bannerOf(res), 'cocok')
    }
  })

  test('1b. an MR in another repo is still flagged when no MR of the ticket is in ticket.repo', () => {
    const res = run([mrEvent('mr-worker', WORKER, 2, OTHER, TS + 30)])
    assert.equal(correlationOf(res, 'mr-worker').status, 'tidak_cocok')
    assert.equal(bannerOf(res), 'tidak_cocok')
  })

  test('2. with no MR event, a build is compared with the repo of the MR known from a note; a review commit is no head', () => {
    const wrongRepo = run([noteEvent('note', WORKER, 3, OTHER, TS + 10), buildEvent('b', API, HEAD, TS + 20, 9)])
    assert.equal(correlationOf(wrongRepo, 'b').status, 'tidak_cocok')
    const sameRepo = run([noteEvent('note', API, 3, OTHER, TS + 10), buildEvent('b', API, HEAD, TS + 20, 9)])
    assert.equal(correlationOf(sameRepo, 'b').status, 'cocok')
  })

  test('3. the ticket banner is the same in any order: tidak_cocok first, then the newest event, then the id', () => {
    const older = buildEvent('a-old', 'other-group/team/api', HEAD, TS + 20, 8)
    const newer = buildEvent('b-new', 'x/y/z', HEAD, TS + 40, 9)
    const reasons = [run([older, newer]), run([newer, older])].map((res) => res.tickets.find((t) => t.key === 'DEMO-1')!.correlation.reason)
    assert.equal(reasons[0], reasons[1])
    assert.ok(reasons[0].includes('x/y/z'), reasons[0])
  })

  test('4. an MR without a SHA does not clear a build when another MR of the same repo has a SHA that differs', () => {
    const mrSha = mrEvent('mr-sha', API, 1, HEAD, TS + 10)
    const mrNoSha = mrEvent('mr-nosha', API, 2, '', TS + 20)
    for (const events of [[mrSha, mrNoSha, buildEvent('b', API, OTHER, TS + 30, 9)], [buildEvent('b', API, OTHER, TS + 30, 9), mrNoSha, mrSha]]) {
      assert.equal(correlationOf(run(events), 'b').status, 'tidak_cocok')
    }
  })

  test('5. a build without a key prefers the ticket whose MR head matches over one whose merge commit matches', () => {
    const head = mrEvent('mr-1', API, 1, HEAD, TS + 10)
    const extra = { ...mrEvent('mr-2', API, 2, OTHER, TS + 20, { extraShas: [HEAD] }), title: 'DEMO-2 change' }
    const build = { ...buildEvent('b', API, HEAD, TS + 40, 9), title: 'Nightly build' }
    const tickets = [ticketRow('DEMO-1', API), ticketRow('DEMO-2', API)]
    for (const events of [[head, extra, build], [build, extra, head]]) {
      const b = run(events, tickets).events.find((e) => e.id === 'b')!
      assert.equal(b.ticketKey, 'DEMO-1')
      assert.equal(b.correlation.status, 'cocok')
    }
  })

  test('6. a SHA in two MRs of one ticket clears the build when any of them matches the repo, in any order', () => {
    const mrWorker = mrEvent('mr-w', WORKER, 1, HEAD, TS + 10)
    const mrApi = mrEvent('mr-a', API, 2, HEAD, TS + 20)
    const build = { ...buildEvent('b', API, HEAD, TS + 40, 9), title: 'Nightly build' }
    for (const events of [[mrWorker, mrApi, build], [mrApi, mrWorker, build]]) {
      const res = run(events)
      assert.equal(res.events.find((e) => e.id === 'b')!.correlation.status, 'cocok')
    }
  })

  test('7. a bare ticket repo matches an encoded Jenkins job, and stays ambiguous when several namespaces share the name', () => {
    const bare = run([buildEvent('b', API_ENCODED, HEAD, TS + 20, 9)], [ticketRow('DEMO-1', 'demo-api')])
    assert.equal(correlationOf(bare, 'b').status, 'cocok')
    const shared = run(
      [buildEvent('b', API_ENCODED, HEAD, TS + 20, 9), buildEvent('o', 'other-group/team/demo-api', OTHER, TS + 5, 3)],
      [ticketRow('DEMO-1', 'demo-api')]
    )
    assert.equal(correlationOf(shared, 'b').status, 'ambigu')
  })
})

describe('v0.3.9 fix round 2', () => {
  const noteEvent = (id: string, repo: string, iid: number, sha: string, timestamp: number): RawEvent => ({
    id,
    provider: 'gitlab',
    ticketKey: null,
    kind: 'note',
    title: 'DEMO-1 review',
    author: 'Rev',
    subtitle: repo,
    body: 'review',
    repo,
    branch: 'development',
    sha,
    mrIid: iid,
    timestamp
  })

  test('1. decoded Jenkins job repos enter the known namespaces: a bare ticket repo is ambiguous across two team namespaces', () => {
    const teamA = 'ci/dev/new/team-a%2Fdemo-api'
    const teamB = 'ci/dev/new/team-b%2Fdemo-api'
    const res = run(
      [buildEvent('a', teamA, HEAD, TS + 10, 9), buildEvent('b', teamB, OTHER, TS + 20, 8)],
      [ticketRow('DEMO-1', 'demo-api')]
    )
    for (const id of ['a', 'b']) {
      const c = correlationOf(res, id)
      assert.equal(c.status, 'ambigu', id)
      assert.match(c.reason, /team-a\/demo-api|team-b\/demo-api/, 'reason shows the decoded repo path')
    }
    assert.match(correlationOf(res, 'a').reason, /"team-a\/demo-api"/)
    assert.match(correlationOf(res, 'b').reason, /"team-b\/demo-api"/)
  })

  test('2. two notes on MRs in different repos with the same timestamp give the same result in either order', () => {
    const noteApi = noteEvent('n-api', API, 1, HEAD, TS + 10)
    const noteWorker = noteEvent('n-worker', WORKER, 2, OTHER, TS + 10)
    const snapshot = (events: RawEvent[]) => {
      const res = run(events)
      const t = res.tickets.find((x) => x.key === 'DEMO-1')!
      return { banner: t.correlation.status, reason: t.correlation.reason, mrIid: t.mr?.iid, mrRepo: t.mr?.repo }
    }
    const a = snapshot([noteApi, noteWorker])
    const b = snapshot([noteWorker, noteApi])
    assert.deepEqual(a, b)
    // Tie rule: same timestamp, lower iid wins.
    assert.equal(a.mrIid, 1)
    assert.equal(a.mrRepo, API)
  })
})

describe('v0.3.9 fix round 3', () => {
  test('a PR and its Approved review on the same timestamp show Approved, in either order', () => {
    const pr = mrEvent('pr-1', API, 5, HEAD, TS + 10, { provider: 'github' })
    const review = { ...mrEvent('rev-1', API, 5, HEAD, TS + 10, { provider: 'github' }), kind: 'note' as const, stateLabel: 'Approved', stateTone: 'green' as const }
    for (const events of [[pr, review], [review, pr]]) {
      const t = run(events).tickets.find((x) => x.key === 'DEMO-1')!
      assert.equal(t.mr?.reviewLabel, 'Approved')
    }
  })
})
