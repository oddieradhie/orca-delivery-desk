import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, test } from 'node:test'

// Product text ships in English. These files hold every user-visible string;
// a bare Indonesian word here means a label was missed in the translation.
const root = resolve(import.meta.dirname ?? '.', '..')
const FILES = [
  'orca-plugin.json',
  'package.json',
  'src/panel/index.html',
  'src/panel/app.js',
  'src/worker.ts',
  'src/core/orcaBridge.ts',
  'src/core/correlate.ts',
  'src/core/security.ts',
  'src/core/demo.ts',
  'src/core/store.ts',
  'src/providers/github.ts',
  'src/providers/gitlab.ts',
  'src/providers/jenkins.ts',
  'src/providers/jira.ts',
  'src/providers/kerjan.ts',
  'src/providers/linear.ts',
  'src/providers/http.ts'
]
// Indonesian words that never appear in English product text. Protocol values
// (cocok, tidak_cocok), Kerjan/GitLab status regexes and source data are not scanned.
const INDONESIAN = /\b(tidak|belum|gagal|berhasil|pengiriman|tiket|pilih|salin|kirim|tautan|aktivitas|pengaturan|sintetis|terkirim|semua|diikuti|dibaca|ditutup|digabung|disetujui|dikerjakan|berjalan|selesai|simpan|hapus|tutup|buka|dengan|untuk|yang|dari|atau|sudah|akan|harus|dtk|tanpa|terhubung|pemeriksaan|cuplikan|memuat|jam|menit|mnt|detik|lalu|saja|riwayat|komentar|pembaruan|perlu|sumber|kredensial|pemberitahuan)\b/i

// Drop full-line comments so Indonesian code comments do not fail the scan.
function visibleText(source: string): string {
  return source
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    // Regexes that match Indonesian source content (GitLab review notes, Kerjan status) are not product text.
    .filter((line) => !line.includes('.test('))
    .join('\n')
}

describe('English product text', () => {
  test('user-facing files contain no Indonesian product words', () => {
    const hits: string[] = []
    for (const file of FILES) {
      const text = visibleText(readFileSync(resolve(root, file), 'utf8'))
      text.split('\n').forEach((line, i) => {
        const m = INDONESIAN.exec(line)
        if (m) hits.push(`${file}:${i + 1} "${m[0]}" in: ${line.trim().slice(0, 120)}`)
      })
    }
    assert.deepEqual(hits, [])
  })

  test('the Jira URL placeholder matches the panel and is English', () => {
    const manifest = JSON.parse(readFileSync(resolve(root, 'orca-plugin.json'), 'utf8'))
    const setting = manifest.contributes.settings.find((s: { key: string }) => s.key === 'jiraUrl')
    assert.equal(setting.placeholder, 'https://site-name.example.invalid')
    assert.doesNotMatch(setting.placeholder, /nama|situs/i)
  })

  test('the panel declares English', () => {
    const html = readFileSync(resolve(root, 'src/panel/index.html'), 'utf8')
    assert.ok(html.includes('<html lang="en"'))
  })
})
