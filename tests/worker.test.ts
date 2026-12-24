import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import * as workerModule from '../src/worker'
import type { AppSnapshot, SecretSaveResult, SendToOrcaResult, SettingsUpdateResult } from '../src/protocol'
import { mountTestWorker } from './helpers/mockWorker'

describe('worker integration', () => {
  test('enforces version v0.1.0, live/demo isolation, and statusBar updates', async () => {
    const worker = await mountTestWorker(workerModule, { secretProtection: 'os-keyring' })

    const liveSnap = await worker.request<AppSnapshot>('delivery.getState')
    assert.equal(liveSnap.version, '0.1.0')
    assert.equal(liveSnap.versionLabel, 'v0.1.0')
    assert.equal(liveSnap.mode, 'live')
    assert.equal(liveSnap.events.length, 0)

    const switchRes = await worker.request<SettingsUpdateResult>('delivery.updateSettings', { demoMode: true })
    assert.equal(switchRes.ok, true)
    assert.equal(switchRes.snapshot.mode, 'demo')
    assert.ok(switchRes.snapshot.events.length >= 4)
    assert.ok(switchRes.snapshot.unreadCount > 0)

    const sbCalls = worker.callsOf('statusBar.update')
    assert.ok(sbCalls.length > 0)
    const lastSb = sbCalls[sbCalls.length - 1].params as { text?: string }
    assert.equal(lastSb.text, String(switchRes.snapshot.unreadCount))

    const readSnap = await worker.request<AppSnapshot>('delivery.markAllRead')
    assert.equal(readSnap.unreadCount, 0)
    const followSnap = await worker.request<AppSnapshot>('delivery.toggleFollow', { ticketKey: 'DEMO-104' })
    assert.equal(followSnap.tickets.find((t) => t.key === 'DEMO-104')?.follow, true)

    const backLive = await worker.request<SettingsUpdateResult>('delivery.updateSettings', { demoMode: false })
    assert.equal(backLive.snapshot.mode, 'live')
    assert.equal(backLive.snapshot.events.length, 0)
    assert.equal(backLive.snapshot.unreadCount, 0)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('refuses to save secrets when OS keyring protection is unavailable', async () => {
    const worker = await mountTestWorker(workerModule, { secretProtection: 'unavailable' })

    const res = await worker.request<SecretSaveResult>('delivery.saveSecret', {
      provider: 'gitlab',
      token: 'synth-not-stored-001'
    })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'secrets_unavailable')
    assert.equal(worker.callsOf('secrets.set').length, 0)
    assert.deepEqual(worker.data().secrets, {})

    await worker.deactivate()
  })

  test('saves and deletes secret strictly via secrets:own when OS keyring is available', async () => {
    const worker = await mountTestWorker(workerModule, { secretProtection: 'os-keyring' })

    const saveRes = await worker.request<SecretSaveResult>('delivery.saveSecret', {
      provider: 'jenkins',
      token: 'jk-secret-value-123'
    })
    assert.equal(saveRes.ok, true)
    assert.equal(saveRes.secretStatus?.configured.jenkins, true)
    assert.equal(worker.data().secrets['jenkins.token'], 'jk-secret-value-123')
    assert.ok(!JSON.stringify(worker.data().settings).includes('jk-secret-value-123'))
    assert.ok(!JSON.stringify(worker.data().storage).includes('jk-secret-value-123'))

    const delRes = await worker.request<SecretSaveResult>('delivery.deleteSecret', { provider: 'jenkins' })
    assert.equal(delRes.ok, true)
    assert.equal(delRes.secretStatus?.configured.jenkins, false)

    await worker.deactivate()
  })

  test('validates polling intervals, pause/resume command, and status command', async () => {
    const worker = await mountTestWorker(workerModule, { secretProtection: 'os-keyring' })

    const intSnap = await worker.request<AppSnapshot>('delivery.setInterval', { intervalSec: 180 })
    assert.equal(intSnap.settings.pollIntervalSec, 180)

    const toggleOut = await worker.command<string>('delivery-desk.togglePause')
    assert.ok(toggleOut.includes('dijeda'))

    const statusOut = await worker.command<string>('delivery-desk.status')
    assert.ok(statusOut.includes('v0.1.0'))

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })

  test('demo send never invokes external CLI and saves demo link separately', async () => {
    const worker = await mountTestWorker(workerModule, { secretProtection: 'os-keyring' })
    await worker.request('delivery.updateSettings', { demoMode: true })

    const res = await worker.request<SendToOrcaResult>('delivery.sendToOrca', {
      mode: 'bot',
      ticketKey: 'DEMO-101',
      eventId: 'demo:kerjan:DEMO-101:c1',
      targetId: 'demo-bot',
      targetName: 'Delivery',
      chatMode: 'existing',
      chatId: 'demo-chat',
      chatTitle: 'Laporan Demo',
      subject: 'DEMO-101',
      message: 'Pesan demo'
    })
    assert.equal(res.status, 'demo_simulated')
    const demoState = await worker.request<AppSnapshot>('delivery.getState')
    assert.equal(demoState.links['DEMO-101']?.length, 1)

    await worker.request('delivery.updateSettings', { demoMode: false })
    const liveState = await worker.request<AppSnapshot>('delivery.getState')
    assert.equal(liveState.links['DEMO-101'], undefined)

    await worker.deactivate()
  })
})
