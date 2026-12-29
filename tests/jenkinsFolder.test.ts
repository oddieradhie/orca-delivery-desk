import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type ProviderHealth, type ProviderId } from '../src/protocol'
import { PollingCoordinator, type ProviderRunner } from '../src/core/poller'
import { createEmptyModeState } from '../src/core/store'
import { buildJenkinsBuildLogUrl, buildJenkinsJobApiUrl, fetchJenkins, normalizeJenkinsJobPath } from '../src/providers/jenkins'

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function makeRunners(jenkinsFetch: ProviderRunner['fetch']): Record<ProviderId, ProviderRunner> {
  const noop = async () => ({ tickets: [], events: [] })
  const disabled = (id: ProviderId): ProviderRunner => ({
    id,
    isEnabled: () => false,
    isConfigured: () => ({ ok: false }),
    fetch: noop
  })
  return {
    kerjan: disabled('kerjan'),
    gitlab: disabled('gitlab'),
    jenkins: { id: 'jenkins', isEnabled: () => true, isConfigured: () => ({ ok: true }), fetch: jenkinsFetch },
    jira: disabled('jira'),
    linear: disabled('linear'),
    github: disabled('github')
  }
}

describe('v0.3.6 Jenkins folder scope discovery', () => {
  test('walks folders whose url has a different origin, supports depth 5, %2F names, /jenkins prefix, hostile fullName, and log tail via base origin only', async () => {
    const requestedUrls: string[] = []
    const base = 'https://proxy.example.invalid/jenkins'
    const foreign = 'https://internal-root.example.com/jenkins'
    const now = Date.now()
    const secret = 'jk-synth-token-123'

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      requestedUrls.push(url)
      assert.ok(url.startsWith('https://proxy.example.invalid/jenkins/'), `request left base origin/prefix: ${url}`)
      if (url.includes('/job/top/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top',
          url: `${foreign}/job/top/`,
          jobs: [
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'l1', fullName: 'top/l1', url: `${foreign}/job/top/job/l1/` },
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'evil', fullName: 'top/../../secret', url: 'https://evil.example.invalid/' }
          ]
        })
      }
      if (url.includes('/job/top/job/l1/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top/l1',
          url: `${foreign}/job/top/job/l1/`,
          jobs: [{ _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'l2', fullName: 'top/l1/l2', url: `${foreign}/job/top/job/l1/job/l2/` }]
        })
      }
      if (url.includes('/job/top/job/l1/job/l2/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top/l1/l2',
          url: `${foreign}/job/top/job/l1/job/l2/`,
          jobs: [{ _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'l3', fullName: 'top/l1/l2/l3', url: `${foreign}/job/top/job/l1/job/l2/job/l3/` }]
        })
      }
      if (url.includes('/job/top/job/l1/job/l2/job/l3/api/json')) {
        return jsonRes({
          _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
          fullName: 'top/l1/l2/l3',
          url: `${foreign}/job/top/job/l1/job/l2/job/l3/`,
          jobs: [
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: 'feature%2Fdemo',
              fullName: 'top/l1/l2/l3/feature%2Fdemo',
              url: `${foreign}/job/top/job/l1/job/l2/job/l3/job/feature%252Fdemo/`,
              lastBuild: {
                number: 7,
                result: 'FAILURE',
                timestamp: now - 10_000,
                duration: 4000,
                url: `${foreign}/job/top/job/l1/job/l2/job/l3/job/feature%252Fdemo/7/`
              }
            }
          ]
        })
      }
      if (url.endsWith('/job/top/job/l1/job/l2/job/l3/job/feature%252Fdemo/7/consoleText')) {
        return new Response(`Start\nERROR with ${secret}\nDone\n`, { status: 200, headers: { 'content-type': 'text/plain' } })
      }
      return jsonRes({}, 404)
    }

    assert.equal(normalizeJenkinsJobPath('top/../../etc'), null)
    assert.equal(normalizeJenkinsJobPath('top/%2e%2e/etc'), null)
    assert.ok(buildJenkinsJobApiUrl(base, 'top/app/feature%2Fdemo').includes('/jenkins/job/top/job/app/job/feature%252Fdemo/api/json'))
    assert.equal(
      buildJenkinsBuildLogUrl(base, 'top/app/feature%2Fdemo', 7),
      'https://proxy.example.invalid/jenkins/job/top/job/app/job/feature%252Fdemo/7/consoleText'
    )

    const res = await fetchJenkins({
      settings: {
        ...DEFAULT_SETTINGS,
        jenkinsEnabled: true,
        jenkinsUrl: base,
        jenkinsJobs: 'top',
        jenkinsUsername: 'reader',
        fetchBuildLogs: true
      },
      token: secret,
      fetchImpl
    })

    assert.equal(res.events.length, 1)
    const ev = res.events[0]
    assert.equal(ev.id, 'jenkins:build:top/l1/l2/l3/feature%2Fdemo:7:FAILURE')
    assert.equal(ev.branch, 'feature/demo')
    assert.equal(ev.url, `${foreign}/job/top/job/l1/job/l2/job/l3/job/feature%252Fdemo/7/`, 'Open source keeps Jenkins-returned URL')
    assert.ok(ev.logSnippet && ev.logSnippet.includes('ERROR with'))
    assert.equal(ev.logSnippet!.includes(secret), false, 'console tail must redact token')
    assert.equal(requestedUrls.some((u) => u.includes('secret') || u.includes('evil')), false)
  })

  test('keeps 40 newest of 65 builds and fetches logs only for kept builds', async () => {
    const logCalls: string[] = []
    const now = Date.now()
    const jobs = Array.from({ length: 65 }, (_, i) => ({
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: `svc-${i}`,
      fullName: `top/svc-${i}`,
      lastBuild: {
        number: i + 1,
        result: 'FAILURE',
        timestamp: now - (65 - i) * 1000, // svc-64 is newest, svc-0 is oldest
        url: `https://jenkins.example.invalid/job/top/job/svc-${i}/${i + 1}/`
      }
    }))
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/consoleText')) {
        logCalls.push(url)
        return new Response('FAIL line', { status: 200 })
      }
      return jsonRes({ _class: 'com.cloudbees.hudson.plugins.folder.Folder', fullName: 'top', jobs })
    }

    const res = await fetchJenkins({
      settings: {
        ...DEFAULT_SETTINGS,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: 'top',
        fetchBuildLogs: true
      },
      token: 'tok',
      fetchImpl
    })

    assert.equal(res.events.length, 40)
    assert.equal(res.events[0].id, 'jenkins:build:top/svc-64:65:FAILURE')
    assert.equal(res.events[39].id, 'jenkins:build:top/svc-25:26:FAILURE')
    assert.equal(logCalls.length, 40)
    assert.equal(logCalls.some((u) => u.includes('/svc-0/')), false)
    assert.match(res.notice ?? '', /40 most recent of 65/i)
  })

  test('failing child folder keeps other builds, emits notice, respects request cap & empty scope, propagates 401/429, and deduplicates overlapping scopes', async () => {
    const now = Date.now()
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/job/top/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top',
          jobs: [
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'good', fullName: 'top/good' },
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'bad', fullName: 'top/bad' }
          ]
        })
      }
      if (url.includes('/job/top/job/good/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top/good',
          jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'app', fullName: 'top/good/app', lastBuild: { number: 3, result: 'SUCCESS', timestamp: now } }]
        })
      }
      if (url.includes('/job/top/job/bad/api/json')) {
        return jsonRes({ message: 'boom' }, 500)
      }
      if (url.includes('/job/empty/api/json')) {
        return jsonRes({ _class: 'com.cloudbees.hudson.plugins.folder.Folder', fullName: 'empty', jobs: [] })
      }
      return jsonRes({}, 404)
    }

    const res = await fetchJenkins({
      settings: {
        ...DEFAULT_SETTINGS,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: 'top, top/good, empty'
      },
      token: 'tok',
      fetchImpl
    })

    assert.equal(res.events.length, 1, 'overlapping scopes must deduplicate')
    assert.match(res.notice ?? '', /Could not read Jenkins folder "top\/bad"/i)
    assert.match(res.notice ?? '', /No builds found in empty/i)
    assert.deepEqual(res.failedFeatures, [{ repo: 'top/bad', kinds: ['build'] }])

    // Request cap notice
    const capped = await fetchJenkins({
      settings: {
        ...DEFAULT_SETTINGS,
        jenkinsEnabled: true,
        jenkinsUrl: 'https://jenkins.example.invalid',
        jenkinsJobs: 'top'
      },
      token: 'tok',
      maxRequests: 1,
      fetchImpl
    })
    assert.match(capped.notice ?? '', /request limit/i)

    // 401 and 429 on child folder propagate
    for (const status of [401, 429]) {
      await assert.rejects(() =>
        fetchJenkins({
          settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'top' },
          token: 'tok',
          fetchImpl: async (input) => {
            if (String(input).includes('/job/top/api/json')) {
              return jsonRes({
                _class: 'com.cloudbees.hudson.plugins.folder.Folder',
                fullName: 'top',
                jobs: [{ _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'bad', fullName: 'top/bad' }]
              })
            }
            return jsonRes({ error: 'auth or limit' }, status)
          }
        })
      )
    }
  })

  test('poller retains previous builds inside a failed Jenkins folder and avoids notification bursts on v0.3.5 upgrade, restart, and adding a scope', async () => {
    const now = Date.now()
    const makeHealth = (p: ProviderId): ProviderHealth => ({
      provider: p,
      state: p === 'jenkins' ? 'ok' : 'disabled',
      lastAttemptAt: null,
      lastSuccessAt: null,
      nextRetryAt: null,
      consecutiveErrors: 0,
      lastError: null,
      baselineDone: p === 'jenkins',
      itemCount: 0
    })
    const state = createEmptyModeState()
    state.baselineDone = ['jenkins'] // v0.3.5 baseline done with 0 builds and no jenkins:scope:* entries
    state.baselineScopes = []
    state.providerHealth.jenkins = makeHealth('jenkins')

    const poller = new PollingCoordinator()
    const settings = { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'top' }

    // 1. Upgrade from v0.3.5: old builds discovered for top -> 0 unread, 0 notifications.
    const r1 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(async () => ({
        tickets: [],
        completedScopes: ['jenkins:scope:top'],
        events: [
          {
            id: 'jenkins:build:top/bad/svc:1:SUCCESS',
            provider: 'jenkins',
            ticketKey: null,
            kind: 'build',
            title: 'Build #1 succeeded',
            author: 'top/bad/svc',
            subtitle: 'top/bad/svc',
            body: 'old',
            repo: 'top/bad/svc',
            buildNumber: 1,
            timestamp: now - 10_000
          }
        ]
      })),
      hasSecret: { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false },
      now
    })
    assert.equal(r1.newEvents.length, 0, 'upgrade from v0.3.5 must not notify')
    assert.equal(state.events.length, 1)
    assert.equal(state.events[0].unread, false)

    // 2. Partial failure on folder top/bad keeps previously shown build top/bad/svc, and a new build in top/good notifies!
    const r2 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(async () => ({
        tickets: [],
        completedScopes: ['jenkins:scope:top'],
        failedFeatures: [{ repo: 'top/bad', kinds: ['build'] }],
        events: [
          {
            id: 'jenkins:build:top/good/api:2:SUCCESS',
            provider: 'jenkins',
            ticketKey: null,
            kind: 'build',
            title: 'Build #2 succeeded',
            author: 'top/good/api',
            subtitle: 'top/good/api',
            body: 'new',
            repo: 'top/good/api',
            buildNumber: 2,
            timestamp: now
          }
        ]
      })),
      hasSecret: { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false },
      now: now + 5000
    })
    assert.equal(state.events.some((e) => e.id === 'jenkins:build:top/bad/svc:1:SUCCESS'), true, 'nested build inside failed folder must be kept')
    assert.equal(r2.newEvents.length, 1, 'new build after baseline must notify')
    assert.equal(r2.newEvents[0].id, 'jenkins:build:top/good/api:2:SUCCESS')

    // 3. Adding a new scope triggers rebaseline so old builds in the new scope cause no burst.
    const r3 = await poller.runOnce({
      state,
      settings: { ...settings, jenkinsJobs: 'top, other' },
      runners: makeRunners(async () => ({
        tickets: [],
        completedScopes: ['jenkins:scope:top', 'jenkins:scope:other'],
        events: [
          {
            id: 'jenkins:build:top/good/api:2:SUCCESS',
            provider: 'jenkins',
            ticketKey: null,
            kind: 'build',
            title: 'Build #2 succeeded',
            author: 'top/good/api',
            subtitle: 'top/good/api',
            body: 'existing',
            repo: 'top/good/api',
            buildNumber: 2,
            timestamp: now
          },
          {
            id: 'jenkins:build:other/job:10:SUCCESS',
            provider: 'jenkins',
            ticketKey: null,
            kind: 'build',
            title: 'Build #10 succeeded',
            author: 'other/job',
            subtitle: 'other/job',
            body: 'old in new scope',
            repo: 'other/job',
            buildNumber: 10,
            timestamp: now - 50_000
          }
        ]
      })),
      hasSecret: { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false },
      now: now + 10_000
    })
    assert.equal(r3.newEvents.length, 0, 'adding a scope must not trigger notification burst')
  })
})
