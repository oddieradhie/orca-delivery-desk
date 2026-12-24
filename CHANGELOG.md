# Changelog

Semua perubahan penting pada **Delivery Desk** dicatat di berkas ini.
Format mengacu pada [Keep a Changelog](https://keepachangelog.com/id-ID/1.1.0/) dan [Semantic Versioning](https://semver.org/).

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
