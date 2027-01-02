# Delivery Desk v0.3.10

An Orca plugin that monitors activity from **Jira Cloud**, **Linear**, **GitHub**, **Kerjan (MCP)**, **GitLab** (GitLab.com and self-managed), and **Jenkins** (including multibranch jobs) in one Inbox. Every source is **read-only by default**. Optional ticket updates (status changes, comments, and edits) can be enabled in Settings for **Kerjan**, **Jira Cloud**, and **Linear**; **GitHub**, **GitLab**, and **Jenkins** stay read-only. The plugin correlates activity across sources, then prepares **manual** sending to an Orca Bot or Agent. Nothing is sent automatically.

- Repository: https://github.com/oddieradhie/orca-delivery-desk
- Version: **0.3.10** (`orca-plugin.json`, `CHANGELOG.md`)
- License: [MIT](./LICENSE)
- Status: published to the Orca catalog at <https://orca.dev/plugins/oddieradhie/orca-delivery-desk>.

![Delivery Desk plugin cover showing the Demo mode inbox and correlated ticket detail](assets/screenshots/cover.png)

*The cover and gallery images in `assets/screenshots/` were rendered from the real panel with Chromium headless (`chrome-headless-shell`) using the worker's synthetic Demo mode dataset. They are not screenshots of Orca Desktop. Orca's plugin manifest allows at most 6 gallery screenshots (`maxItems: 6`), so `orca-plugin.json` includes `01-inbox.png`, `02-board.png`, `03-sprint-backlog.png`, `04-ticket-detail.png`, `05-ticket-updates.png`, and `06-settings.png` (and omits the Send preview screenshot from the gallery).*

| Image | Caption |
|---|---|
| `assets/screenshots/cover.png` | Plugin cover: Inbox beside correlated `DEMO-101` detail |
| `assets/screenshots/01-inbox.png` | Your tickets first, activity one tab away |
| `assets/screenshots/02-board.png` | Four-column board across your connected sources |
| `assets/screenshots/03-sprint-backlog.png` | Active sprint progress beside un-sprinted backlog |
| `assets/screenshots/04-ticket-detail.png` | Full description and all comments in one view |
| `assets/screenshots/05-ticket-updates.png` | Optional ticket updates (off by default) |
| `assets/screenshots/06-settings.png` | Six sources, each with its own check |

## Requirements

- **Orca Desktop 1.4.291** or newer (`engines.orca` in the manifest). The send-capability check in the panel was tested against **Orca 1.4.316**.
- An active **OS keyring** (Keychain on macOS, Secret Service/GNOME Keyring on Linux, or Credential Manager on Windows). Tokens are only stored when a keyring is available.
- HTTPS network access to the services you want to monitor.
- For development and tests: Node.js 22.6 or newer. The panel tests use `chrome-headless-shell` when it is available.

## Installation

### From Orca Desktop

**From the Orca catalog (recommended):** Open **Settings** → **Plugins** → **Plugin settings** → **Catalog sources…**, enter `https://github.com/stablyai/orca-community-plugins.git` in **Git URL**, and click **Add source**. Then search for **Delivery Desk** in **Search plugins**, click **Install**, and approve the permissions after reviewing them.

**From a GitHub source:**

1. Open the **Plugins** section in Orca Desktop.
2. Choose to install from a GitHub source, then enter `oddieradhie/orca-delivery-desk`. Menu names can differ between Orca versions.
3. Review the list of permissions and the fingerprint shown (see the section below), then approve if they match.

### From the CLI

```bash
orca plugin install oddieradhie/orca-delivery-desk
```

Without a version tag, Orca installs the default branch at the exact commit it fetches. Orca does not install without approval if the plugin asks for permission to run code. In that case the command fails with `approval_required` and shows the fingerprint. You then repeat the command with `--approve <fingerprint>`, but only after you have reviewed the permissions.

Check the result:

```bash
orca plugin list --json
```

The installation ID shown in Orca is the reference. If Orca shows an ID other than `oddieradhie.delivery-desk`, use the ID Orca shows.

## Ticket Sources: Three Existing and Three New Trackers

All sources are **optional**, off by default, and **read-only by default** (polling). There are no webhooks and no automatic writes. When you explicitly turn on **Allow ticket updates** (`allowTicketWrites`, default `false`) in Settings → Mode & safety options, you can manually change status, post comments, and edit **Kerjan**, **Jira Cloud**, and **Linear** tickets. **GitHub**, **GitLab**, and **Jenkins** remain read-only.

### Optional Ticket Updates & Required Token Permissions

