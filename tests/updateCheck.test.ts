import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_RELEASE_BASE,
  UPDATE_CHECK_URL,
  buildUpdateAvailable,
  checkLatestRelease,
  compareVersions,
  normalizeStoredUpdateCheck,
  parsePlainReleaseTag,
  shouldRunUpdateCheck
} from '../src/core/updateCheck'

describe('updateCheck core helpers', () => {
  test('parsePlainReleaseTag accepts only plain vX.Y.Z tags', () => {
    assert.equal(parsePlainReleaseTag('v0.3.2'), '0.3.2')
    assert.equal(parsePlainReleaseTag('v0.3.10'), '0.3.10')
    assert.equal(parsePlainReleaseTag('v1.0.0'), '1.0.0')

    for (const bad of [
      '0.3.2',
      'v0.3',
      'v0.3.2.1',
      'v0.3.2-beta.1',
      'v0.3.2-rc1',
      'v0.3.2+build.1',
      'v00.3.2',
      'v0.03.2',
      ' v0.3.2',
      'v0.3.2\n',
      'latest',
      '',
      null,
      undefined,
      123
    ]) {
      assert.equal(parsePlainReleaseTag(bad), null, `expected ${String(bad)} to be rejected`)
    }
  })

  test('compareVersions compares numerically including 0.3.10 vs 0.3.9', () => {
    assert.equal(compareVersions('0.3.10', '0.3.9'), 1)
    assert.equal(compareVersions('0.3.9', '0.3.10'), -1)
    assert.equal(compareVersions('0.3.2', '0.3.1'), 1)
    assert.equal(compareVersions('0.3.1', '0.3.1'), 0)
    assert.equal(compareVersions('0.3.0', '0.3.1'), -1)
    assert.equal(compareVersions('1.0.0', '0.9.9'), 1)
  })

  test('buildUpdateAvailable returns version-built link only when newer', () => {
    const newer = buildUpdateAvailable({ lastCheckAt: 1000, latestVersion: '0.3.10' }, '0.3.9')
    assert.deepEqual(newer, {
      version: '0.3.10',
      tag: 'v0.3.10',
      url: `${UPDATE_CHECK_RELEASE_BASE}0.3.10`
    })
    assert.equal(buildUpdateAvailable({ lastCheckAt: 1000, latestVersion: '0.3.1' }, '0.3.1'), null)
    assert.equal(buildUpdateAvailable({ lastCheckAt: 1000, latestVersion: '0.3.0' }, '0.3.1'), null)
    assert.equal(buildUpdateAvailable({ lastCheckAt: 1000, latestVersion: null }, '0.3.1'), null)
  })

  test('normalizeStoredUpdateCheck keeps only valid lastCheckAt and latestVersion', () => {
    assert.deepEqual(normalizeStoredUpdateCheck({ lastCheckAt: 12345, latestVersion: '0.3.2', extra: 'drop' }), {
      lastCheckAt: 12345,
      latestVersion: '0.3.2'
    })
    assert.deepEqual(normalizeStoredUpdateCheck({ lastCheckAt: -1, latestVersion: 'v0.3.2-beta' }), {
      lastCheckAt: null,
      latestVersion: null
    })
    assert.equal(shouldRunUpdateCheck({ lastCheckAt: null, latestVersion: null }, 1000), true)
    assert.equal(shouldRunUpdateCheck({ lastCheckAt: 1000, latestVersion: '0.3.2' }, 1000 + UPDATE_CHECK_INTERVAL_MS - 1), false)
    assert.equal(shouldRunUpdateCheck({ lastCheckAt: 1000, latestVersion: '0.3.2' }, 1000 + UPDATE_CHECK_INTERVAL_MS), true)
  })

  test('checkLatestRelease sends no auth, ignores poisoned fields, rejects draft/prerelease/malformed/errors/redirects', async () => {
    let seenUrl = ''
    let seenHeaders: Headers | null = null
    let seenRedirect: RequestRedirect | undefined
    const okRes = await checkLatestRelease({
      fetchImpl: async (input, init) => {
        seenUrl = String(input)
        seenHeaders = new Headers(init?.headers)
        seenRedirect = init?.redirect
        return new Response(
          JSON.stringify({
            tag_name: 'v0.3.10',
            draft: false,
            prerelease: false,
            html_url: 'https://evil.example.invalid/phish',
            body: '<script>alert(1)</script>'
          }),
          { status: 200 }
        )
      }
    })
    assert.deepEqual(okRes, { ok: true, latestVersion: '0.3.10' })
    assert.equal(seenUrl, UPDATE_CHECK_URL)
    assert.equal(seenRedirect, 'manual')
    assert.equal(seenHeaders!.get('authorization'), null)
    assert.equal(seenHeaders!.get('user-agent'), 'delivery-desk')

    const badCases: Array<() => Promise<Response>> = [
      async () => new Response(JSON.stringify({ tag_name: 'v0.3.2', draft: true, prerelease: false }), { status: 200 }),
      async () => new Response(JSON.stringify({ tag_name: 'v0.3.2', draft: false, prerelease: true }), { status: 200 }),
      async () => new Response(JSON.stringify({ tag_name: 'v0.3.2-rc.1', draft: false, prerelease: false }), { status: 200 }),
      async () => new Response(JSON.stringify({ tag_name: 'release-2', draft: false, prerelease: false }), { status: 200 }),
      async () => new Response('', { status: 302, headers: { Location: 'https://other.example.invalid/' } }),
      async () => new Response('rate limited', { status: 403 }),
      async () => new Response('rate limited', { status: 429 }),
      async () => new Response('not json', { status: 200 }),
      async () => { throw new Error('offline') }
    ]
    for (const fn of badCases) {
      const r = await checkLatestRelease({ fetchImpl: fn })
      assert.deepEqual(r, { ok: false })
    }

    // Oversized body (> 64 KiB) returns { ok: false } silently.
    const bigRes = await checkLatestRelease({
      fetchImpl: async () => new Response(JSON.stringify({ tag_name: 'v0.3.2', body: 'x'.repeat(70 * 1024) }), { status: 200 })
    })
    assert.deepEqual(bigRes, { ok: false })
  })
})
