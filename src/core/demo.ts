import type {
  ActivityEvent,
  OrcaBotChatSummary,
  OrcaDestinations,
  ProviderHealth,
  ProviderId,
  TicketOrcaLink,
  TicketRecord
} from '../protocol'
import type { PersistedModeState } from './store'
import { LEGACY_LABELS, LEGACY_NAMES } from './demoLegacy'

const MINUTE = 60_000

export interface DemoDataset {
  tickets: TicketRecord[]
  events: ActivityEvent[]
  links: Record<string, TicketOrcaLink[]>
  providers: Record<ProviderId, ProviderHealth>
}

export function createDemoDataset(now = Date.now()): DemoDataset {
  const tickets: TicketRecord[] = [
    {
      key: 'DEMO-101',
      title: 'Export transaction summary to CSV',
      state: 'in_progress',
      provider: 'kerjan',
      statusBucket: 'in_progress',
      tone: 'blue',
      repo: 'reporting-service',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      assignee: 'Alex Rivera',
      creator: 'Sarah Chen',
      follow: true,
      mr: {
        iid: 42,
        repo: 'reporting-service',
        sourceBranch: 'feature/DEMO-101-csv-export',
        targetBranch: 'main',
        reviewLabel: 'Merged',
        reviewTone: 'violet',
        sha: 'a1b2c3d4e5f6',
        url: 'https://gitlab.example.invalid/demo-team/reporting-service/-/merge_requests/42'
      },
      build: {
        number: 118,
        jobName: 'reporting-service/main',
        branch: 'main',
        resultLabel: 'Failed',
        resultTone: 'red',
        sha: 'a1b2c3d4e5f6',
        url: 'https://jenkins.example.invalid/job/reporting-service/job/main/118/'
      },
      correlation: {
        status: 'cocok',
        reason: 'Linked through key, repo, and SHA (synthetic demo data).',
        matchedBy: ['key', 'repo', 'sha']
      },
      updatedAt: now - 2 * MINUTE
    },
    {
      key: 'DEMO-102',
      title: 'Filter date range on the summary',
      state: 'In review',
      provider: 'kerjan',
      statusBucket: 'review',
      tone: 'amber',
      repo: 'web-app',
      url: 'https://kerjan.example.invalid/tickets/DEMO-102',
      assignee: 'Alex Rivera',
      creator: 'Adam Brooks',
      follow: true,
      mr: {
        iid: 57,
        repo: 'web-app',
        sourceBranch: 'feature/DEMO-102-date-range-filter-and-validation',
        targetBranch: 'development',
        reviewLabel: 'Changes requested',
        reviewTone: 'amber',
        sha: 'f0e1d2c3b4a5',
        url: 'https://gitlab.example.invalid/demo-team/web-app/-/merge_requests/57'
      },
      build: {
        number: 204,
        jobName: 'web-app/development',
        branch: 'development',
        resultLabel: 'Succeeded',
        resultTone: 'green',
        sha: '998877665544',
        url: 'https://jenkins.example.invalid/job/web-app/job/development/204/'
      },
      correlation: {
        status: 'tidak_cocok',
        reason: 'Build SHA (9988776) differs from MR SHA (f0e1d2c). Check again before release.',
        matchedBy: ['key', 'repo'],
        candidateTicketKeys: ['DEMO-102']
      },
      updatedAt: now - 14 * MINUTE
    },
    {
      key: 'DEMO-103',
      title: 'Validate contact import file format',
      state: 'Done',
      provider: 'kerjan',
      statusBucket: 'done',
      tone: 'green',
      repo: 'contact-service',
      url: 'https://kerjan.example.invalid/tickets/DEMO-103',
      assignee: 'Alex Rivera',
      creator: 'Dana Kim',
      follow: false,
      mr: {
        iid: 31,
        repo: 'contact-service',
        sourceBranch: 'fix/DEMO-103-contact-import-format',
        targetBranch: 'development',
        reviewLabel: 'Merged',
        reviewTone: 'violet',
        sha: '112233445566',
        url: 'https://gitlab.example.invalid/demo-team/contact-service/-/merge_requests/31'
      },
      build: {
        number: 89,
        jobName: 'contact-service/development',
        branch: 'development',
        resultLabel: 'Succeeded',
        resultTone: 'green',
        sha: '112233445566',
        url: 'https://jenkins.example.invalid/job/contact-service/job/development/89/'
      },
      correlation: {
        status: 'cocok',
        reason: 'Linked through key, repo, and SHA (synthetic demo data).',
        matchedBy: ['key', 'repo', 'sha']
      },
      updatedAt: now - 31 * MINUTE
    },
    {
      key: 'DEMO-104',
      title: 'Search the list by label',
      state: 'not_started',
      provider: 'kerjan',
      statusBucket: 'todo',
      tone: 'gray',
      repo: 'web-app',
      url: 'https://kerjan.example.invalid/tickets/DEMO-104',
      assignee: 'Alex Rivera',
      creator: 'Adam Brooks',
      follow: false,
      correlation: {
        status: 'cocok',
        reason: 'Synthetic demo ticket with no MR or build.',
        matchedBy: ['key']
      },
      updatedAt: now - 48 * MINUTE
    }
  ]

  const events: ActivityEvent[] = [
    {
      id: 'demo:kerjan:DEMO-101:c1',
      provider: 'kerjan',
      ticketKey: 'DEMO-101',
      kind: 'comment',
      title: 'New comment',
      author: 'Sarah',
      subtitle: 'Sarah · Export date format',
      body: 'Can the date column use the user\'s local time zone? Right now the sample export still shows UTC.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      repo: 'reporting-service',
      timestamp: now - 2 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Synthetic demo data.', matchedBy: ['key'] }
    },
    {
      id: 'demo:kerjan:DEMO-101:status:1',
      provider: 'kerjan',
      ticketKey: 'DEMO-101',
      kind: 'status',
      title: 'Status: in_progress',
      author: 'Alex',
      subtitle: 'todo → in_progress',
      body: 'Status changed from todo to in_progress.\nKeep tenant_id and not_found unchanged.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      repo: 'reporting-service',
      stateLabel: 'in_progress',
      stateTone: 'blue',
      timestamp: now - 4 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Synthetic demo data.', matchedBy: ['key'] }
    },
    {
      id: 'demo:jenkins:reporting-service:118',
      provider: 'jenkins',
      ticketKey: 'DEMO-101',
      kind: 'build',
      title: 'Build #118 failed',
      author: 'reporting-service',
      subtitle: 'reporting-service · 1 test failed',
      body: 'The CSV export test failed because the time zone in the result file differs from what was expected.',
      logSnippet: 'TestExportDate   FAIL\nExpected   09.00 UTC+7\nGot        02.00 UTC',
      url: 'https://jenkins.example.invalid/job/reporting-service/job/main/118/',
      repo: 'reporting-service',
      branch: 'main',
      sha: 'a1b2c3d4e5f6',
      buildNumber: 118,
      stateLabel: 'Failed',
      stateTone: 'red',
      timestamp: now - 6 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Linked through key, repo, and SHA.', matchedBy: ['key', 'repo', 'sha'] }
    },
    {
      id: 'demo:gitlab:57:n1',
      provider: 'gitlab',
      ticketKey: 'DEMO-102',
      kind: 'note',
      title: 'Changes requested',
      author: 'Ben',
      subtitle: 'Ben · MR !57 · web-app',
      body: 'Please limit the end date so it cannot be picked earlier than the start date.',
      url: 'https://gitlab.example.invalid/demo-team/web-app/-/merge_requests/57',
      repo: 'web-app',
      branch: 'development',
      sourceBranch: 'feature/DEMO-102-date-range-filter-and-validation',
      sha: 'f0e1d2c3b4a5',
      mrIid: 57,
      stateLabel: 'Changes requested',
      stateTone: 'amber',
      timestamp: now - 14 * MINUTE,
      unread: true,
      correlation: {
        status: 'tidak_cocok',
        reason: 'Build SHA (9988776) differs from MR SHA (f0e1d2c).',
        matchedBy: ['key', 'repo'],
        candidateTicketKeys: ['DEMO-102']
      }
    },
    {
      id: 'demo:gitlab:31:merged',
      provider: 'gitlab',
      ticketKey: 'DEMO-103',
      kind: 'mr',
      title: 'MR !31 merged',
      author: 'Dana',
      subtitle: 'contact-service → development',
      body: 'The contact import file format validation has been merged into the development branch.',
      url: 'https://gitlab.example.invalid/demo-team/contact-service/-/merge_requests/31',
      repo: 'contact-service',
      branch: 'development',
      sourceBranch: 'fix/DEMO-103-contact-import-format',
      sha: '112233445566',
      mrIid: 31,
      stateLabel: 'Merged',
      stateTone: 'violet',
      timestamp: now - 31 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Linked through key and repo.', matchedBy: ['key', 'repo'] }
    },
    {
      id: 'demo:kerjan:DEMO-104:assigned',
      provider: 'kerjan',
      ticketKey: 'DEMO-104',
      kind: 'status',
      title: 'Ticket assigned',
      author: 'Adam',
      subtitle: 'Adam · Search by label',
      body: 'Add a label filter to the sample data list. Several labels can be selected at once.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-104',
      repo: 'web-app',
      timestamp: now - 48 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Synthetic demo data.', matchedBy: ['key'] }
    }
  ]

  // Synthetic tracker items (Jira, Linear, GitHub Issues). Keys are namespaced like the live ones.
  const trackerTickets: TicketRecord[] = [
    {
      key: 'JIRA:SYN-7',
      title: 'Validate phone number on the contact form',
      state: 'In review',
      provider: 'jira',
      statusCategory: 'indeterminate',
      statusBucket: 'review',
      tone: 'amber',
      repo: '',
      url: 'https://jira.example.invalid/browse/SYN-7',
      assignee: 'Alex Rivera',
      creator: 'Rachel Park',
      follow: false,
      correlation: { status: 'cocok', reason: 'Recorded directly on the Jira ticket.', matchedBy: ['key'] },
      updatedAt: now - 9 * MINUTE
    },
    {
      key: 'LINEAR:ENG-42',
      title: 'Migrate the notification queue',
      state: 'In progress',
      provider: 'linear',
      statusCategory: 'started',
      statusBucket: 'in_progress',
      tone: 'blue',
      repo: '',
      url: 'https://linear.example.invalid/issue/ENG-42',
      assignee: 'Alex Rivera',
      creator: 'Dan Patel',
      follow: false,
      correlation: { status: 'cocok', reason: 'Recorded directly on the Linear ticket.', matchedBy: ['key'] },
      updatedAt: now - 14 * MINUTE
    },
    {
      key: 'GH:example/synthetic-service#18',
      title: 'Upload file size limit',
      state: 'Open',
      provider: 'github',
      statusCategory: 'open',
      statusBucket: 'todo',
      tone: 'gray',
      repo: 'example/synthetic-service',
      url: 'https://github.example.invalid/example/synthetic-service/issues/18',
      assignee: 'Alex Rivera',
      creator: 'octo-reporter',
      follow: false,
      correlation: { status: 'cocok', reason: 'Recorded directly on the GitHub issue.', matchedBy: ['key'] },
      updatedAt: now - 20 * MINUTE
    }
  ]

  const trackerEvents: ActivityEvent[] = [
    {
      id: 'demo:jira:SYN-7:status',
      provider: 'jira',
      ticketKey: 'JIRA:SYN-7',
      kind: 'status',
      title: 'Status: In review',
      author: 'Rachel',
      subtitle: 'SYN-7 · SYN',
      body: 'Validate phone number on the contact form',
      url: 'https://jira.example.invalid/browse/SYN-7',
      stateLabel: 'In review',
      stateTone: 'blue',
      timestamp: now - 9 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Recorded directly on the Jira ticket.', matchedBy: ['key'] }
    },
    {
      id: 'demo:linear:ENG-42:comment',
      provider: 'linear',
      ticketKey: 'LINEAR:ENG-42',
      kind: 'comment',
      title: 'New comment',
      author: 'Dan',
      subtitle: 'Dan · ENG-42',
      body: 'The second queue has been tested with synthetic load. Move on to the next stage?',
      url: 'https://linear.example.invalid/issue/ENG-42#comment-1',
      timestamp: now - 14 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Recorded directly on the Linear ticket.', matchedBy: ['key'] }
    },
    {
      id: 'demo:github:example/synthetic-service#18:opened',
      provider: 'github',
      ticketKey: 'GH:example/synthetic-service#18',
      kind: 'ticket',
      title: 'Issue updated',
      author: 'sample-user',
      subtitle: 'example/synthetic-service · #18',
      body: 'Upload file size limit',
      url: 'https://github.example.invalid/example/synthetic-service/issues/18',
      repo: 'example/synthetic-service',
      stateLabel: 'Open',
      stateTone: 'blue',
      timestamp: now - 20 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Recorded directly on the GitHub issue.', matchedBy: ['key'] }
    },
    {
      id: 'demo:github:example/synthetic-service#24:pr:open',
      provider: 'github',
      ticketKey: null,
      kind: 'mr',
      title: 'PR #24 · Open',
      author: 'sample-dev',
      subtitle: 'example/synthetic-service → main',
      body: 'Add streaming CSV upload validation (synthetic demo PR).',
      url: 'https://github.example.invalid/example/synthetic-service/pull/24',
      repo: 'example/synthetic-service',
      branch: 'main',
      sourceBranch: 'feature/streaming-csv-upload',
      sha: 'd4e5f6a7b8c9',
      mrIid: 24,
      stateLabel: 'Open',
      stateTone: 'blue',
      timestamp: now - 24 * MINUTE,
      unread: false,
      correlation: { status: 'belum_terhubung', reason: 'Synthetic demo pull request.', matchedBy: [] }
    },
    {
      id: 'demo:github:example/synthetic-service:run:55:completed:failure',
      provider: 'github',
      ticketKey: null,
      kind: 'build',
      title: 'CI #55 failed',
      author: 'GitHub Actions',
      subtitle: 'example/synthetic-service · main',
      body: 'Run workflow checks\nBranch: main\nSHA: d4e5f6a7b8c9\nConclusion: failure',
      url: 'https://github.example.invalid/example/synthetic-service/actions/runs/55',
      repo: 'example/synthetic-service',
      branch: 'main',
      sourceBranch: 'feature/streaming-csv-upload',
      sha: 'd4e5f6a7b8c9',
      buildNumber: 55,
      stateLabel: 'Failed',
      stateTone: 'red',
      timestamp: now - 28 * MINUTE,
      unread: false,
      correlation: { status: 'belum_terhubung', reason: 'Synthetic demo workflow run.', matchedBy: [] }
    }
  ]

  const links: Record<string, TicketOrcaLink[]> = {}

  const makeHealth = (provider: ProviderId, itemCount: number): ProviderHealth => ({
    provider,
    state: 'demo',
    lastAttemptAt: now,
    lastSuccessAt: now,
    nextRetryAt: null,
    consecutiveErrors: 0,
    lastError: null,
    baselineDone: true,
    itemCount
  })

  return {
    tickets: [...tickets, ...trackerTickets],
    events: [...events, ...trackerEvents],
    links,
    providers: {
      kerjan: makeHealth('kerjan', 2),
      gitlab: makeHealth('gitlab', 2),
      jenkins: makeHealth('jenkins', 1),
      jira: makeHealth('jira', 1),
      linear: makeHealth('linear', 1),
      github: makeHealth('github', 3)
    }
  }
}