- **Kerjan (MCP)**: token with write access for `move_task` (tasks only; `todo → in_progress → done` and `in_progress → todo`, `Done` is final and needs an assignee), `add_comment`, `update_ticket`, `set_estimate` (hours), and `set_assignee` (unassign only in To do).
- **Jira Cloud (Beta)**: Atlassian API token whose user has permission to edit, transition, and comment on issues in the project. Official docs: Jira Cloud platform REST API v3 — Edit issue (`PUT /rest/api/3/issue/{issueIdOrKey}`), Get edit issue metadata (`GET /rest/api/3/issue/{issueIdOrKey}/editmeta`), Transition issue (`POST /rest/api/3/issue/{issueIdOrKey}/transitions`), Add comment (`POST /rest/api/3/issue/{issueIdOrKey}/comment`), and Atlassian Document Format (ADF). Rich ADF descriptions (tables, media, mentions, panels) cannot be edited here and link out to Jira.
- **Linear (Beta)**: Personal API key (or OAuth token) with write access. Official docs: Linear Developers — GraphQL API (`issueUpdate`, `commentCreate`, `workflowStates`, `team.issueEstimationType`). Estimates appear only when the team uses estimates.
- Every write starts only from a user click, never retries automatically, checks for concurrent edits before saving, keeps drafts across polls/tabs, refuses writes when the source URL or token changes, and shows `"The result is unknown, check the ticket."` after a timeout or lost response. Creating, deleting, and canceling tickets are out of scope.

| Source | Status | What is read | Limit per cycle |
|---|---|---|---|
| **Jira Cloud** | New in v0.2.0 | Issues per project, status, comments | 10 projects, 25 issues per page, 2 pages |
| **Linear** | New in v0.2.0 | Issues per team, status, comments | 5 teams, 25 issues per page, 2 pages |
| **GitHub** | Expanded in v0.2.2 | Optional repo discovery (`GET /user/repos`), Issues & comments (default on), Pull requests & reviews (default off), GitHub Actions workflow runs (default off) | 5 repos per rotating cycle, up to 500 discovered |
| Kerjan (MCP) | Existing | `whoami`, `list_tickets`, `get_ticket` | see the Kerjan section |
| GitLab | Existing | Merge requests, notes | see the GitLab section |
| Jenkins | Existing | Builds and multibranch | see the Jenkins section |

General rules for the three new trackers:
- Only issues changed in the **last 7 days** are fetched. Older issues are not included.
- Scope values beyond the limit are **truncated**, not rejected. Make sure your list fits the limit.
- Ticket IDs are named with a source prefix so they cannot collide: `JIRA:SYN-7`, `LINEAR:ENG-42`, `GH:example/synthetic-service#18`. Keys such as `ABC-12` without a prefix belong to Kerjan.
- If the key `ABC-12` exists in two trackers at once, the correlation is marked **Ambiguous** and is not guessed.
- GitHub pull requests are **not** imported as tickets, and neither are their comments.

### Jira Cloud

**Prerequisites**
- A Jira Cloud site (`https://<site-name>.atlassian.net`). **Jira Data Center and Server are not supported yet.**
- A reader account with its email, and an API token from your Atlassian account settings.

**Minimum access**
- The **Browse projects** permission on the projects you specify only.
- Create a **classic (unscoped) API token** at `https://id.atlassian.com/manage-profile/security/api-tokens`.
- Scoped API tokens require Atlassian's `api.atlassian.com` gateway, which Delivery Desk does not support yet.

**Example configuration (synthetic)**

| Setting | Example value |
|---|---|
| Enable Jira Cloud | on |
| Jira Cloud URL | `https://site-name.example.invalid` (replace with your `*.atlassian.net`) |
| Reader account email | `reader@example.invalid` |
| Project scope | `SYN, LAY` |
| Token | store in Orca secrets, not in settings |

**Support limits**: Jira Cloud only. Attachments, worklogs, and sprints are not read. The 5 most recent comments are fetched per issue.

### Linear

**Prerequisites**
- A Linear workspace and a **personal API key** (created in your Linear account settings).

**Minimum access**
- Create the Linear API key with the **Read** permission. In the Linear API key settings, restrict the key directly to the team you want to monitor, for example ENG.
- A dedicated service account is **optional**.
- Linear API documentation: https://linear.app/docs/api-and-webhooks

**Example configuration (synthetic)**

| Setting | Example value |
|---|---|
| Enable Linear | on |
| Team scope | `ENG, PRD` (team keys, 5 at most) |
| API key | store in Orca secrets, not in settings |

**Support limits**: Linear cloud only (`api.linear.app`). The 5 most recent comments are fetched per issue. The URL cannot be changed. When Linear returns a rate limit, polling waits according to `Retry-After` (60 seconds as a fallback). Error messages are truncated to 180 characters.

### GitHub

**Prerequisites**
- A GitHub.com account and a **fine-grained personal access token** (GitHub Enterprise Server is not supported).

**Minimum access (read-only per feature)**
- **Metadata: Read-only** (included automatically): used for **Discover repositories** and blank-scope polling via `GET /user/repos`.
- **Issues: Read-only**: required only when **Issues and comments** is enabled (default on).
- **Pull requests: Read-only**: required only when **Pull requests and reviews** is enabled (default off).
- **Actions: Read-only**: required only when **GitHub Actions** is enabled (default off; no workflow logs are downloaded).
- No write permissions and no Contents scope are needed. Organization repos may require admin approval.

