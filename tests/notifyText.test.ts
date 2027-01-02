import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { ActivityEvent } from '../src/protocol'
import { NOTIFY_BODY_MAX, NOTIFY_TITLE_MAX, notificationRepoName, notificationTicketLabel, notificationText } from '../src/core/notifyText'

// Synthetic names only (public repo).
function ev(over: Partial<ActivityEvent> & { title: string }): ActivityEvent {
  return {
    id: `e-${over.title}-${over.timestamp ?? 1}`,
    provider: 'gitlab',
    ticketKey: 'DEMO-1',
    kind: 'mr',
    author: 'Sam',
    subtitle: '',
    body: '',
    repo: 'demo-api',
    timestamp: 1000,
    unread: true,
    correlation: { status: 'cocok', reason: 'r' },
    ...over
  }
}

describe('v0.3.10 notification titles', () => {
  test('build: "<ticket> · <event title>" and "<repo> · <author>"', () => {
    const t = notificationText([ev({ provider: 'jenkins', kind: 'build', title: 'Build #32 failed', repo: 'demo-api', author: 'Sam' })])
    assert.deepEqual(t, { title: 'DEMO-1 · Build #32 failed', body: 'demo-api · Sam' })
  })

  test('MR: merged MR title is kept as it is', () => {
    const t = notificationText([ev({ title: 'MR !12 merged', repo: 'team/app', author: 'Alex' })])
    assert.deepEqual(t, { title: 'DEMO-1 · MR !12 merged', body: 'app · Alex' })
  })

  test('comment: "New comment" is kept as it is', () => {
    const t = notificationText([ev({ kind: 'comment', title: 'New comment', repo: '', author: 'Riley' })])
    assert.deepEqual(t, { title: 'DEMO-1 · New comment', body: 'Riley' })
  })

  test('status: the status line is in the title, formatted like the panel', () => {
    const t = notificationText([ev({ kind: 'status', title: 'Status: In progress', repo: 'demo-api', author: 'Sam' })])
    assert.deepEqual(t, { title: 'DEMO-1 · Status: In progress', body: 'demo-api · Sam' })
  })

  test('no ticket: the title is the event title alone', () => {
    const t = notificationText([ev({ ticketKey: null, title: 'MR !12 merged', repo: 'team/app', author: 'Alex' })])
    assert.deepEqual(t, { title: 'MR !12 merged', body: 'app · Alex' })
  })

  test('no author: the body is the repo alone', () => {
    const t = notificationText([ev({ title: 'MR !12 merged', repo: 'team/app', author: '' })])
    assert.equal(t.body, 'app')
  })

  test('an author that repeats the repo, or an email address, is left out', () => {
    assert.equal(notificationText([ev({ title: 'MR !3 merged', repo: 'demo-api', author: 'demo-api' })]).body, 'demo-api')
    assert.equal(notificationText([ev({ title: 'MR !3 merged', repo: 'demo-api', author: 'dev@example.invalid' })]).body, 'demo-api')
  })

  test('no repo and no author: an empty body, no stray separator', () => {
    const t = notificationText([ev({ title: 'New comment', repo: '', author: '' })])
    assert.equal(t.body, '')
  })

  test('several events: "<n> new activities" and the newest event as the body', () => {
    const t = notificationText([
      ev({ title: 'MR !1 merged', timestamp: 1000 }),
      ev({ title: 'Status: Done', kind: 'status', timestamp: 3000 }),
      ev({ title: 'New comment', kind: 'comment', timestamp: 2000 })
    ])
    assert.deepEqual(t, { title: '3 new activities', body: 'DEMO-1 · Status: Done' })
  })

  test('several events without a ticket: the body is the newest event title', () => {
    const t = notificationText([ev({ ticketKey: null, title: 'A', timestamp: 1 }), ev({ ticketKey: null, title: 'B', timestamp: 2 })])
    assert.deepEqual(t, { title: '2 new activities', body: 'B' })
  })

  test('Jira and Linear keys show without the JIRA: and LINEAR: prefix', () => {
    assert.equal(notificationText([ev({ ticketKey: 'JIRA:SYN-7', title: 'Status: To do', provider: 'jira', repo: '' })]).title, 'SYN-7 · Status: To do')
    assert.equal(notificationText([ev({ ticketKey: 'LINEAR:ENG-42', title: 'New comment', provider: 'linear', repo: '' })]).title, 'ENG-42 · New comment')
    assert.equal(notificationTicketLabel('GH:example/synthetic-service#18'), 'example/synthetic-service#18')
  })

  test('encoded Jenkins repo: the decoded last part is shown', () => {
    const t = notificationText([ev({ provider: 'jenkins', kind: 'build', title: 'Build #5 failed', repo: 'ci/dev/new/demo-group%2Fdemo-api', author: 'Sam' })])
    assert.equal(t.body, 'demo-api · Sam')
    assert.equal(notificationRepoName('ci/dev/new/demo-group%2F%2Fbroken'), 'broken')
    assert.equal(notificationRepoName('ci/dev/new/%E0%A4%A'), '%E0%A4%A')
  })

  test('long text: the ticket key stays whole and the end is cut', () => {
    const long = 'Status: ' + 'very long status name '.repeat(20)
    const t = notificationText([ev({ kind: 'status', title: long, repo: 'demo-api', author: 'N'.repeat(200) })])
    assert.ok(t.title.startsWith('DEMO-1 · Status: '), t.title)
    assert.ok(t.title.length <= NOTIFY_TITLE_MAX, String(t.title.length))
    assert.ok(t.title.endsWith('…'))
    assert.ok(t.body.length <= NOTIFY_BODY_MAX, String(t.body.length))
  })

  test('redaction: a saved secret never reaches the title or body', () => {
    const secret = 'synthetic-token-value'
    const t = notificationText([ev({ title: `MR !9 ${secret} merged`, repo: 'demo-api', author: `Sam ${secret}` })], [secret])
    assert.equal(t.title.includes(secret), false)
    assert.equal(t.body.includes(secret), false)
  })

  test('no "Delivery Desk" in the title', () => {
    const t = notificationText([ev({ title: 'MR !1 merged' })])
    assert.equal(/Delivery Desk/i.test(t.title), false)
  })
})

describe('v0.3.10 fix round 1', () => {
  test('a long GitHub key keeps its issue number; the title is allowed past the limit only for such a key', () => {
    const key = 'GH:demo-organisation-name/demo-service-repository-with-long-name#1234'
    const t = notificationText([ev({ title: 'Issue updated', ticketKey: key, repo: 'demo-api', author: 'dev' })])
    assert.ok(t.title.startsWith('demo-organisation-name/demo-service-repository-with-long-name#1234 · '), t.title)
    const normal = notificationText([ev({ title: 'Status: Done', ticketKey: 'JIRA:SYN-1', repo: 'demo-api', author: 'dev' })])
    assert.ok(normal.title.length <= NOTIFY_TITLE_MAX)
  })

  test('a double encoded Jenkins segment shows the decoded last part', () => {
    assert.equal(notificationRepoName('ci/dev/new/demo-group%252Fdemo-api'), 'demo-api')
    assert.equal(notificationRepoName('ci/dev/new/demo-group%2Fdemo-api'), 'demo-api')
  })
})
