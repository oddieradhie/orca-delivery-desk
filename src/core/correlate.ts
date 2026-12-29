import { PROVIDER_NAMES, type ActivityEvent, type CorrelationInfo, type ProviderId, type TicketRecord } from '../protocol'
import { canonicalTicketKey, nativeTrackerKey } from './keys'
import { isBeforeSeenUpTo } from './store'

// Jira and Linear events name their own ticket explicitly; GitHub only does so for issue/comment
// events carrying a namespaced GH:owner/repo#N key. GitHub PR/review/Actions events carry a plain
// guessed key and must resolve through nativeIndex, repo and SHA just like GitLab and Jenkins.
const GITHUB_ISSUE_KEY_REGEX = /^GH:[^/#\s]+\/[^/#\s]+#\d+$/i

function isExplicitTrackerEvent(ev: Pick<ActivityEvent, 'provider' | 'kind' | 'ticketKey'>): boolean {
  if (ev.provider === 'jira' || ev.provider === 'linear') return true
  if (ev.provider === 'github') {
    return (ev.kind === 'ticket' || ev.kind === 'comment') && GITHUB_ISSUE_KEY_REGEX.test(String(ev.ticketKey ?? '').trim())
  }
  return false
}

function isMrEvent(ev: Pick<ActivityEvent, 'provider' | 'kind'>): boolean {
  return (ev.provider === 'gitlab' || ev.provider === 'github') && ev.kind === 'mr'
}

function isMrOrReviewEvent(ev: Pick<ActivityEvent, 'provider' | 'kind'>): boolean {
  return (ev.provider === 'gitlab' || ev.provider === 'github') && (ev.kind === 'mr' || ev.kind === 'note')
}

function isBuildEvent(ev: Pick<ActivityEvent, 'provider' | 'kind'>): boolean {
  return ev.provider === 'jenkins' || (ev.provider === 'github' && ev.kind === 'build')
}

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

export function parseJenkinsFullNameFromEventId(id: string | undefined): string | null {
  if (!id || !id.startsWith('jenkins:build:')) return null
  const rest = id.slice('jenkins:build:'.length)
  const lastColon = rest.lastIndexOf(':')
  if (lastColon <= 0) return null
  const secondLastColon = rest.lastIndexOf(':', lastColon - 1)
  if (secondLastColon <= 0) return null
  const numPart = rest.slice(secondLastColon + 1, lastColon)
  if (!/^\d+$/.test(numPart)) return null
  const fullName = rest.slice(0, secondLastColon).trim()
  return fullName || null
}

export function eventBaselineScope(ev: Pick<ActivityEvent, 'provider' | 'repo' | 'kind'> & { id?: string }): string | null {
  if (ev.provider === 'jenkins') {
    const fullName = parseJenkinsFullNameFromEventId(ev.id)
    if (fullName) {
      const parts = fullName.split('/').map((p) => p.trim()).filter(Boolean)
      const folder = parts.length >= 2 ? parts.slice(0, -1).join('/') : fullName
      return `jenkins:folder:${folder.toLowerCase()}`
    }
    return ev.repo ? `jenkins:folder:${ev.repo.toLowerCase()}` : null
  }
  if (!ev.repo) return null
  if (ev.provider === 'github') {
    const feature = ev.kind === 'mr' || ev.kind === 'note' ? 'pulls' : ev.kind === 'build' ? 'actions' : 'issues'
    return `github:${ev.repo.toLowerCase()}:${feature}`
  }
  if (ev.provider === 'gitlab') {
    return `gitlab:${ev.repo.toLowerCase()}:mr`
  }
  return null
}

export interface CorrelateInput {
  rawTickets: Omit<TicketRecord, 'follow' | 'correlation'>[]
  rawEvents: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
  followedKeys: ReadonlySet<string>
  existingUnreadById: ReadonlyMap<string, boolean>
  baselineDone: ReadonlySet<string>
  baselineScopes?: ReadonlySet<string>
  scopedBaselineProviders?: ReadonlySet<ProviderId>
  seenUpTo?: Readonly<Partial<Record<ProviderId, Readonly<Record<string, number>>>>>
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
        reason: 'Primary Kerjan source.',
        matchedBy: ['key']
      }
    })
  }
  for (const ev of input.rawEvents) collectNs(ev.repo)

  const mrByTicket = new Map<
    string,
    {
      provider: ProviderId
      repo: string
      sha?: string
      iid: number
      sourceBranch?: string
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
      provider: ProviderId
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
    if (isMrEvent(ev)) {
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

    if ((rawEv.provider === 'kerjan' || isExplicitTrackerEvent(rawEv)) && resolvedKey) {
      correlation = {
        status: 'cocok',
        reason:
          rawEv.provider === 'kerjan'
            ? 'Recorded directly on the Kerjan ticket.'
            : `Recorded directly on the ${PROVIDER_NAMES[rawEv.provider]} ticket.`,
        matchedBy: ['key']
      }
    } else {
      const explicitKeys = collectEventKeys(rawEv, nativeIndex)
      const shaMatchesTickets = findTicketsBySha(rawEv.sha, mrEventsBySha)

      if (explicitKeys.length > 1) {
        resolvedKey = null
        correlation = {
          status: 'ambigu',
          reason: `The activity mentions several ticket keys (${explicitKeys.join(', ')}). Choose a source to check.`,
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
                `Repo name "${normalizeRepoName(rawEv.repo)}" is ambiguous across several namespaces`
              )
            } else if (cmp === 'mismatch') {
              mismatches.push(
                `Different repo (ticket: ${normalizeRepoPath(ticket.repo)}, source: ${normalizeRepoPath(rawEv.repo)})`
              )
            }
          }
          if (isBuildEvent(rawEv) && ticket.mr?.sha && rawEv.sha) {
            const mrLabel = ticket.mr.provider === 'github' ? 'PR' : 'MR'
            if (shaMatches(ticket.mr.sha, rawEv.sha)) {
              matchedBy.push('sha')
            } else {
              mismatches.push(
                `Different SHA (${mrLabel}: ${normalizeSha(ticket.mr.sha).slice(0, 7)}, build: ${normalizeSha(rawEv.sha).slice(0, 7)})`
              )
            }
          }
        }

        if (isBuildEvent(rawEv)) {
          const existingMr = mrByTicket.get(resolvedKey)
          if (existingMr) {
            const mrLabel = existingMr.provider === 'github' ? 'PR' : 'MR'
            const cmp = compareRepos(existingMr.repo, rawEv.repo, knownNamespacedPaths)
            if (cmp === 'mismatch') {
              const msg = `Build repo (${normalizeRepoPath(rawEv.repo)}) does not match ${mrLabel} (${normalizeRepoPath(existingMr.repo)})`
              if (!mismatches.includes(msg)) mismatches.push(msg)
            } else if (cmp === 'ambiguous') {
              const msg = `Build repo (${normalizeRepoPath(rawEv.repo)}) is ambiguous with ${mrLabel} (${normalizeRepoPath(existingMr.repo)})`
              if (!ambiguousReasons.includes(msg)) ambiguousReasons.push(msg)
            }
            if (existingMr.sha && rawEv.sha && !shaMatches(existingMr.sha, rawEv.sha)) {
              const msg = `Build SHA (${normalizeSha(rawEv.sha).slice(0, 7)}) does not match ${mrLabel} (${normalizeSha(existingMr.sha).slice(0, 7)})`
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
            reason: `Linked through key ${resolvedKey} (ticket is not in the Kerjan list yet).`,
            matchedBy
          }
        } else {
          correlation = {
            status: 'cocok',
            reason: `Linked through ${matchedBy.join(', ')}.`,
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
            reason: `SHA matches ${hit.ticketKey}, but the repo is different (${normalizeRepoPath(rawEv.repo)} vs ${normalizeRepoPath(hit.repo)}).`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation)
        } else if (cmp === 'ambiguous') {
          correlation = {
            status: 'ambigu',
            reason: `SHA matches ${hit.ticketKey}, but repo name "${normalizeRepoName(rawEv.repo)}" is ambiguous across several namespaces.`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation)
        } else {
          correlation = {
            status: 'cocok',
            reason: `Linked through SHA ${normalizeSha(rawEv.sha).slice(0, 7)}.`,
            matchedBy: cmp === 'match' ? ['sha', 'repo'] : ['sha']
          }
        }
      } else if (shaMatchesTickets.length > 1) {
        const cands = shaMatchesTickets.map((m) => m.ticketKey)
        resolvedKey = null
        correlation = {
          status: 'ambigu',
          reason: `SHA matches several tickets (${cands.join(', ')}).`,
          candidateTicketKeys: cands
        }
      } else {
        resolvedKey = null
        correlation = {
          status: 'belum_terhubung',
          reason: 'No ticket key or SHA matching an active ticket was found.'
        }
      }
    }

    if (resolvedKey && isMrOrReviewEvent(rawEv) && rawEv.mrIid) {
      const prev = mrByTicket.get(resolvedKey)
      if (!prev || rawEv.timestamp >= prev.timestamp) {
        const sameMr = Boolean(prev && prev.provider === rawEv.provider && prev.iid === rawEv.mrIid && prev.repo === (rawEv.repo ?? ''))
        const hasEventBranch = Boolean(rawEv.branch)
        mrByTicket.set(resolvedKey, {
          provider: rawEv.provider,
          iid: rawEv.mrIid,
          repo: rawEv.repo ?? '',
          // Always pair sourceBranch with targetBranch from the same event; never mix two MRs.
          sourceBranch: hasEventBranch ? rawEv.sourceBranch : (sameMr ? prev?.sourceBranch : undefined),
          targetBranch: hasEventBranch ? rawEv.branch! : (sameMr ? prev!.targetBranch : 'development'),
          reviewLabel: rawEv.stateLabel ?? (sameMr ? prev!.reviewLabel : 'Waiting for review'),
          reviewTone: rawEv.stateTone ?? (sameMr ? prev!.reviewTone : 'gray'),
          sha: rawEv.sha ?? (sameMr ? prev?.sha : undefined),
          url: rawEv.url ?? (sameMr ? prev?.url : undefined),
          timestamp: rawEv.timestamp
        })
      }
    }
    if (resolvedKey && isBuildEvent(rawEv) && rawEv.buildNumber) {
      const prev = buildByTicket.get(resolvedKey)
      if (!prev || rawEv.timestamp >= prev.timestamp) {
        buildByTicket.set(resolvedKey, {
          provider: rawEv.provider,
          number: rawEv.buildNumber,
          jobName: rawEv.repo ?? 'job',
          branch: rawEv.branch,
          resultLabel: rawEv.stateLabel ?? 'Done',
          resultTone: rawEv.stateTone ?? 'gray',
          sha: rawEv.sha ?? prev?.sha,
          url: rawEv.url ?? prev?.url,
          timestamp: rawEv.timestamp
        })
      }
    }

    const isKnownUnread = input.existingUnreadById.has(rawEv.id)
    const beforeSeenUpTo =
      !isKnownUnread &&
      input.seenUpTo !== undefined &&
      isBeforeSeenUpTo({ ticketKey: resolvedKey, repo: rawEv.repo, timestamp: rawEv.timestamp }, input.seenUpTo[rawEv.provider])
    const scopeKey = input.scopedBaselineProviders?.has(rawEv.provider) ? eventBaselineScope(rawEv) : null
    const providerBaselined =
      scopeKey !== null && input.baselineScopes
        ? input.baselineScopes.has(scopeKey)
        : input.baselineDone.has(rawEv.provider)
    const unread = rawEv.selfAuthored
      ? false
      : isKnownUnread
        ? Boolean(input.existingUnreadById.get(rawEv.id))
        : beforeSeenUpTo
          ? false
          : providerBaselined

    correlatedEvents.push({
      ...rawEv,
      ticketKey: resolvedKey,
      unread,
      isBaseline: !isKnownUnread && !beforeSeenUpTo && !providerBaselined,
      correlation
    })
  }

  // Second pass: catch Jenkins/GitHub Actions vs GitLab/GitHub PR mismatches when MR/PR appeared after build
  for (const ev of correlatedEvents) {
    if (isBuildEvent(ev) && ev.ticketKey && ev.correlation.status === 'cocok') {
      const mr = mrByTicket.get(ev.ticketKey)
      const mismatches: string[] = []
      const ambigs: string[] = []
      if (mr) {
        const mrLabel = mr.provider === 'github' ? 'PR' : 'MR'
        const cmp = compareRepos(mr.repo, ev.repo, knownNamespacedPaths)
        if (cmp === 'mismatch') {
          mismatches.push(`Build repo (${normalizeRepoPath(ev.repo)}) differs from ${mrLabel} (${normalizeRepoPath(mr.repo)})`)
        } else if (cmp === 'ambiguous') {
          ambigs.push(`Build repo (${normalizeRepoPath(ev.repo)}) is ambiguous against ${mrLabel} (${normalizeRepoPath(mr.repo)})`)
        }
        if (mr.sha && ev.sha && !shaMatches(mr.sha, ev.sha)) {
          mismatches.push(`Build SHA (${normalizeSha(ev.sha).slice(0, 7)}) differs from ${mrLabel} (${normalizeSha(mr.sha).slice(0, 7)})`)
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
        title: ev.title || `Activity ${ev.ticketKey}`,
        state: ev.stateLabel || 'Detected',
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
        provider: mr.provider,
        iid: mr.iid,
        repo: mr.repo,
        ...(mr.sourceBranch ? { sourceBranch: mr.sourceBranch } : {}),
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
        provider: build.provider,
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
  if (isExplicitTrackerEvent(ev) && ev.ticketKey) return [canonicalTicketKey(ev.ticketKey)]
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
