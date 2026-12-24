import { PROVIDER_NAMES, type ActivityEvent, type CorrelationInfo, type ProviderId, type TicketRecord } from '../protocol'
import { canonicalTicketKey, nativeTrackerKey } from './keys'

// Jira, Linear and GitHub events name their own ticket explicitly; they are never matched by text.
const EXPLICIT_TRACKERS: ReadonlySet<ProviderId> = new Set<ProviderId>(['jira', 'linear', 'github'])

// L1: Match ticket keys case-insensitively and normalize to UPPERCASE
const TICKET_KEY_REGEX = /\b([A-Za-z][A-Za-z0-9]{1,9}-\d{1,6})\b/g
const SHA_HEX_REGEX = /^[0-9a-f]{7,40}$/i

export function extractTicketKeys(text: string): string[] {
  const found = new Set<string>()
  const input = String(text ?? '')
  for (const match of input.matchAll(TICKET_KEY_REGEX)) {
    const key = match[1].toUpperCase()
    // Skip common non-ticket prefixes like HTTP-200, UTF-8, ISO-8601, SHA-256
    if (/^(HTTP|UTF|ISO|SHA|TLS|SSL|RFC|CVE|ERR|MD|AES|RSA|V|RC)-\d+$/i.test(key)) continue
    found.add(key)
  }
  return Array.from(found)
}

