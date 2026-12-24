# Delivery Desk v0.2.0

Plugin Orca untuk memantau aktivitas dari **Jira Cloud**, **Linear**, **GitHub Issues**, **Kerjan (MCP)**, **GitLab** (GitLab.com dan self-managed), dan **Jenkins** (termasuk multibranch job) dalam satu Inbox. Semua sumber dibaca **secara read-only**. Plugin mengkorelasikan aktivitas antar-sumber, lalu menyiapkan pengiriman **manual** ke Bot atau Agent Orca. Tidak ada pengiriman otomatis.

- Repositori: https://github.com/oddieradhie/orca-delivery-desk
- Versi: **0.2.0** (`orca-plugin.json`, `CHANGELOG.md`)
- Lisensi: [MIT](./LICENSE)
- Status: rilis awal. Belum dipublikasikan ke katalog Orca.

![Panel Delivery Desk dalam mode Demo dengan data sintetis](docs/screenshots/demo-panel-412.png)

*Tangkapan di atas dirender dengan Chromium headless (chrome-headless-shell) pada lebar 412 px memakai data sintetis mode Demo. Ini bukan tangkapan Orca Desktop.*

## Persyaratan

- **Orca Desktop 1.4.291** atau lebih baru (`engines.orca` di manifest). Pemeriksaan kemampuan kirim di panel diuji terhadap **Orca 1.4.316**.
- **OS keyring** aktif (Keychain di macOS, Secret Service/GNOME Keyring di Linux, atau Credential Manager di Windows). Token hanya disimpan jika keyring tersedia.
- Akses jaringan HTTPS ke layanan yang ingin dipantau.
- Untuk pengembangan dan tes: Node.js 22.6 atau lebih baru. Tes panel memakai `chrome-headless-shell` jika tersedia.

## Instalasi

### Lewat Orca Desktop

1. Buka bagian **Plugin** di Orca Desktop.
2. Pilih instal dari sumber GitHub, lalu isi `oddieradhie/orca-delivery-desk`. Nama menu dapat berbeda antarversi Orca.
3. Tinjau daftar izin dan fingerprint yang ditampilkan (lihat bagian di bawah), lalu setujui jika sesuai.

### Lewat CLI

```bash
orca plugin install oddieradhie/orca-delivery-desk
```

Tanpa tag versi, Orca memasang branch default pada commit tepat yang diambil. Orca tidak menjalankan instalasi tanpa persetujuan jika plugin meminta akses menjalankan kode. Dalam kasus itu perintah gagal dengan `approval_required` dan menampilkan fingerprint, lalu Anda mengulang perintah dengan `--approve <fingerprint>` hanya setelah meninjau izinnya.

Cek hasilnya:

```bash
orca plugin list --json
```

ID instalasi yang tampil di Orca menjadi acuan. Bila Orca menampilkan ID berbeda dari `oddieradhie.delivery-desk`, gunakan ID yang tampil.

## Sumber Tiket: Empat Tracker Baru dan Tiga yang Sudah Ada

Semua sumber bersifat **opsional**, dimatikan secara default, dan hanya dibaca (polling). Tidak ada webhook, tidak ada pengiriman pesan uji, dan plugin tidak mengubah status atau menulis komentar di sumber mana pun.

| Sumber | Status | Yang dibaca | Batas per siklus |
|---|---|---|---|
| **Jira Cloud** | Baru di v0.2.0 | Issue per proyek, status, komentar | 10 proyek, 25 issue per halaman, 2 halaman |
| **Linear** | Baru di v0.2.0 | Issue per tim, status, komentar | 5 tim, 25 issue per halaman, 2 halaman |
| **GitHub Issues** | Baru di v0.2.0 | Issue per repo, komentar | 5 repo, 30 item per halaman, 2 halaman untuk issue dan 2 halaman untuk komentar |
| Kerjan (MCP) | Sudah ada | `list_tickets`, `get_ticket` | sesuai bagian Kerjan |
| GitLab | Sudah ada | Merge request, notes | sesuai bagian GitLab |
| Jenkins | Sudah ada | Build dan multibranch | sesuai bagian Jenkins |