**Official REST API documentation**
- Repositories: `https://docs.github.com/en/rest/repos/repos`
- Pull requests: `https://docs.github.com/en/rest/pulls/pulls`
- Pull request reviews: `https://docs.github.com/en/rest/pulls/reviews`
- Actions workflow runs: `https://docs.github.com/en/rest/actions/workflow-runs`

**Example configuration (synthetic)**

| Setting | Example value |
|---|---|
| Enable GitHub | on |
| Repo scope (optional) | `example/synthetic-service` (`owner/repo`, comma-separated; leave blank to discover repos accessible to the token) |
| Issues and comments | on (default) |
| Pull requests and reviews | off (default; opt-in) |
| GitHub Actions | off (default; opt-in) |
| Token | store in Orca secrets (`github.token`), not in settings |

**Support limits**: github.com only (`api.github.com`). One invalid `owner/repo` entry fails the whole scope before any request is sent. Pull requests are never duplicated as issues and do not create fictitious `GH:` issue tickets. Discovery follows pagination up to 500 repositories and surfaces an explicit notice if capped. Large repo sets poll in rotating batches of 5 per cycle, keeping baseline incomplete until every repo in the set has been polled once. If one feature lacks permission (HTTP 403/404), Delivery Desk shows a specific guidance notice and continues polling every other allowed feature. Rate limits respect `x-ratelimit-reset` and `Retry-After`. Changing scope or feature toggles reuses the saved token without reentry.

## Reviewing Permissions and the Fingerprint

The plugin runs as a **trusted-worker**: its code runs as a separate Node.js process on your computer, with your user account's rights. The permissions it requests:

| Permission | What it is for |
|---|---|
| `storage:own` | Saves state in the plugin folder: ticket links, read status, deduplication IDs. |
| `secrets:own` | Saves the Jira, Linear, GitHub, Kerjan, GitLab, and Jenkins tokens in the keyring through Orca. |
| `settings:own` | Reads and changes plugin settings (interval, URLs, scopes, demo mode). |
| `workspace:read` | Reads the workspace list (name, branch, path, agent status) when sending in Agent mode. |
| `agent:launch` | Launches an agent in the workspace you choose **when you send manually**. See "The agent:launch permission". |
| `notifications:show` | Shows desktop notifications, only if the related option is enabled. |

The **fingerprint** is the approval fingerprint Orca creates. It is bound to the plugin, its version, its files, and specific permissions. If the version or permissions change, Orca asks for approval again. Approve only if the permission list matches the table above.

## Opening the Panel

After installation, open the **Delivery Desk** panel from Orca's right sidebar. The plugin uses the ID `oddieradhie.delivery-desk` (as requested at install). If Orca shows a different ID, use that one.

The status bar icon shows the number of unread activities. Click the icon to check the sources again.

## Demo Mode

Turn on **Synthetic demo mode** in the plugin settings to see the panel with sample data. Demo data is stored separately from real data (`deliveryDesk.demo.v1` and `deliveryDesk.live.v1`), and the **Demo** label is always shown in the header. In demo mode, send targets are synthetic and the send step only simulates locally. No real service or CLI is called.

**Upgrading from 0.2.0 / v2 demo stores.** Demo data saved by 0.2.0 (dataset version 1) is upgraded once, the first time the worker loads it: synthetic repo names inside stored keys and IDs are renamed (for example `contoh/layanan-sintetis` becomes `example/synthetic-service`), synthetic labels and text are translated to English, and seeded items are refreshed while keeping follows, chat links, read state, and the demo sequence. Existing non-empty dataset version 2 demo stores are upgraded additively to dataset version **3** to append the synthetic GitHub PR #24 and GitHub Actions #55 demo events without modifying existing events, follows, links, read state, or timestamps. Later loads leave version 3 demo stores alone. Live data, settings, and secrets are not changed.

## Configuring Each Source

All sources are optional and off by default. Enable only the ones you need. The examples below use the synthetic `.invalid` domain and sample values. Replace them with your own. **Jira** and **Linear** are currently **Beta** because they have only been tested with simulated data so far — report findings at <https://github.com/oddieradhie/orca-delivery-desk/issues>.

### Kerjan (MCP)

| Setting in the UI | Example |
|---|---|
| Enable Kerjan MCP | on |
| Kerjan MCP endpoint URL | `https://kerjan.example.invalid/mcp` |
| Kerjan project scope (optional) | `DEMO` |
| Token | stored in Orca secrets (`kerjan.token`) |