export function normalizeRepoPath(raw: string | undefined | null): string {
  const s = String(raw ?? '').trim().toLowerCase()
  if (!s) return ''
  return s
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/^https?:\/\/[^/]+\//, '')
    .replace(/^ssh:\/\/[^/]+\//, '')
    .replace(/^git@[^:]+:/, '')
    .replace(/^\/+|\/+$/g, '')
}

export function normalizeRepoName(raw: string | undefined | null): string {
  const path = normalizeRepoPath(raw)
  if (!path) return ''
  const parts = path.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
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

export type RepoCompareResult = 'match' | 'mismatch' | 'ambiguous' | 'unknown'

// L1: Preserve full namespaced repo paths; never silently treat `team-a/api` and `team-b/api` as equal,
// and never guess when a bare repo name matches multiple distinct namespaced paths.
export function compareRepos(
  a: string | undefined | null,
  b: string | undefined | null,
  knownNamespacedPaths: ReadonlySet<string> = new Set()
): RepoCompareResult {
  const pa = normalizeRepoPath(a)
  const pb = normalizeRepoPath(b)
  if (!pa || !pb) return 'unknown'
  if (pa === pb) return 'match'

  const aHasNs = pa.includes('/')
  const bHasNs = pb.includes('/')
  // Different explicit namespaces never match
  if (aHasNs && bHasNs) return 'mismatch'

  const bare = aHasNs ? pb : pa
  const namespaced = aHasNs ? pa : pb
  const nsBase = normalizeRepoName(namespaced)
  if (nsBase !== bare) return 'mismatch'

  // Check whether bare name is ambiguous across multiple known namespaced repos
  const matchingNs = new Set<string>([namespaced])
  for (const known of knownNamespacedPaths) {
    const kp = normalizeRepoPath(known)
    if (kp.includes('/') && normalizeRepoName(kp) === bare) {
      matchingNs.add(kp)
    }
  }
  if (matchingNs.size > 1) return 'ambiguous'
  return 'match'
}

export function repoMatches(
  a: string | undefined | null,
  b: string | undefined | null,
  knownNamespacedPaths: ReadonlySet<string> = new Set()
): boolean {
  return compareRepos(a, b, knownNamespacedPaths) === 'match'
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
  const knownNamespacedPaths = new Set<string>()
  // Native identifier (ABC-12) -> every ticket key that uses it: the Kerjan ticket keeps the plain key,
  // Jira/Linear tickets are reached through their namespaced key. A plain mention resolves only through
  // this index, so one match is attached and two or more are ambiguous. Unknown mentions are never guessed.
  const nativeIndex = new Map<string, string[]>()
  const indexNative = (key: string, native: string | null) => {
    if (!native) return
    const list = nativeIndex.get(native) ?? []
    if (!list.includes(key)) list.push(key)
    nativeIndex.set(native, list)
  }
  for (const t of input.rawTickets) {
    const key = canonicalTicketKey(t.key)
    indexNative(key, nativeTrackerKey(key) ?? (key.includes(':') ? null : key))
  }
  for (const ev of input.rawEvents) {
    if (!ev.ticketKey) continue
    const key = canonicalTicketKey(ev.ticketKey)
    indexNative(key, nativeTrackerKey(key))
  }
  const collectNs = (repo: string | undefined | null) => {
    const p = normalizeRepoPath(repo)
    if (p.includes('/')) knownNamespacedPaths.add(p)
  }

  for (const t of input.rawTickets) {
    const key = canonicalTicketKey(t.key)
    collectNs(t.repo)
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
  for (const ev of input.rawEvents) collectNs(ev.repo)

  const mrByTicket = new Map<
    string,
    {
      repo: string
      sha?: string
      iid: number
      targetBranch: string
      reviewLabel: string
      reviewTone: TicketRecord['tone']
      url?: string
      timestamp: number
    }
  >()
  const buildByTicket = new Map<
    string,
    {
      sha?: string
      number: number
      jobName: string
      branch?: string
      resultLabel: string
      resultTone: TicketRecord['tone']
      url?: string
      timestamp: number
    }
  >()

  const mrEventsBySha: Array<{ sha: string; repo: string; ticketKey: string }> = []
  for (const ev of input.rawEvents) {
    if (ev.provider === 'gitlab' && ev.kind === 'mr') {
      const keys = collectEventKeys(ev, nativeIndex)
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
    let resolvedKey: string | null = rawEv.ticketKey ? canonicalTicketKey(rawEv.ticketKey) : null

    if ((rawEv.provider === 'kerjan' || EXPLICIT_TRACKERS.has(rawEv.provider)) && resolvedKey) {
      correlation = {
        status: 'cocok',
        reason:
          rawEv.provider === 'kerjan'
            ? 'Tercatat langsung pada tiket Kerjan.'
            : `Tercatat langsung pada tiket ${PROVIDER_NAMES[rawEv.provider]}.`,
        matchedBy: ['key']
      }
    } else {
      const explicitKeys = collectEventKeys(rawEv, nativeIndex)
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
        const ambiguousReasons: string[] = []

        if (ticket) {
          if (ticket.repo && rawEv.repo) {
            const cmp = compareRepos(ticket.repo, rawEv.repo, knownNamespacedPaths)
            if (cmp === 'match') {
              matchedBy.push('repo')
            } else if (cmp === 'ambiguous') {
              ambiguousReasons.push(
                `Nama repo "${normalizeRepoName(rawEv.repo)}" ambigu terhadap beberapa namespace`
              )
            } else if (cmp === 'mismatch') {
              mismatches.push(
                `Repo berbeda (tiket: ${normalizeRepoPath(ticket.repo)}, sumber: ${normalizeRepoPath(rawEv.repo)})`
              )
            }
          }
          if (rawEv.provider === 'jenkins' && ticket.mr?.sha && rawEv.sha) {
            if (shaMatches(ticket.mr.sha, rawEv.sha)) {
              matchedBy.push('sha')
            } else {
              mismatches.push(
                `SHA berbeda (MR: ${normalizeSha(ticket.mr.sha).slice(0, 7)}, build: ${normalizeSha(rawEv.sha).slice(0, 7)})`
              )
            }
          }
        }

        if (rawEv.provider === 'jenkins') {
          const existingMr = mrByTicket.get(resolvedKey)
          if (existingMr) {
            const cmp = compareRepos(existingMr.repo, rawEv.repo, knownNamespacedPaths)
            if (cmp === 'mismatch') {
              const msg = `Repo build (${normalizeRepoPath(rawEv.repo)}) tidak cocok dengan MR (${normalizeRepoPath(existingMr.repo)})`
              if (!mismatches.includes(msg)) mismatches.push(msg)
            } else if (cmp === 'ambiguous') {
              const msg = `Repo build (${normalizeRepoPath(rawEv.repo)}) ambigu dengan MR (${normalizeRepoPath(existingMr.repo)})`
              if (!ambiguousReasons.includes(msg)) ambiguousReasons.push(msg)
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
        } else if (ambiguousReasons.length > 0) {
          correlation = {
            status: 'ambigu',
            reason: ambiguousReasons.join('; ') + '.',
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
        const cmp = compareRepos(hit.repo, rawEv.repo, knownNamespacedPaths)
        if (cmp === 'mismatch') {
          correlation = {
            status: 'tidak_cocok',
            reason: `SHA cocok dengan ${hit.ticketKey}, tetapi repo berbeda (${normalizeRepoPath(rawEv.repo)} vs ${normalizeRepoPath(hit.repo)}).`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation)
        } else if (cmp === 'ambiguous') {
          correlation = {
            status: 'ambigu',
            reason: `SHA cocok dengan ${hit.ticketKey}, tetapi nama repo "${normalizeRepoName(rawEv.repo)}" ambigu terhadap beberapa namespace.`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation)
        } else {
          correlation = {
            status: 'cocok',
            reason: `Terhubung melalui SHA ${normalizeSha(rawEv.sha).slice(0, 7)}.`,
            matchedBy: cmp === 'match' ? ['sha', 'repo'] : ['sha']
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

  // Second pass: catch Jenkins vs GitLab mismatches when MR appeared after Jenkins in input order
  for (const ev of correlatedEvents) {
    if (ev.provider === 'jenkins' && ev.ticketKey && ev.correlation.status === 'cocok') {
      const mr = mrByTicket.get(ev.ticketKey)
      const mismatches: string[] = []
      const ambigs: string[] = []
      if (mr) {
        const cmp = compareRepos(mr.repo, ev.repo, knownNamespacedPaths)
        if (cmp === 'mismatch') {
          mismatches.push(`Repo build (${normalizeRepoPath(ev.repo)}) berbeda dari MR (${normalizeRepoPath(mr.repo)})`)
        } else if (cmp === 'ambiguous') {
          ambigs.push(`Repo build (${normalizeRepoPath(ev.repo)}) ambigu terhadap MR (${normalizeRepoPath(mr.repo)})`)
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
      } else if (ambigs.length > 0) {
        ev.correlation = {
          status: 'ambigu',
          reason: ambigs.join('; ') + '.',
          matchedBy: ev.correlation.matchedBy,
          candidateTicketKeys: [ev.ticketKey]
        }
        pushIssue(ev.ticketKey, ev.correlation)
      }
    }
  }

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
  nativeIndex: ReadonlyMap<string, string[]>
): string[] {
  // Explicit tracker events keep their own key.
  if (EXPLICIT_TRACKERS.has(ev.provider) && ev.ticketKey) return [canonicalTicketKey(ev.ticketKey)]
  // Every other key, including a plain key the provider guessed (ticketKey), is resolved only through the
  // native index. A key that matches nothing adds no candidate, so no fictitious ticket is created.
  const haystack = [ev.title, ev.subtitle, ev.branch, ev.body].filter(Boolean).join(' ')
  const raw = [ev.ticketKey, ...extractTicketKeys(haystack)].filter((k): k is string => Boolean(k))
  const keys = new Set<string>()
  for (const r of raw) {
    const key = canonicalTicketKey(r)
    const native = nativeTrackerKey(key) ?? (key.includes(':') ? null : key)
    if (!native) continue
    for (const candidate of nativeIndex.get(native) ?? []) keys.add(candidate)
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
