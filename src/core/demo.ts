import type {
  ActivityEvent,
  OrcaBotChatSummary,
  OrcaDestinations,
  ProviderHealth,
  ProviderId,
  TicketOrcaLink,
  TicketRecord
} from '../protocol'

const MINUTE = 60_000

export interface DemoDataset {
  tickets: TicketRecord[]
  events: ActivityEvent[]
  links: Record<string, TicketOrcaLink[]>
  providers: Record<ProviderId, ProviderHealth>
}

export function createDemoDataset(now = Date.now()): DemoDataset {
  const tickets: TicketRecord[] = [
    {
      key: 'DEMO-101',
      title: 'Ekspor ringkasan transaksi ke CSV',
      state: 'Dikerjakan',
      tone: 'blue',
      repo: 'layanan-laporan',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      follow: true,
      mr: {
        iid: 42,
        repo: 'layanan-laporan',
        targetBranch: 'main',
        reviewLabel: 'Digabung',
        reviewTone: 'violet',
        sha: 'a1b2c3d4e5f6',
        url: 'https://gitlab.example.invalid/tim-demo/layanan-laporan/-/merge_requests/42'
      },
      build: {
        number: 118,
        jobName: 'layanan-laporan/main',
        branch: 'main',
        resultLabel: 'Gagal',
        resultTone: 'red',
        sha: 'a1b2c3d4e5f6',
        url: 'https://jenkins.example.invalid/job/layanan-laporan/job/main/118/'
      },
      correlation: {
        status: 'cocok',
        reason: 'Terhubung melalui key, repo, dan SHA (data demo sintetis).',
        matchedBy: ['key', 'repo', 'sha']
      },
      updatedAt: now - 2 * MINUTE
    },
    {
      key: 'DEMO-102',
      title: 'Filter rentang tanggal pada ringkasan',
      state: 'Dalam review',
      tone: 'amber',
      repo: 'aplikasi-web',
      url: 'https://kerjan.example.invalid/tickets/DEMO-102',
      follow: true,
      mr: {
        iid: 57,
        repo: 'aplikasi-web',
        targetBranch: 'development',
        reviewLabel: 'Perlu revisi',
        reviewTone: 'amber',
        sha: 'f0e1d2c3b4a5',
        url: 'https://gitlab.example.invalid/tim-demo/aplikasi-web/-/merge_requests/57'
      },
      build: {
        number: 204,
        jobName: 'aplikasi-web/development',
        branch: 'development',
        resultLabel: 'Berhasil',
        resultTone: 'green',
        sha: '998877665544',
        url: 'https://jenkins.example.invalid/job/aplikasi-web/job/development/204/'
      },
      correlation: {
        status: 'tidak_cocok',
        reason: 'SHA build (9988776) berbeda dari SHA MR (f0e1d2c). Periksa ulang sebelum rilis.',
        matchedBy: ['key', 'repo'],
        candidateTicketKeys: ['DEMO-102']
      },
      updatedAt: now - 14 * MINUTE
    },
    {
      key: 'DEMO-103',
      title: 'Validasi format berkas impor kontak',
      state: 'Selesai',
      tone: 'green',
      repo: 'layanan-kontak',
      url: 'https://kerjan.example.invalid/tickets/DEMO-103',
      follow: false,
      mr: {
        iid: 31,
        repo: 'layanan-kontak',
        targetBranch: 'development',
        reviewLabel: 'Digabung',
        reviewTone: 'violet',
        sha: '112233445566',
        url: 'https://gitlab.example.invalid/tim-demo/layanan-kontak/-/merge_requests/31'
      },
      build: {
        number: 89,
        jobName: 'layanan-kontak/development',
        branch: 'development',
        resultLabel: 'Berhasil',
        resultTone: 'green',
        sha: '112233445566',
        url: 'https://jenkins.example.invalid/job/layanan-kontak/job/development/89/'
      },
      correlation: {
        status: 'cocok',
        reason: 'Terhubung melalui key, repo, dan SHA (data demo sintetis).',
        matchedBy: ['key', 'repo', 'sha']
      },
      updatedAt: now - 31 * MINUTE
    },
    {
      key: 'DEMO-104',
      title: 'Pencarian daftar berdasarkan label',
      state: 'Belum mulai',
      tone: 'gray',
      repo: 'aplikasi-web',
      url: 'https://kerjan.example.invalid/tickets/DEMO-104',
      follow: false,
      correlation: {
        status: 'cocok',
        reason: 'Tiket demo sintetis tanpa MR atau build.',
        matchedBy: ['key']
      },
      updatedAt: now - 48 * MINUTE
    }
  ]

  const events: ActivityEvent[] = [
    {
      id: 'demo:kerjan:DEMO-101:c1',
      provider: 'kerjan',
      ticketKey: 'DEMO-101',
      kind: 'comment',
      title: 'Komentar baru',
      author: 'Sari',
      subtitle: 'Sari · Format tanggal ekspor',
      body: 'Bisakah kolom tanggal memakai zona waktu lokal pengguna? Saat ini contoh ekspor masih tampil dalam UTC.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      repo: 'layanan-laporan',
      timestamp: now - 2 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Data demo sintetis.', matchedBy: ['key'] }
    },
    {
      id: 'demo:jenkins:layanan-laporan:118',
      provider: 'jenkins',
      ticketKey: 'DEMO-101',
      kind: 'build',
      title: 'Build #118 gagal',
      author: 'layanan-laporan',
      subtitle: 'layanan-laporan · 1 pengujian gagal',
      body: 'Pengujian ekspor CSV gagal karena zona waktu pada berkas hasil berbeda dari ekspektasi.',
      logSnippet: 'TestExportDate   FAIL\nHarapan   09.00 WIB\nHasil     02.00 UTC',
      url: 'https://jenkins.example.invalid/job/layanan-laporan/job/main/118/',
      repo: 'layanan-laporan',
      branch: 'main',
      sha: 'a1b2c3d4e5f6',
      buildNumber: 118,
      stateLabel: 'Gagal',
      stateTone: 'red',
      timestamp: now - 6 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Terhubung melalui key, repo, dan SHA.', matchedBy: ['key', 'repo', 'sha'] }
    },
    {
      id: 'demo:gitlab:57:n1',
      provider: 'gitlab',
      ticketKey: 'DEMO-102',
      kind: 'note',
      title: 'Revisi diminta',
      author: 'Budi',
      subtitle: 'Budi · MR !57 · aplikasi-web',
      body: 'Mohon batasi tanggal akhir agar tidak bisa dipilih lebih awal dari tanggal mulai.',
      url: 'https://gitlab.example.invalid/tim-demo/aplikasi-web/-/merge_requests/57',
      repo: 'aplikasi-web',
      branch: 'development',
      sha: 'f0e1d2c3b4a5',
      mrIid: 57,
      stateLabel: 'Perlu revisi',
      stateTone: 'amber',
      timestamp: now - 14 * MINUTE,
      unread: true,
      correlation: {
        status: 'tidak_cocok',
        reason: 'SHA build (9988776) berbeda dari SHA MR (f0e1d2c).',
        matchedBy: ['key', 'repo'],
        candidateTicketKeys: ['DEMO-102']
      }
    },
    {
      id: 'demo:gitlab:31:merged',
      provider: 'gitlab',
      ticketKey: 'DEMO-103',
      kind: 'mr',
      title: 'MR !31 digabung',
      author: 'Dewi',
      subtitle: 'layanan-kontak → development',
      body: 'Validasi format berkas impor kontak telah digabung ke branch development.',
      url: 'https://gitlab.example.invalid/tim-demo/layanan-kontak/-/merge_requests/31',
      repo: 'layanan-kontak',
      branch: 'development',
      sha: '112233445566',
      mrIid: 31,
      stateLabel: 'Digabung',
      stateTone: 'violet',
      timestamp: now - 31 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Terhubung melalui key dan repo.', matchedBy: ['key', 'repo'] }
    },
    {
      id: 'demo:kerjan:DEMO-104:assigned',
      provider: 'kerjan',
      ticketKey: 'DEMO-104',
      kind: 'status',
      title: 'Tiket ditugaskan',
      author: 'Andi',
      subtitle: 'Andi · Pencarian berdasarkan label',
      body: 'Tambahkan filter label pada daftar data contoh. Beberapa label dapat dipilih sekaligus.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-104',
      repo: 'aplikasi-web',
      timestamp: now - 48 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Data demo sintetis.', matchedBy: ['key'] }
    }
  ]

  // Synthetic tracker items (Jira, Linear, GitHub Issues). Keys are namespaced like the live ones.
  const trackerTickets: TicketRecord[] = [
    {
      key: 'JIRA:SYN-7',
      title: 'Validasi nomor telepon di formulir kontak',
      state: 'Ditinjau',
      tone: 'blue',
      repo: '',
      url: 'https://jira.example.invalid/browse/SYN-7',
      follow: false,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada tiket Jira.', matchedBy: ['key'] },
      updatedAt: now - 9 * MINUTE
    },
    {
      key: 'LINEAR:ENG-42',
      title: 'Migrasi antrean notifikasi',
      state: 'Sedang dikerjakan',
      tone: 'blue',
      repo: '',
      url: 'https://linear.example.invalid/issue/ENG-42',
      follow: false,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada tiket Linear.', matchedBy: ['key'] },
      updatedAt: now - 14 * MINUTE
    },
    {
      key: 'GH:contoh/layanan-sintetis#18',
      title: 'Batas ukuran unggahan berkas',
      state: 'Terbuka',
      tone: 'blue',
      repo: 'contoh/layanan-sintetis',
      url: 'https://github.example.invalid/contoh/layanan-sintetis/issues/18',
      follow: false,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada issue GitHub.', matchedBy: ['key'] },
      updatedAt: now - 20 * MINUTE
    }
  ]

  const trackerEvents: ActivityEvent[] = [
    {
      id: 'demo:jira:SYN-7:status',
      provider: 'jira',
      ticketKey: 'JIRA:SYN-7',
      kind: 'status',
      title: 'Status Ditinjau',
      author: 'Rina',
      subtitle: 'SYN-7 · SYN',
      body: 'Validasi nomor telepon di formulir kontak',
      url: 'https://jira.example.invalid/browse/SYN-7',
      stateLabel: 'Ditinjau',
      stateTone: 'blue',
      timestamp: now - 9 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada tiket Jira.', matchedBy: ['key'] }
    },
    {
      id: 'demo:linear:ENG-42:comment',
      provider: 'linear',
      ticketKey: 'LINEAR:ENG-42',
      kind: 'comment',
      title: 'Komentar baru',
      author: 'Dimas',
      subtitle: 'Dimas · ENG-42',
      body: 'Antrean kedua sudah diuji dengan beban sintetis. Lanjut ke tahap berikutnya?',
      url: 'https://linear.example.invalid/issue/ENG-42#comment-1',
      timestamp: now - 14 * MINUTE,
      unread: true,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada tiket Linear.', matchedBy: ['key'] }
    },
    {
      id: 'demo:github:contoh/layanan-sintetis#18:opened',
      provider: 'github',
      ticketKey: 'GH:contoh/layanan-sintetis#18',
      kind: 'ticket',
      title: 'Issue diperbarui',
      author: 'contoh-pengguna',
      subtitle: 'contoh/layanan-sintetis · #18',
      body: 'Batas ukuran unggahan berkas',
      url: 'https://github.example.invalid/contoh/layanan-sintetis/issues/18',
      repo: 'contoh/layanan-sintetis',
      stateLabel: 'Terbuka',
      stateTone: 'blue',
      timestamp: now - 20 * MINUTE,
      unread: false,
      correlation: { status: 'cocok', reason: 'Tercatat langsung pada issue GitHub.', matchedBy: ['key'] }
    }
  ]

  const links: Record<string, TicketOrcaLink[]> = {}

  const makeHealth = (provider: ProviderId, itemCount: number): ProviderHealth => ({
    provider,
    state: 'demo',
    lastAttemptAt: now,
    lastSuccessAt: now,
    nextRetryAt: null,
    consecutiveErrors: 0,
    lastError: null,
    baselineDone: true,
    itemCount
  })

  return {
    tickets: [...tickets, ...trackerTickets],
    events: [...events, ...trackerEvents],
    links,
    providers: {
      kerjan: makeHealth('kerjan', 2),
      gitlab: makeHealth('gitlab', 2),
      jenkins: makeHealth('jenkins', 1),
      jira: makeHealth('jira', 1),
      linear: makeHealth('linear', 1),
      github: makeHealth('github', 1)
    }
  }
}

