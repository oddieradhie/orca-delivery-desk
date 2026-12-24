import type { ActivityEvent, CorrelationInfo, TicketRecord } from '../protocol'

const TICKET_KEY_REGEX = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g
const SHA_HEX_REGEX = /^[0-9a-f]{7,40}$/i

export function extractTicketKeys(text: string): string[] {
  const found = new Set<string>()
  const input = String(text ?? '')
  for (const match of input.matchAll(TICKET_KEY_REGEX)) {
    const key = match[1].toUpperCase()
    // Skip common non-ticket prefixes like HTTP-200, UTF-8, ISO-8601, SHA-256
    if (/^(HTTP|UTF|ISO|SHA|TLS|SSL|RFC|CVE|ERR|MD|AES|RSA)-\d+$/.test(key)) continue
    found.add(key)
  }
  return Array.from(found)
}

export function normalizeRepoName(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim().toLowerCase()
  if (!s) return ''
  // Remove protocol, query, trailing slash, .git suffix, and keep last segment as repo slug
  const withoutGit = s.replace(/\.git$/i, '').replace(/\/+$/, '')
  const cleaned = withoutGit
    .replace(/^https?:\/\/[^/]+\//, '')
    .replace(/^ssh:\/\/[^/]+\//, '')
    .replace(/^git@[^:]+:/, '')
    .replace(/\?.*$/, '')
    .replace(/^\/+|\/+$/g, '')
  const parts = cleaned.split('/').filter(Boolean)
  if (parts.length === 0) return ''
  // For Jenkins multibranch paths like folder/repo/branch, callers can pass branch stripped,
  // and last segment is normalized repo name.
  return parts[parts.length - 1]
}

export function normalizeSha(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim().toLowerCase()
  if (!SHA_HEX_REGEX.test(s)) return ''
  return s
}

export function shaMatches(a: string | undefined | null, b: string | undefined | null): boolean {
  const na = normalizeSha(a)
  const nb = normalizeSha(b)
  if (!na || !nb) return false
  const minLen = Math.min(na.length, nb.length)
  if (minLen < 7) return false
  return na.slice(0, minLen) === nb.slice(0, minLen)
}

export function repoMatches(a: string | undefined | null, b: string | undefined | null): boolean {
  const ra = normalizeRepoName(a)
  const rb = normalizeRepoName(b)
  if (!ra || !rb) return false
  return ra === rb
}

export interface CorrelateInput {
  rawTickets: Omit<TicketRecord, 'follow' | 'correlation'>[]
  rawEvents: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
  followedKeys: ReadonlySet<string>
  existingUnreadById: ReadonlyMap<string, boolean>
  baselineDone: ReadonlySet<string>
}

export interface CorrelateOutput {
  tickets: TicketRecord[]
  events: ActivityEvent[]
}

export function correlateData(input: CorrelateInput): CorrelateOutput {
  const ticketMap = new Map<string, TicketRecord>()
  const mrByTicket = new Map<string, { repo: string; sha?: string; iid: number; targetBranch: string; reviewLabel: string; reviewTone: TicketRecord['tone']; url?: string; timestamp: number }>()
  const buildByTicket = new Map<string, { repo: string; sha?: string; number: number; jobName: string; branch?: string; resultLabel: string; resultTone: TicketRecord['tone']; url?: string; timestamp: number }>()

  for (const t of input.rawTickets) {
    const key = t.key.toUpperCase()
    ticketMap.set(key, {
      ...t,
      key,
      repo: t.repo || '',
      follow: input.followedKeys.has(key),
      correlation: {
        status: 'cocok',
        reason: 'Sumber utama Kerjan.',
        matchedBy: ['key']
      }
    })
  }

  // First pass: index known ticket keys and MR SHAs so builds can also match via SHA
  const mrEventsBySha: Array<{ sha: string; repo: string; ticketKey: string }> = []
  for (const ev of input.rawEvents) {
    if (ev.provider === 'gitlab' && ev.kind === 'mr') {
      const keys = collectEventKeys(ev, ticketMap)
      if (keys.length === 1 && ev.sha) {
        mrEventsBySha.push({ sha: ev.sha, repo: ev.repo ?? '', ticketKey: keys[0] })
      }
    }
  }

  const correlatedEvents: ActivityEvent[] = []
  const ticketIssues = new Map<string, CorrelationInfo[]>()

  const pushIssue = (ticketKey: string, info: CorrelationInfo) => {
    const list = ticketIssues.get(ticketKey) ?? []
    list.push(info)
    ticketIssues.set(ticketKey, list)
  }

  for (const rawEv of input.rawEvents) {
    let correlation: CorrelationInfo
    let resolvedKey: string | null = rawEv.ticketKey ? rawEv.ticketKey.toUpperCase() : null

    if (rawEv.provider === 'kerjan' && resolvedKey) {
      correlation = {
        status: 'cocok',
        reason: 'Tercatat langsung pada tiket Kerjan.',
        matchedBy: ['key']
      }
    } else {
      const explicitKeys = collectEventKeys(rawEv, ticketMap)
      const shaMatchesTickets = findTicketsBySha(rawEv.sha, mrEventsBySha)

      if (explicitKeys.length > 1) {
        resolvedKey = null
        correlation = {
          status: 'ambigu',
          reason: `Aktivitas menyebut beberapa key tiket (${explicitKeys.join(', ')}). Pilih sumber untuk memeriksa.`,
          candidateTicketKeys: explicitKeys
        }
      } else if (explicitKeys.length === 1) {
        resolvedKey = explicitKeys[0]
        const ticket = ticketMap.get(resolvedKey)
        const matchedBy: Array<'key' | 'repo' | 'sha'> = ['key']
        const mismatches: string[] = []

        if (ticket) {
          if (ticket.repo && rawEv.repo) {
            if (repoMatches(ticket.repo, rawEv.repo)) {
              matchedBy.push('repo')
            } else {
              mismatches.push(`Repo berbeda (tiket: ${normalizeRepoName(ticket.repo)}, sumber: ${normalizeRepoName(rawEv.repo)})`)
            }
          }
          if (rawEv.provider === 'jenkins' && ticket.mr?.sha && rawEv.sha) {
            if (shaMatches(ticket.mr.sha, rawEv.sha)) {
              matchedBy.push('sha')
            } else {
              mismatches.push(`SHA berbeda (MR: ${normalizeSha(ticket.mr.sha).slice(0, 7)}, build: ${normalizeSha(rawEv.sha).slice(0, 7)})`)
            }
          }
        }

        // Cross-check Jenkins build against already-known MR on same ticket
        if (rawEv.provider === 'jenkins') {
          const existingMr = mrByTicket.get(resolvedKey)
          if (existingMr) {
            if (existingMr.repo && rawEv.repo && !repoMatches(existingMr.repo, rawEv.repo)) {
              const msg = `Repo build (${normalizeRepoName(rawEv.repo)}) tidak cocok dengan MR (${normalizeRepoName(existingMr.repo)})`
              if (!mismatches.includes(msg)) mismatches.push(msg)
            }
            if (existingMr.sha && rawEv.sha && !shaMatches(existingMr.sha, rawEv.sha)) {
              const msg = `SHA build (${normalizeSha(rawEv.sha).slice(0, 7)}) tidak cocok dengan MR (${normalizeSha(existingMr.sha).slice(0, 7)})`
              if (!mismatches.includes(msg)) mismatches.push(msg)
            }
          }
        }

        if (mismatches.length > 0) {
          correlation = {
            status: 'tidak_cocok',
            reason: mismatches.join('; ') + '.',
            matchedBy,
            candidateTicketKeys: [resolvedKey]
          }
          pushIssue(resolvedKey, correlation)
        } else if (!ticket) {
          correlation = {
            status: 'cocok',
            reason: `Terhubung melalui key ${resolvedKey} (tiket belum ada di daftar Kerjan).`,
            matchedBy
          }
        } else {
          correlation = {
            status: 'cocok',
            reason: `Terhubung melalui ${matchedBy.join(', ')}.`,
            matchedBy
          }
        }
      } else if (shaMatchesTickets.length === 1) {
        const hit = shaMatchesTickets[0]
        resolvedKey = hit.ticketKey
        if (hit.repo && rawEv.repo && !repoMatches(hit.repo, rawEv.repo)) {
          correlation = {
            status: 'tidak_cocok',
            reason: `SHA cocok dengan ${hit.ticketKey}, tetapi repo berbeda (${normalizeRepoName(rawEv.repo)} vs ${normalizeRepoName(hit.repo)}).`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation)
        } else {
          correlation = {
            status: 'cocok',
            reason: `Terhubung melalui SHA ${normalizeSha(rawEv.sha).slice(0, 7)}.`,
            matchedBy: hit.repo && rawEv.repo ? ['sha', 'repo'] : ['sha']
          }
        }
      } else if (shaMatchesTickets.length > 1) {
        const cands = shaMatchesTickets.map((m) => m.ticketKey)
        resolvedKey = null
        correlation = {
          status: 'ambigu',
          reason: `SHA cocok dengan beberapa tiket (${cands.join(', ')}).`,
          candidateTicketKeys: cands
        }
      } else {
        resolvedKey = null
        correlation = {
          status: 'belum_terhubung',
          reason: 'Tidak ditemukan key tiket atau SHA yang cocok dengan tiket aktif.'
        }
      }
    }

    // Track latest MR / build summary for correlated ticket
    if (resolvedKey && rawEv.provider === 'gitlab' && rawEv.mrIid) {
      const prev = mrByTicket.get(resolvedKey)
      if (!prev || rawEv.timestamp >= prev.timestamp) {
        mrByTicket.set(resolvedKey, {
          iid: rawEv.mrIid,
          repo: rawEv.repo ?? '',
          targetBranch: rawEv.branch ?? 'development',
          reviewLabel: rawEv.stateLabel ?? (prev?.reviewLabel ?? 'Menunggu review'),
          reviewTone: rawEv.stateTone ?? (prev?.reviewTone ?? 'gray'),
          sha: rawEv.sha ?? prev?.sha,
          url: rawEv.url ?? prev?.url,
          timestamp: rawEv.timestamp
        })
      }
    }
    if (resolvedKey && rawEv.provider === 'jenkins' && rawEv.buildNumber) {
      const prev = buildByTicket.get(resolvedKey)
      if (!prev || rawEv.timestamp >= prev.timestamp) {
        buildByTicket.set(resolvedKey, {
          number: rawEv.buildNumber,
          jobName: rawEv.repo ?? 'job',
          branch: rawEv.branch,
          resultLabel: rawEv.stateLabel ?? 'Selesai',
          resultTone: rawEv.stateTone ?? 'gray',
          sha: rawEv.sha ?? prev?.sha,
          url: rawEv.url ?? prev?.url,
          timestamp: rawEv.timestamp
        })
      }
    }

    const isKnownUnread = input.existingUnreadById.has(rawEv.id)
    const unread = isKnownUnread
      ? Boolean(input.existingUnreadById.get(rawEv.id))
      : input.baselineDone.has(rawEv.provider)

    correlatedEvents.push({
      ...rawEv,
      ticketKey: resolvedKey,
      unread,
      isBaseline: !isKnownUnread && !input.baselineDone.has(rawEv.provider),
      correlation
    })
  }

  // Second pass: ensure Jenkins vs GitLab mismatch is also flagged on Jenkins events if MR appeared after Jenkins in input order
  for (const ev of correlatedEvents) {
    if (ev.provider === 'jenkins' && ev.ticketKey && ev.correlation.status === 'cocok') {
      const mr = mrByTicket.get(ev.ticketKey)
      const mismatches: string[] = []
      if (mr) {
        if (mr.repo && ev.repo && !repoMatches(mr.repo, ev.repo)) {
          mismatches.push(`Repo build (${normalizeRepoName(ev.repo)}) berbeda dari MR (${normalizeRepoName(mr.repo)})`)
        }
        if (mr.sha && ev.sha && !shaMatches(mr.sha, ev.sha)) {
          mismatches.push(`SHA build (${normalizeSha(ev.sha).slice(0, 7)}) berbeda dari MR (${normalizeSha(mr.sha).slice(0, 7)})`)
        }
      }
      if (mismatches.length > 0) {
        ev.correlation = {
          status: 'tidak_cocok',
          reason: mismatches.join('; ') + '.',
          matchedBy: ev.correlation.matchedBy,
          candidateTicketKeys: [ev.ticketKey]
        }
        pushIssue(ev.ticketKey, ev.correlation)
      }
    }
  }

  // Attach synthetic ticket placeholders for correlated events whose ticket wasn't returned by Kerjan
  for (const ev of correlatedEvents) {
    if (!ev.ticketKey) continue
    if (!ticketMap.has(ev.ticketKey)) {
      ticketMap.set(ev.ticketKey, {
        key: ev.ticketKey,
        title: ev.title || `Aktivitas ${ev.ticketKey}`,
        state: ev.stateLabel || 'Terdeteksi',
        tone: ev.stateTone || 'gray',
        repo: ev.repo || '',
        follow: input.followedKeys.has(ev.ticketKey),
        correlation: ev.correlation,
        updatedAt: ev.timestamp
      })
    }
  }

  for (const [key, ticket] of ticketMap) {
    const mr = mrByTicket.get(key)
    const build = buildByTicket.get(key)
    if (mr) {
      ticket.mr = {
        iid: mr.iid,
        repo: mr.repo,
        targetBranch: mr.targetBranch,
        reviewLabel: mr.reviewLabel,
        reviewTone: mr.reviewTone,
        sha: mr.sha,
        url: mr.url
      }
      if (!ticket.repo && mr.repo) ticket.repo = mr.repo
      ticket.updatedAt = Math.max(ticket.updatedAt, mr.timestamp)
    }
    if (build) {
      ticket.build = {
        number: build.number,
        jobName: build.jobName,
        branch: build.branch,
        resultLabel: build.resultLabel,
        resultTone: build.resultTone,
        sha: build.sha,
        url: build.url
      }
      if (!ticket.repo && build.jobName) ticket.repo = build.jobName
      ticket.updatedAt = Math.max(ticket.updatedAt, build.timestamp)
    }
    const issues = ticketIssues.get(key)
    if (issues && issues.length > 0) {
      ticket.correlation = issues[0]
    }
  }

  const events = correlatedEvents.sort((a, b) => b.timestamp - a.timestamp)
  const tickets = Array.from(ticketMap.values()).sort((a, b) => b.updatedAt - a.updatedAt)

  return { tickets, events }
}

function collectEventKeys(
  ev: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>,
  ticketMap: Map<string, TicketRecord>
): string[] {
  const keys = new Set<string>()
  if (ev.ticketKey) keys.add(ev.ticketKey.toUpperCase())
  const haystack = [ev.title, ev.subtitle, ev.branch, ev.body].filter(Boolean).join(' ')
  for (const k of extractTicketKeys(haystack)) {
    // Keep if it exists in Kerjan OR if no explicit ticketKey was supplied
    if (ticketMap.size === 0 || ticketMap.has(k) || !ev.ticketKey) {
      keys.add(k)
    }
  }
  return Array.from(keys)
}

function findTicketsBySha(
  rawSha: string | undefined,
  mrEventsBySha: Array<{ sha: string; repo: string; ticketKey: string }>
): Array<{ repo: string; ticketKey: string }> {
  const normalized = normalizeSha(rawSha)
  if (!normalized) return []
  const byKey = new Map<string, { repo: string; ticketKey: string }>()
  for (const item of mrEventsBySha) {
    if (shaMatches(item.sha, normalized) && !byKey.has(item.ticketKey)) {
      byKey.set(item.ticketKey, { repo: item.repo, ticketKey: item.ticketKey })
    }
  }
  return Array.from(byKey.values())
}