export function createDemoFollowUpEvent(seq: number, now = Date.now()): ActivityEvent | null {
  if (seq === 0) {
    return {
      id: 'demo:kerjan:DEMO-101:c2',
      provider: 'kerjan',
      ticketKey: 'DEMO-101',
      kind: 'comment',
      title: 'New comment (demo)',
      author: 'Sarah',
      subtitle: 'Sarah · Sample attachment',
      body: 'A sample synthetic CSV file was added to the demo ticket. Also check the time zone display, UTC+8.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      repo: 'reporting-service',
      timestamp: now,
      unread: true,
      correlation: { status: 'cocok', reason: 'Synthetic demo data.', matchedBy: ['key'] }
    }
  }
  if (seq === 1) {
    return {
      id: 'demo:gitlab:57:approved',
      provider: 'gitlab',
      ticketKey: 'DEMO-102',
      kind: 'note',
      title: 'Review approved (demo)',
      author: 'Ben',
      subtitle: 'Ben · MR !57 approved',
      body: 'The date range validation on the demo data is correct and the review is approved.',
      url: 'https://gitlab.example.invalid/demo-team/web-app/-/merge_requests/57',
      repo: 'web-app',
      branch: 'development',
      sourceBranch: 'feature/DEMO-102-date-range-filter-and-validation',
      sha: 'f0e1d2c3b4a5',
      mrIid: 57,
      stateLabel: 'Approved',
      stateTone: 'green',
      timestamp: now,
      unread: true,
      correlation: { status: 'cocok', reason: 'Synthetic demo data.', matchedBy: ['key', 'repo'] }
    }
  }
  return null
}