- Tools called: `whoami` (when advertised together with `list_tickets.assignee_id`), `list_members` (when advertised, to resolve display names), `list_tickets`, and `get_ticket` (reads comments and status history). Write tools (`move_task`, `add_comment`, `update_ticket`, `set_estimate`, `set_assignee`) run **only** when **Allow ticket updates** is turned on in Settings.
- My tickets only & ordering: when the server advertises both `whoami` and a numeric `assignee_id` argument on `list_tickets`, Delivery Desk calls `whoami` with no arguments, keeps only its numeric `id` in memory (bound to the URL and token, cleared when either changes), and passes `assignee_id` to `list_tickets`. Nothing else from `whoami` is stored or logged. If either `whoami` or `assignee_id` is not advertised, Delivery Desk falls back to unfiltered workspace tickets and shows a notice that tickets are not limited to you. If both **are** advertised and `whoami` fails (HTTP 401 remains an authentication error; any other failure or missing numeric `id` errors with backoff), Delivery Desk keeps previous tickets until `whoami` recovers rather than falling back to unfiltered workspace tickets. Canceled tickets (`canceled_at`) are dropped and the rest are sorted with `in_progress` first, then `todo`, then other open states, then `done` (newest `updated_at`, `done_at`, or `created_at` first, falling back to highest numeric `id`). Per-poll limits keep up to **200 open tickets**, **all** tickets done in the last 7 days (by `done_at`, falling back to `updated_at` / `created_at`), and up to **20 older done tickets**. Stored tickets per mode are capped at **300** (open tickets kept first, then newest done).
- Event baseline on upgrade: on upgrade from v0.2.4, Kerjan clears other users' stored tickets and events on the first successful poll while preserving explicit follows; each ticket's first `get_ticket` read records a `kerjan:detail:<KEY>` baseline scope so its existing comments and history stay silent. Those scopes are kept even when an older Done ticket temporarily leaves the list (`MAX_BASELINE_SCOPES = 1500` drops the oldest `kerjan:detail:*` entries first so non-detail scopes are preserved). Per-ticket `seenUpTo` high-water marks prevent already-seen events from returning unread past `MAX_SEEN_PER_PROVIDER = 500`; if boundary events at the newest timestamp alone exceed 500 IDs, `seenUpTo` advances past that timestamp only for the dropped tickets so they never re-notify. Jira and Linear use one-time `jira:v030:ticket-ids` / `linear:v030:ticket-ids` markers to seed existing ticket IDs into `seenIds` once while keeping read state, follows, links, and comments/status changes that arrived during the upgrade.
- Response size limit & schema awareness: Kerjan MCP inspects `tools/list` once before `list_tickets` when a project scope is set, before `get_ticket` details when the list is non-empty (so advertised key names like `ticket_key` are honored even with a blank scope), or on size-limit retry. It only sends a project filter or numeric page-size argument explicitly advertised in `list_tickets.inputSchema`. If the server does not advertise a project filter, Delivery Desk filters returned tickets locally by project metadata or exact `<PROJECT>-` key prefix without fetching other tickets' details (and errors instead of returning a misleading empty list if scope cannot be verified). `get_ticket` sends only a single key argument matching its schema when available, is skipped if its schema sets `additionalProperties: false` without a recognized key property (including when `properties` is absent), and falls back compatibly to `key` if `tools/list` is unsupported. Responses are capped at **4 MiB** (other providers keep 2 MiB); truncated responses and corrupt JSON inside tool content or SSE streams fail with safe errors naming the RPC step without echoing payloads or tokens.
- How to get a token: tenant menus vary, so ask your Kerjan administrator for a **read-only** MCP access token scoped to your project, then paste it in Settings and click **Save token**.
- The endpoint must be Streamable HTTP over `https://` (or opt-in HTTP options below). JSON and SSE responses are supported.

### GitLab (GitLab.com or self-managed)

| Setting in the UI | Example |
|---|---|
| Enable GitLab | on |
| GitLab base URL | `https://gitlab.com` or the address of your instance |
| GitLab project or group scope (optional) | `group/api-project, my-group, group:parent/subgroup, 42` |
| Token | stored in Orca secrets (`gitlab.token`) |

- Endpoints read: `GET /user` (Test connection), `GET /projects?membership=true` (blank scope / discovery), `GET /groups/:id/projects?include_subgroups=true&with_shared=false` (group expansion), `GET /merge_requests`, `GET /approvals` (best-effort), and `GET /notes` (REST v4).
- Scope behavior:
  - Leave **Project or group scope** blank to poll all authenticated membership projects automatically (never the entire public instance).
  - Use a bare group name (`my-group`) or a nested group path (`parent/subgroup`). Unprefixed path entries are tried as a project first and automatically fall back to a group lookup on HTTP 404 (`group:parent/subgroup` is optional for paths and still supported). Implicit and explicit forms share the same baseline scope key, and resolved types are cached until the URL, token, or scope changes (re-resolved if the cached type later returns HTTP 404).
  - Explicit project paths (`group/api-project`, `parent/subgroup/api-project`) and numeric project IDs (`42`) stay supported and can be mixed in comma lists.
  - Discovery is paginated, deduplicated, cached with a 5-minute TTL, and reports explicitly if the page cap is hit (500 projects per scope). Large project sets poll in bounded rotating batches (10 projects per cycle) so no project starves and rate limits are respected.
  - Changing the GitLab URL, scope, HTTP policy flags, or token clears the cached project list and rotation cursor immediately.
  - Changing **scope only** keeps and reuses the saved token without reentry. Changing the GitLab server URL or base path blocks the old token from being sent (even after restart) until you save a token for the new URL with **Replace token**.
