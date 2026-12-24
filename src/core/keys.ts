import type { ProviderId } from '../protocol'

// Ticket keys from trackers that share Kerjan's key shape (ABC-12) are namespaced so that
// Jira, Linear and Kerjan can never collide. GitHub issues are keyed by repo + number,
// which also keeps them apart from pull requests (PRs are never imported).
export function jiraTicketKey(nativeKey: string): string {
  return `JIRA:${nativeKey.trim().toUpperCase()}`
}

export function linearTicketKey(identifier: string): string {
  return `LINEAR:${identifier.trim().toUpperCase()}`
}

export function githubTicketKey(repo: string, issueNumber: number): string {
  return canonicalTicketKey(`GH:${repo}#${issueNumber}`)
}

// The single normaliser for every ticket key: follow, send, link lookup, removal, persistence and
// migration all go through it. GitHub repo paths are case-insensitive, so they are lowercased
// (the #number stays as written); Kerjan, Jira and Linear identifiers are upper-cased.
export function canonicalTicketKey(key: string): string {
  const k = String(key ?? '').trim()
  if (k.startsWith('GH:')) {
    const body = k.slice('GH:'.length)
    const hash = body.lastIndexOf('#')
    const repo = hash < 0 ? body : body.slice(0, hash)
    return `GH:${repo.toLowerCase()}${hash < 0 ? '' : body.slice(hash)}`
  }
  if (k.startsWith('JIRA:')) return `JIRA:${k.slice('JIRA:'.length).toUpperCase()}`
  if (k.startsWith('LINEAR:')) return `LINEAR:${k.slice('LINEAR:'.length).toUpperCase()}`
  return k.toUpperCase()
}

export function providerOfTicketKey(key: string): ProviderId {
  if (key.startsWith('JIRA:')) return 'jira'
  if (key.startsWith('LINEAR:')) return 'linear'
  if (key.startsWith('GH:')) return 'github'
  return 'kerjan'
}

// Native Jira/Linear identifier (e.g. ABC-12) used to match plain key mentions in other sources.
export function nativeTrackerKey(key: string): string | null {
  if (key.startsWith('JIRA:')) return key.slice('JIRA:'.length)
  if (key.startsWith('LINEAR:')) return key.slice('LINEAR:'.length)
  return null
}
