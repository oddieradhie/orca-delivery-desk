import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import * as workerModule from '../src/worker'
import {
  DEFAULT_SETTINGS,
  type AppSnapshot,
  type DeliverySettings,
  type JenkinsBuildFormResult,
  type JenkinsBuildStartResult
} from '../src/protocol'
import { LIVE_STORAGE_KEY, createEmptyModeState } from '../src/core/store'
import {
  JENKINS_BUILD_FORM_TTL_MS,
  type JenkinsSelfStartedEntry,
  buildJenkinsTriggerUrl,
  extractJenkinsParameters,
  fetchJenkinsJobBuildForm,
  isJenkinsJobAllowedForBuild,
  isProductionJenkinsPath,
  markSelfStartedJenkinsEvents,
  parseJenkinsBuildFolders,
  parseJenkinsQueueIdFromLocation,
  triggerJenkinsBuild,
  validateJenkinsBuildValues
} from '../src/providers/jenkinsBuild'
import { mountTestWorker } from './helpers/mockWorker'

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

const BASE_SETTINGS: DeliverySettings = {
  ...DEFAULT_SETTINGS,
  jenkinsEnabled: true,
  jenkinsUrl: 'https://jenkins.example.invalid/jenkins',
  jenkinsJobs: 'team/dev, team/prod, team/dev-prod',
  jenkinsUsername: 'ci-user',
  jenkinsBuildFolders: 'team/dev'
}

