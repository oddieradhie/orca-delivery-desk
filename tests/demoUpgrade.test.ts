import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, test } from 'node:test'
import * as workerModule from '../src/worker'
import type { AppSnapshot } from '../src/protocol'
import { DEMO_DATASET_VERSION, createDemoDataset, upgradeDemoState } from '../src/core/demo'
import { DEMO_STORAGE_KEY, normalizeLoadedState, type PersistedModeState } from '../src/core/store'
import { mountTestWorker, type MockWorkerHandle } from './helpers/mockWorker'

// A demo store exactly as 0.2.0 wrote it (dataset version 1), generated from the 0.2.0 demo source.
const LEGACY_FIXTURE = resolve(import.meta.dirname, 'fixtures/demo-state-v020.json')
const NOW = Date.parse('2026-12-24T09:00:00Z')
const INDONESIAN = /\b(tidak|belum|gagal|berhasil|pengiriman|tiket|pilih|salin|kirim|tautan|aktivitas|pengaturan|sintetis|terkirim|semua|diikuti|dibaca|ditutup|digabung|disetujui|dikerjakan|berjalan|selesai|ditinjau|perlu|komentar|terbuka|dengan|untuk|yang|dari|atau|sudah|contoh|layanan|ekspor|topik)\b/i

function loadLegacyJson(): unknown {
  return JSON.parse(readFileSync(LEGACY_FIXTURE, 'utf8'))
}

describe('demo dataset upgrade from 0.2.0', () => {
  test('renames synthetic keys and IDs, translates labels, and keeps follows, links and read state', () => {
    const legacy = normalizeLoadedState(loadLegacyJson())
    const upgraded = upgradeDemoState(legacy, NOW)
    assert.equal(upgraded.datasetVersion, DEMO_DATASET_VERSION)
    assert.equal(upgraded.events.length, legacy.events.length + 2, 'no event is dropped and the 2 v3 GitHub demo events are added')
    assert.equal(upgraded.tickets.length, legacy.tickets.length, 'no ticket is dropped')
    assert.ok(upgraded.events.some((e) => e.id === 'demo:github:example/synthetic-service#24:pr:open' && !e.unread))
    assert.ok(upgraded.events.some((e) => e.id === 'demo:github:example/synthetic-service:run:55:completed:failure' && !e.unread))
    assert.deepEqual(upgraded.followedKeys, ['GH:example/synthetic-service#18', 'DEMO-101'])
    assert.ok(upgraded.links['GH:example/synthetic-service#18'], 'link moved to the renamed key')
    assert.equal(upgraded.links['GH:example/synthetic-service#18'][0].chatTitle, 'CSV export DEMO-101')
    assert.equal(upgraded.links['GH:example/synthetic-service#18'][0].id, 'link-gh-1')
    assert.equal(upgraded.demoSeq, legacy.demoSeq)
    // Unread markers follow the renamed event IDs, so nothing becomes unread or read by accident.
    assert.deepEqual(
      upgraded.unreadIds,
      legacy.unreadIds.map((id) => id.replace('contoh/layanan-sintetis', 'example/synthetic-service').replace('layanan-laporan', 'reporting-service'))
    )
    assert.equal(upgraded.tickets.find((t) => t.key === 'DEMO-101')?.follow, true)
  })

  test('seeded events take the new English content and keep their own timestamp and unread flag', () => {
    const legacy = normalizeLoadedState(loadLegacyJson())
    const upgraded = upgradeDemoState(legacy, NOW)
    const before = legacy.events.find((e) => e.id === 'demo:jira:SYN-7:status')!
    const after = upgraded.events.find((e) => e.id === 'demo:jira:SYN-7:status')!
    const seedEvent = createDemoDataset(NOW).events.find((e) => e.id === 'demo:jira:SYN-7:status')!
    assert.equal(after.timestamp, before.timestamp)
    assert.equal(after.unread, before.unread)
    assert.equal(after.title, seedEvent.title)
    assert.equal(after.body, seedEvent.body)
    assert.ok(!INDONESIAN.test(JSON.stringify(upgraded)), 'no Indonesian synthetic text is left after the upgrade')
  })

  test('upgrades a version 2 demo store additively to version 3 without altering existing data', () => {
    const base = createDemoDataset(NOW)
    const v2Events = base.events
      .filter((e) => !e.id.includes('#24:pr:open') && !e.id.includes(':run:55:'))
      .map((e) => (e.id === 'demo:jira:SYN-7:status' ? { ...e, body: 'Custom preserved body', timestamp: NOW - 123_000, unread: true } : e))
    const v2State = normalizeLoadedState({
      datasetVersion: 2,
      events: v2Events,
      tickets: base.tickets.map((t) => (t.key === 'DEMO-101' ? { ...t, follow: true } : t)),
      followedKeys: ['DEMO-101'],
      links: { 'DEMO-101': [{ id: 'lnk-1', ticketKey: 'DEMO-101', kind: 'bot', targetId: 'b1', targetName: 'Bot', chatTitle: 'Saved chat', linkedAt: NOW - 90_000 }] },
      unreadIds: ['demo:jira:SYN-7:status'],
      seenIds: { github: ['demo:github:example/synthetic-service#18:opened'] },
      providerHealth: { github: { ...base.providers.github, itemCount: 1 } }
    })

    const v3 = upgradeDemoState(v2State, NOW)
    assert.equal(v3.datasetVersion, DEMO_DATASET_VERSION)
    assert.equal(v3.events.length, v2Events.length + 2)
    assert.ok(v3.events.some((e) => e.id === 'demo:github:example/synthetic-service#24:pr:open'))
    assert.ok(v3.events.some((e) => e.id === 'demo:github:example/synthetic-service:run:55:completed:failure'))
    const preserved = v3.events.find((e) => e.id === 'demo:jira:SYN-7:status')!
    assert.equal(preserved.body, 'Custom preserved body')
    assert.equal(preserved.timestamp, NOW - 123_000)
    assert.equal(preserved.unread, true)
    assert.deepEqual(v3.followedKeys, ['DEMO-101'])
    assert.equal(v3.links['DEMO-101'][0].chatTitle, 'Saved chat')
    assert.deepEqual(v3.unreadIds, ['demo:jira:SYN-7:status'])
    assert.ok(v3.seenIds.github.includes('demo:github:example/synthetic-service#24:pr:open'))
    assert.equal(v3.providerHealth.github.itemCount, v3.events.filter((e) => e.provider === 'github').length)

    // Idempotent on subsequent loads.
    assert.equal(upgradeDemoState(v3, NOW + 60_000), v3)
  })

  test('the upgrade is idempotent and a version 3 state is returned untouched', () => {
    const once = upgradeDemoState(normalizeLoadedState(loadLegacyJson()), NOW)
    const twice = upgradeDemoState(once, NOW + 60_000)
    assert.equal(twice, once)
  })

  test('an empty legacy store only gets the version marker', () => {
    const upgraded = upgradeDemoState(normalizeLoadedState({}))
    assert.equal(upgraded.datasetVersion, DEMO_DATASET_VERSION)
    assert.equal(upgraded.events.length, 0)
    assert.equal(upgraded.tickets.length, 0)
  })
})

