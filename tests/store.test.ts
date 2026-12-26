import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ActivityEvent, AppSnapshot, OrcaBotChatSummary, OrcaDestinations, TicketOrcaLink, TicketRecord } from '../src/protocol'
import { DEFAULT_SETTINGS } from '../src/protocol'
import {
  PANEL_MAX_OBJECTS,
  PANEL_POST_MAX_BYTES,
  PANEL_RESULT_MAX_BYTES,
  STORAGE_MAX_BYTES,
  boundBotChatsForResult,
  boundDestinationsForResult,
  boundNotifyEventsForPost,
  boundSnapshotForResult,
  countJsonObjects,
  createEmptyModeState,
  measureJsonBytes,
  measurePanelPostBytes,
  measureStructuredCloneBytes,
  toJsonSafe,
  trimForPersistence
} from '../src/core/store'

const BIG_TEXT = 'é😀 data besar ' .repeat(4_000)

function makeHugeEvent(i: number): ActivityEvent {
  return {
    id: `e-${i}`,
    provider: i % 3 === 0 ? 'kerjan' : i % 3 === 1 ? 'gitlab' : 'jenkins',
    ticketKey: `DEMO-${i}`,
    kind: 'comment',
    title: `Judul ${i} ${BIG_TEXT.slice(0, 2000)}`,
    author: `Penulis ${i} ${BIG_TEXT.slice(0, 500)}`,
    subtitle: `Sub ${i} ${BIG_TEXT.slice(0, 1000)}`,
    body: BIG_TEXT,
    logSnippet: `Log ${i}\n${BIG_TEXT}`,
    url: `https://example.invalid/${'path/'.repeat(200)}${i}`,
    repo: `team-${i % 5}/repo-${i % 7}`,
    sha: 'abcdef123456',
    branch: `branch-${i}`,
    stateLabel: 'In progress',
    stateTone: 'blue',
    timestamp: 10_000 - i,
    unread: i % 2 === 0,
    correlation: {
      status: 'cocok',
      reason: BIG_TEXT.slice(0, 4000),
      matchedBy: ['key', 'repo'],
      candidateTicketKeys: Array.from({ length: 50 }, (_, k) => `DEMO-${k}`)
    }
  }
}

function makeHugeTicket(i: number): TicketRecord {
  return {
    key: `DEMO-${i}`,
    title: `Tiket ${i} ${BIG_TEXT.slice(0, 2000)}`,
    state: 'In progress',
    tone: 'blue',
    repo: `team-${i % 5}/repo-${i % 7}`,
    url: `https://example.invalid/${'x'.repeat(500)}${i}`,
    follow: i % 4 === 0,
    mr: {
      iid: i + 1,
      repo: `team/repo-${i}`,
      targetBranch: 'development',
      reviewLabel: 'Waiting for review',
      reviewTone: 'blue',
      sha: 'abcdef123456',
      url: `https://example.invalid/${'m'.repeat(500)}`
    },
    build: {
      number: i + 1,
      jobName: `job/${BIG_TEXT.slice(0, 1000)}`,
      branch: 'main',
      resultLabel: 'Failed',
      resultTone: 'red',
      sha: 'abcdef123456',
      url: `https://example.invalid/${'b'.repeat(500)}`
    },
    correlation: {
      status: 'cocok',
      reason: BIG_TEXT.slice(0, 3000),
      matchedBy: ['key'],
      candidateTicketKeys: ['DEMO-1', 'DEMO-2']
    },
    updatedAt: 10_000 - i
  }
}

function makeHugeLink(i: number): TicketOrcaLink {
  return {
    id: `link-${i}`,
    ticketKey: `DEMO-${i}`,
    kind: 'bot',
    targetId: `bot-${i}`,
    targetName: `Target ${i} ${BIG_TEXT.slice(0, 1000)}`,
    chatId: `chat-${i}-${'c'.repeat(500)}`,
    chatTitle: BIG_TEXT.slice(0, 2000),
    messageId: `msg-${i}-${'m'.repeat(200)}`,
    recipients: Array.from({ length: 30 }, (_, k) => `recipient-${k}-${'r'.repeat(300)}`),
    targetConfirmed: true,
    linkedAt: 10_000
  }
}

