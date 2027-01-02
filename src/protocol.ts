export const APP_ID = 'delivery-desk'
export const APP_BRAND = 'Delivery Desk'
export const APP_VERSION = '0.3.10'
export const APP_VERSION_LABEL = 'v0.3.10'

export type ProviderId = 'kerjan' | 'gitlab' | 'jenkins' | 'jira' | 'linear' | 'github'
export const PROVIDER_IDS: readonly ProviderId[] = ['kerjan', 'gitlab', 'jenkins', 'jira', 'linear', 'github']
export type PollIntervalSec = 30 | 60 | 180
export type BadgeTone = 'blue' | 'red' | 'green' | 'amber' | 'gray' | 'violet'
export type TicketStatusBucket = 'todo' | 'in_progress' | 'review' | 'done' | 'other'
export type CorrelationStatus = 'cocok' | 'tidak_cocok' | 'ambigu' | 'belum_terhubung'
export type ProviderHealthState =
  | 'ok'
  | 'ready'
  | 'error'
  | 'backoff'
  | 'polling'
  | 'disabled'
  | 'unconfigured'
  | 'demo'

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  kerjan: 'Kerjan',
  gitlab: 'GitLab',
  jenkins: 'Jenkins',
  jira: 'Jira',
  linear: 'Linear',
  github: 'GitHub'
}

export const SECRET_KEYS: Record<ProviderId, string> = {
  kerjan: 'kerjan.token',
  gitlab: 'gitlab.token',
  jenkins: 'jenkins.token',
  jira: 'jira.token',
  linear: 'linear.token',
  github: 'github.token'
}

export const ALLOWED_INTERVALS: readonly PollIntervalSec[] = [30, 60, 180]

export interface CorrelationInfo {
  status: CorrelationStatus
  reason: string
  candidateTicketKeys?: string[]
  matchedBy?: Array<'key' | 'repo' | 'sha'>
}

export interface ActivityEvent {
  id: string
  provider: ProviderId
  ticketKey: string | null
  kind: 'ticket' | 'comment' | 'status' | 'mr' | 'note' | 'build'
  title: string
  author: string
  subtitle: string
  body: string
  logSnippet?: string
  url?: string
  repo?: string
  sha?: string
  // v0.3.9: merge or squash commit SHAs of this MR, matched like the head SHA.
  extraShas?: string[]
  branch?: string
  sourceBranch?: string
  mrIid?: number
  buildNumber?: number
  stateLabel?: string
  stateTone?: BadgeTone
  timestamp: number
  unread: boolean
  isBaseline?: boolean
  selfAuthored?: boolean
  correlation: CorrelationInfo
}

export interface TicketRecord {
  key: string
  title: string
  state: string
  statusCategory?: string
  statusBucket?: TicketStatusBucket
  provider?: ProviderId
  tone: BadgeTone
  repo: string
  url?: string
  assignee?: string
  creator?: string
  follow: boolean
  mr?: {
    provider?: ProviderId
    iid: number
    repo: string
    sourceBranch?: string
    targetBranch: string
    reviewLabel: string
    reviewTone: BadgeTone
    sha?: string
    extraShas?: string[]
    url?: string
  }
  build?: {
    provider?: ProviderId
    number: number
    jobName: string
    branch?: string
    resultLabel: string
    resultTone: BadgeTone
    sha?: string
    url?: string
  }
  correlation: CorrelationInfo
  updatedAt: number
}

export interface TicketOrcaLink {
  id: string
  ticketKey: string
  kind: 'bot' | 'agent'
  targetId: string
  targetName: string
  chatId?: string
  chatTitle?: string
  messageId?: string
  recipients?: string[]
  targetConfirmed?: boolean
  workspaceId?: string
  workspaceName?: string
  workspaceHost?: string
  workspacePath?: string
  workspaceBranch?: string | null
  linkedAt: number
}

export interface ProviderHealth {
  provider: ProviderId
  state: ProviderHealthState
  lastAttemptAt: number | null
  lastSuccessAt: number | null
  nextRetryAt: number | null
  consecutiveErrors: number
  lastError: string | null
  notice?: string | null
  baselineDone: boolean
  itemCount: number
}

