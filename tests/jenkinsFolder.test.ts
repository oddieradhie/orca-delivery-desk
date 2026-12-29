import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { DEFAULT_SETTINGS, type ProviderHealth, type ProviderId } from '../src/protocol'
import { createDemoDataset } from '../src/core/demo'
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
      lastBuild: { number: 12, result: 'SUCCESS', timestamp: now - 5000, duration: 120_000 }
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
