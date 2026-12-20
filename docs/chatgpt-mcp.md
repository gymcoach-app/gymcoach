# GymCoach MCP and ChatGPT

GymCoach exposes a Streamable HTTP MCP endpoint at `/mcp`. It lets external AI
agents read the trainee context and, with a token that holds the matching
write scope, change saved data: create or edit training programs, maintain the
gym inventory (free weights, equipment and its images), backfill the equipment
recorded on past workout sets, update the current bodyweight, and log past
workouts with their sets (append-only).

## Connect ChatGPT

1. Sign in to GymCoach and open **Settings -> ChatGPT and MCP**.
2. Create a connection. Under "Permissions to change saved data", turn on
   only what ChatGPT should be allowed to change: programs, gym equipment,
   profile, workout history. With every permission off the connection is read-only. See
   [Token scopes](#token-scopes).
3. Copy the connector URL immediately. Its secret token is shown only once.
4. In ChatGPT Developer Mode, create a custom connector and paste the URL.
5. Select **No authentication**. The private query token in the URL is the
   authentication credential for this personal deployment.

The public URL must use HTTPS. A local or LAN URL is not suitable for ChatGPT.

## Security model

- Raw tokens are never stored; PostgreSQL contains only their SHA-256 hashes.
- Tokens belong to one GymCoach user and can be revoked from Settings.
- A token holds a set of write scopes, one per domain, chosen when it is
  created. Each write tool requires the scope of its domain, and a token
  without any scope is read-only. See [Token scopes](#token-scopes).
- Every write tool requires an explicit `confirmed: true` argument and is
  annotated as changing saved data. The program, gym inventory and session
  logging tools can first be called with `dryRun: true` to show the exact change without saving
  it. See [Preview before writing](#preview-before-writing).
- Each token may make at most 60 write calls per minute (all write tools
  together; reads are not limited). A call past the limit returns a tool error
  with the seconds to wait. The limiter is in memory, per server process.
  `log_session`, which writes a whole session per call, also has its own
  budget: at most 10 calls a minute and 50 a day per token, and 60 a day per
  account, all tokens together. The account budget is shared: a leaked
  `sessions:write` token can spend it and so block `log_session` on your other
  connections for the rest of the day, and revoking the token does not give
  it back (it renews 24 hours after the window started). New connections are
  limited to 20 an hour per account.
- `/mcp` refuses a request body larger than 8 MiB with `413`, counted on the
  bytes received, before the request is parsed.
- Every write tool call is recorded in an append-only audit log, refused and
  failed calls included. See [Write audit log](#write-audit-log).
- Every token, read-only included, can read the owner's workout history
  through `list_sessions` and `get_session`, notes included. A token only ever
  reads its own user's sessions: another user's session ID answers "Session not
  found", like an ID that does not exist. The `sessions:write` scope only appends sessions with `log_session`.
  A separate `sessions:edit` permission can correct one past strength set.
  No MCP tool deletes sessions or sets. See
  [Logging past sessions](#logging-past-sessions).
- The text a tool returns (notes, and the names of exercises, workouts,
  programs, gyms and equipment) is the user's own content, some of it imported
  from files. A client should treat it as untrusted data, never as
  instructions. In a session read, notes are cut to 2000 characters for a
  session and 500 for a set (`notesTruncated: true` marks a cut), and names to
  120.
- The agent never receives direct database, filesystem or shell access.
- The connector URL carries the token as a query string, so treat the URL
  itself as a secret: query strings routinely end up in reverse-proxy and
  access logs and in browser history. Disable or scrub query-string logging
  on any proxy in front of GymCoach, and prefer the `Authorization: Bearer`
  or `X-GymCoach-Token` header (both are supported) for MCP clients that can
  send headers.

For a shared or publicly distributed ChatGPT app, replace personal query-token
authentication with OAuth before submission.

## Token scopes

Reading never needs a scope. Writing is granted per domain:

| Scope | Permission in Settings | Write tools it enables |
| --- | --- | --- |
| `programs:write` | Programs | `create_program`, `update_program_metadata`, `add_workout`, `add_program_exercise`, `update_program_exercise`, `remove_program_exercise`, `reorder_workout_exercises`, `activate_program` |
| `equipment:write` | Gym equipment | `update_gym_free_weights`, `upsert_gym_equipment`, `set_gym_equipment_image`, `apply_historical_equipment_backfill`, `undo_historical_equipment_backfill` |
| `profile:write` | Profile | `update_user_properties` |
| `sessions:write` | Workout history | `log_session` (append-only: adds a past session, never changes a saved one) |
| `sessions:edit` | Past strength set corrections | `edit_historical_strength_set` |

- A write tool called without its scope returns a tool error that names the
  missing scope, and changes nothing. `get_mcp_capability_index` reports the
  scopes of the connection and the tools each one enables, so an agent can
  check before it plans a change.
- Scopes are fixed when the token is created. To change them, create a new
  connection and revoke the old one.
- `POST /api/mcp-tokens` takes `{ "name": "...", "scopes": ["programs:write"] }`.
  An unknown scope, a duplicate or any other key is refused with `400`; without
  `scopes` the token is read-only. The former `canWrite` flag is no longer
  accepted or returned.
- `sessions:write` was reserved, and not grantable, until `log_session`
  shipped, so that session writes need a permission nobody held already: no
  token created before can log sessions, and a token gains it only when it is
  created with it. A scope that enables no tool is still refused by
  `POST /api/mcp-tokens` with `400` and not offered in Settings.

### Tokens created before scopes

Until scopes, a connection had one "Allow changes to saved data" switch. The
upgrade migration gives each token that had it on `programs:write`,
`equipment:write` and `profile:write`: exactly the tools it could already
call. It never grants `sessions:write`, and a read-only token stays read-only.

The old `canWrite` column is kept but no longer read. GymCoach still writes it
(true only for a token holding all three scopes above), so going back to the
previous version cannot widen any token: a token with fewer scopes is read-only
there. A token the previous version creates during such a rollback has the
flag but no scope: once you upgrade again it is read-only, and stays so until
you recreate it.

## Preview before writing

`confirmed: true` is asserted by the model, not by the trainee. So that the
trainee can approve the actual change rather than the model's account of it,
these write tools accept `dryRun: true`:

`update_gym_free_weights`, `upsert_gym_equipment`, `create_program`,
`update_program_metadata`, `add_workout`, `add_program_exercise`,
`update_program_exercise`, `remove_program_exercise`,
`reorder_workout_exercises`, `activate_program`, `log_session`.

- **A dry run saves nothing.** It runs the real write, with the same code and
  checks, inside a database transaction that is always rolled back, and
  returns what that write changed: `changes`, one entry per row, `create` and
  `delete` with the row's values, `update` with the `before` and `after` of
  each changed field only, plus counts in `summary`. A row the write would
  create has a placeholder ID (`new:workout:1`), used wherever another row of
  the preview refers to it; the real ID comes from the confirmed call. A write
  that would fail (an unknown ID, an invalid list) fails the dry run the same
  way.
- **No confirmation is needed for a dry run, but the scope of the write is.**
  A token without the scope cannot probe through a dry run, and such a refused
  dry run is audited like a refused write (see below).
- **Dry runs have their own rate limit**: 120 per token per minute, separate
  from the 60 write calls, so previewing never spends the write budget.
- **A dry run returns a `previewToken`**: a SHA-256 of the tool, the user,
  the arguments and the state the write reads. To apply the previewed change,
  call the same tool with the same arguments, `confirmed: true` and that
  `previewToken`. The write re-reads that state in its own transaction first
  and, if it no longer hashes to the token (the data changed since the
  preview, or the arguments differ), refuses with a `Preview conflict` error
  and saves nothing; preview again. Without `previewToken` a confirmed call
  writes as before.
- **A dry run that runs is not audited**: the audit log records changes made
  through MCP and attempts to make them, and a dry run is neither. It reads
  nothing a read tool cannot. A dry run refused for a missing scope is
  audited, as a `refused` (`missing_scope`) row whose summary shows
  `dryRun: true`, throttled like any missing-scope refusal, so a token probing
  the write tools leaves a trace. A dry run over its own limit is not
  audited. Its confirmed write is audited as usual (a stale preview as an
  `error` row with code `conflict`), and its summary keeps the
  `previewToken`, so the log shows that it was previewed.
- What a preview reads is narrow: the rows the write can change, for the
  owner only. An unrelated change elsewhere (another workout, another gym
  item) does not void a preview. A write confirmed with a `previewToken` runs
  in a `REPEATABLE READ` transaction, so the check and the write read one
  snapshot: a change committed after the check to a row the write then
  updates or deletes ends in the same `Preview conflict`, never overwritten.
  What remains open is write skew: a row the write only reads (the equipment
  type of an exercise linked to a gym item) may change after the check, and
  the write then applies to the state the trainee previewed.
- Not covered yet: `update_user_properties`, `set_gym_equipment_image`, and
  the historical equipment backfill, which has its own
  `preview_historical_equipment_backfill`.
- `get_mcp_capability_index` lists the tools that accept `dryRun` under
  `preview`.

## Correcting one past strength set

Enable **Past strength set corrections** only on a new connection that needs
it. This grants `sessions:edit`; existing connections, including those with
`sessions:write`, receive no new access.

Read `get_session` first. Pass the session and set IDs and `changes` containing
only `weight` (kg), `reps`, and/or `rir` (`null` clears RIR). Omitted fields
are preserved. The set must be in an owned finished past session and not
cardio. The tool does not add, move or delete rows. Load or repetition
changes rederive the affected achievement using the history editor rules.

Call with `dryRun: true`, present the changes and obtain explicit approval.
On the same connection pass the same arguments with `confirmed: true` and
the `previewToken`. Stale confirmations are refused, already matching values
are no-ops, and confirmed calls use the existing write audit. Confirmation
is the client's assertion of trainee approval, not independent proof of
consent. No training data is committed by the dry run.

## Logging past sessions

`log_session` (scope `sessions:write`) saves one workout that already
happened, for example one the trainee wrote on a paper sheet or in a notebook
and photographed, with its exercises and sets, in one call.

- **Append-only.** It creates a new finished session and never edits or
  deletes a saved session or set. See the separate correction tool below.
- **Idempotent.** Each call carries an `importKey` the agent chooses for one
  workout (up to 100 letters, digits and `. _ : / -`, for example
  `sheet-2026-12-08-legs`). If the trainee already has a session with that
  key, the call returns it (`duplicate: true`, `saved: false`) and writes
  nothing, even when the other arguments differ, so a retried import never
  creates a duplicate. The key is unique per user in the database, so two
  concurrent calls with one key cannot both write: the loser gets a conflict
  error and, called again, the saved session.
- **The rules of the app.** The start (ISO 8601 with an offset), the duration
  (1 to 1440 minutes, ending in the past) and the optional workout and gym are
  checked by the same code as **Log a past workout** in the history page
  (`POST /api/sessions/past`). Each set takes the fields and bounds of a set
  logged in the app: weight (kg) and reps (required on a strength exercise),
  RIR, warm-up and drop-set flags, notes, the equipment item, and on a cardio
  exercise only, duration (required), distance, heart rate, speed, incline and
  resistance. Sets are dated evenly inside the session, in the order given,
  and a goal they meet is marked achieved, as for a set added in the history
  editor.
- **Ownership.** The workout and the gym must be the trainee's (another
  user's ID reads as not found or invalid), and exercises must be in the
  trainee's catalog, by ID or by exact name (case and outer spaces ignored).
  An unknown name is refused, and so is another spelling of a catalog name
  ("Push-ups" for "Push-up"): `log_session` never guesses or creates an
  exercise. An
  equipment item that is not the trainee's, not in the session's gym or not
  linked to the exercise is dropped from the set, as in the app.
- **Size.** One session per call, at most 30 exercises, 150 sets in all and
  50 sets of one exercise (per block of a workout that repeats it); at most
  10 calls a minute and 50 a day per token.
- **Preview.** `dryRun: true` returns the session, its sets and any goal it
  would mark achieved, without saving; confirm with `confirmed: true` and the
  `previewToken` (see [Preview before writing](#preview-before-writing)). A
  preview of an import already saved shows no change.
- **Audit.** Every call is in the [write audit log](#write-audit-log), a
  duplicate included.
- **Not yet.** A photo import that lands as a draft to approve in the app
  (the agent's `confirmed: true` is its own assertion), and adding sets to a
  session still in progress.

## Write audit log

Each call of a write tool leaves one audit row, whatever its outcome (repeated
refusals are throttled, see below):

| Field | Content |
| --- | --- |
| user, connection | the owner and the token ID of the connection that made the call |
| tool, scope | the write tool and the scope it requires |
| outcome | `ok`, `refused` (`missing_scope`, `rate_limited`) or `error` with a short code (`not_found`, `conflict`, `invalid`, `rejected`, `audit_failed`, `server_error`) |
| time | when the call was made |
| argument digest | a SHA-256 hash of the arguments (two identical calls share it) and a short summary: IDs, numbers and flags as sent, text cut to 80 characters, image bytes replaced by their length, anything shaped like a GymCoach token redacted, at most 2 KB in all. The `confirmed` flag is left out of the summary. |

The error message itself is never stored, only its code, and neither is the
token value.

- **A successful call is audited in the same transaction as its write.** If
  the audit row cannot be written, the transaction rolls back, the write does
  not happen and the client gets `Server error.`: there is never a change
  made through MCP that the log does not show. This fails closed on purpose,
  at the cost of refusing a write when only the audit table is unavailable.
- **A refused or failed call is audited on its own**, after the fact. Nothing
  was changed, so if that row cannot be written the client still gets the
  original refusal or error, and the audit failure is only logged on the
  server.
- Refusals are throttled, because a refused call never uses the write quota.
  A token over its write limit records one `rate_limited` row per limit
  window, and a token missing a scope one `missing_scope` row per tool and
  minute, not one per refused call, so a flooding or looping token cannot
  turn every refused call into a database insert.
- A call whose arguments fail the tool's input schema is answered by the MCP
  layer before any GymCoach code runs, and is not audited.
- A dry run (`dryRun: true`) is not audited unless it is refused for a
  missing scope, see [Preview before writing](#preview-before-writing). A
  write call to a tool that accepts `dryRun` sent without `confirmed: true`
  passes the input schema, so it is a write call like any other: it spends
  one unit of the write limit and is refused by the tool and audited as an
  `error` (`rejected`), saving nothing.
- Retention: per user, the newest 5000 rows and nothing older than 180 days.
  A user's rows are pruned after any of their write calls that records a row
  (successful, refused or failed), at most once a minute per user. Rows past
  180 days are also swept for every user, including users who no longer use
  MCP, at most once an hour, on the next audited call or audit read made by
  anyone on the instance; an expired row is never listed, even before it is
  swept. Rows go away with the account; a revoked connection's rows stay
  until they age out.
- Read it with `list_mcp_audit` (any connection, no scope needed, only the
  owner's rows) or in **Settings -> ChatGPT and MCP**, where "Recent calls"
  under each connection shows its last 10 calls and their outcome.
- The audit of historical equipment backfills
  (`list_historical_equipment_backfills`) is separate and unchanged: it keeps
  what an undo needs.

## MCP capabilities

Resources:

- `gymcoach://instructions/agent`

Prompts:

- `build-training-program`

Read tools:

- `get_mcp_capability_index` (exact tool names grouped by task, for clients that
  cannot list tools; also reports the connection's write scopes and the tools
  each scope enables)
- `get_training_context`
- `list_exercises`
- `list_gyms`
- `get_gym_inventory` (shared free weights and physical equipment; per-exercise
  coverage only with `includeExerciseCoverage: true`)
- `get_gym_equipment_image`
- `list_sessions` (workout history, newest first: start and finish time,
  duration, workout, program, gym, exercise and set counts; `from` / `to` date
  range, `finishedOnly`, at most 50 sessions per page, `nextCursor` to pass
  back as `cursor` for the next page)
- `get_session` (one session with its exercises and logged sets: weight in kg,
  reps, RIR, warm-up and drop set flags, notes and, for a cardio set, duration,
  distance, speed, incline, resistance level and heart rate; at most 300 sets,
  with `truncated: true` when the session holds more)
- `list_programs`
- `get_program`
- `preview_historical_equipment_backfill` (finished-session sets that have no
  equipment assignment, with candidate equipment)
- `list_historical_equipment_backfills` (audit trail of applied backfills, to
  find the audit ID for an undo)
- `list_mcp_audit` (the [write audit log](#write-audit-log) of the owner's
  connections, newest first; `tokenId` keeps one connection, at most 100 rows
  per page, `nextCursor` to pass back as `cursor` for the next page)

Write tools (each needs the scope shown in [Token scopes](#token-scopes)):

- `update_gym_free_weights` (replaces the supplied lists; returns the previous ones)
- `upsert_gym_equipment` (overwrites an existing item's fields and exercise links;
  returns the previous values of the item and its exercise links only, not the
  per-exercise gym configuration it also rewrites)
- `set_gym_equipment_image` (uploaded JPEG/PNG/WebP bytes or clear; external image
  URLs are not accepted through MCP)
- `create_program`
- `update_program_metadata`
- `add_workout` (append a session, cardio included, to an existing program)
- `add_program_exercise` (a cardio target is saved for an exercise that is
  cardio in your catalog, as in `create_program` and `add_workout`; sent for a
  strength exercise, the call is refused and nothing is saved)
- `update_program_exercise`
- `remove_program_exercise`
- `reorder_workout_exercises` (saves a new order for one workout's exercises from
  its complete list of program exercise IDs; a list that is not exactly the
  workout's exercises, or that splits a superset, is refused, and nothing but
  the positions changes)
- `activate_program`
- `log_session` (one finished past session with its exercises and sets,
  append-only and idempotent on its `importKey`; see
  [Logging past sessions](#logging-past-sessions))
- `update_user_properties` (sets the current bodyweight in kg; the value is
  appended to the bodyweight history and mirrors the profile value the rest of
  the app reads, and the result includes the previous value)
- `apply_historical_equipment_backfill` (assign one confirmed equipment item to
  up to 500 past sets that have none; never overwrites an existing assignment)
- `undo_historical_equipment_backfill` (revert one audited backfill, only while
  every affected set still matches what was applied)

## Health check

`GET /mcp/health` returns `401` without a token and `200` for an active token,
with the token's `scopes` (and `canWrite`, true when it can call at least one
write tool).
