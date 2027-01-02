# Changelog

All notable changes to **Delivery Desk** are recorded in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.3.10] - 2027-01-02

### Changed
- **Clearer notification titles**: one new activity shows the ticket key and event title as the title (for example `DEMO-1 · Status: Waiting for customer`), and the body shows the short repo and author, leaving out a missing or repeated part. Without a ticket the title is the event title alone. Several new activities show `N new activities` as the title, and the newest one as the body. The title no longer says "Delivery Desk". Ticket keys never lose their start: long text is cut at the end. Jira and Linear keys show without the `JIRA:` or `LINEAR:` prefix, and an encoded Jenkins repo shows its decoded last part.
- Bumped version to **0.3.10** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`.

### Fixed
- **One notification for a new Jira or Linear ticket**: a "Ticket updated" event that arrives together with its ticket's "New ticket" is kept in the history as read and does not notify. Later updates still do, and so does the first update of a ticket you created yourself.
- Shortened text no longer ends in half of an emoji.

## [0.3.9] - 2027-01-02

### Fixed
- **No false "Correlation mismatch" after a merge**: a build that runs on the merge or squash commit now matches its MR. GitLab MRs carry `merge_commit_sha` and `squash_commit_sha`; a GitHub PR carries its merge commit only once merged (a test merge before that is not used). A build matches when its SHA is the MR head or one of these extra SHAs. Extra SHAs belong to one MR, and they are stored and trimmed like the other SHAs.
- **Encoded repo in a Jenkins multibranch job**: a job folder segment such as `demo-group%2Fbackend%2Fdemo-api` (also double encoded) names that repo, and a Jenkins build with it matches the MR or ticket repo. Plain repo paths compare as before, and invalid encoding names no repo.
- **Tickets with several MRs**: a build is checked against every MR of its ticket. One MR that matches both repo and SHA clears it; otherwise the closest MR is named (same repo first, then the newest). The ticket still shows its newest MR, and the result does not depend on event order.

### Changed
- Bumped version to **0.3.9** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`.

## [0.3.8] - 2027-01-01

### Added
- **Build stages and failure excerpt**: opening a Jenkins build (Activity build detail and the ticket build step) now shows its stages with readable status text and duration, bounded to 30 stages with the hidden count. For a **FAILURE** or **UNSTABLE** build it shows the last 20 non-empty log lines: first from the last failed stage, otherwise the tail of the console log, with a label saying which. Added `delivery.getJenkinsBuildInsight {eventId}` (read-only GET/HEAD, one 20 s deadline, the job and build come from the stored event, never from the panel). It runs only when a build is opened or, for a running build, about every 5 s while it stays open and visible.
- Stage and log text is escaped, ANSI and control characters are stripped, and the saved token is redacted. The excerpt is not stored, and not added to agent prompts or notifications.
- Demo mode shows synthetic stages and one synthetic failure excerpt with no network.
- **Assignee and creator in the open ticket**: the ticket detail shows one line under the title, **Assigned to <name> · Created by <name>** (or **Unassigned**), from the same detail request. Kerjan maps `assignee_id`/`created_by` through its member list, Jira uses assignee and creator (falling back to reporter), Linear uses assignee and creator, and GitHub lists up to three assignees then `+N`. Names are sanitized, an id missing from the member list is never shown, and the row's values are used until the detail loads. After an assignee change through Edit ticket the detail reloads and shows the new name. While the names are not known yet the line keeps its space, so the text below it does not move when they arrive. At 320 px a long name can still wrap to a second line.

### Fixed
- The shared redaction helper no longer turns an already redacted `token=[REDACTED]` into `[REDACTED]]`, and it skips only the exact marker.
- The excerpt comes from the first failed stage that has log text, not the last FAILED stage (skipped stages can be marked FAILED too).
- One Jenkins section per detail: the opened build card wins, and the ticket build step shows it only when no build card does. Stage and excerpt scroll, focus and text selection survive a refresh and a normal poll redraw.
- A refresh error keeps the last good stages and shows Try again; a running build keeps refreshing with a longer delay. Try again never overlaps a request in flight.
- Leaving a build for another item drops its state, so a stale reply or "In progress" state is not reused.
- A large log no longer fails on Content-Length for HEAD or the bounded read. With an unknown size the excerpt is labelled as the start of the log.
- "Open full log" is built from the configured base URL, even behind a proxy.

### Changed
- Bumped version to **0.3.8** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capability, permission, or storage key; stored state and event ids are unchanged.

## [0.3.7] - 2026-12-29