- Settings actions: **Test connection** checks read-only access via `/api/v4/user`, and **Discover projects** shows selectable checkboxes. Applying with zero selected projects keeps the previous scope instead of silently switching to all membership projects. Neither action sends a saved token to an unsaved different host or base path.
- How to get a token: GitLab → **Edit profile** / **Preferences** → **Access Tokens** → **Add new token** with only the **`read_api`** scope (`https://docs.gitlab.com/user/profile/personal_access_tokens/`). Do not grant any write scope.

### Jenkins (Remote API and multibranch)

| Setting in the UI | Example |
|---|---|
| Enable Jenkins | on |
| Jenkins base URL | `https://jenkins.example.invalid` |
| Jenkins job scope | `team-folder`, `team-folder/sample-service`, or `team-folder/sample-service/main` (comma-separated) |
| Jenkins username (optional) | `read-only-user` (used with the API token for Basic auth; **required** to start builds via **Build now**) |
| Folders where builds can be started | `team/dev` (comma-separated, empty = off; matches whole path segments, case-sensitively) |
| Token | stored in Orca secrets (`jenkins.token`) |
| Fetch failed build log excerpts (redacted) | off by default |

- Endpoint read: the Remote API `api/json` with a limited `tree`, including `lastBuild`. Child folder, console log, job metadata, trigger, and queue item requests are always built from your configured Jenkins base URL (never from response URLs).
- Accepted job scopes (comma-separated): a **folder** (e.g. `team-folder`, walked up to 8 levels / 60 requests for reading folders per poll — optional log excerpts come on top — keeping the 40 most recent builds), a **multibranch job** (e.g. `team-folder/sample-service`), or a **single job** (e.g. `team-folder/sample-service/main`). A root scope path that Jenkins cannot read stops the whole Jenkins source until it is fixed. For a branch or job name containing a literal `%2F` (such as `team-folder/sample-service/feature%2Fdemo`), write `%2F` as-is — the plugin encodes it to `%252F` automatically.
- **Optional manual builds ("Build now")**: list allowed folders under **Folders where builds can be started** (empty by default = off). Starting a build can deploy, so list only the folders you need. Matches whole path segments case-sensitively (`team/dev` does not allow `team/dev-prod`), refuses folders/multibranch containers (never triggers a scan), requires a **Jenkins username** (Basic auth with your API token and **Job/Build** permission), and supports Boolean, Choice, String, and Text parameters (up to 2,000 characters). Jobs with password/credentials/file/run or unknown parameter types show **Open in Jenkins** without exposing default values. Paths containing `prod` or `production` as a word require typing the job name before **Start build** activates. Each form is short-lived (10 minutes) and single-use, never retried automatically, and **Demo mode** simulates builds locally with no network request.
- How to get a token: Jenkins → username (top-right) → **Security** (`/me/security`) → **API Token** → **Add new Token** → **Generate** (`https://www.jenkins.io/doc/book/system-administration/authenticating-scripted-clients/`). Copy it immediately; Jenkins hashes and hides it afterward.
- Minimum scope: **Overall/Read** and **Job/Read** for monitoring; add **Job/Build** only if you turn on **Build now** for allowed folders.
- Log excerpts are opt-in. The plugin reads at most the last **64 KiB** of a log and redacts credentials before showing it.
- **Build stages and failure excerpt** (v0.3.8): opening a build shows its stages with status text and duration (first 30). A failed or unstable build also shows the last 20 log lines, from the failed stage when Jenkins reports one. This is read-only, fetched only when the build is open (and refreshed every ~5 s while it runs), and never stored. Stages need the Pipeline REST API (`wfapi`); freestyle jobs show only the log excerpt.

### Required fields and reusing saved tokens

- In **Settings**, a visible **`* Required`** legend marks mandatory fields for **enabled** sources only, aligned with the actual validators (with accessible `aria-required` attributes).
- Optional fields (Kerjan project scope, GitLab project/group scope, GitHub repo scope, and Jenkins username) are never marked required.
- When a token is already saved in the OS keyring, Settings shows **Token saved** and does not require reentry. Leaving the token field blank keeps the saved token when you click **Save settings** (for example when changing **scope only** or toggling features).
- For configurable sources with a base URL (**Kerjan**, **GitLab**, **Jenkins**, and **Jira Cloud**), saved tokens are bound to that full normalized base URL (including path). Changing the server URL or base path blocks the old token from being sent — including during polling and after worker restart — without deleting it; use **Replace token** to authorize the new URL.
- Saving settings never deletes or overwrites tokens; only explicit **Save token**, **Replace token**, or remove actions modify them.
- Each source card includes a collapsible **How to get a token** guide directly beneath **Credentials**.

### Security options

