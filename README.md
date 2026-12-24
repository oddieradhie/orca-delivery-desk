# Delivery Desk v0.1.0

Plugin Orca (`delivery-desk`, manifest v2) untuk memantau aktivitas tiket **Kerjan (MCP)**, merge request **GitLab** (GitLab.com & self-managed), dan build **Jenkins** (termasuk multibranch job) secara **read-only**, mengkorelasikannya, serta menyiapkan pengiriman **manual** ke Bot atau Agent Orca.

Repositori: https://github.com/oddieradhie/orca-delivery-desk

> **Status:** Rilis awal lokal `v0.1.0`. Plugin ini belum dipublikasikan ke katalog Orca.

## Fitur Utama

- **Inbox & Tiket responsif (320–820 px)** dalam Bahasa Indonesia, dengan pencarian, filter (`Semua`, `Belum dibaca`, `Diikuti`, `Kerjan`, `GitLab`, `Jenkins`), tanda baca/belum dibaca, tombol `Ikuti`, riwayat tiket, status tiap sumber di footer, dan tautan langsung ke sumber eksternal.
- **Notifikasi dalam panel** dengan tombol **Buka** yang langsung menampilkan tiket/aktivitas terkait (serta opsi notifikasi desktop OS, nonaktif secara bawaan).
- **Ikon status bar** menampilkan jumlah aktivitas belum dibaca dengan perubahan warna pada kondisi unread atau gangguan sumber.
- **Mode demo sintetis opsional** berlabel **Demo** yang terpisah penuh dari penyimpanan data nyata (`deliveryDesk.demo.v1` vs `deliveryDesk.live.v1`) agar tidak pernah tercampur.
- **Worker-only polling** tanpa overlap:
  - Interval bawaan **60 detik** (pilihan: **30 detik**, **60 detik**, **3 menit**).
  - Kontrol **Jeda / Lanjutkan** dan **Periksa sekarang** (refresh manual).
  - **Baseline awal** per sumber agar tidak membanjiri pengguna dengan notifikasi lama.
  - **Deduplikasi berbasis ID**, **exponential backoff** (menghormati `Retry-After`), **isolasi error** per sumber, dan persistensi state yang dibatasi ukurannya.
- **Korelasi lintas sumber** melalui *key* tiket, nama repo, dan SHA commit dengan penanganan eksplisit untuk status: `Cocok`, `Tidak cocok`, `Ambigu`, dan `Belum terhubung`.
- **Kirim ke Orca secara manual** (tidak ada auto-send):
  - Langkah pratinjau yang **dapat diedit** sebelum kirim.
  - Mode **Bot**: pilih bot terlebih dahulu, lalu pilih chat aktif milik bot (chat tertutup disembunyikan), `Home Chat` (hanya jika dipilih eksplisit), atau `Chat baru`.
  - Mode **Agent**: pilih agent terpasang dan workspace melalui API/CLI resmi.
  - **Cuplikan log tersamarkan** bersifat *opt-in* (nonaktif secara bawaan).
  - Menyimpan tautan chat/workspace per tiket setelah CLI mengonfirmasi sukses. Bukti ID receipt (`messageId`/`recipients`) ditampilkan terpisah; tautan baru tanpa ID tidak digabung otomatis dan tujuan Home/agent/workspace wajib dipilih eksplisit.
  - **Deteksi kemampuan runtime**: jika `bot chats new` belum tersedia atau worker tidak memiliki identitas pengirim (`ORCA_AGENT_SESSION_ID`/`ORCA_TERMINAL_HANDLE`), plugin **memblokir pengiriman sebelum mencoba CLI** (semua mode chat: chat aktif, Home Chat, maupun chat baru), tidak mereset Home Chat, tidak menebak tujuan, tidak mengaku terkirim, serta menyediakan alasan jelas dan tombol **Salin prompt**. Jalur resmi `orca agent send` sengaja tidak dipakai karena hanya menerima isi pesan lewat argumen posisi/`--text` (argv) sehingga tidak privat.

## Arsitektur & Konfigurasi

Semua integrasi bersifat opsional dan **read-only**. Kredensial **hanya** disimpan melalui Orca `secrets:own` yang dilindungi OS keyring (`secrets.protection() === 'os-keyring'`). Jika OS keyring tidak tersedia, penyimpanan token ditolak dengan peringatan jelas dan tidak disimpan ke file pengaturan atau storage biasa.

### 1. Kerjan (MCP)
- **URL endpoint MCP**: alamat HTTPS Streamable HTTP (contoh: `https://kerjan.example.invalid/mcp`).
- **Scope project (opsional)**: kode atau nama project untuk membatasi `list_tickets`.
- **Token**: Bearer token disimpan di Orca secrets (`kerjan.token`).
- Tool yang dipanggil secara read-only: `list_tickets` dan `get_ticket` (membaca komentar dan riwayat status).

### 2. GitLab (GitLab.com & self-managed)
- **URL dasar GitLab**: `https://gitlab.com` atau alamat HTTPS self-managed Anda.
- **Scope project**: satu atau beberapa path/ID project dipisahkan koma (contoh: `grup/proyek-api, grup/aplikasi-web`).
- **Token**: Personal/Project Access Token dengan scope read-only (`read_api`) di Orca secrets (`gitlab.token`).
- Endpoint REST v4 yang dipanggil: `GET /merge_requests`, `GET /approvals` (best-effort), dan `GET /notes`.