Ketentuan umum untuk ketiga tracker baru:
- Hanya issue yang berubah dalam **7 hari terakhir** yang diambil. Issue lama tidak ikut.
- Nilai scope yang melebihi batas **dipotong**, bukan ditolak. Pastikan daftar yang Anda isi sudah sesuai batas.
- ID tiket dinamai dengan prefiks sumber agar tidak bertabrakan: `JIRA:SYN-7`, `LINEAR:ENG-42`, `GH:contoh/layanan-sintetis#18`. Kunci seperti `ABC-12` tanpa prefiks tetap milik Kerjan.
- Jika kunci `ABC-12` ada di dua tracker sekaligus, korelasi ditandai **Ambigu** dan tidak ditebak.
- Pull request GitHub **tidak** diimpor sebagai tiket, termasuk komentarnya.

### Jira Cloud

**Prasyarat**
- Situs Jira Cloud (`https://<nama-situs>.atlassian.net`). **Jira Data Center dan Server belum didukung.**
- Akun pembaca dengan email, dan API token dari pengaturan akun Atlassian.

**Hak akses minimum**
- Izin **Browse projects** pada proyek yang Anda tentukan saja.
- Jika memakai scoped API token, berikan scope baca `read:jira-work`.

**Contoh konfigurasi (sintetis)**

| Pengaturan | Nilai contoh |
|---|---|
| Aktifkan Jira Cloud | aktif |
| URL Jira Cloud | `https://nama-situs.example.invalid` (ganti dengan `*.atlassian.net` Anda) |
| Email akun pembaca | `pembaca@example.invalid` |
| Scope proyek | `SYN, LAY` |
| Token | simpan di Orca secrets, bukan di pengaturan |

**Batas dukungan**: hanya Jira Cloud; tidak membaca lampiran, worklog, atau sprint; komentar diambil 5 terbaru per issue.

### Linear

**Prasyarat**
- Workspace Linear dan **API key pribadi** (dibuat di pengaturan akun Linear).

**Hak akses minimum**
- Gunakan API key dengan akses **Read**. Akses data dibatasi per tim: key hanya melihat tim yang diizinkan untuk pengguna pemiliknya, jadi pastikan pemilik key hanya anggota tim yang tercantum di scope.
- **Membatasi ke tim yang dipilih**: buat akun layanan khusus yang hanya menjadi anggota tim yang ada di scope, lalu pakai API key dari akun itu. Data tim lain tidak ikut terbaca karena akses key mengikuti akses akunnya. Akun layanan bersifat opsional, tetapi disarankan agar akses tetap sempit dan terpisah dari akun pribadi.
- Acuan dokumentasi Linear: https://linear.app/docs/api-and-webhooks

**Contoh konfigurasi (sintetis)**

| Pengaturan | Nilai contoh |
|---|---|
| Aktifkan Linear | aktif |
| Scope tim | `ENG, PRD` (kunci tim, maks. 5) |
| API key | simpan di Orca secrets, bukan di pengaturan |

**Batas dukungan**: hanya Linear cloud (`api.linear.app`); 5 komentar terbaru per issue; tidak ada URL yang dapat diubah; saat Linear membalas rate limit, polling ditunda sesuai `Retry-After` (cadangan 60 detik); pesan kesalahan dipotong 180 karakter.

### GitHub Issues

**Prasyarat**
- Repo GitHub yang dipantau dan **fine-grained personal access token**.

**Hak akses minimum**
- Token fine-grained dengan akses hanya ke **repo yang dipilih**.
- Izin **Issues: Read-only** (metadata baca ikut otomatis).
- Tidak perlu izin tulis, tidak perlu izin Contents atau Pull requests.

**Contoh konfigurasi (sintetis)**