export function createDemoFollowUpEvent(seq: number, now = Date.now()): ActivityEvent | null {
  if (seq === 0) {
    return {
      id: 'demo:kerjan:DEMO-101:c2',
      provider: 'kerjan',
      ticketKey: 'DEMO-101',
      kind: 'comment',
      title: 'Komentar baru (demo)',
      author: 'Sari',
      subtitle: 'Sari · Lampiran contoh',
      body: 'Contoh berkas CSV sintetis sudah ditambahkan pada tiket demo. Periksa juga tampilan zona waktu WITA.',
      url: 'https://kerjan.example.invalid/tickets/DEMO-101',
      repo: 'layanan-laporan',
      timestamp: now,
      unread: true,
      correlation: { status: 'cocok', reason: 'Data demo sintetis.', matchedBy: ['key'] }
    }
  }
  if (seq === 1) {
    return {
      id: 'demo:gitlab:57:approved',
      provider: 'gitlab',
      ticketKey: 'DEMO-102',
      kind: 'note',
      title: 'Review disetujui (demo)',
      author: 'Budi',
      subtitle: 'Budi · MR !57 disetujui',
      body: 'Validasi batas tanggal pada data demo sudah sesuai dan review disetujui.',
      url: 'https://gitlab.example.invalid/tim-demo/aplikasi-web/-/merge_requests/57',
      repo: 'aplikasi-web',
      branch: 'development',
      sha: 'f0e1d2c3b4a5',
      mrIid: 57,
      stateLabel: 'Disetujui',
      stateTone: 'green',
      timestamp: now,
      unread: true,
      correlation: { status: 'cocok', reason: 'Data demo sintetis.', matchedBy: ['key', 'repo'] }
    }
  }
  return null
}

