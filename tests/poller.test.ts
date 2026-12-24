import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { PollingCoordinator, computeBackoffMs, type ProviderRunner } from '../src/core/poller'
import { createEmptyModeState } from '../src/core/store'
import { DEFAULT_SETTINGS, type ProviderId } from '../src/protocol'
import { ProviderHttpError } from '../src/providers/http'

function makeRunner(
  id: ProviderId,
  enabled: boolean,
  fn: () => ReturnType<ProviderRunner['fetch']>
): ProviderRunner {
  return {
    id,
    isEnabled: () => enabled,
    isConfigured: () => ({ ok: true }),
    fetch: fn
  }
}

describe('polling coordinator', () => {
  test('records initial baseline without unread flood, then detects deduplicated new items', async () => {
    const poller = new PollingCoordinator()
    const state = createEmptyModeState()
    let step = 0

    const runners: Record<ProviderId, ProviderRunner> = {
      kerjan: makeRunner('kerjan', true, async () => {
        if (step === 0) {
          return {
            tickets: [{ key: 'DEMO-101', title: 'Ekspor CSV', state: 'In progress', tone: 'blue', repo: 'layanan-laporan', updatedAt: 100 }],
            events: [
              { id: 'k1', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment', title: 'Awal', author: 'Sarah', subtitle: 's', body: 'lama', timestamp: 100 }
            ]
          }
        }
        return {
          tickets: [{ key: 'DEMO-101', title: 'Ekspor CSV', state: 'In progress', tone: 'blue', repo: 'layanan-laporan', updatedAt: 200 }],
          events: [
            { id: 'k1', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment', title: 'Awal', author: 'Sarah', subtitle: 's', body: 'lama', timestamp: 100 },
            { id: 'k2', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment', title: 'Baru', author: 'Sarah', subtitle: 's', body: 'baru', timestamp: 200 },
            { id: 'k2', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment', title: 'Baru dup', author: 'Sarah', subtitle: 's', body: 'baru', timestamp: 199 }
          ]
        }
      }),
      gitlab: makeRunner('gitlab', false, async () => ({ tickets: [], events: [] })),
      jenkins: makeRunner('jenkins', false, async () => ({ tickets: [], events: [] })),
      jira: makeRunner('jira', false, async () => ({ tickets: [], events: [] })),
      linear: makeRunner('linear', false, async () => ({ tickets: [], events: [] })),
      github: makeRunner('github', false, async () => ({ tickets: [], events: [] }))
    }

    const r1 = await poller.runOnce({
      now: 1000,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true },
      hasSecret: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })
    assert.equal(r1.skipped, false)
    assert.equal(r1.newEvents.length, 0)
    assert.equal(state.events.length, 1)
    assert.equal(state.events[0].unread, false)
    assert.equal(state.events[0].isBaseline, true)

    step = 1
    const r2 = await poller.runOnce({
      now: 61_000,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true },
      hasSecret: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })
    assert.equal(r2.newEvents.length, 1)
    assert.equal(r2.newEvents[0].id, 'k2')
    assert.equal(state.events.filter((e) => e.id === 'k2').length, 1)
    assert.equal(state.events.find((e) => e.id === 'k2')?.unread, true)
    assert.equal(state.events.find((e) => e.id === 'k1')?.unread, false)
  })

  test('prevents overlapping polls and skips auto poll when paused', async () => {
    const poller = new PollingCoordinator()
    const state = createEmptyModeState()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let calls = 0

    const runners: Record<ProviderId, ProviderRunner> = {
      kerjan: makeRunner('kerjan', true, async () => {
        calls += 1
        await gate
        return { tickets: [], events: [] }
      }),
      gitlab: makeRunner('gitlab', false, async () => ({ tickets: [], events: [] })),
      jenkins: makeRunner('jenkins', false, async () => ({ tickets: [], events: [] })),
      jira: makeRunner('jira', false, async () => ({ tickets: [], events: [] })),
      linear: makeRunner('linear', false, async () => ({ tickets: [], events: [] })),
      github: makeRunner('github', false, async () => ({ tickets: [], events: [] }))
    }

    const first = poller.runOnce({
      now: 1000,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true },
      hasSecret: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })
    const second = await poller.runOnce({
      now: 1500,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true },
      hasSecret: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })
    assert.equal(second.skipped, true)
    release()
    await first
    assert.equal(calls, 1)

    state.paused = true
    const pausedRes = await poller.runOnce({
      now: 5000,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true },
      hasSecret: { kerjan: true, gitlab: false, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })
    assert.equal(pausedRes.skipped, true)
    assert.equal(calls, 1)
  })

  test('isolates provider errors and applies exponential backoff honoring Retry-After', async () => {
    const poller = new PollingCoordinator()
    const state = createEmptyModeState()

    const runners: Record<ProviderId, ProviderRunner> = {
      kerjan: makeRunner('kerjan', true, async () => {
        throw new ProviderHttpError('HTTP 429 rate limited Bearer secret1234567', 429, 120_000)
      }),
      gitlab: makeRunner('gitlab', true, async () => ({
        tickets: [],
        events: [
          { id: 'g1', provider: 'gitlab', ticketKey: 'DEMO-102', kind: 'mr', title: 'MR ok', author: 'Ben', subtitle: 'app', body: 'ok', timestamp: 100 }
        ]
      })),
      jenkins: makeRunner('jenkins', false, async () => ({ tickets: [], events: [] })),
      jira: makeRunner('jira', false, async () => ({ tickets: [], events: [] })),
      linear: makeRunner('linear', false, async () => ({ tickets: [], events: [] })),
      github: makeRunner('github', false, async () => ({ tickets: [], events: [] }))
    }

    await poller.runOnce({
      now: 1000,
      settings: { ...DEFAULT_SETTINGS, kerjanEnabled: true, gitlabEnabled: true },
      hasSecret: { kerjan: true, gitlab: true, jenkins: false, jira: false, linear: false, github: false },
      runners,
      state
    })

    assert.equal(state.providerHealth.kerjan.state, 'backoff')
    assert.equal(state.providerHealth.kerjan.consecutiveErrors, 1)
    assert.equal(state.providerHealth.kerjan.nextRetryAt, 121_000)
    assert.ok(!state.providerHealth.kerjan.lastError?.includes('secret1234567'))
    assert.equal(state.providerHealth.gitlab.state, 'ok')
    assert.equal(state.events.length, 1)

    assert.ok(computeBackoffMs(3) > computeBackoffMs(1))
    assert.equal(computeBackoffMs(1, 90_000), 90_000)
  })
})