| Pengaturan | Nilai contoh |
|---|---|
| Aktifkan GitHub Issues | aktif |
| Scope repo | `contoh/layanan-sintetis` (format `owner/repo`, maks. 5, dipisah koma) |
| Token | simpan di Orca secrets, bukan di pengaturan |

**Batas dukungan**: hanya github.com; GitHub Enterprise Server belum didukung; repo harus `owner/repo` yang valid (entri lain menggagalkan seluruh scope sebelum permintaan dikirim); pull request dan komentarnya diabaikan; komentar hanya diambil untuk issue yang muncul di 2 halaman issue pada siklus itu; rate limit dibaca dari `x-ratelimit-reset` saat kuota habis.

## Meninjau Izin dan Fingerprint

Plugin ini berjalan sebagai **trusted-worker**: kodenya dijalankan sebagai proses Node.js terpisah di komputer Anda dengan hak akun pengguna Anda. Izin yang diminta:

| Izin | Untuk apa |
|---|---|
| `storage:own` | Menyimpan state di folder plugin: tautan tiket, status baca, ID deduplikasi. |
| `secrets:own` | Menyimpan token Jira, Linear, GitHub, Kerjan, GitLab, dan Jenkins di keyring lewat Orca. |
| `settings:own` | Membaca dan mengubah pengaturan plugin (interval, URL, scope, mode demo). |
| `workspace:read` | Membaca daftar workspace (nama, branch, path, status agent) saat mengirim dalam mode Agent. |
| `agent:launch` | Meluncurkan agent di workspace yang Anda pilih **saat Anda mengirim secara manual**. Lihat bagian "Izin agent:launch". |
| `notifications:show` | Menampilkan notifikasi desktop, hanya jika opsi terkait diaktifkan. |

**Fingerprint** adalah sidik jari persetujuan yang dibuat Orca. Fingerprint terikat pada plugin, versi, berkas, dan izin tertentu. Jika versi atau izin berubah, Orca meminta persetujuan baru. Setujui hanya jika daftar izin sama dengan tabel di atas.

## Membuka Panel

Setelah terpasang, buka panel **Delivery Desk** dari sidebar kanan Orca. Plugin ini memakai ID `oddieradhie.delivery-desk` (sesuai permintaan instalasi). Jika ID yang tampil di Orca berbeda, gunakan ID tersebut.

Ikon status bar menampilkan jumlah aktivitas belum dibaca. Klik ikon untuk memeriksa ulang sumber.

## Mode Demo

Aktifkan **Mode demo sintetis** di pengaturan plugin untuk melihat panel dengan data contoh. Data demo disimpan terpisah dari data nyata (`deliveryDesk.demo.v1` dan `deliveryDesk.live.v1`), dan label **Demo** selalu tampil di header. Dalam mode demo, tujuan kirim bersifat sintetis dan langkah kirim hanya simulasi lokal. Tidak ada panggilan ke layanan atau CLI nyata.

## Konfigurasi Tiap Sumber

Semua sumber bersifat opsional dan nonaktif secara bawaan. Aktifkan hanya yang Anda perlukan. Contoh berikut memakai domain sintetis `.invalid` dan nilai contoh. Ganti dengan milik Anda.

### Kerjan (MCP)

| Pengaturan di UI | Contoh |
|---|---|
| Aktifkan Kerjan MCP | aktif |
| URL endpoint Kerjan MCP | `https://kerjan.example.invalid/mcp` |
| Scope project Kerjan (opsional) | `DEMO` |
| Token | disimpan di Orca secrets (`kerjan.token`) |

- Tool yang dipanggil: `list_tickets` dan `get_ticket` (membaca komentar dan riwayat status). Tidak ada tool tulis.
- Scope minimum: token dengan hak **baca saja** sesuai kebijakan Kerjan Anda.
- Endpoint harus Streamable HTTP dengan `https://`. Respons JSON dan SSE didukung.

### GitLab (GitLab.com atau self-managed)

