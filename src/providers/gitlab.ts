import type { ActivityEvent, BadgeTone, DeliverySettings, ProviderFetchResult } from '../protocol'
import { extractTicketKeys } from '../core/correlate'
import { redactSecrets, truncateText, validateExternalLink, validateServiceUrl } from '../core/security'
import { safeFetchText } from './http'

export interface GitLabProviderOptions {
  settings: DeliverySettings
  token: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  perProjectLimit?: number
}

interface GitLabMergeRequest {
  id?: number
  iid: number
  title?: string
  description?: string
  state?: string
  draft?: boolean
  work_in_progress?: boolean
  source_branch?: string
  target_branch?: string
  sha?: string
  diff_refs?: { head_sha?: string }
  web_url?: string
  updated_at?: string
  merged_at?: string
  created_at?: string
  author?: { name?: string; username?: string }
  references?: { full?: string }
}

interface GitLabNote {
  id: number
  body?: string
  system?: boolean
  author?: { name?: string; username?: string }
  created_at?: string
  updated_at?: string
}

interface GitLabApprovals {
  approved?: boolean
  approved_by?: Array<{ user?: { name?: string; username?: string } }>
}

export function parseScopeList(raw: string): string[] {
  return Array.from(
    new Set(
      String(raw ?? '')
        .split(/[\n,;]+/)
        .map((s) => s.trim().replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
    )
  )
}

export function validateGitLabConfig(settings: DeliverySettings, hasToken: boolean): { ok: boolean; reason?: string } {
  const urlCheck = validateServiceUrl(settings.gitlabUrl, {
    allowLocalHttp: settings.allowLocalHttp,
    allowPrivateHttp: settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok) return { ok: false, reason: urlCheck.error }
  const projects = parseScopeList(settings.gitlabProjects)
  if (projects.length === 0) {
    return { ok: false, reason: 'GitLab project scope is not set.' }
  }
  if (!hasToken) {
    return { ok: false, reason: 'The GitLab token is not saved in Orca secrets.' }
  }
  return { ok: true }
}

function mapReviewStatus(
  mr: GitLabMergeRequest,
  approvals: GitLabApprovals | null,
  notes: GitLabNote[]
): { label: string; tone: BadgeTone } {
  const state = (mr.state ?? '').toLowerCase()
  if (state === 'merged') return { label: 'Merged', tone: 'violet' }
  if (state === 'closed') return { label: 'Closed', tone: 'gray' }
  if (mr.draft || mr.work_in_progress) return { label: 'Draft', tone: 'gray' }

  if (approvals?.approved === true || (approvals?.approved_by && approvals.approved_by.length > 0)) {
    return { label: 'Approved', tone: 'green' }
  }
  const hasRevisionCue = notes.some(
    (n) => !n.system && /\b(revisi|perlu perbaikan|request(?:ed)? changes|ubah|tolong perbaiki|block(?:er)?)\b/i.test(n.body ?? '')
  )
  if (hasRevisionCue) return { label: 'Changes requested', tone: 'amber' }
  return { label: 'Waiting for review', tone: 'blue' }
}

function pickTimestamp(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function isUsefulNote(note: GitLabNote): boolean {
  const body = (note.body ?? '').trim()
  if (!body) return false
  if (!note.system) return true
  return /\b(approved|unapproved|merged|closed|reopened|requested review|marked this merge request as)\b/i.test(body)
}

export async function fetchGitLab(options: GitLabProviderOptions): Promise<ProviderFetchResult> {
  const urlCheck = validateServiceUrl(options.settings.gitlabUrl, {
    allowLocalHttp: options.settings.allowLocalHttp,
    allowPrivateHttp: options.settings.allowPrivateHttp,
    label: 'GitLab URL'
  })
  if (!urlCheck.ok || !urlCheck.url || !urlCheck.origin) {
    throw new Error(urlCheck.error ?? 'GitLab URL is not valid.')
  }
  const projects = parseScopeList(options.settings.gitlabProjects)
  if (projects.length === 0) {
    throw new Error('GitLab project scope is not set.')
  }
  const token = options.token?.trim()
  if (!token) {
    throw new Error('The GitLab token is not available in Orca secrets.')
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'PRIVATE-TOKEN': token
  }
  const extraSecrets = [token]
  const limit = Math.min(30, Math.max(1, options.perProjectLimit ?? 15))
  const events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[] = []
  const now = Date.now()

  for (const projectPath of projects) {
    const encodedProject = encodeURIComponent(projectPath)
    const mrUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=${limit}`
    const mrRes = await safeFetchText(mrUrl, {
      headers,
      expectedOrigin: urlCheck.origin,
      timeoutMs: options.timeoutMs ?? 12_000,
      extraSecrets,
      fetchImpl: options.fetchImpl
    })

    const mrs = JSON.parse(mrRes.text) as GitLabMergeRequest[]
    if (!Array.isArray(mrs)) continue

    for (const mr of mrs) {
      if (!mr || typeof mr.iid !== 'number') continue
      const sha = mr.sha ?? mr.diff_refs?.head_sha ?? undefined
      const repo = projectPath
      const targetBranch = mr.target_branch ?? 'main'
      const sourceBranch = mr.source_branch ?? ''
      const title = truncateText(redactSecrets(mr.title ?? `MR !${mr.iid}`, extraSecrets), 180)
      const author = redactSecrets(mr.author?.name ?? mr.author?.username ?? 'Reviewer', extraSecrets)
      const webUrl = validateExternalLink(mr.web_url)
      const updatedAt = pickTimestamp(mr.merged_at ?? mr.updated_at ?? mr.created_at, now)

      let approvals: GitLabApprovals | null = null
      try {
        const apprUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests/${mr.iid}/approvals`
        const apprRes = await safeFetchText(apprUrl, {
          headers,
          expectedOrigin: urlCheck.origin,
          timeoutMs: options.timeoutMs ?? 10_000,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        approvals = JSON.parse(apprRes.text) as GitLabApprovals
      } catch {
        // Approvals endpoint may return 403/404 on some tiers or scopes
      }

      let notes: GitLabNote[] = []
      try {
        const notesUrl = `${urlCheck.url}/api/v4/projects/${encodedProject}/merge_requests/${mr.iid}/notes?sort=desc&order_by=updated_at&per_page=10`
        const notesRes = await safeFetchText(notesUrl, {
          headers,
          expectedOrigin: urlCheck.origin,
          timeoutMs: options.timeoutMs ?? 10_000,
          extraSecrets,
          fetchImpl: options.fetchImpl
        })
        const parsedNotes = JSON.parse(notesRes.text)
        if (Array.isArray(parsedNotes)) {
          notes = (parsedNotes as GitLabNote[]).filter(isUsefulNote)
        }
      } catch {
        // Keep MR event even if notes call fails
      }

      const review = mapReviewStatus(mr, approvals, notes)
      const hintKeys = extractTicketKeys([title, sourceBranch, mr.description ?? ''].join(' '))
      const guessedKey = hintKeys.length === 1 ? hintKeys[0] : null
      const stateTitle =
        mr.state === 'merged'
          ? `MR !${mr.iid} merged`
          : mr.state === 'closed'
            ? `MR !${mr.iid} closed`
            : `MR !${mr.iid} · ${review.label}`

      events.push({
        id: `gitlab:mr:${projectPath}:${mr.iid}:${mr.state ?? 'opened'}:${(sha ?? '').slice(0, 12)}`,
        provider: 'gitlab',
        ticketKey: guessedKey,
        kind: 'mr',
        title: stateTitle,
        author,
        subtitle: `${projectPath} → ${targetBranch}`,
        body: truncateText(redactSecrets(`${title}${mr.description ? '\n' + mr.description : ''}`, extraSecrets), 1000),
        url: webUrl,
        repo,
        branch: targetBranch,
        sha,
        mrIid: mr.iid,
        stateLabel: review.label,
        stateTone: review.tone,
        timestamp: updatedAt
      })

      for (const note of notes.slice(0, 5)) {
        const noteAuthor = redactSecrets(note.author?.name ?? note.author?.username ?? 'Reviewer', extraSecrets)
        const noteBody = truncateText(redactSecrets(note.body ?? '', extraSecrets), 900)
        if (!noteBody) continue
        const noteTs = pickTimestamp(note.updated_at ?? note.created_at, updatedAt)
        const noteTitle = note.system
          ? 'Review update'
          : /\b(revisi|perlu perbaikan|request(?:ed)? changes|block)\b/i.test(noteBody)
            ? 'Changes requested'
            : /\b(lgtm|approved|disetujui|ok siap)\b/i.test(noteBody)
              ? 'Review approved'
              : `MR !${mr.iid} note`

        events.push({
          id: `gitlab:note:${projectPath}:${mr.iid}:${note.id}`,
          provider: 'gitlab',
          ticketKey: guessedKey,
          kind: 'note',
          title: noteTitle,
          author: noteAuthor,
          subtitle: `${noteAuthor} · MR !${mr.iid} · ${projectPath}`,
          body: noteBody,
          url: webUrl ? `${webUrl}#note_${note.id}` : undefined,
          repo,
          branch: targetBranch,
          sha,
          mrIid: mr.iid,
          stateLabel: review.label,
          stateTone: review.tone,
          timestamp: noteTs
        })
      }
    }
  }

  return { tickets: [], events }
}
