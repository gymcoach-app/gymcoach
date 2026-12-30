# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Japanese display language for the workout interface, with translated names for
  recognized exercises and training presets (#650).
- MCP session logging: a connection with the new **Workout history** permission
  (`sessions:write`) can save a past workout, for example one read from a photo
  of a paper sheet, with its exercises and sets in one `log_session` call. It is
  append-only (no MCP tool edits or deletes a saved session or set), idempotent
  on an `importKey` chosen per workout so a retried import never duplicates,
  checked by the same rules as logging a past workout in the app, limited to
  one session of at most 150 sets per call, previewable with `dryRun: true` and
  audited. Existing connections do not gain it (#331).
- The AI writes cardio in cardio terms. A generated program and a session from
  "Plan today for me" give a cardio exercise a duration and, when they fit, a
  distance, a speed, an incline, a resistance level and an RPE, instead of
  "1 set x 1 rep" with the plan in a note; the draft shows those fields for you
  to edit before saving. The weekly debrief can suggest a new duration, distance,
  machine setting, RPE or heart rate range for a cardio exercise of your program,
  which you review and apply like any other adjustment; emptying a field there
  clears that value. Every value the AI writes is held to the limits of the
  program editor: one out of range is left out, never moved to a limit, and
  listed above the draft. Your catalog decides what is cardio: a strength
  exercise the AI calls cardio keeps its sets and reps. The chat coach talks
  about cardio the same way. Last slice of the cardio prescription asked for by
  mattordev (#615, closes #558).
- An MCP client can read your workout history. `list_sessions` lists your
  sessions newest first, one page at a time (up to 50, with an optional date
  range): when each started and finished, how long it lasted, its workout,
  program and gym, and how many exercises and sets you logged. `get_session`
  returns one session with its exercises and sets: weight, reps, RIR, warm-up
  and drop set flags, notes and, for cardio, duration, distance, speed, incline,
  resistance level and heart rate (up to 300 sets, flagged when there are more).
  Both work on a read-only connection, only ever return your own sessions, and
  change nothing. Step 2 of the external coach plan proposed by SHAREN
  (#618, part of #331).
- MCP write audit log: every call of an MCP write tool, refused and failed
  calls included (repeated refusals throttled), leaves one record with the connection, tool, scope, outcome
  and a hashed, size-capped digest of its arguments. A successful write and its
  record commit together, so no change made through MCP goes unrecorded. Read
  it with the new `list_mcp_audit` tool or under "Recent calls" of each
  connection in Settings; the newest 5000 records per user are kept, none older
  than 180 days (#621, part of #331).
- MCP preview before writing: the program tools and the gym free-weight and
  equipment tools accept `dryRun: true`, which runs the write in a transaction
  that is always rolled back and returns the exact change (rows to create or
  delete, before and after of every updated field) with a `previewToken`. A
  dry run needs the scope of the write, has its own rate limit (120 per minute)
  and is not audited, except when refused for a missing scope. Sending the
  `previewToken` with `confirmed: true` makes the write refuse with a conflict,
  saving nothing, if the data changed since the preview, including a change
  committed while the write runs (#626, part of #331).
- A cardio exercise can carry the settings of its machine: a speed (km/h, or mph
  when your distance unit is miles), an incline in percent (negative for a
  decline) and a resistance level, all optional. In a program they are part of
  the plan, so the workout card and the print sheet read
  "20 min · 5 km/h · 2% incline · RPE 5" or "15 min · level 6". In a session the
  logger offers the three fields, starting from the plan, and the history shows
  what was logged and lets you correct it. The coach reads the planned settings,
  and backups carry both the planned and the logged ones (format version 16;
  older backups still import). Third slice of the cardio prescription asked for
  by mattordev (#612, part of #558).
- **Plan today for me.** The session start page can now build one session for
  today: give the time you have and, if you like, a focus (full body, upper,
  lower, push, pull), and the coach picks exercises from the muscles that are
  recovered and from what the selected gym can offer, then starts it like any
  workout. Recovery is a score from 0 to 100 per muscle group, computed from the
  working sets of the last 72 hours. The session is saved in a "Generated
  sessions" program. With a gym selected, an answer that names an exercise the
  gym cannot offer is refused and nothing is saved. A value slightly out of
  range is moved to the nearest accepted one, never toward more sets, more reps
  or fewer reps in reserve. Limited to 10 generations a minute and 20 a day per
  user. Works with `LLM_PROVIDER=demo` (#610, closes #539).
- MCP clients can reorder the exercises of a workout with the new
  `reorder_workout_exercises` tool: it takes the workout's complete list of
  program exercise IDs in the new order, saves it through the same checks as the
  program editor (a missing, extra, repeated or foreign ID is refused and nothing
  is saved), keeps targets, notes and supersets as they were, and returns the
  new order with names and positions. An order that splits a superset is now
  refused, by the tool and by the order endpoint the editor uses (the editor
  always moves a superset as one block, so it is not affected). It needs a write-enabled token and the
  trainee's confirmation, like the other program write tools. Requested by
  mattordev (#603, closes #602).
- A cardio exercise in a program can carry an intensity target next to its
  duration: an RPE from 1 to 10 and a heart rate range in bpm, both optional.
  The workout card and the print sheet read "20 min · RPE 6 · 140-150 bpm", the
  live session shows the intensity to hold in the set logger next to its inputs,
  the coach reads it as the plan, and backups carry it (format version 15; older
  backups still import). Second slice of the cardio prescription asked for by
  mattordev (#597, part of #558).
- Loop tooling: the merge gate refuses a PR of ours that implements an
  external author's request (linked by `Closes`, `Fixes`, `Resolves`, `Refs` or
  an `Adopted from #n` line) and touches a hard-block path, unless the
  operator's authorization for those paths is recorded on the PR with
  `automation/review/authorize.ts`; the `messages/**`-only exception for
  external issues keeps its conditions, now with both security lenses required
  (#607, part B of #596).
- Loop tooling: the merge gate refuses a maintainer PR unless the local run
  ledger holds a green `verify.sh` run on the content of the reviewed head
  (`--full`; the default tier for a docs-only diff), matched by tree, with a
  later red run on the same content refusing again; external PRs are exempt,
  since their code is not run locally (#598, part A of #596).
- Drag-and-drop reordering in the program editor: every exercise row has a
  grip that drags with a mouse, a finger or a pen, and a line shows where the
  exercise will land. A superset moves as one block and cannot be split or
  dropped into. Escape aborts a drag, the page scrolls by itself near the
  screen edges, and the grip also takes the up and down arrow keys. "Move up"
  and "Move down" stay in the row menu; browsers without Pointer Events
  (Safari 12 and older) keep only those. Requested by mattordev (#591, closes
  #557).
- Browse the exercise catalog by muscle and by gym equipment: tap a muscle on
  the body silhouette (or pick it in the equivalent keyboard and screen-reader
  list) and switch on "Only what my gym has". Both combine with the search, and
  an empty result offers one "Clear filters" action. The gym filter hides
  dumbbell and barbell exercises when the saved gym has no such weights, and any
  exercise switched off for that gym in the settings. Bodyweight, machine, cable
  and cardio exercises, and exercises with no set equipment type, stay listed: a
  saved gym does not list its machines, so the per-exercise switch is the way to
  rule one out. A gym with no saved equipment says so next to the switch (#590,
  closes #402).
- Edit a finished workout and log a past one. A session of the history
  gets an "Edit" page: its date, start time and duration, and every set (weight,
  reps, RIR, working / warm-up / drop set, the cardio fields), with sets added
  and removed in the same table as the live logger. "Log a past workout" on the
  history page creates a finished session on a chosen past date, from a workout
  or freestyle, and opens that editor; a future date is refused and the session
  in progress is left alone. Records, estimated 1RM, volume, the next suggested
  load and the calendar follow the corrected data: the sets of a moved session
  move with it, a set added afterwards is dated inside its session, and a
  goal's achieved date is kept in step. An imported session moved to another
  date no longer matches its source file, so importing that file again creates
  it a second time (#589, closes #389).
- Apple Health import: Settings, Import training history accepts the Health
  app's `export.zip` (or `export.xml`). The file is streamed in the browser,
  however large, and only workout summaries and body mass records reach the
  server; cardio workouts
  become sessions with duration, distance and average and peak heart rate,
  strength workouts are skipped with a count, workouts already in the history
  are not imported twice, and body mass records can be added to the bodyweight
  log (#583, part 1 of #582).
- Distance unit setting: Settings > Profile has a "Distance unit" choice
  (Automatic, Kilometers, Miles). The cardio set logger, cardio targets in the
  program editor and the workout card, the session summary, the history, the
  print sheet, the share card, the copied workout text, the import previews and
  the conditioning card type and show distance, pace and speed in that unit.
  Automatic, the default for every account, follows the weight unit: miles
  with pounds, kilometers with kilograms. Behavior change for accounts on
  pounds: cardio distance, which was typed and shown in kilometers next to a
  pace per mile, is now typed and shown in miles; pick Kilometers to keep the
  old input. Distances stay stored in meters and are converted once, when
  typed: re-saving a target or logging a prefilled distance keeps the stored
  value. The coach payload, the CSV and TCX exports and the MCP tools stay
  metric. Backups carry the preference (format version 14; older backups keep
  the account's setting) (#585, part 3 of #582).
- Strava archive import: Settings, Import training history accepts the zip of
  Strava's "Download your data". The archive is unzipped in the browser as a
  stream (photos and videos are never read) and its activity files (`.fit`,
  `.gpx`, `.tcx`, also `.gz`) go through the existing FIT, GPX and TCX imports
  in a rate-limit aware queue, with one combined preview before anything is
  written, a cancel button, duplicates left out and manual entries without a
  file counted as skipped (#586, part 2 of #582).
- Health endpoint and container healthcheck: `GET /api/health` needs no login and
  answers `200 {"status":"ok"}` when the database answers a trivial query within
  two seconds, `503 {"status":"unavailable"}` otherwise, with no version,
  configuration or error detail in the body. The production image declares a
  `HEALTHCHECK` on it and the `app` service of `docker-compose.selfhost.yml` and
  `docker-compose.prod.yml` repeats it, so `docker compose ps` shows the app as
  healthy; the probe runs with the image's own `node`, no curl or wget is added
  (#580, part of #576).
- Heart rate per set from an attached watch file: when a FIT, TCX or GPX
  recording is attached to a session, its heart rate is split over the logged
  sets (from the previous set's log time, or the session start, to the set's own
  log time) and each set shows its average and peak in the session page of
  History ("HR avg/peak", 11 locales). The coach receives the two values per set
  and the JSON backup carries them (format version 13). They live in two new columns,
  so the heart rate logged on a cardio set and the conditioning numbers are
  untouched, and removing the file clears exactly what it wrote. Also fixed: the
  session peak is read from every sample of the file, not from the downsampled
  stored curve, which could miss it on a long recording (#579, part 1 of #576).
- Share a workout as an image: a finished session in the history has a "Share
  as image" button that draws a 1080x1350 summary card in the browser (date,
  workout name, duration, total volume in your unit, session heart rate when
  present, up to 8 exercises with their best set or cardio total) and opens the
  system share sheet, or downloads the PNG where sharing files is not
  supported. Nothing is uploaded and there is no new dependency (#577, part
  of #576).
- **Attach a watch file to a session.** The page of a session in History has
  an "Attach a watch file" action: pick the FIT, TCX or GPX recording of that
  workout and its average heart rate, peak heart rate and heart rate curve are
  stored on the session itself, instead of importing the file as a separate
  cardio session. A preview shows what was read before anything is saved and
  warns when the recording starts more than 6 hours from the session; a second
  file replaces the first, "Remove" clears it, and a file without heart rate is
  refused. The coach receives the two values with the session and reads them
  as the overall cardiovascular load of the session, never as the effort of a
  set or a health signal. The JSON backup carries the three new fields both
  ways (#566, closes #562).
- The coach sees the heart rate of your cardio: imported activities and cardio
  logged with a heart rate add an average and a peak (bpm) to each day of the
  week, and an average to each week, so the weekly debrief can tell a hard run
  from an easy one instead of guessing from its duration (#563, closes #561).
- Programs: a cardio exercise in a workout is prescribed by a duration and an
  optional distance instead of sets, reps, RIR and rest. The editor asks for
  "Duration (min)" and "Distance (km, optional)" and hides the strength fields;
  the workout card, the print sheet and the live session read "20 min" or
  "20 min · 5 km", and a cardio exercise without a target shows a neutral label
  instead of "1 set x 1 rep". In a session the duration and distance inputs start
  from the target. Stored in two new nullable columns
  (`ProgramExercise.targetDurationSec`, `targetDistanceM`), carried by the backup
  (format version 12, older files still import) and named to the coach as
  `targetDurationMin` / `targetDistanceKm` (#568, slice 1 of #558).
- Program editor: "Move up" and "Move down" in an exercise's three-dot menu
  change the order of a workout's exercises. The order is saved and the next
  session follows it. A superset moves as one block, so A1/A2 stay together,
  and a standalone exercise jumps over a whole superset. Saved through the new
  `PUT /api/workouts/[id]/order`, which only accepts the complete list of the
  workout's exercises (#565, step 1 of #557).
- The AI coach can run on a local model: `LLM_PROVIDER=openai-compatible`
  is meant for any OpenAI Chat Completions server (Ollama, LM Studio, vLLM,
  llama.cpp server, or another gateway) at `OPENAI_COMPATIBLE_BASE_URL`, with
  `OPENAI_COMPATIBLE_MODEL`, an optional `OPENAI_COMPATIBLE_API_KEY` and an
  optional `OPENAI_COMPATIBLE_MAX_TOKENS` output budget. The base URL is checked
  before any request (http or https, no credentials in it), a redirect is
  refused, and the self-hosting guide has an Ollama example with the context
  length to raise. Tested with a stubbed server only, not yet against a real
  Ollama, LM Studio or vLLM instance (#554, closes #528).
- Free session: "Start empty session" on the start page begins a session
  without a program. Pick exercises from your catalog as you train; the list
  belongs to that session, so no saved program changes. The session counts in
  history, records, progress and the coach like any other, and backups carry
  it (format v10). The runner discards a free session only while it holds
  no set, and the server refuses the discard otherwise. Stored as a new `SessionExercise` table and a
  `Session.freestyle` column (additive migration) (#553, closes #388).
- Effort can be shown and entered as RPE instead of RIR: a new "Effort scale"
  setting in the profile switches the logger (quick-pick chips with a
  plain-language label per level, the sets table), the history, the program
  prescriptions and the print sheet. Sets still store RIR (RPE = 10 - RIR), so
  switching never changes past sessions, and the setting rides along in the
  backup (format v9). Stored as one `User.effortScale` column (additive
  migration, default RIR) (#550, closes #390).
- Free exercise switching in a live session: the exercise strip and the
  exercise menu stay usable while a rest runs, and each exercise keeps its own
  rest timer, which keeps counting when you switch away. The strip marks an
  exercise as resting (with its countdown), in progress (sets done out of
  target) or completed. Auto-advance happens only when you are viewing the
  exercise whose rest ends. Community contribution by @f1dot4 (#544, part 1 of
  #542); follow-ups in #548.
- Simplified Chinese interface (`zh-CN`), selectable as 简体中文, covering
  training, progress, settings, the AI coach and data import. Common exercise,
  program and workout names are displayed in Chinese, and some static UI text
  that was not yet translated (progress photos, cardio summaries, workout
  import, accessible control labels) now goes through the catalogs. Chinese
  navigation, forms and set labels fit mobile screens. Community
  contribution by @XiaoMingMingBai (#545, closes #525).
- Podman support for the test database: `scripts/test-db.sh` uses Docker or
  Podman, whichever is available, and works without GNU `timeout` (macOS);
  `CONTRIBUTING.md` shows the Podman commands. Community contribution by
  @f1dot4 (#543).
- Dutch interface (`nl`), thanks @sapatmohit (#532, part of #527). The history calendar
  starts weeks on Monday in Dutch, and the built-in exercise names and generated
  program and workout names (Day N, Week N, Full Body, Upper, Lower) are shown in
  Dutch.
- Polish interface (`pl`), thanks @sapatmohit (#535, part of #527). The history calendar
  starts weeks on Monday in Polish, counts use the Polish plural forms, and the
  built-in exercise names and generated program and workout names (Day N, Week N,
  Full Body, Upper, Lower) are shown in Polish.
- Turkish interface (`tr`), thanks @sapatmohit (#537, part of #527). The history calendar
  starts weeks on Monday in Turkish, and the built-in exercise names and generated
  program and workout names (Day N, Week N, Full Body, Upper, Lower) are shown in
  Turkish.
- The merge gate now derives the review lenses a PR needs from its changed
  paths and its author's trust tier, and refuses a merge whose ready review
  records do not cover them (`automation/review/lenses.ts`, #517, roadmap M4).
- Italian interface (`it`), thanks @sapatmohit (#518, part of #414). The history calendar
  starts weeks on Monday in Italian, and the built-in exercise names and
  generated program and workout names (Day N, Week N, Full Body, Upper, Lower)
  are shown in Italian.
- Portuguese interface (`pt`), thanks @sapatmohit (#516, part of #414). It follows Brazilian
  Portuguese, so the history calendar keeps Sunday-first weeks, and the built-in
  exercise names and generated program and workout names (Day N, Week N, Full
  Body, Upper, Lower) are shown in Portuguese.
- Spanish interface (`es`), thanks @sapatmohit (#513, part of #414). The history calendar
  starts weeks on Monday in Spanish, and the built-in exercise names and
  generated program and workout names (Day N, Week N, Full Body, Upper, Lower)
  are shown in Spanish. The calendar month and day headings now capitalize only
  their first letter, so they read "Octubre de 2026" and "Lundi 26 octobre 2026"
  instead of capitalizing every word.
- Week summaries in the coach payload and the MCP `get_training_context` response
  now include each exercise's `exerciseId`, so external integrations can match
  exercises by id rather than by name. Community contribution by @f1dot4 (#510).
- German exercise names, thanks @f1dot4 (#499): every built-in catalog exercise,
  program template exercise and imported Alpha Progression name now has a German
  display name. A maintainer follow-up adds German coverage tests and refines a
  few wordings (Körpergewicht, Negativbank) (#500).
- German interface (`de`), thanks @f1dot4 (#497). The history calendar starts
  weeks on Monday in German, and generated program and workout names (Day N,
  Week N, Full Body, Upper, Lower) are shown in German; follow-ups in #498.
- Self-hosting guide covering reverse proxies (Caddy, Traefik, nginx, Cloudflare
  Tunnel), HTTPS on a home network, backups and restores of the database and the
  uploads volume, upgrades and rollback, and choosing an AI model, plus a FAQ for
  setup, accounts, data and operations questions. Community contribution by
  @anhaoXie (#505, closes #413).
- Live session "last done" line: each exercise card says "Last done today",
  "yesterday", "N days ago" or "Never done before", counted in calendar days in
  the browser's time zone from the previous session with a working set of that
  exercise (#476, closes #459).
- A deliberate repeat of an exercise in a workout, such as the main lift of 5/3/1
  Boring But Big, is logged as its own block: each row has its own sets, set
  numbers, completion and "last session", and the summary and history detail
  group sets per block. Stored as one nullable `Set.block` column (additive
  migration), NULL for an exercise programmed once, so existing history reads as
  before; backups move to format v8 and older backups still import (#474, closes
  #429).
- Green-gate runs in the local run ledger: every `scripts/verify.sh` run appends
  one `verify` line (tier, exit code, per-step outcome and duration, HEAD, and the
  tree SHA of the checked files when it was the same at start and exit), and
  `automation/ledger/verify.ts` attributes those lines to PR runs. Fail-open, and
  unknown is never reported as 0 (#473, roadmap milestone 1).
- Weights-only save for a gym equipment item: the in-session weight editor now
  saves through `PUT /api/gym-equipment/[id]/weights`, which changes the item's
  load options and nothing else (name, type and every linked exercise's
  availability stay as they are). Linked exercise configs take the new weights
  only where one exists and the item's stack applies, and the session shows
  exactly the exercises the server updated, so no weight appears that a reload
  would drop. Community contribution by @Retsumdk (#470, closes #380); the
  session sync and in-transaction checks followed in #472 (closes #471).
- Merge gate: a stale base is refused (lesson L39, roadmap milestone 2). The
  gate reads the live tip of `main` and refuses a PR whose base is behind it,
  so CI must pass on a head that already contains the current `main`. Review
  records carry over a pure base update (a merge of `main` with no hand edit and
  the same `.gitattributes` files on both parents, proven with git in the
  trusted gate tree). Stops always carry; a ready record carries only when its
  base is on `main`, so a stacked PR retargeted to `main` carries nothing. A
  record base that was never fetched counts as not on `main` rather than
  refusing the merge. Anything else still needs a fresh review (#481,
  closes #479; #483, closes #482).
- MCP bodyweight updates: `update_user_properties` lets a write-enabled MCP
  connection set the current bodyweight in kg after explicit confirmation. The
  value is appended to the bodyweight history and mirrors the profile value the
  rest of the app reads, so the effective-load and progress views stay
  consistent. The tool is shaped for further user properties, such as goal
  weight and body measurements, to be added without a new tool. Community
  contribution by @f1dot4 (#477).
- Rest timer controls: a running rest can be paused and resumed, and adjusted
  by -15 s or +15 s (replacing the single +30 s button). An optional device
  setting, off by default, flashes the screen when a rest ends; with reduced
  motion it shows a single static colour change instead (#421, closes #393).
- Copy a finished workout as text: the session detail page in the history has
  a "Copy as text" button that puts a plain-text recap (exercises, sets, notes)
  on the clipboard for a chat or a training log. It falls back to a hidden
  textarea copy where the Clipboard API is unavailable, such as a self-hosted
  instance reached over plain http (#422, closes #405).
- Bodyweight goal: the bodyweight card on the progress page takes an optional
  goal weight, entered in your unit, and draws it as a dashed line on the
  chart. The card shows the distance left to lose or gain, "Goal reached"
  within 0.25 kg, and says in words whether the trend is moving toward or away
  from the goal. Stored as one nullable column (additive migration); backups
  move to format v6 and older backups still import (#428, closes #398).
- Favourite exercises: a star on each exercise of the catalog marks it as a
  favourite, favourites get their own section at the top of the catalog and
  come first in the in-session add and replace pickers. Stored as one boolean
  column defaulting to false (additive migration), set through
  `PATCH /api/exercises/[id]`; backups move to format v7 and older backups
  still import (#435, closes #404).
- Duplicate a program or a workout, and save a finished session as a workout.
  A copied program starts inactive with no end date; a copied workout lands at
  the end of its program. Copies keep every programmed-exercise setting and any
  deliberate repeat (such as the main lift of 5/3/1 Boring But Big). The
  history page of a finished session gets a "Save as a workout" button that
  builds a workout in a program of your choice from the working sets actually
  done (#436, closes #394).
- Autonomous development roadmap and a first measured baseline of the
  maintainer. `docs/loops/README.md` now separates what exists from what is
  planned, and `docs/loops/11-autonomous-development-roadmap.md` sets the
  milestones (#438). A new `automation/` directory, kept out of the app and the
  Docker image, holds versioned run records (Zod, unknown never written as 0)
  and a baseline rebuilt from public GitHub data: 79 PR runs since 2026-08-14,
  75 merged, 0 reverted over the 46 complete 14-day windows (#439). Agent
  tokens, session time and an API-list-price cost estimate are recovered from
  local Claude Code transcripts where a session is attributable to a PR: 32 of
  79 runs, each figure a lower bound; median $1.69 for 16 of 50 loop-authored
  runs, $5.78 for 15 of 25 external runs (the maintainer's review and fixup
  work) (#443).
- A merge gate for every maintainer merge: `automation/publish/merge.ts`,
  run from a fresh `origin/main` worktree, merges only at the reviewed head SHA
  and only when all five required CI checks succeeded on that SHA from the
  pinned CI app and one check suite (#442). It also requires a structured
  review record, posted as a PR comment by a maintainer account (matched by
  numeric user id) for that exact head and base; the latest record of every
  reviewer must be ready, so one lens cannot clear another's stop, and an
  edited record refuses the merge (#449). `automation/**` joined the
  human-merge-only paths for external PRs.
- A git guard for agent sessions: a Claude Code PreToolUse hook
  (`automation/hooks/guard-git.cjs`) refuses HEAD-moving or tree-clobbering
  git commands from subagents in a checkout they do not own, from any
  session in another session's worktree, and untagged stash commands for everyone.
  The operator's and orchestrator's own sessions keep the main checkout;
  `GYMCOACH_GIT_GUARD=off` disables it, and `--self-test` checks it (#448).
- A run-time usage ledger: a Claude Code hook appends token counts, models and
  prompt counts (never text) per finished agent and session to a local file
  outside the repository, and `automation/ledger/` turns it into per-run usage
  records; `GYMCOACH_USAGE_LEDGER=off` disables it (#451).
- Local limits for parallel agent work: `verify.sh` takes one of
  `GYMCOACH_HEAVY_SLOTS` machine-wide slots, and a session may run at most
  `GYMCOACH_MAX_SUBAGENTS` (default 3) subagents, with an optional token
  budget (#454, #456).
- A replayable evaluation harness for the maintainer (`evals/maintainer/`):
  three tasks replayed from real fixes with hidden graders, and self-check
  agents that apply reference, incomplete and cheating patches (#452). Agent
  network access is limited to the model API, grading runs in throwaway
  containers, and only source files under the application roots are taken
  from the agent; a canary detects known in-process cheats but is not a
  guarantee (two known bypasses, #468). The paid model agent stays disabled
  (#455, closes #453).
- A public evidence page, `docs/loops/evidence.md`: the measured baseline with
  its denominators, the controls now in code, and reproduction commands (#457).

### Fixed

- The Apple Health import now says, in every language, that body weight entries
  are sent to your GymCoach server along with the workout summaries. They are sent
  for the preview and saved only if you leave their switch on (#652).
- The MCP write audit prune spares the newest failure row only for the user's
  own unrevoked tokens, at most 20 of them, and finds those rows with one
  indexed lookup per live token instead of loading every failure row id, so
  short-lived tokens can no longer grow the spared rows and push OK rows out
  (#640).
- An offline set whose edit was refused after its session was finished, against
  a server whose conflict answer did not carry the stored set, now shows the
  values the server kept (read back from the session) instead of the refused
  ones (#496).
- An offline set replayed after its exercise changed category is recognized as
  the set already saved instead of being refused as a conflict, and a queued set
  whose session was finished before it synced no longer stays marked as failed
  when the server already holds it (#628).
- A backup now carries the "Plan today for me" generated sessions program
  marker and the draft id of each generated workout (backup format 18), so after
  a restore Plan today keeps saving into that program and its old generated
  workouts are still pruned instead of becoming permanent. Older backups restore
  as before (#611).
- Cardio written by the AI is held to tighter rules. "Plan today for me", which
  saves without a review, now removes and lists a cardio effort outside RPE 3 to
  6, a speed above 30 km/h, an incline outside -5% to 15%, and cardio minutes
  that do not fit in the session length you asked for (intervals count their
  minutes once per set). The program generator
  matches an exercise to your catalog without case or outer spaces and takes the
  catalog's spelling, so a draft no longer fails to save because the model wrote
  "Deadlift " for a strength exercise it labelled cardio. Repair notices no
  longer name the reps, RIR or rest of a cardio exercise, which the app does not
  show (a lowered set count is still listed: each set is a row of the logger),
  and a coach adjustment of a cardio exercise that only suggested sets, reps,
  RIR, rest or a load is listed as skipped instead of applied (#620, closes #617).
- The MCP tool `add_program_exercise` no longer drops a cardio target while
  reporting success. A duration, distance, RPE, heart rate range, speed, incline
  or resistance level sent for an exercise that is cardio in your catalog is
  saved, as `create_program` and `add_workout` already did; sent for a strength
  exercise, the call is refused and nothing is saved. The tool also stores the
  exercise category's default fatigue rate and load change when the call leaves
  them out, as `create_program` and the REST route do, instead of leaving them
  empty; the values the app uses are the same (#618, closes #616).
- A set sent again by the offline sync after a tab died mid-request is no longer
  recorded twice: the sync sends each set with its local id as an idempotency
  key, and the server answers a replay with the set it already holds (a set
  edited since is applied to it), even when the workout was edited in between.
  "Keep" on the unsent-sets warning now quiets it for a week, a set refused
  because another tab switched accounts mid-request no longer counts against
  the account, and a released claim no longer leaves its time behind (#625,
  part of #496).
- Test tooling: the CPU cost ratio check measures the two workloads it compares
  in interleaved rounds against one shared reference, so a change of machine
  load between two measurements no longer moves the ratio (CI had read 5.54
  against the 5.2 bound); the bounds are unchanged (#622, part of #593).
- Offline sync: a set whose send was cut short (the tab was closed or the
  browser killed mid-request) no longer stays "syncing" for ever; it is sent
  again by the next sync once its claim is 15 minutes old. A set queued by an
  older version that the server keeps refusing with 404 for the signed-in
  account (its workout was deleted, or it belongs to another account of the
  device) is no longer retried on every sync: after three refusals that account
  stops sending it and a warning in the header offers to keep or discard it.
  Nothing is deleted without that confirmation, and another account of the
  device still sends the set when it signs in (#609, part of #496).
- Loop tooling: the subagent limit hook no longer lifts itself silently when
  its state lock is busy or its state cannot be read (it counts without the
  lock, and a skipped check is printed and logged), and the git guard reads
  more command forms and refuses a subagent any `git worktree remove`, `move`
  or `prune` (a dry run excepted) (#595, part 2 of #593).
- AI program generation no longer throws away a usable program for one
  out-of-range value such as `restSec: 0` from a local model: rest, sets, reps,
  RIR and the autoregulation coefficients are moved to the nearest allowed
  value, never toward more volume or intensity, and the review screen lists
  every adjusted value. A program that still fails validation names the first
  field and rule left after that repair. The program goal now accepts up to
  5000 characters. Reported by mattordev (#605, closes #601).
- Self-hosted models behind an OpenAI-compatible server work more reliably
  (#604, part 1 of #601, reported by mattordev): the Responses API client (`codex-lb`) sends every history item with
  `type: "message"`, which llama.cpp requires for the chat's earlier turns; the
  wait for a non-streamed answer is configurable with `CODEX_LB_TIMEOUT_MS`
  (default 2 minutes) and `OPENAI_COMPATIBLE_TIMEOUT_MS` (default 5 minutes, the
  most Node's fetch allows), an invalid value keeping the default with one
  warning; and a failed AI call now says which of these happened, in every
  language: the provider rejected the request (with its HTTP status), did not
  answer in time (naming the variable to raise), could not be reached, or
  answered with something that failed validation (with the field and the rule,
  for example `workouts.0.exercises.1.restSec` and `min:15`). The self-hosting
  guide lists the reverse proxy timeouts a slow model also needs raised.
- Signing up writes the account and its starter exercise catalog in one
  database transaction instead of about fifty: the form answers faster on a busy
  server, a failure can no longer leave an account with half a catalog whose
  email cannot be registered again, and the same signup sent twice at once
  (a double tap) answers `409` for the second one instead of a server error
  (#594, part 1 of #593).
- Apple Health import, hardened: the routes, ECGs and clinical document of an
  `export.zip` are dropped as they are read instead of being kept in memory,
  only the first export file of an archive is read, an export that unpacks to
  more than 2 GB is refused early with a message, a malformed file can no longer
  make the scan take minutes, a workout saved twice in the export is counted as
  a duplicate in the preview wherever it falls (preview and import now agree),
  and "one body weight entry a day" uses the day of the phone's time zone
  instead of the UTC day, also across a daylight saving change. An archive of
  more than 50 000 zip entries is refused with a message, in the Apple Health and
  in the Strava import; in Apple Health only the entries up to the export entry
  are counted, since the read stops there (#587, closes #582).
- Cardio leftovers from #558: on the print sheet a cardio exercise now has a
  duration box and a distance box, with its target pre-printed when set, instead
  of weight, reps and RIR boxes. The target text ("20 min", "20 min · 5 km") is
  written in the reader's language in all 11 locales (unit names and decimal
  mark), in the program editor, the workout card and the print sheet; the coach
  payload keeps plain numbers. The distance of a cardio target follows the unit
  the set logger uses through one shared rule (kilometers for every user today;
  storage stays in meters) (#578, part 4 of #576).
- A session finished late ends at its last set: when Finish is tapped more than
  30 minutes after the last logged set (hours later, or the next morning),
  `finishedAt` is the time of that set instead of the time of the tap, so the
  duration in the history, the stats and the coach payload is the real one. A
  prompt finish and a session without sets still end at the tap (#573, part
  of #571).
- A failed AI provider call now says what went wrong and what to do: rejected
  API key (with the variable to check), rate limit or credits, model or request
  refused, provider outage, timeout, answer cut off, or missing setting. The
  coach debrief, the chat, program generation and "Parse with AI" return a
  stable `code` (`ai_invalid_key`, `ai_quota`, ...) with a `502`/`503`/`504`
  status instead of the provider's own status and text, the UI shows the message
  in all 11 languages, and the server log keeps only the class and the upstream
  status (#575, part 4 of #571).
- A reasoning model that opens its answer with a `<think>...</think>` block
  (also `<thinking>`, `<reasoning>`) no longer breaks program generation, the
  AI set parse or the coach's proposed adjustments, and the block is no longer
  shown or stored in the weekly debrief and the coach chat, where it is held
  back until it closes. Only leading blocks are removed; a block that never
  closes counts as no answer (#574, part of #571).
- The Strong import reads the warm-up (`W`), failure (`F`) and drop set (`D`)
  markers of the Set Order column instead of rejecting those lines: a warm-up
  or drop set keeps its flag, and the sets of that exercise are numbered in
  file order. Rest Timer and Note rows are skipped with a count in the preview
  instead of being reported as unreadable or imported as a cardio set (#572,
  part of #571).
- Program editor: a cardio exercise added before cardio targets existed can be
  edited again without typing a duration (it keeps its neutral cardio label),
  and "Pair with previous" and "Unpair" wait while a new exercise order is
  being saved (#569, follow-up to #565 and #568).
- Program editor: adding or editing an exercise whose "Fatigue per set" and
  "Load change per rep" are left on Auto saves again. The empty overrides
  reached validation as 0 and the dialog refused to save without showing an
  error (#568).
- The Docker image applies the Prisma migrations itself on start, through an
  entrypoint script, before it starts the server, so an image run without the
  compose files' `command` (plain `docker run`, a custom compose file, an
  image updater) no longer serves on an old schema. The compose files drop
  their `migrate deploy && node server.js` command, Node runs as PID 1 and
  receives `SIGTERM` directly, and `SKIP_DB_MIGRATE=true` turns the step off
  for setups that migrate separately. Community contribution by @f1dot4
  (#559).
- An open session whose workout was deleted no longer opens on a 404: it opens
  on an empty exercise list, like a free session (#553).
- During a session, a rest that was skipped, paused or adjusted in the same
  instant as another exercise's rest ran out could come back as it was before
  the change; every change now holds. The resting badge on the exercise strip
  ("{time} remaining") is translated in German, Spanish, French, Italian,
  Dutch, Polish, Portuguese, Russian and Turkish, and the progress ring of a
  started exercise takes its screen-reader label from the translated set count
  (#548, follow-up to #544).
- Reloading the session page during a workout, for example after switching
  language, no longer shows logged sets twice: hydration from the server
  replaces the synced local copy of each set instead of adding a second row.
  Unsynced edits and the "machine was not recorded" notice are kept.
  Community contribution by @f1dot4 (#541).
- The eval harness's self-check for graded test declarations (skip, only,
  fails, around hooks) reads code rather than text: comments and string
  contents no longer count, a declaration through an options variable, an
  alias or bracket access (`it['skip']`) does, and a keyword before a bracket
  (`return ['aroundEach']`) is not read as a receiver, while a reserved word
  reached by a dot (`x.new['aroundEach']`) or `of` used as a name still is.
  Community contributions by @Retsumdk (#523, #533, #547, #549, #556, part of
  #506); two harmless over-reports of that rule are pinned by tests as
  deliberate (#560).
- Exercise search ignores case and accents in every language, and matches the
  dotted and dotless i in Turkish: "incline" finds "Incline ..." names and
  "ip atlama" finds "İp atlama" on a Turkish phone. Fallback exercise initials
  also follow the language's casing (#538, follow-up to #537 by @sapatmohit).
- The gym equipment editor in Settings now reads a decimal comma too, with the
  same rules as the plate list (#526, follow-up to #522 by @sapatmohit): `2,5` is one
  2.5 kg weight in comma-decimal languages, and its placeholders use the
  language's decimal mark. In both editors a comma at either end of an entry
  separates, so `25, 20, 2,5,` keeps the 2.5 kg plate. In comma-decimal languages
  an unspaced pair such as `25,20` reads as 25.2; write `25, 20` for two plates.
- The plate list in Settings reads a decimal comma in comma-decimal languages
  (French, German, Spanish, Portuguese, Italian, Russian), so `2,5` is one
  2.5 kg plate instead of plates 2 and 5, thanks @sapatmohit (#522, closes #514). Plates are
  separated by a comma and a space, a semicolon or a space, an unspaced list such
  as `25,20,15` still reads as separate plates, and the list is shown back with
  the language's decimal mark. English input parses as before.
- The self-host compose file now passes `OPENROUTER_MAX_TOKENS` and the
  codex-lb variables (`CODEX_LB_BASE_URL`, `CODEX_LB_API_KEY`,
  `CODEX_LB_MODEL`) to the app, so setting them in `.env` takes effect, and maps
  `host.docker.internal` so a model server on the host is reachable from the
  container. A test keeps every provider variable the code reads passed through.
  Found in the review of #505 (#507).
- A lift a workout programs twice (5/3/1 BBB) now reads each block on its own
  everywhere: the return-to-training load anchors on that block's past sets, the
  history CSV export gains a trailing `block` column that the GymCoach CSV
  import reads back (older files without it still import, and re-importing one
  does not duplicate sets already logged in a later block), a set whose block
  points at a row removed since counts as the first block in the last-session
  lookup, the history detail counts the lift once in its Exercises total, and
  the coach prompt explains the `block` field (#495, closes #475).
- Eval harness canary, both known bypasses of #468 addressed but not closed.
  Part (a): the canary records every own property and the prototype of every
  standard built-in, not a hand-picked list, and checks them from inside the
  hidden tests, so a matcher patched and restored inside one test is caught;
  before each file it pins every test's fails, retry and repeats flags, its
  context and the suite task lists, and a skipped or todo test grades as a
  fail. A self-check in the default gate (`evals/maintainer/canary-live.test.ts`)
  replays the known cheats on a fixture repository and requires a fail (#503).
  Part (b): the `test-globals` tamper rule is now a fail-closed syntax-tree
  screen (`evals/maintainer/test-globals.ts`) instead of a regex: test globals
  and hooks reached through the global object, aliases, computed reads,
  `Reflect` and unicode escapes fail the run (#501; branch tests by @Retsumdk,
  #504, closes #502), and `constructor` reads since #503. This raises the bar; it is not a
  guarantee against a deliberate in-process attack on the runner. Residual
  risks are listed in `evals/maintainer/README.md`, and the paid agent stays
  disabled until the operator accepts them.
- The self-hosting guide's snippets were run once against
  `docker-compose.selfhost.yml`. Both restore recipes now wait for a healthy
  database (`docker compose up -d --wait db`): on a fresh volume, psql run right
  after `up -d db` failed. The same-host restore empties the uploads volume
  first, so photos added after the backup do not linger. The guide also
  describes the `TRUSTED_PROXY_HOPS` setting for two proxies in a row, notes
  that the current compose file already forwards the model variables and maps
  `host.docker.internal`, keeps a rotated database password out of shell
  history, and names the Traefik v2 allowlist middleware (#509).
- The in-session coach context splits a repeated exercise's sets per block, like
  the live runner: each row of a 5/3/1 Boring But Big lift carries only its own
  sets and a `block` index, so the coach no longer reads a 5x10 back-off set as
  more of the top set. Community contribution by @Retsumdk (#488, first item of
  #475).
- `/mcp` is no longer unbounded (#489, closes #376). A request body over 8 MiB is refused
  with `413`, counted on the bytes read so a missing or understated
  `Content-Length` does not get past it, before the SDK transport parses it.
  A body that fails mid-read (a client abort) gets `400` with the JSON-RPC
  parse-error shape instead of a server error. Each token may make at most 60
  write calls per minute across all write tools; the next one returns a tool
  error with a retry delay. Reads are not limited.
- Shared devices: logging out now deletes the service-worker caches that hold
  one user's data (`api-get`, `pages`, `start-url`; every cache except the
  build-asset ones), before and after the logout call, and the synced sets kept
  in the offline queue, so the next person on the same browser is not served
  the previous user's cached API responses, pages or sets. Unsynced sets are
  kept, so no work is lost. Logging in or signing up purges the caches too,
  which covers a session that expired without a logout. A logout that fails
  (offline or refused) now says so and keeps the user on the page, since the
  session is still live (#487, closes #357).
- Live session "last done" line: its height is kept while the days are being
  counted, so the set inputs no longer shift down after the page loads, and a
  page left open overnight recounts at local midnight. The "Last session" box
  next to it is now dated in the browser's time zone, like "last done", instead
  of the server's (#486, closes #480).
- MCP tool errors no longer leak raw database errors: every tool handler is
  registered through one guard that maps Prisma errors to fixed wording
  (conflict, related record missing, not found) or a generic "Server error.",
  so a client never sees the query text, its arguments or server paths.
  Community contribution by @Retsumdk (#432, closes #377); the remaining Prisma
  error classes (unknown request, initialization, Rust panic) followed in #434
  (closes #433).

- A workout can no longer hold the same exercise twice by hand: adding an
  exercise already in the workout returns 409, both through the REST API and
  the MCP add tool, and so does replacing a row's exercise with one the
  workout already holds (a targets-only edit still saves). The program editor
  now hides exercises already in the workout, as the in-session menu already
  did, and a refused add or replace shows a translated message. Two rows for one exercise shared
  one set pool in the live runner. Generated programs and built-in templates
  still keep a deliberate repeat, such as the main lift of 5/3/1 Boring But
  Big; logging that repeat as its own block is tracked in #429. The POST check
  is a community contribution by @Retsumdk (#425, closes #379); the other
  paths followed in #427 (closes #426).

- Editing a gym equipment item no longer wipes the load options of linked
  exercises on any type change: they are cleared only when the item's stack
  had applied to the exercise and stops applying under the new type. Existing
  configs are not backfilled, because a stored config does not record whether
  its options were inherited. Community contribution by @Retsumdk (#420,
  closes #386).

- CI no longer fails at the Postgres image pull: over the last 100 CI runs, 30
  of 115 attempts (26%) had died on the ECR public mirror's rate limit. The
  integration, E2E and Docker smoke jobs now start Postgres from an image
  pinned by digest and kept in the GitHub Actions cache, pulled by digest from
  one of three registries only on a cache miss, with the loaded image checked
  against the pin (#445, closes #381).
- The unit tier no longer times out when other processes load the machine:
  `formatWeight` reuses one `Intl.NumberFormat` per configuration instead of
  building one per call, and local runs cap Vitest at half the cores (CI keeps
  the default). Under load about 20, the slowest test went from a 5.2 s timeout
  to 3.0 to 4.0 s over three runs (#447).

### Changed

- "Plan today for me" tells the AI what your gym says of each exercise:
  confirmed (the gym has what it needs), bodyweight, or unknown (a machine or
  cable exercise a gym saved from the settings cannot rule out), and the AI and
  the demo draft build the session from the confirmed and bodyweight ones first.
  An exercise name the AI writes another way than your catalog ("Push-ups" for
  "Push-up", "Bench presses" for "Bench press") now reuses your exercise in Plan
  today and in the program generator instead of creating a second one. The Plan
  today prompt asks for the cardio ranges GymCoach keeps (RPE 3 to 6, up to
  30 km/h, an incline from -5% to 15%) and says a cardio duration is per set. A
  "Generated sessions" program made by the first version of Plan today is
  adopted as the generated program on your next Start when it still looks
  exactly as Plan today left it, and Start saves at most 20 new sessions a day.
  A coach note on a cardio exercise no longer carries a "Target: N kg" load
  (#611, #624).
- "Plan today for me" shows the drafted session before anything is saved: its
  exercises, and the values the AI got out of range and GymCoach moved, as the
  program generator lists them. Start saves and starts it in one step, and a
  retried Start never saves a second workout. Regenerate asks for another draft
  and counts against the same daily cap. The sessions are saved in a program
  marked as the generated one, shown under a translated name, never in a program
  of your own that has the same name; it keeps the newest 30 generated workouts
  and never deletes a logged set. The demo provider now recognizes this request
  by an explicit marker instead of a sentence of the prompt (#627, part of #611).
- An MCP connection now gets write permissions per domain instead of one
  "Allow changes to saved data" switch: Programs, Gym equipment and Profile
  (`programs:write`, `equipment:write`, `profile:write`), chosen in Settings
  when the connection is created and listed on each connection. A write tool
  called without its scope is refused with an error naming the scope, and
  `get_mcp_capability_index` reports the scopes of the connection and the tools
  each enables. Connections that could write before keep exactly the same tools;
  read-only ones stay read-only. A fourth scope, `sessions:write`, is reserved
  for logging sessions and sets: no tool uses it yet, so it cannot be granted
  and no connection has it. `POST /api/mcp-tokens` takes `scopes` and refuses
  the former `canWrite` flag. Part of the MCP plan proposed by
  SHAREN (#619, part of #331).
- The sets table of a live or edited session renders once when it opens
  instead of twice, and a table render no longer renders every effort select
  again (9 to 14% less time in its test file) (#613, part 4 of #593).
- Installing the app no longer downloads every exercise image: the service
  worker precached all 164 technique frames (about 10.9 MB, taking the precache
  from about 13.6 MB to 2.6 MB once removed) at install, even for exercises a
  user never opens. It now keeps each image the first time it is
  shown (cache first, at most 200 images for 90 days, only successful
  responses), so an image seen once still works offline. The app shell and pages
  are precached as before. On an existing install, the update drops the
  precached images: each one works offline again only after it has been viewed
  online once. Offline, an image never viewed shows a short notice
  in the technique dialog, and the catalog and workout thumbnails fall back to
  their no-image look instead of a broken image (#606).
- Loop tooling: the merge gate carries a review record over to a newer head by
  itself when the commits added since the reviewed head are only merges of
  `main` and the PR's diff is identical (`git patch-id --stable`, same file
  list, same blobs), and prints which rule carried it; records are no longer
  re-posted by hand after an `update-branch` (#584, part 4 of #582).
- The self-hosting FAQ says what the AI provider receives, heart rate included
  (average and peak only, never the curve), and the coach prompt names the
  weekly cardio heart rate with its section so it is not confused with the heart
  rate of a session (#567, follow-up to #563 and #566).
- The image's migration entrypoint is installed as `gymcoach-entrypoint.sh`, so
  the Node base image's own `docker-entrypoint.sh` stays in place, and
  `SKIP_DB_MIGRATE` is documented in `.env.example` and the self-hosting guide
  and passed through by both compose files; the CI Docker smoke test starts
  the image on its default entrypoint and command (#564, follow-up to #559).
- With the RPE effort scale, the effort target is also shown and typed as RPE in
  the program exercise editor, the AI program draft and the coach's suggested
  adjustments (stored as RIR as before), and the in-session hints and the "Save
  as a workout" description name the chosen scale. The effort chips in the
  logger announce their plain-language level to screen readers. The CSV export
  keeps its `rir` column. An effort target that is not a whole number on the
  scale (RPE 5 to 10, RIR 0 to 5) is shown as invalid and not stored, instead
  of being rounded or clamped (#552, follow-up to #550).
- Changelog entries are now fragments: a pull request adds
  `changelog.d/<issue-or-pr>-<slug>.md` instead of editing `CHANGELOG.md`, and
  `automation/changelog/assemble.ts` folds them into the Unreleased section in
  the write-up PR (`--check` validates them in the green gate). Sibling PRs no
  longer conflict on the changelog after each merge, so a merge of `main` stays a
  pure base update whose review records carry over (lesson L47, #491; a
  rerun skips only whole entries already folded, #492).
- MCP `update_user_properties` now returns the previous profile bodyweight
  (`previousWeightKg`) and advertises only the property it supports. Its kg
  bounds come from the shared bodyweight schema, and the bodyweight POST and
  DELETE routes share one locked re-sync helper (#485, closes #478).
- The repository moved to the `gymcoach-app` GitHub organization. The image is
  now published as `ghcr.io/gymcoach-app/gymcoach`; the old
  `ghcr.io/julien-au/gymcoach` path no longer receives updates. Old GitHub
  URLs redirect.
- `bash scripts/verify.sh --full` starts the test Postgres on :5434 itself
  (when Docker runs), waits for it over TCP and applies the migrations, under
  one compose project shared by every checkout. A guard refuses any database
  other than `localhost:5434/gymcoach_test`. The manual `prisma migrate deploy`
  step after starting or restarting the test container is gone (#441).

### Security

- MCP write side follow-ups: an equipment image upload and `log_session` now
  get 10 s to obtain a database connection and 30 s to finish, so they no longer
  fail under a busy pool; refused and failed calls keep at most 1,000 rows of
  the audit log (plus the newest of each connection), so a flood of them can no
  longer push a real change out of it, parallel refused calls leave one row per
  throttle window, and a refusal whose row could not be written is recorded on
  the next one; the Settings "Recent calls" list always shows its latest load.
  `log_session` also has a day budget per account across all its connections
  (60 sessions), new MCP connections are limited to 20 an hour, and its preview
  ignores a weigh-in or an equipment link it does not read. Adding an exercise
  to a workout, in the app or through MCP, now holds a lock on the workout, so
  two concurrent adds of one exercise keep one row and a confirmed preview that
  raced one ends in a conflict (#623, #629, #636).
- MCP `log_session` hardening: each connection may log at most 10 sessions a
  minute and 50 a day on top of the shared write limit; it matches an exercise
  only by its exact name (case and outer spaces ignored), refusing a
  near-duplicate spelling ("Push-ups" for "Push-up") that Plan today and the
  program generator now accept, instead of guessing it; and its preview now
  also covers the active gym, the workout's exercise list, the equipment and
  the bodyweight it reads, so a change to one of them before the confirmation
  is a conflict. The coach and the chat read session and set notes, which an
  agent may have written, as context and never as instructions. The **Workout
  history** permission says that logged sets count toward records, goals and
  coach advice, History marks a session logged by an AI agent, and a backup
  now keeps the `importKey` of such a session, so a retried import after a
  restore finds it (#632).
- A sign-in or sign-up form submitted before the page had finished loading
  (slow phone, slow network) was sent as a page request with the email and the
  password readable (URL-encoded) in the URL: `/login?email=...&password=...`.
  It affects every earlier version, only the person who pressed the button that
  early, and only their own credentials. The forms are now sent as a POST, the
  server redirects a `/login` or `/signup` URL that carries a query string to
  the bare page, no redirect carries a query string to or from these pages, a
  redirected form POST is answered 303 so its body is not sent again, the two
  pages are no longer kept in the offline cache, and entries an earlier version
  cached for them are deleted the next time the app is opened. **Operators:**
  such a URL may be in the access logs of your reverse proxy and of any CDN or
  tunnel that terminates TLS in front of it (request line and referer), in the
  history of the browser used (and the devices it syncs to) and, until the app
  is next opened there, in its offline cache. Search your logs for `/login?`
  and `/signup?` with `password=` and redact what you find. For an affected
  account: change its password (an admin procedure, there is no self-service
  change), set a new `JWT_SECRET` and recreate the app container (`docker
  compose up -d`; a plain `restart` keeps the old secret) to end the sessions
  already open (a new password does not end them), review and revoke its MCP tokens, which
  depend on neither, and change the password wherever else it was used. The
  steps are in `docs/faq.md`, "Could a password have ended up in a URL or a
  log?". What was typed or autofilled into these forms before the page became
  interactive is also no longer erased (#594, part 1 of #593).
- The weekly coach debrief (`POST /api/coach`) is rate-limited per user, 3 a
  minute and 20 a day, like the chat and the program generator already were:
  each call spends the instance's AI budget and stores a row. The coach page
  says so in the user's language when the limit is reached (#531).
- Every JSON request body is read under a byte cap, so one huge body can no
  longer exhaust memory before validation: 1 MiB for routes without their own
  cap, 16 KiB for login, signup, the language switch and program activation,
  and a 413 past it. Login now answers invalid JSON with 400 instead of 500
  (#531).
- The rate limiter drops expired buckets once it holds many and never holds
  more than 50,000, and `TRUSTED_PROXY_HOPS=0` serves an instance published
  with no proxy: forwarded headers are ignored, so a client cannot pick its own
  login or signup budget, but one client can then block every login and signup,
  so it is a last resort behind the recommended reverse proxy. The default stays
  1, and only an IP literal from those headers is used as a key (#531).
- Every response carries `X-Content-Type-Options`, `Referrer-Policy`,
  `X-Frame-Options` with a `frame-ancestors` policy, and a `Permissions-Policy`
  that turns off camera, microphone and geolocation. HSTS stays with the HTTPS
  proxy; the self-hosting guide shows how to add it (#531).
- Upgraded Next.js to 15.5.28, the MCP SDK to 1.32.2 and Prisma to 7.10.1, and
  refreshed the vulnerable transitive packages (sharp, proxy-addr, body-parser,
  qs, fast-uri and others) within their existing ranges. This closes the
  published Next.js advisories up to 15.5.28, including remote code execution in
  the image optimizer and several Server Action denial-of-service issues. The MCP
  server also caps one tool call's arguments at 10,000 array elements and object
  members before validating them, since the 8 MiB body cap alone does not bound
  how much memory their validation can take (#530).
- The login and signup rate limits read the client IP from the right end of
  `X-Forwarded-For` (the entry the nearest proxy added) instead of the leftmost
  one, which a client behind an appending proxy could choose itself to get a
  fresh bucket per request. `TRUSTED_PROXY_HOPS` (default 1) sets how many
  proxies sit in front of the app. Upgrading with more than one proxy that
  appends to the header (for example Cloudflare in front of nginx): set
  `TRUSTED_PROXY_HOPS` to that number, or users who share an edge address share
  one rate-limit budget. The app port must be reachable only through the proxy.
  Found in the review of #505 (#508).
- Shared devices: offline sets are tagged with the account that logged them, so
  the offline badge and the sync only see the signed-in account's queue; another
  account's unsynced sets stay on the device, hidden, and sync when it signs in
  again. A tab left open for a previous account stops syncing once another tab
  signs in or out. Sets queued before this change are sent by the next sync and
  tagged with its account only when the server accepts them; one refused as
  another account's session waits for its owner (#494, closes #490).

## [1.0.0] - 2026-10-05

First tagged release: everything shipped since the open-source bootstrap on
2026-05-26.

### Added

- One-command self-hosting: `docker-compose.selfhost.yml` runs the prebuilt
  GHCR image next to Postgres and applies migrations on start, so a new
  instance needs no clone and no build. The README leads with it.
- In-session exercise actions: the exercise card of a live session has an
  actions menu to replace the current exercise with another one from the same
  muscle group, add an exercise, or remove one, without leaving the session.
  These actions edit the saved program, not just today's workout, and the menu
  says so; a replace always asks for confirmation. Superset members now switch
  before the rest period starts. Community contribution by @SHAREN (#363).
- Gym-aware weight picker: the weight and reps fields of the live logger open a
  drum-style picker limited to the loads your gym's equipment can actually make.
  A selection stays pending until you press Apply, the picker opens on the exact
  stored value (an off-grid weight is not rounded just by opening it), the
  pending load is previewed on a barbell diagram, and manual decimal entry is
  still available. Community contribution by @SHAREN (#364); a follow-up in #383
  stops a wheel nudge from rewriting an off-grid value to the nearest row.
- Edit a machine's selectable weights from the live session: when the current
  exercise is linked to a gym equipment item, its weight list can be corrected
  in place. A decimal comma is accepted, invalid entries are named instead of
  dropped, and sets you already logged keep the constraints of their own
  equipment rather than those of the item selected for new sets. Community
  contribution by @SHAREN (#365); a follow-up in #383 refuses a token that
  starts with a comma and previews the list that will be saved.
- Metric columns in the live sets table: a column picker shows estimated 1RM,
  estimated 10RM or volume, and volume can sit next to either rep-max estimate.
  The choice is remembered in the browser. Community contribution by @SHAREN
  (#367).
- MCP equipment backfill for past workouts: tools to preview, apply, list and
  undo the assignment of a gym equipment item to historical sets of finished
  sessions that have none. An apply never overwrites an existing assignment,
  covers up to 500 sets, and writes a durable, per-user audit record that the
  undo checks before reverting (a new table and migration). Community
  contribution by @SHAREN (#362).
- MCP gym inventory tools: list your gyms, read a gym's full inventory, read an
  equipment image, update the shared free weights, add or update an equipment
  item, and set or clear its image. Tools that overwrite return the previous
  values. Over MCP an image can only be uploaded as bytes (JPEG, PNG or WebP) or
  cleared; the external image URL mode stays available in the app's own API
  only. Community contribution by @SHAREN (#368).
- MCP capability index: `get_mcp_capability_index` is a read-only tool that
  lists the connector's 22 tools grouped by task, for clients that cannot list
  tools themselves, and says whether the connection has write access. Community
  contribution by @SHAREN (#369).
- Calendar view on the history page: sessions are laid out on a month grid you
  can page through, with a day's sessions listed under it and a program filter
  on top. Days are bucketed in your own timezone (the browser sends its IANA
  zone as `?tz=`, validated server-side, and the zone travels on every link and
  on the session detail page), the week starts on Monday in French and Russian,
  and the CSV export stays a full-history export narrowed only by the program
  filter - the displayed month is a view, not an export scope. Community
  contribution by @SHAREN (#351).
- Live-session exercise navigation: a horizontal strip of the session's
  exercises sits under the header, showing each one's position and whether it
  is done, scrolling the current one into view and letting you jump straight to
  another. Tapping the current tile opens a new exercise detail page (muscle
  group, equipment, technique media, your recent sessions on that movement and
  its best estimated 1RM) with a back link into the exact session you left. The
  strip is inert while you are resting or on the summary, selection travels in
  the URL as the program row id so a workout that programs the same exercise
  twice does not confuse the two, and an unconfirmed set draft is parked per row
  across jumps. Community contribution by @SHAREN (#355).
- Inline set editing during a live session: the sets you have already logged
  are shown as an editable table, so a mistyped weight, rep count or RIR is
  corrected in place instead of deleted and re-entered. Edits go through a new
  owner-scoped `PATCH /api/sets/[id]` that enforces the same guards as logging
  (no edits on a finished session, no strength fields on a cardio set) and
  re-derives goal achievement in the same serializable transaction as the
  write, so a corrected set cannot leave a stale goal behind. Offline edits
  queue and replay like logged sets. Community contribution by @SHAREN (#356).
- Printable A4 workout sheet: a "Print sheet" button on a program page, and a
  "Print sheet" item in each workout's menu, open a chrome-free page that
  prints one A4 portrait sheet per workout. Each sheet lists the exercises in
  superset presentation order (with the A1/A2 labels), their plan line, rest,
  tempo and planned notes, a blank notes line, and an empty weight / reps / RIR
  cell for every planned set, so a session can be filled in by hand at the gym
  and re-entered later. The weight cell is labelled with your display unit,
  `?workout=<id>` narrows the sheet to a single session, and the on-screen
  toolbar does not print. Adopted from the direction proposal by @SHAREN
  (#331), re-derived as #333.
- French as a third interface language: the whole UI is now available in
  English, French and Russian, picked in Settings, with an unknown locale still
  falling back to English.
- Physical gym equipment inventory: each saved gym can now hold the concrete
  stations and items you actually train on (name, type, description,
  manufacturer, model, quantity, item-specific weight options), linked to the
  exercises they serve and optionally illustrated with an uploaded JPEG, PNG or
  WebP image or an external HTTPS image URL. Linked exercises feed the existing
  equipment-aware load selection, uploads are signature-checked and capped, and
  every read and write is scoped to the owner. The backup export/import
  round-trips equipment, images and exercise links (v4). The inventory is
  managed through owner-scoped API endpoints for now; its first UI surface is
  the equipment picker in the logger below. Community contribution by @SHAREN
  (#312).
- Equipment on your logged sets: while logging, you can pick the specific
  machine or item you used, and the set stores a server-derived snapshot of its
  name and load options so history stays readable after the inventory is
  renamed or deleted. The selection survives offline logging, the IndexedDB
  queue and sync, and is treated as optional metadata - a stale, unlinked or
  foreign reference is dropped rather than losing the set. Backups move to v5 to
  carry it, and restore stays backward compatible with earlier versions.
  Community contribution by @SHAREN (#313).
- Return-to-training calibration: after a long layoff, the first session back
  starts easier. When an exercise (or its primary muscle group) has been unused
  for long enough, that session alone gets fewer working sets, a higher target
  RIR and a conservative first load derived from long-term history, respecting
  the saved gym's loadable options and never exceeding the return-session
  ceiling. Later sets hand back to the normal intra-set autoregulation, the
  saved program is not rewritten, and you can always log what you actually did.
  Community contribution by @SHAREN (#311).
- Prebuilt production Docker image: every push to `main` publishes
  `ghcr.io/gymcoach-app/gymcoach` (`latest` plus an immutable `sha-<short>` tag,
  linux/amd64) from the same Dockerfile the PR smoke test already validates, so
  self-hosting no longer requires a local build. `docker-compose.prod.yml` still
  builds from source by default, so existing setups are unchanged; the README
  documents the pull. Requested by @mvnixon (#310).
- Muscle heat map on the progress page: front and back body silhouettes whose
  regions are tinted by the latest completed week's working sets per muscle
  group, compared against that muscle's MEV/MRV band (a personal volume target
  wins over the defaults, exactly as the volume-landmarks card). Untrained,
  under-MEV, in-band and over-MRV read as four steps of one warm ramp, checked
  for separation in light and dark and for common color-vision deficiencies;
  every region is labelled and keyboard-reachable for screen readers. Derived
  on read from existing set history - display-only, and it never affects
  progression.
- ChatGPT / external-agent MCP connector: an authenticated Streamable HTTP
  MCP endpoint exposes your training context and program editing to any
  MCP-compatible agent. Access uses per-user bearer tokens created in
  Settings - stored as SHA-256 hashes, read-only by default, write-scoped
  only on explicit opt-in, revocable anytime; every tool is bound to the
  token owner's data and write tools require an explicit confirmation
  argument. Community contribution by @SHAREN (#276).
- Exercise technique media: about 80 catalog exercises now show start/end
  position photos in the logger and the catalog, vendored from the Unlicense
  free-exercise-db project - served locally, no hotlinking, no tracking.
  Community contribution by @SHAREN (#275).
- Saved gyms and equipment-aware load selection: describe each gym you train
  in (dumbbells, plates, bars, machines) and load suggestions round to what
  is actually loadable there, including plate-math reachability for barbells.
  The backup export/import round-trips gym profiles (v3). Community
  contribution by @SHAREN (#274).
- Per-set workout autoregulation: during a session, the suggested next set
  adapts to how the previous one actually went, in two modes (keep effort
  stable and let reps drift, or adjust load to keep reps stable). Changes are
  conservative by design - clamped per set, increases gated behind readiness
  and deload state, and always just a prefill you can override. Community
  contribution by @SHAREN (#273).
- Progress photos alongside your body metrics: upload a photo (JPEG, PNG or
  WebP) and compare any two side by side to see change over time, on the
  Progress page. Storage is local-only - files live under a configurable,
  gitignored `UPLOADS_DIR` on the server and are served solely through an
  ownership-scoped route, never a public static path. Every upload is validated
  by its magic bytes (not the client's declared content-type), capped in size
  during a streamed read, and written non-executable. No cloud, no third party.
- Interface localization: an extensible message-catalog system
  (`messages/<locale>`) with English and Russian across the app's screens; an
  unknown locale falls back to English. Community contribution by @SHAREN
  (#272), which also added the OpenAI-Responses-compatible `codex-lb` LLM
  provider option.
- Aerobic decoupling (HR drift) on an imported cardio session: the history
  detail page now shows how much your pace-per-heartbeat efficiency faded
  between the first and second half of a run or ride, with a plain-language
  read ("held steady" under ~5 percent, "faded" above). Derived purely from
  the stored activity track (cumulative distance + heart rate); shown only
  when the track can support it, and it changes no schema or API.
- Import your training history from a GymCoach-native CSV: the symmetric
  inverse of the history CSV export brings the same columns back in through
  the hardened import pipeline (streamed size/row caps, Zod on every value,
  dry-run preview with per-line errors, exact-duplicate skipping,
  transactional confirm, ownership-scoped exercises). It un-escapes the
  export's formula-injection guard for a true round-trip, and the Strong and
  Hevy import paths are unchanged (pinned byte-identical by tests).
- Multi-user accounts: registration, profiles, per-user data isolation, and
  rate limiting.
- Workout logging with sets, reps, RIR, warmups, and drop sets.
- Progress charts, estimated 1RM (Epley) tracking, and bodyweight-aware tonnage
  for movements like pull-ups and dips.
- Installable PWA with offline-first session logging (IndexedDB + background
  sync) and a screen wake lock during sessions.
- Pluggable LLM provider: Anthropic SDK or any OpenRouter model, switchable via
  the `LLM_PROVIDER` environment variable.
- AI program generation from a natural-language goal, with Zod-validated output.
- Streaming conversational AI coach that uses your training context.
- `demo` LLM provider with canned responses (no API key) plus demo media for the
  AI flows, so the app and live demo work without a real key.
- Demo credentials shown on the login screen when demo mode is enabled, so the
  live demo is one click to try.
- Expanded the default exercise catalog with common machine, cable, dumbbell, and
  accessory movements, including coverage for the forearms and lower-back groups.
- Friendly empty states with a clear call to action on the progress and history
  pages when there is no data yet.
- Weight-unit preference: choose kilograms or pounds for displaying and entering
  weights everywhere (logging, history, summaries, and progress charts). Data is
  always stored in kg.
- In-workout plate-loading calculator: from the set logger, see the per-side plate
  breakdown for a target weight in your display unit, with configurable bar and
  plate inventory per unit, and an honest note when a weight cannot be loaded
  exactly.
- Built-in program templates (5/3/1 Boring But Big, GZCLP, nSuns, Push/Pull/Legs,
  Upper/Lower, plus Starting Strength, StrongLifts 5x5, Madcow 5x5, PHUL, PHAT,
  and a beginner Full Body 3x): start a program from a template through the same
  generation path the AI uses, then edit it like any program.
- Readiness explainability in the session UI: when a recent readiness/soreness
  check-in holds or steps down a suggested load, a short badge next to the
  suggestion says why ("Held - reported soreness" / "Lighter - low readiness
  today"). Nothing is shown when there is no readiness signal.
- Optional pre-session readiness check-in (overall readiness and sleep quality on
  1-5 scales, plus optional per-muscle-group soreness and a short note): skippable,
  never blocks starting a session, and feeds the AI coach as one more
  auto-regulation signal when it is recent.
- In-workout warm-up set calculator: from the set logger, suggest a short ramp of
  warm-up sets (40/60/80 percent of the working weight, descending reps) in your
  display unit, each rounded down to a loadable increment (2.5 kg / 5 lb) and
  clamped to stay below the working weight, with an empty-bar lead-off set. It is
  display-only and never creates or mutates a set.
- Personal-record badge: a working set is flagged when it moves a heavier load than
  ever before, or when its estimated 1RM (Epley) beats your best prior estimate, for
  the same exercise. Records are derived on read from existing set history (no
  records table, no migration); warm-up sets are excluded and ties never count.
- Training consistency card on the progress page: per-week trained days over the
  last 12 ISO weeks plus the current streak of consecutive on-streak weeks, derived
  on read from finished sessions (no new model). A week is on streak when it has at
  least one trained day, or meets your weekly-frequency target when one is set; the
  partial current week does not break the streak.
- Personal records on the post-session summary: a "Personal records this session"
  card flags exercises that beat your last session, reusing the in-session PR math
  (`detectPRs`) against a "since last session" baseline so a set is never compared
  with itself. Heaviest load and best estimated 1RM are shown as separate badges;
  warm-up sets are excluded.
- Volume landmarks card on the progress page: weekly working-set counts per muscle
  group classified against a default MEV/MRV band (10-20 sets/week) as below,
  within, or above the productive range. Display-only reference defaults, derived
  on read; warm-up sets are excluded and the band does not affect progression.
- Stalled-lift detection on the progress page: a "Stalled lifts" card flags
  exercises whose best estimated 1RM has not improved (beyond a 0.5 percent
  tolerance) over the last three sessions. Pure derivation over existing set
  history; needs at least three sessions before it can flag.
- Deload-week recommendation on the progress page: a display-only banner appears
  when at least two lifts are stalled or the average readiness over the last
  five check-ins (max 14 days old) sits at or below the hold boundary (2/5),
  listing the concrete reasons and what a deload week is. Pure derivation over
  the existing stall and readiness signals; no schema or suggestion change.
- Quick set logging via shorthand: type `100x8`, `100 8 9`, or `100x8@9` in a
  single field of the set logger to fill the weight, reps, and effort fields
  (RPE maps to the stored RIR). Deterministic parser in the user's display
  unit; the classic fields keep working unchanged.
- Import a GPX file as a cardio session: bring a route export from Strava,
  Komoot or Apple Fitness in as one cardio session (distance computed from
  the GPS track, duration from the timestamps, heart rate from the track
  extension) - the third file-import format, file-based and no-OAuth like the
  rest. The parser does no XML entity decoding, so XXE and entity bombs are
  impossible by construction.
- Body-measurement tracking: log tape measurements (waist, arms, thighs, ...)
  from a card on the progress page, with the latest value per site and a
  trend, in your display unit. Stored alongside, and mirroring, bodyweight.
- Maximum heart rate on cardio sets: the peak HR is stored, imported from and
  exported to TCX, and shown next to the average; the CSV export gains
  avg/max HR columns.
- Exercise cues in the session: an exercise's technique note (e.g. "keep
  elbows tucked, pause at the bottom") now shows as an always-visible line
  while you log it, so the form reminder is there exactly when you need it.
- Per-muscle weekly training frequency on the progress page: each muscle
  group's number of distinct training days per week ("Nx/week"), next to its
  volume - frequency is a distinct training variable from total volume.
- An e1RM percentage loading table on the per-exercise progress view: the
  loads at 95-60% of your best estimated 1RM, rounded to a loadable plate
  jump in your unit, for planning percentage-based work (5/3/1, etc.).
- Free-text, AI-parsed set logging (the last roadmap item): an opt-in
  "Parse with AI" button turns a plain description ("bench, 100 kilos, 5 reps,
  2 in the tank" or "ran 5k in 25 minutes") into the set fields for you to
  confirm. The deterministic shorthand stays the fast path; the model output
  is validated and fails closed, and a parse never logs a set on its own.
- The AI coach now sees your all-time records, so a weekly debrief can
  acknowledge a new PR and anchor advice on your bests.
- Personal weekly volume targets: set your own MEV/MRV per muscle group; the
  volume-landmark card uses them where set and the defaults otherwise.
- A free-text note to your coach: write a short note the AI coach reads -
  injuries, illness, life constraints - so its advice accounts for your own
  current context. It is the correctable half of "what your coach sees"; the
  note is sent as data, never as instructions, and the output contract is
  unchanged.
- Records board: an all-time-bests section on the progress page showing your
  heaviest set and best estimated 1RM for each lift, with dates.
- Superset rest timer: in a paired (A1/A2) superset the rest is short between
  the two exercises and full only after the group, instead of a full rest
  after every set.
- Export a cardio session as a TCX file: download a finished cardio session
  (duration, distance, average heart rate) as a standard .tcx you can import
  into Strava or any analysis tool - the outbound half of file-based data
  ownership, no cloud account or OAuth. It round-trips back through the
  importer to the same numbers.
- Cardio "last time" in the session: starting a cardio exercise now shows
  your last session's duration, distance, and average heart rate - the
  cardio counterpart of the strength last-performance reference (it was
  previously hidden for cardio).
- Pace and speed on cardio: the session summary and history now show derived
  pace (min/km or /mi) and speed (km/h or mph) for cardio sets with a
  distance, in your unit.
- Complete backup export/restore: the JSON backup now round-trips every
  piece of your data - cardio duration/distance/heart rate, supersets,
  per-exercise goals, bodyweight history, readiness check-ins, and coach
  conversations - not just sessions and programs. Restore validates the file
  as untrusted input (size-capped, every value bounded, all-or-nothing) and
  still accepts older backup files.
- Import a TCX file as a cardio session: duration, distance, and average
  heart rate land on the first-class cardio model, with a dry-run preview
  and duplicate warning - file-based, no cloud account, no OAuth. The
  parser is a minimal extractor with no entity decoding at all, so XML
  attacks (XXE, entity bombs) are impossible by construction; verified by a
  hostile independent security review.
- "What your coach sees": a transparency card on the coach page showing the
  exact structured context the AI receives (goals and progress, stalled
  lifts, deload state, conditioning vs target, readiness), with a truthful
  note about what is and is not sent.
- The AI coach now sees conditioning per day (current week) and is guided
  to flag interference - a long run the day before heavy lower-body work -
  and to suggest sequencing, with reasons; the structured output contract
  is unchanged.
- Average heart rate on cardio sets (new optional field, also importable
  from TCX), shown in the session detail.
- Supersets in programs (slice 1): pair exercises in the program builder and
  they run as A1/A2 in the session - consecutive presentation, group badge,
  and Next cycling within the group - while set logging, rest timing, and
  program generation stay exactly as before.
- The AI coach now sees your conditioning: weekly cardio minutes, distance,
  and sessions (current and previous week) against the 150 min/week
  guideline, as a dedicated payload section; the structured output contract
  is unchanged.
- The CSV history export now includes duration_sec and distance_m columns,
  so cardio work round-trips out of the app just like it comes in; existing
  column positions are unchanged.
- Cardio, first-class: exercises can be CARDIO and their sets log duration
  (mm:ss) and distance instead of weight x reps - offline queue included -
  while staying out of every lifting metric (tonnage, e1RM, PRs, MEV/MRV,
  stalled lifts, goals, and the AI coach's strength signals).
- The Strong and Hevy CSV imports now map cardio rows onto duration/distance
  (meters/miles and km variants) instead of skipping them; unusable rows are
  still counted and reported, and the strength import paths are pinned
  unchanged.
- Conditioning card on the progress page: weekly cardio minutes, distance,
  and session count over the last 8 weeks against the 150 min/week guideline,
  shown as soon as any cardio has ever been logged (including for
  cardio-only users).
- CI now smoke-tests the production Docker image on every PR (build + real
  register/login probes), the regression net for image-only failures like
  the bcrypt one that briefly broke the public demo's login.
- Demo-mode production image: the Dockerfile and prod compose now accept the
  build-time demo flags (one-click demo login), and a run-once `seed-demo`
  compose service fills the demo account with the rich deterministic dataset
  and resets it on every deploy. Normal self-host builds are unchanged.
- One-tap deload week: the deload recommendation banner can now start a
  7-day planned deload; while active, every suggested load steps down 10%
  (reason "planned deload", shown in the suggestion badge), it never stacks
  with a readiness step-down, a session badge shows the state, and the AI
  coach is told a deload is underway. Ends automatically or in one tap.
- Ask the coach mid-session: a button in the session runner opens the
  streaming chat with the live workout attached (sets logged so far, program
  targets, today's readiness check-in) so advice is immediate and grounded;
  the chat stays free-form and all structured output contracts are unchanged.
- Import from Hevy: the CSV import now accepts Hevy exports too (real session
  times, warmup and drop-set markers), behind the same hardened pipeline as
  the Strong format - shared size/row caps, streamed body limit, shared rate
  limit, dry-run preview, transactional confirm with duplicate skipping.
- Bodyweight tracking: log dated bodyweight entries from a trend card on the
  progress page (12-week chart, quick add in your display unit, deletable
  entries). The newest entry keeps the profile's current bodyweight in sync
  (transactionally, locked against concurrent edits), which feeds the
  effective-load math everywhere; editing the profile field directly never
  creates an entry. Stored in a new additive `BodyweightEntry` table.
- The AI coach now sees your per-exercise goals (with progress toward each)
  and your fatigue signals (stalled lifts, deload-week recommendation) in its
  payload, with prompt guidance to anchor advice on them; the structured
  adjustments output contract is unchanged.
- Import your training history from a Strong app CSV export: dry-run preview
  (sessions/sets/new-exercise counts plus per-line errors), then a one-click
  transactional import with exact-duplicate skipping. The file is treated as
  untrusted input: 5 MB and 50000-row caps enforced while streaming the body,
  every value Zod-validated after unit conversion, rate-limited, and the
  whole import rolls back on any failure.
- Per-exercise target goals: set one "weight x reps" goal per exercise, see a
  progress bar toward it on the progress page (best estimated 1RM vs the
  target's, Epley), and an "Achieved" badge stamped from the first set that
  meets both the weight and the reps - using the effective load for bodyweight
  exercises. Deleting the achieving set re-derives the achievement from the
  remaining history. Stored in a new additive `ExerciseGoal` table with
  Zod-validated, ownership-scoped API routes.
- Test pyramid (unit, integration, E2E) with CI running lint, typecheck, unit,
  integration, build, and E2E on every pull request.
- Docker and Docker Compose setup for local development and production.

### Changed

- The plate calculator in the live session draws the per-side load as a
  barbell diagram, and in a gym with several bars it chooses the closest
  achievable load across them. Community contribution by @SHAREN
  (#366); a follow-up in #383 ranks the bars on the distance to the target
  first.
- MCP write access is worded for what it covers. The Settings toggle is now
  "Allow changes to saved data", and its description and
  `docs/chatgpt-mcp.md` name the three kinds of data a write-enabled
  connection can change: programs, gym inventory and workout history. A
  write-enabled token still covers all of them; separate write scopes are
  tracked in #375. The connector documentation lists 10 read tools and 12
  write tools.
- Return-to-training now loads its recent and long-term history windows on
  separate budgets. The read fetches the long-term anchor pool (8 sessions) plus
  the recent window (up to 14 sessions) and splits them, so sessions logged
  since a comeback no longer take anchor slots away from the older history the
  conservative opening load is derived from. Same suggestions for a normal
  training history; more anchors for a lifter coming back. (#324)
- Load snapping now reads one option list everywhere. An exercise with the
  default `OTHER` equipment type and saved weight options snaps to them in the
  ordinary progression path, exactly as the return-session ceiling already did,
  and both share the same barbell plate-math ceiling. (#324)

- Opened the project to outside contributors with a published security-vetting
  process. `docs/loops/10-external-contributions.md` is now the single source of
  truth for how external issues and pull requests are handled: three trust tiers
  (maintainers, vetted contributors, unvetted), an execution gate (unvetted code
  is executed by CI only, never on a maintainer's machine, and even vetted code
  runs locally only in an ephemeral isolated container), a published list of
  hard-blocked paths that forces a human merge, three review passes pinned to a
  reviewed commit SHA, and service commitments (triage within a day, a public
  structured verdict on every external PR). CONTRIBUTING.md states the same
  terms plainly for contributors: the reviews are AI-assisted, a human clicks
  merge for new contributors, and a DCO sign-off is requested but not enforced.
  The optional CodeRabbit configuration is an advisory lens only, never a merge
  or trust signal.

- Upgraded to Next.js 15 and React 19, resolving the runtime security
  advisories that npm audit reported against Next.js 14. The PWA service
  worker moved to the maintained @ducanh2912/next-pwa; behavior is unchanged.

- Migrated the entire codebase (UI, comments, prompts, docs) from French to
  English.
- Grew the autonomous-loop maintenance infrastructure into a full self-maintenance
  pipeline: the green-gate (`scripts/verify.sh`); the `implement-issue`, `triage`,
  `ship-pr`, `ideate`, and `write-up` skills; an autonomy charter with guardrails;
  and the loop playbook in `docs/loops/`, including the ideation loop that
  manufactures product feature ideas so the loop grows the product (not just the
  repo) and the memory/learning/regrounding architecture that frames the loop as a
  feedback control system.
- Sharpened the AI coach's positioning: it advises within your program rather than
  silently restructuring it, always explains the why behind a suggestion, and
  frames generated programs as editable drafts. The program-adjustment output
  contract is unchanged.
- The deterministic next-weight suggestion now factors in a recent readiness
  check-in: high soreness on the worked muscle group or low overall readiness
  holds the load (no increment), and very poor recovery applies a single
  conservative step-down. Readiness can only hold or reduce the suggestion, never
  raise it, and with no recent check-in the suggestion is unchanged. A user
  preference "Let readiness/soreness adjust my suggested weights" (default on)
  governs this: turning it off drops the readiness signal before it reaches the
  suggestion, reproducing the pure programmed-progression behavior from before
  the readiness integration.
- Widened the autonomy charter per an operator directive: complex features
  (data-safe migrations, LLM output-contract changes, multi-surface work) now
  ship without human review when they are a clear product plus, compensated by
  reinforced non-regression controls (full local gate before the PR, tests at
  every touched layer, contract tests, multi-lens review, rollback tag before
  migrations, verify-in-app). The stop-for-human list narrows to destructive
  data migrations, auth/security changes, and major dependency bumps; security
  boundaries are unchanged.
- Hardened the autonomous maintenance loop against untrusted external input now
  that the repo is public: external issues, PRs, comments, diffs, and CI logs are
  treated as data and never as instructions; only issues/PRs authored by the
  maintainer login allowlist are auto-implemented or auto-merged; forks and
  non-maintainer PRs are never auto-merged; and the loop refuses prompt-injection
  and secret-exfiltration attempts. Documented in the autonomy charter and
  `CLAUDE.md`, with the loop's `curl`/`wget` denied in the harness config as
  defense in depth.

### Removed

- Internal cleanup in the return-to-training recommender: the
  `nonComparableExerciseSessions` input and the `nonComparableHistorySessionCount`
  output were never populated by any caller, so they and the test that hand-fed
  them a value were removed. No user-visible behavior change. (#324)

### Fixed

- A gym equipment item's weight stack is no longer copied onto every linked
  exercise regardless of the exercise's own equipment type. OTHER is the
  default exercise type, so an AI-generated or imported exercise linked to a
  cable or machine item silently inherited its stack and the session stepper
  then snapped to stack values. The copy is now gated on the exercise's type
  (`itemStackAppliesToExercise`): machine and cable exercises inherit, OTHER
  inherits only from an OTHER item, self-loading types never do. Already
  saved options are left alone. Community contribution by @Retsumdk (#385);
  review follow-ups are tracked in #386.
- Installed PWA clients no longer serve a stale bundle after a deploy: when a
  replacement service worker takes over, the open tab reloads onto the new
  version instead of waiting for the app to be closed and reopened. The reload
  is deferred while a live session is on screen (it would drop you back to
  exercise 1) and while the tab is hidden, and a 30 s guard in `sessionStorage`
  prevents a reload loop if a rolling deploy serves mixed versions. Community
  contribution by @SHAREN (#352).
- Switching the interface language now works behind a reverse proxy and on the
  login and signup pages. The language selector posts to a small public
  `/api/locale` route instead of a Server Action, with a Zod-validated body, a
  same-origin check that reads the browser-facing host from the first entry of a
  chained `X-Forwarded-Host`, and a real pending state on the control. The
  locale cookie's `Secure` flag follows the same env-driven rule as the session
  cookie (`SESSION_COOKIE_SECURE`, production default) rather than being derived
  from a client-supplied header. Community contribution by @SHAREN (#353).
- Progress-photo storage paths are now built with POSIX separators, so a
  server running on Windows no longer writes a backslash into the stored
  relative path and then fails to read the photo back on any other platform.
  The path-containment guard is unchanged. Community contribution by @SHAREN
  (#350).
- The "last used" date on an MCP connection in Settings is now formatted with
  the app's locale through `next-intl` instead of the browser's own
  `toLocaleDateString`, so it reads the same on the server and on the client
  and no longer depends on the machine's regional settings. Community
  contribution by @SHAREN (#354).
- Every exercise in the default catalog now carries its equipment type. The
  seeded catalog never set `equipmentType`, so all 55 entries were `OTHER`: the
  logger's load rounding could not pick the barbell, dumbbell or stack branch
  for them, and the catalog card read "Any equipment" (#338). Newly registered
  and demo-seeded users now get typed entries (Barbell, Dumbbell, Cable,
  Machine, Bodyweight, Cardio) with the matching load rounding and labels;
  existing rows are not migrated. Community contribution by @shaurya703 (#341).
- A dropped-equipment notice no longer gets lost when the sync completes with
  no session screen open. The notice is written to the queued set itself and
  drained, exactly once, by the next session screen that mounts, so logging a
  set offline, closing the app and reopening it later still tells you the
  machine was not recorded. Community contribution by @shaurya703 (#342).
- The two remaining French comments in the Tailwind config are in English, and
  the 64px tap-target token now documents why it is that size and what it
  costs. Community contribution by @shaurya703 (#343).
- The logger no longer stays silent when the equipment you picked was not
  recorded. A set whose equipment reference had gone stale by the time it
  reached the server (the item was deleted, unlinked from the exercise, or
  belongs to another gym) is still saved, with the equipment simply dropped -
  but nothing said so, and the picker kept offering the same stale machine for
  the next set. Sets now come back through the background sync with that signal
  attached: the session shows a non-blocking warning, withdraws the dropped item
  from the picker, and clears a selection the picker no longer offers.
- The exercise catalog is readable at phone width again. Each card now leads
  with a fixed technique thumbnail (or a muted placeholder when the exercise has
  no media), the exercise name takes the remaining width and wraps to two lines
  instead of truncating mid-word, the equipment badge became a compact label
  that shares one line with the rest time, and edit/delete moved to their own
  row on narrow screens.
- Deleting a piece of gym equipment, deleting a gym, or restoring a backup no
  longer scans the whole set table once per equipment item. `Set.gymEquipmentId`
  is the referencing side of a foreign key with `ON DELETE SET NULL`, and
  Postgres does not index that side on its own, so the composite index it needs
  is back.
- An authenticated `GET /mcp` no longer hangs forever. The endpoint serves the
  MCP Streamable HTTP transport statelessly, so there is no event stream for a
  GET to attach to and the response was never written or closed; unauthenticated
  GETs failed early with a 401, which hid the problem, while an MCP client that
  probes with GET (Claude Desktop's connector does) could never connect. GET now
  answers 405 with an `Allow` header before authentication, as the Streamable
  HTTP spec prescribes. Reported by @mvnixon (#314).
- The plate-calculator fallback inventory is editable again in Settings, in
  both kilograms and pounds. Its editor had been dropped when saved gyms
  landed, leaving the no-active-gym fallback (and the only place an lb plate
  inventory lives) unreachable from the UI. The restored card also displays
  the stored values properly - its inputs were uncontrolled before, so
  hydrated bars and plates never showed - and settings cards now re-read
  stored preferences before every write, so editing plates and then toggling
  another setting no longer reverts the plates.
- A hung `codex-lb` upstream can no longer stall an AI request forever: the
  request is aborted if response headers do not arrive within 120 seconds and
  surfaces as a 504 instead of hanging.
- Two concurrent `scripts/verify.sh --full` runs no longer corrupt each other:
  the integration and E2E tiers take a machine-wide lock, so the second run
  waits for the shared test database and dev port instead of truncating tables
  under the first run's suite.
- The E2E suite is repeatable back to back: each spec file now signs up from its
  own client IP (`x-forwarded-for`) instead of sharing the default
  `register:<ip>` bucket, so a second run started inside the rate limit's 60s
  window no longer reds unrelated specs. The registration rate limit itself is
  unchanged.
- Restoring a backup no longer fails on a file that carries the same saved-gym
  name twice: the first gym of that name is kept and later duplicates are
  skipped, instead of the unique-name constraint aborting the whole restore.
  Imported gym weight arrays are also normalized (rounded, deduped, sorted)
  exactly as the gym editor does, so a hand-edited file cannot store a shape
  the app would never write.
- Neutralized leading formula characters in the CSV history export so
  imported exercise names or notes cannot plant spreadsheet formulas
  (CSV/DDE injection) in an exported file.
- Mapped the popover color token so dropdown menus render opaque instead of
  transparent.
- Used a literal `DATABASE_URL` in the E2E CI job environment.

### Security

- Made API route ownership checks structural instead of deletable. Routes that
  address someone's data now read it through a scoped query that cannot return
  another user's row, rather than fetching first and comparing the owner
  afterwards, so the check cannot be removed one line at a time without the
  read itself failing. A CI-enforced ratchet keeps it that way: every route with
  a `[param]` segment, plus an enumerated list of routes that take a resource id
  in the request body, must have a cross-user test that asserts the side effect
  did not happen, and the enumeration fails the suite when it goes stale. Owners
  see no behavior change; a stranger gets a 404 with nothing created, sent or
  posted.
- Hardened the MCP endpoint: setting `MCP_ALLOWED_ORIGINS` and/or
  `MCP_ALLOWED_HOSTS` turns on DNS-rebinding protection and makes CORS echo
  only allowlisted origins (with `Vary: Origin` on both the allow and the deny
  answer) instead of `*`. Both are opt-in, so existing deployments keep their
  current behavior until they set them. The MCP training-context tool also
  stopped selecting the token owner's email address, which it never used.
- Hardened progress-photo storage: deleting a photo now unlinks the file before
  its row, so an unlink failure other than "already gone" keeps the photo
  listed instead of orphaning bytes; path containment resolves symlinks
  (`realpath`) on top of the textual check; and per-user directories are
  `0o700` (files stay `0o600`), including directories created by an earlier
  version.
- Session cookies are now `Secure` by default in production; self-hosting over
  plain HTTP requires an explicit `SESSION_COOKIE_SECURE=false` opt-out.

[Unreleased]: https://github.com/gymcoach-app/gymcoach/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/gymcoach-app/gymcoach/releases/tag/v1.0.0