| Pengaturan di UI | Contoh |
|---|---|
| Aktifkan GitLab | aktif |
| URL dasar GitLab | `https://gitlab.com` atau alamat instance Anda |
| Scope project GitLab | `grup/proyek-api, grup/aplikasi-web` |
| Token | disimpan di Orca secrets (`gitlab.token`) |

- Endpoint yang dibaca: `GET /merge_requests`, `GET /approvals` (best-effort), dan `GET /notes` (REST v4).
- Scope minimum: **Personal atau Project Access Token dengan `read_api`**. Jangan beri scope tulis.

### Jenkins (Remote API dan multibranch)

| Pengaturan di UI | Contoh |
|---|---|
| Aktifkan Jenkins | aktif |
| URL dasar Jenkins | `https://jenkins.example.invalid` |
| Scope job Jenkins | `tim/layanan-api` (job atau folder multibranch, dipisah koma) |
| Username Jenkins (opsional) | `pengguna-baca` (dipakai bersama API token untuk Basic auth; tanpa username dipakai Bearer) |
| Token | disimpan di Orca secrets (`jenkins.token`) |
| Ambil cuplikan log gagal (tersamarkan) | nonaktif secara bawaan |

- Endpoint yang dibaca: Remote API `api/json` dengan `tree` terbatas, termasuk `lastBuild`.
- Scope minimum: API token dengan hak **Overall/Read** dan **Job/Read** saja.
- Cuplikan log adalah opt-in. Plugin hanya membaca maksimum **64 KiB** ekor log dan menyamarkan kredensial sebelum ditampilkan.

### Opsi keamanan

- URL wajib `https://`. HTTP hanya diizinkan untuk `localhost`, `127.0.0.1`, atau `[::1]`, dan hanya jika **Izinkan HTTP lokal** diaktifkan.
- Redirect HTTP (`3xx`) dan permintaan lintas origin diblokir agar header autentikasi tidak bocor.
- Scope boleh diisi tanpa kredensial. URL tidak boleh memuat username atau token.

## Polling dan Korelasi

- **Interval**: 30 detik, **60 detik** (bawaan), atau 3 menit.
- **Jeda / Lanjutkan** menghentikan polling. **Periksa sekarang** memaksa satu siklus.
- **Baseline awal** per sumber: aktivitas lama dicatat tanpa membanjiri notifikasi.
- **Deduplikasi** berbasis ID. **Satu siklus berjalan sekaligus** (tidak ada overlap).
- **Backoff eksponensial** bila sumber gagal, dengan menghormati `Retry-After`. Kegagalan satu sumber tidak menghentikan sumber lain.
- **Korelasi** lintas sumber memakai key tiket, nama repo, dan SHA commit. Setiap tautan diberi status eksplisit:
  - `Cocok`: key atau repo dan SHA sesuai.
  - `Tidak cocok`: ada kandidat tetapi tidak sesuai.
  - `Ambigu`: lebih dari satu kandidat. Plugin tidak menebak.
  - `Belum terhubung`: belum ada bukti yang cukup.

## Inbox, Tiket, Ikuti, dan Chat terkait

- **Inbox**: daftar aktivitas terbaru dengan pencarian dan filter `Semua`, `Belum dibaca`, `Diikuti`, `Kerjan`, `GitLab`, `Jenkins`, `Jira`, `Linear`, dan `GitHub Issues`. Aktivitas bertanda belum dibaca sampai Anda membukanya.
- **Tiket**: daftar tiket dengan aktivitas terkait dan riwayatnya.
- **Ikuti**: tombol pada tiket untuk mengikuti perubahan. Aktivitas dari tiket yang diikuti ditandai pada filter `Diikuti`.
- **Chat terkait**: tautan chat atau workspace yang sudah terhubung ke tiket. Tautan dibuat hanya setelah Orca mengonfirmasi pengiriman, dan ditampilkan dengan bukti ID pesan. Tombol **Pilih tujuan** di sini membuka alur kirim untuk tiket yang sama.