describe('v0.3.7 Jenkins Build now helpers', () => {
  test('folder allow-list matches whole path segments case-sensitively and detects prod words', () => {
    assert.equal(isJenkinsJobAllowedForBuild('team/dev/api', 'team/dev'), true)
    assert.equal(isJenkinsJobAllowedForBuild('team/dev/sub/svc/feature%2Fdemo', 'team/dev'), true)
    assert.equal(isJenkinsJobAllowedForBuild('team/dev-prod/api', 'team/dev'), false)
    assert.equal(isJenkinsJobAllowedForBuild('team/DEV/api', 'team/dev'), false)
    assert.equal(isJenkinsJobAllowedForBuild('team', 'team/dev'), false)
    assert.equal(isJenkinsJobAllowedForBuild('team/dev/api', ''), false)
    assert.equal(parseJenkinsBuildFolders('team/../bad').ok, false)

    assert.equal(isProductionJenkinsPath('team/prod/deploy-api'), true)
    assert.equal(isProductionJenkinsPath('team/api-production'), true)
    assert.equal(isProductionJenkinsPath('team/dev_prod'), true)
    assert.equal(isProductionJenkinsPath('team/dev/product-api'), false)
    assert.equal(isProductionJenkinsPath('team/dev/reproduce-bug'), false)
  })

  test('parameter extraction refuses password/unknown types without exposing defaults and validates exact names and values', () => {
    const bad = extractJenkinsParameters([
      {
        parameterDefinitions: [
          {
            name: 'DEPLOY_SECRET',
            type: 'PasswordParameterDefinition',
            description: 'secret',
            defaultParameterValue: { value: 'LEAK_NEVER_SHOW' }
          }
        ]
      }
    ])
    assert.equal(bad.ok, false)
    assert.equal(JSON.stringify(bad).includes('LEAK_NEVER_SHOW'), false)

    const good = extractJenkinsParameters([
      {
        parameterDefinitions: [
          { name: 'DRY_RUN', type: 'BooleanParameterDefinition', description: 'dry', defaultParameterValue: { value: true } },
          { name: 'ENV', type: 'ChoiceParameterDefinition', description: 'env', choices: ['dev', 'qa'], defaultParameterValue: { value: 'qa' } },
          { name: 'TAG', type: 'StringParameterDefinition', description: 'tag', defaultParameterValue: { value: 'v1' } },
          { name: 'NOTES', type: 'TextParameterDefinition', description: 'notes', defaultParameterValue: { value: 'hello' } }
        ]
      }
    ])
    assert.equal(good.ok, true)
    if (!good.ok) return

    const tooLong = extractJenkinsParameters([
      {
        parameterDefinitions: [
          { name: 'BIG_DEFAULT', type: 'TextParameterDefinition', description: 'long', defaultParameterValue: { value: 'x'.repeat(2001) } }
        ]
      }
    ])
    assert.equal(tooLong.ok, false)
    if (!tooLong.ok) {
      assert.equal(tooLong.code, 'default_too_long')
    }

    const emptyChoice = extractJenkinsParameters([
      {
        parameterDefinitions: [
          { name: 'ENV', type: 'ChoiceParameterDefinition', description: 'empty', choices: [] }
        ]
      }
    ])
    assert.equal(emptyChoice.ok, false)
    if (!emptyChoice.ok) {
      assert.equal(emptyChoice.code, 'empty_choices')
    }

    const okVals = validateJenkinsBuildValues(good.parameters, { DRY_RUN: false, ENV: 'dev', TAG: '', NOTES: 'a\nb' })
    assert.equal(okVals.ok, true)
    if (okVals.ok) {
      assert.equal(okVals.encoded.get('DRY_RUN'), 'false')
      assert.equal(okVals.encoded.get('ENV'), 'dev')
      assert.equal(okVals.encoded.get('TAG'), '')
    }
    assert.equal(validateJenkinsBuildValues(good.parameters, { DRY_RUN: false, ENV: 'prod', TAG: '', NOTES: '' }).ok, false, 'invalid choice')
    assert.equal(validateJenkinsBuildValues(good.parameters, { DRY_RUN: false, ENV: 'dev', TAG: '', NOTES: '', EXTRA: 'x' }).ok, false, 'unknown name')
    assert.equal(validateJenkinsBuildValues(good.parameters, { DRY_RUN: 'yes', ENV: 'dev', TAG: '', NOTES: '' }).ok, false, 'non-boolean')
    assert.equal(validateJenkinsBuildValues(good.parameters, { DRY_RUN: false, ENV: 'dev', TAG: 'x'.repeat(2001), NOTES: '' }).ok, false, 'string > 2000')
    assert.equal(validateJenkinsBuildValues(good.parameters, { DRY_RUN: false, ENV: 'dev', TAG: '' }).ok, false, 'missing name')
  })

  test('form fetch refuses folder/multibranch and disabled jobs; trigger handles %2F, different-origin Location, errors, and never retries', async () => {
    const folderRes = await fetchJenkinsJobBuildForm({
      settings: BASE_SETTINGS,
      token: 'jk-tok',
      jobPath: 'team/dev/mb-app',
      fetchImpl: async () => jsonRes({ _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject', buildable: true })
    })
    assert.equal(folderRes.refusal?.canBuild, false)
    assert.equal(folderRes.refusal?.code, 'is_folder')

    const disabledRes = await fetchJenkinsJobBuildForm({
      settings: BASE_SETTINGS,
      token: 'jk-tok',
      jobPath: 'team/dev/old-job',
      fetchImpl: async () => jsonRes({ _class: 'hudson.model.FreeStyleProject', buildable: false })
    })
    assert.equal(disabledRes.refusal?.canBuild, false)
    assert.equal(disabledRes.refusal?.code, 'disabled')

    const tooLargeRes = await fetchJenkinsJobBuildForm({
      settings: BASE_SETTINGS,
      token: 'jk-tok',
      jobPath: 'team/dev/huge-job',
      maxFormBytes: 200,
      fetchImpl: async () =>
        jsonRes({
          _class: 'hudson.model.FreeStyleProject',
          buildable: true,
          url: 'https://jenkins.example.com/job/team/job/dev/job/huge-job/',
          property: [
            {
              parameterDefinitions: [
                { name: 'NOTES', type: 'TextParameterDefinition', description: 'd'.repeat(300), defaultParameterValue: { value: 'x' } }
              ]
            }
          ]
        })
    })
    assert.equal(tooLargeRes.refusal?.canBuild, false)
    assert.equal(tooLargeRes.refusal?.code, 'form_too_large')
    assert.equal(tooLargeRes.refusal?.openInJenkinsUrl, 'https://jenkins.example.com/job/team/job/dev/job/huge-job/')

    assert.equal(
      buildJenkinsTriggerUrl('https://jenkins.example.invalid/jenkins', 'team/dev/app/feature%2Fdemo', true),
      'https://jenkins.example.invalid/jenkins/job/team/job/dev/job/app/job/feature%252Fdemo/buildWithParameters'
    )
    assert.equal(parseJenkinsQueueIdFromLocation('https://internal-root.example.com/jenkins/queue/item/4321/'), '4321')

    // Different-origin Location -> polls ONLY base origin, token never sent elsewhere.
    const seenUrls: string[] = []
    let postCount = 0
    const started = await triggerJenkinsBuild({
      settings: BASE_SETTINGS,
      token: 'jk-secret-tok',
      jobPath: 'team/dev/app/feature%2Fdemo',
      encodedParams: new URLSearchParams({ TAG: 'v1' }),
      hasParameters: true,
      queuePollDelaysMs: [0],
      fetchImpl: async (input, init) => {
        const u = String(input)
        seenUrls.push(u)
        assert.ok(u.startsWith('https://jenkins.example.invalid/jenkins/'), `token leaked to ${u}`)
        if (init?.method === 'POST') {
          postCount += 1
          return new Response('', { status: 201, headers: { Location: 'https://other-origin.example.com/jenkins/queue/item/99/' } })
        }
        return jsonRes({ executable: { number: 42, url: 'https://other-origin.example.com/jenkins/job/team/42/' } })
      }
    })
    assert.equal(postCount, 1)
    assert.equal(started.ok, true)
    assert.equal(started.status, 'started')
    assert.equal(started.buildNumber, 42)
    assert.equal(seenUrls.some((u) => u.endsWith('/queue/item/99/api/json')), true)

    // Timeout / 3xx / 5xx -> unconfirmed message, NO retry (1 POST only).
    for (const mode of ['timeout', '302', '500'] as const) {
      let posts = 0
      const res = await triggerJenkinsBuild({
        settings: BASE_SETTINGS,
        token: 'jk-tok',
        jobPath: 'team/dev/api',
        encodedParams: new URLSearchParams(),
        hasParameters: false,
        fetchImpl: async () => {
          posts += 1
          if (mode === 'timeout') {
            const e = new Error('aborted')
            e.name = 'AbortError'
            throw e
          }
          return new Response('', { status: Number(mode) })
        }
      })
      assert.equal(posts, 1, `must not retry on ${mode}`)
      assert.equal(res.ok, false)
      assert.equal(res.code, 'unconfirmed')
      assert.equal(res.message, 'Jenkins did not confirm the build. Check Jenkins before you try again.')
    }

    // Queue deadline covers waits + reads and onAccepted fires BEFORE queue polling.
    const order: string[] = []
    let fakeNow = 1000
    let queueReads = 0
    const cappedQueue = await triggerJenkinsBuild({
      settings: BASE_SETTINGS,
      token: 'jk-tok',
      jobPath: 'team/dev/api',
      encodedParams: new URLSearchParams(),
      hasParameters: false,
      queueDeadlineMs: 20_000,
      queuePollDelaysMs: [5_000, 10_000, 10_000],
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        order.push(`sleep:${ms}`)
        fakeNow += ms
      },
      onAccepted: async () => {
        order.push('accepted')
      },
      fetchImpl: async (_input, init) => {
        if (init?.method === 'POST') {
          order.push('post')
          return new Response('', { status: 201, headers: { Location: 'https://jenkins.example.invalid/jenkins/queue/item/55/' } })
        }
        queueReads += 1
        order.push(`queue:${queueReads}`)
        const remaining = 21_000 - fakeNow
        fakeNow += Math.min(4_000, Math.max(0, remaining))
        return jsonRes({})
      }
    })
    assert.equal(cappedQueue.ok, true)
    assert.equal(cappedQueue.status, 'queued')
    assert.equal(order[0], 'post')
    assert.equal(order[1], 'accepted', 'onAccepted must run right after POST before queue reads')
    assert.ok(fakeNow - 1000 <= 20_000, `queue follow-up exceeded deadline: ${fakeNow - 1000} ms`)
    assert.equal(queueReads, 2, 'loop must stop once total deadline is exhausted')

    // 401, 403, 404, 409, 429 each get plain messages.
    const statusExpect: Array<[number, string, RegExp]> = [
      [401, 'unauthorized', /401/],
      [403, 'forbidden', /Job\/Build/],
      [404, 'not_found', /404/],
      [409, 'conflict', /409/],
      [429, 'rate_limited', /429/]
    ]
    for (const [status, code, rx] of statusExpect) {
      const res = await triggerJenkinsBuild({
        settings: BASE_SETTINGS,
        token: 'jk-tok',
        jobPath: 'team/dev/api',
        encodedParams: new URLSearchParams(),
        hasParameters: false,
        fetchImpl: async () => new Response('err', { status })
      })
      assert.equal(res.ok, false)
      assert.equal(res.code, code)
      assert.match(res.message, rx)
    }
  })

  test('self-started build suppresses only the FIRST matching RUNNING build while colleagues and final results notify', () => {
    const now = Date.now()
    const entries: JenkinsSelfStartedEntry[] = [{ jobPath: 'team/dev/api', minBuildNumber: 50, startedAt: now }]
    const marked = markSelfStartedJenkinsEvents(
      [
        {
          id: 'jenkins:build:team/dev/api:51:RUNNING',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #51 running',
          author: 'team/dev/api',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/api',
          buildNumber: 51,
          timestamp: now + 500
        },
        {
          id: 'jenkins:build:team/dev/api:50:RUNNING',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #50 running',
          author: 'team/dev/api',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/api',
          buildNumber: 50,
          timestamp: now
        },
        {
          id: 'jenkins:build:team/dev/api:50:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #50 succeeded',
          author: 'team/dev/api',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/api',
          buildNumber: 50,
          timestamp: now + 1000
        }
      ],
      entries,
      now
    )
    assert.equal(marked[0].selfAuthored, undefined, 'colleague build #51 must NOT be silenced')
    assert.equal(marked[1].selfAuthored, true, 'first matching build #50 must be silenced')
    assert.equal(marked[2].selfAuthored, undefined, 'final result must notify')
    assert.equal(entries[0].buildNumber, 50)
    assert.equal(entries[0].minBuildNumber, undefined)
  })
})

describe('v0.3.7 Jenkins Build now worker integration', () => {
  test('demo mode simulates locally with zero network; empty setting and old settings default off with zero POSTs; double click sends 1 POST; settings change and form expiry block start', async () => {
    const origFetch = globalThis.fetch
    let totalPosts = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input)
      if (init?.method === 'POST') totalPosts += 1
      if (u.includes('parameterDefinitions')) {
        return jsonRes({
          _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
          fullName: 'team/dev/api',
          url: 'https://jenkins.example.com/job/team/job/dev/job/api/',
          buildable: true,
          inQueue: false,
          lastBuild: { number: 10, building: false },
          property: [
            {
              parameterDefinitions: [
                { name: 'DRY_RUN', type: 'BooleanParameterDefinition', description: 'dry', defaultParameterValue: { value: true } }
              ]
            }
          ]
        })
      }
      if (init?.method === 'POST' && u.endsWith('/buildWithParameters')) {
        return new Response('', { status: 201 })
      }
      if (u.includes('/job/team/job/dev/api/json') || u.includes('/job/team/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'team/dev',
          jobs: [
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: 'api',
              fullName: 'team/dev/api',
              lastBuild: { number: 10, result: 'SUCCESS', timestamp: Date.now(), duration: 1000 }
            }
          ]
        })
      }
      return jsonRes({}, 404)
    }) as typeof fetch

    try {
      // 1. Demo mode simulation with no network
      const demoWorker = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: { demoMode: true, jenkinsBuildFolders: 'reporting-service' }
      })
      const demoSnap = await demoWorker.request<AppSnapshot>('delivery.getState')
      const demoEv = demoSnap.events.find((e) => e.provider === 'jenkins' && e.kind === 'build')!
      const demoForm = await demoWorker.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', { eventId: demoEv.id })
      assert.equal(demoForm.ok, true)
      assert.equal(demoForm.canBuild, true)
      assert.equal(demoForm.mode, 'demo')
      const demoStart = await demoWorker.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', {
        formId: demoForm.formId!,
        values: { DRY_RUN: true, ENVIRONMENT: 'dev', NOTE: 'test' }
      })
      assert.equal(demoStart.ok, true)
      assert.equal(demoStart.mode, 'demo')
      assert.equal(totalPosts, 0, 'demo mode must make zero POSTs')
      await demoWorker.deactivate()

      // 2. Live worker: old settings (no jenkinsBuildFolders) default off, no POSTs.
      const liveState = createEmptyModeState()
      liveState.events = [
        {
          id: 'jenkins:build:team/dev/api:10:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #10 succeeded',
          author: 'team/dev/api',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/api',
          buildNumber: 10,
          timestamp: Date.now(),
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
      const h = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: {
          demoMode: false,
          jenkinsEnabled: true,
          jenkinsUrl: 'https://jenkins.example.invalid/jenkins',
          jenkinsJobs: 'team/dev',
          jenkinsUsername: 'ci-user'
        },
        storage: { [LIVE_STORAGE_KEY]: liveState },
        secrets: { 'jenkins.token': 'jk-synth-secret' }
      })
      const offForm = await h.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
        eventId: 'jenkins:build:team/dev/api:10:SUCCESS'
      })
      assert.equal(offForm.canBuild, false)
      assert.equal(offForm.code, 'not_allowed')

      // Missing event refused
      const missingForm = await h.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', { eventId: 'jenkins:build:team/dev/deleted:1:SUCCESS' })
      assert.equal(missingForm.ok, false)

      // Allow team/dev, load form, double-click -> exactly ONE POST.
      await h.request('delivery.updateSettings', { jenkinsBuildFolders: 'team/dev' })
      const form1 = await h.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
        eventId: 'jenkins:build:team/dev/api:10:SUCCESS'
      })
      assert.equal(form1.ok, true)
      assert.equal(form1.canBuild, true)
      const [s1, s2] = await Promise.all([
        h.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', { formId: form1.formId!, values: { DRY_RUN: true } }),
        h.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', { formId: form1.formId!, values: { DRY_RUN: true } })
      ])
      assert.equal(totalPosts, 1, 'double click must send exactly one POST')
      assert.equal([s1.ok, s2.ok].filter(Boolean).length, 1)

      // Changing setting between form and start blocks start.
      const form2 = await h.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
        eventId: 'jenkins:build:team/dev/api:10:SUCCESS'
      })
      await h.request('delivery.updateSettings', { jenkinsBuildFolders: 'team/other' })
      const blocked = await h.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', { formId: form2.formId!, values: { DRY_RUN: true } })
      assert.equal(blocked.ok, false)
      assert.equal(totalPosts, 1)

      // Missing username blocks form (use a fresh worker because changing jenkinsUsername resets cached Jenkins events).
      const noUserWorker = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: {
          demoMode: false,
          jenkinsEnabled: true,
          jenkinsUrl: 'https://jenkins.example.invalid/jenkins',
          jenkinsJobs: 'team/dev',
          jenkinsUsername: '',
          jenkinsBuildFolders: 'team/dev'
        },
        storage: { [LIVE_STORAGE_KEY]: liveState },
        secrets: { 'jenkins.token': 'jk-synth-secret' }
      })
      try {
        const noUser = await noUserWorker.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
          eventId: 'jenkins:build:team/dev/api:10:SUCCESS'
        })
        assert.equal(noUser.canBuild, false)
        assert.equal(noUser.code, 'missing_username')
      } finally {
        await noUserWorker.deactivate()
      }

      // Worker enforces production confirmation before consuming formId or sending POST.
      const prodState = createEmptyModeState()
      prodState.events = [
        {
          id: 'jenkins:build:team/prod/release-api:5:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #5 succeeded',
          author: 'team/prod/release-api',
          subtitle: 's',
          body: 'b',
          repo: 'team/prod/release-api',
          buildNumber: 5,
          timestamp: Date.now(),
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
      const prodWorker = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: {
          demoMode: false,
          jenkinsEnabled: true,
          jenkinsUrl: 'https://jenkins.example.invalid/jenkins',
          jenkinsJobs: 'team/prod',
          jenkinsUsername: 'ci-user',
          jenkinsBuildFolders: 'team/prod'
        },
        storage: { [LIVE_STORAGE_KEY]: prodState },
        secrets: { 'jenkins.token': 'jk-synth-secret' }
      })
      try {
        const pf = await prodWorker.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
          eventId: 'jenkins:build:team/prod/release-api:5:SUCCESS'
        })
        assert.equal(pf.ok, true)
        assert.equal(pf.isProduction, true)
        const refusedProd = await prodWorker.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', {
          formId: pf.formId!,
          values: { DRY_RUN: true }
        })
        assert.equal(refusedProd.ok, false)
        assert.equal(refusedProd.code, 'prod_confirm_required')
        assert.equal(totalPosts, 1, 'production refusal must not POST')

        const acceptedProd = await prodWorker.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', {
          formId: pf.formId!,
          values: { DRY_RUN: true },
          confirmJobName: 'release-api'
        })
        assert.equal(acceptedProd.ok, true)
        assert.equal(totalPosts, 2)
      } finally {
        await prodWorker.deactivate()
      }

      // Cancelled queue item removes the self-started record so a colleague's next build notifies.
      const prevFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input)
        if (init?.method === 'POST' && u.endsWith('/buildWithParameters')) {
          return new Response('', { status: 201, headers: { Location: 'https://jenkins.example.invalid/jenkins/queue/item/88/' } })
        }
        if (u.endsWith('/queue/item/88/api/json')) {
          return jsonRes({ cancelled: true })
        }
        return prevFetch(input, init)
      }) as typeof fetch
      const cancelState = createEmptyModeState()
      cancelState.events = [
        {
          id: 'jenkins:build:team/dev/cancel-job:1:SUCCESS',
          provider: 'jenkins',
          ticketKey: null,
          kind: 'build',
          title: 'Build #1 succeeded',
          author: 'team/dev/cancel-job',
          subtitle: 's',
          body: 'b',
          repo: 'team/dev/cancel-job',
          buildNumber: 1,
          timestamp: Date.now(),
          unread: false,
          correlation: { status: 'belum_terhubung', reason: 'r' }
        }
      ]
      const cancelWorker = await mountTestWorker(workerModule, {
        secretProtection: 'os-keyring',
        settings: {
          demoMode: false,
          jenkinsEnabled: true,
          jenkinsUrl: 'https://jenkins.example.invalid/jenkins',
          jenkinsJobs: 'team/dev',
          jenkinsUsername: 'ci-user',
          jenkinsBuildFolders: 'team/dev'
        },
        storage: { [LIVE_STORAGE_KEY]: cancelState },
        secrets: { 'jenkins.token': 'jk-synth-secret' }
      })
      try {
        const cf = await cancelWorker.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
          eventId: 'jenkins:build:team/dev/cancel-job:1:SUCCESS'
        })
        assert.equal(cf.canBuild, true)
        const cs = await cancelWorker.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', {
          formId: cf.formId!,
          values: { DRY_RUN: true }
        })
        assert.equal(cs.ok, false)
        assert.equal(cs.code, 'cancelled')
        const savedAfter = cancelWorker.data().storage[LIVE_STORAGE_KEY] as { selfStartedJenkinsBuilds?: unknown[] } | undefined
        assert.equal((savedAfter?.selfStartedJenkinsBuilds ?? []).length, 0, 'cancelled build must remove self-started entry')
      } finally {
        await cancelWorker.deactivate()
        globalThis.fetch = prevFetch
      }

      // Form expiry (> 10 minutes).
      await h.request('delivery.updateSettings', { jenkinsBuildFolders: 'team/dev' })
      const form3 = await h.request<JenkinsBuildFormResult>('delivery.getJenkinsBuildForm', {
        eventId: 'jenkins:build:team/dev/api:10:SUCCESS'
      })
      assert.equal(form3.ok, true, form3.message)
      assert.equal(form3.canBuild, true)
      const realNow = Date.now
      Date.now = () => realNow() + JENKINS_BUILD_FORM_TTL_MS + 1000
      try {
        const exp = await h.request<JenkinsBuildStartResult>('delivery.startJenkinsBuild', { formId: form3.formId!, values: { DRY_RUN: true } })
        assert.equal(exp.ok, false)
        assert.equal(exp.code, 'form_expired')
      } finally {
        Date.now = realNow
      }
      assert.equal(totalPosts, 2)
      await h.deactivate()
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