// L7: Synthetic-only destinations for Demo mode — never read real host bots, agents, or workspaces.
export function createDemoDestinations(): OrcaDestinations {
  return {
    bots: [
      { id: 'demo-bot-delivery', name: 'Bot Demo Delivery', agent: 'demo-agent', paused: false, specialty: 'Bot sintetis untuk pratinjau demo', hasHome: true },
      { id: 'demo-bot-review', name: 'Bot Demo Review', agent: 'demo-agent', paused: false, specialty: 'Bot sintetis review demo', hasHome: true }
    ],
    agents: [
      { id: 'demo-agent-a', name: 'Agent Demo Alpha' },
      { id: 'demo-agent-b', name: 'Agent Demo Beta' }
    ],
    workspaces: [
      { id: 'demo-ws-1', name: 'layanan-laporan', kind: 'worktree', hostId: 'demo-local', path: '/demo/layanan-laporan', branch: 'main' },
      { id: 'demo-ws-2', name: 'aplikasi-web', kind: 'worktree', hostId: 'demo-local', path: '/demo/aplikasi-web', branch: 'development' }
    ],
    capabilities: {
      orcaVersion: 'demo',
      botListAvailable: true,
      botChatsAvailable: true,
      botChatsNewAvailable: false,
      orchestrationSendAvailable: false,
      sendNewChatRequiresSenderIdentity: true,
      hasSenderIdentity: false,
      workspaceListAvailable: true,
      agentLaunchAvailable: false,
      agentInstalledAvailable: true,
      notes: ['Mode demo aktif: daftar tujuan bersifat sintetis dan tidak membaca metadata host asli.']
    },
    warnings: []
  }
}

export function createDemoBotChats(botName: string, now = Date.now()): {
  ok: boolean
  chats: OrcaBotChatSummary[]
  canCreateNew: boolean
  newChatReason: string
} {
  if (botName === 'Bot Demo Review') {
    return {
      ok: true,
      chats: [
        { id: 'demo-chat-rev-1', title: 'Review DEMO-102', lastActivityAt: now - 5 * MINUTE, home: false, closed: false },
        { id: 'demo-chat-rev-home', title: 'Home Chat', lastActivityAt: now - 60 * MINUTE, home: true, closed: false }
      ],
      canCreateNew: false,
      newChatReason: 'Mode demo: pembuatan chat baru hanya disimulasikan secara lokal.'
    }
  }
  return {
    ok: true,
    chats: [
      { id: 'demo-chat-del-1', title: 'Ekspor CSV DEMO-101', lastActivityAt: now - 3 * MINUTE, home: false, closed: false },
      { id: 'demo-chat-del-home', title: 'Home Chat', lastActivityAt: now - 90 * MINUTE, home: true, closed: false }
    ],
    canCreateNew: false,
    newChatReason: 'Mode demo: pembuatan chat baru hanya disimulasikan secara lokal.'
  }
}
