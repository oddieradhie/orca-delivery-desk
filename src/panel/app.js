(function () {
  'use strict';

  const PROVIDER_IDS = ['kerjan', 'gitlab', 'jenkins', 'jira', 'linear', 'github'];
  const PROVIDER_NAMES = { kerjan: 'Kerjan', gitlab: 'GitLab', jenkins: 'Jenkins', jira: 'Jira', linear: 'Linear', github: 'GitHub' };
  const TRACKER_PREFIXES = [['JIRA:', 'jira'], ['LINEAR:', 'linear'], ['GH:', 'github']];
  const SEND_REQUEST_TIMEOUT_MS = 25_000;

  const PATHS = {
    inbox: 'M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M3 13h5l2 3h4l2-3h5',
    ticket: 'M3 5h18v4a3 3 0 0 0 0 6v4H3v-4a3 3 0 0 0 0-6zM15 5v2m0 4v2m0 4v2',
    search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0Zm-2 5 5 5',
    filter: 'M3 5h18M6 12h12M10 19h4',
    refresh: 'M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 14-1l1 4M4 13l1 4a8 8 0 0 0 14-1',
    settings: 'M3 6h6m4 0h8M3 18h10m4 0h4M9 3v6m7 6v6M3 12h2m4 0h12M6 9v6',
    bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 20q2 3 4 0',
    check: 'M5 12l4 4L19 6',
    send: 'M21 3 3 10l8 3 3 8 7-18Zm-10 10L21 3',
    chat: 'M20 14a4 4 0 0 1-4 4H9l-6 3 1-6a5 5 0 0 1-1-3V8a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4zM8 9h7M8 13h4',
    back: 'M20 12H4m7-7-7 7 7 7',
    close: 'M6 6l12 12M18 6 6 18',
    bot: 'M12 7V3H9M5 8h14a1 1 0 0 1 1 1v10H4V9a1 1 0 0 1 1-1ZM8.5 12v2m7-2v2M1 12v3m22-3v3',
    agent: 'M4 4h16v16H4zM8 9l3 3-3 3m5 0h3',
    ci: 'm12 3 9 5v9l-9 5-9-5V8l9-5ZM3 8l9 5 9-5m-9 5v9M7.5 5.5l9 5',
    arrow: 'm9 6 6 6-6 6',
    plus: 'M12 4v16M4 12h16',
    pause: 'M8 5v14M16 5v14',
    play: 'm6 4 14 8-14 8z',
    external: 'M14 4h6v6M20 4l-9 9M10 6H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4',
    copy: 'M9 9h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
    warn: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
    trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14'
  };

  const LOGO_SVG =
    '<svg width="24" height="24" viewBox="0 0 30 30" fill="none" aria-hidden="true">' +
    '<path d="M2 19l13 7 13-7v4l-13 7-13-7Z" fill="#717bde"/>' +
    '<path d="M2 12l13 7 13-7v4l-13 7-13-7Z" fill="#99a3ff"/>' +
    '<path d="M2 8 15 1l13 7-13 7Z" fill="#c3c9ff"/>' +
    '<path d="m8.5 4.5 13 7" stroke="#666cb5" stroke-width="2"/></svg>';

  const PROVIDER_ICONS = {
    // Perforated ticket
    kerjan:
      '<path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.2a2.3 2.3 0 0 0 0 5.6V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.2a2.3 2.3 0 0 0 0-5.6Z"/>' +
      '<path d="M14.5 5.5v1.6M14.5 10.6v2.8M14.5 16.9v1.6"/>',
    // Merge request
    gitlab:
      '<circle cx="7" cy="6.5" r="2.1"/>' +
      '<circle cx="7" cy="17.5" r="2.1"/>' +
      '<circle cx="17" cy="14.5" r="2.1"/>' +
      '<path d="M7 8.6v6.8M17 12.4V9.8a2.5 2.5 0 0 0-2.5-2.5h-2.8"/>' +
      '<path d="M13.3 5.7 11.4 7.3l1.9 1.6"/>',
    // Pipeline stages
    jenkins:
      '<rect x="3.5" y="9" width="4.5" height="6" rx="1.2"/>' +
      '<rect x="9.75" y="9" width="4.5" height="6" rx="1.2"/>' +
      '<rect x="16" y="9" width="4.5" height="6" rx="1.2"/>' +
      '<path d="M8 12h1.75M14.25 12H16"/>',
    // Kanban columns
    jira:
      '<rect x="3.5" y="4.5" width="4.4" height="11" rx="1.1"/>' +
      '<rect x="9.8" y="4.5" width="4.4" height="15" rx="1.1"/>' +
      '<rect x="16.1" y="4.5" width="4.4" height="8" rx="1.1"/>',
    // Progress ring
    linear:
      '<circle cx="12" cy="12" r="8" stroke-opacity="0.35"/>' +
      '<path d="M12 4a8 8 0 1 1-7.2 11.5"/>' +
      '<path d="M12 12 16.5 7.5"/>',
    // Issue circle with center dot
    github:
      '<circle cx="12" cy="12" r="8"/>' +
      '<circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/>'
  };

  // Stored link key for sends without a ticket. Kept as-is so existing links still match.
  const NO_TICKET_KEY = 'UMUM';

  const CORR_META = {
    cocok: { label: 'Match', cls: 'green' },
    tidak_cocok: { label: 'Mismatch', cls: 'red' },
    ambigu: { label: 'Ambiguous', cls: 'amber' },
    belum_terhubung: { label: 'Not linked', cls: 'gray' }
  };

  const HEALTH_META = {
    ok: { label: 'Connected', dot: '', cls: 'green' },
    ready: { label: 'Ready to check', dot: 'info', cls: 'blue' },
    polling: { label: 'Checking', dot: 'info', cls: 'blue' },
    demo: { label: 'Demo', dot: '', cls: 'green' },
    backoff: { label: 'Backoff', dot: 'warn', cls: 'amber' },
    error: { label: 'Error', dot: 'bad', cls: 'red' },
    unconfigured: { label: 'Not set up', dot: 'warn', cls: 'amber' },
    disabled: { label: 'Off', dot: 'off', cls: 'gray' }
  };

  const INSTRUCTIONS = {
    'Review update': 'Summarize the impact and suggest the next step.',
    'Analyze failure': 'Find likely causes and suggest how to verify them.',
    'Draft plan': 'Draft a plan for the work and testing.',
    'Review changes': 'Review the changes and explain the risk.',
    'Custom instruction': ''
  };

  const PROVIDER_SETTING_KEYS = {
    kerjan: ['kerjanEnabled', 'kerjanUrl', 'kerjanProject'],
    gitlab: ['gitlabEnabled', 'gitlabUrl', 'gitlabProjects', 'allowLocalHttp', 'allowPrivateHttp'],
    jenkins: ['jenkinsEnabled', 'jenkinsUrl', 'jenkinsJobs', 'jenkinsUsername', 'jenkinsBuildFolders', 'allowLocalHttp', 'allowPrivateHttp'],
    jira: ['jiraEnabled', 'jiraUrl', 'jiraEmail', 'jiraProjects'],
    linear: ['linearEnabled', 'linearTeams'],
    github: ['githubEnabled', 'githubRepos', 'githubIssuesEnabled', 'githubPullsEnabled', 'githubActionsEnabled']
  };

  function hasUnsavedProviderChanges(pId, draft, saved) {
    if (!draft || !saved) return false;
    const keys = PROVIDER_SETTING_KEYS[pId] || [];
    for (const k of keys) {
      const a = draft[k];
      const b = saved[k];
      if (typeof a === 'boolean' || typeof b === 'boolean') {
        if (Boolean(a) !== Boolean(b)) return true;
      } else if (String(a == null ? '' : a).trim() !== String(b == null ? '' : b).trim()) {
        return true;
      }
    }
    return false;
  }

  const TABS = [
    { id: 'inbox', label: 'Inbox', icon: 'inbox' },
    { id: 'board', label: 'Board', icon: 'ci' },
    { id: 'sprint', label: 'Sprint', icon: 'refresh' },
    { id: 'backlog', label: 'Backlog', icon: 'ticket' },
    { id: 'activity', label: 'Activity', icon: 'bell' }
  ];
  const TAB_IDS = TABS.map((t) => t.id);
  const DONE_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
  const REVIEW_NAME_RE = /(?:^|[\s_-])(review|in[\s_-]?review|qa|uat|verif\w*|testing)(?:$|[\s_-])/i;

  function ticketBucketOf(t) {
    if (t && t.statusBucket) return t.statusBucket;
    const provider = (t && t.provider) || trackerOfKey(t && t.key);
    const rawState = String((t && t.state) || '').trim();
    const normState = rawState.toLowerCase().replace(/[\s-]+/g, '_');
    const cat = String((t && t.statusCategory) || '').trim().toLowerCase();
    if (provider === 'jira' && cat) {
      if (cat === 'done') return 'done';
      if (cat === 'indeterminate') return REVIEW_NAME_RE.test(rawState) ? 'review' : 'in_progress';
      if (cat === 'new' || cat === 'to do' || cat === 'todo') return 'todo';
    }
    if (provider === 'linear' && cat) {
      if (cat === 'completed') return 'done';
      if (cat === 'canceled') return 'other';
      if (cat === 'started') return REVIEW_NAME_RE.test(rawState) ? 'review' : 'in_progress';
      if (cat === 'unstarted' || cat === 'backlog' || cat === 'triage') return 'todo';
    }
    if (provider === 'github' && cat) {
      if (cat === 'closed') return 'done';
      if (cat === 'open') return REVIEW_NAME_RE.test(rawState) ? 'review' : 'todo';
    }
    if (/^(done|closed|resolved|released|completed)$/.test(normState)) return 'done';
    if (REVIEW_NAME_RE.test(rawState)) return 'review';
    if (/^(in_progress|doing|active|dev|development|started)$/.test(normState)) return 'in_progress';
    if (/^(todo|to_do|not_started|open|backlog|new|planned|triage|unstarted)$/.test(normState)) return 'todo';
    return 'other';
  }

  function inboxBucketOrder(b) {
    if (b === 'in_progress') return 0;
    if (b === 'review') return 1;
    if (b === 'todo') return 2;
    if (b === 'other') return 3;
    return 4;
  }

  function normalizeTab(raw) {
    if (typeof raw === 'string' && TAB_IDS.includes(raw)) return raw;
    return 'inbox';
  }

  function tabLabelOf(id) {
    const found = TABS.find((t) => t.id === id);
    return found ? found.label : 'Inbox';
  }

  const state = {
    snapshot: null,
    jenkinsInsight: null,
    tab: 'inbox',
    inboxStatusFilter: 'all',
    scrollByTab: {},
    workScroll: {
      board: { left: 0, cols: {} },
      sprint: 0,
      backlog: 0
    },
    workViews: {
      board: { source: 'all', sprintId: '', assignedToMe: true, loading: false, error: '', data: null, activeCol: 'todo' },
      sprint: { source: 'all', sprintId: '', assignedToMe: true, loading: false, error: '', data: null },
      backlog: { source: 'all', sprintId: '', assignedToMe: false, loading: false, error: '', data: null }
    },
    workViewReqId: 0,
    workTicketsByKey: {},
    ticketWrite: {
      epoch: 0,
      metaByKey: {},
      loadingByKey: {},
      draftByKey: {},
      busyByKey: {},
      feedbackByKey: {},
      conflictByKey: {},
      confirmDoneByKey: {},
      quickMenuKey: null,
      quickMenuLoading: false,
      quickMenuError: ''
    },
    ticketDetail: {
      epoch: 0,
      epochByProvider: {},
      sourceSig: '',
      dataByKey: {},
      loadingByKey: {},
      errorByKey: {},
      errorUpdatedAtByKey: {},
      commentEventIdsAtFetchByKey: {},
      pendingNewCommentIdsByKey: {},
      reqSeqByKey: {},
      editOpenByKey: {},
      assigneeOverrideByKey: {},
      targetCommentEventId: null,
      scrolledForEventId: null,
      openedFromEvent: false
    },
    lastItemsHtml: '',
    lastStatsHtml: '',
    lastDetailHeadHtml: '',
    lastDetailPeopleHtml: '',
    lastDetailTimelineHtml: '',
    lastDetailActionHtml: '',
    ticketSearch: {
      epoch: 0,
      timer: null,
      query: '',
      loading: false,
      error: '',
      data: null,
      byKey: {}
    },
    searchedTicketsByKey: {},
    query: '',
    filter: 'All',
    selectedEventId: null,
    linkContext: null,
    selectedTicketKey: null,
    detailOpen: false,
    toastTimer: null,
    openerEl: null,
    drawerKind: null,
    jenkinsBuild: {
      loading: false,
      starting: false,
      eventId: '',
      form: null,
      values: {},
      prodConfirm: '',
      result: null,
      reqId: 0
    },
    draft: null,
    destinations: null,
    botChatsState: { loading: false, ok: false, chats: [], canCreateNew: false, reason: '', newChatReason: '' },
    settingsDraft: null,
    settingsError: '',
    settingsExpanded: {},
    secretFeedback: {},
    checkingProviders: {},
    providerCheckFeedback: {},
    gitlabTest: { loading: false, ok: null, message: '' },
    gitlabDiscovery: { loading: false, ok: null, message: '', applyOk: null, applyMessage: '', projects: [], selected: {}, truncated: false, source: '' },
    gitlabTestReqId: 0,
    gitlabDiscoverReqId: 0,
    githubTest: { loading: false, ok: null, message: '' },
    githubDiscovery: { loading: false, ok: null, message: '', applyOk: null, applyMessage: '', repos: [], selected: {}, truncated: false, source: '' },
    githubTestReqId: 0,
    githubDiscoverReqId: 0,
    secretInputs: { kerjan: '', gitlab: '', jenkins: '', jira: '', linear: '', github: '' },
    lastResult: null,
    sending: false,
    botChatsRequestId: 0,
    destRequestId: 0,
    refreshPending: false,
    refreshInFlight: false,
    countdownZeroAt: null,
    countdownRefetchedFor: null,
    loading: true,
    loadError: null
  };

  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val == null ? '' : val)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function icon(name, size) {
    const w = size || 16;
    return (
      '<svg aria-hidden="true" width="' + w + '" height="' + w +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="' + (PATHS[name] || '') + '"/></svg>'
    );
  }

  function providerIconSvg(provider, size) {
    const w = size || 16;
    const p = PROVIDER_ICONS[provider] ? provider : 'kerjan';
    return (
      '<svg aria-hidden="true" width="' + w + '" height="' + w +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" ' +
      'stroke-linecap="round" stroke-linejoin="round">' + PROVIDER_ICONS[p] + '</svg>'
    );
  }

  function mark(provider) {
    const p = PROVIDER_ICONS[provider] ? provider : 'kerjan';
    return (
      '<span class="mark prov-' + esc(p) + '" data-provider-mark="' + esc(p) + '" aria-label="' +
      esc(PROVIDER_NAMES[p] || 'Kerjan') + '">' + providerIconSvg(p, 16) + '</span>'
    );
  }

  function trackerOfKey(key) {
    const hit = TRACKER_PREFIXES.find(([prefix]) => String(key || '').startsWith(prefix));
    return hit ? hit[1] : 'kerjan';
  }

  const STATUS_ACRONYMS = { qa: true, uat: true, pr: true, mr: true, ci: true };

  const KNOWN_STATUS_LABELS = {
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
  };

  function isMachineStyleValue(raw) {
    if (!raw) return false;
    if (raw.includes('_')) return /[a-zA-Z]/.test(raw);
    if (!/^[a-zA-Z0-9-]+$/.test(raw) || !/[a-zA-Z]/.test(raw)) return false;
    return raw === raw.toLowerCase() || raw === raw.toUpperCase();
  }

  function displayStatus(raw, fallback) {
    const fb = fallback === undefined ? '' : fallback;
    const s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (!s) return fb;
    if (!isMachineStyleValue(s)) return s;
    const key = s.toLowerCase().replace(/[\s_-]+/g, '_');
    if (Object.prototype.hasOwnProperty.call(KNOWN_STATUS_LABELS, key)) {
      return KNOWN_STATUS_LABELS[key];
    }
    const words = s
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .map((w) => {
        const lw = w.toLowerCase();
        return STATUS_ACRONYMS[lw] ? lw.toUpperCase() : lw;
      });
    const first = words[0];
    if (first && !STATUS_ACRONYMS[first.toLowerCase()]) {
      words[0] = first.charAt(0).toUpperCase() + first.slice(1);
    }
    return words.join(' ');
  }

  function displayStatusSuffix(raw) {
    const label = displayStatus(raw);
    if (!label) return '';
    return label
      .split(' ')
      .map((w) => (STATUS_ACRONYMS[w.toLowerCase()] ? w.toUpperCase() : w.toLowerCase()))
      .join(' ');
  }

  function displayFieldLabel(raw) {
    return displayStatus(raw);
  }

  function displayEventTitle(ev) {
    const title = String((ev && ev.title) || '');
    if (!title) return '';
    if (ev.kind === 'status') {
      const mColon = /^Status:\s+(.+)$/.exec(title);
      if (mColon) return 'Status: ' + displayStatus(mColon[1]);
      const mChanged = /^Changed\s+(.+)$/.exec(title);
      if (mChanged) return 'Changed ' + displayFieldLabel(mChanged[1]);
      const mPlain = /^Status\s+(?!changed\b)(.+)$/.exec(title);
      if (mPlain) return 'Status ' + displayStatus(mPlain[1]);
    }
    if (ev.kind === 'build') {
      const mBuild = /^(.*#\d+)\s+(NOT_BUILT|action_required|timed_out|[a-z]+_[a-z_]+|[A-Z][A-Z_]{2,})$/.exec(title);
      if (mBuild) return mBuild[1] + ' ' + displayStatusSuffix(mBuild[2]);
    }
    return title;
  }

  function safeDecodeSegment(seg) {
    try {
      return decodeURIComponent(String(seg || ''));
    } catch {
      return String(seg || '');
    }
  }

  function decodeJenkinsPath(rawPath) {
    const raw = String(rawPath || '').trim();
    if (!raw) return '';
    return raw.split('/').filter(Boolean).map(safeDecodeSegment).join('/');
  }

  function shortJenkinsJobName(rawPath, branch) {
    const raw = String(rawPath || '').trim();
    if (!raw) return '';
    const parts = raw.split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return '';
    const branchNorm = String(branch || '').trim();
    let seg = safeDecodeSegment(parts[parts.length - 1]);
    if (parts.length >= 2 && branchNorm && seg === branchNorm) {
      seg = safeDecodeSegment(parts[parts.length - 2]);
    }
    const slashIdx = seg.lastIndexOf('/');
    return slashIdx >= 0 ? seg.slice(slashIdx + 1) : seg;
  }

  function parseJenkinsFullName(id) {
    const raw = String(id || '');
    if (!raw.startsWith('jenkins:build:')) return '';
    const rest = raw.slice('jenkins:build:'.length);
    const lastColon = rest.lastIndexOf(':');
    if (lastColon <= 0) return '';
    const secondLastColon = rest.lastIndexOf(':', lastColon - 1);
    if (secondLastColon <= 0) return '';
    const numPart = rest.slice(secondLastColon + 1, lastColon);
    if (!/^\d+$/.test(numPart)) return '';
    return rest.slice(0, secondLastColon).trim();
  }

  function isJenkinsJobAllowedForBuildPanel(jobPath, rawAllowed) {
    const job = String(jobPath || '').trim().split('/').map((s) => s.trim()).filter(Boolean);
    const allowedRaw = String(rawAllowed || '').trim();
    if (!job.length || !allowedRaw) return false;
    const folders = allowedRaw.split(',').map((s) => s.trim()).filter(Boolean);
    return folders.some((f) => {
      const fSegs = f.split('/').map((s) => s.trim()).filter(Boolean);
      if (!fSegs.length || fSegs.length > job.length) return false;
      return fSegs.every((seg, i) => seg === job[i]);
    });
  }

  function canShowJenkinsBuildButton(ev, snap) {
    if (!ev || ev.provider !== 'jenkins' || ev.kind !== 'build' || !snap || !snap.settings) return false;
    const allowed = String(snap.settings.jenkinsBuildFolders || '').trim();
    if (!allowed) return false;
    const jobPath = snap.mode === 'demo' ? String(ev.repo || '').trim() : parseJenkinsFullName(ev.id);
    return isJenkinsJobAllowedForBuildPanel(jobPath, allowed);
  }

  function findJenkinsEventForBuild(ticket, snap) {
    if (!ticket || !ticket.build || !snap || !Array.isArray(snap.events)) return null;
    if ((ticket.build.provider || 'jenkins') !== 'jenkins') return null;
    return snap.events.find((e) => e.provider === 'jenkins' && e.kind === 'build' && e.ticketKey === ticket.key && e.buildNumber === ticket.build.number)
      || snap.events.find((e) => e.provider === 'jenkins' && e.kind === 'build' && e.repo === ticket.build.jobName && e.buildNumber === ticket.build.number)
      || null;
  }

  function formatJenkinsBuildSubtitle(ev) {
    const shortName = shortJenkinsJobName(ev.repo || ev.subtitle, ev.branch);
    const durMatch = /·\s*(\d+\s*s)$/.exec(String(ev.subtitle || ''));
    const parts = [];
    if (shortName) parts.push(shortName);
    if (ev.branch && ev.branch !== shortName) parts.push(ev.branch);
    if (durMatch) parts.push(durMatch[1]);
    return parts.join(' · ') || displayEventSubtitle(ev);
  }

  function displayEventSubtitle(ev) {
    const sub = String((ev && ev.subtitle) || '');
    if (!sub || !ev || ev.kind !== 'status') return sub;
    const mFieldArrow = /^([^:]+):\s*(.+)\s+→\s+(.+)$/.exec(sub);
    if (mFieldArrow) {
      return displayFieldLabel(mFieldArrow[1]) + ': ' + mFieldArrow[2] + ' → ' + mFieldArrow[3];
    }
    const mStatusArrow = /^(.+)\s+→\s+(.+)$/.exec(sub);
    if (mStatusArrow) {
      return displayStatus(mStatusArrow[1]) + ' → ' + displayStatus(mStatusArrow[2]);
    }
    const mKeyVal = /^([^·]+?)\s*·\s*(.+)$/.exec(sub);
    if (mKeyVal) {
      const left = mKeyVal[1].trim();
      const right = mKeyVal[2].trim();
      if (ev.stateLabel && right === ev.stateLabel) {
        return left + ' · ' + displayStatus(right);
      }
      if (ev.ticketKey && left === ev.ticketKey && String(ev.title || '').startsWith('Changed ')) {
        return left + ' · ' + displayFieldLabel(right);
      }
    }
    return sub;
  }

  function displayEventBody(ev) {
    const body = String((ev && ev.body) || '');
    if (!body || !ev) return body;
    if (ev.kind === 'build' && ev.provider === 'github') {
      return body.replace(/^Conclusion: (.+)$/m, (_, c) => 'Conclusion: ' + displayStatus(c));
    }
    if (ev.kind !== 'status' || ev.provider !== 'kerjan') return body;
    const nlIdx = body.indexOf('\n');
    const firstLine = nlIdx >= 0 ? body.slice(0, nlIdx) : body;
    const rest = nlIdx >= 0 ? body.slice(nlIdx) : '';

    const mStatusChanged = /^Status changed from (.+) to (.+)\.$/.exec(firstLine);
    if (mStatusChanged) {
      return 'Status changed from ' + displayStatus(mStatusChanged[1]) + ' to ' + displayStatus(mStatusChanged[2]) + '.' + rest;
    }
    const mTicketStatus = /^Ticket status: (.+)\.$/.exec(firstLine);
    if (mTicketStatus) {
      return 'Ticket status: ' + displayStatus(mTicketStatus[1]) + '.' + rest;
    }
    const mFieldBoth = /^Changed ([^\s]+) from (.+) to (.+)\.$/.exec(firstLine);
    if (mFieldBoth) {
      return 'Changed ' + displayFieldLabel(mFieldBoth[1]) + ' from ' + mFieldBoth[2] + ' to ' + mFieldBoth[3] + '.' + rest;
    }
    const mFieldTo = /^Changed ([^\s]+) to (.+)\.$/.exec(firstLine);
    if (mFieldTo) {
      return 'Changed ' + displayFieldLabel(mFieldTo[1]) + ' to ' + mFieldTo[2] + '.' + rest;
    }
    const mFieldFrom = /^Changed ([^\s]+) from (.+)\.$/.exec(firstLine);
    if (mFieldFrom) {
      return 'Changed ' + displayFieldLabel(mFieldFrom[1]) + ' from ' + mFieldFrom[2] + '.' + rest;
    }
    const mFieldOnly = /^Changed ([^\s]+)\.$/.exec(firstLine);
    if (mFieldOnly) {
      return 'Changed ' + displayFieldLabel(mFieldOnly[1]) + '.' + rest;
    }
    return body;
  }

  function tag(label, cls) {
    return '<span class="tag ' + esc(cls || 'gray') + '">' + esc(label) + '</span>';
  }

  function relTime(ts) {
    if (!ts) return '-';
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return 'Just now';
    const min = Math.floor(diff / 60);
    if (min < 60) return min + ' min';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' h';
    return Math.floor(hr / 24) + ' d';
  }

  function safeHref(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
      if (parsed.hostname.endsWith('.example.invalid')) return '';
      return parsed.toString();
    } catch {
      return '';
    }
  }

  function getOrca() {
    return window.orca || null;
  }

  async function req(name, input, options) {
    const orca = getOrca();
    if (!orca || !orca.plugin || typeof orca.plugin.request !== 'function') {
      throw new Error('The Orca worker bridge is not available in this view.');
    }
    const cleanInput = input === undefined ? undefined : JSON.parse(JSON.stringify(input));
    const res = options
      ? await orca.plugin.request(name, cleanInput, options)
      : await orca.plugin.request(name, cleanInput);
    if (res && typeof res === 'object' && 'output' in res) return res.output;
    return res;
  }

  function applyTheme(scheme) {
    const root = document.documentElement;
    if (scheme === 'light') {
      root.classList.remove('dark');
      root.classList.add('light');
    } else {
      root.classList.remove('light');
      root.classList.add('dark');
    }
  }

  function toast(text, durationMs) {
    clearTimeout(state.toastTimer);
    const box = $('toast');
    if (!box) return;
    box.textContent = text;
    state.toastTimer = setTimeout(() => { box.textContent = ''; }, durationMs || 3000);
  }

  function notifyEvent(ev) {
    if (!ev) return;
    clearTimeout(state.toastTimer);
    const box = $('toast');
    if (!box) return;
    const keyLabel = ev.ticketKey ? ev.ticketKey + ' · ' : '';
    const href = safeHref(ev.url);
    box.innerHTML =
      '<div class="grow"><b>' + esc(keyLabel + displayEventTitle(ev)) + '</b>' +
      '<div class="tiny">' + esc((PROVIDER_NAMES[ev.provider] || ev.provider) + ' · ' + ev.author) + '</div></div>' +
      '<div class="line" style="gap:10px">' +
      (href ? '<button type="button" data-action="open-external" data-url="' + esc(href) + '">Source</button>' : '') +
      '<button type="button" data-action="open-notify" data-id="' + esc(ev.id) + '">Open</button>' +
      '</div>';
    state.toastTimer = setTimeout(() => { box.textContent = ''; }, 8000);
  }

  function activityEventsOf(snap) {
    if (!snap || !Array.isArray(snap.events)) return [];
    return snap.events;
  }

  function currentEvent() {
    if (!state.detailOpen) return null;
    const snap = state.snapshot;
    if (!snap || snap.events.length === 0) return null;
    if (state.tab === 'activity') {
      const act = activityEventsOf(snap);
      return act.find((e) => e.id === state.selectedEventId) || null;
    }
    return snap.events.find((e) => e.id === state.selectedEventId) || null;
  }

  function currentTicket() {
    if (!state.detailOpen) return null;
    const snap = state.snapshot;
    if (!snap) return null;
    if ((state.tab === 'inbox' || state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') && state.selectedTicketKey) {
      const hit = snap.tickets.find((t) => t.key === state.selectedTicketKey);
      if (hit) return hit;
      const wv = state.workTicketsByKey[state.selectedTicketKey];
      if (wv) {
        return {
          key: wv.key,
          title: wv.title,
          state: wv.state,
          statusBucket: wv.statusBucket,
          provider: wv.provider,
          tone: wv.tone,
          repo: '',
          url: wv.url,
          assignee: wv.assignee,
          creator: wv.creator,
          follow: false,
          correlation: { status: 'belum_terhubung', reason: 'Loaded from ' + tabLabelOf(state.tab) + ' view.' },
          updatedAt: wv.updatedAt
        };
      }
      const sr = state.searchedTicketsByKey[state.selectedTicketKey];
      if (sr) {
        return {
          key: sr.key,
          title: sr.title,
          state: sr.state,
          statusBucket: sr.statusBucket,
          provider: sr.provider,
          tone: sr.tone,
          repo: sr.repo || '',
          url: sr.url,
          assignee: sr.assignee,
          follow: false,
          correlation: { status: 'belum_terhubung', reason: 'Loaded from ticket search.' },
          updatedAt: sr.updatedAt
        };
      }
    }
    const ev = currentEvent();
    const key = ev ? ev.ticketKey : state.selectedTicketKey;
    if (key) {
      const hit = snap.tickets.find((t) => t.key === key);
      if (hit) return hit;
      const sr = state.searchedTicketsByKey[key];
      if (sr) {
        return {
          key: sr.key,
          title: sr.title,
          state: sr.state,
          statusBucket: sr.statusBucket,
          provider: sr.provider,
          tone: sr.tone,
          repo: sr.repo || '',
          url: sr.url,
          assignee: sr.assignee,
          follow: false,
          correlation: { status: 'belum_terhubung', reason: 'Loaded from ticket search.' },
          updatedAt: sr.updatedAt
        };
      }
    }
    return null;
  }

  function switchTab(nextId, opts) {
    const nextTab = normalizeTab(nextId);
    const curList = $('items');
    if (curList) state.scrollByTab[state.tab] = curList.scrollTop;
    if (!state.detailOpen && !state.query.trim()) saveWorkViewScroll();
    if (state.ticketSearch.timer) {
      clearTimeout(state.ticketSearch.timer);
      state.ticketSearch.timer = null;
    }
    state.ticketSearch.epoch += 1;
    state.ticketSearch.loading = false;
    state.tab = nextTab;
    resetJenkinsInsight();
    state.detailOpen = false;
    state.selectedEventId = null;
    state.selectedTicketKey = null;
    state.ticketDetail.pendingNewCommentIdsByKey = {};
    render();
    if (nextTab === 'board' || nextTab === 'sprint' || nextTab === 'backlog') {
      if (state.query.trim() && canRunTicketSearch(state.query)) {
        scheduleTicketSearch(state.query, { immediate: true });
      } else {
        void loadWorkView(nextTab, false);
      }
    } else if (nextTab === 'inbox' && state.query.trim() && canRunTicketSearch(state.query)) {
      scheduleTicketSearch(state.query, { immediate: true });
    }
    if (opts && opts.focusTab) {
      const focused = $('tab-' + state.tab);
      if (focused) focused.focus({ preventScroll: true });
    }
    return true;
  }

  function closeDetailPane() {
    const prevEventId = state.selectedEventId;
    resetJenkinsInsight();
    const prevTicketKey = state.selectedTicketKey;
    const curList = $('items');
    if (curList) state.scrollByTab[state.tab] = curList.scrollTop;
    state.detailOpen = false;
    state.selectedEventId = null;
    state.selectedTicketKey = null;
    if (prevTicketKey) delete state.ticketDetail.pendingNewCommentIdsByKey[prevTicketKey];
    render();
    let row = null;
    if (state.tab === 'activity' && prevEventId) {
      row = Array.from(document.querySelectorAll('[data-action="choose-event"]')).find(
        (el) => el.getAttribute('data-id') === prevEventId
      ) || null;
    } else if (prevTicketKey) {
      row = Array.from(document.querySelectorAll('[data-action="choose-ticket"]')).find(
        (el) => el.getAttribute('data-key') === prevTicketKey
      ) || null;
    }
    if (row && typeof row.focus === 'function') row.focus({ preventScroll: true });
  }

  function matchesFilter(ev) {
    const snap = state.snapshot;
    const ticket = ev.ticketKey ? snap.tickets.find((t) => t.key === ev.ticketKey) : null;
    const q = state.query.trim().toLowerCase();
    if (q) {
      const hay = [
        ev.ticketKey || '',
        ticket ? ticket.title : '',
        ticket ? ticket.repo : '',
        ev.repo || '',
        ev.title,
        displayEventTitle(ev),
        ev.body,
        displayEventBody(ev),
        ev.subtitle,
        displayEventSubtitle(ev),
        ev.sourceBranch || '',
        ev.branch || '',
        ev.provider === 'jenkins' && ev.repo ? decodeJenkinsPath(ev.repo) : '',
        ev.author,
        PROVIDER_NAMES[ev.provider] || ''
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.filter === 'All') return true;
    if (state.filter === 'Unread') return ev.unread;
    if (state.filter === 'Following') return Boolean(ticket && ticket.follow);
    return (PROVIDER_NAMES[ev.provider] || '') === state.filter;
  }

  function ticketMatchesBaseFilter(ticket) {
    const snap = state.snapshot;
    const provider = ticket.provider || trackerOfKey(ticket.key);
    const q = state.query.trim().toLowerCase();
    if (q) {
      const hay = [
        ticket.key,
        ticket.title,
        ticket.repo,
        ticket.state,
        displayStatus(ticket.state),
        ticket.assignee || '',
        ticket.creator || '',
        PROVIDER_NAMES[provider] || ''
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.filter === 'All') return true;
    if (state.filter === 'Following') return ticket.follow;
    if (state.filter === 'Unread') return snap.events.some((e) => e.ticketKey === ticket.key && e.unread);
    return (PROVIDER_NAMES[provider] || '') === state.filter;
  }

  function inboxEligibleTickets(snap) {
    const cutoff = Date.now() - DONE_LOOKBACK_MS;
    return snap.tickets.filter((t) => {
      if (!ticketMatchesBaseFilter(t)) return false;
      const b = ticketBucketOf(t);
      if (b === 'done') return (t.updatedAt || 0) >= cutoff;
      return true;
    });
  }

  function renderInboxDashboard(tickets) {
    let inProgress = 0;
    let review = 0;
    let todo = 0;
    let done = 0;
    for (const t of tickets) {
      const b = ticketBucketOf(t);
      if (b === 'in_progress') inProgress += 1;
      else if (b === 'review') review += 1;
      else if (b === 'todo') todo += 1;
      else if (b === 'done') done += 1;
    }
    const items = [
      { id: 'in_progress', label: 'In progress', count: inProgress },
      { id: 'review', label: 'Review', count: review },
      { id: 'todo', label: 'To do', count: todo },
      { id: 'done', label: 'Done (7d)', count: done }
    ];
    return (
      '<div class="inbox-stats" role="group" aria-label="Filter Inbox by status">' +
      items.map((it) => {
        const pressed = state.inboxStatusFilter === it.id;
        return (
          '<button type="button" class="stat-btn" data-action="inbox-status" data-status="' + it.id + '" aria-pressed="' + (pressed ? 'true' : 'false') + '">' +
          '<span class="stat-num">' + it.count + '</span>' +
          '<span class="stat-label">' + esc(it.label) + '</span>' +
          '</button>'
        );
      }).join('') +
      '</div>'
    );
  }

  async function loadWorkView(view, force) {
    const v = state.workViews[view];
    if (!v) return;
    const reqId = ++state.workViewReqId;
    v.loading = true;
    v.error = '';
    if (state.tab === view) renderWorkView();
    try {
      const res = await req('delivery.getWorkView', {
        view,
        source: v.source,
        sprintId: v.sprintId || undefined,
        assignedToMe: v.assignedToMe,
        force: Boolean(force)
      });
      if (reqId !== state.workViewReqId) return;
      v.loading = false;
      v.data = res;
      if (res && Array.isArray(res.tickets)) {
        for (const t of res.tickets) {
          state.workTicketsByKey[t.key] = t;
        }
      }
      if (view === 'sprint' && res && res.selectedSprintId && !v.sprintId) {
        v.sprintId = res.selectedSprintId;
      }
    } catch (err) {
      if (reqId !== state.workViewReqId) return;
      v.loading = false;
      v.error = safeErrText(err);
    }
    if (state.tab === view) renderWorkView();
  }

  function formatSprintOptionLabel(s) {
    const prefix = s.id && s.id.startsWith('linear:') ? 'Cycle: ' : '';
    const st = s.state === 'active' ? ' (active)' : s.state === 'future' ? ' (upcoming)' : s.state === 'closed' ? ' (closed)' : '';
    return prefix + s.name + st;
  }

  function renderSprintOptionsHtml(sprints, curSprint) {
    const active = [];
    const planned = [];
    const closed = [];
    const other = [];
    for (const s of sprints) {
      if (s.state === 'active') active.push(s);
      else if (s.state === 'future') planned.push(s);
      else if (s.state === 'closed') closed.push(s);
      else other.push(s);
    }
    const tsOf = (d) => {
      if (!d) return 0;
      const ms = Date.parse(d);
      return Number.isFinite(ms) ? ms : 0;
    };
    const numId = (id) => {
      const m = /(\d+)$/.exec(String(id || ''));
      return m ? Number(m[1]) : 0;
    };
    const byNewest = (a, b) => {
      const endDiff = tsOf(b.endDate) - tsOf(a.endDate);
      if (endDiff !== 0) return endDiff;
      const startDiff = tsOf(b.startDate) - tsOf(a.startDate);
      if (startDiff !== 0) return startDiff;
      return numId(b.id) - numId(a.id);
    };
    active.sort(byNewest);
    planned.sort(byNewest);
    closed.sort(byNewest);
    const closedShown = closed.slice(0, 10);
    if (curSprint && !closedShown.some((s) => s.id === curSprint)) {
      const selectedClosed = closed.find((s) => s.id === curSprint);
      if (selectedClosed) closedShown.push(selectedClosed);
    }
    const opt = (s) => '<option value="' + esc(s.id) + '"' + (curSprint === s.id ? ' selected' : '') + '>' + esc(formatSprintOptionLabel(s)) + '</option>';
    const group = (label, arr) => arr.length ? '<optgroup label="' + esc(label) + '">' + arr.map(opt).join('') + '</optgroup>' : '';
    return group('Active', active) + group('Planned', planned) + group('Closed (newest 10)', closedShown) + group('Other', other);
  }

  function renderWorkCard(t) {
    const provName = PROVIDER_NAMES[t.provider] || t.provider;
    const people = [];
    if (t.assignee) people.push('Assigned to ' + esc(t.assignee));
    if (t.creator) people.push('Created by ' + esc(t.creator));
    const writesOn = Boolean(state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites);
    const canQuick = writesOn && (t.provider === 'kerjan' || t.provider === 'jira' || t.provider === 'linear');
    return (
      '<div class="work-card-wrap">' +
      '<button type="button" class="work-card" data-action="choose-ticket" data-key="' + esc(t.key) + '" aria-label="' + esc(provName + ' ' + t.key + ' ' + t.title) + '">' +
      '<span class="spread work-card-top"><span class="line work-card-meta"><span class="prov-mini prov-' + esc(t.provider) + '">' + providerIconSvg(t.provider, 12) + '</span>' +
      '<span class="src-label">' + esc(provName) + '</span><span class="mono work-card-key">' + esc(t.key) + '</span></span>' +
      '<span class="tiny work-card-time">' + esc(relTime(t.updatedAt)) + '</span></span>' +
      '<span class="cut" style="font-weight:550;font-size:12.5px">' + esc(t.title) + '</span>' +
      '<span class="line">' + tag(displayStatus(t.state), t.tone) + draftBadge(t.key) + (t.storyKey ? '<span class="tiny">Story <span class="mono">' + esc(t.storyKey) + '</span></span>' : '') + '</span>' +
      (people.length ? '<span class="people-line">' + people.map((p) => '<span>' + p + '</span>').join('') + '</span>' : '') +
      '</button>' +
      (canQuick
        ? '<button type="button" class="btn btn-sm quick-status-btn" data-action="open-quick-status" data-key="' + esc(t.key) + '" data-provider="' + esc(t.provider) + '" aria-expanded="' + (state.ticketWrite.quickMenuKey === t.key ? 'true' : 'false') + '">Status</button>'
        : '') +
      (canQuick && state.ticketWrite.quickMenuKey === t.key ? renderQuickStatusMenu(t.key, t.provider) : '') +
      '</div>'
    );
  }

  function renderWorkSourceBanners(data) {
    if (!data || !Array.isArray(data.sources)) return '';
    return data.sources.map((s) => {
      const name = PROVIDER_NAMES[s.provider] || s.provider;
      if (s.status === 'ok' && !s.notice) return '';
      if (s.status === 'unsupported') {
        return '<div class="work-banner" role="note"><span><b>' + esc(name) + ':</b> ' + esc(s.message || 'Not supported in this view.') + '</span></div>';
      }
      if (s.status === 'disabled' || s.status === 'unconfigured') {
        return (
          '<div class="work-banner warn" role="note"><span><b>' + esc(name) + ':</b> ' + esc(s.message || 'Not configured.') + '</span>' +
          '<button type="button" class="btn btn-sm" data-action="open-settings">Open settings</button></div>'
        );
      }
      if (s.status === 'error' || s.status === 'rate_limited') {
        return (
          '<div class="work-banner err" role="alert"><span><b>' + esc(name) + ':</b> ' + esc(s.message || 'Failed to load.') + '</span>' +
          '<button type="button" class="btn btn-sm" data-action="work-check-source" data-provider="' + esc(s.provider) + '">Check</button></div>'
        );
      }
      return s.notice ? '<div class="work-banner" role="note"><span><b>' + esc(name) + ':</b> ' + esc(s.notice) + '</span></div>' : '';
    }).join('');
  }

  function normalizeSearchQueryClient(raw) {
    return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  }

  function canRunTicketSearch(raw) {
    const q = normalizeSearchQueryClient(raw);
    if (!q) return false;
    if (q.length >= 2) return true;
    return /^\d{1,10}$/.test(q) || /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(q);
  }

  function renderSearchClearButtonState() {
    const btn = document.querySelector('[data-action="clear-search"]');
    if (!btn) return;
    btn.hidden = !state.query;
  }

  function updateTicketSearchUi() {
    if (state.tab === 'inbox') {
      renderItems();
    } else if (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') {
      renderWorkView();
    }
  }

  function scheduleTicketSearch(raw, opts) {
    const ts = state.ticketSearch;
    if (ts.timer) {
      clearTimeout(ts.timer);
      ts.timer = null;
    }
    if (state.tab === 'activity') {
      ts.epoch += 1;
      ts.loading = false;
      ts.error = '';
      ts.data = null;
      return;
    }
    const q = normalizeSearchQueryClient(raw);
    if (!q) {
      ts.epoch += 1;
      ts.query = '';
      ts.loading = false;
      ts.error = '';
      ts.data = null;
      ts.byKey = {};
      updateTicketSearchUi();
      if ((state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') && state.workViews[state.tab] && !state.workViews[state.tab].data && !state.workViews[state.tab].loading) {
        void loadWorkView(state.tab, false);
      }
      return;
    }
    if (!canRunTicketSearch(q)) {
      ts.epoch += 1;
      ts.query = q;
      ts.loading = false;
      ts.error = '';
      ts.data = null;
      ts.byKey = {};
      updateTicketSearchUi();
      return;
    }
    const run = async () => {
      ts.timer = null;
      const myEpoch = ++ts.epoch;
      const myTab = state.tab;
      const mySig = state.ticketDetail.sourceSig || (state.snapshot ? detailSourceSig(state.snapshot) : '');
      const myMode = state.snapshot && state.snapshot.mode;
      ts.query = q;
      ts.loading = true;
      ts.error = '';
      updateTicketSearchUi();
      try {
        const res = await req('delivery.searchTickets', {
          query: q,
          ...(opts && opts.force ? { force: true } : {})
        });
        const curSig = state.ticketDetail.sourceSig || (state.snapshot ? detailSourceSig(state.snapshot) : '');
        const curMode = state.snapshot && state.snapshot.mode;
        if (ts.epoch !== myEpoch || state.tab !== myTab || curSig !== mySig || curMode !== myMode || normalizeSearchQueryClient(state.query) !== q) {
          return;
        }
        ts.loading = false;
        ts.data = res;
        const map = {};
        if (res && Array.isArray(res.tickets)) {
          for (const row of res.tickets) {
            if (row && row.key) map[row.key] = row;
          }
        }
        ts.byKey = map;
      } catch (err) {
        const curSig = state.ticketDetail.sourceSig || (state.snapshot ? detailSourceSig(state.snapshot) : '');
        const curMode = state.snapshot && state.snapshot.mode;
        if (ts.epoch !== myEpoch || state.tab !== myTab || curSig !== mySig || curMode !== myMode || normalizeSearchQueryClient(state.query) !== q) {
          return;
        }
        ts.loading = false;
        ts.error = safeErrText(err);
      }
      updateTicketSearchUi();
    };
    if (opts && opts.immediate) {
      void run();
    } else {
      ts.timer = setTimeout(() => { void run(); }, 350);
    }
  }

  function renderSearchResultRow(row) {
    const provName = PROVIDER_NAMES[row.provider] || row.provider;
    const active = state.detailOpen && state.selectedTicketKey === row.key;
    const dispKey = row.displayKey || row.key;
    return (
      '<button type="button" class="item search-row' + (active ? ' active' : '') + '" data-action="choose-searched-ticket" ' +
      'data-key="' + esc(row.key) + '" data-provider="' + esc(row.provider) + '" ' +
      'aria-label="' + esc(provName + ' ' + dispKey + ' ' + row.title) + '"' + (active ? ' aria-current="true"' : '') + '>' +
      mark(row.provider) +
      '<span class="grow" style="min-width:0">' +
      '<span class="spread"><span class="line search-row-meta"><span class="src-label">' + esc(provName) + '</span>' +
      '<span class="mono">' + esc(dispKey) + '</span></span>' +
      (row.updatedAt ? '<span class="tiny">' + esc(relTime(row.updatedAt)) + '</span>' : '') +
      '</span>' +
      '<span class="cut title">' + esc(row.title) + '</span>' +
      '<span class="line search-row-meta">' + tag(displayStatus(row.state), row.tone) + draftBadge(row.key) +
      (row.assignee ? '<span class="tiny">Assigned to ' + esc(row.assignee) + '</span>' : '') +
      '</span>' +
      '</span></button>'
    );
  }

  function renderAllTicketsSearchBlock(excludeKeys) {
    const q = normalizeSearchQueryClient(state.query);
    if (!q) return '';
    if (!canRunTicketSearch(q)) {
      return '<div class="search-hint" data-search-hint="true">Type at least 2 characters, a ticket key, or a number to search all tickets.</div>';
    }
    const ts = state.ticketSearch;
    const parts = [];
    parts.push('<div class="search-section-head" data-search-all-head="true">All tickets</div>');
    const data = ts.data && ts.data.query === q ? ts.data : null;
    if (ts.loading && !data) {
      parts.push('<div class="search-status" role="status" data-search-loading="true">Searching all tickets…</div>');
      return parts.join('');
    }
    if (ts.loading && data) {
      parts.push('<div class="search-status" role="status" data-search-loading="true">Searching all tickets…</div>');
    }
    if (ts.error) {
      parts.push(
        '<div class="work-banner err search-banner" role="alert" data-search-error="true">' +
        '<span>Failed to search tickets: ' + esc(ts.error) + '</span>' +
        '<button type="button" class="btn btn-sm" data-action="retry-search">Retry</button></div>'
      );
    }
    if (data && Array.isArray(data.sources)) {
      const notes = [];
      for (const s of data.sources) {
        const sName = PROVIDER_NAMES[s.provider] || s.provider;
        if (s.status === 'error' || s.status === 'rate_limited') {
          parts.push(
            '<div class="work-banner err search-banner" role="alert">' +
            '<span><b>' + esc(sName) + ':</b> ' + esc(s.message || 'Search failed.') + '</span>' +
            '<button type="button" class="btn btn-sm" data-action="retry-search">Retry</button></div>'
          );
        } else if (s.status === 'ok' && s.notice) {
          notes.push(sName + ': ' + s.notice);
        }
      }
      if (notes.length > 0) {
        parts.push('<div class="search-hint" role="note" data-search-notice="true">' + esc(notes.join(' ')) + '</div>');
      }
    }
    const rows = data && Array.isArray(data.tickets)
      ? data.tickets.filter((r) => !(excludeKeys && excludeKeys.has(r.key)))
      : [];
    if (rows.length > 0) {
      parts.push(rows.map(renderSearchResultRow).join(''));
    } else if (!ts.loading && !ts.error) {
      const anyErr = data && Array.isArray(data.sources) && data.sources.some((s) => s.status === 'error' || s.status === 'rate_limited');
      if (!anyErr && (!excludeKeys || excludeKeys.size === 0)) {
        parts.push('<div class="empty" data-search-empty="true">No tickets match “' + esc(q) + '”.</div>');
      }
    }
    if (data && data.notice) {
      parts.push('<div class="search-hint" role="note">' + esc(data.notice) + '</div>');
    } else if (data && data.truncated && typeof data.totalCount === 'number' && data.totalCount > (data.tickets || []).length) {
      parts.push('<div class="search-hint" role="note">Showing ' + (data.tickets || []).length + ' of ' + data.totalCount + '. Type more to narrow it down.</div>');
    }
    return parts.join('');
  }

  function renderWorkView() {
    const slot = $('workViewSlot');
    if (!slot) return;
    const view = state.tab;
    if (state.query.trim()) {
      const prevScrollEl = slot.querySelector('.search-results-scroll');
      const prevResScroll = prevScrollEl ? prevScrollEl.scrollTop : 0;
      const html = '<div class="search-results-scroll" data-work-search-results="true">' + renderAllTicketsSearchBlock(null) + '</div>';
      if (slot.__ddSearchHtml === html) return;
      slot.innerHTML = html;
      slot.__ddSearchHtml = html;
      const nextScrollEl = slot.querySelector('.search-results-scroll');
      if (nextScrollEl) nextScrollEl.scrollTop = prevResScroll;
      return;
    }
    slot.__ddSearchHtml = '';
    const v = state.workViews[view];
    if (!v) return;

    const prevScroll = slot.querySelector('.work-scroll') ? slot.querySelector('.work-scroll').scrollTop : 0;
    const sourceOptions = view === 'board'
      ? [['all', 'All sources'], ['kerjan', 'Kerjan'], ['jira', 'Jira'], ['linear', 'Linear'], ['github', 'GitHub']]
      : [['all', 'All supported'], ['kerjan', 'Kerjan'], ['jira', 'Jira'], ['linear', 'Linear']];
    const data = v.data;
    const sprints = (data && Array.isArray(data.sprints)) ? data.sprints : [];
    const showSprintPicker = (view === 'sprint' || view === 'board') && sprints.length > 0 && v.source !== 'github';
    const curSprint = v.sprintId || (data && data.selectedSprintId) || '';

    const noteLine = view === 'sprint'
      ? '<div class="work-note">Supported sources: Kerjan, Jira, Linear (Cycles). GitHub Issues appear in Inbox and Board only.</div>'
      : view === 'backlog'
        ? '<div class="work-note">Supported sources: Kerjan, Jira, Linear. GitHub Issues appear in Inbox and Board only.</div>'
        : '';

    const controls =
      '<div class="work-controls">' +
      '<label class="sr-only" for="workSourceSel">Source</label>' +
      '<select id="workSourceSel" data-work-source="' + view + '">' +
      sourceOptions.map(([val, lbl]) => '<option value="' + val + '"' + (v.source === val ? ' selected' : '') + '>' + lbl + '</option>').join('') +
      '</select>' +
      (showSprintPicker
        ? '<label class="sr-only" for="workSprintSel">Sprint or cycle</label>' +
          '<select id="workSprintSel" data-work-sprint="' + view + '">' +
          (view === 'board' ? '<option value=""' + (!curSprint ? ' selected' : '') + '>All sprints / cycles</option>' : '') +
          renderSprintOptionsHtml(sprints, curSprint) +
          '</select>'
        : '') +
      '<label class="check"><input type="checkbox" data-work-mine="' + view + '"' + (v.assignedToMe ? ' checked' : '') + '> Assigned to me</label>' +
      '<button type="button" class="btn btn-sm" data-action="work-refresh">' + icon('refresh', 13) + 'Refresh</button>' +
      '</div>';

    if (v.loading && !data) {
      slot.innerHTML = noteLine + controls + '<div class="empty" role="status">Loading ' + esc(tabLabelOf(view)) + '…</div>';
      return;
    }
    if (v.error) {
      slot.innerHTML = noteLine + controls + '<div class="work-banner err" role="alert"><span>Failed to load ' + esc(tabLabelOf(view)) + ': ' + esc(v.error) + '</span><button type="button" class="btn btn-sm" data-action="work-refresh">Retry</button></div>';
      return;
    }

    const banners = renderWorkSourceBanners(data) +
      (data && data.truncated && data.truncationNotice ? '<div class="work-banner warn" role="note"><span>' + esc(data.truncationNotice) + '</span></div>' : '');
    const tickets = (data && Array.isArray(data.tickets)) ? data.tickets : [];
    const anyOk = Boolean(data && data.sources && data.sources.some((s) => s.status === 'ok'));

    if (view === 'board') {
      const cols = [
        { id: 'todo', label: 'To do', items: [] },
        { id: 'in_progress', label: 'In progress', items: [] },
        { id: 'review', label: 'Review', items: [] },
        { id: 'done', label: 'Done', items: [] }
      ];
      const customCols = {};
      for (const t of tickets) {
        if (t.statusBucket === 'todo') cols[0].items.push(t);
        else if (t.statusBucket === 'in_progress') cols[1].items.push(t);
        else if (t.statusBucket === 'review') cols[2].items.push(t);
        else if (t.statusBucket === 'done') cols[3].items.push(t);
        else {
          const label = displayStatus(t.state, 'Other');
          const cid = 'other:' + label.toLowerCase();
          if (!customCols[cid]) customCols[cid] = { id: cid, label, items: [] };
          customCols[cid].items.push(t);
        }
      }
      const allCols = cols.concat(Object.values(customCols));
      if (!allCols.some((c) => c.id === v.activeCol)) v.activeCol = allCols[0].id;
      const switcher =
        '<div class="board-switch" role="group" aria-label="Board columns">' +
        allCols.map((c) =>
          '<button type="button" data-action="board-col" data-col="' + esc(c.id) + '" aria-pressed="' + (v.activeCol === c.id ? 'true' : 'false') + '">' +
          esc(c.label) + ' (' + c.items.length + ')</button>'
        ).join('') +
        '</div>';
      const colsHtml =
        '<div class="board-cols">' +
        allCols.map((c) =>
          '<div class="board-col' + (v.activeCol === c.id ? ' is-active' : '') + '" data-board-col="' + esc(c.id) + '">' +
          '<div class="board-col-head"><span>' + esc(c.label) + '</span><span class="tiny">' + c.items.length + '</span></div>' +
          '<div class="board-col-body">' +
          (c.items.length > 0 ? c.items.map(renderWorkCard).join('') : '<div class="tiny" style="padding:8px">No tickets</div>') +
          '</div></div>'
        ).join('') +
        '</div>';
      slot.innerHTML = noteLine + controls + banners + (tickets.length === 0 && !anyOk ? '<div class="empty">No configured sources returned board data.</div>' : switcher + colsHtml);
      restoreWorkViewScroll('board');
      return;
    }

    if (view === 'sprint') {
      const spObj = sprints.find((s) => s.id === curSprint);
      const progSources = (data && Array.isArray(data.sources) ? data.sources : []).filter((s) => s.sprintProgress);
      const singleProg = data && data.sprintProgress ? data.sprintProgress : (progSources.length === 1 ? progSources[0].sprintProgress : null);
      const fmtProg = (p) => p.done + ' / ' + p.total + ' done' + (p.partial ? ' (partial)' : '');
      const pct = singleProg && singleProg.total > 0 ? Math.round((singleProg.done / singleProg.total) * 100) : 0;
      const multiProgHtml = progSources.length > 1
        ? '<div class="line" style="flex-wrap:wrap;gap:10px;margin-top:4px" data-sprint-progress-multi="true">' +
          progSources.map((s) => '<span class="tiny"><b>' + esc(PROVIDER_NAMES[s.provider] || s.provider) + ':</b> ' + esc(fmtProg(s.sprintProgress)) + '</span>').join('') +
          '</div>'
        : '';
      const card = spObj
        ? '<div class="sprint-card" data-sprint-summary="true">' +
          '<div class="spread"><b>' + esc(formatSprintOptionLabel(spObj)) + '</b>' +
          (singleProg ? '<span class="tiny" data-sprint-progress="true">' + esc(fmtProg(singleProg)) + '</span>' : '') +
          '</div>' +
          multiProgHtml +
          ((spObj.startDate || spObj.endDate) ? '<div class="tiny" style="margin-top:2px">' + esc([spObj.startDate, spObj.endDate].filter(Boolean).join(' – ')) + '</div>' : '') +
          (spObj.goal ? '<div class="s" style="margin-top:4px">' + esc(spObj.goal) + '</div>' : '') +
          (singleProg ? '<div class="progress-track" aria-hidden="true"><div class="progress-fill" style="width:' + pct + '%"></div></div>' : '') +
          '</div>'
        : '';
      const groups = [
        { label: 'In progress', items: tickets.filter((t) => t.statusBucket === 'in_progress') },
        { label: 'Review', items: tickets.filter((t) => t.statusBucket === 'review') },
        { label: 'To do', items: tickets.filter((t) => t.statusBucket === 'todo') },
        { label: 'Other', items: tickets.filter((t) => t.statusBucket === 'other') },
        { label: 'Done', items: tickets.filter((t) => t.statusBucket === 'done') }
      ].filter((g) => g.items.length > 0);
      const body = groups.length > 0
        ? groups.map((g) => '<div class="work-group-head">' + esc(g.label) + ' (' + g.items.length + ')</div><div style="display:flex;flex-direction:column;gap:6px">' + g.items.map(renderWorkCard).join('') + '</div>').join('')
        : (anyOk ? '<div class="empty">No tickets in this sprint match the filter.</div>' : '<div class="empty">No configured sprint sources returned data.</div>');
      slot.innerHTML = noteLine + controls + banners + card + '<div class="work-scroll">' + body + '</div>';
      const sc = slot.querySelector('.work-scroll');
      if (sc) sc.scrollTop = state.workScroll.sprint || prevScroll;
      return;
    }

    // Backlog view
    const body = tickets.length > 0
      ? '<div style="display:flex;flex-direction:column;gap:6px">' + tickets.map(renderWorkCard).join('') + '</div>'
      : (anyOk ? '<div class="empty">Backlog is empty.</div>' : '<div class="empty">No configured backlog sources returned data.</div>');
    slot.innerHTML = noteLine + controls + banners + '<div class="work-scroll">' + body + '</div>';
    const blSc = slot.querySelector('.work-scroll');
    if (blSc) blSc.scrollTop = state.workScroll.backlog || prevScroll;
  }

  function saveWorkViewScroll() {
    const slot = $('workViewSlot');
    if (!slot) return;
    if (state.tab === 'board') {
      const boardCols = slot.querySelector('.board-cols');
      const cols = {};
      for (const col of slot.querySelectorAll('[data-board-col]')) {
        const cid = col.getAttribute('data-board-col');
        const body = col.querySelector('.board-col-body');
        if (cid && body) cols[cid] = body.scrollTop;
      }
      state.workScroll.board = { left: boardCols ? boardCols.scrollLeft : 0, cols };
    } else if (state.tab === 'sprint' || state.tab === 'backlog') {
      const sc = slot.querySelector('.work-scroll');
      if (sc) state.workScroll[state.tab] = sc.scrollTop;
    }
  }

  function restoreWorkViewScroll(view) {
    const slot = $('workViewSlot');
    if (!slot) return;
    if (view === 'board') {
      const saved = state.workScroll.board || { left: 0, cols: {} };
      const boardCols = slot.querySelector('.board-cols');
      if (boardCols && saved.left) boardCols.scrollLeft = saved.left;
      for (const col of slot.querySelectorAll('[data-board-col]')) {
        const cid = col.getAttribute('data-board-col');
        const body = col.querySelector('.board-col-body');
        if (cid && body && saved.cols && saved.cols[cid]) body.scrollTop = saved.cols[cid];
      }
    } else if (view === 'sprint' || view === 'backlog') {
      const sc = slot.querySelector('.work-scroll');
      if (sc && state.workScroll[view]) sc.scrollTop = state.workScroll[view];
    }
  }

  function renderItems() {
    const container = $('items');
    const snap = state.snapshot;
    if (!container || !snap) return;

    if (state.tab === 'activity') {
      const filtered = activityEventsOf(snap).filter(matchesFilter);
      const nextHtml = filtered.length === 0
        ? renderEmptyList(snap)
        : (() => {
          const activeId = (currentEvent() && currentEvent().id) || null;
          return filtered.map((e) => {
            const focus = e.id === activeId;
            const keyText = e.ticketKey || (e.correlation && e.correlation.status === 'ambigu' ? 'AMBIGUOUS' : 'UNLINKED');
            return (
              '<button type="button" class="item ' + (focus ? 'active' : '') + '" data-action="choose-event" data-id="' + esc(e.id) + '" ' +
              'aria-label="' + esc(keyText + ' ' + displayEventTitle(e)) + '"' + (focus ? ' aria-current="true"' : '') + '>' +
              mark(e.provider) +
              '<span class="grow">' +
              '<span class="spread"><span class="line"><span class="mono">' + esc(keyText) + '</span>' +
              (e.unread ? '<span class="unread" title="Unread"></span>' : '') +
              '</span><span class="tiny">' + esc(relTime(e.timestamp)) + '</span></span>' +
              '<span class="cut title ' + (!e.unread && !focus ? 'read' : '') + '">' + esc(displayEventTitle(e)) + (e.ticketKey ? draftBadge(e.ticketKey) : '') + '</span>' +
              ((e.kind === 'mr' || e.kind === 'note') && e.sourceBranch && e.branch
                ? '<span class="sub sub-mr">' +
                  (e.kind === 'note'
                    ? '<span class="cut">' + esc(e.author + (e.mrIid ? ' · ' + (e.provider === 'github' ? 'PR #' : 'MR !') + e.mrIid : '') + (e.repo ? ' · ' + e.repo : '')) + '</span>'
                    : (e.repo ? '<span class="cut">' + esc(e.repo) + '</span>' : '')) +
                  renderBranchPairHtml(e.sourceBranch, e.branch, false) +
                  '</span>'
                : (e.provider === 'jenkins' && e.kind === 'build' && e.repo
                  ? '<span class="cut sub" title="' + esc(decodeJenkinsPath(e.repo)) + '">' + esc(formatJenkinsBuildSubtitle(e)) + '</span>'
                  : '<span class="cut sub">' + esc(displayEventSubtitle(e)) + '</span>')) +
              '</span></button>'
            );
          }).join('');
        })();
      if (nextHtml === state.lastItemsHtml) return;
      const anchor = captureListAnchor(container);
      container.innerHTML = nextHtml;
      state.lastItemsHtml = nextHtml;
      restoreListAnchor(container, anchor);
      return;
    }

    if (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') {
      renderWorkView();
      return;
    }

    const baseTickets = inboxEligibleTickets(snap);
    const statsEl = $('inboxStatsSlot');
    if (statsEl) {
      const nextStatsHtml = renderInboxDashboard(baseTickets);
      if (nextStatsHtml !== state.lastStatsHtml) {
        statsEl.innerHTML = nextStatsHtml;
        state.lastStatsHtml = nextStatsHtml;
      }
    }

    const filteredTickets = baseTickets
      .filter((t) => state.inboxStatusFilter === 'all' || ticketBucketOf(t) === state.inboxStatusFilter)
      .slice()
      .sort((a, b) => {
        const diff = inboxBucketOrder(ticketBucketOf(a)) - inboxBucketOrder(ticketBucketOf(b));
        if (diff !== 0) return diff;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });

    const loadedMatchesHtml = filteredTickets.length === 0
      ? (state.query.trim() ? '' : renderEmptyList(snap))
      : (() => {
        const activeTicket = currentTicket();
        const writesOn = Boolean(snap.settings && snap.settings.allowTicketWrites);
        return filteredTickets.map((t) => {
          const provider = t.provider || trackerOfKey(t.key);
          const provName = PROVIDER_NAMES[provider] || provider;
          const focus = activeTicket && activeTicket.key === t.key;
          const hasUnread = snap.events.some((e) => e.ticketKey === t.key && e.unread);
          const canQuick = writesOn && (provider === 'kerjan' || provider === 'jira' || provider === 'linear');
          const people = [];
          if (t.assignee) people.push('Assigned to ' + esc(t.assignee));
          if (t.creator) people.push('Created by ' + esc(t.creator));
          return (
            '<div class="item-wrap">' +
            '<button type="button" class="item ' + (focus ? 'active' : '') + '" data-action="choose-ticket" data-key="' + esc(t.key) + '" ' +
            'aria-label="' + esc(provName + ' ' + t.key + ' ' + t.title) + '"' + (focus ? ' aria-current="true"' : '') + '>' +
            mark(provider) +
            '<span class="grow">' +
            '<span class="spread"><span class="line"><span class="src-label">' + esc(provName) + '</span><span class="mono">' + esc(t.key) + '</span>' +
            (hasUnread ? '<span class="unread" title="Has unread activity"></span>' : '') +
            '</span><span class="tiny">' + esc(relTime(t.updatedAt)) + '</span></span>' +
            '<span class="cut title">' + esc(t.title) + '</span>' +
            '<span class="line">' + tag(displayStatus(t.state), t.tone) + draftBadge(t.key) + (t.follow ? icon('bell', 13) : '') + '</span>' +
            (people.length > 0 ? '<span class="people-line">' + people.map((p) => '<span>' + p + '</span>').join('') + '</span>' : '') +
            '</span></button>' +
            (canQuick
              ? '<button type="button" class="btn btn-sm quick-status-btn" data-action="open-quick-status" data-key="' + esc(t.key) + '" data-provider="' + esc(provider) + '" aria-expanded="' + (state.ticketWrite.quickMenuKey === t.key ? 'true' : 'false') + '">Status</button>'
              : '') +
            (canQuick && state.ticketWrite.quickMenuKey === t.key ? renderQuickStatusMenu(t.key, provider) : '') +
            '</div>'
          );
        }).join('');
      })();
    const loadedKeys = state.query.trim() ? new Set(filteredTickets.map((t) => t.key)) : null;
    const allSearchHtml = state.query.trim() ? renderAllTicketsSearchBlock(loadedKeys) : '';
    const nextHtml = loadedMatchesHtml + allSearchHtml;
    if (nextHtml === state.lastItemsHtml) return;
    const anchor = captureListAnchor(container);
    container.innerHTML = nextHtml;
    state.lastItemsHtml = nextHtml;
    restoreListAnchor(container, anchor);
  }

  function renderEmptyList(snap) {
    if (snap.events.length === 0 && snap.mode === 'live' && !state.query && state.filter === 'All') {
      return (
        '<div class="empty">' + icon('inbox', 28) +
        '<p style="margin:10px 0 4px">No activity yet.</p>' +
        '<p class="note">Turn on a data source in Settings, or try the separate synthetic demo mode.</p>' +
        '<div class="empty-actions">' +
        '<button type="button" class="btn primary" data-action="open-settings">Set up data sources</button>' +
        '<button type="button" class="btn" data-action="enable-demo">Try demo mode</button>' +
        '</div></div>'
      );
    }
    return (
      '<div class="empty">' + icon('inbox', 26) +
      '<p style="margin:10px 0">No results.</p>' +
      '<button type="button" class="textbtn" data-action="reset-filter">Show all</button></div>'
    );
  }

  function renderBranchPairHtml(source, target, wrap) {
    if (!source || !target) return '';
    return (
      '<span class="branch-pair' + (wrap ? ' wrap' : '') + '" title="' + esc(source + ' → ' + target) + '">' +
      '<span class="sr-only">from ' + esc(source) + ' to ' + esc(target) + '</span>' +
      '<span class="branch-src" aria-hidden="true">' + esc(source) + '</span>' +
      '<span class="branch-arrow" aria-hidden="true"> → </span>' +
      '<span class="branch-tgt" aria-hidden="true">' + esc(target) + '</span>' +
      '</span>'
    );
  }

  function renderStep(provider, heading, sub, badgeHtml, url, subHtml, subTitle) {
    const href = safeHref(url);
    return (
      '<div class="step">' + mark(provider) +
      '<div class="grow" style="min-width:0"><div class="name cut">' + esc(heading) + '</div>' +
      (subHtml
        ? '<div class="s branch-wrap">' + subHtml + '</div>'
        : '<div class="s cut"' + (subTitle ? ' title="' + esc(subTitle) + '"' : '') + '>' + esc(sub) + '</div>') +
      '</div>' +
      '<div class="step-right">' + (badgeHtml || '') +
      (href ? '<button type="button" class="icon" title="Open source" aria-label="Open source ' + esc(heading) + '" data-action="open-external" data-url="' + esc(href) + '">' + icon('external', 14) + '</button>' : '') +
      '</div></div>'
    );
  }

  // --- v0.3.8: Jenkins build stages and failure excerpt (read-only; fetched only while one build is open) ---
  const JK_INSIGHT_REFRESH_MS = 5000;
  const JK_INSIGHT_ERROR_RETRY_MS = 15000;

  function jenkinsInsightEventOk(ev) {
    return Boolean(ev && ev.provider === 'jenkins' && ev.kind === 'build' && Number.isInteger(ev.buildNumber) && ev.buildNumber > 0);
  }

  function stopJenkinsInsightTimer() {
    const ins = state.jenkinsInsight;
    if (ins && ins.timer) {
      clearTimeout(ins.timer);
      ins.timer = null;
    }
  }

  function resetJenkinsInsight() {
    stopJenkinsInsightTimer();
    state.jenkinsInsight = null;
  }

  function jenkinsInsightSlotNodes() {
    return Array.from(document.querySelectorAll('.jk-insight-slot'));
  }

  function jenkinsInsightSlotShown(eventId) {
    return jenkinsInsightSlotNodes().some((n) => n.getAttribute('data-insight-event') === eventId);
  }

  function jkFormatDuration(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
    const sec = Math.round(ms / 1000);
    if (sec < 60) return sec + ' s';
    return Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s';
  }

  function jkStatusTone(raw) {
    const s = String(raw || '').toUpperCase();
    if (s === 'SUCCESS') return 'green';
    if (s === 'FAILED' || s === 'FAILURE') return 'red';
    if (s === 'UNSTABLE') return 'amber';
    if (s === 'IN_PROGRESS' || s === 'PAUSED_PENDING_INPUT') return 'blue';
    return 'gray';
  }

  function jkFullLogHref(url) {
    const href = safeHref(url);
    return href ? href.replace(/\/?$/, '/') + 'console' : '';
  }

  function jkFocusKey(el) {
    if (!el) return '';
    if (el.classList.contains('jk-stages')) return '.jk-stages';
    if (el.classList.contains('jk-excerpt')) return '.jk-excerpt';
    const action = el.getAttribute('data-action');
    return action ? '[data-action="' + action + '"]' : '';
  }

  function renderJenkinsInsightHtml(eventId, buildNumber) {
    const ins = state.jenkinsInsight && state.jenkinsInsight.eventId === eventId ? state.jenkinsInsight : null;
    const d = ins && ins.data && ins.data.ok !== false ? ins.data : null;
    const title = 'Jenkins build' + (buildNumber ? ' #' + buildNumber : '');
    let statusHtml = '';
    if (d) {
      if (d.running) statusHtml = tag('In progress', 'blue');
      else if (d.result) statusHtml = tag(displayStatus(d.result), jkStatusTone(d.result));
    }
    let body = '';
    if (d) {
      if (!d.stagesUnavailable && d.stages) {
        if (d.stages.items.length > 0) {
          const items = d.stages.items.map(function (s) {
            return '<li class="jk-stage"><span class="jk-stage-name">' + esc(s.name) + '</span>' +
              '<span class="jk-stage-meta">' + tag(displayStatus(s.status), jkStatusTone(s.status)) +
              '<span class="tiny">' + esc(jkFormatDuration(s.durationMillis)) + '</span></span></li>';
          }).join('');
          const hidden = d.stages.hidden > 0
            ? '<p class="tiny">' + d.stages.hidden + (d.stages.hidden === 1 ? ' more stage is' : ' more stages are') + ' not shown.</p>'
            : '';
          body += '<ol class="jk-stages" aria-label="Pipeline stages" tabindex="0">' + items + '</ol>' + hidden;
        } else {
          body += '<p class="tiny">No stages reported yet.</p>';
        }
      }
      if (d.excerpt) {
        const ex = d.excerpt;
        const label = ex.source === 'failed-stage'
          ? 'Last lines of failed stage' + (ex.stageName ? ': ' + ex.stageName : '')
          : ex.source === 'log-head'
            ? 'First lines of the log (size unknown, not the end)'
            : 'Last lines of the log' + (ex.partial ? ' (partial)' : '');
        body += '<div class="jk-excerpt-label tiny">' + esc(label) + '</div>' +
          '<pre class="jk-excerpt" tabindex="0" aria-label="' + esc(label) + '">' + esc(ex.lines.join('\n')) + '</pre>';
      }
    } else if (!ins || !ins.error) {
      body = '<p class="tiny" role="status">Loading stages…</p>';
    }
    const errorHtml = ins && ins.error
      ? '<div class="jk-insight-error" role="alert"><span class="tiny">' + esc(ins.error) + '</span>' +
        '<button type="button" class="textbtn" data-action="jk-insight-retry" data-event-id="' + esc(eventId) + '">Try again</button></div>'
      : '';
    const logHref = d ? jkFullLogHref(d.openInJenkinsUrl) : '';
    const logHtml = logHref
      ? '<button type="button" class="textbtn" data-action="open-external" data-url="' + esc(logHref) + '">' + icon('external', 13) + 'Open full log</button>'
      : '';
    return (
      '<section class="jk-insight" aria-label="' + esc(title) + '">' +
      '<div class="jk-insight-head"><b class="section">Build stages</b><span class="line" style="gap:6px">' + statusHtml + '<span class="tiny">' + esc(title) + '</span></span></div>' +
      errorHtml + body + (logHtml ? '<div class="event-foot">' + logHtml + '</div>' : '') +
      '</section>'
    );
  }

  function swapJenkinsInsightSlot(slot, html) {
    const active = document.activeElement;
    const focusKey = active && slot.contains(active) ? jkFocusKey(active) : '';
    const keep = ['.jk-excerpt', '.jk-stages'].map(function (sel) {
      const el = slot.querySelector(sel);
      return [sel, el ? el.scrollTop : null];
    });
    slot.innerHTML = html;
    slot._jkHtml = html;
    keep.forEach(function (pair) {
      if (pair[1] === null) return;
      const el = slot.querySelector(pair[0]);
      if (el) el.scrollTop = pair[1];
    });
    if (focusKey) {
      const target = slot.querySelector(focusKey);
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
    }
  }

  // Fills the one Jenkins section of the open detail. Never redraws the detail.
  function fillJenkinsInsightSlots() {
    const nodes = jenkinsInsightSlotNodes();
    if (nodes.length === 0) {
      resetJenkinsInsight();
      return;
    }
    const slot = nodes[0];
    const eventId = slot.getAttribute('data-insight-event') || '';
    const buildNumber = Number(slot.getAttribute('data-build-number')) || null;
    if (!eventId) return;
    ensureJenkinsInsight(eventId);
    const html = renderJenkinsInsightHtml(eventId, buildNumber);
    if (slot._jkHtml === html) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && sel.anchorNode && slot.contains(sel.anchorNode)) return;
    swapJenkinsInsightSlot(slot, html);
  }

  function ensureJenkinsInsight(eventId) {
    if (state.jenkinsInsight && state.jenkinsInsight.eventId === eventId) return;
    stopJenkinsInsightTimer();
    state.jenkinsInsight = { eventId: eventId, data: null, error: null, inFlight: false, timer: null };
    void fetchJenkinsInsight(eventId);
  }

  async function fetchJenkinsInsight(eventId) {
    const ins = state.jenkinsInsight;
    if (!ins || ins.eventId !== eventId || ins.inFlight) return;
    if (!jenkinsInsightSlotShown(eventId)) {
      resetJenkinsInsight();
      return;
    }
    stopJenkinsInsightTimer();
    ins.inFlight = true;
    let res = null;
    let failure = '';
    try {
      res = await req('delivery.getJenkinsBuildInsight', { eventId: eventId });
    } catch (err) {
      failure = safeErrText(err) || 'Could not load build details.';
    }
    // Closed, or another item is open now: this reply is late, so it is ignored.
    if (state.jenkinsInsight !== ins) return;
    ins.inFlight = false;
    let running = false;
    let delay = JK_INSIGHT_REFRESH_MS;
    if (failure || !res || res.ok === false) {
      // Keep the last good stages and excerpt; show the error with Try again. A running build keeps refreshing, more slowly.
      ins.error = failure || (res && res.message) || 'Could not load build details.';
      running = Boolean(ins.data && ins.data.running);
      delay = JK_INSIGHT_ERROR_RETRY_MS;
    } else {
      ins.data = res;
      ins.error = res.stagesError || res.excerptError || null;
      running = res.running === true;
    }
    if (running && !document.hidden && jenkinsInsightSlotShown(eventId)) {
      ins.timer = setTimeout(function () {
        ins.timer = null;
        if (state.jenkinsInsight === ins && !document.hidden) void fetchJenkinsInsight(eventId);
      }, delay);
    }
    fillJenkinsInsightSlots();
  }

  function retryJenkinsInsight(eventId) {
    const ins = state.jenkinsInsight;
    if (ins && ins.eventId === eventId && !ins.inFlight) void fetchJenkinsInsight(eventId);
  }

  // Redraws a container but carries each existing Jenkins section over, so its scroll, focus and text selection survive.
  function setHtmlKeepingInsight(container, html) {
    const kept = {};
    const sel = window.getSelection ? window.getSelection() : null;
    const active = document.activeElement;
    let selSaved = null;
    let focusSaved = null;
    container.querySelectorAll('.jk-insight-slot').forEach(function (node) {
      const id = node.getAttribute('data-insight-event') || '';
      if (!kept[id]) {
        kept[id] = {
          node: node,
          scrolls: ['.jk-stages', '.jk-excerpt'].map(function (s) {
            const el = node.querySelector(s);
            return [s, el ? el.scrollTop : 0];
          })
        };
      }
      if (sel && sel.rangeCount && !sel.isCollapsed && node.contains(sel.anchorNode)) {
        selSaved = { a: sel.anchorNode, ao: sel.anchorOffset, f: sel.focusNode, fo: sel.focusOffset };
      }
      if (active && node.contains(active)) focusSaved = { id: id, key: jkFocusKey(active) };
    });
    container.innerHTML = html;
    container.querySelectorAll('.jk-insight-slot').forEach(function (ph) {
      const id = ph.getAttribute('data-insight-event') || '';
      const k = kept[id];
      if (!k) return;
      ph.replaceWith(k.node);
      k.scrolls.forEach(function (pair) {
        const el = k.node.querySelector(pair[0]);
        if (el) el.scrollTop = pair[1];
      });
      delete kept[id];
    });
    if (focusSaved && focusSaved.key) {
      const target = Array.from(container.querySelectorAll('.jk-insight-slot'))
        .filter((n) => n.getAttribute('data-insight-event') === focusSaved.id)
        .map((n) => n.querySelector(focusSaved.key))[0];
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
    }
    if (selSaved && sel && container.contains(selSaved.a) && container.contains(selSaved.f)) {
      sel.setBaseAndExtent(selSaved.a, selSaved.ao, selSaved.f, selSaved.fo);
    }
  }

  function jenkinsInsightSlotHtml(ev) {
    return '<div class="jk-insight-slot" data-insight-event="' + esc(ev.id) + '" data-build-number="' + esc(String(ev.buildNumber)) + '"></div>';
  }

  // The opened build card owns the one Jenkins section; the ticket build step shows it only when no build card does.
  function eventCardOwnsInsight(ev) {
    const cur = currentEvent();
    return Boolean(ev && cur && cur.id === ev.id && jenkinsInsightEventOk(ev));
  }

  function renderEventCard(ev, withInsight) {
    const href = safeHref(ev.url);
    const isDemoUrl = ev.url && ev.url.includes('.example.invalid');
    const isMrBranchPair = (ev.kind === 'mr' || ev.kind === 'note') && Boolean(ev.sourceBranch && ev.branch);
    const footBranchHtml = isMrBranchPair
      ? '<span class="tiny branch-foot">' + renderBranchPairHtml(ev.sourceBranch, ev.branch, true) + (ev.sha ? ' · ' + esc(ev.sha.slice(0, 7)) : '') + '</span>'
      : '<span class="tiny cut">' + esc(ev.branch ? 'Branch: ' + ev.branch : (ev.repo || '')) + (ev.sha ? ' · ' + esc(ev.sha.slice(0, 7)) : '') + '</span>';
    const buildBtnHtml = canShowJenkinsBuildButton(ev, state.snapshot)
      ? '<button type="button" class="btn btn-sm jk-build-btn" data-action="open-jenkins-build" data-event-id="' + esc(ev.id) + '">Build now</button>'
      : '';
    return (
      '<div class="event">' +
      '<div class="spread">' +
      '<div class="line grow">' + mark(ev.provider) +
      '<div class="grow"><div class="cut by"' + (ev.provider === 'jenkins' && ev.kind === 'build' && ev.repo && ev.author === ev.repo ? ' title="' + esc(decodeJenkinsPath(ev.author)) + '"' : '') + '><strong>' + esc(ev.provider === 'jenkins' && ev.kind === 'build' && ev.repo && ev.author === ev.repo ? shortJenkinsJobName(ev.author, ev.branch) : ev.author) + '</strong> <span class="s">· ' + esc(PROVIDER_NAMES[ev.provider] || ev.provider) + '</span></div>' +
      '<span class="tiny cut">' + esc(displayEventTitle(ev)) + '</span></div></div>' +
      '<span class="when">' + esc(relTime(ev.timestamp)) + (Date.now() - ev.timestamp >= 60000 ? ' ago' : '') + '</span>' +
      '</div>' +
      '<p>' + esc(displayEventBody(ev)) + '</p>' +
      (ev.logSnippet ? '<pre>' + esc(ev.logSnippet) + '</pre>' : '') +
      (withInsight && jenkinsInsightEventOk(ev) ? jenkinsInsightSlotHtml(ev) : '') +
      ((ev.url || buildBtnHtml)
        ? '<div class="event-foot">' +
          footBranchHtml +
          '<div class="line" style="gap:6px;flex-wrap:wrap">' +
          buildBtnHtml +
          (href
            ? '<button type="button" class="textbtn" data-action="open-external" data-url="' + esc(href) + '">' + icon('external', 13) + 'Open source</button>'
            : (ev.url && isDemoUrl ? '<span class="tiny">Synthetic source link (demo)</span>' : '')) +
          '</div></div>'
        : '') +
      '</div>'
    );
  }

  function isDetailSourceId(p) {
    return p === 'kerjan' || p === 'jira' || p === 'linear' || p === 'github';
  }

  function detailSourceSig(snap) {
    if (!snap || !snap.settings) return '';
    const s = snap.settings;
    const c = (snap.secretStatus && snap.secretStatus.configured) || {};
    return JSON.stringify([
      snap.mode,
      Boolean(s.kerjanEnabled), s.kerjanUrl || '', Boolean(c.kerjan),
      Boolean(s.jiraEnabled), s.jiraUrl || '', s.jiraEmail || '', Boolean(c.jira),
      Boolean(s.linearEnabled), Boolean(c.linear),
      Boolean(s.githubEnabled), Boolean(c.github),
      Boolean(s.allowLocalHttp), Boolean(s.allowPrivateHttp)
    ]);
  }

  function formatDateTime(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
    try {
      const d = new Date(ts);
      const pad = (n) => String(n).padStart(2, '0');
      return (
        d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
        ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
      );
    } catch {
      return '';
    }
  }

  function isFieldFocusedInDetail() {
    const active = document.activeElement;
    return Boolean(
      active &&
      active.closest &&
      active.closest('.detail') &&
      (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(String(active.tagName || '')))
    );
  }

  function captureListAnchor(container) {
    if (!container) return null;
    const prevScroll = container.scrollTop;
    if (prevScroll <= 1) return { attr: null, val: null, offset: 0, scrollTop: 0 };
    const cRect = container.getBoundingClientRect();
    const rows = container.querySelectorAll('[data-key], [data-id]');
    for (const el of rows) {
      const attr = el.hasAttribute('data-key') ? 'data-key' : 'data-id';
      const val = el.getAttribute(attr);
      if (!val) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > cRect.top + 1 && r.top < cRect.bottom) {
        return { attr, val, offset: r.top - cRect.top, scrollTop: prevScroll };
      }
    }
    return { attr: null, val: null, offset: 0, scrollTop: prevScroll };
  }

  function restoreListAnchor(container, anchor) {
    if (!container || !anchor) return;
    if (anchor.attr && anchor.val) {
      const el = container.querySelector('[' + anchor.attr + '="' + cssAttrVal(anchor.val) + '"]');
      if (el) {
        const cRect = container.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        container.scrollTop += (r.top - cRect.top) - anchor.offset;
        return;
      }
    }
    container.scrollTop = anchor.scrollTop;
  }

  function captureDetailAnchor(bodyEl) {
    if (!bodyEl) return null;
    const prevScroll = bodyEl.scrollTop;
    if (prevScroll <= 1) return { kind: 'scroll', scrollTop: 0 };
    const bodyRect = bodyEl.getBoundingClientRect();
    const comments = bodyEl.querySelectorAll('[data-comment-id]');
    for (const el of comments) {
      const r = el.getBoundingClientRect();
      if (r.bottom > bodyRect.top + 1 && r.top < bodyRect.bottom) {
        return { kind: 'comment', id: el.getAttribute('data-comment-id'), offset: r.top - bodyRect.top, scrollTop: prevScroll };
      }
    }
    for (const attr of ['data-detail-comments', 'data-detail-description']) {
      const el = bodyEl.querySelector('[' + attr + ']');
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > bodyRect.top + 1 && r.top < bodyRect.bottom) {
        return { kind: 'attr', attr, offset: r.top - bodyRect.top, scrollTop: prevScroll };
      }
    }
    return { kind: 'scroll', scrollTop: prevScroll };
  }

  function restoreDetailAnchor(bodyEl, anchor) {
    if (!bodyEl || !anchor) return;
    if (anchor.kind === 'comment' && anchor.id) {
      const el = bodyEl.querySelector('[data-comment-id="' + cssAttrVal(anchor.id) + '"]');
      if (el) {
        const bodyRect = bodyEl.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        bodyEl.scrollTop += (r.top - bodyRect.top) - anchor.offset;
        return;
      }
    } else if (anchor.kind === 'attr' && anchor.attr) {
      const el = bodyEl.querySelector('[' + anchor.attr + ']');
      if (el) {
        const bodyRect = bodyEl.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        bodyEl.scrollTop += (r.top - bodyRect.top) - anchor.offset;
        return;
      }
    }
    bodyEl.scrollTop = anchor.scrollTop;
  }

  function isElementVisibleInScroll(container, el) {
    if (!container || !el) return false;
    const b = container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.bottom > b.top + 1 && r.top < b.bottom - 1;
  }

  function updateNewCommentsButton(key) {
    const slot = document.getElementById('newCommentsSlot');
    if (!slot) return;
    const ids = (key && state.ticketDetail.pendingNewCommentIdsByKey[key]) || [];
    if (!ids.length || !state.detailOpen || state.selectedTicketKey !== key) {
      if (slot.innerHTML) slot.innerHTML = '';
      return;
    }
    const label = ids.length === 1 ? '1 new comment' : (ids.length + ' new comments');
    const html = '<button type="button" class="btn btn-sm primary new-comments-btn" data-action="scroll-new-comments" data-key="' + esc(key) + '">' + esc(label) + '</button>';
    if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  function pruneVisibleNewComments(key) {
    if (!key) return;
    const td = state.ticketDetail;
    const ids = td.pendingNewCommentIdsByKey[key];
    if (!ids || !ids.length) {
      updateNewCommentsButton(key);
      return;
    }
    const bodyEl = document.querySelector('.detail .detailbody');
    if (!bodyEl) return;
    const remaining = ids.filter((id) => {
      const el = bodyEl.querySelector('[data-comment-id="' + cssAttrVal(id) + '"]');
      if (!el) return false;
      return !isElementVisibleInScroll(bodyEl, el);
    });
    if (remaining.length > 0) td.pendingNewCommentIdsByKey[key] = remaining;
    else delete td.pendingNewCommentIdsByKey[key];
    updateNewCommentsButton(key);
  }

  function scrollToNewComments(key) {
    const td = state.ticketDetail;
    const ids = td.pendingNewCommentIdsByKey[key];
    if (!ids || !ids.length) return;
    const bodyEl = document.querySelector('.detail .detailbody');
    if (!bodyEl) return;
    for (const id of ids) {
      const el = bodyEl.querySelector('[data-comment-id="' + cssAttrVal(id) + '"]');
      if (el) {
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'auto' });
        break;
      }
    }
    pruneVisibleNewComments(key);
  }

  function rerenderDetailPreservingTyping(targetKey, anchorOverride) {
    if (!state.detailOpen || (targetKey && state.selectedTicketKey !== targetKey)) return;
    const detailEl = document.querySelector('.detail');
    if (!detailEl || !state.snapshot) return;
    const bodyBefore = detailEl.querySelector('.detailbody');
    const anchor = anchorOverride || captureDetailAnchor(bodyBefore);
    const active = document.activeElement;
    let focusInfo = null;
    if (active && active.closest && active.closest('.detail')) {
      const wf = active.getAttribute && active.getAttribute('data-write-field');
      const wk = active.getAttribute && active.getAttribute('data-key');
      if (wf && wk) {
        focusInfo = {
          wf,
          wk,
          start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
          end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null
        };
      }
    }
    setHtmlKeepingInsight(detailEl, renderDetail(state.snapshot));
    const bodyAfter = detailEl.querySelector('.detailbody');
    restoreDetailAnchor(bodyAfter, anchor);
    updateNewCommentsButton(state.selectedTicketKey);
    if (focusInfo) {
      const selector = '[data-write-field="' + cssAttrVal(focusInfo.wf) + '"][data-key="' + cssAttrVal(focusInfo.wk) + '"]';
      const restored = detailEl.querySelector(selector);
      if (restored) {
        restored.focus();
        if (focusInfo.start !== null && typeof restored.setSelectionRange === 'function') {
          try {
            restored.setSelectionRange(focusInfo.start, focusInfo.end !== null ? focusInfo.end : focusInfo.start);
          } catch {
            // Non-text inputs (e.g. select) do not support selection ranges
          }
        }
      }
    }
    scrollTargetCommentOnce();
  }

  function domElementMatchesHtml(el, nextHtml) {
    if (el && el.__ddHtml === nextHtml) return { match: true, nextEl: null };
    const tmp = document.createElement('div');
    tmp.innerHTML = nextHtml;
    const nextEl = tmp.firstElementChild;
    if (el && nextEl && el.outerHTML === nextEl.outerHTML) {
      el.__ddHtml = nextHtml;
      return { match: true, nextEl: null };
    }
    if (nextEl) nextEl.__ddHtml = nextHtml;
    return { match: false, nextEl };
  }

  function refreshAfterTicketWrite(key) {
    if (state.detailOpen && state.selectedTicketKey === key) {
      rerenderDetailPreservingTyping(key);
      if (state.snapshot) {
        patchShellInPlace(state.snapshot);
        if (state.tab !== 'board' && state.tab !== 'sprint' && state.tab !== 'backlog') {
          renderItems(state.snapshot);
        }
      }
      return;
    }
    render();
  }

  function patchDetailContentSlotInPlace(key) {
    const slot = document.getElementById('detailContentSlot');
    if (!slot || state.selectedTicketKey !== key || !state.snapshot) return false;
    const detailEl = document.querySelector('.detail');
    const bodyEl = detailEl && detailEl.querySelector('.detailbody');
    const ticket = currentTicket();
    if (!ticket) return false;
    const snap = state.snapshot;
    const provider = ticket.provider || trackerOfKey(key);
    if (!isDetailSourceId(provider)) return false;
    const td = state.ticketDetail;
    const data = td.dataByKey[key];
    const loading = Boolean(td.loadingByKey[key]);
    const err = td.errorByKey[key];

    const descSec = slot.querySelector('[data-detail-description]');
    const commentsSec = slot.querySelector('[data-detail-comments]');
    if (!data || !descSec || !commentsSec) {
      const nextHtml = renderDetailContentInner(ticket, snap);
      if (slot.__ddHtml === nextHtml) return true;
      const anchor = captureDetailAnchor(bodyEl);
      slot.innerHTML = nextHtml;
      slot.__ddHtml = nextHtml;
      restoreDetailAnchor(bodyEl, anchor);
      scrollTargetCommentOnce();
      updateNewCommentsButton(key);
      return true;
    }

    const anchor = captureDetailAnchor(bodyEl);
    let mutated = false;
    try {

    // 1. Reload error line above description.
    const nextErrHtml = renderDetailReloadErrorHtml(key, provider, data, err);
    const curErrEl = slot.querySelector('[data-detail-reload-error]');
    if (nextErrHtml) {
      const cmp = domElementMatchesHtml(curErrEl, nextErrHtml);
      if (!cmp.match && cmp.nextEl) {
        if (curErrEl) curErrEl.replaceWith(cmp.nextEl);
        else slot.insertBefore(cmp.nextEl, descSec);
        mutated = true;
      }
    } else if (curErrEl) {
      curErrEl.remove();
      mutated = true;
    }

    // 2. Refreshing indicator toggled in place (no layout shift, no DOM replacement).
    const refEl = descSec.querySelector('.detail-refreshing');
    if (refEl) {
      if (loading && !refEl.classList.contains('is-on')) {
        refEl.classList.add('is-on');
        refEl.removeAttribute('aria-hidden');
      } else if (!loading && refEl.classList.contains('is-on')) {
        refEl.classList.remove('is-on');
        refEl.setAttribute('aria-hidden', 'true');
      }
    }

    // 3. Description content (only update if changed).
    const descText = typeof data.description === 'string' ? data.description : '';
    const nextDescHtml = descText.trim()
      ? '<div class="detail-text">' + esc(descText) + '</div>'
      : '<div class="detail-empty tiny">No description.</div>';
    const descHead = descSec.firstElementChild;
    const curDescBody = descHead ? descHead.nextElementSibling : null;
    {
      const cmp = domElementMatchesHtml(curDescBody, nextDescHtml);
      if (!cmp.match && cmp.nextEl) {
        if (curDescBody) curDescBody.replaceWith(cmp.nextEl);
        else descSec.appendChild(cmp.nextEl);
        mutated = true;
      }
    }

    // 4. Comments count heading.
    const comments = Array.isArray(data.comments) ? data.comments : [];
    const nextHeading = 'Comments (' + comments.length + ')';
    const headEl = commentsSec.querySelector('b.section');
    if (headEl && headEl.textContent !== nextHeading) {
      headEl.textContent = nextHeading;
    }

    // 5. Comments list patched incrementally by data-comment-id (preserves unchanged DOM nodes, selection, <details>).
    const targetEvId = td.targetCommentEventId;
    const targetEv = targetEvId ? snap.events.find((e) => e.id === targetEvId && e.ticketKey === key && e.kind === 'comment') : null;
    const targetSuffix = targetEv ? targetEv.id.split(':').pop() : null;
    let listEl = commentsSec.querySelector('.detail-comments');
    const emptyEl = commentsSec.querySelector('.detail-empty');
    if (comments.length === 0) {
      if (listEl) {
        const tmp = document.createElement('div');
        tmp.innerHTML = '<div class="detail-empty tiny">No comments yet.</div>';
        listEl.replaceWith(tmp.firstElementChild);
        mutated = true;
      }
    } else {
      if (!listEl) {
        listEl = document.createElement('div');
        listEl.className = 'detail-comments';
        if (emptyEl) emptyEl.replaceWith(listEl);
        else if (headEl && headEl.nextSibling) commentsSec.insertBefore(listEl, headEl.nextSibling);
        else commentsSec.appendChild(listEl);
        mutated = true;
      }
      const existingById = new Map();
      for (const node of Array.from(listEl.children)) {
        const cid = node.getAttribute && node.getAttribute('data-comment-id');
        if (cid !== null) existingById.set(cid, node);
      }
      const keepSet = new Set();
      let cursor = listEl.firstElementChild;
      for (const c of comments) {
        const cid = String(c.id);
        keepSet.add(cid);
        const cHtml = renderSingleCommentHtml(c, targetSuffix, targetEv);
        let node = existingById.get(cid);
        if (node) {
          const cmp = domElementMatchesHtml(node, cHtml);
          if (!cmp.match && cmp.nextEl) {
            if (cursor === node) cursor = cmp.nextEl;
            node.replaceWith(cmp.nextEl);
            node = cmp.nextEl;
            mutated = true;
          }
        } else {
          const tmp = document.createElement('div');
          tmp.innerHTML = cHtml;
          node = tmp.firstElementChild;
          if (node) {
            node.__ddHtml = cHtml;
            mutated = true;
          }
        }
        if (node) {
          if (node !== cursor) {
            listEl.insertBefore(node, cursor);
            mutated = true;
          } else {
            cursor = cursor ? cursor.nextElementSibling : null;
          }
        }
      }
      for (const [cid, node] of existingById.entries()) {
        if (!keepSet.has(cid)) {
          node.remove();
          mutated = true;
        }
      }
    }

    // 6. Truncation notice.
    const sourceUrl = safeHref((data && data.sourceUrl) || ticket.url);
    const sourceLabel = PROVIDER_NAMES[provider] || provider;
    const nextTruncHtml = data && data.truncated && data.truncatedMessage
      ? '<div class="hint-box warn" role="note" data-detail-truncated="true">' + esc(data.truncatedMessage) +
        (sourceUrl ? ' <button type="button" class="textbtn" data-action="open-external" data-url="' + esc(sourceUrl) + '">Open in ' + esc(sourceLabel) + '</button>' : '') +
        '</div>'
      : '';
    const curTruncEl = commentsSec.querySelector('[data-detail-truncated]');
    if (nextTruncHtml) {
      const cmp = domElementMatchesHtml(curTruncEl, nextTruncHtml);
      if (!cmp.match && cmp.nextEl) {
        if (curTruncEl) curTruncEl.replaceWith(cmp.nextEl);
        else commentsSec.appendChild(cmp.nextEl);
        mutated = true;
      }
    } else if (curTruncEl) {
      curTruncEl.remove();
      mutated = true;
    }

    if (mutated) {
      restoreDetailAnchor(bodyEl, anchor);
    }
    scrollTargetCommentOnce();
    updateNewCommentsButton(key);
    return true;
    } catch (patchErr) {
      const errName = patchErr && patchErr.name ? String(patchErr.name) : 'Error';
      const errMsg = patchErr && patchErr.message ? String(patchErr.message) : String(patchErr);
      console.warn('Delivery Desk: detail content patch failed, falling back to full render:', errName, errMsg);
      rerenderDetailPreservingTyping(key, anchor);
      return true;
    }
  }

  function updateDetailContentSlotIfTyping(key) {
    return patchDetailContentSlotInPlace(key);
  }

  function removeOnceHtml(html, part) {
    return part ? html.replace(part, '') : html;
  }

  // Sets the .ticket-people element's content, or adds or removes it, without rebuilding the rest of the head.
  function setTicketPeopleLine(headSlot, peopleHtml) {
    const cur = headSlot.querySelector('.ticket-people');
    const tpl = document.createElement('template');
    tpl.innerHTML = peopleHtml;
    const next = tpl.content.firstElementChild;
    if (!next) {
      if (cur) cur.remove();
      return;
    }
    if (cur) {
      cur.innerHTML = next.innerHTML;
      return;
    }
    const h2 = headSlot.querySelector('h2');
    if (h2) h2.after(next);
    else headSlot.prepend(next);
  }

  function patchDetailInPlace(snap) {
    if (!state.detailOpen) return;
    const detailEl = document.querySelector('.detail');
    if (!detailEl) return;
    const ev = currentEvent();
    const ticket = currentTicket();
    if (!ev && !ticket) {
      const headSlot = document.getElementById('detailHeadSlot');
      const followBtn = headSlot && headSlot.querySelector('[data-action="toggle-follow"]');
      if (followBtn) {
        const hadFocus = followBtn === document.activeElement || followBtn.contains(document.activeElement);
        followBtn.remove();
        state.lastDetailHeadHtml = '';
        if (hadFocus) {
          const fallback = headSlot.querySelector('[data-action="close-detail"]') || detailEl.querySelector('[data-action="go-back"]');
          if (fallback && typeof fallback.focus === 'function') fallback.focus({ preventScroll: true });
        }
      }
      return;
    }
    const headSlot = document.getElementById('detailHeadSlot');
    const timelineSlot = document.getElementById('detailTimelineSlot');
    const actionSlot = document.getElementById('detailActionSlot');
    if (!headSlot || !timelineSlot || !actionSlot) {
      rerenderDetailPreservingTyping(state.selectedTicketKey);
      return;
    }
    const activeEv = ev || (ticket ? snap.events.find((x) => x.ticketKey === ticket.key) : null);
    const bodyEl = detailEl.querySelector('.detailbody');
    const headAnchor = captureDetailAnchor(bodyEl);
    try {
      const nextHeadHtml = renderDetailHeadInnerHtml(ticket, activeEv, snap);
      const editingInHead = Boolean(
        document.activeElement &&
        headSlot.contains(document.activeElement) &&
        (document.activeElement.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(String(document.activeElement.tagName || '')))
      );
      const nextPeopleHtml = ticket ? ticketPeopleLineHtml(ticket) : '';
      if (!editingInHead && nextHeadHtml !== state.lastDetailHeadHtml) {
        // Only the people line changed: touch that element alone, so focus and selection in the title survive.
        const sameShell = removeOnceHtml(state.lastDetailHeadHtml, state.lastDetailPeopleHtml) === removeOnceHtml(nextHeadHtml, nextPeopleHtml);
        if (sameShell) setTicketPeopleLine(headSlot, nextPeopleHtml);
        else setHtmlKeepingInsight(headSlot, nextHeadHtml);
        state.lastDetailHeadHtml = nextHeadHtml;
        state.lastDetailPeopleHtml = nextPeopleHtml;
        restoreDetailAnchor(bodyEl, headAnchor);
      }
      if (ticket) {
        patchDetailContentSlotInPlace(ticket.key);
      }
      const nextTimelineHtml = renderDetailTimelineHtml(ticket, snap);
      if (nextTimelineHtml !== state.lastDetailTimelineHtml) {
        setHtmlKeepingInsight(timelineSlot, nextTimelineHtml);
        state.lastDetailTimelineHtml = nextTimelineHtml;
      }
      const nextActionHtml = renderDetailActionHtml(ticket, activeEv, snap);
      if (nextActionHtml !== state.lastDetailActionHtml) {
        actionSlot.innerHTML = nextActionHtml;
        state.lastDetailActionHtml = nextActionHtml;
      }
      if (ticket) {
        updateNewCommentsButton(ticket.key);
      }
    } catch (patchErr) {
      const errName = patchErr && patchErr.name ? String(patchErr.name) : 'Error';
      const errMsg = patchErr && patchErr.message ? String(patchErr.message) : String(patchErr);
      console.warn('Delivery Desk: detail patch failed, falling back to full render:', errName, errMsg);
      rerenderDetailPreservingTyping(state.selectedTicketKey, headAnchor);
    }
    fillJenkinsInsightSlots();
  }

  function scrollTargetCommentOnce() {
    const td = state.ticketDetail;
    if (!td.targetCommentEventId || td.scrolledForEventId === td.targetCommentEventId) return;
    const target = document.querySelector('.detail [data-comment-target="true"]');
    if (target) {
      td.scrolledForEventId = td.targetCommentEventId;
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center', behavior: 'auto' });
      }
    }
  }

  function ensureOpenTicketLoaded(opts) {
    if (!state.detailOpen || !state.snapshot) return;
    const ticket = currentTicket();
    if (!ticket || !ticket.key) return;
    const key = ticket.key;
    const prov = ticket.provider || trackerOfKey(key);
    const td = state.ticketDetail;
    const tw = state.ticketWrite;
    const snap = state.snapshot;
    const forceDetail = Boolean(opts && opts.forceDetail);

    if (isDetailSourceId(prov)) {
      const loaded = td.dataByKey[key];
      const isLoadingDetail = Boolean(td.loadingByKey[key]);
      const hasDetailErr = Boolean(td.errorByKey[key]);
      const ticketUpdatedAt = typeof ticket.updatedAt === 'number' ? ticket.updatedAt : 0;
      const failedAt = typeof td.errorUpdatedAtByKey[key] === 'number' ? td.errorUpdatedAtByKey[key] : null;
      const staleDetail = Boolean(
        loaded &&
        typeof ticket.updatedAt === 'number' &&
        ticket.updatedAt > (loaded.fetchedForUpdatedAt || 0)
      );
      const seenEvIds = td.commentEventIdsAtFetchByKey[key];
      const hasNewCommentEvent = Boolean(
        loaded &&
        seenEvIds &&
        snap.events.some((e) => e.ticketKey === key && e.kind === 'comment' && !seenEvIds.has(e.id))
      );
      const retryBlockedByError = Boolean(hasDetailErr && (failedAt === null || ticketUpdatedAt <= failedAt));
      const needReload = Boolean((staleDetail && !retryBlockedByError) || hasNewCommentEvent);
      if ((!loaded && !isLoadingDetail && !hasDetailErr) || (needReload && !isLoadingDetail)) {
        void loadTicketDetail(key, prov, (needReload || forceDetail) ? { force: true } : undefined);
      }
    }

    const writesOn = Boolean(snap.settings && snap.settings.allowTicketWrites);
    if (writesOn && isWritableProviderId(prov)) {
      const hasMeta = Boolean(tw.metaByKey[key]);
      const isLoadingMeta = Boolean(tw.loadingByKey[key]);
      if (!hasMeta && !isLoadingMeta) {
        void loadTicketWriteMeta(key, prov);
      }
    }
  }

  function invalidateProviderDetail(provider, reloadOpen) {
    if (!provider) return;
    const td = state.ticketDetail;
    const tw = state.ticketWrite;
    td.epochByProvider[provider] = (td.epochByProvider[provider] || 0) + 1;
    const openKey = state.detailOpen ? state.selectedTicketKey : null;
    const openBelongs = Boolean(openKey && trackerOfKey(openKey) === provider);
    for (const k of Object.keys(td.dataByKey)) {
      if (trackerOfKey(k) === provider) delete td.dataByKey[k];
    }
    for (const k of Object.keys(td.loadingByKey)) {
      if (trackerOfKey(k) === provider) delete td.loadingByKey[k];
    }
    for (const k of Object.keys(td.errorByKey)) {
      if (trackerOfKey(k) === provider) delete td.errorByKey[k];
    }
    for (const k of Object.keys(td.errorUpdatedAtByKey)) {
      if (trackerOfKey(k) === provider) delete td.errorUpdatedAtByKey[k];
    }
    for (const k of Object.keys(td.commentEventIdsAtFetchByKey)) {
      if (trackerOfKey(k) === provider) delete td.commentEventIdsAtFetchByKey[k];
    }
    for (const k of Object.keys(td.pendingNewCommentIdsByKey)) {
      if (trackerOfKey(k) === provider) delete td.pendingNewCommentIdsByKey[k];
    }
    for (const k of Object.keys(tw.metaByKey)) {
      if (trackerOfKey(k) === provider) delete tw.metaByKey[k];
    }
    for (const k of Object.keys(tw.loadingByKey)) {
      if (trackerOfKey(k) === provider) delete tw.loadingByKey[k];
    }
    // Never clear tw.draftByKey: keep typed comment and edit drafts.
    if (openBelongs && openKey) {
      rerenderDetailPreservingTyping(openKey);
      if (reloadOpen) {
        ensureOpenTicketLoaded({ forceDetail: true });
      }
    }
  }

  async function loadTicketDetail(key, provider, opts) {
    if (!key || !isDetailSourceId(provider)) return;
    const td = state.ticketDetail;
    const force = Boolean((opts && opts.force) || td.errorByKey[key]);
    const existing = td.dataByKey[key];
    if (!force && existing && td.loadingByKey[key]) return;
    const seq = (td.reqSeqByKey[key] || 0) + 1;
    td.reqSeqByKey[key] = seq;
    const epoch = td.epoch;
    const provEpoch = td.epochByProvider[provider] || 0;
    const tObj = (state.snapshot && state.snapshot.tickets.find((t) => t.key === key)) || state.workTicketsByKey[key];
    const baseUpdatedAt = (tObj && typeof tObj.updatedAt === 'number') ? tObj.updatedAt : 0;
    const prevCommentEvIds = (state.snapshot && Array.isArray(state.snapshot.events) ? state.snapshot.events : [])
      .filter((e) => e.ticketKey === key && e.kind === 'comment')
      .map((e) => e.id);
    td.commentEventIdsAtFetchByKey[key] = new Set(prevCommentEvIds);
    td.loadingByKey[key] = true;
    delete td.errorByKey[key];
    delete td.errorUpdatedAtByKey[key];
    if (state.detailOpen && state.selectedTicketKey === key) {
      patchDetailContentSlotInPlace(key);
    }
    try {
      const res = await req('delivery.getTicketDetail', { ticketKey: key, provider, ...(force ? { force: true } : {}) });
      if (td.epoch !== epoch || (td.epochByProvider[provider] || 0) !== provEpoch || td.reqSeqByKey[key] !== seq) return;
      if (res && res.ok) {
        const prevLoaded = td.dataByKey[key];
        const prevIds = prevLoaded && Array.isArray(prevLoaded.comments)
          ? new Set(prevLoaded.comments.map((c) => String(c.id)))
          : null;
        const addedComments = prevIds && Array.isArray(res.comments)
          ? res.comments.filter((c) => !prevIds.has(String(c.id)))
          : [];
        const ownBody = opts && typeof opts.ownCommentBody === 'string' ? opts.ownCommentBody.trim() : '';
        const ownIdSuffixes = new Set(
          Array.isArray(opts && opts.ownWrittenEventIds)
            ? opts.ownWrittenEventIds.map((eid) => String(eid).split(':').pop()).filter(Boolean)
            : []
        );
        let skippedOwn = false;
        const addedIds = addedComments
          .filter((c) => {
            const cid = String(c.id);
            if (ownIdSuffixes.has(cid)) return false;
            if (ownBody && !skippedOwn && typeof c.body === 'string' && c.body.trim() === ownBody) {
              skippedOwn = true;
              return false;
            }
            return true;
          })
          .map((c) => String(c.id));
        td.dataByKey[key] = {
          ...res,
          fetchedForUpdatedAt: Math.max(baseUpdatedAt, (typeof res.updatedAt === 'number' ? res.updatedAt : 0))
        };
        delete td.assigneeOverrideByKey[key];
        if (addedIds.length > 0 && state.detailOpen && state.selectedTicketKey === key) {
          const curPending = td.pendingNewCommentIdsByKey[key] || [];
          const merged = curPending.slice();
          for (const id of addedIds) {
            if (!merged.includes(id)) merged.push(id);
          }
          td.pendingNewCommentIdsByKey[key] = merged;
        }
        delete td.errorByKey[key];
        delete td.errorUpdatedAtByKey[key];
      } else {
        td.errorByKey[key] = (res && res.message) || 'Could not load full ticket details.';
        td.errorUpdatedAtByKey[key] = baseUpdatedAt;
      }
    } catch (err) {
      if (td.epoch !== epoch || (td.epochByProvider[provider] || 0) !== provEpoch || td.reqSeqByKey[key] !== seq) return;
      td.errorByKey[key] = safeErrText(err);
      td.errorUpdatedAtByKey[key] = baseUpdatedAt;
    } finally {
      if (td.epoch === epoch && (td.epochByProvider[provider] || 0) === provEpoch && td.reqSeqByKey[key] === seq) {
        td.loadingByKey[key] = false;
        if (state.detailOpen && state.selectedTicketKey === key) {
          patchDetailInPlace(state.snapshot);
          pruneVisibleNewComments(key);
        }
      }
    }
  }

  function isWritableProviderId(p) {
    return p === 'kerjan' || p === 'jira' || p === 'linear';
  }

  function ensureWriteDraft(key, meta) {
    const tw = state.ticketWrite;
    const t = meta && meta.ticket;
    if (!tw.draftByKey[key]) {
      tw.draftByKey[key] = {
        comment: '',
        statusId: '',
        title: t ? t.title : '',
        description: t ? t.description : '',
        estimate: t && t.estimate !== null && t.estimate !== undefined ? String(t.estimate) : '',
        assigneeId: t && t.assigneeId ? t.assigneeId : '',
        expected: t ? {
          title: t.title,
          description: t.description,
          estimate: t.estimate !== null && t.estimate !== undefined ? t.estimate : null,
          assigneeId: t.assigneeId || null
        } : {}
      };
    }
    return tw.draftByKey[key];
  }

  function isWriteDraftDirty(key) {
    const tw = state.ticketWrite;
    const d = tw.draftByKey[key];
    if (!d) return false;
    if (d.comment && d.comment.trim()) return true;
    const exp = d.expected || {};
    if (d.title !== (exp.title || '')) return true;
    if (d.description !== (exp.description || '')) return true;
    const expEst = exp.estimate !== null && exp.estimate !== undefined ? String(exp.estimate) : '';
    if (String(d.estimate || '') !== expEst) return true;
    const expAss = exp.assigneeId || '';
    if (String(d.assigneeId || '') !== expAss) return true;
    return false;
  }

  function draftBadge(key) {
    return key && isWriteDraftDirty(key)
      ? ' <span class="tag amber draft-badge" data-draft-badge="' + esc(key) + '">Draft</span>'
      : '';
  }

  async function loadTicketWriteMeta(key, provider) {
    const tw = state.ticketWrite;
    const td = state.ticketDetail;
    if (!key || !isWritableProviderId(provider)) return;
    if (!state.snapshot || !state.snapshot.settings || !state.snapshot.settings.allowTicketWrites) return;
    if (tw.loadingByKey[key]) return;
    const epoch = td.epoch;
    const provEpoch = td.epochByProvider[provider] || 0;
    const writeEpoch = tw.epoch;
    tw.loadingByKey[key] = true;
    if (state.detailOpen && state.selectedTicketKey === key && !tw.metaByKey[key]) {
      rerenderDetailPreservingTyping(key);
    }
    try {
      const res = await req('delivery.getTicketWriteMeta', { ticketKey: key, provider });
      if (td.epoch !== epoch || (td.epochByProvider[provider] || 0) !== provEpoch || tw.epoch !== writeEpoch) return;
      tw.metaByKey[key] = res;
      if (res && res.ok && res.ticket) {
        const prev = tw.draftByKey[key];
        if (!prev) {
          ensureWriteDraft(key, res);
        } else if (!prev.expected || Object.keys(prev.expected).length === 0) {
          const t = res.ticket;
          prev.title = prev.title || t.title;
          prev.description = prev.description || t.description;
          prev.estimate = prev.estimate || (t.estimate !== null && t.estimate !== undefined ? String(t.estimate) : '');
          prev.assigneeId = prev.assigneeId || (t.assigneeId ? t.assigneeId : '');
          prev.expected = {
            title: t.title,
            description: t.description,
            estimate: t.estimate !== null && t.estimate !== undefined ? t.estimate : null,
            assigneeId: t.assigneeId || null
          };
        }
      }
    } catch (err) {
      if (td.epoch !== epoch || (td.epochByProvider[provider] || 0) !== provEpoch || tw.epoch !== writeEpoch) return;
      tw.metaByKey[key] = { ok: false, code: 'error', message: safeErrText(err), canChangeStatus: false, statusOptions: [], canComment: false, canEdit: false, assignees: [], mode: state.snapshot.mode };
    } finally {
      if (td.epoch === epoch && (td.epochByProvider[provider] || 0) === provEpoch && tw.epoch === writeEpoch) {
        tw.loadingByKey[key] = false;
        if (tw.quickMenuKey === key) {
          render();
        } else if (state.selectedTicketKey === key && state.detailOpen) {
          rerenderDetailPreservingTyping(key);
        }
      }
    }
  }

  function renderQuickStatusMenu(key, provider) {
    const tw = state.ticketWrite;
    const meta = tw.metaByKey[key];
    const busy = Boolean(tw.busyByKey[key]);
    const confirmId = tw.confirmDoneByKey[key];
    if (tw.loadingByKey[key] || !meta) {
      return '<div class="quick-status-menu" role="menu" aria-label="Change status"><div class="tiny" style="padding:6px">Loading statuses…</div></div>';
    }
    if (!meta.ok) {
      return '<div class="quick-status-menu" role="alert"><div class="tiny err-txt">' + esc(meta.message || 'Cannot load statuses.') + '</div><button type="button" class="btn btn-sm" data-action="close-quick-status">Close</button></div>';
    }
    if (!meta.canChangeStatus || !meta.statusOptions.length) {
      return '<div class="quick-status-menu" role="note"><div class="tiny">' + esc(meta.statusBlockedReason || 'No status changes available.') + '</div><button type="button" class="btn btn-sm" data-action="close-quick-status">Close</button></div>';
    }
    if (confirmId) {
      return (
        '<div class="quick-status-menu" role="dialog" aria-label="Confirm Done">' +
        '<div class="tiny"><b>Done is final in Kerjan.</b> Mark ' + esc(key) + ' as Done?</div>' +
        '<div class="line" style="margin-top:6px"><button type="button" class="btn btn-sm primary" data-action="confirm-status-done" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '" data-status-id="' + esc(confirmId) + '"' + (busy ? ' disabled' : '') + '>Confirm Done</button>' +
        '<button type="button" class="btn btn-sm" data-action="cancel-status-done" data-key="' + esc(key) + '">Cancel</button></div></div>'
      );
    }
    return (
      '<div class="quick-status-menu" role="menu" aria-label="Change status for ' + esc(key) + '">' +
      meta.statusOptions.map((o) =>
        o.requiresExtraFields
          ? '<div class="tiny" style="padding:4px 6px">' + esc(displayStatus(o.label)) + ': ' + esc(o.blockedReason || 'Requires extra fields.') + '</div>'
          : '<button type="button" role="menuitem" class="quick-status-opt" data-action="apply-quick-status" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '" data-status-id="' + esc(o.id) + '" data-confirm-final="' + (o.confirmFinal ? '1' : '0') + '"' + (busy ? ' disabled' : '') + '>' + esc(displayStatus(o.label)) + '</button>'
      ).join('') +
      '<button type="button" class="btn btn-sm" data-action="close-quick-status">Close</button></div>'
    );
  }

  function renderTicketEditPanel(ticket, snap) {
    if (!ticket || !snap.settings || !snap.settings.allowTicketWrites) return '';
    const provider = ticket.provider || trackerOfKey(ticket.key);
    if (!isWritableProviderId(provider)) return '';
    const key = ticket.key;
    if (!state.ticketDetail.editOpenByKey[key]) return '';
    const tw = state.ticketWrite;
    const meta = tw.metaByKey[key];
    const busy = Boolean(tw.busyByKey[key]);
    const fb = tw.feedbackByKey[key];
    const conflict = tw.conflictByKey[key];

    if (tw.loadingByKey[key] && !meta) {
      return (
        '<div class="write-panel" data-write-panel="' + esc(key) + '">' +
        '<div class="spread"><b class="section">Edit ticket</b>' +
        '<button type="button" class="btn btn-sm" data-action="cancel-edit-ticket" data-key="' + esc(key) + '">Cancel</button></div>' +
        '<div class="tiny">Loading edit controls…</div></div>'
      );
    }
    if (!meta || !meta.ok) {
      return (
        '<div class="write-panel" data-write-panel="' + esc(key) + '">' +
        '<div class="spread"><b class="section">Edit ticket</b>' +
        '<div class="line"><button type="button" class="btn btn-sm" data-action="retry-write-meta" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '">Retry</button>' +
        '<button type="button" class="btn btn-sm" data-action="cancel-edit-ticket" data-key="' + esc(key) + '">Cancel</button></div></div>' +
        '<div class="hint-box warn" role="alert">' + esc((meta && meta.message) || 'Could not load edit controls.') + '</div></div>'
      );
    }

    const d = ensureWriteDraft(key, meta);
    const t = meta.ticket;
    const confirmDoneId = tw.confirmDoneByKey[key];
    const fbHtml = fb
      ? '<div class="hint-box ' + (fb.ok ? 'ok' : 'warn') + '" role="' + (fb.ok ? 'status' : 'alert') + '" data-write-feedback="true">' + esc(fb.message) + '</div>'
      : '';

    const statusHtml = meta.canChangeStatus && meta.statusOptions.length > 0
      ? '<div class="write-group"><div class="tiny"><b>Status</b></div>' +
        '<div class="line" style="flex-wrap:wrap">' +
        '<label class="sr-only" for="writeStatusSel">New status</label>' +
        '<select id="writeStatusSel" data-write-field="statusId" data-key="' + esc(key) + '">' +
        '<option value="">Choose status…</option>' +
        meta.statusOptions.map((o) =>
          '<option value="' + esc(o.id) + '"' + (d.statusId === o.id ? ' selected' : '') + (o.requiresExtraFields ? ' disabled' : '') + '>' +
          esc(displayStatus(o.label) + (o.requiresExtraFields ? ' (needs fields)' : o.confirmFinal ? ' (final)' : '')) + '</option>'
        ).join('') +
        '</select>' +
        '<button type="button" class="btn btn-sm primary" data-action="submit-write-status" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Updating…' : 'Update status') + '</button>' +
        '</div>' +
        (confirmDoneId
          ? '<div class="hint-box warn" role="dialog" aria-label="Confirm Done"><b>Done is final in Kerjan.</b> ' +
            '<button type="button" class="btn btn-sm primary" data-action="confirm-status-done" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '" data-status-id="' + esc(confirmDoneId) + '"' + (busy ? ' disabled' : '') + '>Confirm Done</button> ' +
            '<button type="button" class="btn btn-sm" data-action="cancel-status-done" data-key="' + esc(key) + '">Cancel</button></div>'
          : '') +
        meta.statusOptions.filter((o) => o.requiresExtraFields && o.blockedReason).map((o) =>
          '<div class="tiny">' + esc(displayStatus(o.label)) + ': ' + esc(o.blockedReason) + (t && t.url ? ' <button type="button" class="textbtn" data-action="open-external" data-url="' + esc(t.url) + '">Open source</button>' : '') + '</div>'
        ).join('') +
        '</div>'
      : (meta.statusBlockedReason ? '<div class="write-group"><div class="tiny"><b>Status:</b> ' + esc(meta.statusBlockedReason) + '</div></div>' : '');

    const conflictHtml = conflict && Array.isArray(conflict.conflicts) && conflict.conflicts.length > 0
      ? '<div class="hint-box warn" role="alert" data-write-conflict="true"><b>Someone else updated this ticket.</b>' +
        conflict.conflicts.map((c) =>
          '<div class="tiny" style="margin-top:4px"><b>' + esc(c.label) + ':</b> Server now has <code>' + esc(c.current) + '</code>; your draft has <code>' + esc(c.yours) + '</code>.</div>'
        ).join('') +
        '<div class="line" style="margin-top:6px;flex-wrap:wrap">' +
        '<button type="button" class="btn btn-sm" data-action="resolve-conflict-server" data-key="' + esc(key) + '">Use server values</button>' +
        '<button type="button" class="btn btn-sm primary" data-action="resolve-conflict-mine" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '"' + (busy ? ' disabled' : '') + '>Save my values</button>' +
        '</div></div>'
      : '';

    const editHtml = meta.canEdit && t
      ? '<div class="write-group">' +
        '<label class="field"><span>Title</span><input type="text" data-write-field="title" data-key="' + esc(key) + '" value="' + esc(d.title) + '"></label>' +
        (t.descriptionEditable
          ? '<label class="field"><span>Description</span><textarea rows="3" data-write-field="description" data-key="' + esc(key) + '">' + esc(d.description) + '</textarea></label>'
          : (t.descriptionBlockedReason ? '<div class="tiny">' + esc(t.descriptionBlockedReason) + (t.url ? ' <button type="button" class="textbtn" data-action="open-external" data-url="' + esc(t.url) + '">Open in Jira</button>' : '') + '</div>' : '')) +
        (t.estimateSupported
          ? '<label class="field"><span>' + esc(t.estimateLabel || 'Estimate') + '</span><input type="text" data-write-field="estimate" data-key="' + esc(key) + '" value="' + esc(d.estimate) + '">' +
            (t.estimateAllowClear === false ? '<span class="tiny">Enter a number (cannot be cleared in Kerjan).</span>' : '') + '</label>'
          : '') +
        (t.assigneeSupported
          ? (() => {
            const assigneeOptions = Array.isArray(meta.assignees) ? meta.assignees.slice() : [];
            if (d.assigneeId && !assigneeOptions.some((a) => a.id === d.assigneeId)) {
              const curName = (t.assigneeId === d.assigneeId && t.assigneeName) ? t.assigneeName : ('User ' + d.assigneeId);
              assigneeOptions.unshift({ id: d.assigneeId, name: curName });
            }
            return (
              '<label class="field"><span>Assignee</span><select data-write-field="assigneeId" data-key="' + esc(key) + '">' +
              (t.unassignAllowed ? '<option value=""' + (!d.assigneeId ? ' selected' : '') + '>Unassigned</option>' : '') +
              assigneeOptions.map((a) => '<option value="' + esc(a.id) + '"' + (d.assigneeId === a.id ? ' selected' : '') + '>' + esc(a.name) + '</option>').join('') +
              '</select></label>'
            );
          })()
          : '') +
        conflictHtml +
        '<div class="line" style="flex-wrap:wrap;margin-top:4px">' +
        '<button type="button" class="btn btn-sm primary" data-action="submit-write-edit" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Saving…' : 'Save changes') + '</button>' +
        '<button type="button" class="btn btn-sm" data-action="cancel-edit-ticket" data-key="' + esc(key) + '">Cancel</button>' +
        '</div></div>'
      : '<div class="line" style="margin-top:4px"><button type="button" class="btn btn-sm" data-action="cancel-edit-ticket" data-key="' + esc(key) + '">Cancel</button></div>';

    return (
      '<div class="write-panel" data-write-panel="' + esc(key) + '">' +
      '<div class="spread"><b class="section">Edit ticket</b><span class="tiny">' + esc(meta.mode === 'demo' ? 'Demo only' : PROVIDER_NAMES[provider]) + '</span></div>' +
      fbHtml + statusHtml + editHtml +
      '</div>'
    );
  }

  function renderSingleCommentHtml(c, targetSuffix, targetEv) {
    const isTarget = Boolean(targetSuffix && (c.id === targetSuffix || (targetEv && targetEv.id.endsWith(':' + c.id))));
    const when = formatDateTime(c.createdAt);
    return (
      '<article class="detail-comment' + (isTarget ? ' is-target' : '') + '"' + (isTarget ? ' data-comment-target="true"' : '') + ' data-comment-id="' + esc(c.id) + '">' +
      '<div class="spread detail-comment-head">' +
      '<strong class="detail-comment-author">' + esc(c.author || 'Unknown') + '</strong>' +
      (when ? '<span class="tiny">' + esc(when) + '</span>' : '') +
      '</div>' +
      '<div class="detail-text">' + esc(c.body || '') + '</div>' +
      '</article>'
    );
  }

  function renderDetailReloadErrorHtml(key, provider, data, err) {
    return data && err
      ? '<div class="hint-box warn detail-reload-error" role="alert" data-detail-reload-error="true">' +
        '<span>Could not refresh this ticket; details below may be out of date (' + esc(err) + ').</span> ' +
        '<button type="button" class="textbtn" data-action="retry-ticket-detail" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '">Retry</button>' +
        '</div>'
      : '';
  }

  function renderDetailContentInner(ticket, snap) {
    const key = ticket.key;
    const provider = ticket.provider || trackerOfKey(key);
    if (!isDetailSourceId(provider)) return '';
    const td = state.ticketDetail;
    const data = td.dataByKey[key];
    const loading = Boolean(td.loadingByKey[key]);
    const err = td.errorByKey[key];
    const fallbackTicketEv = snap.events.find((e) => e.ticketKey === key && e.kind === 'ticket' && e.body);
    const sourceUrl = safeHref((data && data.sourceUrl) || ticket.url);
    const sourceLabel = PROVIDER_NAMES[provider] || provider;

    if (!data && loading) {
      return '<div class="detail-loading tiny" data-detail-loading="true">Loading full description and comments…</div>';
    }
    if (!data && err) {
      return (
        '<div class="detail-error hint-box warn" role="alert" data-detail-error="true">' +
        '<div>' + esc(err) + '</div>' +
        '<div style="margin-top:6px"><button type="button" class="btn btn-sm" data-action="retry-ticket-detail" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '">Retry</button></div>' +
        '</div>' +
        (fallbackTicketEv
          ? '<div class="detail-section"><div class="section">Description <span class="tiny">(shortened preview)</span></div>' +
            '<div class="detail-text">' + esc(fallbackTicketEv.body) + '</div></div>'
          : '')
      );
    }

    const descText = data && typeof data.description === 'string' ? data.description : '';
    const comments = data && Array.isArray(data.comments) ? data.comments : [];
    const targetEvId = td.targetCommentEventId;
    const targetEv = targetEvId ? snap.events.find((e) => e.id === targetEvId && e.ticketKey === key && e.kind === 'comment') : null;
    const targetSuffix = targetEv ? targetEv.id.split(':').pop() : null;

    const commentsHtml = comments.length === 0
      ? '<div class="detail-empty tiny">No comments yet.</div>'
      : '<div class="detail-comments">' + comments.map((c) => renderSingleCommentHtml(c, targetSuffix, targetEv)).join('') + '</div>';

    const truncHtml = data && data.truncated && data.truncatedMessage
      ? '<div class="hint-box warn" role="note" data-detail-truncated="true">' + esc(data.truncatedMessage) +
        (sourceUrl ? ' <button type="button" class="textbtn" data-action="open-external" data-url="' + esc(sourceUrl) + '">Open in ' + esc(sourceLabel) + '</button>' : '') +
        '</div>'
      : '';

    const reloadErrHtml = renderDetailReloadErrorHtml(key, provider, data, err);

    return (
      reloadErrHtml +
      '<div class="detail-section" data-detail-description="true">' +
      '<div class="spread"><b class="section">Description</b><span class="tiny detail-refreshing' + (loading ? ' is-on' : '') + '"' + (loading ? '' : ' aria-hidden="true"') + '>Refreshing…</span></div>' +
      (descText.trim()
        ? '<div class="detail-text">' + esc(descText) + '</div>'
        : '<div class="detail-empty tiny">No description.</div>') +
      '</div>' +
      '<div class="detail-section" data-detail-comments="true">' +
      '<b class="section">Comments (' + comments.length + ')</b>' +
      commentsHtml +
      truncHtml +
      '</div>'
    );
  }

  function renderCommentComposer(ticket, snap) {
    if (!ticket) return '';
    const key = ticket.key;
    const provider = ticket.provider || trackerOfKey(key);
    if (!isDetailSourceId(provider)) return '';
    const data = state.ticketDetail.dataByKey[key];
    const sourceUrl = safeHref((data && data.sourceUrl) || ticket.url);
    if (provider === 'github') {
      return (
        '<div class="hint-box detail-comment-hint" role="note" data-comment-readonly="true">' +
        'GitHub comments are read-only here.' +
        (sourceUrl ? ' <button type="button" class="textbtn" data-action="open-external" data-url="' + esc(sourceUrl) + '">Open in GitHub</button>' : '') +
        '</div>'
      );
    }
    if (!snap.settings || !snap.settings.allowTicketWrites) {
      return (
        '<div class="hint-box detail-comment-hint" role="note" data-comment-disabled="true">' +
        'To add a comment, turn on Settings &gt; Mode &amp; safety options &gt; Allow ticket updates. ' +
        '<button type="button" class="textbtn" data-action="open-settings">Open Settings</button>' +
        '</div>'
      );
    }
    const tw = state.ticketWrite;
    const meta = tw.metaByKey[key];
    const busy = Boolean(tw.busyByKey[key]);
    const fb = tw.feedbackByKey[key];
    if (meta && meta.ok && meta.canComment === false) {
      return (
        '<div class="hint-box detail-comment-hint" role="note" data-comment-blocked="true">' +
        esc(meta.commentBlockedReason || 'Comments are not available for this ticket.') +
        '</div>'
      );
    }
    if (meta && !meta.ok) {
      return (
        '<div class="hint-box warn detail-comment-hint" role="alert" data-comment-blocked="true">' +
        esc(meta.message || 'Could not load comment controls.') +
        ' <button type="button" class="textbtn" data-action="retry-write-meta" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '">Retry</button>' +
        '</div>'
      );
    }
    if (!meta && !tw.loadingByKey[key]) {
      return (
        '<div class="hint-box warn detail-comment-hint" role="alert" data-comment-blocked="true">' +
        'Comment controls are not loaded.' +
        ' <button type="button" class="textbtn" data-action="retry-write-meta" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '">Retry</button>' +
        '</div>'
      );
    }
    const draft = ensureWriteDraft(key, meta);
    const fbHtml = !state.ticketDetail.editOpenByKey[key] && fb
      ? '<div class="hint-box ' + (fb.ok ? 'ok' : 'warn') + '" role="' + (fb.ok ? 'status' : 'alert') + '" data-write-feedback="true">' + esc(fb.message) + '</div>'
      : '';
    return (
      '<div class="comment-box" data-comment-box="' + esc(key) + '">' +
      '<label class="field"><span>Add a comment</span>' +
      '<textarea rows="3" data-write-field="comment" data-key="' + esc(key) + '" placeholder="Write a comment…">' + esc(draft.comment) + '</textarea></label>' +
      '<div class="line" style="flex-wrap:wrap">' +
      '<button type="button" class="btn btn-sm primary" data-action="submit-write-comment" data-key="' + esc(key) + '" data-provider="' + esc(provider) + '"' + (busy || !meta || !meta.ok ? ' disabled' : '') + '>' +
      (busy ? 'Sending…' : 'Send comment') + '</button>' +
      (tw.loadingByKey[key] && !meta ? '<span class="tiny">Checking permissions…</span>' : '') +
      '</div>' +
      fbHtml +
      '</div>'
    );
  }

  // Assignee and creator under the title. A loaded detail is the source of truth (null = Unassigned,
  // missing = unknown, left out); before it loads, the row's values are used. While the names are not
  // known yet the line's slot is kept (min-height in CSS), so the text below it does not move when they arrive.
  function ticketPeopleLineHtml(ticket) {
    const loaded = state.ticketDetail.dataByKey[ticket.key];
    const detailOk = Boolean(loaded && loaded.ok);
    const base = detailOk ? loaded : ticket;
    // After a saved assignee change the override replaces only the assignee, until a detail load succeeds.
    const override = state.ticketDetail.assigneeOverrideByKey[ticket.key];
    const src = override ? { assignee: override.assignee, creator: base.creator } : base;
    const parts = [];
    if (src.assignee === null) parts.push('Unassigned');
    else if (src.assignee) parts.push('Assigned to ' + esc(src.assignee));
    if (src.creator) parts.push('Created by ' + esc(src.creator));
    if (parts.length === 0 && detailOk) return '';
    return '<div class="tiny ticket-people">' + parts.join(' · ') + '</div>';
  }

  function renderDetailHeadInnerHtml(ticket, activeEv, snap) {
    const keyLabel = ticket ? ticket.key : (activeEv && activeEv.ticketKey ? activeEv.ticketKey : 'Not linked');
    const title = ticket ? ticket.title : (activeEv ? displayEventTitle(activeEv) : 'Activity');
    const stateBadge = ticket ? tag(displayStatus(ticket.state), ticket.tone) : (activeEv && activeEv.stateLabel ? tag(displayStatus(activeEv.stateLabel), activeEv.stateTone) : '');
    const corr = (ticket && ticket.correlation) || (activeEv && activeEv.correlation) || { status: 'belum_terhubung', reason: '' };
    const corrMeta = CORR_META[corr.status] || CORR_META.belum_terhubung;
    const primaryTracker = ticket ? trackerOfKey(ticket.key) : 'kerjan';
    const corrWarning =
      corr.status === 'tidak_cocok'
        ? '<div class="corr-banner danger">' + icon('warn', 16) + '<span><b>Correlation mismatch:</b> ' + esc(corr.reason) + '</span></div>'
        : corr.status === 'ambigu'
          ? '<div class="corr-banner">' + icon('warn', 16) + '<span><b>Correlation ambiguous:</b> ' + esc(corr.reason) + '</span></div>'
          : '';
    return (
      '<button type="button" class="back" data-action="go-back">' + icon('back', 14) + 'Back to ' + esc(tabLabelOf(state.tab)) + '</button>' +
      '<div class="detail-top">' +
      '<div class="line" style="flex-wrap:wrap"><span class="mono">' + esc(keyLabel) + '</span>' + stateBadge + tag(corrMeta.label, corrMeta.cls) + '</div>' +
      '<div class="detail-top-actions">' +
      (ticket && snap.tickets.some((t) => t.key === ticket.key)
        ? '<button type="button" class="follow ' + (ticket.follow ? 'on' : '') + '" data-action="toggle-follow" data-key="' + esc(ticket.key) + '" aria-pressed="' + ticket.follow + '">' +
          icon('bell', 15) + (ticket.follow ? 'Following' : 'Follow') + '</button>'
        : '') +
      '<button type="button" class="icon detail-close" data-action="close-detail" title="Close details" aria-label="Close details">' + icon('close', 16) + '</button>' +
      '</div>' +
      '</div>' +
      '<h2>' + esc(title) + '</h2>' +
      (ticket ? ticketPeopleLineHtml(ticket) : '') +
      '<div class="s">' + esc((ticket && ticket.repo) || (activeEv && activeEv.repo) || 'Source not linked to a repo') + '</div>' +
      (ticket && snap.settings && snap.settings.allowTicketWrites && isWritableProviderId(primaryTracker)
        ? '<div class="detail-edit-bar"><button type="button" class="btn btn-sm" data-action="toggle-edit-ticket" data-key="' + esc(ticket.key) + '" data-provider="' + esc(primaryTracker) + '" aria-expanded="' + (state.ticketDetail.editOpenByKey[ticket.key] ? 'true' : 'false') + '">' +
          (state.ticketDetail.editOpenByKey[ticket.key] ? 'Hide edit form' : 'Edit ticket') + '</button>' + draftBadge(ticket.key) + '</div>'
        : '') +
      (snap.truncated && snap.truncatedNotice ? '<div class="hint-box warn">' + esc(snap.truncatedNotice) + '</div>' : '') +
      corrWarning +
      renderTicketEditPanel(ticket, snap) +
      (activeEv && state.ticketDetail.openedFromEvent && activeEv.kind !== 'ticket' && activeEv.kind !== 'comment' ? renderEventCard(activeEv, eventCardOwnsInsight(activeEv)) : '')
    );
  }

  function renderDetailTimelineHtml(ticket, snap) {
    if (!ticket) return '';
    const primaryTracker = trackerOfKey(ticket.key);
    const loadedDetail = state.ticketDetail.dataByKey[ticket.key];
    const loadedCommentTotal = loadedDetail && loadedDetail.ok
      ? (typeof loadedDetail.totalComments === 'number'
        ? loadedDetail.totalComments
        : (Array.isArray(loadedDetail.comments) ? loadedDetail.comments.length : null))
      : null;
    const primaryKeyText = ticket.key.replace(/^(JIRA|LINEAR|GH):/, '');
    const primaryStepSub = loadedCommentTotal !== null
      ? (primaryKeyText + ' · ' + loadedCommentTotal + (loadedCommentTotal === 1 ? ' comment' : ' comments'))
      : primaryKeyText;
    const mrProvider = ticket.mr ? (ticket.mr.provider || 'gitlab') : 'gitlab';
    const mrIsGitHub = mrProvider === 'github';
    const buildProvider = ticket.build ? (ticket.build.provider || 'jenkins') : 'jenkins';
    const buildIsGitHub = buildProvider === 'github';
    const buildEv = !buildIsGitHub ? findJenkinsEventForBuild(ticket, snap) : null;
    const stepBuildBtn = buildEv && canShowJenkinsBuildButton(buildEv, snap)
      ? '<button type="button" class="btn btn-sm jk-build-btn" data-action="open-jenkins-build" data-event-id="' + esc(buildEv.id) + '">Build now</button>'
      : '';
    return (
      '<div class="spread"><b class="section">Ticket activity</b>' +
      '<button type="button" class="textbtn" data-action="open-history">History ' + icon('arrow', 13) + '</button></div>' +
      '<div class="track">' +
      renderStep(primaryTracker, PROVIDER_NAMES[primaryTracker], primaryStepSub, tag(displayStatus(ticket.state), ticket.tone), ticket.url) +
      renderStep(
        mrProvider,
        (mrIsGitHub ? 'GitHub PR' : 'GitLab') + (ticket.mr ? (mrIsGitHub ? ' · #' : ' · !') + ticket.mr.iid : ''),
        ticket.mr ? ticket.mr.repo + ' → ' + ticket.mr.targetBranch : 'No merge request yet',
        ticket.mr ? tag(displayStatus(ticket.mr.reviewLabel), ticket.mr.reviewTone) : '',
        ticket.mr && ticket.mr.url,
        ticket.mr && ticket.mr.sourceBranch
          ? (esc(ticket.mr.repo) + ' · ' + renderBranchPairHtml(ticket.mr.sourceBranch, ticket.mr.targetBranch, true))
          : undefined
      ) +
      renderStep(
        buildProvider,
        (buildIsGitHub ? 'GitHub Actions' : 'Jenkins') + (ticket.build ? ' · #' + ticket.build.number : ''),
        ticket.build
          ? (!buildIsGitHub
            ? (() => {
                const shortName = shortJenkinsJobName(ticket.build.jobName, ticket.build.branch);
                return shortName + (ticket.build.branch && ticket.build.branch !== shortName ? ' · ' + ticket.build.branch : '');
              })()
            : (ticket.build.jobName + (ticket.build.branch && !ticket.build.jobName.includes(ticket.build.branch) ? ' · ' + ticket.build.branch : '')))
          : 'No build yet',
        (stepBuildBtn + (ticket.build ? tag(displayStatus(ticket.build.resultLabel), ticket.build.resultTone) : '')),
        ticket.build && ticket.build.url,
        undefined,
        ticket.build && !buildIsGitHub ? decodeJenkinsPath(ticket.build.jobName) : undefined
      ) +
      '</div>' +
      (buildEv && jenkinsInsightEventOk(buildEv) && !jenkinsInsightEventOk(currentEvent()) ? jenkinsInsightSlotHtml(buildEv) : '')
    );
  }

  function renderDetailActionHtml(ticket, activeEv, snap) {
    const ticketLinks = ticket ? (snap.links[ticket.key] || []) : [];
    const lastLink = ticketLinks.length > 0 ? ticketLinks[ticketLinks.length - 1] : null;
    const linkLabel = lastLink
      ? (lastLink.targetName + ' / ' + (lastLink.kind === 'bot' ? (lastLink.chatTitle || lastLink.chatId || 'Chat') : (lastLink.workspaceName || 'Workspace')))
      : 'Related chat';
    return (
      '<button type="button" class="link" data-action="open-links" title="Related chat"' + (ticket ? '' : ' disabled') + '>' +
      icon('chat', 17) + '<span class="cut">' + esc(linkLabel) + (ticketLinks.length > 1 ? ' +' + (ticketLinks.length - 1) : '') + '</span>' + icon('arrow', 13) +
      '</button>' +
      '<button type="button" class="btn primary" data-action="open-compose"' + (activeEv ? '' : ' disabled') + '>' +
      icon('send', 15) + 'Send to Orca</button>'
    );
  }

  function renderDetail(snap) {
    const ev = currentEvent();
    const ticket = currentTicket();
    if (!ev && !ticket) {
      state.lastDetailHeadHtml = '';
      state.lastDetailPeopleHtml = '';
      state.lastDetailTimelineHtml = '';
      state.lastDetailActionHtml = '';
      return (
        '<div class="detailbody">' +
        '<div class="detail-top"><span class="grow"></span>' +
        '<button type="button" class="icon detail-close" data-action="close-detail" title="Close details" aria-label="Close details">' + icon('close', 16) + '</button>' +
        '</div>' +
        '<div class="empty" style="padding-top:70px">' +
        icon('inbox', 30) +
        '<h3 style="margin:12px 0 6px">' + esc(snap.brand + ' ' + snap.versionLabel) + '</h3>' +
        '<p class="note">Select an activity on the left, connect a data source, or turn on the synthetic demo data.</p>' +
        '<div class="empty-actions">' +
        '<button type="button" class="btn primary" data-action="open-settings">Settings</button>' +
        (snap.mode === 'live' ? '<button type="button" class="btn" data-action="enable-demo">Demo mode</button>' : '') +
        '</div></div></div>'
      );
    }

    const activeEv = ev || (ticket ? snap.events.find((x) => x.ticketKey === ticket.key) : null);
    const primaryTracker = ticket ? trackerOfKey(ticket.key) : 'kerjan';
    const headHtml = renderDetailHeadInnerHtml(ticket, activeEv, snap);
    const timelineHtml = renderDetailTimelineHtml(ticket, snap);
    const actionHtml = renderDetailActionHtml(ticket, activeEv, snap);
    state.lastDetailHeadHtml = headHtml;
    state.lastDetailPeopleHtml = ticket ? ticketPeopleLineHtml(ticket) : '';
    state.lastDetailTimelineHtml = timelineHtml;
    state.lastDetailActionHtml = actionHtml;

    return (
      '<div class="detail-body-wrap">' +
      '<div class="detailbody">' +
      '<div id="detailHeadSlot">' + headHtml + '</div>' +
      (ticket && isDetailSourceId(primaryTracker)
        ? '<div id="detailContentSlot">' + renderDetailContentInner(ticket, snap) + '</div><div id="detailComposerSlot">' + renderCommentComposer(ticket, snap) + '</div>'
        : (activeEv && (!state.ticketDetail.openedFromEvent || activeEv.kind === 'ticket' || activeEv.kind === 'comment') ? renderEventCard(activeEv, eventCardOwnsInsight(activeEv)) : '')) +
      '<div id="detailTimelineSlot">' + timelineHtml + '</div>' +
      '</div>' +
      '<div class="new-comments-live" id="newCommentsSlot" aria-live="polite"></div>' +
      '</div>' +
      '<div class="action" id="detailActionSlot">' + actionHtml + '</div>'
    );
  }

  function visibleUpdateInfo(snap) {
    if (!snap || snap.mode === 'demo' || !snap.settings || !snap.settings.checkForUpdates) return null;
    const u = snap.updateAvailable;
    if (!u || typeof u.tag !== 'string' || typeof u.version !== 'string') return null;
    if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(u.tag)) return null;
    return {
      version: u.version,
      tag: u.tag,
      url: 'https://github.com/oddieradhie/orca-delivery-desk/releases/tag/' + u.tag
    };
  }

  function render() {
    const base = $('base');
    if (!base) return;
    if (state.loading && !state.snapshot) {
      base.innerHTML =
        '<div class="empty" style="padding-top:90px">' + icon('refresh', 26) +
        '<p style="margin-top:12px">Loading Delivery Desk v0.3.10…</p></div>';
      return;
    }
    if (state.loadError && !state.snapshot) {
      base.innerHTML =
        '<div class="empty" style="padding-top:80px">' + icon('warn', 28) +
        '<p style="margin:12px 0">' + esc(state.loadError) + '</p>' +
        '<button type="button" class="btn primary" data-action="retry-load">Try again</button></div>';
      return;
    }

    const snap = state.snapshot;
    const oldScroll = ($('items') && $('items').scrollTop) || 0;
    const hasErr = PROVIDER_IDS.some((p) => {
      const st = snap.providers[p].state;
      return st === 'error' || st === 'backoff';
    });
    const syncDot = snap.polling ? 'info' : snap.paused ? 'off' : hasErr ? 'warn' : '';
    const syncText = snap.polling
      ? 'Checking…'
      : snap.paused
        ? 'Paused'
        : '<span class="hide">Polling </span>' + snap.settings.pollIntervalSec + ' s';

    const footerDots = PROVIDER_IDS.map((p) => {
      const h = snap.providers[p];
      const m = HEALTH_META[h.state] || HEALTH_META.disabled;
      const tip = PROVIDER_NAMES[p] + ': ' + m.label + (h.lastError ? ' — ' + h.lastError : (h.notice ? ' — ' + h.notice : ''));
      return (
        '<span class="line prov-foot-item" data-footer-provider="' + esc(p) + '" title="' + esc(tip) + '">' +
        '<span class="dot ' + m.dot + '" aria-hidden="true"></span>' +
        '<span class="prov-mini prov-' + esc(p) + '" aria-hidden="true">' + providerIconSvg(p, 12) + '</span>' +
        '<span>' + esc(PROVIDER_NAMES[p]) + '</span>' +
        '</span>'
      );
    }).join('');

    const activityUnread = activityEventsOf(snap).filter((e) => e.unread).length;
    const tabsHtml = TABS.map((t) => {
      const on = state.tab === t.id;
      const badge = t.id === 'activity' && activityUnread > 0
        ? ' <span class="num" data-activity-unread="true">' + activityUnread + '</span>'
        : '';
      return (
        '<button type="button" role="tab" id="tab-' + t.id + '" aria-selected="' + (on ? 'true' : 'false') + '" ' +
        'aria-controls="view-panel" tabindex="' + (on ? '0' : '-1') + '" ' +
        'class="' + (on ? 'on' : '') + '" data-action="tab" data-tab="' + t.id + '">' +
        icon(t.icon, 14) + esc(t.label) + badge + '</button>'
      );
    }).join('');

    const upd = visibleUpdateInfo(snap);
    const settingsAria = upd ? 'Settings (update available: ' + upd.tag + ')' : 'Settings';
    const settingsTitle = upd ? 'Settings — Update available: ' + upd.tag : 'Settings';

    setHtmlKeepingInsight(base, '<header class="bar">' +
      '<div class="line brand-wrap">' + LOGO_SVG +
      '<span class="brand">' + esc(snap.brand) + '</span>' +
      '<span class="ver-badge">' + esc(snap.versionLabel) + '</span>' +
      (snap.mode === 'demo' ? '<span class="demo">Demo</span>' : '') +
      '</div>' +
      '<div class="tools">' +
      '<div class="line sync"><span class="dot ' + syncDot + '"></span><span>' + syncText + '</span></div>' +
      '<button type="button" class="icon" title="Check all" aria-label="Check all" data-action="poll-now"' + (snap.polling ? ' disabled' : '') + '>' +
      '<span class="' + (snap.polling ? 'spin' : '') + '">' + icon('refresh', 16) + '</span></button>' +
      '<button type="button" class="icon icon-settings" title="' + esc(settingsTitle) + '" aria-label="' + esc(settingsAria) + '" data-action="open-settings">' +
      icon('settings', 16) +
      (upd ? '<span class="settings-dot" data-update-dot="true" aria-hidden="true"></span>' : '') +
      '</button>' +
      '</div></header>' +
      '<div class="nav" role="tablist" aria-label="Delivery views">' + tabsHtml + '</div>' +
      '<div class="page ' + (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog' ? 'work-mode ' : '') + (state.detailOpen ? 'open' : '') + '">' +
      '<aside>' +
      '<div id="view-panel" role="tabpanel" aria-labelledby="tab-' + esc(state.tab) + '" style="display:flex;flex-direction:column;flex:1;min-height:0">' +
      ((state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog')
        ? (
          '<div class="search">' +
          '<label class="grow">' + icon('search', 15) +
          '<input type="search" id="searchInput" placeholder="Search all tickets (key or title)" ' +
          'aria-label="Search all tickets" value="' + esc(state.query) + '"></label>' +
          '<button type="button" class="icon search-clear" title="Clear search" aria-label="Clear search" data-action="clear-search"' + (state.query ? '' : ' hidden') + '>' +
          icon('close', 15) + '</button>' +
          '</div>' +
          '<div class="work-shell" id="workViewSlot"></div>'
        )
        : (
          '<div class="search">' +
          '<label class="grow">' + icon('search', 15) +
          '<input type="search" id="searchInput" placeholder="' + esc(state.tab === 'activity' ? (state.filter === 'All' ? 'Filter activity' : state.filter) : (state.filter === 'All' ? 'Search all tickets (key or title)' : state.filter)) + '" ' +
          'aria-label="' + esc(state.tab === 'activity' ? 'Filter activity' : 'Search all tickets') + '" value="' + esc(state.query) + '"></label>' +
          '<button type="button" class="icon search-clear" title="Clear search" aria-label="Clear search" data-action="clear-search"' + (state.query ? '' : ' hidden') + '>' +
          icon('close', 15) + '</button>' +
          '<button type="button" class="icon ' + (state.filter === 'All' ? '' : 'on') + '" title="Filter activity" aria-label="Filter activity" data-action="open-filters">' +
          icon('filter', 16) + '</button>' +
          (state.tab === 'activity'
            ? '<button type="button" class="icon" title="Mark all as read" aria-label="Mark all as read" data-action="mark-all">' + icon('check', 16) + '</button>'
            : '') +
          '</div>' +
          (state.tab === 'inbox' ? '<div id="inboxStatsSlot"></div>' : '') +
          '<div class="list" id="items"></div>'
        )) +
      '</div>' +
      '</aside>' +
      '<section class="detail">' + renderDetail(snap) + '</section>' +
      '</div>' +
      '<footer class="foot">' +
      '<div class="line providers">' + footerDots + '</div>' +
      '<span class="line"><span class="hide">' + (snap.paused ? 'Polling paused' : 'Next check') + '</span><span id="nextTick"></span></span>' +
      '</footer>');

    if (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') {
      renderWorkView();
    } else {
      state.lastItemsHtml = '';
      state.lastStatsHtml = '';
      renderItems();
      const listEl = $('items');
      if (listEl) {
        const saved = state.scrollByTab[state.tab];
        listEl.scrollTop = typeof saved === 'number' ? saved : oldScroll;
      }
    }
    updateCountdown();
    fillJenkinsInsightSlots();
    if (state.detailOpen && state.selectedTicketKey) {
      updateNewCommentsButton(state.selectedTicketKey);
    }
  }

  function updateCountdown() {
    const el = $('nextTick');
    const snap = state.snapshot;
    if (!el || !snap) return;
    if (snap.polling) {
      el.textContent = '…';
      state.countdownZeroAt = null;
      return;
    }
    if (snap.paused) {
      el.textContent = 'Paused';
      state.countdownZeroAt = null;
      return;
    }
    if (!snap.nextPollAt) {
      el.textContent = 'Pending';
      state.countdownZeroAt = null;
      return;
    }
    const now = Date.now();
    const sec = Math.max(0, Math.ceil((snap.nextPollAt - now) / 1000));
    el.textContent = sec + ' s';
    if (sec > 0) {
      state.countdownZeroAt = null;
      return;
    }
    if (state.countdownZeroAt === null) {
      state.countdownZeroAt = now;
      return;
    }
    if (now - state.countdownZeroAt >= 3000 && state.countdownRefetchedFor !== snap.nextPollAt) {
      state.countdownRefetchedFor = snap.nextPollAt;
      void refreshSnapshotCoalesced();
    }
  }

  function safeErrText(err) {
    let msg = String((err && err.message) || err || 'Request failed.');
    for (const key of Object.keys(state.secretInputs || {})) {
      const val = String(state.secretInputs[key] || '').trim();
      if (val && val.length >= 3) {
        msg = msg.split(val).join('[redacted]');
      }
    }
    return msg;
  }

  function cssAttrVal(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function captureDrawerFocus(drawer) {
    const active = document.activeElement;
    if (!drawer || !active || !drawer.contains(active)) return null;
    const card = active.closest('[data-provider-card]');
    const info = { selector: null, selStart: null, selEnd: null, providerCard: card ? card.getAttribute('data-provider-card') : null };
    if (active.id) {
      info.selector = '#' + active.id;
    } else if (active.hasAttribute('data-gitlab-project')) {
      info.selector = '[data-gitlab-project="' + cssAttrVal(active.getAttribute('data-gitlab-project')) + '"]';
    } else if (active.hasAttribute('data-github-repo')) {
      info.selector = '[data-github-repo="' + cssAttrVal(active.getAttribute('data-github-repo')) + '"]';
    } else if (active.hasAttribute('data-setting')) {
      info.selector = '[data-setting="' + cssAttrVal(active.getAttribute('data-setting')) + '"]';
    } else if (active.hasAttribute('data-secret-input')) {
      info.selector = '[data-secret-input="' + cssAttrVal(active.getAttribute('data-secret-input')) + '"]';
    } else if (active.hasAttribute('data-action')) {
      let sel = '[data-action="' + cssAttrVal(active.getAttribute('data-action')) + '"]';
      if (active.hasAttribute('data-provider')) sel += '[data-provider="' + cssAttrVal(active.getAttribute('data-provider')) + '"]';
      if (active.hasAttribute('data-section')) sel += '[data-section="' + cssAttrVal(active.getAttribute('data-section')) + '"]';
      if (active.hasAttribute('data-interval')) sel += '[data-interval="' + cssAttrVal(active.getAttribute('data-interval')) + '"]';
      if (active.hasAttribute('data-filter')) sel += '[data-filter="' + cssAttrVal(active.getAttribute('data-filter')) + '"]';
      if (active.hasAttribute('data-mode')) sel += '[data-mode="' + cssAttrVal(active.getAttribute('data-mode')) + '"]';
      info.selector = sel;
    }
    try {
      if (typeof active.selectionStart === 'number') info.selStart = active.selectionStart;
      if (typeof active.selectionEnd === 'number') info.selEnd = active.selectionEnd;
    } catch {
      // Non-text inputs throw on selectionStart
    }
    return info;
  }

  function restoreDrawerFocus(drawer, info) {
    if (!drawer || !info || !info.selector) return;
    let next = null;
    try {
      next = drawer.querySelector(info.selector);
    } catch {
      return;
    }
    if (!next || typeof next.focus !== 'function' || next.disabled) {
      if (info.providerCard) {
        const card = drawer.querySelector('[data-provider-card="' + cssAttrVal(info.providerCard) + '"]');
        const fallback = card && card.querySelector('button[data-action="toggle-section"]:not([disabled]), button[data-action="check-provider"]:not([disabled]), input:not([disabled]), button:not([disabled]), select:not([disabled])');
        if (fallback && typeof fallback.focus === 'function') fallback.focus({ preventScroll: true });
      }
      return;
    }
    next.focus({ preventScroll: true });
    if (info.selStart !== null) {
      try {
        next.setSelectionRange(info.selStart, info.selEnd !== null ? info.selEnd : info.selStart);
      } catch {
        // Ignore non-selectable input types
      }
    }
  }

  function captureInnerScrolls(drawer) {
    const out = {};
    if (!drawer) return out;
    for (const attr of ['data-gitlab-discovery', 'data-github-discovery']) {
      const box = drawer.querySelector('[' + attr + '] .gitlab-project-list');
      if (box) out[attr] = box.scrollTop;
    }
    return out;
  }

  function restoreInnerScrolls(drawer, saved) {
    if (!drawer || !saved) return;
    for (const attr of Object.keys(saved)) {
      const box = drawer.querySelector('[' + attr + '] .gitlab-project-list');
      if (box) box.scrollTop = saved[attr];
    }
  }

  function updateDrawerFooter(drawer, footerHtml, bannerHtml) {
    let footerEl = drawer.querySelector('.drawer-footer');
    if (!bannerHtml && !footerHtml) {
      if (footerEl) footerEl.remove();
      return;
    }
    if (!footerEl) {
      footerEl = document.createElement('div');
      footerEl.className = 'drawer-footer';
      drawer.appendChild(footerEl);
    }
    let bannerEl = footerEl.querySelector('.drawer-banner');
    if (bannerHtml) {
      if (!bannerEl) {
        bannerEl = document.createElement('div');
        bannerEl.className = 'drawer-banner';
        footerEl.insertBefore(bannerEl, footerEl.firstChild);
      }
      bannerEl.innerHTML = bannerHtml;
    } else if (bannerEl) {
      bannerEl.remove();
    }
    let bottomEl = footerEl.querySelector('.bottom');
    if (footerHtml) {
      if (!bottomEl) {
        bottomEl = document.createElement('div');
        bottomEl.className = 'bottom';
        footerEl.appendChild(bottomEl);
      }
      bottomEl.innerHTML = footerHtml;
    } else if (bottomEl) {
      bottomEl.remove();
    }
  }

  function updateSettingsBanner() {
    if (state.drawerKind !== 'settings') return;
    const layer = $('layer');
    const drawer = layer && layer.querySelector('.drawer');
    if (!drawer) return;
    const bannerHtml = state.settingsError
      ? '<div class="hint-box warn" role="alert" data-settings-error="true">' + esc(state.settingsError) + '</div>'
      : '';
    const footerEl = drawer.querySelector('.drawer-footer');
    if (!footerEl) return;
    let bannerEl = footerEl.querySelector('.drawer-banner');
    if (bannerHtml) {
      if (!bannerEl) {
        bannerEl = document.createElement('div');
        bannerEl.className = 'drawer-banner';
        footerEl.insertBefore(bannerEl, footerEl.firstChild);
      }
      bannerEl.innerHTML = bannerHtml;
    } else if (bannerEl) {
      bannerEl.remove();
    }
  }

  function openDrawer(kind, title, bodyHtml, footerHtml, bannerHtml) {
    const layer = $('layer');
    if (!layer) return;
    const existing = layer.querySelector('.drawer');
    if (existing && state.drawerKind === kind) {
      // Refresh in place without replacing .drawer so the slide animation never replays,
      // and preserve outer/inner scroll positions and keyboard focus.
      const prevScroll = existing.scrollTop;
      const innerScrolls = captureInnerScrolls(existing);
      const focusInfo = captureDrawerFocus(existing);
      existing.classList.remove('drawer-enter');
      existing.setAttribute('aria-label', title);
      const heading = existing.querySelector('.top h3');
      if (heading) heading.textContent = title;
      const inside = existing.querySelector('.inside');
      if (inside) inside.innerHTML = bodyHtml;
      updateDrawerFooter(existing, footerHtml, bannerHtml);
      existing.scrollTop = prevScroll;
      restoreInnerScrolls(existing, innerScrolls);
      restoreDrawerFocus(existing, focusInfo);
      return;
    }
    if (!layer.firstChild) state.openerEl = document.activeElement;
    state.drawerKind = kind;
    $('toast').textContent = '';
    $('base').inert = true;
    layer.innerHTML =
      '<div class="drawer drawer-enter" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="top spread"><h3>' + esc(title) + '</h3>' +
      '<button type="button" class="icon" title="Close" aria-label="Close" data-action="close-layer">' + icon('close', 16) + '</button></div>' +
      '<div class="inside">' + bodyHtml + '</div>' +
      (bannerHtml || footerHtml
        ? '<div class="drawer-footer">' +
          (bannerHtml ? '<div class="drawer-banner">' + bannerHtml + '</div>' : '') +
          (footerHtml ? '<div class="bottom">' + footerHtml + '</div>' : '') +
          '</div>'
        : '') +
      '</div>';
    const focusable = layer.querySelector('button, input, select, textarea');
    if (focusable) focusable.focus({ preventScroll: true });
  }

  function closeLayer() {
    const layer = $('layer');
    if (!layer) return;
    const prevBuildEventId = state.jenkinsBuild && state.jenkinsBuild.eventId ? state.jenkinsBuild.eventId : '';
    const prevOpener = state.openerEl;
    layer.innerHTML = '';
    state.drawerKind = null;
    state.jenkinsBuild.loading = false;
    state.jenkinsBuild.starting = false;
    state.jenkinsBuild.eventId = '';
    state.jenkinsBuild.form = null;
    state.jenkinsBuild.values = {};
    state.jenkinsBuild.prodConfirm = '';
    state.jenkinsBuild.result = null;
    state.jenkinsBuild.reqId += 1;
    state.settingsError = '';
    state.secretFeedback = {};
    state.providerCheckFeedback = {};
    state.gitlabTestReqId += 1;
    state.gitlabDiscoverReqId += 1;
    state.gitlabTest.loading = false;
    state.gitlabDiscovery.loading = false;
    state.githubTestReqId += 1;
    state.githubDiscoverReqId += 1;
    state.githubTest.loading = false;
    state.githubDiscovery.loading = false;
    $('base').inert = false;
    if (prevOpener && prevOpener.isConnected && typeof prevOpener.focus === 'function') {
      prevOpener.focus({ preventScroll: true });
    } else if (prevBuildEventId) {
      const liveBtn = Array.from(document.querySelectorAll('[data-action="open-jenkins-build"]')).find(
        (b) => b.getAttribute('data-event-id') === prevBuildEventId
      );
      if (liveBtn && typeof liveBtn.focus === 'function') {
        liveBtn.focus({ preventScroll: true });
      }
    }
    state.openerEl = null;
  }

  function resetGitLabChecks(clearProjects) {
    state.gitlabTestReqId += 1;
    state.gitlabDiscoverReqId += 1;
    state.gitlabTest = { loading: false, ok: null, message: '' };
    if (clearProjects) {
      state.gitlabDiscovery = { loading: false, ok: null, message: '', applyOk: null, applyMessage: '', projects: [], selected: {}, truncated: false, source: '' };
    } else {
      state.gitlabDiscovery.loading = false;
    }
  }

  function resetGitHubChecks(clearRepos) {
    state.githubTestReqId += 1;
    state.githubDiscoverReqId += 1;
    state.githubTest = { loading: false, ok: null, message: '' };
    if (clearRepos) {
      state.githubDiscovery = { loading: false, ok: null, message: '', applyOk: null, applyMessage: '', repos: [], selected: {}, truncated: false, source: '' };
    } else {
      state.githubDiscovery.loading = false;
    }
  }

  function reqLabel(text, isRequired) {
    return esc(text) + (isRequired ? ' <span class="req-mark" aria-hidden="true">*</span><span class="sr-only"> (required)</span>' : '');
  }

  function docsBtn(label, url) {
    return '<button type="button" class="textbtn" data-action="open-external" data-url="' + esc(url) + '">' + icon('external', 12) + esc(label) + '</button>';
  }

  function tokenDocsHtml(pId) {
    let steps = '';
    if (pId === 'gitlab') {
      steps =
        '<ol>' +
        '<li>In GitLab (GitLab.com or self-managed), open your profile → <b>Edit profile</b> → <b>Access Tokens</b> (or <b>Preferences</b> → <b>Access tokens</b>).</li>' +
        '<li>Click <b>Add new token</b>, set an expiration date, and select only the <b>read_api</b> scope.</li>' +
        '<li>Create the token, copy it right away, paste it above, and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: read-only API access to groups and projects visible to that account. Do not grant write scopes.</div>' +
        '<div class="token-docs-link">' + docsBtn('GitLab token docs', 'https://docs.gitlab.com/user/profile/personal_access_tokens/') + '</div>';
    } else if (pId === 'jenkins') {
      steps =
        '<ol>' +
        '<li>Sign in to Jenkins, click your username in the top-right corner, and open <b>Security</b> (<code>/me/security</code>).</li>' +
        '<li>Under <b>API Token</b>, click <b>Add new Token</b>, give it a label, and click <b>Generate</b>.</li>' +
        '<li>Copy the token right away (Jenkins shows it once), enter your Jenkins username above for Basic auth, paste the token, and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: use an account with <b>Overall/Read</b> and <b>Job/Read</b> to monitor builds. To use <b>Build now</b> in allowed folders, also grant <b>Job/Build</b> and enter your Jenkins username above.</div>' +
        '<div class="token-docs-link">' + docsBtn('Jenkins API token docs', 'https://www.jenkins.io/doc/book/system-administration/authenticating-scripted-clients/') + '</div>';
    } else if (pId === 'github') {
      steps =
        '<ol>' +
        '<li>In GitHub, open <b>Settings</b> → <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b>.</li>' +
        '<li>Click <b>Generate new token</b>, choose <b>Only select repositories</b> (or all repos you want monitored).</li>' +
        '<li>Grant only the read-only permissions for the features you enable: <b>Metadata</b> (repo discovery), <b>Issues</b> (issues &amp; comments), <b>Pull requests</b> (PRs &amp; reviews), <b>Actions</b> (workflow runs).</li>' +
        '<li>Generate, copy the token, paste it above, and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: github.com only; no Contents or write scopes needed, and no workflow log downloads. Org repos may require admin approval.</div>' +
        '<div class="token-docs-link" style="display:flex;flex-wrap:wrap;gap:8px">' +
        docsBtn('Repos API', 'https://docs.github.com/en/rest/repos/repos') +
        docsBtn('Pulls API', 'https://docs.github.com/en/rest/pulls/pulls') +
        docsBtn('Reviews API', 'https://docs.github.com/en/rest/pulls/reviews') +
        docsBtn('Actions API', 'https://docs.github.com/en/rest/actions/workflow-runs') +
        '</div>';
    } else if (pId === 'jira') {
      steps =
        '<ol>' +
        '<li>Open your Atlassian account → <b>Security</b> → <b>API tokens</b> (link below).</li>' +
        '<li>Create a <b>classic (unscoped) API token</b> with a label and copy it right away.</li>' +
        '<li>Enter the matching reader account email above, paste the token, and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: Jira Cloud only (<code>*.atlassian.net</code>). Use a dedicated account with <b>Browse projects</b> only on selected projects. Scoped API tokens require Atlassian\'s <code>api.atlassian.com</code> gateway, which Delivery Desk does not support yet.</div>' +
        '<div class="token-docs-link">' + docsBtn('Atlassian API tokens', 'https://id.atlassian.com/manage-profile/security/api-tokens') + '</div>';
    } else if (pId === 'linear') {
      steps =
        '<ol>' +
        '<li>In Linear, open <b>Settings</b> → <b>Account</b> → <b>Security &amp; Access</b>.</li>' +
        '<li>Under <b>Personal API keys</b>, create a key with <b>Read</b> permission only and limit it to the teams you monitor if available.</li>' +
        '<li>Copy the key right away (shown once), paste it above, and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: Linear Cloud only (<code>api.linear.app</code>). Admins may need to allow Member API keys in workspace settings.</div>' +
        '<div class="token-docs-link">' + docsBtn('Linear API docs', 'https://linear.app/docs/api-and-webhooks') + '</div>';
    } else {
      steps =
        '<p class="tiny">Menu steps vary by Kerjan tenant, so Delivery Desk does not guess them.</p>' +
        '<ol>' +
        '<li>Ask your Kerjan administrator for a <b>read-only</b> MCP access token scoped to your project (or a write token if you turn on Allow ticket updates).</li>' +
        '<li>Paste the token into the field above and click <b>Save token</b>.</li>' +
        '</ol>' +
        '<div class="tiny">Access limit: read-only by default (<code>whoami</code>, <code>list_tickets</code>, <code>get_ticket</code>). Write tools run only when Allow ticket updates is on.</div>';
    }

    return (
      '<details class="token-help" data-token-help="' + esc(pId) + '">' +
      '<summary>How to get a token</summary>' +
      '<div class="token-help-body">' + steps + '</div>' +
      '</details>'
    );
  }

  function renderGitLabDiscoveryHtml(d) {
    const t = state.gitlabTest;
    const disc = state.gitlabDiscovery;
    const selectedKeys = Object.keys(disc.selected).filter((k) => disc.selected[k]);
    let statusHtml = '';
    if (t.loading) {
      statusHtml += '<div class="hint-box tiny" data-gitlab-test-status="loading">Testing GitLab connection…</div>';
    } else if (t.message) {
      statusHtml += '<div class="hint-box ' + (t.ok ? '' : 'warn') + '" data-gitlab-test-status="' + (t.ok ? 'ok' : 'error') + '" role="' + (t.ok ? 'status' : 'alert') + '">' + esc(t.message) + '</div>';
    }
    if (disc.loading) {
      statusHtml += '<div class="hint-box tiny" data-gitlab-discover-status="loading">Discovering GitLab projects…</div>';
    } else if (disc.message) {
      statusHtml += '<div class="hint-box ' + (disc.ok === false || disc.truncated ? 'warn' : '') + '" data-gitlab-discover-status="' + (disc.ok ? 'ok' : 'error') + '" role="' + (disc.ok === false ? 'alert' : 'status') + '">' + esc(disc.message) + '</div>';
    }

    let listHtml = '';
    if (disc.projects && disc.projects.length > 0) {
      listHtml =
        '<div class="gitlab-discovery" data-gitlab-discovery="true">' +
        '<div class="spread tiny" style="margin-bottom:6px;flex-wrap:wrap;gap:6px">' +
        '<span><b>' + disc.projects.length + '</b> discovered · <b data-gitlab-selected-count="true">' + selectedKeys.length + '</b> selected</span>' +
        '<span class="line" style="gap:8px">' +
        '<button type="button" class="textbtn" data-action="gitlab-select-all">Select all</button>' +
        '<button type="button" class="textbtn" data-action="gitlab-clear-all">Clear selection</button>' +
        '</span></div>' +
        '<div class="gitlab-project-list">' +
        disc.projects.map((p) => {
          const checked = Boolean(disc.selected[p.pathWithNamespace]);
          return (
            '<label class="check gitlab-project-item">' +
            '<input type="checkbox" data-gitlab-project="' + esc(p.pathWithNamespace) + '"' + (checked ? ' checked' : '') + '>' +
            '<span class="grow cut">' + esc(p.pathWithNamespace) + '</span>' +
            '<span class="tiny mono">#' + esc(p.id) + '</span>' +
            '</label>'
          );
        }).join('') +
        '</div>' +
        '<div class="gitlab-actions" style="margin-top:8px">' +
        '<button type="button" class="btn" data-action="gitlab-apply-projects">' +
        (selectedKeys.length > 0 ? 'Apply ' + selectedKeys.length + ' selected' : 'Apply selection') +
        '</button>' +
        '</div>' +
        (disc.applyMessage
          ? '<div class="hint-box ' + (disc.applyOk === false ? 'warn' : '') + '" data-gitlab-apply-status="' + (disc.applyOk ? 'ok' : 'error') + '" role="' + (disc.applyOk === false ? 'alert' : 'status') + '">' + esc(disc.applyMessage) + '</div>'
          : '') +
        '</div>';
    }

    return (
      '<div class="gitlab-actions">' +
      '<button type="button" class="btn" data-action="gitlab-test"' + (t.loading ? ' disabled' : '') + '>Test connection</button>' +
      '<button type="button" class="btn" data-action="gitlab-discover"' + (disc.loading ? ' disabled' : '') + '>Discover projects</button>' +
      '</div>' +
      statusHtml +
      listHtml
    );
  }

  function renderGitHubDiscoveryHtml() {
    const t = state.githubTest;
    const disc = state.githubDiscovery;
    const selectedKeys = Object.keys(disc.selected).filter((k) => disc.selected[k]);
    let statusHtml = '';
    if (t.loading) {
      statusHtml += '<div class="hint-box tiny" data-github-test-status="loading">Testing GitHub connection…</div>';
    } else if (t.message) {
      statusHtml += '<div class="hint-box ' + (t.ok ? '' : 'warn') + '" data-github-test-status="' + (t.ok ? 'ok' : 'error') + '" role="' + (t.ok ? 'status' : 'alert') + '">' + esc(t.message) + '</div>';
    }
    if (disc.loading) {
      statusHtml += '<div class="hint-box tiny" data-github-discover-status="loading">Discovering GitHub repositories…</div>';
    } else if (disc.message) {
      statusHtml += '<div class="hint-box ' + (disc.ok === false || disc.truncated ? 'warn' : '') + '" data-github-discover-status="' + (disc.ok ? 'ok' : 'error') + '" role="' + (disc.ok === false ? 'alert' : 'status') + '">' + esc(disc.message) + '</div>';
    }

    let listHtml = '';
    if (disc.repos && disc.repos.length > 0) {
      listHtml =
        '<div class="gitlab-discovery" data-github-discovery="true">' +
        '<div class="spread tiny" style="margin-bottom:6px;flex-wrap:wrap;gap:6px">' +
        '<span><b>' + disc.repos.length + '</b> discovered · <b data-github-selected-count="true">' + selectedKeys.length + '</b> selected</span>' +
        '<span class="line" style="gap:8px">' +
        '<button type="button" class="textbtn" data-action="github-select-all">Select all</button>' +
        '<button type="button" class="textbtn" data-action="github-clear-all">Clear selection</button>' +
        '</span></div>' +
        '<div class="gitlab-project-list">' +
        disc.repos.map((r) => {
          const checked = Boolean(disc.selected[r.fullName]);
          return (
            '<label class="check gitlab-project-item">' +
            '<input type="checkbox" data-github-repo="' + esc(r.fullName) + '"' + (checked ? ' checked' : '') + '>' +
            '<span class="grow cut">' + esc(r.fullName) + '</span>' +
            (r.private ? '<span class="tiny">private</span>' : '') +
            '</label>'
          );
        }).join('') +
        '</div>' +
        '<div class="gitlab-actions" style="margin-top:8px">' +
        '<button type="button" class="btn" data-action="github-apply-repos">' +
        (selectedKeys.length > 0 ? 'Apply ' + selectedKeys.length + ' selected' : 'Apply selection') +
        '</button>' +
        '</div>' +
        (disc.applyMessage
          ? '<div class="hint-box ' + (disc.applyOk === false ? 'warn' : '') + '" data-github-apply-status="' + (disc.applyOk ? 'ok' : 'error') + '" role="' + (disc.applyOk === false ? 'alert' : 'status') + '">' + esc(disc.applyMessage) + '</div>'
          : '') +
        '</div>';
    }

    return (
      '<div class="gitlab-actions">' +
      '<button type="button" class="btn" data-action="github-test"' + (t.loading ? ' disabled' : '') + '>Test connection</button>' +
      '<button type="button" class="btn" data-action="github-discover"' + (disc.loading ? ' disabled' : '') + '>Discover repositories</button>' +
      '</div>' +
      statusHtml +
      listHtml
    );
  }

  function showFiltersDrawer() {
    const options = ['All', 'Unread', 'Following', 'Kerjan', 'GitLab', 'Jenkins', 'Jira', 'Linear', 'GitHub'];
    const body = options.map((f) => {
      const pId = PROVIDER_IDS.find((p) => PROVIDER_NAMES[p] === f) || null;
      return (
        '<button type="button" class="chat" data-action="set-filter" data-filter="' + esc(f) + '">' +
        (pId ? mark(pId) : icon(f === 'Following' ? 'bell' : 'inbox', 17)) +
        '<span class="grow">' + esc(f) + '</span>' +
        (state.filter === f ? icon('check', 16) : '') +
        '</button>'
      );
    }).join('');
    openDrawer('filters', 'Filter activity', body, '');
  }

  function renderProviderStatusSlot(pId, h, isDirty) {
    const fb = state.secretFeedback[pId] || null;
    let html = '';
    if (fb && (!fb.ok || fb.kind === 'error')) {
      html += '<div class="provider-err" role="alert" data-secret-feedback="' + esc(pId) + '">' + esc(fb.message) + '</div>';
    } else if (fb && fb.kind === 'removed') {
      html += '<div class="provider-notice" role="status" data-secret-feedback="' + esc(pId) + '">' + esc(fb.message) + '</div>';
    } else if (fb && fb.ok) {
      if (isDirty) {
        html += '<div class="hint-box tiny" role="status" data-secret-feedback="' + esc(pId) + '">Token saved. Click Save settings to apply your changes.</div>';
      } else {
        html += '<div class="provider-notice" role="status" data-secret-feedback="' + esc(pId) + '">' + esc(fb.message) + '</div>';
      }
    }
    if (h && h.notice) {
      html += '<div class="provider-notice">' + esc(h.notice) + '</div>';
    }
    if (h && h.lastError) {
      if (isDirty && h.state === 'unconfigured') {
        html +=
          '<div class="provider-saved-status" data-saved-status="' + esc(pId) + '">' +
          '<b>Saved settings status:</b> ' + esc(h.lastError) + ' Click <b>Save settings</b> to apply your changes.' +
          '</div>';
      } else if (isDirty) {
        html +=
          '<div class="provider-err" data-provider-error="' + esc(pId) + '" data-saved-status="' + esc(pId) + '">' +
          '<b>Saved settings error:</b> ' + esc(h.lastError) + ' Unsaved draft changes have not been applied yet.' +
          '</div>';
      } else {
        html += '<div class="provider-err" data-provider-error="' + esc(pId) + '">' + esc(h.lastError) + '</div>';
      }
    }
    return html;
  }

  function updateGitLabDiscoveryCount() {
    const countEl = document.querySelector('[data-gitlab-selected-count="true"]');
    if (!countEl) {
      updateGitLabDiscoverySlot();
      return;
    }
    const count = Object.keys(state.gitlabDiscovery.selected).filter((k) => state.gitlabDiscovery.selected[k]).length;
    countEl.textContent = String(count);
    const applyBtn = document.querySelector('[data-action="gitlab-apply-projects"]');
    if (applyBtn) applyBtn.textContent = count > 0 ? 'Apply ' + count + ' selected' : 'Apply selection';
  }

  function updateGitHubDiscoveryCount() {
    const countEl = document.querySelector('[data-github-selected-count="true"]');
    if (!countEl) {
      updateGitHubDiscoverySlot();
      return;
    }
    const count = Object.keys(state.githubDiscovery.selected).filter((k) => state.githubDiscovery.selected[k]).length;
    countEl.textContent = String(count);
    const applyBtn = document.querySelector('[data-action="github-apply-repos"]');
    if (applyBtn) applyBtn.textContent = count > 0 ? 'Apply ' + count + ' selected' : 'Apply selection';
  }

  function updateGitLabDiscoverySlot() {
    if (state.drawerKind !== 'settings') return;
    const slot = document.querySelector('[data-gitlab-discovery-slot="true"]');
    if (!slot) return;
    const prevList = slot.querySelector('.gitlab-project-list');
    const prevScroll = prevList ? prevList.scrollTop : 0;
    const focusInfo = captureDrawerFocus(slot);
    slot.innerHTML = renderGitLabDiscoveryHtml(state.settingsDraft || {});
    const nextList = slot.querySelector('.gitlab-project-list');
    if (nextList) nextList.scrollTop = prevScroll;
    restoreDrawerFocus(slot, focusInfo);
  }

  function updateGitHubDiscoverySlot() {
    if (state.drawerKind !== 'settings') return;
    const slot = document.querySelector('[data-github-discovery-slot="true"]');
    if (!slot) return;
    const prevList = slot.querySelector('.gitlab-project-list');
    const prevScroll = prevList ? prevList.scrollTop : 0;
    const focusInfo = captureDrawerFocus(slot);
    slot.innerHTML = renderGitHubDiscoveryHtml();
    const nextList = slot.querySelector('.gitlab-project-list');
    if (nextList) nextList.scrollTop = prevScroll;
    restoreDrawerFocus(slot, focusInfo);
  }

  const SETTINGS_SECTION_IDS = ['polling', 'mode', 'kerjan', 'gitlab', 'jira', 'linear', 'github', 'jenkins'];
  const MODE_SETTING_KEYS = ['demoMode', 'fetchBuildLogs', 'desktopNotifications', 'allowLocalHttp', 'allowPrivateHttp', 'allowTicketWrites', 'checkForUpdates'];

  function providerAccordionStatus(pId, h, paused, busy) {
    if (busy) return { label: 'Checking', dot: 'info', cls: 'blue' };
    if (!h) return { label: 'Off', dot: 'off', cls: 'gray' };
    if (h.state === 'ok') {
      if (h.lastSuccessAt === null || h.lastSuccessAt === undefined) {
        return { label: paused ? 'Paused' : 'Ready to check', dot: paused ? 'warn' : 'info', cls: paused ? 'amber' : 'blue' };
      }
      return paused
        ? { label: 'Paused', dot: 'warn', cls: 'amber' }
        : { label: 'Connected', dot: '', cls: 'green' };
    }
    if (h.state === 'polling') return { label: 'Checking', dot: 'info', cls: 'blue' };
    if (h.state === 'demo') return { label: 'Demo', dot: '', cls: 'green' };
    if (h.state === 'backoff') return { label: 'Backoff', dot: 'warn', cls: 'amber' };
    if (h.state === 'error') return { label: 'Error', dot: 'bad', cls: 'red' };
    if (h.state === 'unconfigured') return { label: 'Not set up', dot: 'warn', cls: 'amber' };
    if (h.state === 'ready') {
      return paused
        ? { label: 'Paused', dot: 'warn', cls: 'amber' }
        : { label: 'Ready to check', dot: 'info', cls: 'blue' };
    }
    return { label: 'Off', dot: 'off', cls: 'gray' };
  }

  function statusTagWithDot(m) {
    return (
      '<span class="tag ' + esc(m.cls) + '">' +
      '<span class="dot' + (m.dot ? ' ' + esc(m.dot) : '') + '" aria-hidden="true"></span>' +
      esc(m.label) +
      '</span>'
    );
  }

  function hasUnsavedSectionChanges(sectionId, draft, saved) {
    if (!draft || !saved) return false;
    if (sectionId === 'polling') {
      return Number(draft.pollIntervalSec) !== Number(saved.pollIntervalSec);
    }
    if (sectionId === 'mode') {
      return MODE_SETTING_KEYS.some((k) => Boolean(draft[k]) !== Boolean(saved[k]));
    }
    return hasUnsavedProviderChanges(sectionId, draft, saved) || Boolean(String(state.secretInputs[sectionId] || '').trim());
  }

  function setSectionExpanded(sectionId, expanded) {
    const isOpen = Boolean(expanded);
    state.settingsExpanded[sectionId] = isOpen;
    const btn = document.querySelector('[data-action="toggle-section"][data-section="' + cssAttrVal(sectionId) + '"]');
    const panel = $('settings-panel-' + sectionId);
    if (btn) btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (panel) panel.hidden = !isOpen;
  }

  function updateSectionDirty(sectionId) {
    if (state.drawerKind !== 'settings' || !state.snapshot || !state.settingsDraft) return;
    const el = document.querySelector('[data-section-dirty="' + cssAttrVal(sectionId) + '"]');
    if (!el) return;
    el.textContent = hasUnsavedSectionChanges(sectionId, state.settingsDraft, state.snapshot.settings) ? 'Unsaved changes' : '';
  }

  function scrollSectionErrorIntoView(sectionId, preferredSelector) {
    setSectionExpanded(sectionId, true);
    const panel = $('settings-panel-' + sectionId);
    const target = (preferredSelector && panel && panel.querySelector(preferredSelector)) ||
      (panel && panel.querySelector('[role="alert"], .provider-err')) ||
      panel ||
      document.querySelector('[data-settings-section="' + cssAttrVal(sectionId) + '"]');
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
  }

  function detectErrorSections(message, draft, saved) {
    const text = String(message || '').toLowerCase();
    const matched = [];
    for (const pId of PROVIDER_IDS) {
      if (text.includes(pId)) matched.push(pId);
    }
    if (/allowlocalhttp|allowprivatehttp|local http|private http|demomode|fetchbuildlogs|desktopnotifications|\bmode\b/.test(text)) {
      matched.push('mode');
    }
    if (/pollinterval|polling interval/.test(text)) {
      matched.push('polling');
    }
    if (matched.length > 0) return Array.from(new Set(matched));
    return SETTINGS_SECTION_IDS.filter((id) => hasUnsavedSectionChanges(id, draft, saved));
  }

  function renderProviderHeadActions(pId, h) {
    const snap = state.snapshot;
    const d = state.settingsDraft || (snap ? snap.settings : {});
    const title = PROVIDER_NAMES[pId] || pId;
    const busy = Boolean(state.checkingProviders[pId]);
    const isEnabled = Boolean(d[pId + 'Enabled']);
    const m = providerAccordionStatus(pId, h, Boolean(snap && snap.paused), busy);
    return (
      '<span class="acc-onoff ' + (isEnabled ? 'is-on' : 'is-off') + '" data-provider-onoff="' + esc(pId) + '">' +
      (isEnabled ? 'On' : 'Off') +
      '</span>' +
      statusTagWithDot(m) +
      '<button type="button" class="btn btn-check" data-action="check-provider" data-provider="' + esc(pId) + '" ' +
      'aria-label="Check ' + esc(title) + '"' + (busy ? ' aria-disabled="true" aria-busy="true"' : '') + '>' +
      (busy ? 'Checking…' : 'Check') +
      '</button>'
    );
  }

  function renderProviderCheckSlot(pId) {
    const busy = Boolean(state.checkingProviders[pId]);
    if (busy) {
      return '<div class="provider-notice" role="status" data-provider-check-feedback="' + esc(pId) + '">Checking ' + esc(PROVIDER_NAMES[pId] || pId) + '…</div>';
    }
    const fb = state.providerCheckFeedback[pId];
    if (!fb || !fb.message) return '';
    return (
      '<div class="' + (fb.ok ? 'provider-notice' : 'provider-err') + '" role="' + (fb.ok ? 'status' : 'alert') + '" data-provider-check-feedback="' + esc(pId) + '">' +
      esc(fb.message) +
      '</div>'
    );
  }

  function updateProviderHeadActions(pId) {
    if (state.drawerKind !== 'settings' || !state.snapshot) return;
    const el = document.querySelector('[data-provider-head-actions="' + pId + '"]');
    if (!el) return;
    const h = state.snapshot.providers[pId];
    const d = state.settingsDraft || state.snapshot.settings;
    const btn = el.querySelector('button[data-action="check-provider"]');
    if (!btn) {
      el.innerHTML = renderProviderHeadActions(pId, h);
      return;
    }
    // Update in place with aria-disabled so keyboard focus stays on the exact same button node.
    const busy = Boolean(state.checkingProviders[pId]);
    const isEnabled = Boolean(d[pId + 'Enabled']);
    const title = PROVIDER_NAMES[pId] || pId;
    const m = providerAccordionStatus(pId, h, Boolean(state.snapshot.paused), busy);
    btn.textContent = busy ? 'Checking…' : 'Check';
    btn.setAttribute('aria-label', 'Check ' + title);
    if (busy) {
      btn.setAttribute('aria-disabled', 'true');
      btn.setAttribute('aria-busy', 'true');
    } else {
      btn.removeAttribute('aria-disabled');
      btn.removeAttribute('aria-busy');
    }
    const onOffEl = el.querySelector('[data-provider-onoff]');
    if (onOffEl) {
      onOffEl.textContent = isEnabled ? 'On' : 'Off';
      onOffEl.className = 'acc-onoff ' + (isEnabled ? 'is-on' : 'is-off');
    }
    const existingTag = el.querySelector('.tag');
    if (existingTag) {
      existingTag.outerHTML = statusTagWithDot(m);
    } else {
      el.insertAdjacentHTML('afterbegin', statusTagWithDot(m));
    }
    updateSectionDirty(pId);
  }

  function updateProviderCheckSlot(pId) {
    if (state.drawerKind !== 'settings') return;
    const el = document.querySelector('[data-provider-check-slot="' + pId + '"]');
    if (!el) return;
    el.innerHTML = renderProviderCheckSlot(pId);
  }

  function updateProviderStatusSlot(pId) {
    if (state.drawerKind !== 'settings' || !state.snapshot || !state.settingsDraft) return;
    const slot = document.querySelector('[data-provider-status-slot="' + pId + '"]');
    if (!slot) return;
    const h = state.snapshot.providers[pId];
    const isDirty = hasUnsavedProviderChanges(pId, state.settingsDraft, state.snapshot.settings);
    slot.innerHTML = renderProviderStatusSlot(pId, h, isDirty);
  }

  function showSettingsDrawer() {
    const snap = state.snapshot;
    if (!snap) return;
    if (!state.settingsDraft) {
      state.settingsDraft = Object.assign({}, snap.settings);
    }
    const d = state.settingsDraft;
    const sec = snap.secretStatus;
    const keyringOk = sec.protection === 'os-keyring';

    const groupBlock = (sectionId, title, summaryHtml, contentHtml) => {
      const isOpen = Boolean(state.settingsExpanded[sectionId]);
      const isDirty = hasUnsavedSectionChanges(sectionId, d, snap.settings);
      return (
        '<div class="acc-section" data-settings-section="' + esc(sectionId) + '">' +
        '<div class="acc-head">' +
        '<button type="button" class="acc-toggle" id="settings-head-' + esc(sectionId) + '" data-action="toggle-section" data-section="' + esc(sectionId) + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-controls="settings-panel-' + esc(sectionId) + '">' +
        '<span class="acc-chevron" aria-hidden="true">' + icon('arrow', 14) + '</span>' +
        '<span class="acc-title-wrap"><span class="acc-title-row"><b>' + esc(title) + '</b>' +
        '<span class="acc-dirty" data-section-dirty="' + esc(sectionId) + '">' + (isDirty ? 'Unsaved changes' : '') + '</span>' +
        '</span></span>' +
        '</button>' +
        (summaryHtml ? '<div class="acc-summary">' + summaryHtml + '</div>' : '') +
        '</div>' +
        '<div class="acc-panel" id="settings-panel-' + esc(sectionId) + '" role="region" aria-labelledby="settings-head-' + esc(sectionId) + '"' + (isOpen ? '' : ' hidden') + '>' +
        contentHtml +
        '</div>' +
        '</div>'
      );
    };

    const providerBlock = (pId, title, desc, fieldsHtml) => {
      const h = snap.providers[pId];
      const enabledKey = pId + 'Enabled';
      const isEnabled = Boolean(d[enabledKey]);
      const hasSecret = sec.configured[pId];
      const tokenRequired = isEnabled && !hasSecret;
      const isDirty = hasUnsavedProviderChanges(pId, d, snap.settings);
      const sectionDirty = hasUnsavedSectionChanges(pId, d, snap.settings);
      const isOpen = Boolean(state.settingsExpanded[pId]);
      const tokenBtnLabel = hasSecret ? 'Replace token' : 'Save token';
      const isBeta = pId === 'jira' || pId === 'linear';
      const titleHtml = '<b>' + esc(title) + '</b>' + (isBeta ? ' <span class="beta-badge" data-beta-badge="' + pId + '">Beta</span>' : '');
      return (
        '<div class="provider-card acc-section" data-provider-card="' + pId + '" data-settings-section="' + pId + '">' +
        '<div class="acc-head provider-card-head">' +
        '<button type="button" class="acc-toggle" id="settings-head-' + pId + '" data-action="toggle-section" data-section="' + pId + '" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-controls="settings-panel-' + pId + '">' +
        '<span class="acc-chevron" aria-hidden="true">' + icon('arrow', 14) + '</span>' +
        mark(pId) +
        '<span class="acc-title-wrap"><span class="acc-title-row">' + titleHtml +
        '<span class="acc-dirty" data-section-dirty="' + pId + '">' + (sectionDirty ? 'Unsaved changes' : '') + '</span>' +
        '</span><span class="tiny cut">' + esc(desc) + '</span></span>' +
        '</button>' +
        '<div class="line provider-head-actions" data-provider-head-actions="' + pId + '">' + renderProviderHeadActions(pId, h) + '</div>' +
        '</div>' +
        '<div class="acc-panel" id="settings-panel-' + pId + '" role="region" aria-labelledby="settings-head-' + pId + '"' + (isOpen ? '' : ' hidden') + '>' +
        '<div data-provider-check-slot="' + pId + '">' + renderProviderCheckSlot(pId) + '</div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="' + enabledKey + '"' + (isEnabled ? ' checked' : '') + '> Turn on ' + esc(title) + '</label></div>' +
        fieldsHtml +
        '<div class="field"><span>' + reqLabel('Credentials (protected local Orca secrets only)', tokenRequired) + '</span>' +
        '<div class="tiny" style="margin-bottom:5px" data-token-status="' + pId + '">' +
        (keyringOk
          ? (hasSecret
              ? '<b>Token saved</b> (saved encrypted in the OS keyring). Leave this field blank to keep it — no reentry needed.'
              : (isEnabled
                  ? 'Required to poll. No token saved yet — enter a token and click Save token.'
                  : 'Status: no token saved yet.'))
          : 'Warning: the OS keyring is not available; token storage is turned off.') +
        '</div>' +
        '<div class="secret-row">' +
        '<input type="password" autocomplete="off" placeholder="' + (hasSecret ? 'Leave blank to keep saved token…' : 'Enter token…') + '" data-secret-input="' + pId + '"' + (tokenRequired ? ' aria-required="true"' : '') + ' value="' + esc(state.secretInputs[pId]) + '"' + (keyringOk ? '' : ' disabled') + '>' +
        '<button type="button" class="btn" data-action="save-secret" data-provider="' + pId + '" aria-label="' + esc(tokenBtnLabel + ' for ' + title) + '"' + (keyringOk ? '' : ' disabled') + '>' + tokenBtnLabel + '</button>' +
        (hasSecret ? '<button type="button" class="btn danger" title="Remove token" aria-label="Remove token ' + esc(title) + '" data-action="delete-secret" data-provider="' + pId + '">' + icon('trash', 14) + '</button>' : '') +
        '</div>' +
        tokenDocsHtml(pId) +
        '</div>' +
        '<div data-provider-status-slot="' + pId + '">' + renderProviderStatusSlot(pId, h, isDirty) + '</div>' +
        '</div>' +
        '</div>'
      );
    };

    const intervalLabel = d.pollIntervalSec === 180 ? '3 min' : d.pollIntervalSec + ' s';
    const pollingSummary = tag(intervalLabel, 'gray') + (snap.paused ? statusTagWithDot({ label: 'Paused', dot: 'warn', cls: 'amber' }) : '');
    const modeSummary = d.demoMode ? '<span class="demo">Demo</span>' : tag('Live', 'blue');

    const upd = visibleUpdateInfo(snap);
    const updateHtml = upd
      ? '<div class="hint-box update-box" role="status" data-update-notice="true">' +
        '<div>Orca installs updates from its catalog. To update now: Orca Settings &gt; Plugins &gt; Delivery Desk &gt; Check for update. A new version can take a while to appear there.</div>' +
        '<div style="margin-top:6px"><button type="button" class="textbtn" data-action="open-external" data-url="' + esc(upd.url) + '">What\'s new</button></div>' +
        '</div>'
      : '';

    const body =
      '<div class="spread settings-head-row"><span class="note settings-ver-wrap"><b>' + esc(snap.brand + ' ' + snap.versionLabel) + '</b> · read-only by default' +
      (upd ? ' <span class="update-pill" data-update-mark="true">Update available: ' + esc(upd.tag) + '</span>' : '') +
      '</span>' +
      (snap.mode === 'demo' ? '<span class="demo">Demo</span>' : tag('Live', 'blue')) + '</div>' +
      updateHtml +
      '<div class="acc-toolbar">' +
      '<button type="button" class="btn btn-sm" data-action="settings-expand-all">Expand all</button>' +
      '<button type="button" class="btn btn-sm" data-action="settings-collapse-all">Collapse all</button>' +
      '</div>' +
      groupBlock(
        'polling',
        'Polling',
        pollingSummary,
        '<div class="group"><div class="label">Polling interval</div>' +
        '<div class="switch">' +
        [30, 60, 180].map((v) =>
          '<button type="button" class="' + (d.pollIntervalSec === v ? 'on' : '') + '" data-action="pick-interval" data-interval="' + v + '">' +
          (v === 180 ? '3 min' : v + ' s') + '</button>'
        ).join('') +
        '</div></div>' +
        '<div class="group line" style="flex-wrap:wrap">' +
        '<button type="button" class="btn" data-action="toggle-pause">' + icon(snap.paused ? 'play' : 'pause', 14) + (snap.paused ? 'Resume' : 'Pause') + ' polling</button>' +
        '</div>'
      ) +
      groupBlock(
        'mode',
        'Mode & safety options',
        modeSummary,
        '<div class="group"><label class="check"><input type="checkbox" data-setting="demoMode"' + (d.demoMode ? ' checked' : '') + '> Synthetic demo data (fully separate from real data)</label></div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="fetchBuildLogs"' + (d.fetchBuildLogs ? ' checked' : '') + '> Fetch the tail of failed Jenkins build logs (redacted)</label></div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="desktopNotifications"' + (d.desktopNotifications ? ' checked' : '') + '> Desktop notifications in addition to panel notifications</label></div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="allowLocalHttp"' + (d.allowLocalHttp ? ' checked' : '') + '> Allow local HTTP (localhost only)</label></div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="allowPrivateHttp"' + (d.allowPrivateHttp ? ' checked' : '') + '> Allow HTTP for private networks (RFC1918 IPv4 only)</label></div>' +
        '<div class="hint-box warn" role="note"><b>Warning:</b> HTTP does not encrypt credentials or traffic. Use only on a trusted network or VPN, and prefer HTTPS. Allows only literal IPv4 addresses in 10.0.0.0/8, 172.16.0.0/12, or 192.168.0.0/16.</div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="allowTicketWrites"' + (d.allowTicketWrites ? ' checked' : '') + '> Allow ticket updates</label></div>' +
        '<div class="hint-box" role="note">Off by default (read-only). When turned on, you can change status, post comments, and edit Kerjan, Jira Cloud, and Linear tickets from Delivery Desk. Requires a token with write access. GitHub and GitLab stay read-only. Jenkins builds are controlled separately by Folders where builds can be started.</div>' +
        '<div class="group"><label class="check"><input type="checkbox" data-setting="checkForUpdates"' + (d.checkForUpdates ? ' checked' : '') + '> Check for new versions</label></div>' +
        '<div class="tiny field-hint">Checks the latest public GitHub release at most once every 24 hours without sending tokens or user data. Disabled in Demo mode.</div>'
      ) +
      '<div class="break"><div class="section">Data sources (optional)</div>' +
      '<p class="note req-legend" data-required-legend="true"><span class="req-mark" aria-hidden="true">*</span> Required for enabled sources. Saved tokens do not need to be entered again.</p>' +
      providerBlock('kerjan', 'Kerjan', 'MCP list_tickets & get_ticket',
        '<label class="field"><span>' + reqLabel('URL endpoint MCP', d.kerjanEnabled) + '</span><input type="url" placeholder="https://kerjan.example.invalid/mcp" data-setting="kerjanUrl"' + (d.kerjanEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.kerjanUrl) + '"></label>' +
        '<label class="field"><span>Project scope (optional)</span><input type="text" placeholder="DEMO" data-setting="kerjanProject" value="' + esc(d.kerjanProject) + '"></label>'
      ) +
      providerBlock('gitlab', 'GitLab', 'GitLab.com & self-managed',
        '<label class="field"><span>' + reqLabel('GitLab base URL', d.gitlabEnabled) + '</span><input type="url" placeholder="https://gitlab.com" data-setting="gitlabUrl"' + (d.gitlabEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.gitlabUrl) + '"></label>' +
        '<label class="field"><span>Project or group scope (optional)</span><input type="text" placeholder="group/api-project, my-group, group:parent/subgroup, 42" data-setting="gitlabProjects" value="' + esc(d.gitlabProjects) + '">' +
        '<div class="tiny field-hint">Leave blank to poll all membership projects automatically (never public-only repos). Supports project paths, numeric IDs, bare group names, and nested group paths (<code>group:</code> is optional for paths and still supported).</div>' +
        '</label>' +
        '<div data-gitlab-discovery-slot="true">' + renderGitLabDiscoveryHtml(d) + '</div>'
      ) +
      providerBlock('jira', 'Jira', 'Jira Cloud REST API v3',
        '<label class="field"><span>' + reqLabel('Jira Cloud URL', d.jiraEnabled) + '</span><input type="url" placeholder="https://site-name.example.invalid" data-setting="jiraUrl"' + (d.jiraEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.jiraUrl) + '"></label>' +
        '<div class="formrow">' +
        '<label class="field"><span>' + reqLabel('Reader account email', d.jiraEnabled) + '</span><input type="email" placeholder="reader@example.invalid" data-setting="jiraEmail"' + (d.jiraEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.jiraEmail) + '"></label>' +
        '<label class="field"><span>' + reqLabel('Project scope (comma-separated)', d.jiraEnabled) + '</span><input type="text" placeholder="SYN, LAY" data-setting="jiraProjects"' + (d.jiraEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.jiraProjects) + '"></label>' +
        '</div>'
      ) +
      providerBlock('linear', 'Linear', 'GraphQL API',
        '<label class="field"><span>' + reqLabel('Team scope (comma-separated)', d.linearEnabled) + '</span><input type="text" placeholder="ENG, PRD" data-setting="linearTeams"' + (d.linearEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.linearTeams) + '"></label>'
      ) +
      providerBlock('github', 'GitHub', 'Issues, pull requests & Actions',
        '<label class="field"><span>Repo scope (owner/repo, comma-separated, optional)</span><input type="text" placeholder="example/synthetic-service" data-setting="githubRepos" value="' + esc(d.githubRepos) + '">' +
        '<div class="tiny field-hint">Leave blank to discover repositories allowed by your token via <code>GET /user/repos</code> (Metadata: Read-only).</div>' +
        '</label>' +
        '<div class="group checks">' +
        '<label class="check"><input type="checkbox" data-setting="githubIssuesEnabled"' + (d.githubIssuesEnabled ? ' checked' : '') + '> Issues and comments</label>' +
        '<label class="check"><input type="checkbox" data-setting="githubPullsEnabled"' + (d.githubPullsEnabled ? ' checked' : '') + '> Pull requests and reviews</label>' +
        '<label class="check"><input type="checkbox" data-setting="githubActionsEnabled"' + (d.githubActionsEnabled ? ' checked' : '') + '> GitHub Actions</label>' +
        '</div>' +
        '<div data-github-discovery-slot="true">' + renderGitHubDiscoveryHtml() + '</div>'
      ) +
      providerBlock('jenkins', 'Jenkins', 'Remote API & multibranch',
        '<label class="field"><span>' + reqLabel('Jenkins base URL', d.jenkinsEnabled) + '</span><input type="url" placeholder="https://jenkins.example.invalid" data-setting="jenkinsUrl"' + (d.jenkinsEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.jenkinsUrl) + '"></label>' +
        '<div class="formrow">' +
        '<label class="field"><span>' + reqLabel('Job / folder scope (comma-separated)', d.jenkinsEnabled) + '</span><input type="text" placeholder="team/api-service" data-setting="jenkinsJobs"' + (d.jenkinsEnabled ? ' aria-required="true"' : '') + ' value="' + esc(d.jenkinsJobs) + '"></label>' +
        '<label class="field"><span>Username (required to start builds)</span><input type="text" placeholder="ci-user" data-setting="jenkinsUsername" value="' + esc(d.jenkinsUsername) + '"></label>' +
        '</div>' +
        '<label class="field"><span>Folders where builds can be started (optional)</span><input type="text" placeholder="team/dev" data-setting="jenkinsBuildFolders" value="' + esc(d.jenkinsBuildFolders || '') + '">' +
        '<div class="tiny field-hint">Starting a build can deploy, so list only the folders you need. Leave blank to keep Jenkins read-only. Matches whole path segments, case-sensitively.</div>' +
        '<div data-jk-username-hint="true">' + (String(d.jenkinsBuildFolders || '').trim() && !String(d.jenkinsUsername || '').trim() ? '<div class="hint-box warn" role="note">Starting Jenkins builds requires a Jenkins username above (Basic auth with your API token and Job/Build permission).</div>' : '') + '</div>' +
        '</label>'
      ) +
      '</div>' +
      '<p class="note break">Read-only by default; optional updates for Kerjan, Jira, and Linear require turning on Allow ticket updates, and manual Jenkins builds require listing allowed folders. No credentials are stored in regular configuration files or sent to logs. Sending to Orca is always manual after you review the message.</p>' +
      '<div class="settings-links" data-settings-links="true">' +
      docsBtn('Report an issue', 'https://github.com/oddieradhie/orca-delivery-desk/issues') +
      docsBtn('Contribute on GitHub', 'https://github.com/oddieradhie/orca-delivery-desk') +
      '</div>';

    const footer =
      '<button type="button" class="btn" data-action="close-layer">Cancel</button>' +
      '<button type="button" class="btn primary" data-action="save-settings">Save settings</button>';

    const banner = state.settingsError
      ? '<div class="hint-box warn" role="alert" data-settings-error="true">' + esc(state.settingsError) + '</div>'
      : '';

    const prevDrawer = $('layer') && $('layer').querySelector('.drawer');
    const prevScroll = prevDrawer ? prevDrawer.scrollTop : 0;
    openDrawer('settings', 'Settings · ' + snap.versionLabel, body, footer, banner);
    if (prevScroll > 0) {
      const nextDrawer = $('layer') && $('layer').querySelector('.drawer');
      if (nextDrawer) nextDrawer.scrollTop = prevScroll;
    }
  }

  function showHistoryDrawer() {
    const snap = state.snapshot;
    const ticket = currentTicket();
    if (!snap || !ticket) return;
    const related = snap.events.filter((e) => e.ticketKey === ticket.key);
    const body =
      '<b>' + esc(ticket.title) + '</b>' +
      '<div class="tiny" style="margin-top:3px">' + esc(ticket.key + ' · ' + related.length + ' activity') + '</div>' +
      (related.map((e) =>
        renderEventCard(e) +
        '<button type="button" class="textbtn" data-action="jump-event" data-id="' + esc(e.id) + '">View activity ' + icon('arrow', 13) + '</button>'
      ).join('') || '<div class="empty">No activity history yet.</div>');
    openDrawer('history', 'History ' + ticket.key, body, '');
  }

  function showLinksDrawer() {
    const snap = state.snapshot;
    const ticket = state.linkContext ? state.linkContext.ticket : null;
    if (!snap || !ticket) return;
    const links = snap.links[ticket.key] || [];
    const body =
      '<b>' + esc(ticket.key + ' · ' + ticket.title) + '</b>' +
      '<div class="note group">Chat or workspace links successfully connected to this ticket.</div>' +
      (links.map((l) => {
        const sub = l.kind === 'bot'
          ? (l.chatTitle || l.chatId || 'Chat') + (l.messageId ? ' · ' + l.messageId : '') + (l.targetConfirmed === false ? ' (target not confirmed)' : '')
          : [l.workspaceName || 'Workspace', l.workspaceHost, l.workspaceBranch, l.workspacePath].filter(Boolean).join(' · ');
        return (
          '<div class="chat">' +
          '<span class="icon">' + icon(l.kind === 'agent' ? 'agent' : 'bot', 17) + '</span>' +
          '<div class="grow"><b>' + esc(l.targetName) + '</b>' +
          '<div class="cut s">' + esc(sub) + '</div></div>' +
          '<button type="button" class="icon" title="Remove link" aria-label="Remove link" data-action="remove-link" data-key="' + esc(ticket.key) + '" data-link-id="' + esc(l.id) + '">' + icon('trash', 14) + '</button>' +
          '</div>'
        );
      }).join('') || '<div class="empty">No related chat yet.</div>');
    openDrawer(
      'links',
      'Related chat',
      body,
      '<button type="button" class="btn primary" data-action="open-compose" data-bound="links">' + icon('plus', 14) + 'Select target</button>'
    );
  }

  function formatWorkspaceLabel(w) {
    if (!w) return '';
    return [w.name, w.hostId || 'local', w.branch || 'no branch', w.path].filter(Boolean).join(' · ');
  }

  function senderIdentityWarningText() {
    return 'This Orca worker has no sender identity (ORCA_AGENT_SESSION_ID/ORCA_TERMINAL_HANDLE). ' +
      '"orca orchestration send" is rejected with no_active_sender_terminal for every mode (active chat, Home Chat, new chat). ' +
      'The "orca agent send" path is not used because it only accepts the message body through argv. Use the Copy prompt button.';
  }

  // Copies of the ticket/event/mode the user is looking at. Polling can insert a newer event and
  // move selectedEventId (null = first event) to it, so follow-up steps read these copies only.
  function captureBoundContext() {
    const snap = state.snapshot;
    const ev = currentEvent();
    const ticket = currentTicket();
    return {
      snapshotMode: snap ? snap.mode : null,
      event: ev ? JSON.parse(JSON.stringify(ev)) : null,
      ticket: ticket ? JSON.parse(JSON.stringify(ticket)) : null
    };
  }

  function contextFromDraft(d) {
    return { snapshotMode: d.snapshotMode || null, event: d.sourceEvent || null, ticket: d.sourceTicket || null };
  }

  function draftSourceEvent(d) {
    return d ? d.sourceEvent || null : null;
  }

  function draftSourceTicket(d) {
    return d ? d.sourceTicket || null : null;
  }

  function makeRequestId() {
    return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  async function startCompose(bound) {
    const ctx = bound || captureBoundContext();
    if (!ctx.event || !state.snapshot) return;
    const frozenEvent = ctx.event;
    const frozenTicket = ctx.ticket;
    const ticketKey = frozenTicket ? frozenTicket.key : (frozenEvent.ticketKey || NO_TICKET_KEY);

    // L4 & L5: Never pre-select Home Chat, Agent, or Workspace — user chooses explicitly!
    // Freeze the source event/ticket/subject/snapshot mode so polling that inserts a new event
    // before this one cannot change the preview or the send payload mid-compose.
    state.sending = false;
    state.destinations = null;
    state.botChatsState = { loading: false, ok: false, chats: [], canCreateNew: false, reason: '', newChatReason: '' };
    state.draft = {
      mode: 'bot',
      snapshotMode: ctx.snapshotMode,
      eventId: frozenEvent.id,
      ticketKey: ticketKey,
      provider: frozenEvent.provider,
      sourceEvent: frozenEvent,
      sourceTicket: frozenTicket,
      botName: '',
      botId: '',
      chatMode: '', // explicit selection required
      confirmHome: false,
      chatId: '',
      chatTitle: (frozenTicket ? frozenTicket.key + ' · ' + frozenTicket.title : displayEventTitle(frozenEvent)).slice(0, 80),
      agentId: '',
      agentName: '',
      workspaceId: '',
      workspaceName: '',
      workspaceHost: '',
      workspacePath: '',
      workspaceBranch: null,
      action: frozenEvent.provider === 'jenkins' && frozenEvent.stateTone === 'red' ? 'Analyze failure' : 'Review update',
      includeMr: Boolean(frozenTicket && frozenTicket.mr),
      includeBuild: Boolean(frozenTicket && frozenTicket.build),
      includeLog: false, // ALWAYS opt-in default OFF
      subject: ((frozenTicket ? frozenTicket.key + ' · ' : '') + displayEventTitle(frozenEvent)).slice(0, 120),
      message: '',
      sendRequestId: makeRequestId()
    };
    renderComposeDrawer();

    const destReqId = ++state.destRequestId;
    try {
      const dest = await req('delivery.listDestinations');
      // L6: Discard stale destinations response if drawer closed/reopened
      if (destReqId !== state.destRequestId) return;
      state.destinations = dest;
      if (state.drawerKind === 'compose') renderComposeDrawer();
    } catch (err) {
      if (destReqId !== state.destRequestId) return;
      toast('Failed to load Orca targets: ' + (err.message || err));
    }
  }

  async function loadBotChats(botName) {
    const myReqId = ++state.botChatsRequestId;
    if (!botName) {
      state.botChatsState = { loading: false, ok: false, chats: [], canCreateNew: false, reason: '', newChatReason: '' };
      if (state.drawerKind === 'compose') renderComposeDrawer();
      return;
    }
    state.botChatsState = { loading: true, ok: false, chats: [], canCreateNew: false, reason: '', newChatReason: '' };
    if (state.drawerKind === 'compose') renderComposeDrawer();
    try {
      const res = await req('delivery.listBotChats', { botName });
      // L6: Discard stale out-of-order response if user switched bot or reopened compose!
      if (myReqId !== state.botChatsRequestId || !state.draft || state.draft.botName !== botName) {
        return;
      }
      state.botChatsState = {
        loading: false,
        ok: Boolean(res.ok),
        chats: Array.isArray(res.chats) ? res.chats : [],
        canCreateNew: Boolean(res.canCreateNew),
        reason: res.reason || '',
        newChatReason: res.newChatReason || ''
      };
      // L4: Keep chat unselected so user explicitly chooses active chat, Home Chat, or Chat baru
    } catch (err) {
      if (myReqId !== state.botChatsRequestId || !state.draft || state.draft.botName !== botName) {
        return;
      }
      state.botChatsState = {
        loading: false,
        ok: false,
        chats: [],
        canCreateNew: false,
        reason: String(err.message || err),
        newChatReason: ''
      };
    }
    if (state.drawerKind === 'compose') renderComposeDrawer();
  }

  const JK_KEEP_FORM_CODES = new Set(['invalid_values', 'prod_confirm_required', 'already_starting']);

  function isJenkinsBuildFormConsumed() {
    const jb = state.jenkinsBuild;
    if (!jb || !jb.result || jb.result.ok) return false;
    if (jb.result.code === 'unconfirmed') return false;
    return !JK_KEEP_FORM_CODES.has(jb.result.code);
  }

  function isJenkinsBuildStartReady() {
    const jb = state.jenkinsBuild;
    if (!jb || jb.loading || jb.starting || !jb.form || !jb.form.canBuild || !jb.form.formId) return false;
    if (jb.result && (jb.result.ok || jb.result.code === 'unconfirmed' || isJenkinsBuildFormConsumed())) return false;
    if (jb.form.isProduction) {
      return String(jb.prodConfirm || '').trim() === String(jb.form.jobDisplayName || '').trim();
    }
    return true;
  }

  function updateJenkinsBuildFooterState() {
    if (state.drawerKind !== 'jenkinsBuild') return;
    const btn = document.querySelector('[data-action="submit-jenkins-build"]');
    if (btn) btn.disabled = !isJenkinsBuildStartReady();
  }

  function renderJenkinsBuildDialog() {
    const jb = state.jenkinsBuild;
    const form = jb.form;
    const openUrl = form && form.openInJenkinsUrl ? safeHref(form.openInJenkinsUrl) : '';
    const openInJenkinsBtn = openUrl
      ? '<button type="button" class="btn" data-action="open-external" data-url="' + esc(openUrl) + '">' + icon('external', 14) + 'Open in Jenkins</button>'
      : '';
    let body = '<div class="jk-build-dialog" data-jenkins-build-dialog="true">';
    if (jb.loading) {
      body += '<p class="note">Loading Jenkins job parameters…</p>';
    } else if (!form) {
      body += '<div class="hint-box warn" role="alert">' + esc((jb.result && jb.result.message) || 'Could not load Jenkins build form.') + '</div>';
    } else {
      body += '<div class="jk-build-meta">' +
        '<div class="label">Job</div>' +
        '<div class="jk-build-path" data-jk-decoded-path="true">' + esc(form.decodedJobPath || form.jobPath || '') + '</div>' +
        (form.branch ? '<div class="tiny">Branch: ' + esc(form.branch) + '</div>' : '') +
        (form.mode === 'demo' ? '<div><span class="demo">Demo simulation</span></div>' : '') +
        '</div>';
      if (form.isRunning) {
        body += '<div class="hint-box warn" role="status">A build is currently running or queued on Jenkins.</div>';
      }
      if (!form.canBuild) {
        body += '<div class="hint-box warn" role="alert" data-jk-refusal="true">' + esc(form.message || 'This job cannot be built from Delivery Desk.') + '</div>';
        if (openInJenkinsBtn) body += '<div class="group">' + openInJenkinsBtn + '</div>';
      } else {
        if (form.isProduction) {
          body += '<div class="hint-box warn" role="alert" data-jk-prod-warning="true">' +
            '<b>Production warning:</b> this job path looks like production. Type <code>' + esc(form.jobDisplayName || '') + '</code> below to enable Start build.' +
            '</div>' +
            '<label class="field"><span>Confirm job name</span>' +
            '<input type="text" data-jk-confirm-prod="true" autocomplete="off" placeholder="' + esc(form.jobDisplayName || '') + '" value="' + esc(jb.prodConfirm || '') + '">' +
            '</label>';
        }
        const params = Array.isArray(form.parameters) ? form.parameters : [];
        if (params.length === 0) {
          body += '<p class="note">This job has no parameters.</p>';
        } else {
          for (const p of params) {
            const val = Object.prototype.hasOwnProperty.call(jb.values, p.name) ? jb.values[p.name] : p.defaultValue;
            const descHtml = p.description ? '<div class="tiny jk-param-desc">' + esc(p.description) + '</div>' : '';
            if (p.type === 'BooleanParameterDefinition') {
              body += '<div class="group"><label class="check"><input type="checkbox" data-jk-param="' + esc(p.name) + '"' + (val ? ' checked' : '') + '> <b>' + esc(p.name) + '</b></label>' + descHtml + '</div>';
            } else if (p.type === 'ChoiceParameterDefinition') {
              const opts = (p.choices || []).map((c) => '<option value="' + esc(c) + '"' + (String(val) === String(c) ? ' selected' : '') + '>' + esc(c) + '</option>').join('');
              body += '<label class="field"><span>' + esc(p.name) + '</span><select data-jk-param="' + esc(p.name) + '">' + opts + '</select>' + descHtml + '</label>';
            } else if (p.type === 'TextParameterDefinition') {
              body += '<label class="field"><span>' + esc(p.name) + '</span><textarea rows="3" maxlength="2000" data-jk-param="' + esc(p.name) + '">' + esc(String(val == null ? '' : val)) + '</textarea>' + descHtml + '</label>';
            } else {
              body += '<label class="field"><span>' + esc(p.name) + '</span><input type="text" maxlength="2000" data-jk-param="' + esc(p.name) + '" value="' + esc(String(val == null ? '' : val)) + '">' + descHtml + '</label>';
            }
          }
        }
      }
      if (jb.result) {
        const resOpenUrl = safeHref(jb.result.openInJenkinsUrl || (form && form.openInJenkinsUrl) || '');
        body += '<div class="hint-box ' + (jb.result.ok ? 'ok' : 'warn') + '" role="' + (jb.result.ok ? 'status' : 'alert') + '" data-jk-result="true">' +
          esc(jb.result.message || '') +
          (resOpenUrl && !jb.result.ok ? '<div style="margin-top:6px"><button type="button" class="textbtn" data-action="open-external" data-url="' + esc(resOpenUrl) + '">' + icon('external', 13) + 'Open in Jenkins</button></div>' : '') +
          '</div>';
      }
    }
    body += '</div>';

    const accepted = Boolean(jb.result && jb.result.ok);
    const consumedFailure = isJenkinsBuildFormConsumed();
    const footer =
      '<button type="button" class="btn" data-action="close-layer" data-jk-cancel="true">' + (accepted ? 'Close' : 'Cancel') + '</button>' +
      (form && form.canBuild && !accepted
        ? (consumedFailure
          ? '<button type="button" class="btn primary" data-action="reopen-jenkins-build">Reopen form</button>'
          : '<button type="button" class="btn primary" data-action="submit-jenkins-build"' + (isJenkinsBuildStartReady() ? '' : ' disabled') + '>' + (jb.starting ? 'Starting…' : 'Start build') + '</button>')
        : '');

    const hadDialog = state.drawerKind === 'jenkinsBuild';
    openDrawer('jenkinsBuild', 'Build now', body, footer, '');
    if (!hadDialog) {
      const cancelBtn = $('layer') && $('layer').querySelector('[data-jk-cancel="true"]');
      if (cancelBtn) cancelBtn.focus({ preventScroll: true });
    }
  }

  async function openJenkinsBuildDialog(eventId, opts) {
    if (!eventId) return;
    const preserveValues = opts && opts.preserveValues ? opts.preserveValues : null;
    const preserveProdConfirm = opts && typeof opts.preserveProdConfirm === 'string' ? opts.preserveProdConfirm : '';
    const reqId = ++state.jenkinsBuild.reqId;
    state.jenkinsBuild.loading = true;
    state.jenkinsBuild.starting = false;
    state.jenkinsBuild.eventId = eventId;
    state.jenkinsBuild.form = null;
    state.jenkinsBuild.values = {};
    state.jenkinsBuild.prodConfirm = preserveProdConfirm;
    state.jenkinsBuild.result = null;
    renderJenkinsBuildDialog();
    try {
      const res = await req('delivery.getJenkinsBuildForm', { eventId });
      if (state.jenkinsBuild.reqId !== reqId || state.drawerKind !== 'jenkinsBuild') return;
      state.jenkinsBuild.loading = false;
      state.jenkinsBuild.form = res;
      const initial = {};
      if (res && res.canBuild && Array.isArray(res.parameters)) {
        for (const p of res.parameters) {
          let val = p.defaultValue;
          if (preserveValues && Object.prototype.hasOwnProperty.call(preserveValues, p.name)) {
            const prev = preserveValues[p.name];
            if (p.type === 'BooleanParameterDefinition' && typeof prev === 'boolean') val = prev;
            else if (p.type === 'ChoiceParameterDefinition' && typeof prev === 'string' && Array.isArray(p.choices) && p.choices.includes(prev)) val = prev;
            else if ((p.type === 'StringParameterDefinition' || p.type === 'TextParameterDefinition') && typeof prev === 'string' && prev.length <= 2000) val = prev;
          }
          initial[p.name] = val;
        }
      }
      state.jenkinsBuild.values = initial;
      if (!res || !res.isProduction) {
        state.jenkinsBuild.prodConfirm = '';
      }
      if (!res || !res.ok) {
        state.jenkinsBuild.result = { ok: false, message: (res && res.message) || 'Could not load Jenkins build form.' };
      }
    } catch (err) {
      if (state.jenkinsBuild.reqId !== reqId || state.drawerKind !== 'jenkinsBuild') return;
      state.jenkinsBuild.loading = false;
      state.jenkinsBuild.result = { ok: false, message: safeErrText(err) };
    }
    renderJenkinsBuildDialog();
    const cancelBtn = $('layer') && $('layer').querySelector('[data-jk-cancel="true"]');
    if (cancelBtn && (!document.activeElement || !document.activeElement.closest || !document.activeElement.closest('[data-jenkins-build-dialog="true"]'))) {
      cancelBtn.focus({ preventScroll: true });
    }
  }

  async function submitJenkinsBuild() {
    const jb = state.jenkinsBuild;
    if (!isJenkinsBuildStartReady()) return;
    const form = jb.form;
    const formId = form.formId;
    const reqId = ++jb.reqId;
    const jobLabel = form.jobDisplayName || form.decodedJobPath || form.jobPath || 'Jenkins job';
    const payload = {
      formId,
      values: { ...jb.values },
      ...(form.isProduction ? { confirmJobName: String(jb.prodConfirm || '').trim() } : {})
    };
    jb.starting = true;
    jb.result = null;
    renderJenkinsBuildDialog();
    let res;
    try {
      res = await req('delivery.startJenkinsBuild', payload, { timeoutMs: 60000 });
    } catch {
      res = {
        ok: false,
        code: 'unconfirmed',
        message: 'Jenkins did not confirm the build. Check Jenkins before you try again.',
        ...(form.openInJenkinsUrl ? { openInJenkinsUrl: form.openInJenkinsUrl } : {})
      };
    }
    if (state.drawerKind !== 'jenkinsBuild' || state.jenkinsBuild.reqId !== reqId || !state.jenkinsBuild.form || state.jenkinsBuild.form.formId !== formId) {
      toast(jobLabel + ': ' + ((res && res.message) || 'Check Jenkins for the build outcome.'));
      return;
    }
    jb.starting = false;
    jb.result = res;
    renderJenkinsBuildDialog();
  }

  function renderComposeDrawer() {
    const snap = state.snapshot;
    const d = state.draft;
    const ev = draftSourceEvent(d);
    const ticket = draftSourceTicket(d);
    if (!snap || !ev || !d) return;
    const draftMode = d.snapshotMode || snap.mode;

    const dest = state.destinations;
    const bots = dest ? dest.bots : [];
    const agents = dest ? dest.agents : [];
    const workspaces = dest ? dest.workspaces : [];
    const caps = dest ? dest.capabilities : null;
    const senderBlocked = Boolean(
      d.mode === 'bot' && draftMode !== 'demo' && caps && caps.hasSenderIdentity === false
    );

    let targetFields = '';
    if (d.mode === 'bot') {
      const botOptions = [
        '<option value=""' + (!d.botName ? ' selected' : '') + '>— Select bot —</option>'
      ].concat(
        bots.map((b) => '<option value="' + esc(b.name) + '"' + (b.name === d.botName ? ' selected' : '') + '>' + esc(b.name) + (b.paused ? ' (paused)' : '') + '</option>')
      );

      const chatOpts = [
        '<option value=""' + (!d.chatMode ? ' selected' : '') + '>— Select target chat —</option>',
        '<option value="__new__"' + (d.chatMode === 'new' ? ' selected' : '') + '>＋ New chat' + (!state.botChatsState.canCreateNew ? ' (not supported automatically)' : '') + '</option>'
      ];
      for (const c of state.botChatsState.chats) {
        const val = c.home ? '__home__' : c.id;
        const selected = (c.home && d.chatMode === 'home') || (!c.home && d.chatMode === 'existing' && d.chatId === c.id);
        chatOpts.push('<option value="' + esc(val) + '"' + (selected ? ' selected' : '') + '>' + esc(c.title + (c.home ? ' (Home Chat — explicit)' : '')) + '</option>');
      }

      targetFields =
        '<div class="formrow">' +
        '<label class="field"><span>Bot</span><select id="composeBot">' + botOptions.join('') + '</select></label>' +
        '<label class="field" style="flex:1.3"><span>Target chat</span><select id="composeChat"' + (state.botChatsState.loading || !d.botName ? ' disabled' : '') + '>' +
        (state.botChatsState.loading ? '<option>Loading chats…</option>' : chatOpts.join('')) +
        '</select></label></div>' +
        (d.chatMode === 'new'
          ? '<label class="field"><span>New chat title</span><input id="composeChatTitle" maxlength="80" value="' + esc(d.chatTitle) + '"></label>'
          : '') +
        (state.botChatsState.reason ? '<div class="hint-box warn">' + esc(state.botChatsState.reason) + '</div>' : '') +
        (d.chatMode === 'new' && state.botChatsState.newChatReason ? '<div class="hint-box warn">' + esc(state.botChatsState.newChatReason) + '</div>' : '');
    } else {
      const agentOptions = [
        '<option value=""' + (!d.agentId ? ' selected' : '') + '>— Select agent —</option>'
      ].concat(
        agents.map((a) => '<option value="' + esc(a.id) + '"' + (a.id === d.agentId ? ' selected' : '') + '>' + esc(a.name) + '</option>')
      );
      const wsOptions = [
        '<option value=""' + (!d.workspaceId ? ' selected' : '') + '>— Select workspace —</option>'
      ].concat(
        workspaces.map((w) => '<option value="' + esc(w.id) + '"' + (w.id === d.workspaceId ? ' selected' : '') + '>' + esc(formatWorkspaceLabel(w)) + '</option>')
      );

      targetFields =
        '<label class="field"><span>Agent</span><select id="composeAgent">' + agentOptions.join('') + '</select></label>' +
        '<label class="field"><span>Workspace (name · host · branch · path)</span><select id="composeWorkspace">' + wsOptions.join('') + '</select></label>';
    }

    const capNotes = caps && caps.notes && caps.notes.length
      ? '<div class="hint-box">' + caps.notes.map((n) => '<div>• ' + esc(n) + '</div>').join('') + '</div>'
      : '';

    const canPreview = d.mode === 'bot'
      ? Boolean(d.botName && d.chatMode && (d.chatMode !== 'existing' || d.chatId))
      : Boolean(d.agentId && d.workspaceId);

    const body =
      '<div class="focus"><div class="mono">' + esc((ticket ? ticket.key : (ev.ticketKey || 'Unlinked')) + ' · ' + PROVIDER_NAMES[ev.provider]) + '</div>' +
      '<strong class="cut">' + esc(displayEventTitle(ev)) + '</strong></div>' +
      (draftMode === 'demo' ? '<div class="hint-box warn">Demo mode is on. Targets are synthetic and sending only simulates locally.</div>' : '') +
      (senderBlocked ? '<div class="hint-box warn">' + esc(senderIdentityWarningText()) + '</div>' : '') +
      '<div class="switch group">' +
      '<button type="button" class="' + (d.mode === 'bot' ? 'on' : '') + '" data-action="compose-mode" data-mode="bot">' + icon('bot', 15) + 'Bot</button>' +
      '<button type="button" class="' + (d.mode === 'agent' ? 'on' : '') + '" data-action="compose-mode" data-mode="agent">' + icon('agent', 15) + 'Agent</button>' +
      '</div>' +
      targetFields +
      '<label class="field"><span>Instruction</span><select id="composeAction">' +
      Object.keys(INSTRUCTIONS).map((k) => '<option value="' + esc(k) + '"' + (d.action === k ? ' selected' : '') + '>' + esc(k) + '</option>').join('') +
      '</select></label>' +
      '<div class="group"><span class="label">Context included</span><div class="checks">' +
      '<span class="line s">' + icon('check', 13) + 'Ticket & activity</span>' +
      (ticket && ticket.mr ? '<label class="check"><input type="checkbox" data-draft-check="includeMr"' + (d.includeMr ? ' checked' : '') + '> ' + (ticket.mr.provider === 'github' ? 'PR #' : 'MR !') + ticket.mr.iid + '</label>' : '') +
      (ticket && ticket.build ? '<label class="check"><input type="checkbox" data-draft-check="includeBuild"' + (d.includeBuild ? ' checked' : '') + '> ' + (ticket.build.provider === 'github' ? 'Run #' : 'Build #') + ticket.build.number + '</label>' : '') +
      (ev.logSnippet ? '<label class="check"><input type="checkbox" data-draft-check="includeLog"' + (d.includeLog ? ' checked' : '') + '> Redacted log excerpt (opt-in)</label>' : '') +
      '</div></div>' +
      capNotes +
      '<p class="note break">Nothing is sent automatically. You must choose the target explicitly and can edit the message before sending.</p>';

    const footer =
      '<button type="button" class="btn" data-action="close-layer">Cancel</button>' +
      '<button type="button" class="btn primary" data-action="compose-preview"' + (canPreview ? '' : ' disabled') + '>Review message ' + icon('arrow', 14) + '</button>';

    openDrawer('compose', 'Send to Orca', body, footer);
  }

  function buildDraftMessage() {
    const d = state.draft;
    const ev = draftSourceEvent(d);
    const ticket = draftSourceTicket(d);
    if (!ev) return '';
    const task = INSTRUCTIONS[d.action] || '';
    const lines = [
      ticket ? ticket.key + ' · ' + ticket.title : (ev.ticketKey ? ev.ticketKey + ' · ' : '') + displayEventTitle(ev),
      PROVIDER_NAMES[ev.provider] + ' · ' + displayEventTitle(ev) + ' · ' + ev.author,
      '“' + displayEventBody(ev) + '”',
      d.includeMr && ticket && ticket.mr
        ? (ticket.mr.provider === 'github' ? 'GitHub PR #' : 'GitLab !') + ticket.mr.iid + ' · ' + displayStatus(ticket.mr.reviewLabel) + (ticket.mr.sha ? ' (' + ticket.mr.sha.slice(0, 7) + ')' : '') + (safeHref(ticket.mr.url) ? ' · ' + safeHref(ticket.mr.url) : '')
        : '',
      d.includeBuild && ticket && ticket.build
        ? (ticket.build.provider === 'github' ? 'GitHub Actions #' : 'Jenkins #') + ticket.build.number + ' · ' + displayStatus(ticket.build.resultLabel) + (ticket.build.sha ? ' (' + ticket.build.sha.slice(0, 7) + ')' : '') + (safeHref(ticket.build.url) ? ' · ' + safeHref(ticket.build.url) : '')
        : '',
      d.includeLog && ev.logSnippet ? '\n[Redacted log excerpt]\n' + ev.logSnippet : '',
      task ? '\n' + task : ''
    ].filter(Boolean);
    return lines.join('\n');
  }

  function renderPreviewDrawer() {
    const snap = state.snapshot;
    const d = state.draft;
    if (!snap || !d) return;
    const draftMode = d.snapshotMode || snap.mode;
    if (!d.message) d.message = buildDraftMessage();

    const targetSummary = d.mode === 'bot'
      ? (d.botName || 'Bot not selected') + ' → ' + (d.chatMode === 'new' ? (d.chatTitle || 'New chat') : d.chatMode === 'home' ? 'Home Chat (explicit)' : (d.chatTitle || d.chatId || 'Chat not selected'))
      : (d.agentName || d.agentId || 'Agent not selected') + ' → ' + (d.workspaceName || d.workspaceId || 'Workspace not selected');

    const wsIdentity = d.mode === 'agent'
      ? '<div class="hint-box">' +
        '<div><b>Host:</b> ' + esc(d.workspaceHost || 'unknown') + '</div>' +
        '<div><b>Branch:</b> ' + esc(d.workspaceBranch || 'no branch') + '</div>' +
        '<div><b>Path:</b> <span class="mono">' + esc(d.workspacePath || '-') + '</span></div>' +
        '</div>'
      : '';

    const caps = state.destinations ? state.destinations.capabilities : null;
    const senderBlocked = Boolean(
      d.mode === 'bot' && draftMode !== 'demo' && caps && caps.hasSenderIdentity === false
    );
    const newChatBlocked = d.mode === 'bot' && d.chatMode === 'new' && draftMode !== 'demo' && !state.botChatsState.canCreateNew;

    const body =
      '<div class="line">' + icon(d.mode === 'agent' ? 'agent' : 'bot', 18) +
      '<b class="cut">' + esc(targetSummary) + '</b></div>' +
      wsIdentity +
      (senderBlocked
        ? '<div class="hint-box warn">' + esc(senderIdentityWarningText()) + '</div>'
        : '') +
      (newChatBlocked
        ? '<div class="hint-box warn">' + esc(state.botChatsState.newChatReason || 'Creating a new chat is not supported in this runtime. Use an active chat or Copy prompt.') + '</div>'
        : '') +
      '<label class="field group"><span>Subject</span><input id="previewSubject" maxlength="140" value="' + esc(d.subject) + '"' + (state.sending ? ' disabled' : '') + '></label>' +
      '<label class="field group"><span>Message body · editable</span><textarea id="previewMsg" rows="10"' + (state.sending ? ' disabled' : '') + '>' + esc(d.message) + '</textarea></label>' +
      '<p class="note group">' + (draftMode === 'demo' ? 'Demo mode: the send button only saves a local simulation.' : 'Sending uses the official Orca API/CLI without a shell. If the runtime rejects it, Home Chat is not changed.') + '</p>';

    const footer =
      '<button type="button" class="btn" data-action="back-compose"' + (state.sending ? ' disabled' : '') + '>Back</button>' +
      '<button type="button" class="btn" data-action="copy-preview">' + icon('copy', 14) + 'Copy prompt</button>' +
      '<button type="button" class="btn primary" data-action="send-confirm"' + (state.sending ? ' disabled' : '') + '>' +
      icon(state.sending ? 'refresh' : 'send', 14) +
      (state.sending ? 'Sending…' : (draftMode === 'demo' ? 'Simulate send' : 'Send now')) +
      '</button>';

    openDrawer('preview', 'Message preview', body, footer);
  }

  function renderSendResultDrawer(result) {
    state.lastResult = result;
    const hasReceiptId = Boolean(result.messageId || (result.recipients && result.recipients.length));
    const sentConfirmed = result.status === 'sent' && result.targetConfirmed === true;
    const badge =
      result.status === 'sent'
        ? tag(
            sentConfirmed
              ? 'Sent and target confirmed'
              : hasReceiptId
                ? 'Sent (target not confirmed)'
                : 'Sent (no ID proof)',
            sentConfirmed ? 'green' : 'amber'
          )
        : result.status === 'demo_simulated'
          ? tag('Demo simulation', 'amber')
          : result.status === 'unsupported'
            ? tag('Not supported by runtime', 'amber')
            : tag(result.uncertain ? 'Result uncertain' : 'Not sent', 'red');

    const title =
      result.status === 'sent'
        ? 'Sent successfully'
        : result.status === 'demo_simulated'
          ? 'Simulation done'
          : result.uncertain
            ? 'Result uncertain'
            : 'Not sent';

    const receiptLine =
      hasReceiptId || (result.status === 'sent' && result.targetConfirmed === false)
        ? '<div class="hint-box">' +
          (result.messageId ? '<div><b>Receipt messageId:</b> <span class="mono">' + esc(result.messageId) + '</span></div>' : '') +
          (result.recipients && result.recipients.length ? '<div><b>Recipients:</b> ' + esc(result.recipients.join(', ')) + '</div>' : '') +
          (result.status === 'sent' && result.targetConfirmed === false
            ? '<div>' +
              (hasReceiptId
                ? 'The receipt proves delivery, but the target ID or address on it does not match the selected target or is missing.'
                : 'The CLI receipt did not return proof of the target chat ID.') +
              '</div>'
            : '') +
          '</div>'
        : '';

    const body =
      '<div class="line">' + badge + (result.link ? '<b class="cut">' + esc(result.link.targetName) + '</b>' : '') + '</div>' +
      receiptLine +
      (result.reason ? '<div class="hint-box ' + (result.ok ? '' : 'warn') + '">' + esc(result.reason) + '</div>' : '') +
      '<div class="bubble">' + esc(result.copyPrompt) + '</div>';

    const footer =
      '<button type="button" class="btn" data-action="copy-result">' + icon('copy', 14) + 'Copy prompt</button>' +
      (result.ok ? '<button type="button" class="btn" data-action="open-links">Related chat</button>' : '') +
      '<button type="button" class="btn primary" data-action="close-layer">Done</button>';

    openDrawer('result', title, body, footer);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        toast('Prompt copied to clipboard.');
        return;
      }
    } catch {
      // Fallback textarea copy
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('Prompt copied to clipboard.');
    } catch {
      toast('Could not copy automatically. Select the text, then press Ctrl/Cmd+C.');
    } finally {
      document.body.removeChild(ta);
    }
  }

  async function openExternalUrl(url) {
    const safe = safeHref(url);
    if (!safe) {
      toast('External link is not valid or is synthetic demo only.');
      return;
    }
    const orca = getOrca();
    if (orca && orca.shell && typeof orca.shell.openExternal === 'function') {
      try {
        const res = await orca.shell.openExternal(safe);
        if (res && res.opened === false) {
          toast('Link was not opened.');
        }
      } catch (err) {
        toast('Failed to open link: ' + (err.message || err));
      }
      return;
    }
    toast('Opening links is only available in the Orca desktop app.');
  }

  async function handleAction(el) {
    const action = el.getAttribute('data-action');
    if (!action) return;

    if (action === 'close-layer') { closeLayer(); return; }
    if (action === 'jk-insight-retry') {
      retryJenkinsInsight(el.getAttribute('data-event-id') || '');
      return;
    }
    if (action === 'open-jenkins-build') {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
      await openJenkinsBuildDialog(el.getAttribute('data-event-id'));
      return;
    }
    if (action === 'reopen-jenkins-build') {
      await openJenkinsBuildDialog(state.jenkinsBuild.eventId, {
        preserveValues: { ...state.jenkinsBuild.values },
        preserveProdConfirm: state.jenkinsBuild.prodConfirm
      });
      return;
    }
    if (action === 'submit-jenkins-build') {
      await submitJenkinsBuild();
      return;
    }
    if (action === 'retry-load') { await loadInitial(); return; }
    if (action === 'go-back' || action === 'close-detail') { closeDetailPane(); return; }
    if (action === 'scroll-new-comments') { scrollToNewComments(el.getAttribute('data-key')); return; }

    if (action === 'tab') {
      switchTab(el.getAttribute('data-tab'));
      return;
    }

    if (action === 'work-refresh') {
      if (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') {
        void loadWorkView(state.tab, true);
      }
      return;
    }

    if (action === 'board-col') {
      const col = el.getAttribute('data-col');
      if (col) {
        state.workViews.board.activeCol = col;
        renderWorkView();
      }
      return;
    }

    if (action === 'work-check-source') {
      const provider = el.getAttribute('data-provider');
      if (!provider || !PROVIDER_IDS.includes(provider)) return;
      try {
        const res = await req('delivery.pollProvider', { provider });
        if (res && res.snapshot) state.snapshot = res.snapshot;
      } catch {
        // Reload work view regardless so latest error surfaces cleanly
      }
      if (state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog') {
        void loadWorkView(state.tab, true);
      }
      return;
    }

    if (action === 'inbox-status') {
      const st = el.getAttribute('data-status') || 'all';
      state.inboxStatusFilter = state.inboxStatusFilter === st ? 'all' : st;
      renderItems();
      return;
    }

    if (action === 'reset-filter') {
      state.filter = 'All';
      state.query = '';
      render();
      return;
    }

    if (action === 'open-filters') { showFiltersDrawer(); return; }
    if (action === 'set-filter') {
      state.filter = el.getAttribute('data-filter') || 'All';
      closeLayer();
      render();
      return;
    }

    if (action === 'open-settings') {
      state.settingsDraft = state.snapshot ? Object.assign({}, state.snapshot.settings) : null;
      state.settingsError = '';
      state.settingsExpanded = {};
      state.secretFeedback = {};
      state.providerCheckFeedback = {};
      resetGitLabChecks(true);
      resetGitHubChecks(true);
      showSettingsDrawer();
      if (state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.protection !== 'os-keyring') {
        void (async () => {
          try {
            const fresh = await req('delivery.getState');
            if (!fresh || !fresh.secretStatus) return;
            const prevProt = state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.protection;
            state.snapshot = fresh;
            if (state.drawerKind === 'settings' && prevProt !== fresh.secretStatus.protection) {
              showSettingsDrawer();
            }
          } catch {
            // Keep existing snapshot; user can retry Save/Check
          }
        })();
      }
      return;
    }

    if (action === 'open-history') { showHistoryDrawer(); return; }
    if (action === 'open-links') {
      // From the result drawer, the link belongs to the ticket that was just sent to.
      state.linkContext = state.drawerKind === 'result' && state.draft ? contextFromDraft(state.draft) : captureBoundContext();
      showLinksDrawer();
      return;
    }
    if (action === 'open-compose') {
      await startCompose(el.getAttribute('data-bound') === 'links' ? state.linkContext : null);
      return;
    }
    if (action === 'back-compose') { renderComposeDrawer(); return; }

    if (action === 'open-external') {
      await openExternalUrl(el.getAttribute('data-url'));
      return;
    }

    if (action === 'open-notify' || action === 'jump-event') {
      const id = el.getAttribute('data-id');
      if (state.drawerKind) closeLayer();
      state.tab = 'activity';
      state.filter = 'All';
      state.query = '';
      state.selectedEventId = id;
      const ev = state.snapshot && state.snapshot.events.find((e) => e.id === id);
      if (ev && ev.ticketKey) state.selectedTicketKey = ev.ticketKey;
      state.ticketDetail.openedFromEvent = true;
      state.ticketDetail.targetCommentEventId = ev && ev.kind === 'comment' ? id : null;
      state.ticketDetail.scrolledForEventId = null;
      state.detailOpen = true;
      $('toast').textContent = '';
      render();
      if (ev && ev.ticketKey) {
        const prov = trackerOfKey(ev.ticketKey);
        if (isDetailSourceId(prov)) void loadTicketDetail(ev.ticketKey, prov);
        if (state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites && isWritableProviderId(prov)) {
          void loadTicketWriteMeta(ev.ticketKey, prov);
        }
      }
      try {
        const snap = await req('delivery.markRead', { eventId: id });
        if (snap && Array.isArray(snap.events)) {
          state.snapshot = snap;
          if (isFieldFocusedInDetail()) updateCountdown();
          else render();
        }
      } catch {
        // Keep the detail pane open even if markRead fails.
      }
      return;
    }

    if (action === 'choose-event') {
      const curList = $('items');
      if (curList) state.scrollByTab[state.tab] = curList.scrollTop;
      const id = el.getAttribute('data-id');
      state.selectedEventId = id;
      const prevKey = state.selectedTicketKey;
      const ev = state.snapshot && state.snapshot.events.find((e) => e.id === id);
      if (ev && ev.ticketKey) state.selectedTicketKey = ev.ticketKey;
      if (state.selectedTicketKey !== prevKey) {
        if (prevKey) delete state.ticketDetail.pendingNewCommentIdsByKey[prevKey];
        if (state.selectedTicketKey) delete state.ticketDetail.pendingNewCommentIdsByKey[state.selectedTicketKey];
      }
      state.ticketDetail.openedFromEvent = true;
      state.ticketDetail.targetCommentEventId = ev && ev.kind === 'comment' ? id : null;
      state.ticketDetail.scrolledForEventId = null;
      state.detailOpen = true;
      $('toast').textContent = '';
      render();
      if (ev && ev.ticketKey) {
        const prov = trackerOfKey(ev.ticketKey);
        if (isDetailSourceId(prov)) void loadTicketDetail(ev.ticketKey, prov);
        if (state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites && isWritableProviderId(prov)) {
          void loadTicketWriteMeta(ev.ticketKey, prov);
        }
      }
      if (ev && ev.unread) {
        try {
          const snap = await req('delivery.markRead', { eventId: id });
          if (snap && Array.isArray(snap.events)) {
            applyIncomingSnapshot(snap);
          }
        } catch {
          // Keep the detail pane open even if markRead fails.
        }
      }
      return;
    }

    if (action === 'clear-search') {
      state.query = '';
      const inp = $('searchInput');
      if (inp) inp.value = '';
      renderSearchClearButtonState();
      scheduleTicketSearch('');
      if (state.tab === 'activity') renderItems();
      if (inp) inp.focus();
      return;
    }

    if (action === 'retry-search') {
      scheduleTicketSearch(state.query, { immediate: true, force: true });
      return;
    }

    if (action === 'choose-searched-ticket') {
      const key = el.getAttribute('data-key');
      const row = state.ticketSearch.byKey[key] || state.searchedTicketsByKey[key];
      if (row) state.searchedTicketsByKey[key] = row;
      const prevKey = state.selectedTicketKey;
      if (key !== prevKey) {
        if (prevKey) delete state.ticketDetail.pendingNewCommentIdsByKey[prevKey];
        if (key) delete state.ticketDetail.pendingNewCommentIdsByKey[key];
      }
      const curList = $('items');
      if (curList) state.scrollByTab[state.tab] = curList.scrollTop;
      state.selectedTicketKey = key;
      state.selectedEventId = null;
      state.ticketDetail.openedFromEvent = false;
      state.ticketDetail.targetCommentEventId = null;
      state.ticketDetail.scrolledForEventId = null;
      state.detailOpen = true;
      render();
      const prov = (row && row.provider) || el.getAttribute('data-provider') || trackerOfKey(key);
      if (isDetailSourceId(prov)) {
        void loadTicketDetail(key, prov);
      }
      if (state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites && isWritableProviderId(prov)) {
        void loadTicketWriteMeta(key, prov);
      }
      return;
    }

    if (action === 'choose-ticket') {
      const key = el.getAttribute('data-key');
      const prevKey = state.selectedTicketKey;
      if (key !== prevKey) {
        if (prevKey) delete state.ticketDetail.pendingNewCommentIdsByKey[prevKey];
        if (key) delete state.ticketDetail.pendingNewCommentIdsByKey[key];
      }
      const curList = $('items');
      if (curList) state.scrollByTab[state.tab] = curList.scrollTop;
      saveWorkViewScroll();
      state.selectedTicketKey = key;
      const ev = state.snapshot && state.snapshot.events.find((e) => e.ticketKey === key);
      if (ev) state.selectedEventId = ev.id;
      state.ticketDetail.openedFromEvent = false;
      state.ticketDetail.targetCommentEventId = null;
      state.ticketDetail.scrolledForEventId = null;
      state.detailOpen = true;
      render();
      const tObj = currentTicket();
      const prov = (tObj && tObj.provider) || trackerOfKey(key);
      if (isDetailSourceId(prov)) {
        void loadTicketDetail(key, prov);
      }
      if (state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites && isWritableProviderId(prov)) {
        void loadTicketWriteMeta(key, prov);
      }
      return;
    }

    if (action === 'toggle-edit-ticket') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      const nextOpen = !state.ticketDetail.editOpenByKey[key];
      state.ticketDetail.editOpenByKey[key] = nextOpen;
      rerenderDetailPreservingTyping(key);
      if (nextOpen && !state.ticketWrite.metaByKey[key] && isWritableProviderId(prov)) {
        void loadTicketWriteMeta(key, prov);
      }
      return;
    }

    if (action === 'cancel-edit-ticket') {
      const key = el.getAttribute('data-key');
      state.ticketDetail.editOpenByKey[key] = false;
      // Keep unsaved draft intact; show Draft badge on row/card/button.
      render();
      return;
    }

    if (action === 'retry-ticket-detail') {
      await loadTicketDetail(el.getAttribute('data-key'), el.getAttribute('data-provider'), { force: true });
      return;
    }

    if (action === 'retry-write-meta') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      delete state.ticketWrite.metaByKey[key];
      await loadTicketWriteMeta(key, prov);
      return;
    }

    if (action === 'open-quick-status') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      state.ticketWrite.quickMenuKey = state.ticketWrite.quickMenuKey === key ? null : key;
      render();
      if (state.ticketWrite.quickMenuKey === key && !state.ticketWrite.metaByKey[key]) {
        await loadTicketWriteMeta(key, prov);
      }
      return;
    }

    if (action === 'close-quick-status') {
      state.ticketWrite.quickMenuKey = null;
      render();
      return;
    }

    if (action === 'cancel-status-done') {
      delete state.ticketWrite.confirmDoneByKey[el.getAttribute('data-key')];
      render();
      return;
    }

    if (action === 'apply-quick-status' || action === 'submit-write-status' || action === 'confirm-status-done') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      const tw = state.ticketWrite;
      if (tw.busyByKey[key]) return;
      const meta = tw.metaByKey[key];
      if (!meta || !meta.ok || !meta.binding) return;
      const draft = ensureWriteDraft(key, meta);
      const statusId = action === 'submit-write-status' ? draft.statusId : el.getAttribute('data-status-id');
      if (!statusId) {
        tw.feedbackByKey[key] = { ok: false, message: 'Choose a status first.' };
        refreshAfterTicketWrite(key);
        return;
      }
      const opt = (meta.statusOptions || []).find((o) => o.id === statusId);
      const confirmed = action === 'confirm-status-done';
      if (opt && opt.confirmFinal && !confirmed) {
        tw.confirmDoneByKey[key] = statusId;
        refreshAfterTicketWrite(key);
        return;
      }
      delete tw.confirmDoneByKey[key];
      tw.busyByKey[key] = true;
      refreshAfterTicketWrite(key);
      try {
        const res = await req('delivery.updateTicketStatus', {
          provider: prov,
          ticketKey: key,
          binding: meta.binding,
          statusId,
          ...(confirmed ? { confirmFinal: true } : {})
        });
        tw.feedbackByKey[key] = { ok: Boolean(res.ok), message: res.message };
        if (res.ticket) {
          meta.ticket = res.ticket;
          if (res.statusOptions) meta.statusOptions = res.statusOptions;
          draft.expected = {
            title: res.ticket.title,
            description: res.ticket.description,
            estimate: res.ticket.estimate !== null && res.ticket.estimate !== undefined ? res.ticket.estimate : null,
            assigneeId: res.ticket.assigneeId || null
          };
          draft.statusId = '';
          tw.quickMenuKey = null;
          state.snapshot = await req('delivery.getState');
          if (state.detailOpen && state.selectedTicketKey === key) {
            void loadTicketDetail(key, prov, { force: true });
          }
        }
      } catch (err) {
        tw.feedbackByKey[key] = { ok: false, message: safeErrText(err) };
      } finally {
        tw.busyByKey[key] = false;
      }
      refreshAfterTicketWrite(key);
      return;
    }

    if (action === 'submit-write-comment') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      const tw = state.ticketWrite;
      if (tw.busyByKey[key]) return;
      const meta = tw.metaByKey[key];
      if (!meta || !meta.ok || !meta.binding) return;
      const draft = ensureWriteDraft(key, meta);
      const body = String(draft.comment || '').trim();
      if (!body) {
        tw.feedbackByKey[key] = { ok: false, message: 'Write a comment before sending.' };
        refreshAfterTicketWrite(key);
        return;
      }
      tw.busyByKey[key] = true;
      refreshAfterTicketWrite(key);
      try {
        const res = await req('delivery.addTicketComment', { provider: prov, ticketKey: key, binding: meta.binding, body });
        tw.feedbackByKey[key] = { ok: Boolean(res.ok), message: res.message };
        if (res.ok) draft.comment = '';
        if (res.ticket) {
          meta.ticket = res.ticket;
          state.snapshot = await req('delivery.getState');
        }
        if (res.ok) {
          void loadTicketDetail(key, prov, { force: true, ownCommentBody: body, ownWrittenEventIds: res.writtenEventIds });
        }
      } catch (err) {
        tw.feedbackByKey[key] = { ok: false, message: safeErrText(err) };
      } finally {
        tw.busyByKey[key] = false;
      }
      refreshAfterTicketWrite(key);
      return;
    }

    if (action === 'resolve-conflict-server') {
      const key = el.getAttribute('data-key');
      const tw = state.ticketWrite;
      const c = tw.conflictByKey[key];
      const meta = tw.metaByKey[key];
      if (c && c.ticket && meta) {
        meta.ticket = c.ticket;
        tw.draftByKey[key] = {
          comment: (tw.draftByKey[key] && tw.draftByKey[key].comment) || '',
          statusId: '',
          title: c.ticket.title,
          description: c.ticket.description,
          estimate: c.ticket.estimate !== null && c.ticket.estimate !== undefined ? String(c.ticket.estimate) : '',
          assigneeId: c.ticket.assigneeId || '',
          expected: {
            title: c.ticket.title,
            description: c.ticket.description,
            estimate: c.ticket.estimate !== null && c.ticket.estimate !== undefined ? c.ticket.estimate : null,
            assigneeId: c.ticket.assigneeId || null
          }
        };
      }
      delete tw.conflictByKey[key];
      tw.feedbackByKey[key] = { ok: true, message: 'Loaded latest server values.' };
      render();
      return;
    }

    if (action === 'submit-write-edit' || action === 'resolve-conflict-mine') {
      const key = el.getAttribute('data-key');
      const prov = el.getAttribute('data-provider');
      const tw = state.ticketWrite;
      if (tw.busyByKey[key]) return;
      const meta = tw.metaByKey[key];
      if (!meta || !meta.ok || !meta.binding || !meta.ticket) return;
      const draft = ensureWriteDraft(key, meta);
      const changes = {
        title: draft.title,
        ...(meta.ticket.descriptionEditable ? { description: draft.description } : {}),
        ...(meta.ticket.estimateSupported ? { estimate: draft.estimate === '' ? null : draft.estimate } : {}),
        ...(meta.ticket.assigneeSupported ? { assigneeId: draft.assigneeId || null } : {})
      };
      tw.busyByKey[key] = true;
      refreshAfterTicketWrite(key);
      try {
        const res = await req('delivery.editTicket', {
          provider: prov,
          ticketKey: key,
          binding: meta.binding,
          expected: draft.expected || {},
          changes,
          ...(action === 'resolve-conflict-mine' ? { forceOverwrite: true } : {})
        });
        tw.feedbackByKey[key] = { ok: Boolean(res.ok), message: res.message };
        if (res.code === 'conflict' && res.conflicts) {
          tw.conflictByKey[key] = { conflicts: res.conflicts, ticket: res.ticket };
        } else {
          delete tw.conflictByKey[key];
        }
        if (res.ticket) {
          meta.ticket = res.ticket;
          const saved = new Set(res.savedFields || []);
          const failed = new Set((res.failedFields || []).map((f) => f.field));
          if (saved.has('title') || (!failed.has('title') && res.ok)) draft.title = res.ticket.title;
          if (saved.has('description') || (!failed.has('description') && res.ok)) draft.description = res.ticket.description;
          if (saved.has('estimate') || (!failed.has('estimate') && res.ok)) draft.estimate = res.ticket.estimate !== null && res.ticket.estimate !== undefined ? String(res.ticket.estimate) : '';
          if (saved.has('assigneeId') || (!failed.has('assigneeId') && res.ok)) draft.assigneeId = res.ticket.assigneeId || '';
          if (res.ok || saved.size > 0) {
            draft.expected = {
              title: res.ticket.title,
              description: res.ticket.description,
              estimate: res.ticket.estimate !== null && res.ticket.estimate !== undefined ? res.ticket.estimate : null,
              assigneeId: res.ticket.assigneeId || null
            };
          }
          state.snapshot = await req('delivery.getState');
          if (res.ok || saved.size > 0) {
            if (saved.has('assigneeId')) {
              state.ticketDetail.assigneeOverrideByKey[key] = { assignee: res.ticket.assigneeId ? (res.ticket.assigneeName || undefined) : null };
            }
            void loadTicketDetail(key, prov, { force: true });
          }
        }
      } catch (err) {
        tw.feedbackByKey[key] = { ok: false, message: safeErrText(err) };
      } finally {
        tw.busyByKey[key] = false;
      }
      refreshAfterTicketWrite(key);
      return;
    }

    if (action === 'mark-all') {
      state.snapshot = await req('delivery.markAllRead');
      render();
      toast('All activity marked as read.');
      return;
    }

    if (action === 'toggle-follow') {
      const key = el.getAttribute('data-key');
      state.snapshot = await req('delivery.toggleFollow', { ticketKey: key });
      const t = state.snapshot.tickets.find((x) => x.key === key);
      render();
      toast(t && t.follow ? 'Following ' + key : 'Stopped following ' + key);
      return;
    }

    if (action === 'toggle-section') {
      const sectionId = el.getAttribute('data-section');
      if (!sectionId || !SETTINGS_SECTION_IDS.includes(sectionId)) return;
      setSectionExpanded(sectionId, !state.settingsExpanded[sectionId]);
      return;
    }

    if (action === 'settings-expand-all') {
      for (const id of SETTINGS_SECTION_IDS) setSectionExpanded(id, true);
      return;
    }

    if (action === 'settings-collapse-all') {
      for (const id of SETTINGS_SECTION_IDS) setSectionExpanded(id, false);
      return;
    }

    if (action === 'check-provider') {
      const provider = el.getAttribute('data-provider');
      if (!provider || !PROVIDER_IDS.includes(provider)) return;
      if (state.checkingProviders[provider]) return;
      const pName = PROVIDER_NAMES[provider] || provider;
      if (state.snapshot && hasUnsavedProviderChanges(provider, state.settingsDraft, state.snapshot.settings)) {
        state.providerCheckFeedback[provider] = {
          ok: false,
          message: 'Unsaved changes for ' + pName + '. Click Save settings before checking.'
        };
        updateProviderCheckSlot(provider);
        scrollSectionErrorIntoView(provider, '[data-provider-check-feedback="' + provider + '"]');
        return;
      }
      state.checkingProviders[provider] = true;
      delete state.providerCheckFeedback[provider];
      updateProviderHeadActions(provider);
      updateProviderCheckSlot(provider);
      let protChanged = false;
      try {
        const res = await req('delivery.pollProvider', { provider });
        if (res && res.snapshot) {
          const prevProt = state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.protection;
          const nextProt = res.snapshot.secretStatus && res.snapshot.secretStatus.protection;
          protChanged = Boolean(nextProt && prevProt !== nextProt);
          state.snapshot = res.snapshot;
          render();
        }
        state.providerCheckFeedback[provider] = {
          ok: Boolean(res && res.ok),
          message: (res && res.message) || (res && res.ok ? 'Checked ' + pName + '.' : 'Check failed.')
        };
      } catch (err) {
        state.providerCheckFeedback[provider] = {
          ok: false,
          message: 'Failed to check ' + pName + ': ' + safeErrText(err)
        };
      } finally {
        delete state.checkingProviders[provider];
      }
      const checkFailed = Boolean(state.providerCheckFeedback[provider] && !state.providerCheckFeedback[provider].ok);
      if (protChanged && state.drawerKind === 'settings') {
        if (checkFailed) state.settingsExpanded[provider] = true;
        showSettingsDrawer();
        if (checkFailed) scrollSectionErrorIntoView(provider, '[data-provider-check-feedback="' + provider + '"]');
      } else {
        updateProviderHeadActions(provider);
        updateProviderCheckSlot(provider);
        updateProviderStatusSlot(provider);
        if (checkFailed) scrollSectionErrorIntoView(provider, '[data-provider-check-feedback="' + provider + '"]');
      }
      return;
    }

    if (action === 'poll-now') {
      if (state.snapshot) state.snapshot.polling = true;
      render();
      try {
        state.snapshot = await req('delivery.pollNow');
        render();
        if (state.drawerKind === 'settings') showSettingsDrawer();
        toast('Check complete.');
      } catch (err) {
        if (state.snapshot) state.snapshot.polling = false;
        render();
        toast('Failed to check: ' + (err.message || err));
      }
      return;
    }

    if (action === 'toggle-pause') {
      state.snapshot = await req('delivery.setPaused', { paused: !state.snapshot.paused });
      render();
      if (state.drawerKind === 'settings') showSettingsDrawer();
      toast(state.snapshot.paused ? 'Polling paused.' : 'Polling resumed.');
      return;
    }

    if (action === 'pick-interval') {
      const v = Number(el.getAttribute('data-interval'));
      if (state.settingsDraft) state.settingsDraft.pollIntervalSec = v;
      state.snapshot = await req('delivery.setInterval', { intervalSec: v });
      render();
      showSettingsDrawer();
      return;
    }

    if (action === 'enable-demo') {
      const res = await req('delivery.updateSettings', { demoMode: true });
      state.snapshot = res.snapshot;
      state.selectedEventId = null;
      state.selectedTicketKey = null;
      state.detailOpen = false;
      render();
      toast('Synthetic demo mode is on.');
      return;
    }

    if (action === 'save-settings') {
      if (!state.settingsDraft) return;
      let res;
      try {
        res = await req('delivery.updateSettings', state.settingsDraft);
      } catch (err) {
        state.settingsError = 'Failed to save settings: ' + safeErrText(err);
        const errs = state.snapshot ? detectErrorSections(state.settingsError, state.settingsDraft, state.snapshot.settings) : [];
        for (const sId of errs) setSectionExpanded(sId, true);
        updateSettingsBanner();
        if (errs.length > 0) scrollSectionErrorIntoView(errs[0]);
        toast(state.settingsError, 6000);
        return;
      }
      if (!res || !res.ok) {
        if (res && res.snapshot) state.snapshot = res.snapshot;
        state.settingsError = (res && res.message) || 'Settings are not valid.';
        const errs = state.snapshot ? detectErrorSections(state.settingsError, state.settingsDraft, state.snapshot.settings) : [];
        for (const sId of errs) setSectionExpanded(sId, true);
        updateSettingsBanner();
        if (errs.length > 0) scrollSectionErrorIntoView(errs[0]);
        toast(state.settingsError, 6000);
        return;
      }
      state.settingsError = '';
      state.secretFeedback = {};
      const prevMode = state.snapshot && state.snapshot.mode;
      const nextMode = res.snapshot && res.snapshot.mode;
      if (prevMode && nextMode && prevMode !== nextMode) {
        state.selectedEventId = null;
        state.selectedTicketKey = null;
        state.detailOpen = false;
      }
      closeLayer();
      if (res.snapshot) {
        applyIncomingSnapshot(res.snapshot);
      } else {
        render();
        ensureOpenTicketLoaded();
      }
      toast(res.message || 'Settings saved.', /HTTPS/i.test(res.message || '') ? 6000 : 3000);
      return;
    }

    if (action === 'save-secret') {
      const provider = el.getAttribute('data-provider');
      const token = (state.secretInputs[provider] || '').trim();
      if (!token) {
        state.secretFeedback[provider] = { ok: false, kind: 'error', message: 'Enter a token first.' };
        updateProviderStatusSlot(provider);
        scrollSectionErrorIntoView(provider, '[data-provider-status-slot="' + provider + '"] .provider-err');
        toast('Enter a token first.');
        return;
      }
      const urlKeyByProvider = { kerjan: 'kerjanUrl', gitlab: 'gitlabUrl', jenkins: 'jenkinsUrl', jira: 'jiraUrl' };
      const urlKey = urlKeyByProvider[provider];
      const payload = { provider, token };
      if (urlKey && state.settingsDraft && typeof state.settingsDraft[urlKey] === 'string' && state.settingsDraft[urlKey].trim()) {
        payload.targetUrl = state.settingsDraft[urlKey].trim();
        if (provider !== 'jira') {
          payload.allowLocalHttp = Boolean(state.settingsDraft.allowLocalHttp);
          payload.allowPrivateHttp = Boolean(state.settingsDraft.allowPrivateHttp);
        }
      }
      let res;
      try {
        res = await req('delivery.saveSecret', payload);
      } catch (err) {
        const errMsg = 'Failed to save the token: ' + safeErrText(err);
        state.secretFeedback[provider] = { ok: false, kind: 'error', message: errMsg };
        state.settingsError = errMsg;
        updateProviderStatusSlot(provider);
        updateSettingsBanner();
        scrollSectionErrorIntoView(provider, '[data-provider-status-slot="' + provider + '"] .provider-err');
        toast(errMsg, 6000);
        return;
      }
      if (res && res.ok) {
        state.secretInputs[provider] = '';
        if (res.secretStatus && state.snapshot) {
          state.snapshot.secretStatus = res.secretStatus;
        } else if (state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.configured) {
          state.snapshot.secretStatus.configured[provider] = true;
        }
        const dirty = state.snapshot && hasUnsavedProviderChanges(provider, state.settingsDraft, state.snapshot.settings);
        state.secretFeedback[provider] = {
          ok: true,
          kind: 'saved',
          message: dirty
            ? 'Token saved. Click Save settings to apply your changes.'
            : ((res && res.message) || 'Token saved.')
        };
        if (provider === 'gitlab') resetGitLabChecks(true);
        if (provider === 'github') resetGitHubChecks(true);
        invalidateProviderDetail(provider, true);
        toast(state.secretFeedback[provider].message, dirty ? 6000 : 3000);
        showSettingsDrawer();
      } else {
        const prevProt = state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.protection;
        const nextProt = res && res.secretStatus && res.secretStatus.protection;
        const protChanged = Boolean(nextProt && prevProt !== nextProt);
        if (res && res.secretStatus && state.snapshot) state.snapshot.secretStatus = res.secretStatus;
        const errMsg = (res && res.message) || 'Failed to save the token.';
        state.secretFeedback[provider] = { ok: false, kind: 'error', message: errMsg };
        if (protChanged && state.drawerKind === 'settings') {
          state.settingsExpanded[provider] = true;
          showSettingsDrawer();
        } else {
          updateProviderStatusSlot(provider);
        }
        scrollSectionErrorIntoView(provider, '[data-provider-status-slot="' + provider + '"] .provider-err');
        toast(errMsg, 6000);
      }
      return;
    }

    if (action === 'delete-secret') {
      const provider = el.getAttribute('data-provider');
      let res;
      try {
        res = await req('delivery.deleteSecret', { provider });
      } catch (err) {
        const errMsg = 'Failed to remove the token: ' + safeErrText(err);
        state.secretFeedback[provider] = { ok: false, kind: 'error', message: errMsg };
        state.settingsError = errMsg;
        updateProviderStatusSlot(provider);
        updateSettingsBanner();
        scrollSectionErrorIntoView(provider, '[data-provider-status-slot="' + provider + '"] .provider-err');
        toast(errMsg, 6000);
        return;
      }
      if (res && res.secretStatus && state.snapshot) {
        state.snapshot.secretStatus = res.secretStatus;
      } else if (res && res.ok && state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.configured) {
        state.snapshot.secretStatus.configured[provider] = false;
      }
      state.secretFeedback[provider] = {
        ok: Boolean(res && res.ok),
        kind: res && res.ok ? 'removed' : 'error',
        message: (res && res.message) || (res && res.ok ? 'Token removed.' : 'Failed to remove the token.')
      };
      if (provider === 'gitlab') resetGitLabChecks(true);
      if (provider === 'github') resetGitHubChecks(true);
      if (res && res.ok) invalidateProviderDetail(provider, false);
      toast(state.secretFeedback[provider].message);
      if (!res || !res.ok) state.settingsExpanded[provider] = true;
      showSettingsDrawer();
      if (!res || !res.ok) scrollSectionErrorIntoView(provider, '[data-provider-status-slot="' + provider + '"] .provider-err');
      return;
    }

    if (action === 'github-test') {
      const myReqId = ++state.githubTestReqId;
      state.githubTest = { loading: true, ok: null, message: '' };
      showSettingsDrawer();
      try {
        const res = await req('delivery.testGitHub');
        if (myReqId !== state.githubTestReqId || state.drawerKind !== 'settings') return;
        state.githubTest = { loading: false, ok: Boolean(res && res.ok), message: (res && res.message) || 'Check complete.' };
      } catch (err) {
        if (myReqId !== state.githubTestReqId || state.drawerKind !== 'settings') return;
        state.githubTest = { loading: false, ok: false, message: 'Failed to test GitHub connection: ' + ((err && err.message) || err) };
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'github-discover') {
      if (!state.settingsDraft) return;
      const myReqId = ++state.githubDiscoverReqId;
      state.githubDiscovery = { loading: true, ok: null, message: '', repos: [], selected: {}, truncated: false, source: '' };
      showSettingsDrawer();
      try {
        const res = await req('delivery.discoverGitHubRepos', { githubRepos: state.settingsDraft.githubRepos });
        if (myReqId !== state.githubDiscoverReqId || state.drawerKind !== 'settings') return;
        const repos = res && Array.isArray(res.repos) ? res.repos : [];
        const existingSet = new Set(
          String(state.settingsDraft.githubRepos || '')
            .split(/[\n,;]+/)
            .map((s) => s.trim().replace(/^\/+|\/+$/g, '').toLowerCase())
            .filter(Boolean)
        );
        const selected = {};
        for (const r of repos) {
          if (existingSet.has(String(r.fullName || '').toLowerCase())) {
            selected[r.fullName] = true;
          }
        }
        state.githubDiscovery = {
          loading: false,
          ok: Boolean(res && res.ok),
          message: (res && res.message) || '',
          repos,
          selected,
          truncated: Boolean(res && res.truncated),
          source: (res && res.source) || ''
        };
      } catch (err) {
        if (myReqId !== state.githubDiscoverReqId || state.drawerKind !== 'settings') return;
        state.githubDiscovery = {
          loading: false,
          ok: false,
          message: 'Failed to discover GitHub repositories: ' + ((err && err.message) || err),
          repos: [],
          selected: {},
          truncated: false,
          source: ''
        };
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'github-select-all') {
      for (const r of state.githubDiscovery.repos) {
        state.githubDiscovery.selected[r.fullName] = true;
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'github-clear-all') {
      state.githubDiscovery.selected = {};
      showSettingsDrawer();
      return;
    }

    if (action === 'github-apply-repos') {
      if (!state.settingsDraft) return;
      const chosen = state.githubDiscovery.repos
        .map((r) => r.fullName)
        .filter((full) => Boolean(state.githubDiscovery.selected[full]));
      if (chosen.length === 0) {
        state.githubDiscovery.applyOk = false;
        state.githubDiscovery.applyMessage = 'No repositories selected. Previous scope was kept so polling does not switch to all accessible repositories. Clear the scope field directly if you want automatic discovery.';
        updateGitHubDiscoverySlot();
        toast(state.githubDiscovery.applyMessage, 5000);
        return;
      }
      state.settingsDraft.githubRepos = chosen.join(', ');
      const scopeInput = document.querySelector('[data-setting="githubRepos"]');
      if (scopeInput) scopeInput.value = state.settingsDraft.githubRepos;
      state.githubDiscovery.applyOk = true;
      state.githubDiscovery.applyMessage = 'Applied ' + chosen.length + ' repository(ies). Click Save settings to keep them.';
      updateGitHubDiscoverySlot();
      updateProviderStatusSlot('github');
      updateSectionDirty('github');
      toast(state.githubDiscovery.applyMessage, 4000);
      return;
    }

    if (action === 'gitlab-test') {
      if (!state.settingsDraft) return;
      const myReqId = ++state.gitlabTestReqId;
      state.gitlabTest = { loading: true, ok: null, message: '' };
      showSettingsDrawer();
      try {
        const res = await req('delivery.testGitLab', {
          gitlabUrl: state.settingsDraft.gitlabUrl,
          allowLocalHttp: state.settingsDraft.allowLocalHttp,
          allowPrivateHttp: state.settingsDraft.allowPrivateHttp
        });
        if (myReqId !== state.gitlabTestReqId || state.drawerKind !== 'settings') return;
        state.gitlabTest = { loading: false, ok: Boolean(res && res.ok), message: (res && res.message) || 'Check complete.' };
      } catch (err) {
        if (myReqId !== state.gitlabTestReqId || state.drawerKind !== 'settings') return;
        state.gitlabTest = { loading: false, ok: false, message: 'Failed to test GitLab connection: ' + ((err && err.message) || err) };
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'gitlab-discover') {
      if (!state.settingsDraft) return;
      const myReqId = ++state.gitlabDiscoverReqId;
      state.gitlabDiscovery = { loading: true, ok: null, message: '', projects: [], selected: {}, truncated: false, source: '' };
      showSettingsDrawer();
      try {
        const res = await req('delivery.discoverGitLabProjects', {
          gitlabUrl: state.settingsDraft.gitlabUrl,
          gitlabProjects: state.settingsDraft.gitlabProjects,
          allowLocalHttp: state.settingsDraft.allowLocalHttp,
          allowPrivateHttp: state.settingsDraft.allowPrivateHttp
        });
        if (myReqId !== state.gitlabDiscoverReqId || state.drawerKind !== 'settings') return;
        const projects = res && Array.isArray(res.projects) ? res.projects : [];
        const existingSet = new Set(
          String(state.settingsDraft.gitlabProjects || '')
            .split(/[\n,;]+/)
            .map((s) => s.trim().replace(/^\/+|\/+$/g, '').toLowerCase())
            .filter(Boolean)
        );
        const selected = {};
        for (const p of projects) {
          if (existingSet.has(String(p.pathWithNamespace || '').toLowerCase()) || existingSet.has(String(p.id))) {
            selected[p.pathWithNamespace] = true;
          }
        }
        state.gitlabDiscovery = {
          loading: false,
          ok: Boolean(res && res.ok),
          message: (res && res.message) || '',
          projects,
          selected,
          truncated: Boolean(res && res.truncated),
          source: (res && res.source) || ''
        };
      } catch (err) {
        if (myReqId !== state.gitlabDiscoverReqId || state.drawerKind !== 'settings') return;
        state.gitlabDiscovery = {
          loading: false,
          ok: false,
          message: 'Failed to discover GitLab projects: ' + ((err && err.message) || err),
          projects: [],
          selected: {},
          truncated: false,
          source: ''
        };
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'gitlab-select-all') {
      for (const p of state.gitlabDiscovery.projects) {
        state.gitlabDiscovery.selected[p.pathWithNamespace] = true;
      }
      showSettingsDrawer();
      return;
    }

    if (action === 'gitlab-clear-all') {
      state.gitlabDiscovery.selected = {};
      showSettingsDrawer();
      return;
    }

    if (action === 'gitlab-apply-projects') {
      if (!state.settingsDraft) return;
      const chosen = state.gitlabDiscovery.projects
        .map((p) => p.pathWithNamespace)
        .filter((path) => Boolean(state.gitlabDiscovery.selected[path]));
      if (chosen.length === 0) {
        // Avoid accidentally switching scope to blank (all membership projects) on deselect.
        state.gitlabDiscovery.applyOk = false;
        state.gitlabDiscovery.applyMessage = 'No projects selected. Previous scope was kept so polling does not switch to all membership projects. Clear the scope field directly if you want all membership projects.';
        updateGitLabDiscoverySlot();
        toast(state.gitlabDiscovery.applyMessage, 5000);
        return;
      }
      state.settingsDraft.gitlabProjects = chosen.join(', ');
      const scopeInput = document.querySelector('[data-setting="gitlabProjects"]');
      if (scopeInput) scopeInput.value = state.settingsDraft.gitlabProjects;
      state.gitlabDiscovery.applyOk = true;
      state.gitlabDiscovery.applyMessage = 'Applied ' + chosen.length + ' project(s). Click Save settings to keep them.';
      updateGitLabDiscoverySlot();
      updateProviderStatusSlot('gitlab');
      updateSectionDirty('gitlab');
      toast(state.gitlabDiscovery.applyMessage, 4000);
      return;
    }

    if (action === 'remove-link') {
      const key = el.getAttribute('data-key');
      const linkId = el.getAttribute('data-link-id');
      state.snapshot = await req('delivery.removeLink', { ticketKey: key, linkId });
      render();
      showLinksDrawer();
      toast('Link removed.');
      return;
    }

    if (action === 'compose-mode') {
      if (!state.draft) return;
      const mode = el.getAttribute('data-mode') === 'agent' ? 'agent' : 'bot';
      state.draft.mode = mode;
      renderComposeDrawer();
      return;
    }

    if (action === 'compose-preview') {
      if (!state.draft) return;
      state.draft.message = buildDraftMessage();
      state.draft.sendRequestId = makeRequestId();
      renderPreviewDrawer();
      return;
    }

    if (action === 'copy-preview') {
      if (!state.draft) return;
      const msg = ($('previewMsg') && $('previewMsg').value) || state.draft.message;
      const subj = ($('previewSubject') && $('previewSubject').value) || state.draft.subject;
      await copyText(subj ? subj + '\n\n' + msg : msg);
      return;
    }

    if (action === 'copy-result') {
      if (state.lastResult && state.lastResult.copyPrompt) {
        await copyText(state.lastResult.copyPrompt);
      }
      return;
    }

    if (action === 'send-confirm') {
      // M4: Strictly guard against double-clicks / duplicate concurrent sends!
      if (state.sending || !state.draft || !state.snapshot) return;
      const d = state.draft;
      const ev = draftSourceEvent(d);
      const ticket = draftSourceTicket(d);
      const msg = (($('previewMsg') && $('previewMsg').value) || d.message).trim();
      const subject = (($('previewSubject') && $('previewSubject').value) || d.subject).trim();
      if (!msg) {
        toast('Enter a message first.');
        return;
      }
      d.message = msg;
      d.subject = subject;
      state.sending = true;
      renderPreviewDrawer();

      const payload = {
        mode: d.mode,
        ticketKey: d.ticketKey || (ticket ? ticket.key : (ev && ev.ticketKey ? ev.ticketKey : NO_TICKET_KEY)),
        eventId: d.eventId || (ev ? ev.id : ''),
        targetId: d.mode === 'bot' ? (d.botId || d.botName) : d.agentId,
        targetName: d.mode === 'bot' ? d.botName : (d.agentName || d.agentId),
        chatMode: d.mode === 'bot' ? d.chatMode : undefined,
        confirmHome: d.mode === 'bot' ? Boolean(d.confirmHome) : undefined,
        chatId: d.mode === 'bot' && d.chatMode === 'existing' ? d.chatId : undefined,
        chatTitle: d.mode === 'bot' ? d.chatTitle : undefined,
        workspaceId: d.mode === 'agent' ? d.workspaceId : undefined,
        workspaceName: d.mode === 'agent' ? d.workspaceName : undefined,
        workspaceHost: d.mode === 'agent' ? d.workspaceHost : undefined,
        workspacePath: d.mode === 'agent' ? d.workspacePath : undefined,
        workspaceBranch: d.mode === 'agent' ? d.workspaceBranch : undefined,
        subject: subject || 'Delivery Desk update',
        message: msg,
        demoMode: (d.snapshotMode || state.snapshot.mode) === 'demo',
        requestId: d.sendRequestId
      };

      const copyPrompt = (subject ? subject + '\n\n' : '') + msg;
      let result;
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let deadlineHit = false;
      const deadlineTimer = setTimeout(function () {
        deadlineHit = true;
        if (controller) controller.abort();
      }, SEND_REQUEST_TIMEOUT_MS);
      try {
        // M4: honor deadline/abort, pass timeout to Orca host; never auto-retry.
        result = await req('delivery.sendToOrca', payload, {
          signal: controller ? controller.signal : undefined,
          timeoutMs: SEND_REQUEST_TIMEOUT_MS
        });
      } catch (err) {
        const timedOut = deadlineHit || (err && (err.code === 'timeout' || err.name === 'TimeoutError')) ||
          /timeout|batas waktu|deadline/i.test(String((err && err.message) || err || ''));
        // M4: Treat timeout/thrown error as uncertain — NO auto-retry!
        result = {
          ok: false,
          status: 'failed',
          uncertain: true,
          reason: timedOut
            ? 'Sending timed out. The result is uncertain: check the target before trying again. There is no automatic resend.'
            : 'Sending failed or was cancelled (' + ((err && err.message) || err) + '). The result is uncertain: check the target before trying again. There is no automatic resend.',
          copyPrompt
        };
      } finally {
        clearTimeout(deadlineTimer);
        state.sending = false;
      }

      try {
        state.snapshot = await req('delivery.getState');
        render();
      } catch {
        // Keep prior snapshot if refresh fails
      }
      renderSendResultDrawer(result);
    }
  }

  function bindEvents() {
    const app = $('app');

    app.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (target) {
        if (target.disabled) return;
        void handleAction(target).catch((err) => {
          const msg = safeErrText(err);
          if (state.drawerKind === 'settings') {
            state.settingsError = msg;
            updateSettingsBanner();
          }
          toast(msg, 6000);
        });
        return;
      }
      if (e.target === $('layer')) {
        closeLayer();
      }
    });

    document.addEventListener('scroll', (e) => {
      const t = e.target;
      if (t && t.classList && t.classList.contains('detailbody') && state.detailOpen && state.selectedTicketKey) {
        pruneVisibleNewComments(state.selectedTicketKey);
      }
    }, true);

    app.addEventListener('input', (e) => {
      const el = e.target;
      if (el.id === 'searchInput') {
        const wasEmpty = !state.query.trim();
        const isWorkTab = state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog';
        if (wasEmpty && el.value.trim() && isWorkTab) {
          saveWorkViewScroll();
        }
        state.query = el.value;
        renderSearchClearButtonState();
        if (state.tab === 'activity') {
          renderItems();
        } else {
          if (state.tab === 'inbox') renderItems();
          scheduleTicketSearch(el.value);
        }
        return;
      }
      if (el.getAttribute && el.getAttribute('data-jk-confirm-prod')) {
        state.jenkinsBuild.prodConfirm = el.value;
        updateJenkinsBuildFooterState();
        return;
      }
      const jkParam = el.getAttribute && el.getAttribute('data-jk-param');
      if (jkParam && el.type !== 'checkbox') {
        state.jenkinsBuild.values[jkParam] = el.value;
        return;
      }
      const settingKey = el.getAttribute && el.getAttribute('data-setting');
      if (settingKey && state.settingsDraft && el.type !== 'checkbox') {
        state.settingsDraft[settingKey] = el.value;
        if (settingKey === 'jenkinsBuildFolders' || settingKey === 'jenkinsUsername') {
          const hintSlot = document.querySelector('[data-jk-username-hint="true"]');
          if (hintSlot) {
            hintSlot.innerHTML = String(state.settingsDraft.jenkinsBuildFolders || '').trim() && !String(state.settingsDraft.jenkinsUsername || '').trim()
              ? '<div class="hint-box warn" role="note">Starting Jenkins builds requires a Jenkins username above (Basic auth with your API token and Job/Build permission).</div>'
              : '';
          }
        }
        if (settingKey === 'gitlabUrl') {
          resetGitLabChecks(true);
          updateGitLabDiscoverySlot();
        }
        if (settingKey === 'githubRepos') {
          resetGitHubChecks(true);
          updateGitHubDiscoverySlot();
        }
        for (const pId of PROVIDER_IDS) {
          if ((PROVIDER_SETTING_KEYS[pId] || []).includes(settingKey)) {
            updateProviderStatusSlot(pId);
            updateSectionDirty(pId);
          }
        }
        if (MODE_SETTING_KEYS.includes(settingKey)) updateSectionDirty('mode');
        return;
      }
      const secretProv = el.getAttribute && el.getAttribute('data-secret-input');
      if (secretProv) {
        state.secretInputs[secretProv] = el.value;
        updateSectionDirty(secretProv);
        return;
      }
      if (el.id === 'composeChatTitle' && state.draft) {
        state.draft.chatTitle = el.value;
        return;
      }
      if (el.id === 'previewSubject' && state.draft) {
        state.draft.subject = el.value;
        return;
      }
      if (el.id === 'previewMsg' && state.draft) {
        state.draft.message = el.value;
        return;
      }
      const wf = el.getAttribute && el.getAttribute('data-write-field');
      const wk = el.getAttribute && el.getAttribute('data-key');
      if (wf && wk) {
        ensureWriteDraft(wk, state.ticketWrite.metaByKey[wk])[wf] = el.value;
      }
    });

    app.addEventListener('change', (e) => {
      const el = e.target;
      const jkParam = el.getAttribute && el.getAttribute('data-jk-param');
      if (jkParam) {
        state.jenkinsBuild.values[jkParam] = el.type === 'checkbox' ? el.checked : el.value;
        return;
      }
      const wf = el.getAttribute && el.getAttribute('data-write-field');
      const wk = el.getAttribute && el.getAttribute('data-key');
      if (wf && wk) {
        ensureWriteDraft(wk, state.ticketWrite.metaByKey[wk])[wf] = el.value;
        return;
      }
      const githubRepo = el.getAttribute && el.getAttribute('data-github-repo');
      if (githubRepo && el.type === 'checkbox') {
        state.githubDiscovery.selected[githubRepo] = el.checked;
        updateGitHubDiscoveryCount();
        return;
      }
      const gitlabProject = el.getAttribute && el.getAttribute('data-gitlab-project');
      if (gitlabProject && el.type === 'checkbox') {
        state.gitlabDiscovery.selected[gitlabProject] = el.checked;
        updateGitLabDiscoveryCount();
        return;
      }
      const settingKey = el.getAttribute && el.getAttribute('data-setting');
      if (settingKey && state.settingsDraft && el.type === 'checkbox') {
        state.settingsDraft[settingKey] = el.checked;
        if (settingKey === 'allowLocalHttp' || settingKey === 'allowPrivateHttp') {
          resetGitLabChecks(true);
          updateGitLabDiscoverySlot();
          updateSectionDirty('gitlab');
          updateSectionDirty('jenkins');
        }
        if (MODE_SETTING_KEYS.includes(settingKey)) {
          updateSectionDirty('mode');
        }
        if (/Enabled$/.test(settingKey) && state.drawerKind === 'settings') {
          showSettingsDrawer();
        }
        return;
      }
      const workSource = el.getAttribute && el.getAttribute('data-work-source');
      if (workSource && state.workViews[workSource]) {
        state.workViews[workSource].source = el.value || 'all';
        state.workViews[workSource].sprintId = '';
        void loadWorkView(workSource, false);
        return;
      }
      const workSprint = el.getAttribute && el.getAttribute('data-work-sprint');
      if (workSprint && state.workViews[workSprint]) {
        state.workViews[workSprint].sprintId = el.value || '';
        void loadWorkView(workSprint, false);
        return;
      }
      const workMine = el.getAttribute && el.getAttribute('data-work-mine');
      if (workMine && el.type === 'checkbox' && state.workViews[workMine]) {
        state.workViews[workMine].assignedToMe = el.checked;
        void loadWorkView(workMine, false);
        return;
      }
      const draftCheck = el.getAttribute && el.getAttribute('data-draft-check');
      if (draftCheck && state.draft) {
        state.draft[draftCheck] = el.checked;
        return;
      }
      if (el.id === 'composeBot' && state.draft) {
        const botName = el.value;
        const found = state.destinations && state.destinations.bots.find((b) => b.name === botName);
        state.draft.botName = botName;
        state.draft.botId = found ? found.id : botName;
        state.draft.chatId = '';
        state.draft.chatMode = '';
        state.draft.confirmHome = false;
        void loadBotChats(botName);
        return;
      }
      if (el.id === 'composeChat' && state.draft) {
        const val = el.value;
        if (!val) {
          state.draft.chatMode = '';
          state.draft.confirmHome = false;
          state.draft.chatId = '';
        } else if (val === '__new__') {
          state.draft.chatMode = 'new';
          state.draft.confirmHome = false;
          state.draft.chatId = '';
        } else if (val === '__home__') {
          state.draft.chatMode = 'home';
          state.draft.confirmHome = true;
          state.draft.chatId = '';
          state.draft.chatTitle = 'Home Chat';
        } else {
          state.draft.chatMode = 'existing';
          state.draft.confirmHome = false;
          state.draft.chatId = val;
          const hit = state.botChatsState.chats.find((c) => c.id === val);
          state.draft.chatTitle = hit ? hit.title : val;
        }
        renderComposeDrawer();
        return;
      }
      if (el.id === 'composeAgent' && state.draft) {
        const id = el.value;
        const hit = state.destinations && state.destinations.agents.find((a) => a.id === id);
        state.draft.agentId = id;
        state.draft.agentName = hit ? hit.name : '';
        renderComposeDrawer();
        return;
      }
      if (el.id === 'composeWorkspace' && state.draft) {
        const id = el.value;
        const hit = state.destinations && state.destinations.workspaces.find((w) => w.id === id);
        state.draft.workspaceId = id;
        state.draft.workspaceName = hit ? hit.name : '';
        state.draft.workspaceHost = hit ? (hit.hostId || 'local') : '';
        state.draft.workspacePath = hit ? (hit.path || '') : '';
        state.draft.workspaceBranch = hit ? (hit.branch || null) : null;
        renderComposeDrawer();
        return;
      }
      if (el.id === 'composeAction' && state.draft) {
        state.draft.action = el.value;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.target && e.target.id === 'searchInput') {
        if (e.key === 'Escape' && state.query) {
          e.preventDefault();
          state.query = '';
          e.target.value = '';
          renderSearchClearButtonState();
          scheduleTicketSearch('');
          if (state.tab === 'activity') renderItems();
          return;
        }
        if (e.key === 'ArrowDown') {
          const firstRow = document.querySelector('.search-row, #items .item');
          if (firstRow) {
            e.preventDefault();
            firstRow.focus();
          }
          return;
        }
      }
      const searchRow = e.target && e.target.closest ? e.target.closest('.search-row') : null;
      if (searchRow && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const rows = Array.from(document.querySelectorAll('.search-row'));
        const idx = rows.indexOf(searchRow);
        if (idx >= 0) {
          e.preventDefault();
          const next = e.key === 'ArrowDown' ? rows[idx + 1] : rows[idx - 1];
          if (next) next.focus();
          else if (e.key === 'ArrowUp' && $('searchInput')) $('searchInput').focus();
          return;
        }
      }
      if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.closest && e.target.closest('[data-jenkins-build-dialog="true"]')) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape') {
        if ($('layer') && $('layer').firstChild) {
          closeLayer();
          return;
        }
        const active = document.activeElement;
        const target = e.target;
        const inDetail = Boolean(active && active.closest && active.closest('.detail'));
        const isField = Boolean(
          target &&
          (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(String(target.tagName || '')))
        );
        const inMenu = Boolean(
          state.ticketWrite.quickMenuKey ||
          (target && target.closest && target.closest('[role="menu"], [role="dialog"], .quick-status-menu'))
        );
        if (state.detailOpen && inDetail && !isField && !inMenu) {
          e.preventDefault();
          closeDetailPane();
          return;
        }
      }
      const tabBtn = e.target && e.target.closest ? e.target.closest('[role="tab"][data-tab]') : null;
      if (tabBtn && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End')) {
        const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'));
        const curIdx = tabs.indexOf(tabBtn);
        if (curIdx < 0) return;
        e.preventDefault();
        const nextIdx =
          e.key === 'Home' ? 0
            : e.key === 'End' ? tabs.length - 1
              : e.key === 'ArrowRight' ? (curIdx + 1) % tabs.length
                : (curIdx - 1 + tabs.length) % tabs.length;
        const nextTab = tabs[nextIdx];
        const nextId = nextTab && nextTab.getAttribute('data-tab');
        if (nextId) {
          switchTab(nextId, { focusTab: true });
        }
      }
    });
  }

  async function loadInitial() {
    state.loading = true;
    state.loadError = null;
    render();
    try {
      state.snapshot = await req('delivery.getState');
      state.loading = false;
      render();
    } catch (err) {
      state.loading = false;
      state.loadError = 'Failed to connect to the Delivery Desk worker: ' + (err.message || err);
      render();
    }
  }

  function patchShellInPlace(snap) {
    const hasErr = PROVIDER_IDS.some((p) => {
      const st = snap.providers[p].state;
      return st === 'error' || st === 'backoff';
    });
    const syncDot = snap.polling ? 'info' : snap.paused ? 'off' : hasErr ? 'warn' : '';
    const syncText = snap.polling
      ? 'Checking…'
      : snap.paused
        ? 'Paused'
        : '<span class="hide">Polling </span>' + snap.settings.pollIntervalSec + ' s';
    const syncEl = document.querySelector('.bar .sync');
    if (syncEl) {
      const dotEl = syncEl.querySelector('.dot');
      const nextDotCls = 'dot ' + syncDot;
      if (dotEl && dotEl.className !== nextDotCls) dotEl.className = nextDotCls;
      const txtEl = syncEl.lastElementChild;
      if (txtEl && txtEl.innerHTML !== syncText) txtEl.innerHTML = syncText;
    }
    const pollBtn = document.querySelector('[data-action="poll-now"]');
    if (pollBtn) {
      if (Boolean(pollBtn.disabled) !== Boolean(snap.polling)) pollBtn.disabled = Boolean(snap.polling);
      const sp = pollBtn.firstElementChild;
      const nextSpCls = snap.polling ? 'spin' : '';
      if (sp && sp.className !== nextSpCls) sp.className = nextSpCls;
    }
    const upd = visibleUpdateInfo(snap);
    const settingsBtn = document.querySelector('[data-action="open-settings"]');
    if (settingsBtn && settingsBtn.classList.contains('icon-settings')) {
      const settingsAria = upd ? 'Settings (update available: ' + upd.tag + ')' : 'Settings';
      const settingsTitle = upd ? 'Settings — Update available: ' + upd.tag : 'Settings';
      if (settingsBtn.getAttribute('aria-label') !== settingsAria) settingsBtn.setAttribute('aria-label', settingsAria);
      if (settingsBtn.getAttribute('title') !== settingsTitle) settingsBtn.setAttribute('title', settingsTitle);
      const dot = settingsBtn.querySelector('[data-update-dot]');
      if (upd && !dot) settingsBtn.insertAdjacentHTML('beforeend', '<span class="settings-dot" data-update-dot="true" aria-hidden="true"></span>');
      else if (!upd && dot) dot.remove();
    }
    const actTab = $('tab-activity');
    if (actTab) {
      const badge = actTab.querySelector('.num');
      const unread = activityEventsOf(snap).filter((e) => e.unread).length;
      if (unread > 0) {
        if (badge) {
          if (badge.textContent !== String(unread)) badge.textContent = String(unread);
        } else {
          actTab.insertAdjacentHTML('beforeend', ' <span class="num" data-activity-unread="true">' + unread + '</span>');
        }
      } else if (badge) {
        badge.remove();
      }
    }
    for (const p of PROVIDER_IDS) {
      const el = document.querySelector('[data-footer-provider="' + p + '"]');
      if (!el) continue;
      const h = snap.providers[p];
      const m = HEALTH_META[h.state] || HEALTH_META.disabled;
      const tip = PROVIDER_NAMES[p] + ': ' + m.label + (h.lastError ? ' — ' + h.lastError : (h.notice ? ' — ' + h.notice : ''));
      if (el.getAttribute('title') !== tip) el.setAttribute('title', tip);
      const d = el.querySelector('.dot');
      const nextCls = 'dot ' + m.dot;
      if (d && d.className !== nextCls) d.className = nextCls;
    }
    const nextTick = $('nextTick');
    if (nextTick && nextTick.previousElementSibling) {
      const nextLabel = snap.paused ? 'Polling paused' : 'Next check';
      if (nextTick.previousElementSibling.textContent !== nextLabel) {
        nextTick.previousElementSibling.textContent = nextLabel;
      }
    }
    updateCountdown();
  }

  function applyIncomingSnapshot(snap) {
    if (!snap) return;
    const prevMode = state.snapshot && state.snapshot.mode;
    const prevProt = state.snapshot && state.snapshot.secretStatus && state.snapshot.secretStatus.protection;
    const prevNextPoll = state.snapshot && state.snapshot.nextPollAt;
    const nextProt = snap.secretStatus && snap.secretStatus.protection;
    const protChanged = Boolean(nextProt && prevProt && prevProt !== nextProt);
    const prevSig = state.ticketDetail.sourceSig || (state.snapshot ? detailSourceSig(state.snapshot) : '');
    const nextSig = detailSourceSig(snap);
    const prevWritesOn = Boolean(state.snapshot && state.snapshot.settings && state.snapshot.settings.allowTicketWrites);
    const nextWritesOn = Boolean(snap.settings && snap.settings.allowTicketWrites);
    const sigChanged = Boolean(prevSig && nextSig && prevSig !== nextSig);
    const modeChanged = Boolean(prevMode && snap.mode && prevMode !== snap.mode);
    state.snapshot = snap;
    if (sigChanged) {
      state.ticketDetail.epoch += 1;
      state.ticketDetail.dataByKey = {};
      state.ticketDetail.loadingByKey = {};
      state.ticketDetail.errorByKey = {};
      state.ticketDetail.errorUpdatedAtByKey = {};
      state.ticketDetail.commentEventIdsAtFetchByKey = {};
      state.ticketDetail.pendingNewCommentIdsByKey = {};
      state.ticketWrite.epoch += 1;
      state.ticketWrite.metaByKey = {};
      state.ticketWrite.loadingByKey = {};
      state.ticketSearch.epoch += 1;
      state.ticketSearch.data = null;
      state.ticketSearch.byKey = {};
      state.ticketSearch.loading = false;
      state.ticketSearch.error = '';
      state.searchedTicketsByKey = {};
    } else if (modeChanged) {
      state.ticketSearch.epoch += 1;
      state.ticketSearch.data = null;
      state.ticketSearch.byKey = {};
      state.ticketSearch.loading = false;
      state.ticketSearch.error = '';
      state.searchedTicketsByKey = {};
    } else if (prevWritesOn && !nextWritesOn) {
      state.ticketWrite.epoch += 1;
      state.ticketWrite.metaByKey = {};
      state.ticketWrite.loadingByKey = {};
    }
    state.ticketDetail.sourceSig = nextSig;
    if (snap.nextPollAt !== prevNextPoll) {
      state.countdownZeroAt = null;
      if (snap.nextPollAt && snap.nextPollAt > Date.now()) {
        state.countdownRefetchedFor = null;
      }
    }
    const pageEl = document.querySelector('#base .page');
    const isWorkTab = state.tab === 'board' || state.tab === 'sprint' || state.tab === 'backlog';
    if (!pageEl || modeChanged || prevWritesOn !== nextWritesOn || sigChanged) {
      const detailBody = document.querySelector('.detail .detailbody');
      const anchor = detailBody ? captureDetailAnchor(detailBody) : null;
      render();
      if (anchor) {
        restoreDetailAnchor(document.querySelector('.detail .detailbody'), anchor);
      }
      if ((sigChanged || modeChanged) && state.tab !== 'activity' && state.query.trim() && canRunTicketSearch(state.query)) {
        scheduleTicketSearch(state.query, { immediate: true });
      }
    } else {
      patchShellInPlace(snap);
      if (!isWorkTab) {
        renderItems();
      }
      if (state.detailOpen) {
        patchDetailInPlace(snap);
      }
    }
    ensureOpenTicketLoaded();
    if (state.drawerKind === 'settings') {
      if (protChanged) {
        showSettingsDrawer();
      } else {
        for (const pId of PROVIDER_IDS) {
          updateProviderStatusSlot(pId);
        }
      }
    }
  }

  async function refreshSnapshotCoalesced() {
    if (state.refreshInFlight) {
      state.refreshPending = true;
      return;
    }
    state.refreshInFlight = true;
    try {
      do {
        state.refreshPending = false;
        const snap = await req('delivery.getState');
        applyIncomingSnapshot(snap);
      } while (state.refreshPending);
    } catch {
      // Ignore transient refresh failure; next signal/poll updates UI
    } finally {
      state.refreshInFlight = false;
    }
  }

  function init() {
    bindEvents();
    const orca = getOrca();
    if (orca && typeof orca.on === 'function') {
      orca.on('theme', (payload) => {
        if (payload && payload.colorScheme) applyTheme(payload.colorScheme);
      });
    }
    if (orca && orca.plugin && typeof orca.plugin.on === 'function') {
      // M2: Handle lightweight change signal by fetching bounded snapshot
      orca.plugin.on('delivery.changed', () => {
        void refreshSnapshotCoalesced();
      });
      orca.plugin.on('delivery.state', (snap) => {
        applyIncomingSnapshot(snap);
      });
      orca.plugin.on('delivery.notify', (payload) => {
        if (payload && Array.isArray(payload.events) && payload.events.length > 0) {
          notifyEvent(payload.events[0]);
        }
      });
    }
    setInterval(updateCountdown, 1000);
    document.addEventListener('visibilitychange', function () {
      const ins = state.jenkinsInsight;
      if (!ins) return;
      if (document.hidden) {
        stopJenkinsInsightTimer();
      } else if (ins.data && ins.data.running) {
        void fetchJenkinsInsight(ins.eventId);
      }
    });
    document.addEventListener('selectionchange', function () {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.isCollapsed) fillJenkinsInsightSlots();
    });
    void loadInitial();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