### 3. Jenkins (Remote API & multibranch)
- **URL dasar Jenkins**: alamat HTTPS server Jenkins Anda.
- **Scope job / folder**: path job atau folder multibranch dipisahkan koma (contoh: `tim/layanan-api`).
- **Username (opsional)**: untuk autentikasi Basic bersama API token (tanpa username digunakan Bearer).
- **Token**: API token read-only di Orca secrets (`jenkins.token`).
- Opsi **Ambil ekor log build gagal (tersamarkan)** nonaktif secara bawaan; saat diaktifkan hanya membaca maksimum 64 KiB dan menyamarkan kredensial sebelum ditampilkan.

### Opsi Aman
- URL layanan wajib `https://` (HTTP hanya diizinkan untuk `localhost`, `127.0.0.1`, atau `[::1]` apabila opsi **Izinkan HTTP lokal** diaktifkan).
- Redirect HTTP (`3xx`) dan permintaan lintas origin diblokir agar header autentikasi tidak bocor.
- Semua komunikasi CLI ke Orca memakai `execFile` tanpa shell (`shell: false`) dengan argumen terpisah dan isi pesan melalui `stdin` (`--body-file -`). Tidak ada RPC privat.

## Kapabilitas Manifest

Plugin memakai profil `trusted-worker` (`pluginApi: 1`, `engines.orca: ">=1.4.291"`) dengan hak minimum:
- `storage:own` — state minimal terpisah (`live` dan `demo`), tautan tiket, status baca, dan ID deduplikasi.
- `secrets:own` — token provider terenkripsi via OS keyring.
- `settings:own` — pengaturan non-rahasia (interval, URL, scope, mode demo).
- `workspace:read` — membaca daftar workspace saat pengguna memilih mode Agent.
- `agent:launch` — meluncurkan agent di workspace pilihan pengguna saat dikirim manual.
- `notifications:show` — notifikasi desktop opsional.

## Keterbatasan Diketahui (v0.1.0)

- Pada **Orca 1.4.316**, subperintah `orca bot chats new` belum tersedia. Pada worker plugin standar tanpa identitas pengirim (`ORCA_AGENT_SESSION_ID`/`ORCA_TERMINAL_HANDLE`), `orca orchestration send` ditolak dengan `no_active_sender_terminal` untuk **semua** mode (chat aktif, Home Chat, chat baru); plugin mendeteksi ini sebelum menjalankan CLI dan menyediakan tombol **Salin prompt**. `orca agent send` resmi juga dievaluasi, tetapi tidak diterapkan karena CLI-nya hanya menerima isi pesan sebagai argumen posisi/`--text` (bocor di argv/log) dan tanpa verifikasi tujuan bot/host/chat yang memadai untuk kebutuhan ini.
- API Host Orca belum menyediakan metode publik untuk membuka panel plugin tertentu saat ikon status bar ditekan, sehingga ikon status bar menjalankan `delivery-desk.refresh` untuk memeriksa ulang sumber dan memperbarui hitungan unread.
- Panel menggunakan `ui: "html"` sehingga `orca plugin check` memvalidasi manifest dan struktur tanpa merender DOM HTML di dalam runner Node. Pengujian visual dilakukan melalui Chromium headless pada lebar 320–820 px.
- Pada host Orca remote/headless tanpa paket `resources/plugins/declarative`, perintah `orca plugin types` dan `orca plugin test` tidak menemukan file runtime bawaan; pengujian unit dan integrasi tetap dapat dijalankan mandiri dengan `npm test` (Node.js ≥ 22.6).

## Pengembangan & Pengujian

Tidak ada dependensi runtime npm dan tidak memerlukan langkah *build*. `devDependencies` (`typescript`, `@types/node`) hanya dipakai untuk `npm run typecheck` terhadap tipings resmi Orca di `.orca/types`.

```bash
# Menjalankan seluruh suite pengujian sintetis (tanpa jaringan eksternal)
# Uji interaksi panel memakai chrome-headless-shell Playwright/Chromium lokal bila tersedia;
# set CHROME_HEADLESS_SHELL bila lokasinya berbeda.
npm test

# Validasi manifest dan struktur plugin dengan CLI Orca
orca plugin validate . --json
orca plugin inspect . --json
orca plugin check . --json

# Pada desktop Orca yang memiliki resources/plugins/declarative:
orca plugin types . --json
npm install
npm run typecheck
orca plugin test . --json
```

Struktur utama:
- `orca-plugin.json` — manifest v2 (`id: "delivery-desk"`, `version: "0.1.0"`).
- `src/protocol.ts` — kontrak data, konstanta versi, dan tipe request/event.
- `src/worker.ts` — entry worker, handler panel, timer polling, dan pembaruan status bar.
- `src/core/` — keamanan & redaksi, korelasi, polling coordinator, store terpisah, dataset demo sintetis, dan bridge Orca.
- `src/providers/` — helper HTTP aman serta klien read-only Kerjan MCP, GitLab, dan Jenkins.
- `src/panel/` — antarmuka HTML/CSS/JS responsif 320–820 px.
- `tests/` — pengujian fixture sintetis untuk keamanan, korelasi, provider, polling, bridge Orca, worker, dan konsistensi UI/manifest.

## Lisensi

[MIT](./LICENSE)