// L7: Synthetic-only destinations for Demo mode — never read real host bots, agents, or workspaces.
export function createDemoDestinations(): OrcaDestinations {
  return {
    bots: [
      { id: 'demo-bot-delivery', name: 'Bot Demo Delivery', agent: 'demo-agent', paused: false, specialty: 'Synthetic bot for the demo preview', hasHome: true },
      { id: 'demo-bot-review', name: 'Bot Demo Review', agent: 'demo-agent', paused: false, specialty: 'Synthetic review bot for the demo', hasHome: true }
    ],
    agents: [
      { id: 'demo-agent-a', name: 'Agent Demo Alpha' },
      { id: 'demo-agent-b', name: 'Agent Demo Beta' }
    ],
    workspaces: [
      { id: 'demo-ws-1', name: 'reporting-service', kind: 'worktree', hostId: 'demo-local', path: '/demo/reporting-service', branch: 'main' },
      { id: 'demo-ws-2', name: 'web-app', kind: 'worktree', hostId: 'demo-local', path: '/demo/web-app', branch: 'development' }
    ],
    capabilities: {
      orcaVersion: 'demo',
      botListAvailable: true,
      botChatsAvailable: true,
      botChatsNewAvailable: false,
      orchestrationSendAvailable: false,
      sendNewChatRequiresSenderIdentity: true,
      hasSenderIdentity: false,
      workspaceListAvailable: true,
      agentLaunchAvailable: false,
      agentInstalledAvailable: true,
      notes: ['Demo mode is on: the destination list is synthetic and does not read real host metadata.']
    },
    warnings: []
  }
}

