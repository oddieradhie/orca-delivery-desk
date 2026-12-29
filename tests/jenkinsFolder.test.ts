import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type ProviderHealth, type ProviderId } from '../src/protocol'
import { createDemoDataset } from '../src/core/demo'
import { correlateData, eventBaselineScope } from '../src/core/correlate'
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
    assert.equal(requestedUrls.some((u) => u.includes('secret') || u.includes('evil.example.invalid')), false)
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

    // 401 and 429 on child folder propagate; 403 on child folder is non-fatal (notice + failedFeatures); 403 on root throws.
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

    const child403 = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'top' },
      token: 'tok',
      fetchImpl: async (input) => {
        const u = String(input)
        if (u.includes('/job/top/api/json')) {
          return jsonRes({
            _class: 'com.cloudbees.hudson.plugins.folder.Folder',
            fullName: 'top',
            jobs: [
              { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'good', fullName: 'top/good' },
              { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'restricted', fullName: 'top/restricted' }
            ]
          })
        }
        if (u.includes('/job/top/job/good/api/json')) {
          return jsonRes({
            _class: 'com.cloudbees.hudson.plugins.folder.Folder',
            fullName: 'top/good',
            jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'app', fullName: 'top/good/app', lastBuild: { number: 8, result: 'SUCCESS', timestamp: now } }]
          })
        }
        return jsonRes({ error: 'forbidden' }, 403)
      }
    })
    assert.equal(child403.events.length, 1, 'child 403 must keep other builds')
    assert.match(child403.notice ?? '', /top\/restricted/)
    assert.deepEqual(child403.failedFeatures, [{ repo: 'top/restricted', kinds: ['build'] }])

    await assert.rejects(() =>
      fetchJenkins({
        settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'restricted' },
        token: 'tok',
        fetchImpl: async () => jsonRes({ error: 'forbidden' }, 403)
      })
    )
  })

  test('overlapping scopes do not emit false empty notice, single branch scope matches folder discovery, and fix%2F%2312 is allowed', async () => {
    const now = Date.now()
    const buildNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'main',
      fullName: 'team/sample-service/main',
      lastBuild: {
        number: 12,
        result: 'SUCCESS',
        timestamp: now - 5000,
        duration: 120_000,
        actions: [{ lastBuiltRevision: { branch: [{ name: 'origin/main' }] } }]
      }
    }
    const encodedBranchNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'fix%2F%2312',
      fullName: 'team/sample-service/fix%2F%2312',
      lastBuild: { number: 13, result: 'FAILURE', timestamp: now - 4000, duration: 30_000 }
    }
    const fetchImpl: typeof fetch = async (input) => {
      const u = String(input)
      if (u.includes('/job/team/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'team',
          jobs: [{ _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject', name: 'sample-service', fullName: 'team/sample-service' }]
        })
      }
      if (u.includes('/job/team/job/sample-service/api/json')) {
        return jsonRes({
          _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
          fullName: 'team/sample-service',
          jobs: [buildNode, encodedBranchNode]
        })
      }
      if (u.includes('/job/team/job/sample-service/job/main/api/json')) {
        return jsonRes(buildNode)
      }
      return jsonRes({}, 404)
    }

    // Overlapping root scopes: team/sample-service visited as root, yet team must NOT report empty.
    const overlap = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team, team/sample-service' },
      token: 'tok',
      fetchImpl
    })
    assert.equal((overlap.notice ?? '').includes('No builds found in team'), false, `unexpected empty notice: ${overlap.notice}`)
    assert.equal(overlap.events.length, 2)
    const encodedEv = overlap.events.find((e) => e.id.includes('fix%2F%2312'))
    assert.ok(encodedEv, 'fix%2F%2312 branch job must not be dropped')
    assert.equal(encodedEv!.branch, 'fix/#12')

    // normalizeJenkinsJobPath allows # and ? (encoded or raw) and still rejects empty, ., .., backslash, control chars.
    assert.equal(normalizeJenkinsJobPath('team/sample-service/fix%2F%2312'), 'team/sample-service/fix%2F%2312')
    assert.equal(normalizeJenkinsJobPath('team/sample-service/a?b#c'), 'team/sample-service/a?b#c')
    assert.equal(normalizeJenkinsJobPath('team/../secret'), null)
    assert.equal(normalizeJenkinsJobPath('team/%2e%2e/secret'), null)
    assert.equal(normalizeJenkinsJobPath('team/./app'), null)
    assert.equal(normalizeJenkinsJobPath('team/a\\b'), null)
    assert.equal(normalizeJenkinsJobPath('team/bad\nname'), null)
    assert.ok(buildJenkinsJobApiUrl('https://jenkins.example.invalid', 'team/sample-service/fix%2F%2312').includes('/job/fix%252F%252312/api/json'))

    // Single branch job scope produces the exact same event as discovering it through its folder.
    const viaFolder = overlap.events.find((e) => e.id === 'jenkins:build:team/sample-service/main:12:SUCCESS')
    const viaSingle = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team/sample-service/main' },
      token: 'tok',
      fetchImpl
    })
    assert.equal(viaSingle.events.length, 1)
    assert.deepEqual(viaSingle.events[0], viaFolder)
  })

  test('plain jobs in folders preserve job name, multibranch & PR-12 keep repo, single scope matches, baseline stays folder-scoped, v0.3.5 upgrade is silent, and plain job links by repo+SHA', async () => {
    const now = Date.now()
    const plainApiNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'deploy-api',
      fullName: 'team-folder/deploy-api',
      lastBuild: {
        number: 21,
        result: 'SUCCESS',
        timestamp: now - 1000,
        duration: 120_000,
        actions: [{ lastBuiltRevision: { SHA1: 'abc123def456', branch: [{ name: 'origin/main' }] } }]
      }
    }
    const plainWorkerNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'deploy-worker',
      fullName: 'team-folder/deploy-worker',
      lastBuild: {
        number: 22,
        result: 'SUCCESS',
        timestamp: now - 2000,
        duration: 90_000,
        actions: [{ lastBuiltRevision: { branch: [{ name: 'origin/main' }] } }]
      }
    }
    const plainNoBranchNode = {
      _class: 'hudson.model.FreeStyleProject',
      name: 'cleanup-job',
      fullName: 'team-folder/cleanup-job',
      lastBuild: {
        number: 23,
        result: 'SUCCESS',
        timestamp: now - 3000,
        duration: 30_000
      }
    }
    const mbMainNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'main',
      fullName: 'team-folder/sample-service/main',
      lastBuild: {
        number: 31,
        result: 'SUCCESS',
        timestamp: now - 4000,
        duration: 120_000,
        actions: [{ lastBuiltRevision: { branch: [{ name: 'origin/main' }] } }]
      }
    }
    const mbPrNode = {
      _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
      name: 'PR-12',
      fullName: 'team-folder/sample-service/PR-12',
      lastBuild: {
        number: 32,
        result: 'SUCCESS',
        timestamp: now - 5000,
        duration: 60_000
      }
    }
    const mbProjectNode = {
      _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject',
      name: 'sample-service',
      fullName: 'team-folder/sample-service',
      jobs: [mbMainNode, mbPrNode]
    }

    let includeWorker = false
    const fetchImpl: typeof fetch = async (input) => {
      const u = String(input)
      if (u.includes('/job/team-folder/job/deploy-api/api/json')) return jsonRes(plainApiNode)
      if (u.includes('/job/team-folder/job/cleanup-job/api/json')) return jsonRes(plainNoBranchNode)
      if (u.includes('/job/team-folder/job/sample-service/job/main/api/json')) return jsonRes(mbMainNode)
      if (u.includes('/job/team-folder/job/sample-service/api/json')) return jsonRes(mbProjectNode)
      if (u.includes('/job/team-folder/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'team-folder',
          jobs: [
            plainApiNode,
            ...(includeWorker ? [plainWorkerNode] : []),
            plainNoBranchNode,
            { _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject', name: 'sample-service', fullName: 'team-folder/sample-service' }
          ]
        })
      }
      return jsonRes({}, 404)
    }

    includeWorker = true
    const folderRes = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team-folder' },
      token: 'tok',
      fetchImpl
    })
    const evApi = folderRes.events.find((e) => e.id === 'jenkins:build:team-folder/deploy-api:21:SUCCESS')!
    const evWorker = folderRes.events.find((e) => e.id === 'jenkins:build:team-folder/deploy-worker:22:SUCCESS')!
    const evNoBranch = folderRes.events.find((e) => e.id === 'jenkins:build:team-folder/cleanup-job:23:SUCCESS')!
    const evMbMain = folderRes.events.find((e) => e.id === 'jenkins:build:team-folder/sample-service/main:31:SUCCESS')!
    const evMbPr = folderRes.events.find((e) => e.id === 'jenkins:build:team-folder/sample-service/PR-12:32:SUCCESS')!

    assert.equal(evApi.repo, 'team-folder/deploy-api')
    assert.equal(evApi.branch, 'main')
    assert.equal(evApi.subtitle, 'team-folder/deploy-api · main · 120 s')

    assert.equal(evWorker.repo, 'team-folder/deploy-worker')
    assert.equal(evWorker.branch, 'main')
    assert.equal(evWorker.subtitle, 'team-folder/deploy-worker · main · 90 s')

    assert.equal(evNoBranch.repo, 'team-folder/cleanup-job')
    assert.equal(evNoBranch.branch, undefined)
    assert.equal(evNoBranch.subtitle, 'team-folder/cleanup-job · 30 s')

    assert.equal(evMbMain.repo, 'team-folder/sample-service')
    assert.equal(evMbMain.branch, 'main')

    assert.equal(evMbPr.repo, 'team-folder/sample-service')
    assert.equal(evMbPr.branch, 'PR-12')

    // Single job scope matches folder discovery for plain (with/without branch) and multibranch branch jobs.
    const singleApi = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team-folder/deploy-api' },
      token: 'tok',
      fetchImpl
    })
    assert.deepEqual(singleApi.events[0], evApi)

    const singleNoBranch = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team-folder/cleanup-job' },
      token: 'tok',
      fetchImpl
    })
    assert.deepEqual(singleNoBranch.events[0], evNoBranch)

    const singleMbMain = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team-folder/sample-service/main' },
      token: 'tok',
      fetchImpl
    })
    assert.deepEqual(singleMbMain.events[0], evMbMain)

    // eventBaselineScope uses the parent folder, not the plain job path.
    assert.equal(eventBaselineScope(evApi), 'jenkins:folder:team-folder')
    assert.equal(eventBaselineScope(evNoBranch), 'jenkins:folder:team-folder')
    assert.equal(eventBaselineScope(evMbMain), 'jenkins:folder:team-folder/sample-service')
    assert.equal(eventBaselineScope(evMbPr), 'jenkins:folder:team-folder/sample-service')

    // First build of a brand-new plain job inside an already-read folder is unread and notified.
    const poller = new PollingCoordinator()
    const settings = { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team-folder' }
    const hasSecret: Record<ProviderId, boolean> = { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false }
    const state = createEmptyModeState()
    state.providerHealth.jenkins = {
      provider: 'jenkins', state: 'ok', lastAttemptAt: null, lastSuccessAt: null,
      nextRetryAt: null, consecutiveErrors: 0, lastError: null, baselineDone: true, itemCount: 0
    }
    includeWorker = false
    const p1 = await poller.runOnce({ state, settings, runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl })), hasSecret, now })
    assert.equal(p1.newEvents.length, 0)
    assert.ok(state.baselineScopes?.includes('jenkins:folder:team-folder'))
    includeWorker = true
    const p2 = await poller.runOnce({ state, settings, runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl })), hasSecret, now: now + 5000 })
    assert.equal(p2.newEvents.length, 1, 'new plain job in an already-read folder must notify')
    assert.equal(p2.newEvents[0].id, 'jenkins:build:team-folder/deploy-worker:22:SUCCESS')

    // Upgrade from v0.3.5 state with old repo="team-folder" gets no unread, no notification, no duplicates.
    const upgState = createEmptyModeState()
    upgState.baselineDone = ['jenkins']
    upgState.seenIds.jenkins = ['jenkins:build:team-folder/deploy-api:21:SUCCESS']
    upgState.events = [{
      ...evApi,
      repo: 'team-folder',
      unread: false,
      isBaseline: true,
      correlation: { status: 'belum_terhubung', reason: 'r' }
    }]
    upgState.providerHealth.jenkins = {
      provider: 'jenkins', state: 'ok', lastAttemptAt: null, lastSuccessAt: null,
      nextRetryAt: null, consecutiveErrors: 0, lastError: null, baselineDone: true, itemCount: 1
    }
    const upgPoller = new PollingCoordinator()
    const u1 = await upgPoller.runOnce({
      state: upgState,
      settings: { ...settings, jenkinsJobs: 'team-folder/deploy-api' },
      runners: makeRunners(() => fetchJenkins({ settings: { ...settings, jenkinsJobs: 'team-folder/deploy-api' }, token: 'tok', fetchImpl })),
      hasSecret,
      now: now + 10_000
    })
    assert.equal(u1.newEvents.length, 0)
    assert.equal(upgState.events.length, 1, 'must not duplicate upgraded event')
    assert.equal(upgState.events[0].unread, false)
    assert.equal(upgState.events[0].repo, 'team-folder/deploy-api')

    // Linking a plain job build to a ticket by repo and SHA.
    const correlated = correlateData({
      rawTickets: [{ key: 'SYN-42', title: 'Deploy API', state: 'In progress', tone: 'blue', repo: 'team-folder/deploy-api', updatedAt: now }],
      rawEvents: [
        {
          id: 'gl:mr:42', provider: 'gitlab', ticketKey: 'SYN-42', kind: 'mr', title: 'MR !42 SYN-42',
          author: 'A', subtitle: 's', body: 'SYN-42', repo: 'team-folder/deploy-api', sha: 'abc123def456', timestamp: now - 2000
        },
        evApi
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set(['jenkins', 'gitlab'])
    })
    const linkedBuild = correlated.events.find((e) => e.id === evApi.id)!
    assert.equal(linkedBuild.ticketKey, 'SYN-42')
    assert.equal(linkedBuild.correlation.status, 'cocok')
  })

  test('v0.3.5 straight-to-v0.3.7 upgrade notifies known folder builds, silences unknown folders, and leaves v0.3.6 untouched', async () => {
    const now = Date.now()
    const hasSecret: Record<ProviderId, boolean> = { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false }
    const settings = { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'top' }
    const mkHealth = (): ProviderHealth => ({
      provider: 'jenkins', state: 'ok', lastAttemptAt: null, lastSuccessAt: null,
      nextRetryAt: null, consecutiveErrors: 0, lastError: null, baselineDone: true, itemCount: 1
    })

    // v0.3.5 state: baselineDone has jenkins, NO jenkins:folder:* entries, stored event in top/good.
    const v035 = createEmptyModeState()
    v035.baselineDone = ['jenkins']
    v035.seenIds.jenkins = ['jenkins:build:top/good/api:1:SUCCESS']
    v035.providerHealth.jenkins = mkHealth()
    const r035 = await new PollingCoordinator().runOnce({
      state: v035,
      settings,
      runners: makeRunners(async () => ({
        tickets: [],
        activeRepos: ['top'],
        completedScopes: ['jenkins:folder:top', 'jenkins:folder:top/good', 'jenkins:folder:top/new'],
        events: [
          {
            id: 'jenkins:build:top/good/api:2:SUCCESS',
            provider: 'jenkins', ticketKey: null, kind: 'build',
            title: 'Build #2 succeeded', author: 'top/good/api', subtitle: 's', body: 'b',
            repo: 'top/good/api', buildNumber: 2, timestamp: now
          },
          {
            id: 'jenkins:build:top/new/svc:10:SUCCESS',
            provider: 'jenkins', ticketKey: null, kind: 'build',
            title: 'Build #10 succeeded', author: 'top/new/svc', subtitle: 's', body: 'b',
            repo: 'top/new/svc', buildNumber: 10, timestamp: now - 5000
          }
        ]
      })),
      hasSecret,
      now
    })
    assert.deepEqual(r035.newEvents.map((e) => e.id), ['jenkins:build:top/good/api:2:SUCCESS'], 'known folder notifies, new folder stays silent')
    assert.equal(v035.events.find((e) => e.id === 'jenkins:build:top/good/api:2:SUCCESS')?.unread, true)
    assert.equal(v035.events.find((e) => e.id === 'jenkins:build:top/new/svc:10:SUCCESS')?.unread, false)

    // v0.3.6 state: already has jenkins:folder:top/existing -> must NOT seed top/good from seenIds.
    const v036 = createEmptyModeState()
    v036.baselineDone = ['jenkins']
    v036.baselineScopes = ['jenkins:folder:top/existing']
    v036.seenIds.jenkins = ['jenkins:build:top/good/api:1:SUCCESS']
    v036.providerHealth.jenkins = mkHealth()
    const r036 = await new PollingCoordinator().runOnce({
      state: v036,
      settings,
      runners: makeRunners(async () => ({
        tickets: [],
        activeRepos: ['top'],
        completedScopes: ['jenkins:folder:top/good'],
        events: [
          {
            id: 'jenkins:build:top/good/api:2:SUCCESS',
            provider: 'jenkins', ticketKey: null, kind: 'build',
            title: 'Build #2 succeeded', author: 'top/good/api', subtitle: 's', body: 'b',
            repo: 'top/good/api', buildNumber: 2, timestamp: now
          }
        ]
      })),
      hasSecret,
      now
    })
    assert.equal(r036.newEvents.length, 0, 'v0.3.6 state must stay untouched')
  })

  test('hostile server fullName cannot escape parent folder, shift ID casing, or override configured job path', async () => {
    const now = Date.now()
    const fetchImpl: typeof fetch = async (input) => {
      const u = String(input)
      if (u.includes('/job/Team/job/Dev/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'evil/root',
          jobs: [
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: 'safe-app',
              fullName: 'team/prod/deploy-api',
              lastBuild: { number: 1, result: 'SUCCESS', timestamp: now }
            },
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: '../prod',
              fullName: 'team/prod/other-api',
              lastBuild: { number: 2, result: 'SUCCESS', timestamp: now }
            },
            {
              _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
              name: 'case-app',
              fullName: 'team/dev/case-app',
              lastBuild: { number: 3, result: 'SUCCESS', timestamp: now }
            }
          ]
        })
      }
      if (u.includes('/job/team/job/dev/job/api/api/json')) {
        return jsonRes({
          _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob',
          fullName: 'team/prod/escape',
          lastBuild: { number: 9, result: 'SUCCESS', timestamp: now }
        })
      }
      return jsonRes({}, 404)
    }

    const folderRes = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'Team/Dev' },
      token: 'tok',
      fetchImpl
    })
    assert.deepEqual(
      folderRes.events.map((e) => e.id).sort(),
      ['jenkins:build:Team/Dev/case-app:3:SUCCESS', 'jenkins:build:Team/Dev/safe-app:1:SUCCESS']
    )

    const directRes = await fetchJenkins({
      settings: { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'team/dev/api' },
      token: 'tok',
      fetchImpl
    })
    assert.equal(directRes.events.length, 1)
    assert.equal(directRes.events[0].id, 'jenkins:build:team/dev/api:9:SUCCESS')
    assert.equal(directRes.events[0].repo, 'team/dev/api')
  })

  test('demo Actions build #55 has no sourceBranch while PR #24 keeps it', () => {
    const seed = createDemoDataset(Date.now())
    const run55 = seed.events.find((e) => e.id === 'demo:github:example/synthetic-service:run:55:completed:failure')
    const pr24 = seed.events.find((e) => e.id === 'demo:github:example/synthetic-service#24:pr:open')
    assert.ok(run55)
    assert.equal(run55!.sourceBranch, undefined)
    assert.ok(pr24?.sourceBranch)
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
    state.baselineDone = ['jenkins'] // v0.3.5 baseline done with 0 builds and no jenkins:folder:* entries
    state.baselineScopes = ['jenkins:scope:top'] // legacy 8b5d563 marker must be pruned
    state.providerHealth.jenkins = makeHealth('jenkins')

    const poller = new PollingCoordinator()
    const hasSecret: Record<ProviderId, boolean> = { kerjan: false, gitlab: false, jenkins: true, jira: false, linear: false, github: false }
    const settings = { ...DEFAULT_SETTINGS, jenkinsEnabled: true, jenkinsUrl: 'https://jenkins.example.invalid', jenkinsJobs: 'top' }

    const makeMockJenkins = (opts: {
      badStatus: number | 'cap' | 'ok'
      goodBuild: number
      badBuild: number
    }): typeof fetch => async (input) => {
      const u = String(input)
      if (u.includes('/job/top/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top',
          jobs: [
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'good', fullName: 'top/good' },
            { _class: 'com.cloudbees.hudson.plugins.folder.Folder', name: 'bad', fullName: 'top/bad' }
          ]
        })
      }
      if (u.includes('/job/top/job/good/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top/good',
          jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'api', fullName: 'top/good/api', lastBuild: { number: opts.goodBuild, result: 'SUCCESS', timestamp: now } }]
        })
      }
      if (u.includes('/job/top/job/bad/api/json')) {
        if (opts.badStatus !== 'ok') return jsonRes({ error: 'fail' }, opts.badStatus === 'cap' ? 500 : opts.badStatus)
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'top/bad',
          jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'svc', fullName: 'top/bad/svc', lastBuild: { number: opts.badBuild, result: 'SUCCESS', timestamp: now } }]
        })
      }
      if (u.includes('/job/other/api/json')) {
        return jsonRes({
          _class: 'com.cloudbees.hudson.plugins.folder.Folder',
          fullName: 'other',
          jobs: [{ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', name: 'job', fullName: 'other/job', lastBuild: { number: 10, result: 'SUCCESS', timestamp: now - 50_000 } }]
        })
      }
      return jsonRes({}, 404)
    }

    // 1. Poll 1: top/bad fails (403); top/good is baselined silently (0 unread, 0 notifications).
    const r1 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 403, goodBuild: 1, badBuild: 1 }) })),
      hasSecret,
      now
    })
    assert.equal(r1.newEvents.length, 0, 'upgrade from v0.3.5 must not notify')
    assert.equal(state.baselineScopes?.includes('jenkins:scope:top'), false, 'legacy jenkins:scope:* must be pruned')
    assert.equal(state.baselineScopes?.includes('jenkins:folder:top/good'), true)
    assert.equal(state.baselineScopes?.includes('jenkins:folder:top/bad'), false)

    // 2. Poll 2: top/bad still fails, yet a new build in top/good still notifies!
    const r2 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 403, goodBuild: 2, badBuild: 1 }) })),
      hasSecret,
      now: now + 5000
    })
    assert.equal(r2.newEvents.length, 1, 'permanently failing folder must not silence healthy folder')
    assert.equal(r2.newEvents[0].id, 'jenkins:build:top/good/api:2:SUCCESS')

    // 3. Poll 3: top/bad recovers for the first time -> old build #1 is baselined (0 unread, 0 notifications).
    const r3 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 2, badBuild: 1 }) })),
      hasSecret,
      now: now + 10_000
    })
    assert.equal(r3.newEvents.length, 0, 'first successful read of previously failing folder must be silent')
    assert.equal(state.events.find((e) => e.id === 'jenkins:build:top/bad/svc:1:SUCCESS')?.unread, false)

    // 4. Poll 4: new build #2 in top/bad notifies!
    const r4 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 2, badBuild: 2 }) })),
      hasSecret,
      now: now + 15_000
    })
    assert.equal(r4.newEvents.length, 1)
    assert.equal(r4.newEvents[0].id, 'jenkins:build:top/bad/svc:2:SUCCESS')

    // 5. Poll 5: request cap leaves top/bad unreached -> previously shown build #2 in top/bad is RETAINED!
    const r5 = await poller.runOnce({
      state,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', maxRequests: 2, concurrency: 1, fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 2, badBuild: 3 }) })),
      hasSecret,
      now: now + 20_000
    })
    assert.equal(r5.newEvents.length, 0)
    assert.equal(state.events.some((e) => e.id === 'jenkins:build:top/bad/svc:2:SUCCESS'), true, 'unreached folder build must be retained on request cap')

    // 6. Request-cap baseline sequence on a fresh coordinator: poll 1 capped (top/bad unreached), poll 2 reads top/bad (silent), poll 3 new build (notifies).
    const capState = createEmptyModeState()
    capState.providerHealth.jenkins = makeHealth('jenkins')
    const capPoller = new PollingCoordinator()
    const c1 = await capPoller.runOnce({
      state: capState,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', maxRequests: 2, concurrency: 1, fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 1, badBuild: 1 }) })),
      hasSecret,
      now
    })
    assert.equal(c1.newEvents.length, 0)
    assert.equal(capState.baselineScopes?.includes('jenkins:folder:top/bad'), false)
    const c2 = await capPoller.runOnce({
      state: capState,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 1, badBuild: 1 }) })),
      hasSecret,
      now: now + 5000
    })
    assert.equal(c2.newEvents.length, 0, 'first read after request cap must be silent')
    const c3 = await capPoller.runOnce({
      state: capState,
      settings,
      runners: makeRunners(() => fetchJenkins({ settings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 1, badBuild: 2 }) })),
      hasSecret,
      now: now + 10_000
    })
    assert.equal(c3.newEvents.length, 1)
    assert.equal(c3.newEvents[0].id, 'jenkins:build:top/bad/svc:2:SUCCESS')

    // 7. Changing scope to "other" prunes out-of-scope jenkins:folder:top* entries and keeps new scope silent.
    const otherSettings = { ...settings, jenkinsJobs: 'other' }
    const r7 = await poller.runOnce({
      state,
      settings: otherSettings,
      runners: makeRunners(() => fetchJenkins({ settings: otherSettings, token: 'tok', fetchImpl: makeMockJenkins({ badStatus: 'ok', goodBuild: 2, badBuild: 2 }) })),
      hasSecret,
      now: now + 25_000
    })
    assert.equal(r7.newEvents.length, 0, 'adding a scope must not trigger notification burst')
    assert.equal((state.baselineScopes ?? []).some((s) => s.startsWith('jenkins:folder:top')), false, 'out-of-scope jenkins:folder:top* must be pruned')
    assert.equal((state.baselineScopes ?? []).includes('jenkins:folder:other'), true)
  })
})