- URLs must use `https://` by default.
- **Allow local HTTP** (off by default) allows `http://` for loopback addresses only (`localhost`, `127.0.0.1`, or `[::1]`) for local testing.
- **Allow HTTP for private networks** (off by default, independent of Allow local HTTP) allows `http://` only for literal dotted-decimal RFC1918 IPv4 addresses (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) on configurable sources (Jenkins, GitLab, and Kerjan). Hostnames, alternate numeric IP formats (octal, hex, decimal, shortened, leading zeros), userinfo, link-local addresses (`169.254.0.0/16`), public IPs, and IPv6 addresses are rejected.
  - **Warning:** HTTP does not encrypt credentials or traffic. Use it only on a trusted network or VPN, and prefer HTTPS.
- Cloud endpoints (Jira Cloud, Linear, and GitHub) always require `https://` regardless of either HTTP option.
- HTTP redirects (`3xx`) and cross-origin requests are blocked so authentication headers do not leak.
- A scope can be entered without credentials. A URL must not contain a username or token.
- Turning either HTTP flag back off immediately marks affected enabled sources as incomplete and stops polling them; no further HTTP requests are sent.

## Polling and Correlation

- **Interval**: 30 seconds, **60 seconds** (default), or 3 minutes.
- **Pause / Resume** stops polling. **Check all** in the panel header runs one global cycle across all enabled sources, and each source card in **Settings** has its own **Check** button to poll just that saved source without affecting other sources or the global schedule.
- **Initial baseline** per source: old activity is recorded without flooding notifications.
- **Deduplication** is ID-based. **Only one cycle runs at a time** (no overlap).
- **Exponential backoff** when a source fails, respecting `Retry-After`. A failure in one source does not stop the others.
- **Correlation** across sources uses ticket keys, repo names, and commit SHAs. Each link gets an explicit status:
  - `Match`: the key, or the repo and SHA, agree.
  - `Mismatch`: there is a candidate, but it does not agree.
  - `Ambiguous`: more than one candidate. The plugin does not guess.
  - `Not linked`: not enough evidence yet.

## Views: Inbox, Board, Sprint, Backlog, and Activity

- **Inbox**: open and recently done (last 7 days) tickets assigned to the token's user across **Kerjan**, **Jira Cloud**, **Linear**, and **GitHub Issues**. Each row shows the source icon and source name, key, title, status, `Assigned to` / `Created by` (omitted when unknown), updated time, and unread marker. Four filter buttons on top show counts for **In progress**, **Review**, **To do**, and **Done (7d)** computed from the same source-filtered list.
- **Board**: columns **To do**, **In progress**, **Review**, **Done**, plus any custom status keeping its real name (with a quick **Status** menu on cards when **Allow ticket updates** is on). Includes a source selector, sprint/cycle selector where supported, and **Assigned to me** toggle (default on). Wide panels show side-by-side scrolling columns; narrow panels show a column switcher. Without a sprint selected, Kerjan Board shows tasks only.
- **Sprint**: picker for sprints and Linear **Cycles**, dates, goal, full-sprint `done / total` progress bar, and tickets grouped by status (defaults to the active sprint with the most of your open tickets, otherwise the newest active sprint).
- **Backlog**: tickets in no sprint and not done (**Assigned to me** defaults off). GitHub Issues appear in **Inbox** and **Board** only; Sprint and Backlog note which sources support them.
- **Search every ticket**: **Inbox**, **Board**, **Sprint**, and **Backlog** include a read-only search bar (`delivery.searchTickets`) that searches any readable ticket across **Kerjan**, **Jira Cloud**, **Linear**, and **GitHub Issues** (any assignee, status, age, or sprint). On **Inbox**, loaded matches appear first followed by **All tickets** without duplicates; on **Board**, **Sprint**, and **Backlog**, results replace the view until cleared (clear button or `Escape`), restoring the saved scroll position. **Activity** keeps filtering activity only. Searches wait 350 ms after typing (minimum 2 characters, or a bare number / exact key), cap at 50 rows, never add tickets to Inbox, unread marks, notifications, or storage, and keep open searched tickets across refreshes.
  - **Kerjan**: builds a lazy, memory-only 5-minute index by `kind` (`task`, `story`, `epic`) when the schema advertises `kind`, respects configured project scope, checks exact keys directly with `get_ticket`, and searches **key and title only** (not description or comments). Partial failures still show loaded kinds with a clear notice.
  - **Jira Cloud**: `POST /rest/api/3/search/jql` scoped to configured projects with JQL-escaped strings (`summary` / `text`); exact keys and bare numbers (up to 10 configured projects) are read directly with `GET /rest/api/3/issue/{key}`. Jira ignores common English words such as `"update"` or `"user"` in text search, so searching for only such a word can return nothing.
  - **Linear**: `searchIssues` GraphQL query with variables and configured team filter.
  - **GitHub Issues**: `GET /search/issues` scoped with `is:issue`, `repo:` qualifiers, and quoted search terms (respecting GitHub search rate limits).
  - **Demo mode**: searches synthetic demo tickets locally with no network access.
