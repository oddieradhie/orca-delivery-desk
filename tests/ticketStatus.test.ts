import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, test } from 'node:test'
import vm from 'node:vm'
import {
  formatEventBody,
  formatEventSubtitle,
  formatEventTitle,
  formatFieldLabel,
  formatStatusLabel,
  formatStatusSuffix
} from '../src/core/ticketStatus'
import { fetchKerjanMcp } from '../src/providers/kerjan'
import { fetchGitHub } from '../src/providers/github'
import { fetchJenkins } from '../src/providers/jenkins'
import { DEFAULT_SETTINGS } from '../src/protocol'

const root = resolve(import.meta.dirname ?? '.', '..')

function loadPanelStatusHelpers(): {
  displayStatus: (raw: unknown, fallback?: string) => string
  displayStatusSuffix: (raw: unknown) => string
  displayFieldLabel: (raw: unknown) => string
  displayEventTitle: (ev: Record<string, unknown>) => string
  displayEventSubtitle: (ev: Record<string, unknown>) => string
  displayEventBody: (ev: Record<string, unknown>) => string
} {
  const src = readFileSync(resolve(root, 'src/panel/app.js'), 'utf8')
  const start = src.indexOf('  const STATUS_ACRONYMS =')
  const end = src.indexOf('  function tag(label, cls)')
  assert.ok(start > 0 && end > start, 'panel status helpers block not found in src/panel/app.js')
  const snippet = src.slice(start, end)
  return vm.runInNewContext(
    `${snippet}\n;({ displayStatus, displayStatusSuffix, displayFieldLabel, displayEventTitle, displayEventSubtitle, displayEventBody })`
  )
}