export function createDemoBotChats(botName: string, now = Date.now()): {
  ok: boolean
  chats: OrcaBotChatSummary[]
  canCreateNew: boolean
  newChatReason: string
} {
  if (botName === 'Bot Demo Review') {
    return {
      ok: true,
      chats: [
        { id: 'demo-chat-rev-1', title: 'Review DEMO-102', lastActivityAt: now - 5 * MINUTE, home: false, closed: false },
        { id: 'demo-chat-rev-home', title: 'Home Chat', lastActivityAt: now - 60 * MINUTE, home: true, closed: false }
      ],
      canCreateNew: false,
      newChatReason: 'Demo mode: creating a new chat is only simulated locally.'
    }
  }
  return {
    ok: true,
    chats: [
      { id: 'demo-chat-del-1', title: 'CSV export DEMO-101', lastActivityAt: now - 3 * MINUTE, home: false, closed: false },
      { id: 'demo-chat-del-home', title: 'Home Chat', lastActivityAt: now - 90 * MINUTE, home: true, closed: false }
    ],
    canCreateNew: false,
    newChatReason: 'Demo mode: creating a new chat is only simulated locally.'
  }
}

// Synthetic demo data saved by 0.2.0 (dataset version 1) used Indonesian names and labels.
// Version 2 is English. Version 3 additively includes the synthetic GitHub PR #24 and Actions #55
// events for existing non-empty demo stores. Version 4 additively fills sourceBranch on matching
// synthetic MR/PR events and ticket.mr entries without altering existing fields, follows, links,
// read state, or timestamps.
export const DEMO_DATASET_VERSION = 4

