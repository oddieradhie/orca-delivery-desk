import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  compareRepos,
  correlateData,
  extractTicketKeys,
  normalizeRepoName,
  normalizeRepoPath,
  repoMatches,
  shaMatches
} from '../src/core/correlate'

describe('correlation engine', () => {
  test('extracts ticket keys while skipping technical prefixes', () => {
    const keys = extractTicketKeys('Fix DEMO-101 HTTP-200 UTF-8 SHA-256 and APP-42')
    assert.deepEqual(keys, ['DEMO-101', 'APP-42'])
  })

  test('normalizes repository names and matches commit SHAs', () => {
    assert.equal(normalizeRepoName('https://gitlab.example.invalid/team/layanan-laporan.git'), 'layanan-laporan')
    assert.equal(normalizeRepoName('git@gitlab.example.invalid:team/layanan-laporan.git'), 'layanan-laporan')
    assert.equal(shaMatches('a1b2c3d4e5f6', 'a1b2c3d'), true)
    assert.equal(shaMatches('a1b2c3d4', 'f0e1d2c3'), false)
    assert.equal(shaMatches('a1b2c3', 'a1b2c3'), false) // shorter than 7 chars
  })

  test('matches ticket across Kerjan, GitLab, and Jenkins by key, repo, and SHA', () => {
    const res = correlateData({
      rawTickets: [
        { key: 'DEMO-101', title: 'Ekspor CSV', state: 'In progress', tone: 'blue', repo: 'layanan-laporan', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'k1', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment',
          title: 'Komentar', author: 'Sarah', subtitle: 's', body: 'cek', repo: 'layanan-laporan', timestamp: 100
        },
        {
          id: 'g1', provider: 'gitlab', ticketKey: null, kind: 'mr',
          title: 'DEMO-101 Ekspor CSV', author: 'Ben', subtitle: 'tim/layanan-laporan -> main',
          body: 'MR', repo: 'tim/layanan-laporan', branch: 'main', sha: 'a1b2c3d4e5f6',
          mrIid: 42, stateLabel: 'Approved', stateTone: 'green', timestamp: 200
        },
        {
          id: 'j1', provider: 'jenkins', ticketKey: null, kind: 'build',
          title: 'Build #10 berhasil', author: 'ci', subtitle: 'layanan-laporan',
          body: 'build ok', repo: 'layanan-laporan', branch: 'main', sha: 'a1b2c3d4e5f6',
          buildNumber: 10, stateLabel: 'Succeeded', stateTone: 'green', timestamp: 300
        }
      ],
      followedKeys: new Set(['DEMO-101']),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })

    const ticket = res.tickets.find((t) => t.key === 'DEMO-101')
    assert.ok(ticket)
    assert.equal(ticket.follow, true)
    assert.equal(ticket.correlation.status, 'cocok')
    assert.equal(ticket.mr?.iid, 42)
    assert.equal(ticket.build?.number, 10)
    assert.equal(res.events.find((e) => e.id === 'j1')?.ticketKey, 'DEMO-101')
    assert.ok(res.events.find((e) => e.id === 'j1')?.correlation.matchedBy?.includes('sha'))
  })

  test('flags tidak_cocok when SHA or repo conflicts', () => {
    const res = correlateData({
      rawTickets: [
        { key: 'DEMO-102', title: 'Filter tanggal', state: 'In review', tone: 'amber', repo: 'aplikasi-web', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'g2', provider: 'gitlab', ticketKey: 'DEMO-102', kind: 'mr',
          title: 'DEMO-102 Filter tanggal', author: 'Ben', subtitle: 'aplikasi-web',
          body: 'MR', repo: 'aplikasi-web', sha: '1111111aaaa', mrIid: 57, stateLabel: 'Changes requested', stateTone: 'amber', timestamp: 200
        },
        {
          id: 'j2', provider: 'jenkins', ticketKey: 'DEMO-102', kind: 'build',
          title: 'Build #99', author: 'ci', subtitle: 'layanan-lain',
          body: 'build', repo: 'layanan-lain', sha: '9999999bbbb', buildNumber: 99, stateLabel: 'Succeeded', stateTone: 'green', timestamp: 300
        }
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set(['gitlab', 'jenkins'])
    })

    const buildEv = res.events.find((e) => e.id === 'j2')
    assert.equal(buildEv?.correlation.status, 'tidak_cocok')
    assert.match(buildEv?.correlation.reason ?? '', /repo/i)
    assert.ok(buildEv?.correlation.reason.includes('SHA'))
    assert.equal(res.tickets.find((t) => t.key === 'DEMO-102')?.correlation.status, 'tidak_cocok')
  })

  test('marks ambiguous and unlinked events explicitly without guessing', () => {
    const res = correlateData({
      rawTickets: [
        { key: 'DEMO-101', title: 'Satu', state: 'Open', tone: 'blue', repo: 'repo-a', updatedAt: 100 },
        { key: 'DEMO-102', title: 'Dua', state: 'Open', tone: 'blue', repo: 'repo-b', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'amb1', provider: 'gitlab', ticketKey: null, kind: 'mr',
          title: 'DEMO-101 and DEMO-102 refactor', author: 'Dana', subtitle: 'repo-a',
          body: 'campuran', repo: 'repo-a', timestamp: 200
        },
        {
          id: 'unl1', provider: 'jenkins', ticketKey: null, kind: 'build',
          title: 'Build #5', author: 'ci', subtitle: 'repo-x',
          body: 'maintenance', repo: 'repo-x', sha: 'deadbeef1234', buildNumber: 5, timestamp: 150
        }
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })

    const amb = res.events.find((e) => e.id === 'amb1')
    assert.equal(amb?.ticketKey, null)
    assert.equal(amb?.correlation.status, 'ambigu')
    assert.deepEqual(amb?.correlation.candidateTicketKeys, ['DEMO-101', 'DEMO-102'])

    const unl = res.events.find((e) => e.id === 'unl1')
    assert.equal(unl?.ticketKey, null)
    assert.equal(unl?.correlation.status, 'belum_terhubung')
  })

  test('normalizes ticket keys case-insensitively to UPPERCASE across tickets and events', () => {
    assert.deepEqual(extractTicketKeys('perbaiki demo-101 dan App-42'), ['DEMO-101', 'APP-42'])
    const res = correlateData({
      rawTickets: [
        { key: 'demo-101', title: 'Ekspor', state: 'Open', tone: 'blue', repo: 'team-a/api', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'lower', provider: 'kerjan', ticketKey: 'demo-101', kind: 'comment',
          title: 'Komentar', author: 'Sarah', subtitle: 's', body: 'cek', repo: 'team-a/api', timestamp: 120
        },
        {
          id: 'gl', provider: 'gitlab', ticketKey: null, kind: 'mr',
          title: 'demo-101 MR', author: 'Ben', subtitle: 'team-a/api', body: 'MR',
          repo: 'team-a/api', sha: 'a1b2c3d4e5f6', mrIid: 9, timestamp: 130
        }
      ],
      followedKeys: new Set(['DEMO-101']),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })
    const ticket = res.tickets.find((t) => t.key === 'DEMO-101')
    assert.ok(ticket)
    assert.equal(ticket.follow, true)
    assert.equal(res.events.find((e) => e.id === 'lower')?.ticketKey, 'DEMO-101')
    assert.equal(res.events.find((e) => e.id === 'gl')?.ticketKey, 'DEMO-101')
    assert.equal(res.events.find((e) => e.id === 'gl')?.correlation.status, 'cocok')
  })

  test('distinguishes namespaced repo paths and refuses to guess ambiguous bare repo names', () => {
    assert.equal(normalizeRepoPath('https://gitlab.example.invalid/team-a/api.git?foo=1'), 'team-a/api')
    assert.equal(normalizeRepoName('git@gitlab.example.invalid:team-a/api.git'), 'api')
    assert.equal(compareRepos('team-a/api', 'team-b/api'), 'mismatch')
    assert.equal(repoMatches('team-a/api', 'team-b/api'), false)
    assert.equal(compareRepos('api', 'team-a/api', new Set(['team-a/api'])), 'match')
    assert.equal(compareRepos('api', 'team-a/api', new Set(['team-a/api', 'team-b/api'])), 'ambiguous')

    const res = correlateData({
      rawTickets: [
        { key: 'DEMO-201', title: 'Bare repo', state: 'Open', tone: 'blue', repo: 'api', updatedAt: 100 },
        { key: 'DEMO-202', title: 'Team A', state: 'Open', tone: 'blue', repo: 'team-a/api', updatedAt: 100 },
        { key: 'DEMO-203', title: 'Team B', state: 'Open', tone: 'blue', repo: 'team-b/api', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'ns-mismatch', provider: 'gitlab', ticketKey: 'DEMO-202', kind: 'mr',
          title: 'MR beda namespace', author: 'Ben', subtitle: 'team-b/api', body: 'MR',
          repo: 'team-b/api', sha: '1111111aaaa', mrIid: 22, timestamp: 200
        },
        {
          id: 'ambiguous-repo', provider: 'gitlab', ticketKey: 'DEMO-201', kind: 'mr',
          title: 'MR ambigu', author: 'Ben', subtitle: 'team-a/api', body: 'MR',
          repo: 'team-a/api', sha: '2222222bbbb', mrIid: 23, timestamp: 210
        },
        {
          id: 'sha-mismatch', provider: 'jenkins', ticketKey: null, kind: 'build',
          title: 'Build #4', author: 'ci', subtitle: 'team-b/api', body: 'build',
          repo: 'team-b/api', sha: '3333333cccc', buildNumber: 4, timestamp: 220
        }
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })

    const mismatch = res.events.find((e) => e.id === 'ns-mismatch')
    assert.equal(mismatch?.correlation.status, 'tidak_cocok')
    assert.ok(mismatch?.correlation.reason.includes('team-a/api'))
    assert.ok(mismatch?.correlation.reason.includes('team-b/api'))
    assert.equal(res.tickets.find((t) => t.key === 'DEMO-202')?.correlation.status, 'tidak_cocok')

    const ambiguous = res.events.find((e) => e.id === 'ambiguous-repo')
    assert.equal(ambiguous?.correlation.status, 'ambigu')
    assert.ok(ambiguous?.correlation.reason.includes('ambigu'))
    assert.equal(res.tickets.find((t) => t.key === 'DEMO-201')?.correlation.status, 'ambigu')

    const shaMismatch = res.events.find((e) => e.id === 'sha-mismatch')
    assert.equal(shaMismatch?.correlation.status, 'belum_terhubung')
  })

  test('does not guess repo correlation on SHA-only matching when namespaces conflict', () => {
    const res = correlateData({
      rawTickets: [
        { key: 'DEMO-301', title: 'Team A', state: 'Open', tone: 'blue', repo: 'team-a/api', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'mr', provider: 'gitlab', ticketKey: 'DEMO-301', kind: 'mr',
          title: 'DEMO-301 MR', author: 'Ben', subtitle: 'team-a/api', body: 'MR',
          repo: 'team-a/api', sha: 'abcdef123456', mrIid: 30, timestamp: 200
        },
        {
          id: 'build', provider: 'jenkins', ticketKey: null, kind: 'build',
          title: 'Build #30', author: 'ci', subtitle: 'team-b/api', body: 'build',
          repo: 'team-b/api', sha: 'abcdef123456', buildNumber: 30, timestamp: 210
        }
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set()
    })
    const build = res.events.find((e) => e.id === 'build')
    assert.equal(build?.correlation.status, 'tidak_cocok')
    assert.ok(build?.correlation.reason.includes('team-b/api'))
  })
})
