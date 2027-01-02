import type { ActivityEvent } from '../protocol'
import { safeDecodeSegment } from '../providers/jenkins'
import { redactSecrets, sanitizePersonName, truncateText } from './security'
import { formatEventTitle } from './ticketStatus'

// Desktop notification text (v0.3.10). Orca adds its own plugin label, so the title has no app name.
export const NOTIFY_TITLE_MAX = 120
export const NOTIFY_BODY_MAX = 160
const SEP = ' · '

// The ticket key as the panel shows it: the internal tracker prefix (JIRA:, LINEAR:, GH:) is dropped.
export function notificationTicketLabel(key: string | null | undefined): string {
  return String(key ?? '').trim().replace(/^(JIRA|LINEAR|GH):/i, '')
}

// The last part of the repo. An encoded Jenkins segment (demo-group%2Fdemo-api) is decoded first.
export function notificationRepoName(repo: string | null | undefined): string {
  const last = String(repo ?? '').trim().split('/').filter(Boolean).pop() ?? ''
  let decoded = safeDecodeSegment(last)
  // Double encoded (%252F): decode once more while an encoded slash remains.
  if (/%2F/i.test(decoded)) decoded = safeDecodeSegment(decoded)
  return (decoded.split('/').filter(Boolean).pop() ?? '').trim()
}

// "<ticket key> · <text>". The key stays whole; only the end of the text is cut.
function keyedLine(label: string, text: string, max: number): string {
  if (!label) return truncateText(text, max)
  const head = label
  if (!text) return head
  const room = Math.max(10, max - head.length - SEP.length)
  return `${head}${SEP}${truncateText(text, room)}`
}

export function notificationText(
  newEvents: ActivityEvent[],
  extraSecrets: readonly string[] = []
): { title: string; body: string } {
  const clean = (s: string) => redactSecrets(s, extraSecrets).trim()
  if (newEvents.length > 1) {
    const newest = newEvents.reduce((a, b) => (b.timestamp > a.timestamp ? b : a))
    return {
      title: `${newEvents.length} new activities`,
      body: keyedLine(clean(notificationTicketLabel(newest.ticketKey)), clean(formatEventTitle(newest)), NOTIFY_BODY_MAX)
    }
  }
  const ev = newEvents[0]
  if (!ev) return { title: '', body: '' }
  const label = clean(notificationTicketLabel(ev.ticketKey))
  const eventTitle = clean(formatEventTitle(ev)) || 'New activity'
  const repo = clean(notificationRepoName(ev.repo))
  const author = sanitizePersonName(ev.author, extraSecrets)
  // A part that is missing, or repeats the other part, is left out.
  const parts = [repo]
  if (author && author !== repo && author !== ev.repo) parts.push(author)
  return {
    title: keyedLine(label, eventTitle, NOTIFY_TITLE_MAX),
    body: truncateText(parts.filter(Boolean).join(SEP), NOTIFY_BODY_MAX)
  }
}