export interface DeliverySettings {
  pollIntervalSec: PollIntervalSec
  demoMode: boolean
  allowLocalHttp: boolean
  allowPrivateHttp: boolean
  desktopNotifications: boolean
  fetchBuildLogs: boolean
  allowTicketWrites: boolean
  checkForUpdates: boolean
  kerjanEnabled: boolean
  kerjanUrl: string
  kerjanProject: string
  gitlabEnabled: boolean
  gitlabUrl: string
  gitlabProjects: string
  jenkinsEnabled: boolean
  jenkinsUrl: string
  jenkinsJobs: string
  jenkinsUsername: string
  jenkinsBuildFolders: string
  jiraEnabled: boolean
  jiraUrl: string
  jiraEmail: string
  jiraProjects: string
  linearEnabled: boolean
  linearTeams: string
  githubEnabled: boolean
  githubRepos: string
  githubIssuesEnabled: boolean
  githubPullsEnabled: boolean
  githubActionsEnabled: boolean
}

export const DEFAULT_SETTINGS: DeliverySettings = {
  pollIntervalSec: 60,
  demoMode: false,
  allowLocalHttp: false,
  allowPrivateHttp: false,
  desktopNotifications: false,
  fetchBuildLogs: false,
  allowTicketWrites: false,
  checkForUpdates: true,
  kerjanEnabled: false,
  kerjanUrl: '',
  kerjanProject: '',
  gitlabEnabled: false,
  gitlabUrl: 'https://gitlab.com',
  gitlabProjects: '',
  jenkinsEnabled: false,
  jenkinsUrl: '',
  jenkinsJobs: '',
  jenkinsUsername: '',
  jenkinsBuildFolders: '',
  jiraEnabled: false,
  jiraUrl: '',
  jiraEmail: '',
  jiraProjects: '',
  linearEnabled: false,
  linearTeams: '',
  githubEnabled: false,
  githubRepos: '',
  githubIssuesEnabled: true,
  githubPullsEnabled: false,
  githubActionsEnabled: false
}

export interface SecretStatus {
  protection: 'os-keyring' | 'unavailable'
  configured: Record<ProviderId, boolean>
}

export interface UpdateAvailableInfo {
  version: string
  tag: string
  url: string
}

export interface AppSnapshot {
  version: string
  versionLabel: string
  brand: string
  mode: 'live' | 'demo'
  revision: number
  settings: DeliverySettings
  paused: boolean
  polling: boolean
  nextPollAt: number | null
  lastPollAt: number | null
  unreadCount: number
  events: ActivityEvent[]
  tickets: TicketRecord[]
  links: Record<string, TicketOrcaLink[]>
  providers: Record<ProviderId, ProviderHealth>
  secretStatus: SecretStatus
  recentNotifications: ActivityEvent[]
  updateAvailable?: UpdateAvailableInfo
  truncated?: boolean
  truncatedNotice?: string
}

export interface StateChangedSignal {
  mode: 'live' | 'demo'
  revision: number
  unreadCount: number
  lastPollAt: number | null
  polling: boolean
}

export interface ProviderFetchResult {
  tickets: Omit<TicketRecord, 'follow' | 'correlation'>[]
  events: Omit<ActivityEvent, 'unread' | 'isBaseline' | 'correlation'>[]
  partial?: boolean
  polledRepos?: string[]
  activeRepos?: string[]
  failedFeatures?: Array<{ repo: string; kinds: ActivityEvent['kind'][] }>
  completedScopes?: string[]
  retainedTicketKeys?: string[]
  baselineComplete?: boolean
  notice?: string | null
}

export interface GitLabProjectSummary {
  id: number
  pathWithNamespace: string
  name: string
  webUrl?: string
}

export interface GitLabActionInput {
  gitlabUrl?: string
  gitlabProjects?: string
  allowLocalHttp?: boolean
  allowPrivateHttp?: boolean
  refresh?: boolean
}

export interface GitLabTestResult {
  ok: boolean
  demo?: boolean
  code?: 'missing_token' | 'url_changed' | 'invalid_url' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  username?: string
  message: string
}

