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

// v0.3.9: after a merge a build runs on the merge or squash commit, so an MR also carries those SHAs as extras.
// An extra SHA matches exactly like the head SHA, and only for the MR it belongs to.
export function mrShas(mr: { sha?: string; extraShas?: string[] }): string[] {
  return [mr.sha, ...(mr.extraShas ?? [])].filter((s): s is string => Boolean(s))
}

export function mrShaMatches(mr: { sha?: string; extraShas?: string[] }, buildSha: string | undefined | null): boolean {
  return mrShas(mr).some((s) => shaMatches(s, buildSha))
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

// v0.3.9: a Jenkins multibranch folder can name the repo in one encoded segment, such as
// ci/dev/new/demo-group%2Fbackend%2Fdemo-api (also double encoded, %252F). Invalid encoding names no repo.
function jenkinsEncodedRepoPaths(repo: string): string[] {
  const paths: string[] = []
  for (const segment of repo.split('/')) {
    if (!/%(25)?2F/i.test(segment)) continue
    try {
      let decoded = decodeURIComponent(segment)
      if (/%2F/i.test(decoded)) decoded = decodeURIComponent(decoded)
      paths.push(normalizeRepoPath(decoded))
    } catch {
      continue
    }
  }
  return paths
}

// The repo as text for a reason: a Jenkins job's encoded segment shows its decoded path (team-a/demo-api).
function eventRepoText(ev: Pick<ActivityEvent, 'provider' | 'repo'>): string {
  const decoded = ev.provider === 'jenkins' ? jenkinsEncodedRepoPaths(String(ev.repo ?? ''))[0] : undefined
  return decoded ?? normalizeRepoPath(ev.repo)
}

// Same-timestamp MR events: a fixed order (lower iid, then repo, then higher event id, so a review beats its PR),
// so the result never depends on event order.
function mrEventWins(
  ev: { timestamp: number; mrIid?: number; repo?: string; id: string },
  prev: { timestamp: number; iid: number; repo: string; eventId?: string }
): boolean {
  if (ev.timestamp !== prev.timestamp) return ev.timestamp > prev.timestamp
  const iid = ev.mrIid ?? 0
  if (iid !== prev.iid) return iid < prev.iid
  const repo = ev.repo ?? ''
  if (repo !== prev.repo) return repo < prev.repo
  return ev.id > (prev.eventId ?? '')
}

// Compare an event's repo with an MR or ticket repo. For a Jenkins build, its decoded encoded segment is compared with
// the normal rules (a bare name matches, and stays ambiguous when several namespaces share it). Otherwise compareRepos.
export function compareEventRepo(
  ev: Pick<ActivityEvent, 'provider' | 'repo'>,
  otherRepo: string | undefined | null,
  knownNamespacedPaths: ReadonlySet<string> = new Set()
): RepoCompareResult {
  if (ev.provider === 'jenkins' && otherRepo) {
    const results = jenkinsEncodedRepoPaths(String(ev.repo ?? '')).map((p) => compareRepos(otherRepo, p, knownNamespacedPaths))
    if (results.includes('match')) return 'match'
    if (results.includes('ambiguous')) return 'ambiguous'
  }
  return compareRepos(otherRepo, ev.repo, knownNamespacedPaths)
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

// One MR of a ticket as a build sees it (v0.3.9). A ticket can have several MRs; each is one candidate.
interface MrCandidate {
  provider: ProviderId
  repo: string
  iid: number
  sha?: string
  extraShas?: string[]
  timestamp: number
}

// A SHA from an MR: the head (`head`) or a merge or squash commit (extra).
interface ShaEntry {
  sha: string
  repo: string
  ticketKey: string
  head: boolean
}

interface ShaHit {
  ticketKey: string
  repos: string[]
}

interface IssueRecord {
  info: CorrelationInfo
  timestamp: number
  id: string
}

// A build fits an MR when its repo and SHA both agree. A missing repo or SHA is no evidence against the MR. An MR with no
// SHA clears a build only when no other MR of the same repo has a SHA that could disagree.
function buildFitsMr(ev: ActivityEvent, mr: MrCandidate, candidates: MrCandidate[], known: ReadonlySet<string>): boolean {
  const cmp = compareEventRepo(ev, mr.repo, known)
  if (cmp === 'mismatch' || cmp === 'ambiguous') return false
  if (!ev.sha) return true
  if (mrShas(mr).length > 0) return mrShaMatches(mr, ev.sha)
  return !candidates.some((m) => mrShas(m).length > 0 && compareEventRepo(ev, m.repo, known) === 'match')
}

// One build against every MR of its ticket. One MR that fits both repo and SHA clears it. Otherwise the closest MR is
// named: one in the same repo first, one with a SHA next, then the newest. The ticket repo counts only with no MR at all.
function buildProblem(
  ev: ActivityEvent,
  ticket: TicketRecord | undefined,
  mrs: MrCandidate[],
  known: ReadonlySet<string>
): { status: 'tidak_cocok' | 'ambigu'; reason: string } | null {
  const candidates: MrCandidate[] = ticket?.mr
    ? [...mrs, { provider: ticket.mr.provider ?? 'gitlab', repo: ticket.mr.repo, iid: ticket.mr.iid, sha: ticket.mr.sha, extraShas: ticket.mr.extraShas, timestamp: 0 }]
    : mrs
  if (candidates.length === 0) {
    if (!ticket?.repo || !ev.repo) return null
    const cmp = compareEventRepo(ev, ticket.repo, known)
    if (cmp === 'mismatch') {
      return { status: 'tidak_cocok', reason: `Different repo (ticket: ${normalizeRepoPath(ticket.repo)}, source: ${eventRepoText(ev)}).` }
    }
    if (cmp === 'ambiguous') {
      return { status: 'ambigu', reason: `Repo name "${eventRepoText(ev)}" is ambiguous across several namespaces.` }
    }
    return null
  }
  if (candidates.some((mr) => buildFitsMr(ev, mr, candidates, known))) return null

  const sameRepo = candidates.filter((mr) => compareEventRepo(ev, mr.repo, known) === 'match')
  const pool = sameRepo.length > 0 ? sameRepo : candidates
  const closest = [...pool].sort(
    (a, b) =>
      (ev.sha ? Number(mrShas(b).length > 0) - Number(mrShas(a).length > 0) : 0) ||
      b.timestamp - a.timestamp ||
      b.iid - a.iid ||
      a.repo.localeCompare(b.repo)
  )[0]
  const label = closest.provider === 'github' ? 'PR' : 'MR'
  const problems: string[] = []
  let status: 'tidak_cocok' | 'ambigu' = 'ambigu'
  const cmp = compareEventRepo(ev, closest.repo, known)
  if (cmp === 'mismatch') {
    problems.push(`Build repo (${eventRepoText(ev)}) does not match ${label} (${normalizeRepoPath(closest.repo)})`)
    status = 'tidak_cocok'
  } else if (cmp === 'ambiguous') {
    problems.push(`Build repo (${eventRepoText(ev)}) is ambiguous with ${label} (${normalizeRepoPath(closest.repo)})`)
  }
  if (ev.sha && mrShas(closest).length > 0 && !mrShaMatches(closest, ev.sha)) {
    const head = closest.sha ?? mrShas(closest)[0] ?? ''
    problems.push(`Build SHA (${normalizeSha(ev.sha).slice(0, 7)}) does not match ${label} (${normalizeSha(head).slice(0, 7)})`)
    status = 'tidak_cocok'
  }
  if (problems.length === 0) return { status: 'tidak_cocok', reason: 'No MR of this ticket matches the build.' }
  return { status, reason: problems.join('; ') + '.' }
}

// The repo compare for a SHA match on one ticket. Several MRs of the ticket can hold the SHA: any one matching wins.
function combineRepoCompare(ev: Pick<ActivityEvent, 'provider' | 'repo'>, repos: string[], known: ReadonlySet<string>): RepoCompareResult {
  const results = repos.map((r) => compareEventRepo(ev, r, known))
  return (['match', 'ambiguous', 'mismatch'] as const).find((s) => results.includes(s)) ?? 'unknown'
}

// The ticket banner: tidak_cocok before ambigu, then the newest event, then the event id. Never the event order.
function pickTicketIssue(issues: IssueRecord[]): CorrelationInfo {
  const rank = (s: string) => (s === 'tidak_cocok' ? 0 : s === 'ambigu' ? 1 : 2)
  const sorted = [...issues].sort(
    (a, b) =>
      rank(a.info.status) - rank(b.info.status) ||
      b.timestamp - a.timestamp ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
  return sorted[0].info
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
  for (const ev of input.rawEvents) {
    collectNs(ev.repo)
    // A Jenkins job's encoded repo (ci/team-a%2Fdemo-api) names a namespace too.
    if (ev.provider === 'jenkins') for (const p of jenkinsEncodedRepoPaths(String(ev.repo ?? ''))) collectNs(p)
  }

  // The newest MR (from MR, note or review events) per ticket, shown on the ticket and used as the fallback MR.
  const mrByTicket = new Map<
    string,
    {
      provider: ProviderId
      repo: string
      sha?: string
      extraShas?: string[]
      iid: number
      sourceBranch?: string
      targetBranch: string
      reviewLabel: string
      reviewTone: TicketRecord['tone']
      url?: string
      timestamp: number
      eventId: string
    }
  >()
  // Every MR of a ticket, one entry per MR (provider, repo, iid), from MR events only, for the build checks.
  const mrCandidates = new Map<string, Map<string, MrCandidate>>()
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

  const mrEventsBySha: ShaEntry[] = []
  for (const ev of input.rawEvents) {
    if (isMrEvent(ev)) {
      const keys = collectEventKeys(ev, nativeIndex)
      if (keys.length === 1) {
        if (ev.sha) mrEventsBySha.push({ sha: ev.sha, repo: ev.repo ?? '', ticketKey: keys[0], head: true })
        for (const sha of ev.extraShas ?? []) mrEventsBySha.push({ sha, repo: ev.repo ?? '', ticketKey: keys[0], head: false })
      }
    }
  }

  const correlatedEvents: ActivityEvent[] = []
  const ticketIssues = new Map<string, IssueRecord[]>()
  // MR and review events linked through their ticket key: checked against ticket.repo after every MR is known.
  const keyLinkedMrIds = new Set<string>()

  const pushIssue = (ticketKey: string, info: CorrelationInfo, ev: { timestamp: number; id: string }) => {
    const list = ticketIssues.get(ticketKey) ?? []
    list.push({ info, timestamp: ev.timestamp, id: ev.id })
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
      const shaHits = findTicketsBySha(rawEv.sha, mrEventsBySha)

      if (explicitKeys.length > 1) {
        resolvedKey = null
        correlation = {
          status: 'ambigu',
          reason: `The activity mentions several ticket keys (${explicitKeys.join(', ')}). Choose a source to check.`,
          candidateTicketKeys: explicitKeys
        }
      } else if (explicitKeys.length === 1) {
        resolvedKey = explicitKeys[0]
        if (isMrOrReviewEvent(rawEv)) keyLinkedMrIds.add(rawEv.id)
        const ticket = ticketMap.get(resolvedKey)
        const matchedBy: Array<'key' | 'repo' | 'sha'> = ['key']
        const mismatches: string[] = []
        const ambiguousReasons: string[] = []

        if (ticket?.repo && rawEv.repo) {
          const cmp = compareEventRepo(rawEv, ticket.repo, knownNamespacedPaths)
          if (cmp === 'match') {
            matchedBy.push('repo')
          } else if (!isBuildEvent(rawEv) && !isMrOrReviewEvent(rawEv)) {
            // Builds and MR/review events are checked in the second pass, against all MRs of the ticket.
            if (cmp === 'ambiguous') {
              ambiguousReasons.push(`Repo name "${eventRepoText(rawEv)}" is ambiguous across several namespaces`)
            } else if (cmp === 'mismatch') {
              mismatches.push(`Different repo (ticket: ${normalizeRepoPath(ticket.repo)}, source: ${eventRepoText(rawEv)})`)
            }
          }
        }
        if (ticket && isBuildEvent(rawEv) && ticket.mr && mrShaMatches(ticket.mr, rawEv.sha)) {
          matchedBy.push('sha')
        }

        if (mismatches.length > 0) {
          correlation = {
            status: 'tidak_cocok',
            reason: mismatches.join('; ') + '.',
            matchedBy,
            candidateTicketKeys: [resolvedKey]
          }
          pushIssue(resolvedKey, correlation, rawEv)
        } else if (ambiguousReasons.length > 0) {
          correlation = {
            status: 'ambigu',
            reason: ambiguousReasons.join('; ') + '.',
            matchedBy,
            candidateTicketKeys: [resolvedKey]
          }
          pushIssue(resolvedKey, correlation, rawEv)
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
      } else if (shaHits.length === 1) {
        const hit = shaHits[0]
        resolvedKey = hit.ticketKey
        const cmp = combineRepoCompare(rawEv, hit.repos, knownNamespacedPaths)
        if (cmp === 'mismatch') {
          correlation = {
            status: 'tidak_cocok',
            reason: `SHA matches ${hit.ticketKey}, but the repo is different (${eventRepoText(rawEv)} vs ${normalizeRepoPath(hit.repos[0])}).`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation, rawEv)
        } else if (cmp === 'ambiguous') {
          correlation = {
            status: 'ambigu',
            reason: `SHA matches ${hit.ticketKey}, but repo name "${eventRepoText(rawEv)}" is ambiguous across several namespaces.`,
            matchedBy: ['sha'],
            candidateTicketKeys: [hit.ticketKey]
          }
          pushIssue(resolvedKey, correlation, rawEv)
        } else {
          correlation = {
            status: 'cocok',
            reason: `Linked through SHA ${normalizeSha(rawEv.sha).slice(0, 7)}.`,
            matchedBy: cmp === 'match' ? ['sha', 'repo'] : ['sha']
          }
        }
      } else if (shaHits.length > 1) {
        const cands = shaHits.map((m) => m.ticketKey)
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
      if (!prev || mrEventWins(rawEv, { timestamp: prev.timestamp, iid: prev.iid, repo: prev.repo, eventId: prev.eventId })) {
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
          extraShas: rawEv.extraShas ?? (sameMr ? prev?.extraShas : undefined),
          url: rawEv.url ?? (sameMr ? prev?.url : undefined),
          timestamp: rawEv.timestamp,
          eventId: rawEv.id
        })
      }
    }
    // Only MR events define an MR's SHA, so a review commit never stands in for the MR head.
    if (resolvedKey && isMrEvent(rawEv) && rawEv.mrIid) {
      const byMr = mrCandidates.get(resolvedKey) ?? new Map<string, MrCandidate>()
      const identity = `${rawEv.provider}|${eventRepoText(rawEv)}|${rawEv.mrIid}`
      const prevMr = byMr.get(identity)
      if (!prevMr || rawEv.timestamp >= prevMr.timestamp) {
        byMr.set(identity, {
          provider: rawEv.provider,
          repo: rawEv.repo ?? '',
          iid: rawEv.mrIid,
          sha: rawEv.sha,
          extraShas: rawEv.extraShas,
          timestamp: rawEv.timestamp
        })
      }
      mrCandidates.set(resolvedKey, byMr)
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

  // Second pass, once every MR of every ticket is known (so event order cannot change the result).
  // (a) MR and review events linked by key: not flagged against ticket.repo when another MR of the ticket is in it.
  for (const ev of correlatedEvents) {
    if (!ev.ticketKey || !keyLinkedMrIds.has(ev.id) || ev.correlation.status !== 'cocok') continue
    const key = ev.ticketKey
    const ticket = ticketMap.get(key)
    if (!ticket?.repo || !ev.repo) continue
    const cmp = compareEventRepo(ev, ticket.repo, knownNamespacedPaths)
    if (cmp === 'match') continue
    const mrs = Array.from(mrCandidates.get(key)?.values() ?? [])
    if (mrs.some((m) => compareRepos(ticket.repo, m.repo, knownNamespacedPaths) === 'match')) continue
    let status: 'tidak_cocok' | 'ambigu' | null = null
    let reason = ''
    if (cmp === 'mismatch') {
      status = 'tidak_cocok'
      reason = `Different repo (ticket: ${normalizeRepoPath(ticket.repo)}, source: ${eventRepoText(ev)}).`
    } else if (cmp === 'ambiguous') {
      status = 'ambigu'
      reason = `Repo name "${eventRepoText(ev)}" is ambiguous across several namespaces.`
    }
    if (!status) continue
    ev.correlation = { status, reason, matchedBy: ev.correlation.matchedBy, candidateTicketKeys: [key] }
    pushIssue(key, ev.correlation, ev)
  }

  // (b) Builds: against every MR of the ticket. With no MR event, the MR from a note or review still names the repo
  // (v0.3.8 behaviour); its SHA is not used, because a review commit is not the MR head.
  for (const ev of correlatedEvents) {
    if (!isBuildEvent(ev) || !ev.ticketKey || ev.correlation.status !== 'cocok') continue
    const key = ev.ticketKey
    const mrs = Array.from(mrCandidates.get(key)?.values() ?? [])
    const noted = mrByTicket.get(key)
    const list: MrCandidate[] =
      mrs.length === 0 && noted
        ? [{ provider: noted.provider, repo: noted.repo, iid: noted.iid, timestamp: noted.timestamp }]
        : mrs
    const problem = buildProblem(ev, ticketMap.get(key), list, knownNamespacedPaths)
    if (!problem) continue
    ev.correlation = {
      status: problem.status,
      reason: problem.reason,
      matchedBy: ev.correlation.matchedBy,
      candidateTicketKeys: [key]
    }
    pushIssue(key, ev.correlation, ev)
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
        ...(mr.extraShas?.length ? { extraShas: mr.extraShas } : {}),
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
      ticket.correlation = pickTicketIssue(issues)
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

// Tickets whose MR SHA matches the build. A head SHA outranks a merge or squash SHA: extras count only when no head matches.
function findTicketsBySha(rawSha: string | undefined, entries: ShaEntry[]): ShaHit[] {
  const normalized = normalizeSha(rawSha)
  if (!normalized) return []
  const hits = entries.filter((e) => shaMatches(e.sha, normalized))
  const pool = hits.some((e) => e.head) ? hits.filter((e) => e.head) : hits
  const byKey = new Map<string, string[]>()
  for (const e of pool) byKey.set(e.ticketKey, [...(byKey.get(e.ticketKey) ?? []), e.repo].sort())
  return Array.from(byKey, ([ticketKey, repos]) => ({ ticketKey, repos })).sort((a, b) => a.ticketKey.localeCompare(b.ticketKey))
}
