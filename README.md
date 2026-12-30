# UHP Roster Synchronization Bot

A backend-only Discord and Google Sheets worker for the UHP roleplay roster. No slash commands, dashboard, role changes, promotion commands, or bot messages. Birb remains responsible for personnel roles.

## Behaviour

- Reconciles the full guild, existing spreadsheet, and roster-request channel every 60 seconds. No overlapping cycles.
- Reads the current preset callsigns, rank, duties and division labels from column B and E–G of the existing `UHP Database` tab. The header must be in row 3, columns B:H.
- Only writes roleplay names (C), Discord usernames (D) and activity status (H). No headers, rank labels, duties, callsigns, formatting, or other tabs are changed.
- Uses configured Discord role IDs, not fuzzy role names. One rank required; First/Second Lieutenants require exactly one of the four reserved division roles. Other ranks keep their valid slot or receive the first suitable vacancy.
- Lieutenant Colonels preserve existing roster seniority, shift toward the lowest available LTC callsign after departures, and place eligible newcomers at the end. If an LTC's identity or roles are ambiguous, the ladder is held.
- An occupied callsign is never overwritten by an incoming promotion. Old assignments stay visible until the new assignment succeeds; a pending queue persists across restarts. Multiple candidates for a single fixed position are held instead of guessing.
- Existing personnel names are imported from matching usernames and stored by Discord user ID. A validated roster request supplies the exact full name for new members. An initial is never expanded by guessing.
- A retirement/termination or loss of the department membership role must be observed in two successful complete cycles before the row is vacated. Mass changes, ambiguous rank roles, unresolved names, suspicious guild-size changes, duplicate identities, and changed sheet structure halt or hold unsafe actions.
- The bot preserves existing nickname styles where it recognizes the abbreviated or full RP name. Otherwise, the default is `422 | A. Example`. If a nickname already uses the destination callsign on another active member, the bot defers that nickname update.
- Request cleanup occurs only after a verified sheet write, correct member roles, and verified nickname. Invalid requests, pinned messages, the protected template, bot messages, webhook messages and unprocessed requests remain untouched.
- SQLite stores identity, registration, pending requests/assignments, missing-member confirmation counters and a write-ahead audit journal, including pre-change roster snapshots. Any failed external operation is retried through the next reconciliation, with readback rather than blind overwrites.

## Setup

### 1. Discord

Create a **new dedicated application/bot** in the Discord Developer Portal. Enable **Server Members Intent** and **Message Content Intent** on its Bot page. The worker uses the bot's official REST API, not a self-bot, and registers no application commands.

Invite with the `bot` scope. Required permissions:

- View Channel and Read Message History in the roster request channel.
- Manage Messages in the roster request channel if request deletion is enabled.
- Manage Nicknames in the guild.
- The bot's highest role must be higher than the roles of personnel whose nicknames it should update. Even a bot with Manage Nicknames cannot change the guild owner's nickname or users above it. It does not require Administrator or Manage Roles.

Copy the Discord server ID, the actual roster update request channel ID, the original template message ID, the UHP membership role ID, rank role IDs and four LT division role IDs using Discord Developer Mode. The former free-selection callsign channel is not used while preset callsigns apply. Use `npm run inspect` with only DISCORD_TOKEN and GUILD_ID to list actual role/channel IDs without writes, if easier.

### 2. Google Sheets

In your Google Cloud project, enable the Google Sheets API, create a dedicated service account and create a JSON key. Share the roster spreadsheet with the service account's email address as **Editor** (Viewer is sufficient only for dry-run). No broader Drive access is required.

Set `GOOGLE_SERVICE_ACCOUNT_JSON` to the entire JSON key in a private Railway variable or ignored local .env. Do not upload keys, tokens, or real roster data to GitHub. The repo deliberately contains no live IDs, names, or credentials.

Keep the current spreadsheet tab and roster layout. Set `SPREADSHEET_ID` to the middle ID in the Google Sheets link and `SHEET_NAME` to its exact tab name. The worker refuses to write if the roster schema changes after its first successful cycle, or if a writable cell is a formula.

### 3. Configuration

Use [.env.example](.env.example) as the complete configuration checklist. Locally: copy to `.env`, then fill values. On Railway: create each variable individually.

