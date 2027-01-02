import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import * as workerModule from '../src/worker'
import { LIVE_STORAGE_KEY, createEmptyModeState } from '../src/core/store'
import { PROVIDER_IDS, type AppSnapshot } from '../src/protocol'
import { mountTestWorker } from './helpers/mockWorker'

// Worker-level: a new Jira or Linear ticket notifies once, and a later poll with nothing new stays silent.
const DAY = 86_400_000
const T0 = Date.now() - 3 * DAY
const iso = (ms: number) => new Date(ms).toISOString()

type Provider = 'jira' | 'linear'
const KEY: Record<Provider, string> = { jira: 'AB-9', linear: 'ENG-9' }
type World = { jira: Array<Record<string, unknown>>; linear: Array<Record<string, unknown>>; mrs: Array<Record<string, unknown>> }

function jiraIssue(key: string, created: number, updated: number) {
  return {
    id: key,
    key,
    fields: {
      summary: `Jira ${key}`,
      status: { name: 'To Do', statusCategory: { key: 'new' } },
      created: iso(created),
      updated: iso(updated),
      creator: { accountId: 'other', displayName: 'Sari' },
      assignee: { accountId: 'me', displayName: 'Me' },
      project: { key: 'AB', name: 'AB' },
      comment: { total: 0, comments: [] }
    }
  }
}

function linearIssue(identifier: string, created: number, updated: number, state = 'Todo') {
  return {
    id: `lin-${identifier}`,
    identifier,
    title: `Linear ${identifier}`,
    url: `https://linear.app/x/issue/${identifier}`,
    createdAt: iso(created),
    updatedAt: iso(updated),
    state: { name: state, type: 'unstarted' },
    creator: { id: 'other', name: 'Sari' },
    assignee: { id: 'me', name: 'Me' },
    team: { key: 'ENG', name: 'Eng' },
    comments: { nodes: [] }
  }
}

function installFetch(world: World): () => void {
  const orig = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url)
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (u.includes('/myself')) return json({ accountId: 'me', displayName: 'Me' })
    if (u.includes('search/jql')) return json({ issues: world.jira, isLast: true })
    if (u.includes('api.linear.app')) {
      return json({ data: { viewer: { id: 'me' }, issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: world.linear } } })
    }
    if (u.startsWith('https://gitlab.example.invalid')) {
      if (u.includes('/approvals')) return json({})
      if (u.includes('/notes')) return json([])
      return json(world.mrs)
    }
    return json([])
  }) as typeof fetch
  return () => {
    globalThis.fetch = orig
  }
}

function baselinedState() {
  const s = createEmptyModeState()
  s.baselineDone = [...PROVIDER_IDS]
  return s
}

async function mount(storage?: Record<string, unknown>, extra?: { settings?: Record<string, unknown>; secrets?: Record<string, string> }) {
  return mountTestWorker(workerModule, {
    secretProtection: 'os-keyring',
    storage,
    settings: {
      jiraEnabled: true, jiraUrl: 'https://site.atlassian.net', jiraEmail: 'r@example.invalid', jiraProjects: 'AB',
      linearEnabled: true, linearTeams: 'ENG',
      gitlabEnabled: true, gitlabUrl: 'https://gitlab.example.invalid', gitlabProjects: 'good/app',
      ...(extra?.settings ?? {})
    },
    secrets: extra?.secrets ?? { 'jira.token': 'jr-demo', 'linear.token': 'ln-demo', 'gitlab.token': 'gl-demo' }
  })
}

// Event ids in the notify posts (one post per poll that notified).
function notifiedIds(h: { posts: Array<{ event: string; payload?: unknown }> }): string[][] {
  return h.posts
    .filter((p) => p.event === 'delivery.notify')
    .map((p) => ((p.payload as { events?: Array<{ id: string }> }).events ?? []).map((e) => e.id))
}

function issueFor(provider: Provider, key: string, created: number, updated: number, state?: string) {
  return provider === 'jira' ? jiraIssue(key, created, updated) : linearIssue(key, created, updated, state)
}

// The ticket was created by the owner ("me"), so its "New ticket" is self-authored and never notifies.
function createdByMe(p: Provider, issue: Record<string, unknown>): Record<string, unknown> {
  if (p === 'jira') (issue.fields as Record<string, unknown>).creator = { accountId: 'me', displayName: 'Me' }
  else issue.creator = { id: 'me', name: 'Me' }
  return issue
}

function listFor(world: World, provider: Provider): Array<Record<string, unknown>> {
  return provider === 'jira' ? world.jira : world.linear
}

function mrFor(key: string, updated: number) {
  return { id: 901, iid: 901, title: `${key} change`, state: 'opened', target_branch: 'main', sha: 'aaa0901', updated_at: iso(updated), author: { name: 'Ben' } }
}

const PROVIDERS: Provider[] = ['jira', 'linear']