export interface GitLabDiscoverResult {
  ok: boolean
  demo?: boolean
  code?: 'missing_token' | 'url_changed' | 'invalid_url' | 'invalid_scope' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  source?: 'membership' | 'scope'
  projects: GitLabProjectSummary[]
  truncated: boolean
  fromCache?: boolean
  message: string
}

export interface GitHubRepoSummary {
  id: number
  fullName: string
  name: string
  private?: boolean
  webUrl?: string
}

export interface GitHubDiscoverInput {
  githubRepos?: string
  refresh?: boolean
}

export interface GitHubTestResult {
  ok: boolean
  demo?: boolean
  code?: 'missing_token' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  username?: string
  message: string
}

export interface GitHubDiscoverResult {
  ok: boolean
  demo?: boolean
  code?: 'missing_token' | 'invalid_scope' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'failed'
  source?: 'user_repos' | 'scope'
  repos: GitHubRepoSummary[]
  truncated: boolean
  fromCache?: boolean
  message: string
}

export interface OrcaBotSummary {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  hasHome: boolean
}

export interface OrcaBotChatSummary {
  id: string
  title: string
  lastActivityAt: number
  home: boolean
  closed: boolean
  lastAsked?: string
}

export interface OrcaAgentSummary {
  id: string
  name: string
}

export interface OrcaWorkspaceSummary {
  id: string
  name: string
  kind: 'worktree' | 'folder'
  hostId: string
  path: string
  branch: string | null
}

export interface RuntimeCapabilities {
  orcaVersion: string | null
  botListAvailable: boolean
  botChatsAvailable: boolean
  botChatsNewAvailable: boolean
  orchestrationSendAvailable: boolean
  sendNewChatRequiresSenderIdentity: boolean
  hasSenderIdentity: boolean
  workspaceListAvailable: boolean
  agentLaunchAvailable: boolean
  agentInstalledAvailable: boolean
  notes: string[]
}

export interface OrcaDestinations {
  bots: OrcaBotSummary[]
  agents: OrcaAgentSummary[]
  workspaces: OrcaWorkspaceSummary[]
  capabilities: RuntimeCapabilities
  warnings: string[]
}

export interface SendToOrcaInput {
  mode: 'bot' | 'agent'
  ticketKey: string
  eventId: string
  targetId: string
  targetName: string
  chatId?: string
  chatMode?: 'existing' | 'new' | 'home'
  confirmHome?: boolean
  chatTitle?: string
  workspaceId?: string
  workspaceName?: string
  workspaceHost?: string
  workspacePath?: string
  workspaceBranch?: string | null
  subject: string
  message: string
  demoMode?: boolean
  requestId?: string
}

export interface SendToOrcaResult {
  ok: boolean
  status: 'sent' | 'unsupported' | 'failed' | 'demo_simulated'
  uncertain?: boolean
  reason?: string
  copyPrompt: string
  messageId?: string
  recipients?: string[]
  targetConfirmed?: boolean
  link?: TicketOrcaLink
}

export interface SecretSaveInput {
  provider: ProviderId
  token: string
  targetUrl?: string
  allowLocalHttp?: boolean
  allowPrivateHttp?: boolean
}

export interface SecretSaveResult {
  ok: boolean
  code?: 'secrets_unavailable' | 'invalid_input' | 'failed'
  message: string
  secretStatus?: SecretStatus
}

export interface SettingsUpdateResult {
  ok: boolean
  message?: string
  snapshot: AppSnapshot
}

export interface ProviderPollResult {
  ok: boolean
  code?: 'invalid_provider' | 'busy' | 'disabled' | 'unconfigured' | 'failed' | 'demo'
  message?: string
  snapshot: AppSnapshot
}

export type WorkViewKind = 'board' | 'sprint' | 'backlog'
export type WorkSourceId = 'kerjan' | 'jira' | 'linear' | 'github'
export const WORK_SOURCE_IDS: readonly WorkSourceId[] = ['kerjan', 'jira', 'linear', 'github']