const DEMO_V3_EVENT_IDS = [
  'demo:github:example/synthetic-service#24:pr:open',
  'demo:github:example/synthetic-service:run:55:completed:failure'
]

export function upgradeDemoState(state: PersistedModeState, now = Date.now()): PersistedModeState {
  const version = state.datasetVersion ?? 1
  if (version >= DEMO_DATASET_VERSION) return state

  let current = state
  if (version < 2) {
    let text = JSON.stringify(current)
    for (const [from, to] of LEGACY_NAMES) text = text.split(from).join(to)
    for (const [from, to] of LEGACY_LABELS) text = text.split(JSON.stringify(from)).join(JSON.stringify(to))
    const renamed = JSON.parse(text) as PersistedModeState

    const seed = createDemoDataset(now)
    const seedEvents = new Map<string, ActivityEvent>()
    for (const e of seed.events) seedEvents.set(e.id, e)
    for (let seq = 0; seq <= current.demoSeq; seq++) {
      const followUp = createDemoFollowUpEvent(seq, now)
      if (followUp) seedEvents.set(followUp.id, followUp)
    }
    const seedTickets = new Map(seed.tickets.map((t) => [t.key, t]))

    current = {
      ...renamed,
      datasetVersion: 2,
      events: renamed.events.map((e) => {
        const fresh = seedEvents.get(e.id)
        return fresh ? { ...fresh, timestamp: e.timestamp, unread: e.unread } : e
      }),
      tickets: renamed.tickets.map((t) => {
        const fresh = seedTickets.get(t.key)
        return fresh
          ? { ...t, title: fresh.title, state: fresh.state, tone: fresh.tone, repo: fresh.repo, url: fresh.url, correlation: fresh.correlation }
          : t
      })
    }
  }

  if (current.events.length === 0 && current.tickets.length === 0) {
    return { ...current, datasetVersion: DEMO_DATASET_VERSION }
  }

  const existingIds = new Set(current.events.map((e) => e.id))
  const seed = createDemoDataset(now)
  const additions = version < 3
    ? seed.events.filter((e) => DEMO_V3_EVENT_IDS.includes(e.id) && !existingIds.has(e.id))
    : []
  const seedEventSource = new Map<string, string>()
  for (const se of seed.events) {
    if (se.sourceBranch) seedEventSource.set(se.id, se.sourceBranch)
  }
  const seedTicketMrSource = new Map<string, string>()
  for (const st of seed.tickets) {
    if (st.mr?.sourceBranch) seedTicketMrSource.set(st.key, st.mr.sourceBranch)
  }
  const approvedSeed = createDemoFollowUpEvent(1, now)
  if (approvedSeed?.sourceBranch) seedEventSource.set(approvedSeed.id, approvedSeed.sourceBranch)

  const patchedEvents = current.events.map((e) => {
    if (e.sourceBranch) return e
    const src = seedEventSource.get(e.id)
    return src ? { ...e, sourceBranch: src } : e
  })
  const patchedTickets = current.tickets.map((t) => {
    if (!t.mr || t.mr.sourceBranch) return t
    const src = seedTicketMrSource.get(t.key)
    return src ? { ...t, mr: { ...t.mr, sourceBranch: src } } : t
  })

  if (additions.length === 0) {
    return {
      ...current,
      datasetVersion: DEMO_DATASET_VERSION,
      events: patchedEvents,
      tickets: patchedTickets
    }
  }

  const events = [...patchedEvents, ...additions].sort((a, b) => b.timestamp - a.timestamp)
  const seenGithub = new Set(current.seenIds.github)
  for (const ev of additions) seenGithub.add(ev.id)
  const githubCount = events.filter((e) => e.provider === 'github').length

  return {
    ...current,
    datasetVersion: DEMO_DATASET_VERSION,
    events,
    tickets: patchedTickets,
    seenIds: {
      ...current.seenIds,
      github: Array.from(seenGithub)
    },
    providerHealth: {
      ...current.providerHealth,
      github: {
        ...current.providerHealth.github,
        itemCount: githubCount
      }
    }
  }
}
