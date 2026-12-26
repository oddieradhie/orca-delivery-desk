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