Panel menyesuaikan diri pada lebar 320 sampai 820 px dan mendukung tema terang dan gelap.

## Kirim ke Orca (Manual)

Tidak ada pengiriman otomatis. Alurnya:

1. Pilih aktivitas atau tiket, lalu **Kirim ke Orca**.
2. Pilih **Bot** atau **Agent**:
   - **Bot**: pilih bot, lalu pilih chat aktif (chat tertutup disembunyikan), `Home Chat` (hanya jika dipilih eksplisit), atau `Chat baru`.
   - **Agent**: pilih agent terpasang dan workspace. Nama, host, branch, dan path ditampilkan sebelum kirim.
3. Pilih **instruksi** dan konteks yang disertakan. Cuplikan log tersamarkan nonaktif secara bawaan.
4. **Tinjau pesan**. Pesan dapat diedit sebelum dikirim.
5. **Kirim**. Tombol kirim dikunci setelah diklik untuk mencegah pengiriman ganda. Jika hasil tidak pasti (misalnya timeout), plugin menandainya sebagai tidak pasti dan **tidak mengulang otomatis**.

### Batas pengiriman bot tanpa sender, dan Salin prompt

Pada Orca 1.4.316, `orca bot chats new` belum tersedia. Worker plugin juga tidak selalu memiliki identitas pengirim (`ORCA_AGENT_SESSION_ID` atau `ORCA_TERMINAL_HANDLE`). Dalam kondisi itu `orca orchestration send` ditolak dengan `no_active_sender_terminal` untuk **semua** mode bot (chat aktif, Home Chat, dan chat baru).

Plugin mendeteksi kondisi ini **sebelum** menjalankan CLI, sehingga:

- pengiriman diblokir dengan alasan yang jelas,
- Home Chat tidak diubah dan tujuan tidak ditebak,
- plugin tidak mengaku pesan terkirim,
- tombol **Salin prompt** menyalin isi pesan agar Anda tempel sendiri.

Jalur `orca agent send` sengaja **tidak** dipakai. CLI itu hanya menerima isi pesan sebagai argumen (argv), sehingga isi pesan dapat terlihat di daftar proses dan log.

Plugin memanggil CLI Orca dengan `execFile` tanpa shell. Argumen dipisah dan isi pesan dikirim lewat stdin (`--body-file -`).

## Izin agent:launch

`agent:launch` dipakai **hanya** saat Anda memilih mode Agent lalu menekan **Kirim**. Plugin tidak meluncurkan agent di latar belakang, tidak meluncurkannya saat polling, dan tidak meluncurkannya tanpa tindakan Anda. Agent hanya berjalan di workspace yang Anda pilih, baik lokal maupun SSH.

## Penyimpanan dan Privasi

- **Token** (`kerjan.token`, `gitlab.token`, `jenkins.token`) disimpan melalui `secrets:own`, dienkripsi, dan dilindungi keyring OS. Plugin memeriksa `secrets.protection()` dan menolak menyimpan token bila keyring tidak tersedia. Token tidak pernah ditulis ke file pengaturan atau storage biasa.
- **Pengaturan non-rahasia** (interval, URL, scope, mode demo, dan opsi lain) disimpan melalui `settings:own`.
- **State** (aktivitas, tautan tiket, status baca, dan ID deduplikasi) disimpan melalui `storage:own` dalam dua ruang terpisah: `live` dan `demo`. Ukurannya dibatasi, dan pesan panel dibatasi sekitar 256 KiB dan hasil panel 1 MiB.
- **Redaksi**: token, header Authorization, kredensial dalam URL, dan kunci privat dihapus sebelum data ditampilkan atau disimpan. Pesan error juga dibatasi dan diredaksi.
- Plugin tidak mengirim data ke layanan selain sumber yang Anda konfigurasi dan CLI Orca lokal.

## Troubleshooting