| Required variable | Value |
|---|---|
| DISCORD_TOKEN | New bot token (secret) |
| GUILD_ID | UHP Discord server ID |
| UHP_MEMBER_ROLE_ID | Dedicated active UHP membership role ID |
| ROSTER_REQUEST_CHANNEL_ID | The channel where personnel submit the original format |
| PROTECTED_TEMPLATE_MESSAGE_ID | ID of the existing format/template message |
| SPREADSHEET_ID | Existing roster spreadsheet ID |
| SHEET_NAME | UHP Database |
| GOOGLE_SERVICE_ACCOUNT_JSON | Service account's JSON key (secret) |
| RANK_ROLE_MAP | JSON object: exact sheet rank names to Discord role IDs |
| DIVISION_ROLE_MAP | JSON object: four lieutenant division names to role IDs |

Optional: `REQUEST_STAFF_ROLE_IDS` (comma-separated trusted roles allowed to submit for other members; otherwise self submissions only), `EXIT_ROLE_IDS` (retired/terminated role IDs), `ACTIVITY_ROLE_MAP` (e.g. {"LOA":"ROLE_ID"}), and `NICKNAME_FORMAT` (supports {callsign}, {initial}, {last}, {full}). Activity defaults to Active for verified active members; an optional mapped status overrides it.

The exact message format accepted is:

```text
Full Roleplay Name: Alpha Example
Discord User(DO NOT PING): alpha.example
Rank: Trooper
```

Bold labels and “Roleplay Full Name” / “Discord Username” alternatives are accepted. Requests are matched against the actual account and rank role; no role is ever granted based on request text.

### 4. Railway

Create a new service from this repository's main branch, with the included Dockerfile and Railway config. Use **one replica**; do not configure a public domain, HTTP health check, cron, or server port. The service is a long-running worker.

Attach a persistent volume mounted at `/data`. Set `DATA_DIR=/data`. The Dockerfile uses Node 24 and the built-in SQLite database, with no external npm dependencies. The development command is `npm start`.

Set `DRY_RUN=true` for initial startup (the default). It does not mutate Discord or Google Sheets, and uses a separate dry-run SQLite file. Review Railway logs for `dry_run` cycles, proposed callsigns, warnings, pending changes and counts. Check that all role IDs, division rules, and the request template match the actual server.

Only after reviewing the plan, change `DRY_RUN=false` and redeploy. Ensure the spreadsheet is shared as Editor, nickname permissions/role hierarchy are sufficient, and message deletion is allowed if `DELETE_PROCESSED_REQUESTS=true`. A normal cycle logs `cycle_complete`. A `cycle_failed` entry means the cycle did not complete and must be reviewed; the worker retries next cycle.

No public endpoint is needed. With a persistent volume, SQLite leases prevent two processes sharing that volume from acting concurrently; separate volumes or services must not be pointed at the same live roster.

### 5. Local testing

Node.js 22.13+ (24 recommended):

```sh
npm ci
npm test
npm start
```

The tests use synthetic personnel and mock Discord/Sheets interfaces. They do not contact the live roster or server. These tests verify the planner, persistence, nickname and request cleanup order, and failures. Real external authentication, permissions, service-account access and live deployment must be verified with a dry-run after configuration.

## Operating notes

- **Preserve the data volume.** Persistent files are `roster.sqlite` and `dry-run.sqlite` plus their WAL/SHM files. Back up the database with SQLite's backup facilities or stop the worker before copying all files. The audit table is append-only and stores before/after values; keep the volume private. SQLite is not a substitute for external backups.
- If a person exists in the sheet without a username, the bot only binds a unique matching validated request plus their existing callsign in their nickname. Otherwise it reserves that row and logs it for review. If a pre-existing account cannot be matched to a Discord ID on initial setup, the bot will not assume they have been terminated.
- A removed/reassigned Discord role, nickname or manual Sheet edit can race a sync. The worker re-reads role state, request messages and sheet contents before mutations, and checks readback before deleting anything. Google Sheets and Discord do not provide a joint atomic transaction; a successful sheet write followed by a failed nickname change is reconciled on the next cycle. This is why submitted messages are retained until both sides are verified.
- Preset slots are derived from the actual spreadsheet (including the current LTC rows; no automatic creation of 105 or new rows). For intentional changes to callsign positions, stop the service, back up the SQLite volume, review the new schema, and clear only the stored `schema` field while preserving identities/pending state; review dry-run again before resuming. Never delete the entire database as a shortcut.
- Defaults: 60-second interval, 2-cycle exit confirmation, maximum 2 departures and 20 changed rows per cycle, maximum 1,000 request-channel messages. If a guard trips, investigate the genuine change or permission issue before raising a limit or restarting. The worker never bulk-deletes messages.
- The worker does not change the nickname of someone who is no longer a UHP member. It only changes active, eligible personnel.