describe('demo upgrade through the worker', () => {
  test('loads a 0.2.0 demo store, saves the upgrade, and keeps it across restart, demo off/on and polling', async () => {
    const handles: MockWorkerHandle[] = []
    try {
      const first = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: { demoMode: true },
        storage: { [DEMO_STORAGE_KEY]: loadLegacyJson() }
      })
      handles.push(first)
      const s1 = await first.request<AppSnapshot>('delivery.pollNow')
      assert.equal(s1.mode, 'demo')
      assert.ok(s1.tickets.some((t) => t.key === 'GH:example/synthetic-service#18'), 'renamed GitHub ticket is shown')
      assert.ok(s1.tickets.find((t) => t.key === 'DEMO-101')?.follow, 'follow survives the upgrade')
      const storedAfterLoad = first.data().storage[DEMO_STORAGE_KEY] as PersistedModeState
      assert.equal(storedAfterLoad.datasetVersion, DEMO_DATASET_VERSION, 'upgraded version is saved')
      const eventsAfterLoad = storedAfterLoad.events.length
      await first.deactivate()

      // Restart with the saved store: nothing is re-seeded or duplicated.
      const second = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        storage: first.data().storage,
        settings: first.data().settings,
        secrets: first.data().secrets
      })
      handles.push(second)
      const s2 = await second.request<AppSnapshot>('delivery.pollNow')
      assert.equal(s2.mode, 'demo')
      assert.equal(s2.events.filter((e) => e.id === 'demo:kerjan:DEMO-101:c2').length, 1)
      assert.ok(s2.tickets.find((t) => t.key === 'DEMO-101')?.follow)
      assert.equal((second.data().storage[DEMO_STORAGE_KEY] as PersistedModeState).events.length, eventsAfterLoad)

      // Demo off then on: the demo store is kept, not reset.
      await second.request('delivery.updateSettings', { demoMode: false })
      await second.request('delivery.updateSettings', { demoMode: true })
      const s3 = await second.request<AppSnapshot>('delivery.pollNow')
      assert.ok(s3.tickets.some((t) => t.key === 'GH:example/synthetic-service#18'))
      assert.ok(s3.links['GH:example/synthetic-service#18']?.length, 'the chat link is still there')
      assert.ok(!INDONESIAN.test(JSON.stringify(s3)), 'the snapshot has no Indonesian synthetic text')
    } finally {
      // Always stop the workers so their poll timers cannot keep the test process alive.
      for (const h of handles) await h.deactivate()
    }
  })
})