| Gejala | Penyebab umum | Tindakan |
|---|---|---|
| Token ditolak, ada peringatan keyring | OS keyring tidak tersedia atau tidak terbuka | Aktifkan keyring OS, lalu simpan ulang token. |
| Sumber berstatus error di footer | Token salah, URL salah, atau layanan membatasi laju | Periksa URL dan scope. Plugin akan mencoba lagi dengan backoff. |
| `approval_required` saat instal | Plugin meminta akses menjalankan kode | Tinjau izin dan fingerprint, lalu ulangi dengan `--approve` hanya jika sesuai. |
| Kirim diblokir dengan `no_active_sender_terminal` | Worker tidak punya identitas pengirim atau Orca belum mendukung `bot chats new` | Gunakan **Salin prompt** lalu tempel ke chat Anda. |
| URL ditolak | HTTP tanpa opsi loopback, atau URL memuat kredensial | Gunakan `https://`. Hapus username dan token dari URL. |
| CLI Orca tidak ditemukan | Lokasi CLI tidak ada di PATH | Set `ORCA_CLI_COMMAND` ke lokasi CLI Orca. |
| Tautan tampil "tujuan belum terkonfirmasi" | Receipt Orca tidak memuat ID chat yang cocok | Periksa chat tujuan di Orca. Plugin tidak menganggapnya terkirim. |

## Pembaruan

```bash
orca plugin list --json            # lihat ID dan versi terpasang
orca plugin update <ID>            # atau: orca plugin update --all
```

Jika pembaruan menambah izin, Orca meminta persetujuan baru dengan fingerprint baru.

Versi dan riwayat perubahan ada di [CHANGELOG.md](./CHANGELOG.md).

## Pengembangan dan Pengujian

Tidak ada dependensi runtime npm dan tidak ada langkah build. `devDependencies` (`typescript`, `@types/node`) hanya untuk `npm run typecheck`, yang memakai tipe resmi Orca di `.orca/types`.

```bash
npm test                              # tes sintetis (tanpa jaringan eksternal)
orca plugin validate . --json         # validasi manifest dan struktur
orca plugin inspect . --json          # izin dan hash isi
orca plugin check . --json            # validasi dan cek panel
git diff --check                      # spasi dan akhir baris
```

- `npm test` mencakup tes unit untuk keamanan, korelasi, provider, polling, bridge Orca, dan worker, serta tes interaksi panel di Chromium headless. Tes Chromium dilewati jika `chrome-headless-shell` tidak ditemukan. Set `CHROME_HEADLESS_SHELL` untuk lokasi yang berbeda.
- `orca plugin types`, `orca plugin test`, dan `npm run typecheck` memerlukan paket runtime Orca dengan `resources/plugins/declarative`. Di host tanpa paket itu, perintah ini gagal.

### Batas verifikasi

- Tes di repositori berjalan dengan **data sintetis** dan **Chromium headless** yang memakai injeksi `window.orca` tiruan.
- **Belum** diuji pada Orca Desktop yang sebenarnya. Pemasangan, persetujuan, dan interaksi di Orca Desktop perlu diverifikasi pada komputer Anda.
- Pengiriman nyata ke bot atau agent belum diuji dalam rilis ini.

## Struktur Repositori

- `orca-plugin.json`: manifest v2 (`id: delivery-desk`, `version: 0.2.0`).
- `src/protocol.ts`: kontrak data, versi, dan tipe request/event.
- `src/worker.ts`: entry worker, handler panel, polling, dan status bar.
- `src/core/`: redaksi dan keamanan, korelasi, koordinator polling, storage terpisah, dataset demo, dan bridge Orca.
- `src/providers/`: helper HTTP aman dan klien read-only Jira, Linear, GitHub Issues, Kerjan, GitLab, dan Jenkins.
- `src/panel/`: antarmuka HTML, CSS, dan JS.
- `tests/`: tes fixture sintetis.
- `docs/screenshots/`: tangkapan panel demo.

## Lisensi

[MIT](./LICENSE)
