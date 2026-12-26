import type { BadgeTone, ProviderId, TicketStatusBucket } from '../protocol'
import { providerOfTicketKey } from './keys'

const REVIEW_NAME_REGEX = /(?:^|[\s_-])(review|in[\s_-]?review|qa|uat|verif\w*|testing)(?:$|[\s_-])/i

export function mapTicketBucket(input: {
  key?: string
  provider?: ProviderId
  state: string
  statusCategory?: string
}): TicketStatusBucket {
  const provider = input.provider ?? (input.key ? providerOfTicketKey(input.key) : undefined)
  const rawState = String(input.state ?? '').trim()
  const normState = rawState.toLowerCase().replace(/[\s-]+/g, '_')
  const cat = String(input.statusCategory ?? '').trim().toLowerCase()

  if (provider === 'jira' && cat) {
    if (cat === 'done') return 'done'
    if (cat === 'indeterminate') return REVIEW_NAME_REGEX.test(rawState) ? 'review' : 'in_progress'
    if (cat === 'new' || cat === 'to do' || cat === 'todo') return 'todo'
  }

  if (provider === 'linear' && cat) {
    if (cat === 'completed') return 'done'
    if (cat === 'canceled') return 'other'
    if (cat === 'started') return REVIEW_NAME_REGEX.test(rawState) ? 'review' : 'in_progress'
    if (cat === 'unstarted' || cat === 'backlog' || cat === 'triage') return 'todo'
  }

  if (provider === 'github' && cat) {
    if (cat === 'closed') return 'done'
    if (cat === 'open') return REVIEW_NAME_REGEX.test(rawState) ? 'review' : 'todo'
  }

  // Fallback by status string (used by Kerjan and legacy stored tickets without statusCategory).
  if (/^(done|closed|resolved|released|completed)$/.test(normState)) return 'done'
  if (REVIEW_NAME_REGEX.test(rawState)) return 'review'
  if (/^(in_progress|doing|active|dev|development|started)$/.test(normState)) return 'in_progress'
  if (/^(todo|to_do|not_started|open|backlog|new|planned|triage|unstarted)$/.test(normState)) return 'todo'
  return 'other'
}

export function bucketOrder(bucket: TicketStatusBucket): number {
  if (bucket === 'in_progress') return 0
  if (bucket === 'review') return 1
  if (bucket === 'todo') return 2
  if (bucket === 'other') return 3
  return 4
}

export function bucketTone(bucket: TicketStatusBucket): BadgeTone {
  if (bucket === 'done') return 'green'
  if (bucket === 'review') return 'amber'
  if (bucket === 'in_progress') return 'blue'
  return 'gray'
}

export function bucketLabel(bucket: TicketStatusBucket): string {
  if (bucket === 'in_progress') return 'In progress'
  if (bucket === 'review') return 'Review'
  if (bucket === 'todo') return 'To do'
  if (bucket === 'done') return 'Done'
  return 'Other'
}

const STATUS_ACRONYMS = new Set(['qa', 'uat', 'pr', 'mr', 'ci'])

const KNOWN_STATUS_LABELS: Record<string, string> = {
  inprogress: 'In progress',
  in_progress: 'In progress',
  todo: 'To do',
  to_do: 'To do',
  done: 'Done',
  inreview: 'In review',
  in_review: 'In review',
  review: 'Review',
  notstarted: 'Not started',
  not_started: 'Not started',
  qa: 'QA',
  uat: 'UAT',
  doing: 'Doing',
  active: 'Active',
  dev: 'Dev',
  development: 'Development',
  started: 'Started',
  closed: 'Closed',
  resolved: 'Resolved',
  released: 'Released',
  completed: 'Completed',
  open: 'Open',
  backlog: 'Backlog',
  new: 'New',
  planned: 'Planned',
  triage: 'Triage',
  unstarted: 'Unstarted',
  canceled: 'Canceled',
  cancelled: 'Cancelled',
  not_built: 'Not built',
  timed_out: 'Timed out',
  action_required: 'Action required'
}

export function isMachineStyleValue(raw: string): boolean {
  if (!raw) return false
  if (raw.includes('_')) return /[a-zA-Z]/.test(raw)
  if (!/^[a-zA-Z0-9-]+$/.test(raw) || !/[a-zA-Z]/.test(raw)) return false
  return raw === raw.toLowerCase() || raw === raw.toUpperCase()
}

export function formatStatusLabel(raw: string | null | undefined, fallback = ''): string {
  const s = String(raw ?? '').trim()
  if (!s) return fallback
  if (!isMachineStyleValue(s)) return s
  const key = s.toLowerCase().replace(/[\s_-]+/g, '_')
  if (Object.prototype.hasOwnProperty.call(KNOWN_STATUS_LABELS, key)) {
    return KNOWN_STATUS_LABELS[key]
  }
  const words = s
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => {
      const lw = w.toLowerCase()
      return STATUS_ACRONYMS.has(lw) ? lw.toUpperCase() : lw
    })
  const first = words[0]
  if (first && !STATUS_ACRONYMS.has(first.toLowerCase())) {
    words[0] = first.charAt(0).toUpperCase() + first.slice(1)
  }
  return words.join(' ')
}