export interface WorkSprint {
  id: string
  name: string
  state: 'active' | 'future' | 'closed' | 'unknown'
  startDate?: string
  endDate?: string
  goal?: string
  team?: string
}

export interface WorkTicketRow {
  key: string
  title: string
  state: string
  statusBucket: TicketStatusBucket
  provider: WorkSourceId
  tone: BadgeTone
  url?: string
  assignee?: string
  creator?: string
  sprintId?: string
  kind?: string
  storyKey?: string
  updatedAt: number
  assignedToMe?: boolean
}

export interface WorkSourceResult {
  provider: WorkSourceId
  status: 'ok' | 'disabled' | 'unconfigured' | 'error' | 'rate_limited' | 'unsupported'
  message?: string
  notice?: string
  sprints: WorkSprint[]
  selectedSprintId?: string
  sprintProgress?: { done: number; total: number; partial?: boolean }
  tickets: WorkTicketRow[]
  totalCount: number
  truncated: boolean
}

export interface WorkViewRequest {
  view: WorkViewKind
  source?: WorkSourceId | 'all'
  sprintId?: string
  assignedToMe?: boolean
  force?: boolean
}

export interface WorkViewResponse {
  view: WorkViewKind
  source: WorkSourceId | 'all'
  assignedToMe: boolean
  generatedAt: number
  sources: WorkSourceResult[]
  sprints: WorkSprint[]
  selectedSprintId?: string
  sprintProgress?: { done: number; total: number; partial?: boolean }
  tickets: WorkTicketRow[]
  totalCount: number
  truncated: boolean
  truncationNotice?: string
}

export type WritableProviderId = 'kerjan' | 'jira' | 'linear'
export const WRITABLE_PROVIDER_IDS: readonly WritableProviderId[] = ['kerjan', 'jira', 'linear']

export interface TicketWriteStatusOption {
  id: string
  label: string
  category?: 'todo' | 'in_progress' | 'review' | 'done' | 'other'
  confirmFinal?: boolean
  requiresExtraFields?: boolean
  blockedReason?: string
}

export interface TicketAssigneeOption {
  id: string
  name: string
}

export interface TicketWriteSnapshot {
  key: string
  provider: WritableProviderId
  title: string
  description: string
  descriptionEditable: boolean
  descriptionBlockedReason?: string
  state: string
  estimate: number | string | null
  estimateSupported: boolean
  estimateAllowClear?: boolean
  estimateLabel?: string
  estimateFieldId?: string
  assigneeId: string | null
  assigneeName?: string
  assigneeSupported: boolean
  unassignAllowed: boolean
  kind?: string
  url?: string
  updatedAt?: number
}

export interface TicketWriteMeta {
  ok: boolean
  binding?: string
  code?: 'writes_disabled' | 'unsupported_provider' | 'invalid_input' | 'unconfigured' | 'binding_error' | 'not_found' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'error'
  message?: string
  ticket?: TicketWriteSnapshot
  canChangeStatus: boolean
  statusBlockedReason?: string
  statusOptions: TicketWriteStatusOption[]
  canComment: boolean
  canEdit: boolean
  assignees: TicketAssigneeOption[]
  mode: 'live' | 'demo'
}

export interface TicketStatusInput {
  provider: WritableProviderId
  ticketKey: string
  binding: string
  statusId: string
  confirmFinal?: boolean
}

export interface TicketCommentInput {
  provider: WritableProviderId
  ticketKey: string
  binding: string
  body: string
}

export interface TicketEditFields {
  title?: string
  description?: string
  estimate?: number | string | null
  assigneeId?: string | null
}

export interface TicketEditConflict {
  field: keyof TicketEditFields
  label: string
  expected: string
  current: string
  yours: string
}

export interface TicketEditInput {
  provider: WritableProviderId
  ticketKey: string
  binding: string
  expected: TicketEditFields
  changes: TicketEditFields
  forceOverwrite?: boolean
}