function makeHugeState() {
  const state = createEmptyModeState()
  state.demoSeq = 7
  state.paused = true
  state.baselineDone = ['kerjan', 'gitlab']
  state.events = Array.from({ length: 180 }, (_, i) => makeHugeEvent(i))
  state.tickets = Array.from({ length: 110 }, (_, i) => makeHugeTicket(i))
  state.followedKeys = Array.from({ length: 250 }, (_, i) => `DEMO-${i}`)
  state.seenIds = {
    kerjan: Array.from({ length: 550 }, (_, i) => `kerjan-seen-${i}-${'s'.repeat(200)}`),
    gitlab: Array.from({ length: 550 }, (_, i) => `gitlab-seen-${i}-${'s'.repeat(200)}`),
    jenkins: Array.from({ length: 550 }, (_, i) => `jenkins-seen-${i}-${'s'.repeat(200)}`),
    jira: [],
    linear: [],
    github: []
  }
  state.providerHealth.kerjan.lastError = BIG_TEXT.slice(0, 2000)
  state.providerHealth.kerjan.state = 'backoff'
  for (let i = 0; i < 150; i++) {
    state.links[`DEMO-${i}`] = Array.from({ length: 20 }, (_, k) => makeHugeLink(i * 100 + k))
  }
  return state
}