export function formatStatusSuffix(raw: string | null | undefined): string {
  const label = formatStatusLabel(raw)
  if (!label) return ''
  return label
    .split(' ')
    .map((w) => (STATUS_ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w.toLowerCase()))
    .join(' ')
}

export function formatFieldLabel(raw: string | null | undefined): string {
  return formatStatusLabel(raw)
}

export function formatEventTitle(ev: { kind?: string; title?: string }): string {
  const title = String(ev?.title ?? '')
  if (!title) return ''
  if (ev.kind === 'status') {
    const mColon = /^Status:\s+(.+)$/.exec(title)
    if (mColon) return `Status: ${formatStatusLabel(mColon[1])}`
    const mChanged = /^Changed\s+(.+)$/.exec(title)
    if (mChanged) return `Changed ${formatFieldLabel(mChanged[1])}`
    const mPlain = /^Status\s+(?!changed\b)(.+)$/.exec(title)
    if (mPlain) return `Status ${formatStatusLabel(mPlain[1])}`
  }
  if (ev.kind === 'build') {
    const mBuild = /^(.*#\d+)\s+(NOT_BUILT|action_required|timed_out|[a-z]+_[a-z_]+|[A-Z][A-Z_]{2,})$/.exec(title)
    if (mBuild) return `${mBuild[1]} ${formatStatusSuffix(mBuild[2])}`
  }
  return title
}

export function formatEventSubtitle(ev: {
  kind?: string
  title?: string
  subtitle?: string
  ticketKey?: string | null
  stateLabel?: string
}): string {
  const sub = String(ev?.subtitle ?? '')
  if (!sub || ev.kind !== 'status') return sub
  const mFieldArrow = /^([^:]+):\s*(.+)\s+→\s+(.+)$/.exec(sub)
  if (mFieldArrow) {
    return `${formatFieldLabel(mFieldArrow[1])}: ${mFieldArrow[2]} → ${mFieldArrow[3]}`
  }
  const mStatusArrow = /^(.+)\s+→\s+(.+)$/.exec(sub)
  if (mStatusArrow) {
    return `${formatStatusLabel(mStatusArrow[1])} → ${formatStatusLabel(mStatusArrow[2])}`
  }
  const mKeyVal = /^([^·]+?)\s*·\s*(.+)$/.exec(sub)
  if (mKeyVal) {
    const left = mKeyVal[1].trim()
    const right = mKeyVal[2].trim()
    if (ev.stateLabel && right === ev.stateLabel) {
      return `${left} · ${formatStatusLabel(right)}`
    }
    if (ev.ticketKey && left === ev.ticketKey && String(ev.title ?? '').startsWith('Changed ')) {
      return `${left} · ${formatFieldLabel(right)}`
    }
  }
  return sub
}

export function formatEventBody(ev: { kind?: string; provider?: string; body?: string }): string {
  const body = String(ev?.body ?? '')
  if (!body) return body
  if (ev.kind === 'build' && ev.provider === 'github') {
    return body.replace(/^Conclusion: (.+)$/m, (_, c: string) => `Conclusion: ${formatStatusLabel(c)}`)
  }
  if (ev.kind !== 'status' || ev.provider !== 'kerjan') return body
  const nlIdx = body.indexOf('\n')
  const firstLine = nlIdx >= 0 ? body.slice(0, nlIdx) : body
  const rest = nlIdx >= 0 ? body.slice(nlIdx) : ''

  const mStatusChanged = /^Status changed from (.+) to (.+)\.$/.exec(firstLine)
  if (mStatusChanged) {
    return `Status changed from ${formatStatusLabel(mStatusChanged[1])} to ${formatStatusLabel(mStatusChanged[2])}.${rest}`
  }
  const mTicketStatus = /^Ticket status: (.+)\.$/.exec(firstLine)
  if (mTicketStatus) {
    return `Ticket status: ${formatStatusLabel(mTicketStatus[1])}.${rest}`
  }
  const mFieldBoth = /^Changed ([^\s]+) from (.+) to (.+)\.$/.exec(firstLine)
  if (mFieldBoth) {
    return `Changed ${formatFieldLabel(mFieldBoth[1])} from ${mFieldBoth[2]} to ${mFieldBoth[3]}.${rest}`
  }
  const mFieldTo = /^Changed ([^\s]+) to (.+)\.$/.exec(firstLine)
  if (mFieldTo) {
    return `Changed ${formatFieldLabel(mFieldTo[1])} to ${mFieldTo[2]}.${rest}`
  }
  const mFieldFrom = /^Changed ([^\s]+) from (.+)\.$/.exec(firstLine)
  if (mFieldFrom) {
    return `Changed ${formatFieldLabel(mFieldFrom[1])} from ${mFieldFrom[2]}.${rest}`
  }
  const mFieldOnly = /^Changed ([^\s]+)\.$/.exec(firstLine)
  if (mFieldOnly) {
    return `Changed ${formatFieldLabel(mFieldOnly[1])}.${rest}`
  }
  return body
}