export interface TicketWriteResult {
  ok: boolean
  code?:
    | 'writes_disabled'
    | 'unsupported_provider'
    | 'invalid_input'
    | 'busy'
    | 'binding_mismatch'
    | 'unconfigured'
    | 'unauthorized'
    | 'forbidden'
    | 'not_found'
    | 'conflict'
    | 'validation'
    | 'rate_limited'
    | 'unknown'
    | 'partial'
    | 'error'
  message: string
  ticket?: TicketWriteSnapshot
  savedFields?: Array<keyof TicketEditFields>
  failedFields?: Array<{ field: keyof TicketEditFields; message: string }>
  conflicts?: TicketEditConflict[]
  statusOptions?: TicketWriteStatusOption[]
  writtenEventIds?: string[]
}

// --- Read-only full ticket detail (v0.3.2) ---

export type TicketDetailSourceId = 'kerjan' | 'jira' | 'linear' | 'github'

export interface TicketDetailComment {
  id: string
  author: string
  createdAt: number | null
  body: string
  url?: string
}

export interface TicketDetailRequest {
  ticketKey: string
  provider?: TicketDetailSourceId
  force?: boolean
}

export interface TicketDetailResponse {
  ok: boolean
  mode: 'live' | 'demo'
  ticketKey: string
  provider: TicketDetailSourceId
  description?: string
  comments?: TicketDetailComment[]
  totalComments?: number
  truncated?: boolean
  truncatedMessage?: string
  sourceUrl?: string
  commentsReadOnly?: boolean
  commentsReadOnlyReason?: string
  updatedAt?: number | null
  /** Display name, null when the source says unassigned, missing when unknown. */
  assignee?: string | null
  /** Display name of the ticket creator, missing when unknown. */
  creator?: string
  message?: string
}

// --- Read-only cross-source ticket search (v0.3.5) ---

export type TicketSearchSourceId = 'kerjan' | 'jira' | 'linear' | 'github'
export const TICKET_SEARCH_SOURCE_IDS: readonly TicketSearchSourceId[] = ['kerjan', 'jira', 'linear', 'github']

export interface TicketSearchRequest {
  query: string
  force?: boolean
}

export interface TicketSearchRow {
  key: string
  displayKey: string
  title: string
  state: string
  statusBucket: TicketStatusBucket
  tone: BadgeTone
  provider: TicketSearchSourceId
  kind?: string
  repo?: string
  assignee?: string
  url?: string
  updatedAt: number
}

export interface TicketSearchSourceResult {
  provider: TicketSearchSourceId
  status: 'ok' | 'disabled' | 'unconfigured' | 'error' | 'rate_limited'
  message?: string
  notice?: string
  totalCount?: number
  truncated: boolean
}

export interface TicketSearchResponse {
  query: string
  mode: 'live' | 'demo'
  generatedAt: number
  sources: TicketSearchSourceResult[]
  tickets: TicketSearchRow[]
  totalCount?: number
  truncated: boolean
  notice?: string
}

// --- Optional Jenkins "Build now" (v0.3.7) ---

export interface JenkinsBuildParameterDef {
  name: string
  type:
    | 'BooleanParameterDefinition'
    | 'ChoiceParameterDefinition'
    | 'StringParameterDefinition'
    | 'TextParameterDefinition'
  description: string
  choices?: string[]
  defaultValue: boolean | string
}

export interface JenkinsBuildFormRequest {
  eventId: string
}

export interface JenkinsBuildFormResult {
  ok: boolean
  canBuild: boolean
  mode: 'live' | 'demo'
  code?: string
  message?: string
  formId?: string
  jobPath?: string
  decodedJobPath?: string
  jobDisplayName?: string
  branch?: string
  isRunning?: boolean
  isProduction?: boolean
  parameters?: JenkinsBuildParameterDef[]
  openInJenkinsUrl?: string
}

// --- Jenkins build stages and failure excerpt (v0.3.8) ---

export interface JenkinsBuildInsightRequest {
  eventId: string
}

export interface JenkinsBuildStage {
  id: string
  name: string
  status: string
  durationMillis: number | null
}

export interface JenkinsBuildExcerpt {
  source: 'failed-stage' | 'log-tail' | 'log-head'
  stageName?: string
  lines: string[]
  partial?: boolean
}