describe('status label formatting (shared rule + panel parity)', () => {
  const panel = loadPanelStatusHelpers()

  const CASES: Array<[string | null | undefined, string, string?]> = [
    ['in_progress', 'In progress'],
    ['in-progress', 'In progress'],
    ['INPROGRESS', 'In progress'],
    ['todo', 'To do'],
    ['to_do', 'To do'],
    ['TO_DO', 'To do'],
    ['to-do', 'To do'],
    ['done', 'Done'],
    ['DONE', 'Done'],
    ['in_review', 'In review'],
    ['in-review', 'In review'],
    ['review', 'Review'],
    ['not_started', 'Not started'],
    ['not-started', 'Not started'],
    ['qa', 'QA'],
    ['QA', 'QA'],
    ['uat', 'UAT'],
    ['waiting_for_customer', 'Waiting for customer'],
    ['READY_FOR_QA', 'Ready for QA'],
    ['ci_pr_mr_check', 'CI PR MR check'],
    ['NOT_BUILT', 'Not built'],
    ['action_required', 'Action required'],
    ['timed_out', 'Timed out'],
    ['story_points', 'Story points'],
    ['blocked', 'Blocked'],
    // Person-written names stay verbatim
    ['In Review', 'In Review'],
    ['In Progress', 'In Progress'],
    ['To Do', 'To Do'],
    ['Menunggu Klien', 'Menunggu Klien'],
    ['QA di Staging', 'QA di Staging'],
    ['In-Progress', 'In-Progress'],
    ['v2.0', 'v2.0'],
    // Empty uses fallback
    ['', ''],
    ['   ', ''],
    ['', 'Open', 'Open'],
    [null, 'Fallback', 'Fallback'],
    [undefined, 'Fallback', 'Fallback']
  ]

  test('formatStatusLabel matches table and equals src/panel/app.js displayStatus', () => {
    for (const [input, expected, fallback] of CASES) {
      assert.equal(
        formatStatusLabel(input, fallback),
        expected,
        `TS mismatch for ${JSON.stringify(input)} (fallback=${JSON.stringify(fallback)})`
      )
      assert.equal(
        panel.displayStatus(input, fallback),
        expected,
        `panel JS mismatch for ${JSON.stringify(input)} (fallback=${JSON.stringify(fallback)})`
      )
    }
    assert.equal(formatStatusSuffix('NOT_BUILT'), 'not built')
    assert.equal(panel.displayStatusSuffix('NOT_BUILT'), 'not built')
    assert.equal(formatStatusSuffix('READY_FOR_QA'), 'ready for QA')
    assert.equal(panel.displayStatusSuffix('READY_FOR_QA'), 'ready for QA')
    assert.equal(formatFieldLabel('story_points'), 'Story points')
    assert.equal(panel.displayFieldLabel('story_points'), 'Story points')
  })

  test('event text formatters clean pre-upgrade raw status events without altering free text', () => {
    const events = [
      {
        ev: {
          kind: 'status',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          title: 'Status: in_progress',
          subtitle: 'todo → in_progress',
          body: 'Status changed from todo to in_progress.\nKeep tenant_id and not_found unchanged.',
          stateLabel: 'in_progress'
        },
        title: 'Status: In progress',
        subtitle: 'To do → In progress',
        body: 'Status changed from To do to In progress.\nKeep tenant_id and not_found unchanged.'
      },
      {
        ev: {
          kind: 'status',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          title: 'Changed story_points',
          subtitle: 'story_points: high_priority → low_priority',
          body: 'Changed story_points from high_priority to low_priority.\nNote mentions tenant_id.',
          stateLabel: 'in_progress'
        },
        title: 'Changed Story points',
        subtitle: 'Story points: high_priority → low_priority',
        body: 'Changed Story points from high_priority to low_priority.\nNote mentions tenant_id.'
      },
      {
        ev: {
          kind: 'status',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          title: 'Assigned to john_doe',
          subtitle: 'TK-1 · john_doe',
          body: 'Assigned to john_doe.\nNote with not_found.',
          stateLabel: 'in_progress'
        },
        title: 'Assigned to john_doe',
        subtitle: 'TK-1 · john_doe',
        body: 'Assigned to john_doe.\nNote with not_found.'
      },
      {
        ev: {
          kind: 'status',
          provider: 'jira',
          ticketKey: 'JIRA:SYN-1',
          title: 'Status waiting_for_customer',
          subtitle: 'SYN-1 · SYN',
          body: 'Fix tenant_id not_found bug',
          stateLabel: 'waiting_for_customer'
        },
        title: 'Status Waiting for customer',
        subtitle: 'SYN-1 · SYN',
        body: 'Fix tenant_id not_found bug'
      },
      {
        ev: {
          kind: 'comment',
          provider: 'kerjan',
          ticketKey: 'TK-1',
          title: 'New comment',
          subtitle: 'Alex · Fix tenant_id',
          body: 'Check in_progress and not_found in tenant_id query.',
          stateLabel: 'in_progress'
        },
        title: 'New comment',
        subtitle: 'Alex · Fix tenant_id',
        body: 'Check in_progress and not_found in tenant_id query.'
      },
      {
        ev: {
          kind: 'build',
          provider: 'jenkins',
          title: 'Build #12 NOT_BUILT',
          subtitle: 'svc · main',
          body: 'Build #12'
        },
        title: 'Build #12 not built',
        subtitle: 'svc · main',
        body: 'Build #12'
      },
      {
        ev: {
          kind: 'build',
          provider: 'github',
          title: 'CI #55 action_required',
          subtitle: 'org/repo · main',
          body: 'Fix tenant_id\nBranch: main\nConclusion: action_required'
        },
        title: 'CI #55 action required',
        subtitle: 'org/repo · main',
        body: 'Fix tenant_id\nBranch: main\nConclusion: Action required'
      }
    ]
    for (const row of events) {
      assert.equal(formatEventTitle(row.ev), row.title)
      assert.equal(panel.displayEventTitle(row.ev), row.title)
      assert.equal(formatEventSubtitle(row.ev), row.subtitle)
      assert.equal(panel.displayEventSubtitle(row.ev), row.subtitle)
      assert.equal(formatEventBody(row.ev), row.body)
      assert.equal(panel.displayEventBody(row.ev), row.body)
    }
  })

  test('Kerjan provider keeps ticket.state raw, formats status events and field names, leaves note with tenant_id and field values unchanged', async () => {
    const nowIso = new Date().toISOString()
    const res = await fetchKerjanMcp({
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, kerjanUrl: 'https://kj-fmt.example.invalid/mcp' },
      token: 'tok',
      fetchImpl: async (_input, init) => {
        const rpc = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string; params?: { name?: string } }
        if (rpc.method === 'initialize') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } }), { status: 200 })
        }
        if (rpc.method === 'notifications/initialized') return new Response('', { status: 204 })
        if (rpc.method === 'tools/list') {
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'list_tickets', inputSchema: { type: 'object', properties: {} } },
                { name: 'get_ticket', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } }
              ]
            }
          }), { status: 200 })
        }
        if (rpc.params?.name === 'list_tickets') {
          return new Response(JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              structuredContent: {
                tickets: [{ key: 'FMT-1', title: 'Handle tenant_id not_found', status: 'in_progress', updated_at: nowIso }]
              }
            }
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            structuredContent: {
              ticket: { key: 'FMT-1', title: 'Handle tenant_id not_found', status: 'in_progress', updated_at: nowIso },
              history: [
                { id: 'h1', field: 'status', old_value: 'todo', new_value: 'in_progress', note: 'Blocked on tenant_id lookup', created_at: nowIso },
                { id: 'h2', field: 'story_points', old_value: 'low_priority', new_value: 'high_priority', note: 'Check not_found case', created_at: nowIso }
              ]
            }
          }
        }), { status: 200 })
      }
    })

    assert.equal(res.tickets[0].state, 'in_progress')
    const stEv = res.events.find((e) => e.id === 'kerjan:status:FMT-1:h1')
    assert.ok(stEv)
    assert.equal(stEv.title, 'Status: In progress')
    assert.equal(stEv.subtitle, 'To do → In progress')
    assert.equal(stEv.stateLabel, 'In progress')
    assert.equal(stEv.body, 'Status changed from To do to In progress.\nBlocked on tenant_id lookup')

    const fldEv = res.events.find((e) => e.id === 'kerjan:status:FMT-1:h2')
    assert.ok(fldEv)
    assert.equal(fldEv.title, 'Changed Story points')
    assert.equal(fldEv.subtitle, 'Story points: low_priority → high_priority')
    assert.equal(fldEv.stateLabel, 'In progress')
    assert.equal(fldEv.body, 'Changed Story points from low_priority to high_priority.\nCheck not_found case')
  })

  test('GitHub Actions action_required and Jenkins NOT_BUILT format label, title suffix, and conclusion', async () => {
    const nowIso = new Date().toISOString()
    const ghRes = await fetchGitHub({
      settings: {
        ...DEFAULT_SETTINGS,
        githubEnabled: true,
        githubRepos: 'org/repo',
        githubIssuesEnabled: false,
        githubPullsEnabled: false,
        githubActionsEnabled: true
      },
      token: 'ghp_synth',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 77,
                name: 'CI',
                run_number: 55,
                status: 'completed',
                conclusion: 'action_required',
                display_title: 'Fix tenant_id',
                head_branch: 'main',
                head_sha: 'abcdef123456',
                html_url: 'https://github.com/org/repo/actions/runs/77',
                updated_at: nowIso,
                actor: { login: 'octo' }
              }
            ]
          }),
          { status: 200 }
        )
    })
    assert.equal(ghRes.events[0].stateLabel, 'Action required')
    assert.equal(ghRes.events[0].title, 'CI #55 action required')
    assert.ok(ghRes.events[0].body.includes('Conclusion: Action required'))
    assert.ok(ghRes.events[0].body.includes('Fix tenant_id'))

    const jkRes = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jk.example.invalid', jenkinsJobs: 'svc' },
      token: 'jk_tok',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            fullName: 'svc',
            lastBuild: {
              number: 12,
              result: 'NOT_BUILT',
              building: false,
              timestamp: Date.now(),
              url: 'https://jk.example.invalid/job/svc/12/'
            }
          }),
          { status: 200 }
        )
    })
    assert.equal(jkRes.events[0].stateLabel, 'Not built')
    assert.equal(jkRes.events[0].title, 'Build #12 not built')
  })
})