- **Activity**: the live event stream (comments, status changes, merge requests/PRs showing `source → target` branches, notes, builds) with search, filters (`All`, `Unread`, `Following`, `Kerjan`, `GitLab`, `Jenkins`, `Jira`, `Linear`, `GitHub`), notifications, Unlinked items, **Mark all as read**, and the unread count badge. Plain repeating `ticket` events are excluded.
- Board, Sprint, and Backlog load on demand (never on every poll), use a 60-second in-memory cache bound to URL, token, and scope, are never persisted to storage, and cap large results with an explicit `Showing N of M tickets.` notice. Jira and Linear field names follow the Jira Cloud REST API v3 (`/rest/api/3/field`, `com.pyxis.greenhopper.jira:gh-sprint`, `assignee = currentUser()`, `openSprints()`, `sprint IS EMPTY`) and Linear GraphQL API (`IssueFilter.assignee.isMe`, `cycles` with `startsAt`, `endsAt`, `completedAt`, `description`, `isActive`).
- **Ticket detail**: opening a ticket from Inbox, Board, Sprint, Backlog, or Activity loads the full description and all comments (oldest first, with author and date/time, line breaks kept) via read-only `delivery.getTicketDetail` for **Kerjan**, **Jira Cloud**, **Linear**, and **GitHub Issues**. Full text and comments are never saved to disk (bounded in-memory cache only, up to 10 comment pages / 200 comments / 512 KiB per ticket with an explicit **Open in &lt;source&gt;** notice if capped). The **Add a comment** box sits directly below the comments (with a shortcut to Settings when **Allow ticket updates** is off, and read-only guidance on GitHub). The **Edit ticket** form stays closed behind an **Edit ticket** button until clicked, and closing it with **Cancel** keeps any unsaved draft. Under the title, the detail shows **Assigned to** and **Created by** names from the same read-only request (**Unassigned** when the source says the ticket has no assignee; a name the source does not give is left out).
- **Follow**: a button on a ticket to follow its changes. Activity from followed tickets is marked under the `Following` filter.
- **Related chat**: chat or workspace links already connected to a ticket. A link is created only after Orca confirms the send, and it is shown with proof of the message ID. The **Select target** button here opens the send flow for the same ticket.

The panel adapts to widths from 320 to 820 px (and wider) and supports light and dark themes. On wide panels the detail pane starts closed so the list uses the full width; click a ticket or event (or jump from a notification) to open it, and close it with the **Close details** (`×`) button or `Escape` (not while typing in a field or when a menu or dialog is open). Narrow panels keep the **Back** button instead of **Close details**. Polls never reopen or close the pane, and choosing any tab (including the active tab, by click or arrow keys) closes the detail pane to show that tab's list or board.

## Send to Orca (Manual)

Nothing is sent automatically. The flow:

1. Select an activity or ticket, then choose **Send to Orca**.
2. Choose a **Bot** or an **Agent**:
   - **Bot**: choose a bot, then choose an active chat (closed chats are hidden), `Home Chat` (only if chosen explicitly), or `New chat`.
   - **Agent**: choose an installed agent and a workspace. The name, host, branch, and path are shown before sending.
3. Choose the **instruction** and the context to include. Redacted log excerpts are off by default.
4. **Review message**. The message can be edited before it is sent.
5. **Send**. The send button is locked after a click to prevent duplicate sends. If the result is uncertain (for example, a timeout), the plugin marks it as uncertain and **does not retry automatically**.

### Limits for bot sends without a sender, and Copy prompt

On Orca 1.4.316, `orca bot chats new` is not available yet. The plugin worker also does not always have a sender identity (`ORCA_AGENT_SESSION_ID` or `ORCA_TERMINAL_HANDLE`). In that case `orca orchestration send` is rejected with `no_active_sender_terminal` for **every** bot mode (active chat, Home Chat, and new chat).

The plugin detects this condition **before** it runs the CLI, so:

- the send is blocked with a clear reason,
- Home Chat is not changed and no target is guessed,
- the plugin does not claim the message was sent,
- the **Copy prompt** button copies the message body so you can paste it yourself.

The `orca agent send` path is deliberately **not** used. That CLI only accepts the message body as an argument (argv), so the message could appear in process lists and logs.

The plugin calls the Orca CLI with `execFile`, without a shell. Arguments are separated, and the message body is sent through stdin (`--body-file -`).

## The agent:launch Permission

`agent:launch` is used **only** when you choose Agent mode and press **Send**. The plugin does not launch agents in the background, does not launch them during polling, and does not launch them without your action. Agents only run in the workspace you choose, either local or over SSH.

## Storage and Privacy

