import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { correlateData, extractTicketKeys, normalizeRepoName, shaMatches } from '../src/core/correlate'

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
        { key: 'DEMO-101', title: 'Ekspor CSV', state: 'Dikerjakan', tone: 'blue', repo: 'layanan-laporan', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'k1', provider: 'kerjan', ticketKey: 'DEMO-101', kind: 'comment',
          title: 'Komentar', author: 'Sari', subtitle: 's', body: 'cek', repo: 'layanan-laporan', timestamp: 100
        },
        {
          id: 'g1', provider: 'gitlab', ticketKey: null, kind: 'mr',
          title: 'DEMO-101 Ekspor CSV', author: 'Budi', subtitle: 'tim/layanan-laporan -> main',
          body: 'MR', repo: 'tim/layanan-laporan', branch: 'main', sha: 'a1b2c3d4e5f6',
          mrIid: 42, stateLabel: 'Disetujui', stateTone: 'green', timestamp: 200
        },
        {
          id: 'j1', provider: 'jenkins', ticketKey: null, kind: 'build',
          title: 'Build #10 berhasil', author: 'ci', subtitle: 'layanan-laporan',
          body: 'build ok', repo: 'layanan-laporan', branch: 'main', sha: 'a1b2c3d4e5f6',
          buildNumber: 10, stateLabel: 'Berhasil', stateTone: 'green', timestamp: 300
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
        { key: 'DEMO-102', title: 'Filter tanggal', state: 'Dalam review', tone: 'amber', repo: 'aplikasi-web', updatedAt: 100 }
      ],
      rawEvents: [
        {
          id: 'g2', provider: 'gitlab', ticketKey: 'DEMO-102', kind: 'mr',
          title: 'DEMO-102 Filter tanggal', author: 'Budi', subtitle: 'aplikasi-web',
          body: 'MR', repo: 'aplikasi-web', sha: '1111111aaaa', mrIid: 57, stateLabel: 'Perlu revisi', stateTone: 'amber', timestamp: 200
        },
        {
          id: 'j2', provider: 'jenkins', ticketKey: 'DEMO-102', kind: 'build',
          title: 'Build #99', author: 'ci', subtitle: 'layanan-lain',
          body: 'build', repo: 'layanan-lain', sha: '9999999bbbb', buildNumber: 99, stateLabel: 'Berhasil', stateTone: 'green', timestamp: 300
        }
      ],
      followedKeys: new Set(),
      existingUnreadById: new Map(),
      baselineDone: new Set(['gitlab', 'jenkins'])
    })

    const buildEv = res.events.find((e) => e.id === 'j2')
    assert.equal(buildEv?.correlation.status, 'tidak_cocok')
    assert.ok(buildEv?.correlation.reason.includes('Repo'))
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
          title: 'DEMO-101 and DEMO-102 refactor', author: 'Dewi', subtitle: 'repo-a',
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
})
