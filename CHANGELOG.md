# Changelog

Semua perubahan penting pada **Delivery Desk** dicatat di berkas ini.
Format mengacu pada [Keep a Changelog](https://keepachangelog.com/id-ID/1.1.0/) dan [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-24

### Ditambahkan
- Tracker **Jira Cloud** (opsional, read-only): pencarian JQL per proyek dengan paginasi token terbatas, autentikasi Basic email dan API token, komentar dalam format ADF diubah menjadi teks, dan maksimal 10 proyek.
- Tracker **Linear** (opsional, read-only): GraphQL dengan paginasi kursor terbatas, autentikasi API key, dan maksimal 5 tim.
- Tracker **GitHub Issues** (opsional, read-only): issue per repo dengan `owner/repo`, pull request diabaikan, dan maksimal 5 repo.
- Kunci tiket bernamespace (`JIRA:`, `LINEAR:`, `GH:`) agar tidak bertabrakan dengan kunci Kerjan. Kunci native yang disebut di teks dikorelasikan ke tiket tracker; jika dua tracker memakai kunci yang sama, hasilnya **Ambigu**.
- Filter Inbox `Jira`, `Linear`, dan `GitHub Issues`, serta bagian pengaturan dan kredensial untuk ketiga tracker di panel.
- Penanganan rate limit GitHub (`x-ratelimit-reset`) dan Linear (`RATELIMITED`) dengan jeda polling.
- Data demo sintetis mencakup contoh ketiga tracker.
- Pengujian fixture dan korelasi untuk tracker baru (`tests/trackers.test.ts`).
- README dalam Bahasa Indonesia dengan bagian prasyarat, hak akses minimum, contoh konfigurasi sintetis, dan batas dukungan untuk keempat tracker.

### Diubah
- Tipe penyedia, nama, kunci rahasia, dan pengaturan diperluas dari tiga menjadi enam sumber. Pengaturan lama tidak berubah nilainya.
- Versi plugin, panel, dan status bar naik ke **0.2.0**.

### Batas
- Hanya Jira Cloud (`*.atlassian.net`), Linear cloud, dan github.com. Jira Data Center/Server dan GitHub Enterprise Server belum didukung.
- Hanya polling, tanpa webhook. Tidak ada perubahan status atau komentar ke sumber.
- Hanya tiket yang berubah dalam 7 hari terakhir yang diambil. Nilai scope yang melebihi batas dipotong.

## [0.1.0] - 2026-12-24

### Ditambahkan
- Manifest plugin Orca v2 (`id: delivery-desk`, `name: Delivery Desk`, `version: 0.1.0`, `execution: trusted-worker`, `engines.orca: >=1.4.291`).
- Antarmuka panel HTML responsif **320–820 px** dalam Bahasa Indonesia (`Inbox`, `Tiket`, pencarian, filter, baca/belum dibaca, `Ikuti`, riwayat tiket, status sumber, notifikasi dalam panel dengan tombol buka & tautan sumber, dukungan tema gelap/terang, serta aksesibilitas keyboard).
- Ikon status bar dengan hitungan aktivitas belum dibaca dan indikator warna status.
- Dataset demo sintetis opsional berlabel **Demo** yang terisolasi penuh dari data nyata.
- Engine polling worker-only: interval default 60 detik (opsi 30/60/180 detik), jeda/lanjutkan, refresh manual, baseline awal, deduplikasi ID, pencegah overlap (single-flight), exponential backoff (`Retry-After`), isolasi error per sumber, dan persistensi terbatas.
- Klien integrasi read-only opsional:
  - **Kerjan MCP**: Streamable HTTP JSON-RPC (`list_tickets`, `get_ticket` untuk komentar dan riwayat status, mendukung JSON & SSE).
  - **GitLab**: GitLab.com dan self-managed REST v4 (merge request, approvals best-effort, notes).
  - **Jenkins**: Remote API termasuk multibranch/folder job dan ekor log gagal tersamarkan (opt-in).
- Mesin korelasi berdasarkan key tiket, repo, dan SHA dengan status eksplisit `Cocok`, `Tidak cocok`, `Ambigu`, dan `Belum terhubung`.
- Alur **Kirim ke Orca** manual dengan pratinjau yang dapat diedit, pemilihan bot lalu chat aktif/baru, pemilihan agent & workspace, penyimpanan tautan per tiket setelah sukses, log tersamarkan opt-in (default nonaktif), argumen `execFile` tanpa shell, serta deteksi kapabilitas runtime (`1.4.316`) dengan fallback **Salin prompt** tanpa mereset Home Chat.
- Penyimpanan kredensial hanya melalui Orca `secrets:own` dengan pemeriksaan `secrets.protection()`.
- Redaksi secret, validasi URL HTTPS/origin, pemblokiran redirect lintas origin, serta pengujian sintetis (`npm test`).
- Dokumentasi konfigurasi dan penggunaan dalam `README.md`.

### Diperbaiki (review)
- Resolusi CLI Orca aman di Linux (`ORCA_CLI_COMMAND` diutamakan, `orca-ide` sebelum fallback, menolak GNOME Orca) dan cache hasil probe agar panel di bawah batas 30 detik.
- Batas byte UTF-8 storage/panel post 256 KiB (termasuk overhead), hasil panel 1 MiB/10k objek, sinyal perubahan ringan, persistensi restart, serta pengujian data besar.
- Streaming HTTP terbatas dan ring buffer 64 KiB ekor log Jenkins (dengan/tanpa `Content-Length`) dengan redaksi sebelum dipakai.
- Pencegahan double-click/duplikasi kirim, penghormatan abort/deadline, hasil timeout tidak pasti tanpa retry otomatis.
- Korelasi key tiket case-insensitive, path repo bernamespace, tanpa menebak korelasi ambigu.
- Handshake MCP Kerjan (`initialize`, `notifications/initialized`, session/versi, SSE multiline) dan `get_ticket` hanya key.
- Receipt CLI nyata (`messageId`/`recipients`), pemisahan sukses vs bukti ID, tautan baru tanpa ID tidak digabung.
- Pilihan Home, agent, dan workspace eksplisit (host/path/branch di dropdown & pratinjau), abaikan respons chat usang, demo hanya tujuan sintetis, dan kelanjutan urutan event demo setelah restart.
- Tes regresi tambahan termasuk interaksi panel di mock Chromium headless.

### Diperbaiki (review ulang)
- Worker tanpa identitas pengirim (`ORCA_AGENT_SESSION_ID`/`ORCA_TERMINAL_HANDLE`) memblokir semua mode bot `orchestration send` sebelum CLI (`no_active_sender_terminal`), UI/README menjelaskan alasan dan Salin prompt; jalur `orca agent send` dievaluasi tetapi tidak dipakai karena isi pesan lewat argv (tidak privat).
- `parseSendReceipt` membedakan `messageId` sebagai bukti penerimaan dari `targetConfirmed` yang hanya aktif bila ID/alamat receipt cocok dengan tujuan; UI/link menampilkan status tujuan belum terkonfirmasi dan tes mismatch.
- Pratinjau/kirim menyimpan snapshot `eventId`, `ticketKey`, subjek, sumber event/tiket, dan mode sehingga polling yang menyisipkan event baru tidak mengubah draft yang sedang dikirim.
- Typecheck resmi Orca (`Tone` tidak diekspor, `findLastIndex` ES2022, tipe Node, `devDependencies`, variance `mockWorker`, konfigurasi `tsconfig`).