describe('storage and panel payload bounds', () => {
  test('measures structured-clone overhead beyond JSON bytes', () => {
    const value = { a: 1, b: 2, c: ['x', 'y', 'z'] }
    assert.ok(measureStructuredCloneBytes(value) > measureJsonBytes(value))
    assert.ok(measurePanelPostBytes('delivery.notify', { events: [] }) > 0)
  })

  test('trimForPersistence stays under storage UTF-8 byte cap with multibyte large data', () => {
    const state = makeHugeState()
    const trimmed = trimForPersistence(state)
    assert.ok(measureJsonBytes(trimmed) <= STORAGE_MAX_BYTES)
    assert.ok(measureJsonBytes(trimmed) <= 256 * 1024)
    assert.equal(trimmed.demoSeq, 7)
    assert.equal(trimmed.paused, true)
    assert.deepEqual(trimmed.baselineDone.sort(), ['gitlab', 'kerjan'])
    // Small states stay intact.
    const small = createEmptyModeState()
    small.events = [
      {
        id: 'small-event',
        provider: 'kerjan',
        ticketKey: 'DEMO-1',
        kind: 'comment',
        title: 'Kecil',
        author: 'Sarah',
        subtitle: 'Sarah',
        body: 'Isi',
        timestamp: 1,
        unread: true,
        correlation: { status: 'cocok', reason: 'ok', matchedBy: ['key'] }
      }
    ]
    small.links['DEMO-1'] = [
      {
        id: 'l1',
        ticketKey: 'DEMO-1',
        kind: 'bot',
        targetId: 'bot',
        targetName: 'Delivery',
        chatId: 'chat',
        messageId: 'msg-1',
        targetConfirmed: true,
        linkedAt: 1
      }
    ]
    const kept = trimForPersistence(small)
    assert.equal(kept.events.length, 1)
    assert.equal(kept.links['DEMO-1'].length, 1)
    assert.ok(measureJsonBytes(kept) <= STORAGE_MAX_BYTES)
  })

  test('prioritizes open tickets ahead of done tickets beyond 120 and notes if open tickets are trimmed', () => {
    const state = createEmptyModeState()
    const now = Date.now()
    state.tickets = [
      ...Array.from({ length: 180 }, (_, i) => ({
        key: `OPEN-${i + 1}`,
        title: `Open ${i + 1}`,
        state: 'In progress',
        statusBucket: 'in_progress' as const,
        tone: 'blue' as const,
        repo: '',
        follow: false,
        correlation: { status: 'cocok' as const, reason: 'ok' },
        updatedAt: now - i * 1000
      })),
      ...Array.from({ length: 150 }, (_, i) => ({
        key: `DONE-${i + 1}`,
        title: `Done ${i + 1}`,
        state: 'Done',
        statusBucket: 'done' as const,
        tone: 'green' as const,
        repo: '',
        follow: false,
        correlation: { status: 'cocok' as const, reason: 'ok' },
        updatedAt: now - i * 1000
      }))
    ]
    const trimmed = trimForPersistence(state)
    assert.equal(trimmed.tickets.length, 300)
    assert.equal(trimmed.tickets.filter((t) => t.key.startsWith('OPEN-')).length, 180, 'all 180 open tickets must survive save/load')
    assert.equal(trimmed.tickets.filter((t) => t.key.startsWith('DONE-')).length, 120, 'done tickets trimmed first')
  })

  test('boundSnapshotForResult stays under 1 MiB and object cap including links/notifications', () => {
    const state = makeHugeState()
    const snapshot: AppSnapshot = {
      version: '0.3.3',
      versionLabel: 'v0.3.3',
      brand: 'Delivery Desk',
      mode: 'live',
      revision: 1,
      settings: { ...DEFAULT_SETTINGS, kerjanUrl: `https://example.invalid/${'u'.repeat(50_000)}` },
      paused: false,
      polling: false,
      nextPollAt: null,
      lastPollAt: null,
      unreadCount: 90,
      events: state.events,
      tickets: state.tickets,
      links: state.links,
      providers: state.providerHealth,
      secretStatus: {
        protection: 'os-keyring',
        configured: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false }
      },
      recentNotifications: state.events.slice(0, 5)
    }
    const bounded = boundSnapshotForResult(snapshot)
    assert.ok(measureStructuredCloneBytes(bounded) <= PANEL_RESULT_MAX_BYTES)
    assert.ok(measureStructuredCloneBytes(bounded) <= 1024 * 1024)
    assert.ok(countJsonObjects(bounded) <= PANEL_MAX_OBJECTS)
    assert.equal(bounded.truncated, true)
    assert.ok(bounded.truncatedNotice)
  })

  test('boundNotifyEventsForPost keeps panel post under 256 KiB including event overhead', () => {
    const events = Array.from({ length: 8 }, (_, i) => makeHugeEvent(i))
    const bounded = boundNotifyEventsForPost(events)
    assert.ok(bounded.length > 0)
    assert.ok(bounded.length <= 5)
    assert.ok(measurePanelPostBytes('delivery.notify', { events: bounded }) <= PANEL_POST_MAX_BYTES)
    assert.ok(measurePanelPostBytes('delivery.notify', { events: bounded }) <= 256 * 1024)
  })

  test('bounds destinations and bot chat list panel results under 1 MiB', () => {
    const huge = 'é'.repeat(5_000)
    const destinations: OrcaDestinations = {
      bots: Array.from({ length: 500 }, (_, i) => ({
        id: `bot-${i}`,
        name: `Bot ${i} ${huge.slice(0, 300)}`,
        agent: 'codex',
        paused: false,
        specialty: huge,
        hasHome: true
      })),
      agents: Array.from({ length: 300 }, (_, i) => ({ id: `agent-${i}`, name: `Agent ${i} ${huge.slice(0, 300)}` })),
      workspaces: Array.from({ length: 600 }, (_, i) => ({
        id: `ws-${i}`,
        name: `WS ${i}`,
        kind: 'worktree' as const,
        hostId: 'ssh:dev',
        path: `/srv/${huge}`,
        branch: 'main'
      })),
      capabilities: {
        orcaVersion: '1.4.316',
        botListAvailable: true,
        botChatsAvailable: true,
        botChatsNewAvailable: false,
        orchestrationSendAvailable: true,
        sendNewChatRequiresSenderIdentity: true,
        hasSenderIdentity: true,
        workspaceListAvailable: true,
        agentLaunchAvailable: true,
        agentInstalledAvailable: true,
        notes: Array.from({ length: 100 }, () => huge)
      },
      warnings: Array.from({ length: 100 }, () => huge)
    }
    const boundedDest = boundDestinationsForResult(destinations)
    assert.ok(measureStructuredCloneBytes(boundedDest) <= PANEL_RESULT_MAX_BYTES)
    assert.ok(measureStructuredCloneBytes(boundedDest) <= 1024 * 1024)
    assert.ok(countJsonObjects(boundedDest) <= PANEL_MAX_OBJECTS)

    const chats: OrcaBotChatSummary[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `chat-${i}`,
      title: `Chat ${i} ${huge.slice(0, 500)}`,
      lastActivityAt: i,
      home: false,
      closed: false,
      lastAsked: huge
    }))
    const boundedChats = boundBotChatsForResult({
      ok: true,
      chats,
      canCreateNew: false,
      newChatReason: huge
    })
    assert.ok(measureStructuredCloneBytes(boundedChats) <= PANEL_RESULT_MAX_BYTES)
    assert.ok(measureStructuredCloneBytes(boundedChats) <= 1024 * 1024)
    assert.ok(countJsonObjects(boundedChats) <= PANEL_MAX_OBJECTS)
  })

  test('toJsonSafe omits undefined properties and normalizes non-JSON values', () => {
    const circ: Record<string, unknown> = { ok: true, undef: undefined, badNum: Number.NaN, inf: Number.POSITIVE_INFINITY }
    circ.self = circ
    const out = toJsonSafe({
      root: circ,
      arr: [1, undefined, Number.NaN, new Date('2026-12-25T00:00:00.000Z'), new Map([['a', 1]])],
      fn: () => 'x',
      nested: { keep: 'yes', drop: undefined }
    }) as Record<string, unknown>
    const root = out.root as Record<string, unknown>
    assert.equal('undef' in root, false)
    assert.equal(root.badNum, null)
    assert.equal(root.inf, null)
    assert.equal(root.self, null)
    assert.equal('fn' in out, false)
    assert.deepEqual(out.nested, { keep: 'yes' })
    assert.deepEqual(out.arr, [1, null, null, '2026-12-25T00:00:00.000Z', null])
    assert.equal(toJsonSafe(undefined), null)
  })
})