describe('worker-level: a new Jira or Linear ticket updated right after creation', () => {
  for (const p of PROVIDERS) {
    const key = KEY[p]
    const newId = `${p}:ticket:${key}`

    test(`${p}: one notification for "New ticket", silent unchanged poll, later real update notifies`, async () => {
      const world: World = { jira: [], linear: [], mrs: [] }
      listFor(world, p).push(issueFor(p, key, T0, T0 + 5))
      const restore = installFetch(world)
      const h = await mount({ [LIVE_STORAGE_KEY]: baselinedState() })
      try {
        const poll1 = await h.request<AppSnapshot>('delivery.pollNow')
        assert.deepEqual(poll1.events.filter((e) => e.unread).map((e) => e.id), [newId])
        assert.equal(notifiedIds(h).length, 1)
        assert.ok(notifiedIds(h)[0]!.includes(newId))
        assert.equal(notifiedIds(h)[0]!.length, 1, 'only New ticket is notified, not the updated event too')

        const poll2 = await h.request<AppSnapshot>('delivery.pollNow')
        assert.deepEqual(poll2.events.filter((e) => e.unread).map((e) => e.id), [newId])
        assert.equal(notifiedIds(h).length, 1, 'an unchanged poll is silent')

        listFor(world, p)[0] = issueFor(p, key, T0, T0 + 60_000, 'In Progress')
        await h.request('delivery.pollNow')
        assert.equal(notifiedIds(h).length, 2, 'a later real update notifies')
        assert.ok(notifiedIds(h)[1]!.some((id) => id.startsWith(`${p}:status:${key}:`)))
      } finally {
        await h.deactivate()
        restore()
      }
    })

    test(`${p}: a restart between poll 1 and poll 2 stays silent`, async () => {
      const world: World = { jira: [], linear: [], mrs: [] }
      listFor(world, p).push(issueFor(p, key, T0, T0 + 5))
      const restore = installFetch(world)
      const first = await mount({ [LIVE_STORAGE_KEY]: baselinedState() })
      let saved: { storage: Record<string, unknown>; settings: Record<string, unknown>; secrets: Record<string, string> }
      try {
        await first.request('delivery.pollNow')
        assert.equal(notifiedIds(first).length, 1)
        saved = first.data() as typeof saved
      } finally {
        await first.deactivate()
      }
      const second = await mountTestWorker(workerModule, { secretProtection: 'os-keyring', storage: saved.storage, settings: saved.settings, secrets: saved.secrets })
      try {
        await second.request('delivery.pollNow')
        assert.equal(notifiedIds(second).length, 0, 'no notification after the restart')
      } finally {
        await second.deactivate()
        restore()
      }
    })

    test(`${p}: a ticket I created, later assigned to me: the first poll notifies "Ticket updated" once, the next unchanged poll is silent`, async () => {
      const world: World = { jira: [], linear: [], mrs: [] }
      listFor(world, p).push(createdByMe(p, issueFor(p, key, T0, T0 + 5)))
      const restore = installFetch(world)
      const h = await mount({ [LIVE_STORAGE_KEY]: baselinedState() })
      try {
        await h.request('delivery.pollNow')
        assert.equal(notifiedIds(h).length, 1)
        assert.equal(notifiedIds(h)[0]!.length, 1)
        assert.ok(notifiedIds(h)[0]![0]!.startsWith(`${p}:status:${key}:`), 'the notified event is the update')
        await h.request('delivery.pollNow')
        assert.equal(notifiedIds(h).length, 1, 'the next unchanged poll is silent')
      } finally {
        await h.deactivate()
        restore()
      }
    })

    test(`${p}: case A, a ticket reassigned away for one poll and back with a status change, notifies`, async () => {
      const world: World = { jira: [], linear: [], mrs: [] }
      const seen = issueFor(p, key, T0 - DAY, T0 - DAY)
      listFor(world, p).push(seen)
      const restore = installFetch(world)
      const h = await mount({ [LIVE_STORAGE_KEY]: baselinedState() })
      try {
        await h.request('delivery.pollNow')
        listFor(world, p).length = 0
        await h.request('delivery.pollNow')
        listFor(world, p).push(issueFor(p, key, T0 - DAY, T0 + 60_000, 'In Progress'))
        await h.request('delivery.pollNow')
        const after = notifiedIds(h)
        assert.equal(after.length, 2, 'the comeback poll notifies once')
        assert.ok(after[1]!.some((id) => id.startsWith(`${p}:status:${key}:`)), 'the notified event is this ticket\'s update')
      } finally {
        await h.deactivate()
        restore()
      }
    })

    test(`${p}: case B, a new ticket with an MR a few seconds later, poll 2 is silent`, async () => {
      const world: World = { jira: [], linear: [], mrs: [mrFor(key, T0 + 3_000)] }
      listFor(world, p).push(issueFor(p, key, T0, T0 + 5))
      const restore = installFetch(world)
      const h = await mount({ [LIVE_STORAGE_KEY]: baselinedState() })
      try {
        await h.request('delivery.pollNow')
        assert.ok(notifiedIds(h)[0]?.includes(newId), 'poll 1 notifies New ticket')
        await h.request('delivery.pollNow')
        assert.equal(notifiedIds(h).length, 1, 'poll 2 with nothing changed is silent')
      } finally {
        await h.deactivate()
        restore()
      }
    })
  }
})