### Added
- **Start a Jenkins build from the panel ("Build now")**: added optional **Folders where builds can be started** (`jenkinsBuildFolders`, empty = off by default) using whole-segment, case-sensitive path matching. Added `delivery.getJenkinsBuildForm` (reads job path strictly from the stored event, verifies allowed folders and username/token binding, refuses folders/multibranch projects/disabled jobs/unsupported parameter types without exposing password defaults, and returns a 10-minute single-use `formId`) and `delivery.startJenkinsBuild` (re-verifies settings/binding/expiry, validates exact parameter names and values, consumes `formId` before sending a single non-retried POST to `{base}/job/.../build` or `buildWithParameters`, handles `timeout`/3xx/5xx as `"Jenkins did not confirm the build. Check Jenkins before you try again."`, parses numeric queue IDs from `Location` regardless of origin, polls `{base}/queue/item/{id}/api/json`, suppresses `"started/running"` notifications for the user's own triggered build while notifying its final result, and simulates locally in Demo mode).
- **Build now dialog**: added **Build now** on allowed Jenkins build event cards and ticket build steps, showing the full decoded job path, branch, running warning, escaped plain-text parameter descriptions (`Boolean`, `Choice`, `String`, `Text`), **Cancel** focused first, **Escape** closing and restoring focus, **Enter** disabled in text fields, production path warning requiring typing the job name, auto-refresh survival, and 320 px responsiveness.

### Changed
- Updated Jenkins permissions/safety wording in `orca-plugin.json`, `package.json`, `src/panel/app.js`, and `README.md` to reflect optional manual builds in allowed folders (`Job/Build` permission).
- Bumped version to **0.3.7** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capabilities; grants are unchanged from v0.3.6.

## [0.3.6] - 2026-12-29

### Fixed
- **Jenkins folder scope discovery and console log fetching**: built every child folder and console log URL from the configured Jenkins base URL and validated job path (rejecting `.` / `..` / traversal segments, keeping `%2F` branch names as `%252F`, preserving base path prefixes such as `/jenkins`, and keeping Jenkins-returned URLs only for **Open source**). Increased folder walk depth to 8 levels with concurrency 4, a 60-request cap per poll, deduplication across overlapping scopes, and sorting to keep the 40 most recent builds (fetching log tails only for kept builds). Added plain notices for failed child folders (keeping previously shown builds in the failed folder via prefix matching in the poller), request/job caps, and empty scopes, while propagating 401/403/429 errors as before. Added `jenkins:scope:` baseline tracking so upgrading from v0.3.5, restarting, or adding a scope never triggers a notification burst for old builds.

### Changed
- **Show source and target branches on merge requests**: added optional `sourceBranch` on `ActivityEvent` and `TicketRecord.mr` (populated from GitLab MR and GitHub PR events and their notes/reviews, redacted and clipped to 160 characters in storage without changing event IDs, subtitles, or ticket matching). Activity rows, event cards, and ticket activity steps now display `source → target` (shortening the source branch in list rows while keeping the target visible, wrapping full names in the open detail pane, exposing screen-reader `"from X to Y"` text, escaping all names, and matching both branches in Activity search). Old saved events without `sourceBranch` keep their previous text. Bumped synthetic demo dataset to version 4 to add `sourceBranch` additively to demo MRs/PRs without altering existing timestamps, unread flags, follows, or links.
- Bumped version to **0.3.6** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capabilities; grants are unchanged from v0.3.5.

## [0.3.5] - 2026-12-28

### Added
- **Search every ticket across connected sources**: added read-only `delivery.searchTickets` and a search bar on **Inbox**, **Board**, **Sprint**, and **Backlog** (**Activity** continues to filter activity only). Searches any ticket the connected account can read across **Kerjan** (lazy 5-minute memory-only index loaded by kind `task`/`story`/`epic` to stay under the 4 MiB limit, direct `get_ticket` for exact keys, key and title only with project scope respected and partial-load notices), **Jira Cloud** (`POST /rest/api/3/search/jql` for escaped `summary`/`text` inside configured projects, with parallel `GET /rest/api/3/issue/{key}` for exact keys and bare numbers across up to 10 projects; common English words like `"update"` or `"user"` are ignored by Jira text search), **Linear** (`searchIssues` GraphQL query using variables and configured team filter), and **GitHub Issues** (`GET /search/issues` with `is:issue`, `repo:` qualifiers, and quoted tokens). Ranks exact key, bare numeric suffix, key prefix, title match, then newest (capped at 50 rows with `"Showing 50 of N"` when known). Uses a 350 ms debounce, stale-response epoch guards, keyboard navigation, polite status/error states with **Retry**, Demo-mode local search, hides **Follow** when an open ticket is outside the snapshot (including frozen detail panes after a poll drops it), and never writes to Inbox, events, unread marks, notifications, or storage. Open searched tickets survive auto refresh.

### Fixed
- **Auto refresh preserves reading position and selection**: background snapshots and detail reloads now patch header, tabs, footer, lists, and the open ticket detail in place instead of replacing `#base.innerHTML`. Unchanged sections and unchanged comments keep their exact DOM nodes (preserving text selection and open controls), `.detailbody` and list views restore scroll position by anchor element offset when items or descriptions change above the reader, the `"Refreshing…"` label keeps a reserved slot so it does not shift layout, and a polite `aria-live="polite"` `"1 new comment"` / `"N new comments"` button appears when new comments arrive outside the viewport (scrolls to them on click and disappears once visible or closed). Also triggers one detail reload when a new comment event arrives for the open ticket without an `updatedAt` bump, without looping.
- **Board, Sprint, Backlog, and Send to Orca rejected with `"input: Invalid input"`**: normalized panel request payloads to strict plain JSON inside the shared `req()` helper in `src/panel/app.js` (dropping `undefined` object properties, leaving `input` undefined when omitted, and leaving `options` with `AbortSignal` untouched). Previously `delivery.getWorkView` sent `sprintId: undefined` and `delivery.sendToOrca` sent several `undefined` fields, which Orca's strict `z.json()` validator rejected before reaching the worker.
- **Strict JSON request validation in tests**: reused `findNonJsonPath` from `tests/helpers/mockWorker.ts` in both `mockWorker.request()` and the Chromium test bridge (`makeInjection`) to reject non-JSON request inputs with `"input: Invalid input"` before serialization.

### Changed
- Bumped version to **0.3.5** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capabilities; grants are unchanged from v0.3.4.

## [0.3.4] - 2026-12-26

### Changed
- **Readable status names everywhere**: added one shared status display rule (`formatStatusLabel` / `formatStatusSuffix` / `formatFieldLabel` in `src/core/ticketStatus.ts`, mirrored in `src/panel/app.js`) that formats machine-style statuses (`in_progress` / `in-progress` / `INPROGRESS` → **In progress**, `todo` / `to_do` → **To do**, `not_started` → **Not started**, `waiting_for_customer` → **Waiting for customer**, `NOT_BUILT` → **Not built**, `action_required` → **Action required**, keeping **QA**, **UAT**, **PR**, **MR**, **CI** capitalized) while leaving human-written names (such as `"In Review"`, `"Menunggu Klien"`, `"QA di Staging"`) and free text (titles, descriptions, comments, and status notes with identifiers like `tenant_id` or `not_found`) untouched. Applied across rows, cards, Board custom columns (deduplicating raw spellings of the same status), detail and ticket activity badges, History, event cards, status selects and quick menu, feedback messages, GitHub Actions conclusions, Jenkins build results (including title suffixes), Kerjan history field names (`story_points` → **Story points**, values unchanged), desktop and in-panel notifications, and Send to Orca drafts. Stored ticket states, API calls, status IDs, bucket mapping, tones, bindings, event IDs, and conflict checks stay raw; search matches both raw and readable forms; upgrades from v0.3.3 are silent and pre-upgrade stored status texts display cleanly before the next poll.
- **Demo mode raw values**: updated synthetic `DEMO-101` (`in_progress`) and `DEMO-104` (`not_started`) and added a raw Kerjan status history event (`todo → in_progress`) with a free-text note containing `tenant_id` and `not_found`.
- Bumped version to **0.3.4** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capabilities; grants are unchanged from v0.3.3.

## [0.3.3] - 2026-12-26

### Fixed
- **Failed ticket detail reload stays visible without retry loops**: when an open ticket receives a newer `updatedAt` (or is reloaded after sending a comment) and the reload fails, the previously loaded description and comments stay on screen with a single warning line above them stating the ticket could not be refreshed and may be out of date, the reason, and a **Retry** button. No automatic retry happens for the same `updatedAt`; a still newer `updatedAt`, **Retry**, a token or source change, or reopening the ticket tries again. Drafts, focus, caret, and scroll position stay intact when the line appears or disappears. When a comment was sent and the reload failed, the confirmation stays visible and the comment box stays empty.
- **Unloaded comment controls show Retry**: when comment controls are missing and not loading, the panel now displays `"Comment controls are not loaded."` with a **Retry** button instead of leaving **Send comment** silently disabled.

### Changed
- Bumped version to **0.3.3** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests. No new manifest capabilities requested; grants are unchanged from v0.3.2.

## [0.3.2] - 2026-12-26

### Changed
- **Full ticket description and all comments in ticket detail**: opening a Kerjan, Jira Cloud, Linear, or GitHub issue now loads the complete description and all comment pages (oldest first, with author display names, date/time, and line breaks preserved; Jira ADF renders lists, line breaks, links, and mentions cleanly) via read-only `delivery.getTicketDetail`, kept only in a bounded in-memory cache (never persisted to disk, never fetched during polling). Safety caps (10 pages / 200 comments / 512 KiB) surface an explicit notice with **Open in &lt;source&gt;**. Placed **Add a comment** directly below the comments (with an **Open Settings** hint when updates are off and read-only notice for GitHub), hid the edit/status form behind an **Edit ticket** toggle (closed by default, **Cancel** keeps unsaved drafts, removed **Load controls**), suppressed redundant ticket/comment activity cards (highlighting and scrolling once to a clicked comment event), and preserved comment/edit drafts, focus, caret, and scroll across polls, broadcasts, and reloads. Enriched synthetic Demo ticket details and regenerated screenshots that show the detail pane (`cover.png`, `04-ticket-detail.png`, `05-ticket-updates.png`). No new manifest capabilities requested; grants are unchanged from v0.3.1.
- Bumped version to **0.3.2** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/ticketDetail.ts`, `src/core/ticketWrites.ts`, `src/core/workViews.ts`, `src/panel/index.html`, `src/panel/app.js`, `README.md`, and tests.

## [0.3.1] - 2026-12-26

### Added
- **Quiet "Update available" mark**: when **Check for new versions** (`checkForUpdates`, default `true`, disabled in Demo mode) is enabled, the worker makes one unauthenticated `GET https://api.github.com/repos/oddieradhie/orca-delivery-desk/releases/latest` request after startup and then at most every 24 hours across restarts (short timeout, 64 KiB cap, no redirects, no token, no user/project data, generic `User-Agent: delivery-desk`). Accepts only plain non-draft, non-prerelease `vX.Y.Z` tags newer than the running version, builds the **What's new** link strictly from the version, stores only `lastCheckAt` and `latestVersion` (`deliveryDesk.updateCheck.v1`), fails silently without affecting source health, and shows a small dot on the header Settings button plus the update note inside Settings (no notifications, unread count, or pop-ups). No new manifest capabilities requested.

### Changed
- **Refreshed plugin page cover and screenshots**: regenerated `cover.png` and six gallery screenshots (`01-inbox.png`, `02-board.png`, `03-sprint-backlog.png`, `04-ticket-detail.png`, `05-ticket-updates.png`, `06-settings.png`) from the final v0.3.x panel in synthetic Demo mode via `scripts/generate-screenshots.mjs`, replacing the v0.2.2 images (removed stale `03-send-preview.png` because Orca's manifest allows at most 6 screenshots). Updated `cover.png` copy to remove `"READ-ONLY"` and cover tickets, sprints, merge requests, and builds, and updated `06-settings.png` to show all sources collapsed on the left and Kerjan expanded on the right.
- **Documentation & version bump**: updated `README.md` with the new image list/captions, corrected Kerjan's "My tickets only & ordering" section to match the actual `whoami` failure handling, ticket limits (`200` open, all recent done within 7 days, `20` older done, `300` stored), and v0.3.0 upgrade baselines (`kerjan:detail:*` + `capBaselineScopes`, `seenUpTo`, and Jira/Linear `v030:ticket-ids`), removed outdated read-only wording for Board and Kerjan, and bumped version to **0.3.1** across `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/core/workViews.ts`, `src/core/ticketWrites.ts`, `src/panel/index.html`, `src/panel/app.js`, and tests.

## [0.3.0] - 2026-12-26

### Added
- **Optional ticket updates (Part D, opt-in)**: added `allowTicketWrites` (**Allow ticket updates**, default `false`) in Settings → Mode & safety options for **Kerjan**, **Jira Cloud (Beta)**, and **Linear (Beta)**; **GitHub**, **GitLab**, and **Jenkins** stay read-only. Supports status changes (detail view plus quick Status menu on Inbox rows and Board cards; Kerjan tasks only with final Done confirmation and assignee rules; Jira transitions warning when extra fields are required; Linear non-canceled team workflow states), plain-text comments (Jira ADF), and edits (title, description, estimate, assignee; Kerjan partial-save reporting across `update_ticket`, `set_estimate`, `set_assignee`; Jira editmeta checks and rich-ADF edit protection; Linear team estimation check). Enforces concurrent-edit conflict detection, bound URL/token validation, per-ticket in-flight lock, no automatic write retries, clear HTTP 401/403/404/409/422/429 messages, timeout `"The result is unknown, check the ticket."`, draft persistence across polls/tabs, dirty-form leave confirmation, zero unread/notification noise from own writes, and fully local demo mode.

### Fixed
- **List scrolling above 614 px width**: added `grid-template-rows: minmax(0, 1fr)` on `.page` and `min-height: 0` on `aside` in `src/panel/styles.css` so the Inbox and Tickets lists scroll properly and never clip behind the footer on wider panels.
- **Kerjan tickets filtered to the current user**: when the MCP server advertises both `whoami` and a numeric `assignee_id` argument on `list_tickets`, Delivery Desk calls `whoami` (no arguments), caches only the numeric `id` in memory bound to the URL and token (cleared when either changes), and passes `assignee_id` to `list_tickets`. If neither is advertised or `whoami` fails (excluding HTTP 401, which remains an authentication error), unfiltered polling continues with a notice explaining that tickets are not limited to the user. Before the 20-ticket cap, canceled tickets (`canceled_at`) are dropped and the remainder are sorted (`in_progress`, `todo` and other open states, `done`; newest `updated_at` first, falling back to highest numeric `id`). Upgrading from v0.2.4 removes other users' stored tickets and events on the first successful poll, reconciles unread counts, avoids notification bursts for newly listed tickets via a per-assignee baseline scope, and preserves explicit user follows.

### Changed
- **Inbox, Board, Sprint, Backlog, Activity views**: replaced the old two-tab layout with a full-width 5-tab bar (icon above label at 340 px) featuring:
  - **Inbox**: open and recently done (7d) tickets assigned to the token owner from Kerjan, Jira (`assignee = currentUser()`), Linear (`assignee.isMe`), and GitHub Issues (`GET /user` + `assignee`), with source icon + name, `Assigned to` / `Created by`, and clickable status count filters (**In progress**, **Review**, **To do**, **Done (7d)**).
  - **Board**: **To do**, **In progress**, **Review**, **Done**, plus custom status columns keeping their real names, with source selector, sprint/cycle selector, **Assigned to me** toggle (default on), side-by-side scrolling columns on wide panels and column switcher on narrow panels.
  - **Sprint**: active sprint/cycle picker (Linear labelled **Cycle**), dates, goal, full-sprint `done / total` progress bar, and grouped tickets.
  - **Backlog**: un-sprinted non-done tickets with **Assigned to me** toggle (default off). GitHub Issues appear in Inbox and Board only.
  - **Activity**: comments, status changes, merge requests/PRs, reviews, and builds (plain repeating `ticket` events excluded), with unread count badge moved here.
  - Board, Sprint, and Backlog load on demand via `delivery.getWorkView` with a 60 s in-memory cache bound to URL, token, and scope (never persisted), stale-response guards, slim rows capped under Orca's 900 KB / 8,500 object limits with explicit `"Showing N of M tickets."`, and per-source error/off/unconfigured banners with **Check** or **Open settings**.
- **Real Kerjan payload fixes**: computed `updatedAt` strictly from the newest of `updated_at`, `done_at`, comments, history, and `created_at` (never `Date.now()`); read top-level `comments`/`history` from `get_ticket` envelopes; parsed `history` by `field` (skipping `created`, formatting `status`, `assignee`, and other fields cleanly while keeping `kerjan:status:KEY:<id>` stable); resolved `author_id`/`actor_id` via `list_members` (fallback `Unknown`); made temporary `whoami` failures error with backoff while preserving previous tickets (unfiltered fallback only when not advertised); kept every ticket done in the last 7 days by `done_at` (capping only older done tickets at 20); translated leftover Indonesian labels (`Tim`, `Perubahan:`, `Pemicu:`); raised `MAX_TICKETS` to 300 trimming done/oldest first; removed duplicate `kerjanUrlChanged` in `src/worker.ts`.
- **Next-check countdown staying at `0 s`**: scheduled the next poll timer before broadcasting `delivery.changed` across initial load (`loadAll`), full polls, demo polls, failed polls, and expired single-source checks so panels fetching state immediately after `delivery.changed` always receive the new `nextPollAt` (even when `statusBar.update` is slow) without scheduling duplicate timers. The panel now shows `Paused` only when polling is actually paused (`Pending` when unpaused without a schedule) and performs a single background state refetch if the countdown stays at `0 s` for 3 seconds while idle.
- **Settings accordion**: each general group (**Polling**, **Mode & safety options**) and each of the six sources is a collapsible section starting collapsed, with **Expand all** / **Collapse all** buttons at the top. Collapsed source headers show icon, name, Beta badge (Jira/Linear), On/Off state, color+text connection status (never "Connected" before a successful check/poll), unsaved-changes badge, and a sibling **Check** button. Failing Save, Check, or token actions auto-expand the affected section and scroll the error into view. Open/closed state, drafts, typed tokens, and discovery selections survive in-place refreshes and polls without adding a stored setting.
- **Ticket people data model** (no UI yet): added optional `assignee` and `creator` display names on `TicketRecord`, redacted, bounded, never emails, and omitted when unknown, across Kerjan (via schema-advertised `list_members` cached in memory with the same URL+token binding as `whoami`), Jira Cloud, Linear, and GitHub. Existing stored tickets without these fields continue to load unchanged.
- Updated `orca-plugin.json` `kerjanEnabled` description and `README.md` Kerjan section to list `whoami` alongside `list_tickets` and `get_ticket`.
- Bumped version to **0.3.0** in `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/panel/index.html`, `src/panel/app.js`, and `README.md`.

## [0.2.4] - 2026-12-26

### Fixed
- **GitLab implicit group retention on 403**: when an unprefixed group path (for example `parent/subgroup`) returns HTTP 403 on its project lookup after a restart, known member projects' events, unread state, and baselines are now retained just like on HTTP 404 (without issuing a group lookup on 403, excluding numeric IDs, and not matching sibling paths sharing only a name prefix such as `parent/subgroup-other`).

### Changed
- Updated `README.md` to state that Delivery Desk is published to the Orca catalog (<https://orca.dev/plugins/oddieradhie/orca-delivery-desk>).
- Bumped version to **0.2.4** in `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/panel/index.html`, `src/panel/app.js`, and `README.md`.

## [0.2.3] - 2026-12-25

### Fixed
- **Strict JSON-safe worker boundary**: all `orca.panels.handle` answers, `orca.panels.post` payloads, and `storage.set`/`settings.set` writes pass through `toJsonSafe` so `undefined` object properties and non-finite numbers never cause Orca's Zod `z.json()` validator to reject panel responses (`answered with a non-JSON value`).
- **Mock host strictness**: `tests/helpers/mockWorker.ts` now rejects non-JSON panel answers, posts, storage writes, and settings writes using Orca's exact error message.
- **Visible panel errors**: rejected requests from any action (including **Save settings**, **Save token**, and **Delete token**) now show a clear error message inside the Settings drawer and toast while keeping the draft and typed token intact, with typed tokens redacted from error text and no unhandled rejections.
- **OS keyring recovery without restart**: reopening **Settings**, `delivery.getState`, `runPoll`, and `delivery.pollProvider` now re-check `secrets.protection` when unavailable, unlocking **Save token** as soon as the keyring returns while still refusing secret writes while unavailable.
- **Settings and layout fixes**:
  - A user who never saved a token and hits a keyring error on first start sees the keyring error only while the keyring actually throws, and shows `"token is not saved"` once a working keyring returns `null` with no prior token evidence.
  - Added `overflow: hidden` to `.page` in `src/panel/styles.css` so rows cannot overlap the footer above 614 px width.
  - Reused the open `.drawer` DOM node on in-place refreshes (`openDrawer`) so the slide animation plays only when a drawer first opens, preserving outer scroll, inner discovery list scroll, keyboard focus, and typed values. Ticking GitLab project or GitHub repo checkboxes updates only the count and Apply button label in place without replacing the drawer.
  - **Apply selection** for GitLab and GitHub now labels the button with the selected count (`Apply N selected`), shows the applied/no-selection message immediately beside the Apply button, updates the scope field in place without losing scroll or focus, and `delivery.updateSettings` no longer silently swallows refused `orca.settings.set` calls (returning a clear error naming the setting and suggesting `group:<path>` when `gitlabProjects` exceeds Orca's 10,000-character limit).
- **Automatic GitLab path-to-group fallback**: unprefixed path entries (such as `parent/subgroup`) are looked up as a project first and fall back to a group lookup strictly on HTTP 404 (never for numeric IDs, explicit `group:` entries, or 401/403/429/5xx/timeouts). Resolved types are cached and cleared on URL, token, or scope changes (re-resolved if the cached type later returns 404), and implicit and explicit forms share the same baseline scope key. `group:` remains optional for paths and is still supported.

### Changed
- Bumped version to **0.2.3** in `orca-plugin.json`, `package.json`, `src/protocol.ts`, `src/panel/index.html`, `src/panel/app.js`, and `README.md`.

## [0.2.2] - 2026-12-25

### Added
- Opt-in **Allow HTTP for private networks** setting (`allowPrivateHttp`, default `false`) in the manifest, protocol/settings, worker, and the panel's **Mode & safety options** section, independent from `allowLocalHttp`.
- Clearly visible warning in the manifest description and Settings drawer that HTTP does not encrypt credentials or traffic, to use only on a trusted network or VPN, and to prefer HTTPS.
- Strict `isPrivateIpv4Literal` check in `src/core/security.ts` permitting HTTP only for literal dotted-decimal RFC1918 IPv4 addresses (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`). Rejects hostnames, alternate numeric formats (octal, hex, decimal integer, shortened, leading zeros), userinfo, backslashes in authority, link-local addresses, public IPs, and IPv6.
- Persistent inline alert banner inside the Settings drawer (above Cancel / Save settings) for rejected settings.
- Optional **GitLab project or group scope**: blank polls all authenticated membership projects (`GET /api/v4/projects?membership=true`, never public-only repos); bare group names and `group:parent/subgroup` expand via `GET /api/v4/groups/:id/projects?include_subgroups=true&with_shared=false`; explicit project paths, nested paths, numeric IDs, and mixed comma lists stay supported. Includes pagination with explicit truncation notices, deduplication, 5-minute TTL cache cleared on URL/scope/HTTP-flag/token changes, and bounded rotating polling (10 projects per cycle) to avoid starvation and rate limits while preserving events from non-rotated projects.
- Panel **Test connection** and **Discover projects** actions for GitLab with selectable checkboxes, stale-response protection, saved-token host binding (never sends a saved token to an unsaved different host), demo isolation, and protection against accidentally switching scope to all membership projects on deselect.
- Conditional `*` required markers with a visible `* Required` legend and `aria-required` attributes across all six providers in Settings (aligned with actual validators; GitLab project/group scope, Kerjan project scope, and Jenkins username remain optional).
- Saved-token reuse UX across all six sources: Settings shows **Token saved** and clarifies that leaving the replacement field blank keeps the saved token (no `*` on saved tokens, and saving settings never calls `saveSecret` or `deleteSecret`).
- Collapsible **How to get a token** guides under **Credentials** for all six sources, verified against official docs (recommending classic unscoped tokens for Jira Cloud since scoped tokens require the unsupported `api.atlassian.com` gateway, and directing Kerjan users to ask their admin without guessing tenant menus).
- Kerjan MCP response handling raises only Kerjan's bounded response cap to **4 MiB** (other providers stay at 2 MiB), checks `truncated` before JSON parsing, inspects `tools/list` schemas so `list_tickets` only sends explicitly advertised project-filter or page-size arguments (falling back to strict local filtering by project metadata or `<PROJECT>-` prefix and refusing misleading empty results when scope cannot be determined), respects `get_ticket` key schema with exactly one argument, rejects corrupt/truncated JSON inside `result.content[0].text`, and refuses SSE fallback to messages for a different request ID.
- Distinct **Save token** / **Replace token** buttons vs **Save settings**, with per-provider unsaved-draft tracking so stale saved-settings status messages are labeled clearly instead of looking like errors on newly entered drafts.
- Token-to-base-URL binding across configurable sources (Kerjan, GitLab, Jenkins, Jira Cloud) persisted in `secretBindings`: blocks sending a previously saved token to a changed base URL (including same-origin path changes) across polling and restarts until replaced, preserves tokens without deleting them on settings save, supports Save token before Save settings via draft `targetUrl`, and migrates legacy saved tokens once on load.
- GitLab rotating baseline waits until every project in the rotating set has been polled before marking baseline complete (preventing old-MR notification floods), drops cached events for repos no longer in discovery during partial polling, requires non-empty draft URLs on Test/Discover (distinguishing omitted vs empty), binds cache/guards to full base URL including path, clears stale Test/Discover DOM immediately on URL/flag edits without losing focus, and displays removal feedback rather than `Token saved` when deleting a token with a dirty draft.
- Six original generic inline SVG service icons (no brand logos or external assets) with distinct high-contrast colors for dark and light themes across Inbox, filters, detail, Settings, and footer (keeping health indicator dots and accessible labels intact): perforated ticket (Kerjan), merge request (GitLab), pipeline stages (Jenkins), kanban columns (Jira), progress ring (Linear), and issue circle with dot (GitHub Issues).
- Kerjan `get_ticket` schema handling skips detail calls when `additionalProperties: false` is set without properties, and loads `tools/list` once before details even when the Kerjan project scope is blank (keeping compatible `key` fallback when `tools/list` is unavailable).
- Added a per-source **Check** button next to each provider's status badge in **Settings** (`delivery.pollProvider`), polling only the targeted saved source while preserving other sources' health, baseline, seen IDs, unread state, cache, rotation, and global polling schedule/pause. Removed global **Check now** from Settings and relabeled the header refresh button to **Check all**. Unsaved edits on the target source prompt **Save settings** before checking without being blocked by drafts on other sources; fixed the remaining Indonesian follow/unfollow toast text.
- Expanded **GitHub** (provider ID `github`, secret `github.token`, and `GH:` issue keys preserved): renamed display label from `GitHub Issues` to `GitHub`, made `githubRepos` optional with authenticated `GET /user/repos` discovery (5-minute TTL cache, pagination with explicit 500-repo cap notice, dedup, bounded 5-repo rotating batches with full-set baseline completion), and added **Test connection** / **Discover repositories** with selectable checkboxes, accidental-all protection, demo isolation, and stale DOM clearing.
- Added **Beta** badges beside **Jira** and **Linear** in Settings (they have only been tested with simulated data so far — report findings at <https://github.com/oddieradhie/orca-delivery-desk/issues>), plus bottom Settings links for **Report an issue** and **Contribute on GitHub** and a short `CONTRIBUTING.md`.
- Added plugin page `cover` (`1600×1000`) and four gallery `screenshots` (`2560×1600`) in `assets/screenshots/`, registered in `orca-plugin.json` and generated from the real panel in Demo mode via `scripts/generate-screenshots.mjs`. Replaced the legacy `docs/screenshots/demo-panel-412.png` reference in `README.md`.
- Added independent read-only GitHub feature toggles: **Issues and comments** (`githubIssuesEnabled`, default `true`), **Pull requests and reviews** (`githubPullsEnabled`, default `false`), and **GitHub Actions** (`githubActionsEnabled`, default `false`, no log downloads). PRs and workflow runs correlate via `nativeIndex`, repo, and SHA (only `GH:owner/repo#N` issue/comment events are explicit trackers) without duplicating PRs as issues or creating fictitious tickets, and populate ticket summaries and prompts labeled **GitHub PR** / **GitHub Actions** with links. Missing permissions and transient per-feature hard errors (HTTP 500/401/invalid JSON) emit sanitized per-repo/feature notices without echoing tokens or response bodies, keep cached items for the failed feature, continue polling allowed features, and preserve rate-limit backoff. Pull requests filter and timestamp by `updated_at` while keeping `Merged` status from `merged_at`. Partial polling merges cached tickets per repo across rotation cycles and restarts, dropping tickets for removed repos and empty successful batches. Demo stores upgrade additively to dataset version 3 to add synthetic GitHub PR #24 and Actions #55 without altering existing data. Updated fine-grained PAT **How to get a token** guide with official REST docs links.

### Changed
- Configurable sources (Jenkins, GitLab, Kerjan) validate URLs consistently with both `allowLocalHttp` and `allowPrivateHttp` at save time, config check, and runtime.
- Cloud endpoints (Jira Cloud, Linear, GitHub Issues) remain HTTPS-only regardless of either HTTP option, and Jira Cloud enforces `httpsOnly` and `*.atlassian.net` consistently across save, config, and runtime.
- Tightening `allowPrivateHttp` or `allowLocalHttp` back to `false` saves cleanly for unchanged existing sources, re-evaluates provider health immediately (including on `orca.settings.onDidChange`), clears any backoff retry, and stops further HTTP requests.
- The version is **0.2.2** in `orca-plugin.json`, `package.json`, the protocol constant, the panel title, the loading label, the status bar tooltip, `README.md`, and the refreshed demo screenshot.

### Tests
- Added boundary and flag-independence tests for `allowPrivateHttp` and `allowLocalHttp`, save/reload/tighten worker tests, mocked Jenkins private HTTP request and redirect/cross-origin tests, and Chromium tests covering the warning, rejected settings feedback, and saving a Jenkins URL with `:8080` and trailing slash.
- Added GitLab discovery, pagination/truncation, dedup, TTL cache invalidation, rotation, host-binding, rate-limit, and demo-isolation tests across provider and worker suites.
- Added worker and Chromium tests for `* Required` markers, optional GitLab scope, **How to get a token** guides, saved-token reuse across scope changes and restarts (zero `saveSecret`/`deleteSecret` calls on save), and GitLab Test connection / Discover projects interactions including deselect safety and stale response handling.

## [0.2.1] - 2026-12-24

### Changed
- The plugin defaults to **English**. The panel (`lang="en"`), status bar, manifest labels and descriptions, filters, tooltips, accessibility labels, onboarding, settings, notifications, validation and error messages, correlation reasons, default prompts, demo mode and synthetic examples are now in English. The README and CHANGELOG are in English too.
- The filter labels are `All`, `Unread`, and `Following`. The instruction labels are `Review update`, `Analyze failure`, `Draft plan`, `Review changes`, and `Custom instruction`.
- The version is **0.2.1** in `orca-plugin.json`, `package.json`, the protocol constant, the panel title, the loading label, and the status bar tooltip.
- The demo dataset uses English titles and names, and the time zones in demo logs are written as UTC offsets. The synthetic repos are now `example/synthetic-service`, `reporting-service`, `web-app`, `contact-service`, and team `demo-team`.
- Relative times read `Just now`, `… min`, `… h`, `… d`, and `… ago`. Interval options read `30 s`, `60 s`, and `3 min`.

### Upgrade
- Synthetic demo data saved by 0.2.0 (dataset version 1) is upgraded once, on the first worker load. Stored keys and IDs are renamed to the English synthetic names, labels are translated, and sample events and tickets are refreshed from the English dataset. Follows, chat links, read state, and the demo sequence are kept. The store is marked with dataset version 2, so later loads leave it alone.
- Live data, settings, and secrets are not changed by the upgrade.

### Kept
- Permissions, behavior, IDs, protocol values (`cocok`, `tidak_cocok`, `ambigu`, `belum_terhubung`), storage keys (`deliveryDesk.live.v1`, `deliveryDesk.demo.v1`), settings keys, and the `UMUM` stored link key for sends without a ticket are unchanged. Live data saved by 0.2.0 loads as before.
- The Indonesian keyword patterns used to read GitLab review notes and Kerjan status text are kept, because they match source content, not product text.

### Added
- Tests that fail when Indonesian product words return to the user-facing files, the store, or the providers, and a Chromium check that the visible base panel, settings, compose and preview show no Indonesian UI words.
- Upgrade tests: a real 0.2.0 demo store is loaded, saved, restarted, switched off and on, and polled.
- A new English demo screenshot, rendered from the worker's demo dataset with Chromium headless.

### Not included
- No language picker. No change to Git history or existing tags.

## [0.2.0] - 2026-12-24

### Added
- **Jira Cloud** tracker (optional, read-only): per-project JQL search with limited token pagination, Basic email and API token authentication, comments in ADF format converted to text, and a maximum of 10 projects.
- **Linear** tracker (optional, read-only): GraphQL with limited cursor pagination, API key authentication, and a maximum of 5 teams.
- **GitHub Issues** tracker (optional, read-only): issues per repo using `owner/repo`, pull requests ignored, and a maximum of 5 repos.
- Namespaced ticket keys (`JIRA:`, `LINEAR:`, `GH:`) so they do not collide with Kerjan keys. Native keys mentioned in text are correlated to tracker tickets; if two trackers use the same key, the result is **Ambiguous**.
- Inbox filters `Jira`, `Linear`, and `GitHub Issues`, plus settings and credential sections for all three trackers in the panel.
- GitHub (`x-ratelimit-reset`) and Linear (`RATELIMITED`) rate-limit handling with a polling pause.
- The synthetic demo data includes examples for all three new trackers.
- Fixture and correlation tests for the new trackers (`tests/trackers.test.ts`).
- A README with prerequisites, minimum access, example synthetic configuration, and support limits for all four trackers.

### Changed
- Provider types, names, secret keys, and settings expanded from three sources to six. The values of existing settings are unchanged.
- The plugin, panel, and status bar version is **0.2.0**.

### Limits
- Jira Cloud (`*.atlassian.net`), Linear cloud, and github.com only. Jira Data Center/Server and GitHub Enterprise Server are not supported.
- Polling only, no webhooks. No status changes or comments are written to any source.
- Only tickets changed in the last 7 days are fetched. Scope values beyond the limit are truncated.

## [0.1.0] - 2026-12-24

### Added
- Orca v2 plugin manifest (`id: delivery-desk`, `name: Delivery Desk`, `version: 0.1.0`, `execution: trusted-worker`, `engines.orca: >=1.4.291`).
- A responsive HTML panel for widths of **320–820 px** in Indonesian (`Inbox`, `Tiket`, search, filters, read/unread, `Ikuti`, ticket history, source status, in-panel notifications with open buttons and source links, light and dark theme support, and keyboard accessibility).
- A status bar icon with the unread activity count and a status color indicator.
- An optional synthetic demo dataset labeled **Demo**, fully isolated from real data.
- A worker-only polling engine: default interval of 60 seconds (30/60/180 second options), pause/resume, manual refresh, an initial baseline, ID deduplication, overlap prevention (single-flight), exponential backoff (`Retry-After`), per-source error isolation, and limited persistence.
- Optional read-only integration clients:
  - **Kerjan MCP**: Streamable HTTP JSON-RPC (`list_tickets`, `get_ticket` for comments and status history, supports JSON and SSE).
  - **GitLab**: GitLab.com and self-managed REST v4 (merge requests, best-effort approvals, notes).
  - **Jenkins**: Remote API including multibranch/folder jobs, and an opt-in redacted tail of failed logs.
- A correlation engine based on ticket keys, repo, and SHA, with explicit statuses `Cocok`, `Tidak cocok`, `Ambigu`, and `Belum terhubung`.
- A manual **Send to Orca** flow with an editable preview, bot selection then active or new chat, agent and workspace selection, per-ticket link storage after success, opt-in redacted logs (off by default), `execFile` arguments without a shell, and runtime capability detection (`1.4.316`) with a **Copy prompt** fallback that does not reset Home Chat.
- Credential storage only through Orca `secrets:own`, with a `secrets.protection()` check.
- Secret redaction, HTTPS/origin URL validation, blocking of cross-origin redirects, and synthetic tests (`npm test`).
- Configuration and usage documentation in `README.md`.

### Fixed (review)
- Safe Orca CLI resolution on Linux (`ORCA_CLI_COMMAND` preferred, `orca-ide` before fallback, GNOME Orca rejected), and a cached probe result so the panel stays under the 30-second limit.
- A 256 KiB UTF-8 byte limit on storage and panel posts (including overhead), a 1 MiB limit and 10k objects on panel results, lightweight change signals, restart persistence, and large-data tests.
- Bounded HTTP streaming and a 64 KiB ring buffer for the Jenkins log tail (with and without `Content-Length`), with redaction before use.
- Prevention of double-click and duplicate sends, respect for abort and deadlines, and uncertain results on timeout without automatic retry.
- Case-insensitive ticket key correlation, namespaced repo paths, and no guessed correlation for ambiguous results.
- Kerjan MCP handshake (`initialize`, `notifications/initialized`, session/version, multiline SSE) and `get_ticket` by key only.
- Real CLI receipts (`messageId`/`recipients`), separation of success from ID proof, and new links without an ID are not merged.
- Explicit Home, agent, and workspace choices (host/path/branch in the dropdown and preview), stale chat responses ignored, demo sends only to synthetic targets, and continuation of the demo event order after restart.
- Additional regression tests, including panel interaction tests in mock Chromium headless.

### Fixed (second review)
- A worker without a sender identity (`ORCA_AGENT_SESSION_ID`/`ORCA_TERMINAL_HANDLE`) blocks every bot `orchestration send` mode before the CLI runs (`no_active_sender_terminal`). The UI and README explain the reason and offer Copy prompt. The `orca agent send` path was evaluated but not used, because the message body is passed through argv (not private).
- `parseSendReceipt` separates `messageId` as proof of acceptance from `targetConfirmed`, which is only active when the receipt ID or address matches the target. The UI and links show the unconfirmed target status, with a mismatch test.
- The preview and send keep a snapshot of `eventId`, `ticketKey`, subject, event/ticket source, and mode, so polling that inserts a new event does not change the draft being sent.
- Orca official typecheck fixes (`Tone` not exported, `findLastIndex` ES2022, Node types, `devDependencies`, `mockWorker` variance, `tsconfig` configuration).