export interface JenkinsBuildInsightResult {
  ok: boolean
  mode: 'live' | 'demo'
  code?: string
  message?: string
  eventId?: string
  buildNumber?: number
  result?: string | null
  running?: boolean
  stages?: { items: JenkinsBuildStage[]; total: number; hidden: number }
  stagesUnavailable?: boolean
  stagesError?: string
  excerpt?: JenkinsBuildExcerpt
  excerptError?: string
  openInJenkinsUrl?: string
}

export interface JenkinsBuildStartRequest {
  formId: string
  values: Record<string, boolean | string>
  confirmJobName?: string
}

export interface JenkinsBuildStartResult {
  ok: boolean
  mode: 'live' | 'demo'
  status?: 'queued' | 'started'
  code?: string
  message: string
  queueId?: string
  buildNumber?: number
  openInJenkinsUrl?: string
}

declare module 'orca' {
  interface PluginRequests {
    'delivery.getState': { input?: undefined; output: AppSnapshot }
    'delivery.pollNow': { input?: undefined; output: AppSnapshot }
    'delivery.pollProvider': { input: { provider: ProviderId }; output: ProviderPollResult }
    'delivery.setPaused': { input: { paused: boolean }; output: AppSnapshot }
    'delivery.setInterval': { input: { intervalSec: PollIntervalSec }; output: AppSnapshot }
    'delivery.markRead': { input: { eventId: string }; output: AppSnapshot }
    'delivery.markAllRead': { input?: undefined; output: AppSnapshot }
    'delivery.toggleFollow': { input: { ticketKey: string }; output: AppSnapshot }
    'delivery.updateSettings': { input: Partial<DeliverySettings>; output: SettingsUpdateResult }
    'delivery.testGitLab': { input: GitLabActionInput | undefined; output: GitLabTestResult }
    'delivery.discoverGitLabProjects': { input: GitLabActionInput | undefined; output: GitLabDiscoverResult }
    'delivery.testGitHub': { input?: undefined; output: GitHubTestResult }
    'delivery.discoverGitHubRepos': { input: GitHubDiscoverInput | undefined; output: GitHubDiscoverResult }
    'delivery.saveSecret': { input: SecretSaveInput; output: SecretSaveResult }
    'delivery.deleteSecret': { input: { provider: ProviderId }; output: SecretSaveResult }
    'delivery.listDestinations': { input?: undefined; output: OrcaDestinations }
    'delivery.listBotChats': {
      input: { botName: string }
      output: { ok: boolean; chats: OrcaBotChatSummary[]; reason?: string; canCreateNew: boolean; newChatReason?: string }
    }
    'delivery.sendToOrca': { input: SendToOrcaInput; output: SendToOrcaResult }
    'delivery.removeLink': { input: { ticketKey: string; linkId: string }; output: AppSnapshot }
    'delivery.getWorkView': { input: WorkViewRequest; output: WorkViewResponse }
    'delivery.getTicketDetail': { input: TicketDetailRequest; output: TicketDetailResponse }
    'delivery.searchTickets': { input: TicketSearchRequest; output: TicketSearchResponse }
    'delivery.getTicketWriteMeta': { input: { ticketKey: string; provider?: ProviderId }; output: TicketWriteMeta }
    'delivery.updateTicketStatus': { input: TicketStatusInput; output: TicketWriteResult }
    'delivery.addTicketComment': { input: TicketCommentInput; output: TicketWriteResult }
    'delivery.editTicket': { input: TicketEditInput; output: TicketWriteResult }
    'delivery.getJenkinsBuildForm': { input: JenkinsBuildFormRequest; output: JenkinsBuildFormResult }
    'delivery.startJenkinsBuild': { input: JenkinsBuildStartRequest; output: JenkinsBuildStartResult }
    'delivery.getJenkinsBuildInsight': { input: JenkinsBuildInsightRequest; output: JenkinsBuildInsightResult }
  }

  interface PluginPanelEvents {
    'delivery.state': AppSnapshot
    'delivery.changed': StateChangedSignal
    'delivery.notify': { events: ActivityEvent[] }
  }
}