- **Tokens** are stored through Orca's `secrets:own` (the plugin's own encrypted secret store, protected by the OS keyring). The six secret names are `kerjan.token`, `gitlab.token`, `jenkins.token`, `jira.token`, `linear.token`, and `github.token`. The plugin checks `secrets.protection()` and refuses to store a token if no keyring is available. Tokens are never written to a settings file or to ordinary storage.
- **Non-secret settings** (interval, URLs, scopes, demo mode, and other options) are stored through `settings:own`.
- **State** (activity, ticket links, read status, and deduplication IDs) is stored through `storage:own` in two separate spaces, `live` and `demo`. Size is limited: panel messages are capped at about 256 KiB and panel results at 1 MiB.
- **Redaction**: tokens, Authorization headers, credentials in URLs, and private keys are removed before data is shown or stored. Error messages are also limited and redacted.
- **Update check**: when **Check for new versions** is enabled (default on, disabled in Demo mode), the worker sends one unauthenticated `GET https://api.github.com/repos/oddieradhie/orca-delivery-desk/releases/latest` request after startup and then at most once every 24 hours across restarts. No token (not even a saved GitHub token), user data, or project data is sent — only `Accept: application/vnd.github+json` and a generic `User-Agent: delivery-desk` header. Only the last check timestamp and found version are stored (`deliveryDesk.updateCheck.v1`). Delivery Desk never downloads or installs updates; Orca handles installation. Turn it off in **Settings** → **Mode & safety options** → **Check for new versions**.
- Other than that optional update check, the plugin does not send data to any service other than the sources you configure and the local Orca CLI.

## Troubleshooting

| Symptom | Likely cause | Action |
|---|---|---|
| Token rejected, keyring warning | The OS keyring is not available or not unlocked | Enable the OS keyring, then save the token again. |
| Source shows an error in the footer | Wrong token, wrong URL, or the service is rate limiting | Check the URL and scope. The plugin retries with backoff. |
| `approval_required` during install | The plugin asks for permission to run code | Review the permissions and fingerprint, then repeat with `--approve` only if they match. |
| Send blocked with `no_active_sender_terminal` | The worker has no sender identity, or Orca does not support `bot chats new` yet | Use **Copy prompt** and paste into your chat. |
| URL rejected | HTTP without the matching opt-in flag, non-literal or non-RFC1918 address, cloud endpoint over HTTP, or credentials in the URL | Use `https://` (preferred), or for configurable sources on a trusted network enable **Allow HTTP for private networks** with a literal RFC1918 IPv4 address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`). Remove any username or token from the URL. |
| Orca CLI not found | The CLI location is not on PATH | Set `ORCA_CLI_COMMAND` to the location of the Orca CLI. |
| Link shows "target not confirmed" | The Orca receipt does not include a matching chat ID | Check the target chat in Orca. The plugin does not treat it as sent. |

## Updating

Orca installs plugin updates from its catalog automatically by default, or you can check manually via **Orca Settings** → **Plugins** → **Delivery Desk** → **Check for update**. When a newer plain `vX.Y.Z` release is found on GitHub, Delivery Desk shows a quiet **Update available** mark in Settings (with a **What's new** link built strictly from that version) and a small dot on the Settings header button, with no notifications or pop-ups.

```bash
orca plugin list --json            # see the installed ID and version
orca plugin update <ID>            # or: orca plugin update --all
```

If an update adds permissions, Orca asks for approval again with a new fingerprint.

Versions and the change history are in [CHANGELOG.md](./CHANGELOG.md).

## Development and Testing

There are no npm runtime dependencies and no build step. The `devDependencies` (`typescript`, `@types/node`) are only for `npm run typecheck`, which uses the official Orca types in `.orca/types`.

```bash
npm test                              # synthetic tests (no external network)
orca plugin validate . --json         # validate manifest and structure
orca plugin inspect . --json          # permissions and content hash
orca plugin check . --json            # validation and panel check
git diff --check                      # whitespace and line endings
```

- `npm test` includes unit tests for security, correlation, providers, polling, the Orca bridge, and the worker, plus panel interaction tests in Chromium headless. Chromium tests are skipped if `chrome-headless-shell` is not found. Set `CHROME_HEADLESS_SHELL` to use a different location.
- `orca plugin types`, `orca plugin test`, and `npm run typecheck` need an Orca runtime package with `resources/plugins/declarative`. On a host without that package, these commands fail.

### Verification limits

- Tests in the repository run with **synthetic data** and **Chromium headless** using a mock `window.orca` injection.
- **Not yet** tested on a real Orca Desktop. Installation, approval, and interaction in Orca Desktop need to be checked on your computer.
- Real sending to a bot or agent has not been tested in this release.

## Repository Layout

- `orca-plugin.json`: manifest v2 (`id: delivery-desk`, `version: 0.3.10`).
- `src/protocol.ts`: data contract, version, and request/event types.
- `src/worker.ts`: worker entry, panel handlers, polling, and status bar.
- `src/core/`: redaction and security, correlation, polling coordinator, separate storage, work views, optional ticket writes (`ticketWrites.ts`), demo dataset, and the Orca bridge.
- `src/providers/`: safe HTTP helper and read-only polling clients for Jira, Linear, GitHub, Kerjan, GitLab, and Jenkins.
- `src/panel/`: HTML, CSS, and JS interface.
- `tests/`: synthetic fixture tests.
- `assets/screenshots/`: plugin page cover and high-resolution demo screenshots.
- `scripts/generate-screenshots.mjs`: zero-dependency script to regenerate `assets/screenshots/` via `chrome-headless-shell`.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to report issues, run tests and plugin checks locally, and submit pull requests against `main` (real-account testing for Jira and Linear is especially welcome).

## License

[MIT](./LICENSE)
