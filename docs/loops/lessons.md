# Lessons (the staging area for self-learning)

This is **procedural memory in waiting**. A lesson here is not "learned" until it has
**graduated** - edited a skill or `CLAUDE.md`/the charter so the behavior changes
automatically next time - or been explicitly marked **accepted risk**. See
`docs/loops/09-memory-and-learning.md` for why (a deep log no one re-reads changes nothing).

`write-up` (`05`) harvests new lessons here each run and graduates the general ones. Keep
entries **specific and actionable**, prune duplicates, and never let this file become an
un-pruned dump.

Format per entry: trigger/evidence, the lesson (actionable), and **Status** = `graduated
(-> where)` or `accepted risk (why)`.

## Lessons

### L1 - Trust-gate on the login allowlist, never `authorAssociation == OWNER`
- **Trigger:** building the public-repo guardrail (#54/#56). The skeptic suggested gating on
  `OWNER`; the loop's own account `JulienAu` is a `COLLABORATOR`, not `OWNER`, and
  `authorAssociation` is not even a `gh ... --json` field.
- **Lesson:** gate auto-implement/auto-merge on `author.login in {JulienAu, Julien-Au}`
  (GitHub authorship is authenticated, so this is the real control). Requiring `OWNER` would
  lock the loop out of its own work and destroy autonomy.
- **Status:** graduated -> `07-autonomy.md` "Untrusted external input" + `implement-issue`,
  `ship-pr`, `triage` skills (#56).

### L2 - A post-merge red on `main` is usually transient infra, not a regression
- **Trigger:** two `main` CI runs red-failed at the integration job's "Initialize
  containers" step (`Docker pull failed`); the tests never ran. PRs had been green.
- **Lesson:** before assuming a regression, read which *step* failed - a Docker/registry
  pull failure is infra; re-run the job. Also: PRs cut from the same `main` and merged close
  together can be green alone but need a re-check merged ("green separately, red together").
- **Status:** graduated -> CI hardened: Postgres pulled from the rate-limit-free ECR Public
  mirror; the action runtimes bumped `checkout@v5`/`setup-node@v5` (which run on Node 24) and
  CI `node-version` 20 -> 22 to match the nvm toolchain (#67). Re-check-merged behavior: ship
  one PR at a time and let the gate run on the merged result (accepted process, noted in `09`).
  Reconfirmed during the first ideate batch: a "job was not acquired by Runner" failure (GitHub
  Actions infra, not a step in our workflow) was read as infra and re-run, not treated as a
  regression - exactly the L2 discipline.
  Follow-up 2026-10-13 (#381): the "rate-limit-free" mirror was not. Over the last 100 CI runs
  (115 attempts since 2026-09-22), 30 attempts (26%) died at the Postgres pull, and all 37
  failed pull jobs whose logs were read said `toomanyrequests: Data limit exceeded` from
  `public.ecr.aws`. The jobs now start Postgres through `.github/actions/start-postgres`:
  the image is pinned by digest, restored from the Actions cache, and on a cache miss pulled
  by digest from `mirror.gcr.io`, the ECR public mirror or Docker Hub in turn (same index
  digest on all three), then saved to the cache. A choice of mirror is not a fix; removing
  the per-run dependency on any one external registry is. A cache entry whose image ID does
  not match the pin fails closed with no fallback pull; clear it with
  `gh api -X DELETE "repos/gymcoach-app/gymcoach/actions/caches?key=<key>"` (gh 2.4.0 has no
  `gh cache`) and re-run.

### L3 - The orchestrator owns CI-watch and merge; subagents stop at the PR
- **Trigger:** background maintainer-tick agents repeatedly terminated early - they ended
  while "watching CI" before merging, leaving green PRs unmerged.
- **Lesson:** an implementation subagent should implement -> verify -> push -> open the PR
  and **STOP**. The driving thread (orchestrator) owns the deterministic CI-watch + squash
  -merge. This both fixes the early-termination and matches "one linear writer" (Cognition).
- **Status:** graduated -> `implement-issue` and `ship-pr` operational notes.

### L4 - A fresh checkout/worktree needs `npm ci` (+ native rebuild) and a migrated test DB
- **Trigger:** the green-gate failed in a fresh git worktree - `npx prisma` pulled the
  latest Prisma (wrong major), and `bcrypt`'s native binding was missing.
- **Lesson:** in any fresh checkout/worktree, run `npm ci` first (worktrees do not share
  `node_modules`), `npm rebuild bcrypt` if the native binding is missing, and
  `prisma migrate deploy` against the test Postgres on :5434 before integration/E2E.
- **Status:** graduated -> `implement-issue` and `ship-pr` operational notes. Extended by
  **L23**: the migrated-DB half is not about the checkout at all, it is about the container.
  The migrated-DB half is **resolved** by `scripts/test-db.sh` (roadmap Milestone 2):
  `verify.sh --full` now migrates the test database itself; `npm ci` and the native rebuild
  still apply.

### L5 - This environment's `gh` is an older build; some flags do not exist
- **Trigger:** `gh label`, `gh issue close --reason/--comment`, `gh run rerun --failed/--job`,
  and `--json authorAssociation` all failed as unknown.
- **Lesson:** prefer `gh api` (e.g. labels, `author_association`) and two-step flows
  (`gh issue comment` then `gh issue close`); do not assume the newest `gh` surface.
- **Reinforced 2026-09-04, and it is worse than "the flag is missing":** `gh pr checks <n>
  --watch` on this machine's `gh` 2.4.0 prints `unknown flag: --watch` and **exits 0**. A
  missing flag that fails loudly is an inconvenience; one that fails silently with a success
  status is a gate that can be read as green without a single check having been resolved -
  exactly the shape of failure the charter cares about. The general rule: for any `gh` call
  whose answer is a verdict, decide on the *parsed output* (`--json`), never on the exit
  status.
- **Status:** graduated -> `ship-pr` step 2 now says to poll
  `gh pr view <n> --json statusCheckRollup` (or `gh pr checks <n>` in a loop) instead of
  `--watch`, and to decide on the check conclusions rather than on an exit code. The broader
  "this environment's `gh` is old, prefer `gh api` and two-step flows" part stays an accepted
  operational risk, recorded here so future runs do not rediscover it.

### L6 - Prisma's generated `Set` model type shadows the global `Set`
- **Trigger:** the consistency-card lib (#71) needed a `Set<string>` of distinct trained days,
  but `import type { Set } from '@prisma/client'` (the workout-set model) is in scope across
  `lib/`, so a bare `Set<string>` / `new Set()` resolves to the Prisma model and the typecheck
  fails (`lib/stats.ts`).
- **Lesson:** in any `lib` module that touches both the Prisma `Set` model and JS collections,
  reference the runtime `Set` via `globalThis.Set` (type `globalThis.Set<...>`,
  value `new globalThis.Set(...)`) rather than the bare name. See `lib/stats.ts`
  `trainingConsistency`.
- **Status:** accepted risk - a narrow naming collision specific to this schema's `Set` model,
  not a recurring loop behavior; recorded so future `lib` work does not rediscover it under a
  red typecheck.

### L7 - Serialize tasks that touch the same file: wait for the prior PR to MERGE before spawning the next
- **Trigger:** the second ideate batch queued #81 and #82, which both edited `lib/stats.ts` and
  the progress dashboard. The two implement agents overlapped, so the second branch was cut from
  a `main` that did not yet contain the first's additions and hit a merge conflict (resolved by
  merging `main` into the branch and keeping both additions).
- **Lesson:** when two queued issues touch the same file(s), serialize strictly - do not spawn
  the next implement agent until the prior PR has actually **merged**, so the next branch cuts
  from a base that already contains the earlier change. Unrelated tasks may still overlap at the
  stage level; this rule is specifically for **same-file** tasks. This sharpens the existing
  "one writer per task" note (`implement-issue`/`ship-pr`) and `09`'s stage-vs-writer concurrency
  ("green separately, red together"): those cover the principle; this makes the trigger concrete -
  shared file means serialize on merge, not just on branch.
- **Status:** graduated -> orchestration practice (`06-orchestration.md` decision order + the
  "one linear writer per task" rule in `09-memory-and-learning.md` / `implement-issue` /
  `ship-pr`): same-file queued issues are dispatched one at a time, gated on the prior merge.

### L8 - A nested run without the spawning tool cannot satisfy the independent-review protocol by itself
- **Trigger:** the background maintainer tick implementing #90 (PR #95) had no subagent-spawning
  tool in its environment, so it executed the "multi-lens review" itself - the author grading
  its own homework, which the charter forbids. The orchestrator ran an independent post-merge
  review as a backstop; it confirmed ownership/migration/math were sound but found a real
  data-lifecycle defect the author had missed (deleting the achieving set left a goal
  permanently "Achieved"), fixed the same day in #97.
- **Lesson:** a self-executed review pass is not the subagent challenge. When a nested run
  cannot spawn an independent reviewer, it must flag that in its report, and the orchestrator
  must run an independent post-merge review as the very next action (or hold the PR pre-merge
  when feasible). The author reliably misses its own blind spots even when honestly running
  multiple "lenses" - independence, not effort, is what catches the defect.
- **Status:** graduated -> charter (`07-autonomy.md`, "Subagent challenge protocol"): the
  no-reviewer-available case is now an explicit rule with the post-merge backstop.
- **Reinforced (2026-08-20).** Two of the five PRs in that batch shipped a REAL defect that
  the author's own gate (green `verify.sh`, green CI 5/5, the author's own re-read) had
  missed, and the independent pre-merge review found both. #297: adding a second settings
  writer turned the pre-existing spread-own-state write pattern into a live clobber - editing
  the plate inventory and then toggling vibration reverted the plates, because each card wrote
  its own mount-time copy back (fixed by re-reading `localStorage` before every write in BOTH
  writers, with a symmetric regression test). #298: the flock fd 9 leaked into the `npm`
  children, so a zombie next-server surviving an interrupted run could hold the shared-infra
  lock forever while the blocking `flock` had no timeout (fixed with `9>&-` on both npm calls,
  `flock --wait 3600`, and an actionable failure message). Both defects are the same shape -
  a *new* piece of code makes an *existing* pattern unsafe, which is exactly the blind spot an
  author has after writing the new piece. The rate (2 real defects in 5 PRs) is the argument
  for keeping the review pre-merge and independent even when everything is green; treat a
  CLEAN verdict as information, not as the expected outcome.
- **Reinforced again (2026-08-27).** Third consecutive batch where the independent pre-merge
  review found real defects - this time in the external-contributions POLICY PR (#315), not in
  feature code, which is the harder case because the artifact is prose and its bugs read as
  ordinary sentences. Verdict NOT READY with 3 blocking findings: the new hard-block path list
  was written so it applied to the maintainer tier too (it would have silently ended the loop's
  own auto-merge autonomy), the `ship-pr` skill still executed unvetted code at its fix-a-red-gate
  step although step 1 forbade exactly that, and `i18n/**` was missing from the hard-block list
  while `messages/**` was listed. All fixed on the branch, re-review READY. Same shape as the
  code cases - the author wrote the new rule and could not see where it contradicted the rest of
  the system - so documents that change how the loop behaves get reviewed with the same
  independence as code, not skimmed because they compile trivially.

### L9 - Gates rot, permissions creep: schedule the meta-checks
- **Trigger:** an external loop-engineering writeup (2026-06-11) listed two failure modes
  our system had no answer for: a test that approved a fix can silently stop catching the
  regression it was written for ("gates rot" - we had never reverted a fix to confirm its
  test fails), and permission scope creep in an unattended loop's settings.
- **Lesson:** the loop's own controls need periodic verification, not just existence. A
  gate is only as good as the last time someone proved it can fail; a permission list is
  only as tight as its last re-read.
- **Status:** graduated -> `triage` skill (sources 6 and 7: monthly gate spot-check with
  revert-the-fix verification, ~30-day permissions re-audit), and the write-up skill now
  records the accepted-change rate per batch. External validation noted: the rest of the
  writeup's recommendations (maker/checker split, state files, objective gates, hard
  stops, regrounding spec) were already implemented here.

### L10 - Close the gate's cheat path and stop retrying what just failed identically
- **Trigger:** an external "self-improving loop" writeup (2026-06-11) review against our
  system. Two rules we relied on implicitly but had never written: nothing forbade a tick
  from getting a red gate green by weakening a test (deleting/skipping it, loosening an
  assertion, swallowing the error), and nothing said what to do when the same error
  repeats - the 3-attempt cap allowed three identical guesses in one tired context.
- **Lesson:** (a) "fix the code, never the test" must be an explicit rule wherever the
  gate is described - a weakened test is a defect, and reviewers should treat it as one;
  (b) two identical failures in a row mean the fixer is guessing - the next attempt
  belongs to a fresh-context fixer subagent (re-diagnose from scratch), not retry #3.
  Same independence principle as L8, applied to fixing instead of reviewing.
- **Considered and declined from the same writeup:** PostToolUse/Stop hooks running
  tsc/tests on every edit or stop. Our loop verifies at task boundaries (verify.sh is
  mandatory before any PR); per-edit hooks would add ~15s latency to every edit in every
  session for marginal gain in a batch-oriented loop. Accepted decision, not a gap.
- **Status:** graduated -> CLAUDE.md (green-gate section), `ship-pr` step 3,
  `implement-issue` step 5.

### L11 - A tick that died mid-run can come back as a zombie writer: stop it before relaunching
- **Trigger:** a maintainer tick died on a transient API 529, the orchestrator relaunched a
  fresh tick into the same checkout, and the dead tick later re-woke and wrote concurrently
  in the working tree while the new tick was implementing #145 (the new tick caught it,
  verified every line against the spec, and the independent review confirmed nothing
  foreign landed - but only luck made the two writers converge on the same spec).
- **Lesson:** "one writer per checkout" applies to dead agents too. Before relaunching a
  replacement tick into the same working tree, explicitly stop the dead task (TaskStop) or
  confirm it can no longer wake; on relaunch, the new tick should `git status` first and
  treat unexpected tree changes as a stop-and-reground signal, not something to absorb.
- **Status:** graduated -> `06-orchestration.md` (relaunch-after-crash rule) and the
  orchestrator's memory; review prompts after any two-writer episode must include an
  injected-code scan (done for #149, verdict clean).

### L12 - Recorded demo media was never verified for content: a clip of an error page passed every gate
- **Trigger:** the operator reported "Application error" showing in the README demo videos.
  The committed GIFs are produced by scripts/record.mjs, which used a `tryClick` that
  swallowed every failure and never asserted the app was healthy - so a recording made
  against a crashed/stale server (which happened twice this session when a zombie next-server
  held the port) produces a webm of the Next.js error overlay, and nothing downstream
  (verify.sh, CI, docker-smoke, the human skim) ever looks at the *content* of a clip. Green
  everywhere, broken on the page.
- **Lesson:** generated media is an output that needs its own gate. The cheapest correct
  place is at capture: the recorder must fail loudly (non-zero exit, footage discarded) if
  the page ever shows an error overlay / a 404 / a 5xx / an uncaught pageerror. Because the
  only way a committed GIF is produced is through the recorder, a self-verifying recorder
  closes the loop without OCR on the committed file.
- **Update (2026-06-12):** the SAME gap existed in scripts/screenshots.mjs - two of the four committed README screenshots (progress.png, catalog.png) were the "Application error" page, captured during the same stale-server episode. Both scripts now self-verify identically.
- **Status:** graduated -> scripts/record.mjs AND scripts/screenshots.mjs now watch pageerror + >=500 responses and
  asserts on-screen error text after every click and at each scenario's key step, exiting 1
  and discarding the webm on any hit (proven with a negative probe: pointing it at a 404
  route aborts). The write-up skill's media step references this. Also a reminder of L11:
  the stale-server episodes that caused the bad captures were zombie next-server processes -
  kill servers/ports before recording.

### L13 - A major framework upgrade is tractable as ONE careful PR when you lean on the codemod, swap the unmaintained plugin, and use the image smoke test as the net
- **Trigger:** issue #169 (Next 14 -> 15, the stop-for-human major bump) was operator-authorized. Done as one branch: bump next/react/types + eslint-config-next; replace the unmaintained next-pwa with the maintained @ducanh2912/next-pwa (the real blocker - the old plugin has no Next 15 support); run the official `next-async-request-api` codemod for the cookies/params/searchParams async change (23 app files + lib/auth), then fix the integration tests that call handlers with sync `{params}` to pass `Promise.resolve({...})`.
- **Lesson:** the migration surface for a major Next bump is mostly mechanical IF (a) you scope the dependency-compat blockers first (here: only the PWA plugin was incompatible; Radix/recharts/next-themes/testing-library were all React-19 ready), (b) you use the official codemod rather than hand-editing the async-API surface, and (c) you treat the production Docker image as the load-bearing gate - the docker-smoke CI job (built for the bcrypt episode, lesson around #127) is exactly what proves the standalone runtime survived; verify it locally before merge AND let CI re-run it. The npm-audit goal: the 14 RUNTIME Next CVEs cleared; the residual advisories are build-time only (workbox toolchain behind the PWA plugin), an accepted-risk end state, not a failure.
- **Status:** accepted approach for future major framework bumps; rollback baseline tagged before the work (autonomy-baseline-2026-06-13-next15). The remaining workbox build-time advisories would need a Serwist migration (bigger, separate).

### L14 - Branch BEFORE editing: after `git switch main`, the first edit must be on a task branch
- **Trigger:** twice now (#259 GPX-track on 2026-06-23, and the TCX-track work on 2026-06-30) I committed and pushed a feature DIRECTLY to `main`. Both times the cause was identical: a prior step ended with `git switch main` (to sync / merge a previous PR), then the next task's edits started without a `git switch -c` - so the work landed on `main`, bypassing the PR + pre-merge review gate (a CLAUDE.md rule).
- **Lesson:** the dangerous moment is the START of a new unit of work that follows a `main` checkout. Make branching the FIRST action of any task that will edit files - `git switch -c <type>/<slug>` before the first Edit/Write, not after. Recovery when it happens anyway: CI runs on push to `main` (so the change is still gated), but run the independent review POST-HOC and fix any finding forward via a real PR; never force-push to "undo" shared `main`. Both slips ended green + reviewed SHIP, but a gate-skip is exactly what the charter forbids - the fix is the habit, not the recovery.
- **Status:** standing rule. If a turn begins on `main` and will write code, branch first.

### L15 - Concurrent ticks must not share one working tree: isolate with git worktrees, or serialize
- **Trigger:** 2026-07-15 batch. Two ticks ran against the SAME checkout at once: the #278
  ship tick did `git switch main` (to sync the merged PR) while the #270 dev tick still had
  uncommitted work in that same tree. The switch + a stray commit put an intermediate commit
  (`a49e21f`) directly on `main` - a breach of hard guardrail 1 (never commit to `main`).
  This is a DIFFERENT cause than L14: L14 is one writer forgetting to branch; L15 is two
  writers sharing one tree, where even a correctly-branched tick is unsafe because another
  tick can move `HEAD`/`main` and capture its uncommitted work. Remediated without
  force-push: revert `fe25d66` restored `main` to `b2221f5` exactly (CI green), work
  cherry-picked onto a feature branch and shipped as PR #279.
- **Lesson:** a git checkout is single-writer state. Two ticks in one working tree race on
  `HEAD`, the index, and the branch pointer - one tick's `git switch`/commit can strand or
  mis-attribute the other's work onto `main`. The orchestrator must give each concurrently
  running dev/ship tick its OWN git worktree (`git worktree add`), so branch checkouts and
  commits never collide; until worktree isolation is in place, same-checkout ticks must be
  strictly SERIALIZED (never overlap two ticks in one tree). Extends L7/L11 ("one writer per
  checkout") from same-file and zombie-writer cases to the general concurrent-tick case, and
  makes the control structural (separate trees) rather than behavioral (remember to branch).
- **Status:** graduated -> `06-orchestration.md` ("Concurrent ticks: one worktree each"):
  concurrent dev/ship ticks get isolated `git worktree`s; without isolation, serialize
  same-checkout ticks. Recovery when a commit still lands on `main`: revert forward (never
  force-push shared history), then re-ship via a proper PR.
  **Confirmed in production 2026-09-04:** three dev ticks ran concurrently in
  `../gymcoach-wt-<n>` worktrees off the same base, on file-disjoint issues - three PRs, zero
  conflicts, three green first-pass CI runs, no `main` breach, with the L16 `flock`
  serializing the three `--full` gates unprompted. Now written into `06-orchestration.md` as
  the confirmed parallel-dev pattern rather than a contingency.
  **Enforced 2026-10-13:** the main checkout is now off limits for HEAD-moving git commands
  from any subagent (PreToolUse hook `automation/hooks/guard-git.cjs`, see L38; Claude Code
  marks a subagent's hook input with `agent_id`): a subagent that needs a branch works in its
  own worktree; the operator's and orchestrator's main session keeps the main checkout.
  This covers L15 only partly: the hook restricts subagents, so two MAIN sessions sharing the
  primary checkout (two operator or orchestrator sessions at once) are not prevented from
  racing on `HEAD`; that case still relies on the one-orchestrator-per-checkout rule.

### L16 - Isolated worktrees are not enough: the shared test Postgres (:5434) and dev port (:3031) also need a lock
- **Trigger:** 2026-07-22 batch. Two loop sessions ran `bash scripts/verify.sh --full` at the
  same time from SEPARATE git worktrees (so L15 was satisfied - no shared checkout). They still
  collided on shared INFRA: both point at the one test Postgres on host port 5434 and both bind
  the dev/E2E server on 3031. One run's `TRUNCATE ... CASCADE` reset the DB while the other was
  mid-suite, and the port was contended, yielding a spurious E2E failure that was green on an
  isolated re-run.
- **Lesson:** worktree isolation fixes the git-state race (L15) but not the runtime-infra race.
  The integration/E2E tiers assume single-tenant ownership of :5434 and :3031; two concurrent
  `--full` runs violate that assumption and corrupt each other non-deterministically. The fix is
  structural (a lock around those tiers, or a per-run unique DB name + free port), not "remember
  not to overlap."
- **Status:** graduated -> filed **#283** to serialize-or-isolate the shared test infra. INTERIM
  rule until #283 lands: the orchestrator must not run two `verify.sh --full` invocations against
  :5434/:3031 concurrently - serialize them (a green isolated re-run of the failed tier is the
  tell that a red was this contention, not a regression; acknowledge the actual failing step
  before re-planning, per L2).
- **Resolved by #298 on 2026-08-20.** `scripts/verify.sh --full` now takes a machine-wide
  `flock` on `${TMPDIR:-/tmp}/gymcoach-test-infra.lock` around the integration and E2E tiers,
  so a second concurrent run prints a wait notice and blocks instead of truncating the first
  run's database. Verified against a real 300s lock holder rather than asserted. The control
  is structural, so the interim "do not overlap two `--full` runs" rule is retired - but the
  lock is per machine and per lock file: two runs with different `TMPDIR`s, or an integration
  tier invoked outside `verify.sh`, still bypass it.

### L17 - The E2E tier is not repeatable back to back: the app's own register rate limit reds unrelated specs
- **Trigger:** 2026-07-27 batch (#282). One tick ran `verify.sh --full` and then, to confirm a
  flake, re-ran the E2E tier twice more within a couple of minutes. Different specs failed each
  time (`measurements` on `ECONNRESET`, then `auth` + `deload` stuck on `/signup`) while the
  change under test touched only progress-photo storage. CI, running the suite once, was green
  on the first try.
- **Lesson:** the E2E specs sign up through the real API, which enforces `register:<ip>` at 5 per
  60s. A suite run consumes most of that budget, so a second run inside the window starves the
  specs that sign up through the UI (the ones that cannot set a distinct `x-forwarded-for`). This
  is self-inflicted: re-running "to check the flake" is exactly what causes the next red, and the
  moving target of which spec fails is the tell. Distinct from L16 - that is two CONCURRENT runs
  contending on shared infra; this is one session running SEQUENTIALLY too fast.
- **Status:** graduated -> `CLAUDE.md` (green-gate section) now states the tier is not safely
  repeatable inside a minute and how to read an auth/signup red after a recent run. Filed **#292**
  to make the UI-signup specs use a per-spec client IP so the suite stops sharing one bucket.
- **Resolved by #294 on 2026-08-20.** The root cause (one shared bucket) is gone: the five specs
  that sign up through the UI now each set a dedicated `x-forwarded-for` via
  `test.use({ extraHTTPHeaders })`, and three client IPs accidentally reused across API-signup
  specs were deduped. The rate limit itself was left untouched (fix the code, not the test).
  Acceptance was measured, not assumed: a second `npm run test:e2e` started immediately after the
  first, inside the 60s window, was green 17/17 both runs. `CLAUDE.md` now says back-to-back runs
  are expected green. Residual caveat kept: the guarantee is bounded, not unconditional - on CI
  (`retries: 2`) one flaky spec can burn up to three of its bucket's five registers, so a flaky
  run combined with a re-run inside the same minute can still trip the limit. The interim "wait
  out the minute" rule is retired; **#283** (concurrent runs sharing
  :5434/:3031, lesson L16) is a different race and is still open.

### L18 - Running the green-gate on an external PR is remote code execution on the operator's host
- **Trigger:** the 2026-08-27 operator directive to encourage outside contributions. The first
  draft of the process had the loop check an external PR out into a git worktree and run
  `bash scripts/verify.sh` on it before reviewing the diff. The independent challenge of that
  design (run BEFORE adoption, not on the diff) named what the draft had treated as routine: the
  gate executes the contributor's test files, `vitest.config.ts` and any `postinstall` hook as
  the operator's own user, with `.env` and an authenticated `gh` token in reach. A worktree is a
  filesystem convenience, not a security boundary, and "read the diff first" does not fix it -
  reading the diff is what the execution was supposed to help with.
- **Lesson:** for code the loop did not author, "just run the tests to see if it works" IS the
  attack. The executor must be the sandbox that already exists: CI runs on a disposable runner
  with no operator secrets, so CI is the only thing that executes an unvetted PR, and the local
  gate happens after a human merges, never before. Author trust does not relax this (trusting a
  contributor is not a property of their next diff); where local execution of external code is
  genuinely needed it belongs in an ephemeral isolated container. Generalize it: any loop step
  that says "run it to check" on input the loop did not write is an execution decision and must
  be written down as one.
- **Status:** graduated -> `docs/loops/10-external-contributions.md` (trust tiers + the execution
  gate + the hard-block path list), the charter's trust section, `CLAUDE.md`, and the `triage` /
  `implement-issue` / `ship-pr` skills (#315). Residual risk recorded for the operator in the same
  batch: `main` has NO branch protection (the loop account is not an admin and cannot add it), so
  every control here is behavioral until a human enables it - the cheapest, highest-leverage fix
  available and the one thing the loop cannot do for itself.

### L19 - "CI is green" is a claim about a commit: resolve check runs by head SHA, never by PR
- **Trigger:** 2026-08-28, merging SHAREN's #312. The PR's checks summary read 6/6 green, and the
  check runs behind it belonged to the PREVIOUS head - the contributor had pushed a fixup and the
  new head had not been checked yet. Across #312 and #313 the contributor pushed five times during
  review, and each push silently aged both the CI verdict and the loop's own pinned review.
- **Lesson:** a green summary answers "has this PR ever been green", not "is the code I am about to
  merge green". Before merging anything the loop did not author, resolve the check runs against the
  current head SHA through the API and compare that SHA to the one the review was pinned to
  (`--match-head-commit`); if they differ, re-review, do not merge. The failure is silent and looks
  exactly like success, which is why it needs a mechanical step rather than attention. Corollary:
  the review verdict and the CI verdict must be pinned to the SAME SHA, or one of them is about
  code that no longer exists.
- **Status:** standing rule, not yet graduated. It belongs in `10-external-contributions.md` (the
  review-passes section already pins reviews to a SHA but says nothing about check runs) and in the
  `ship-pr` skill's merge preconditions; the next edit to either should encode it.

### L20 - Before calling an index reader-less, check whether the DATABASE is the reader
- **Trigger:** the 2026-08-27 review of #313 called `Set_gymEquipmentId_completedAt_idx`
  reader-less because no application query used it, and the contributor removed it on that basis.
  Wrong: the FK is `ON DELETE SET NULL` with `relationMode` unset, so Postgres has to locate the
  referencing `Set` rows on every equipment deletion (single delete, gym delete cascade, and backup
  restore, which cascades across every equipment row the user owns), and Postgres does not index
  the referencing side of a foreign key. The advisory CodeRabbit lens had the mechanism right where
  the loop's own review had it wrong.
- **Lesson:** "no reader in application code" is the wrong question when a database-level
  referential action is the reader. Before recommending that an index be dropped, read the schema
  for `ON DELETE`/`ON UPDATE` actions and cascade paths on that column, and remember that only the
  referenced side of an FK is indexed automatically. More generally: a review finding that tells a
  contributor to DELETE something needs the same evidence bar as one that asks them to add
  something, because the loop's mistake gets implemented by someone else's hands.
- **Status:** graduated -> **#325** filed to restore the index, with the provenance (which lens was
  right, and why) written into the issue rather than the index quietly re-added. The general rule
  is a standing review-practice rule; it also stands as the first concrete evidence that the
  advisory third-party lens earns the slot the policy gives it.

### L21 - A tick must never end its turn waiting on a background process
- **Trigger:** 2026-09-04, the three-worktree parallel batch. Two of the three dev ticks
  backgrounded a prerequisite (`npm ci`, `next start`) and then ended the turn saying they
  were waiting to be notified when it finished. Nothing notifies them: a subagent tick is not
  re-woken by a background job completing, so both sat done-but-unfinished until the
  orchestrator noticed and resumed them. Both then completed normally - the work was never
  wrong, only stalled, which is exactly why it is easy to miss.
- **Lesson:** "start it in the background and wait" is a pattern borrowed from an interactive
  session, where a human is still at the keyboard to react. Inside a loop tick there is no
  such observer, so a backgrounded prerequisite converts an autonomous tick into one that
  needs a babysitter - it spends orchestrator attention, the scarce resource the loop exists
  to save. Anything a tick NEEDS before it can continue runs synchronously (raise the tool
  timeout rather than backgrounding it); anything that must run detached, such as a dev
  server, is polled until it answers. Not to be confused with L3: L3 says stop at the PR and
  do not block on CI, which is a deliberate hand-off to another tick. This is the opposite
  failure - stopping mid-task with nothing on the other side of the wait.
- **Status:** graduated -> `implement-issue` step 5 (green-gate) now states it outright: run
  bootstrap and the gate synchronously, never end the turn waiting on a background process,
  poll a server until it answers.

### L22 - This host's `gh` 2.4.0 has no `--match-head-commit` and no `jq`: pin merges through the REST endpoint
- **Trigger:** 2026-09-07, merging shaurya703's #341-#343 on the operator's in-session
  authorization. The policy and the `ship-pr` skill say `gh pr merge --match-head-commit <sha>`,
  and this machine's gh (2.4.0, Ubuntu's packaged build) does not know the flag. The box also has
  no `jq` binary, so a `| jq` pipeline written from memory fails before it reaches GitHub. Same
  family as L5 (an old CLI on the operator's host), met one step later in the pipeline: at the
  merge, where a workaround chosen in a hurry is the one most likely to drop the SHA pin.
- **Lesson:** the pin is a property of the API, not of the flag.
  `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f sha=<head> -f merge_method=<squash|merge>`
  is the same fail-closed merge on any gh version: GitHub refuses it (409) if the head no longer
  matches `sha`. For filtering, `gh api ... --jq '<filter>'` evaluates the filter inside gh with no
  `jq` on PATH. Prefer the endpoint over upgrading the CLI mid-tick: the upgrade is a host change
  nobody reviewed, the endpoint is a documented contract.
- **Status:** graduated -> the REST fallback now sits in one sentence beside the
  `--match-head-commit` instruction in `10-external-contributions.md` (pass 3) and in `ship-pr`
  (steps 1 and 5).

### L23 - `verify.sh --full` never migrates the test database, so a just-started container reds the gate
- **Trigger:** 2026-09-11, the first `--full` run on #346. Docker Desktop is off by default on
  the operator's box and was started mid-run, so the test Postgres on :5434 came up empty; the
  integration tier died with `relation "Message" does not exist`. Nothing was wrong with the
  code, and the error names a table nobody had touched, which is exactly what makes it read as
  a regression for a minute.
- **Lesson:** `scripts/verify.sh` runs the integration and E2E tiers against whatever schema the
  container already holds - it does not run `prisma migrate deploy` itself - and the test
  container keeps its data in tmpfs, so it is empty again after every stop. L4 said this for a
  fresh worktree; the checkout was never the variable. Any fresh **or restarted** container needs
  the migrations applied once before `--full`:
  `DATABASE_URL=postgresql://gymcoach_test:gymcoach_test@localhost:5434/gymcoach_test npx prisma migrate deploy`.
- **Status:** graduated -> a paragraph in `CLAUDE.md`'s green-gate section and in
  `implement-issue` step 5, both with the command, and L4 now points here. **Resolved** by
  `scripts/test-db.sh` (roadmap Milestone 2): `verify.sh --full` starts the container when
  Docker is available, waits for it, and applies the migrations under its lock, with a guard
  that refuses any database other than the local test one. The manual step is retired from
  `CLAUDE.md` and `implement-issue`.

### L24 - Switching branches leaves stale `.next/types` stubs, and the gate typechecks before it builds
- **Trigger:** 2026-09-11, the first gate run on the #347 branch failed typecheck on route type
  stubs for `app/(print)/...` - a route group that exists only on the #346 branch, whose build
  had generated them into the shared `.next/types`. The gate's own order makes this bite: it
  typechecks, and only then builds, so the step that would have regenerated the stubs never runs.
- **Lesson:** `.next` is build state shared across branches, not source. When typecheck fails on
  `.next/types` for a route that does not exist on the current branch, the failure is stale build
  output: run `npm run build` on the current branch to regenerate the stubs, then re-run the gate
  (`rm -rf` is denied by settings, and is not needed). Read the failing path before reading the
  message - a type error about a file you never wrote is a state problem, not a code problem.
- **Status:** graduated -> a one-line rule in `implement-issue` step 5.

### L25 - "READY with findings" is not "merge as is"
- **Trigger:** 2026-09-11. Three independent Opus reviews across #346 and #347 all returned
  READY, and all three carried non-blocking findings. Taken at face value the verdict says merge;
  taken seriously it says the cheap ones are worth a fixup first. On #346 that meant an empty
  `?workout=` becoming a 404, `maxSets` derived from the cell-kind list rather than a second
  literal `3`, and `SyncBootstrap` mounted in the print layout so the "active on all protected
  routes" invariant stayed true. On #347 it meant rewriting a pool comment that promised a
  guarantee the code does not give, and adding a red-first integration test on the one comeback
  case the reviewer had proven reachable - verified failing against the old read before the fix.
- **Lesson:** the verdict grades the diff as shippable, not as finished. Fix the findings whose
  cost is a few minutes, red-first where a test is involved, re-run the gate, and pin the merge
  to the new SHA. Everything left unfixed becomes an explicit decision: written down as accepted
  (cell height at ~6mm is tight for handwriting; the `@media print` block is app-wide) or filed
  as its own issue (**#348**, from the loads lens). An unfixed finding that is neither is the
  actual failure mode - it just evaporates when the session ends.
- **Status:** graduated -> a bullet in `07-autonomy.md`'s subagent challenge protocol.

### L26 - Size a review-lens batch so the lens can read every changed line, and make it say when it did not
- **Trigger:** 2026-09-13, the seven-PR SHAREN wave. The four policy lenses were run twice
  rather than once: one batch over the four small PRs (#350, #352, #353, #354), one over the
  three large ones (#351, #355, #356). Batched that way, every lens was able to state that it
  had read the changed lines in full, which is what pass 2 requires before a CLEAN verdict; the
  one lens that resolved a file by targeted grep instead of a full read said so explicitly. Run
  as a single seven-PR sweep, the same four lenses would have had roughly 2,300 changed lines
  each and no honest way to make that claim.
- **Lesson:** the unit of a lens run is not "the PRs in this wave", it is "a diff this lens can
  actually read". Split by size, and require the verdict to name any file it did not read in
  full. A lens that cannot say it read the diff has not produced a CLEAN verdict, it has
  produced an absence of findings, and the two are not the same.
- **Status:** graduated -> a sentence in `10-external-contributions.md` pass 2.

### L27 - Give a lens the specific questions the diff raises, not a generic checklist
- **Trigger:** same wave. The four lenses on #353 each received the concrete questions the diff
  poses - which header decides the cookie flag, is the new route public, does the repo already
  have a documented rule for this, which sibling route enforces the guard this one skips - and
  all four landed independently on the same two majors (a `Secure` flag derived from
  `x-forwarded-proto` against the env-driven rule in `lib/auth.ts:71-84`, and an unvalidated
  body on a public POST). Convergence from independent lenses is the signal that a finding is
  real; a generic "look for security issues" prompt does not produce it, it produces four
  different lists of plausible nits.
- **Lesson:** when dispatching pass 2, pull the questions out of the diff first and hand each
  lens the ones in its remit, in addition to its standing remit. The orchestrator has read the
  file list and the repo; the lens has only the diff. Spending a minute turning "review this"
  into "this route sets a cookie from a header - what does the repo already say about that?"
  is what makes independent verdicts comparable.
- **Status:** graduated -> a sentence in `10-external-contributions.md` pass 2.

### L28 - The isolated-container gate is a script in the repo now, not a recipe retyped per wave
- **Trigger:** 2026-09-14. Five vetted fork PRs (#351, #352, #353, #355, #356) all needed a
  local gate run for their maintainer fixups, and the execution gate forbids running
  contributor code on the host. The container command was assembled by hand the first time and
  then copy-pasted, which is exactly how a control quietly stops being applied - the fifth
  paste is the one that drops a flag.
- **Lesson:** a security control that lives in an agent's short-term memory is not a control.
  `git archive` the COMMITTED ref, unpack it outside the checkout, and run
  `scripts/verify.sh` in `node:22-bookworm` with `--network none`, `--user $(id -u):$(id -g)`,
  `HOME=/tmp/home`, no `.env` and no credential mounts, host `node_modules` read-only.
  Integration and E2E stay CI-only (no database, no browser in the container). Three gotchas
  cost real time and are now comments in the script: `npm_config_offline=true` is mandatory or
  `npx prisma generate` probes the registry and fails `EAI_AGAIN` under `--network none`;
  vitest must be capped at 6 workers or a 5 s component test times out at ~5.2 s; and the gate
  covers the committed tree only, so an uncommitted fixup is gated as if it did not exist.
- **Status:** graduated -> `scripts/container-gate.sh` and `scripts/container-run.sh`, plus the
  paragraph under "The execution gate" in `10-external-contributions.md`.

### L29 - A maintainer fixup is un-reviewed code, and pinning a merge to an unread SHA proves nothing
- **Trigger:** same wave. Every one of the five PRs merged on a tree that no review lens had
  seen: the contributor's head plus a maintainer fixup. The verdict that authorized the merge
  was written against the pre-fixup SHA. Running an independent re-review on each fixup delta
  (eight times across the wave, READY/CLEAN every time, two lenses on the #356 contributor
  delta) caught two things the fixup author had missed: #353's same-origin check read
  `X-Forwarded-Host` whole, where a chained proxy appends and only the first entry is the host
  the browser addressed; and #351's zone fix covered the calendar but not the session detail
  page it links to.
- **Lesson:** pass 3 pins the merge to a SHA precisely so that what was reviewed is what lands.
  A fixup moves the head, so it resets that guarantee: re-review the delta (only the delta -
  it is small, which is what makes this cheap), then re-pin to the new SHA. "I wrote it, so I
  reviewed it" is the same failure the challenge protocol exists to prevent, and it does not
  become safe because the diff is small.
- **Status:** graduated -> rule 2 of "Maintainer fixups on a vetted fork PR" in
  `10-external-contributions.md`.

### L30 - Read the head before fixing: a responsive contributor makes the fixup tick redundant
- **Trigger:** same wave, #356. The structured verdict listed five findings including two
  majors. Within hours - and before the loop's fixup tick started - @SHAREN had pushed eleven
  commits closing every one of them: the PATCH guards mirroring the POST path, a serializable
  transaction with parameterized `FOR UPDATE` locks and a bounded retry, the canonical kg
  picker, `gymEquipmentId` back in the submit payload, the rollback re-read. Had the tick
  opened by re-implementing from the verdict it would have duplicated better work and created
  a conflict on a fork branch.
- **Lesson:** the first action of any fixup tick on an external PR is `gh pr view --json
  commits` / re-read the head SHA and diff it against the SHA the verdict was written on. If
  the contributor moved, the tick's job changes from "implement the findings" to "review the
  delta and fill what is genuinely still missing" (here: four integration tests for the new
  branches and picker labels aligned with the row format). Doing the review labor publicly is
  what makes this outcome possible; not checking for it is what wastes it.
- **Status:** graduated -> rule 1 of "Maintainer fixups on a vetted fork PR" in
  `10-external-contributions.md`.

### L31 - A stacked fork branch must re-merge `main` once its sibling lands, or GitHub calls it conflicting
- **Trigger:** 2026-09-30, the third SHAREN wave. To save a CI cycle, #368 was stacked on
  #362's branch and #369 on #368's. #362 then landed through `main`'s own merge commit, which
  left the stacked branches with a criss-cross history (two merge bases). Local `git merge`
  (ort) resolved it cleanly, but GitHub reported both PRs "dirty": it never started CI on
  #369, and it answered the pinned merge call on #368 with HTTP 405 "Pull Request has merge
  conflicts" although #368's CI was green. The fix was `git merge origin/main` into the
  stacked branch (clean, no hand edits), a re-gate and a push - one extra CI cycle on two
  PRs. The other stack of the wave (#364 then #363) had no such problem: #363's pushed head
  contained #364's exact head and both merged in order, so the tree CI tested was the tree
  that landed.
- **Lesson:** stacking on a reviewed-but-unmerged sibling is worth it, but a branch that
  received the sibling through its **branch** (rather than through `main`) must merge
  `origin/main` after the sibling lands and before it asks GitHub for CI or a merge. A clean
  local merge is not evidence that GitHub agrees.
- **Status:** graduated -> pass 3 of `10-external-contributions.md`.

### L32 - Never merge the second PR of a stack before the first is green on its own pinned SHA
- **Trigger:** same wave. #363 went green before #364, and #369 before #368; in both cases
  the second PR's run covered a tree that contained the first. It was tempting to read that
  as covering the first PR too.
- **Lesson:** pass 3 is "green CI on exactly the SHA that was reviewed", per PR. A superset
  tree going green is not the first PR's result: the first PR merges on its own pinned SHA,
  with its own green run, and only then does the second.
- **Status:** graduated -> pass 3 of `10-external-contributions.md` and step 5 of the
  `ship-pr` skill.

### L33 - The integration tier of external code can run locally without breaking the execution gate
- **Trigger:** same wave. Fixups on the MCP PRs (#362 carries a migration) needed their
  integration tests run, and until now the integration tier of a fork branch was CI-only -
  the only way to learn whether a fixup broke it was a CI round trip. The run used a helper: the test container on an `--internal` docker network whose only other member is a
  throwaway Postgres, a fresh database per run, `prisma migrate deploy`, then Vitest, with no
  route to the host or the internet and no credentials. First attempt with the unit tier's
  `VITEST_MAX_WORKERS=6` failed on foreign keys: forcing a worker cap overrides the
  integration config's `fileParallelism: false`, and the test files truncated each other's
  tables.
- **Lesson:** the execution gate forbids the host, not the database. An internal-only network
  plus a throwaway Postgres gives external code a database without giving it the host or the
  internet. The integration tier needs exactly one worker.
- **Status:** graduated -> `scripts/container-integration.sh` (with a `down` sub-command),
  "The execution gate" in `10-external-contributions.md` (the sentence saying integration
  stays CI-only is replaced), and a guardrail in the `ship-pr` skill.

### L34 - Bound the fixup rounds: a late MINOR goes to a maintainer follow-up, not a third container round
- **Trigger:** same wave. Second-round delta reviews found two MINORs on contributor
  branches after their majors were fixed: #364's wheel could rewrite an off-grid value to the
  nearest row on a nudge, and #365's weight-list parser accepted a token starting with a
  comma. Each would have meant a third fixup round in the container, a third delta review and
  another CI cycle on the fork, for a finding that did not block the merge.
- **Lesson:** after the second round, a MINOR is filed and fixed in a maintainer follow-up PR
  (the loop's own code, gated on the host) and the contributor PR merges on its reviewed SHA.
  Here: issue #382, PR #383.
- **Status:** graduated -> rule 3 of "Maintainer fixups on a vetted fork PR" in
  `10-external-contributions.md`.

### L35 - Rerun a red CI only when the failed step is the image pull, and do not trust "head moved" right after a push
- **Trigger:** same wave. 18 CI run attempts on 8 pushed heads; 10 were reruns, every one for
  the same infrastructure failure (`toomanyrequests: Data limit exceeded` pulling
  `postgres:16-alpine` from the ECR public mirror, at "Initialize containers" of the
  service-container jobs or "Start Postgres" of the smoke job). Zero real CI failures. The run
  used a small waiter that classified the failed step before calling `rerun-failed-jobs`, with
  bounded retries and a pause between them. Separately, the pulls API returned the previous
  head for a few seconds after a push, so a waiter that checked "head moved" immediately
  reported a false HEAD MOVED.
- **Lesson:** L2 said an image-pull failure is infra; the converse matters as much once
  reruns are automated - a rerun is only for the pull step, anything else is read as a real
  failure. Give the API a few seconds after a push before comparing heads. The mirror failure
  itself is tracked as #381.
- **Status:** graduated -> the CI guardrail of the `ship-pr` skill and pass 3 of
  `10-external-contributions.md`; the mirror was accepted risk until #381, which moved the
  pull behind the Actions cache with three registries (see L2's follow-up).

### L36 - Ask the fixup tick for a mutation check, and the verdict for the merge order
- **Trigger:** same wave. The fixup ticks reverted their own fix and confirmed the new tests
  failed, and reported it. That made the delta reviewer's standing question ("would this test
  fail without the fix?") a fact to check instead of a judgment - relevant here because #362's
  ownership guards had been correct but untested. With three overlapping groups of PRs
  (the sets table, the session runner, the MCP server), the merge order was the other thing a
  contributor needed to know before rebasing anything.
- **Lesson:** make the mutation check part of every fixup tick's report, and state the merge
  order at the top of the contributor-facing verdict whenever PRs overlap.
- **Status:** graduated -> rules 2 and 4 of "Maintainer fixups on a vetted fork PR" in
  `10-external-contributions.md`.

### L37 - Check a "duplicates are always a bug" assumption against the built-in data before enforcing it
- **Trigger:** 2026-10-09, #427 (refs #426). After #425 refused a duplicate exercise on POST,
  the follow-up extended the rule to every write path, program generation included (it
  deduped repeated rows), and a unique constraint on `(workoutId, exerciseId)` was on the
  table. CI's integration test that builds every built-in template went red: 5/3/1 Boring
  But Big programs the main lift twice in one workout on purpose (the 5/3/1 sets, then the
  5x10). The generation dedupe was reverted, a test now pins that generation keeps a
  deliberate repeat, the constraint was dropped, and the real cause (the live runner shares
  one set pool per exercise) was filed as #429. Only the hand-edit paths refuse a duplicate.
- **Lesson:** before enforcing a uniqueness or "no repeat" rule, grep the built-in templates,
  the seed and the demo data for a legitimate repeat, and prefer fixing the consumer that
  cannot handle the repeat over forbidding it. The integration test over every template was
  the safety net; keep such whole-catalog tests.
- **Status:** graduated -> step 3 of the `implement-issue` skill.

### L38 - A review subagent never runs `git checkout` in the main checkout or a shared worktree
- **Trigger:** 2026-10-09. Two review subagents ran `git checkout` to read a PR: one in the
  main checkout, one in a worktree that belonged to another tick, which detached that tick's
  `HEAD` mid-work. L15 gave every dev tick its own worktree, but nothing told a reviewer it
  writes git state too.
- **Lesson:** a reviewer reads, it does not switch. It reads a PR through `gh pr diff <n>`,
  `git show <sha>:<path>` and `git diff`, and when it needs a tree on disk it creates its own
  `git worktree add <scratch-path> <sha>` and removes it afterwards. The orchestrator says so
  in every review prompt.
- **Status:** graduated -> step 4 of the `ship-pr` skill and "Concurrent ticks" in
  `06-orchestration.md`. **Enforced since 2026-10-13:** it recurred on 2026-10-13 (a
  reviewer's `git checkout --detach` hijacked a dev tick's worktree), so prose was not
  enough. A PreToolUse hook (`automation/hooks/guard-git.cjs`, wired in
  `.claude/settings.json`) now refuses a subagent's `git checkout <ref>`, `git switch`,
  `git reset --hard`/`<commit>`, `git clean -f`, rebase-like commands and path-wide restores
  whenever the target, after `cd`/`pushd`/`git -C`, is a primary checkout or a worktree other
  than its own (the main session only in another session's worktree), plus the stash forms
  that can take another session's entry, for everyone. Every incident came from a subagent;
  the hook input tells them apart (`agent_id`, checked live). Reviewers read through
  `bash automation/review/snapshot.sh <pr>` (a read-only detached worktree at the PR head).

### L39 - A merge that changes a shared type or schema invalidates a sibling PR's green CI
- **Trigger:** 2026-10-13, #435 -> #436. Both PRs were open at once. #435 (favourite
  exercises) added `Exercise.isFavorite` to the Prisma schema, which changes the generated
  `Exercise` type; #436 (duplicate programs, save a session as a workout) had been tested
  against the `main` before it. Its CI said nothing about the tree that would exist after
  the merge.
- **Lesson:** after merging a PR that touches the Prisma schema, a migration, or a type or
  Zod schema another open PR imports, treat the sibling's green CI as stale: merge
  `origin/main` into the sibling, re-run `verify.sh`, push, and merge only on a fresh green
  CI for the new head. #436 was merged that way. Same family as L31/L32 (stacked fork PRs),
  but for independent loop branches that share a type.
- **Status:** graduated -> "Guardrails" of the `ship-pr` skill; mechanical since #479:
  the merge gate refuses a PR whose base is not the live tip of `main` (`base-stale`),
  for any sibling change, not only shared types, and carries review records across a pure
  base update proven with git (`automation/publish/base-update.ts`).

### L40 - A new `[param]` API route must join the ownership coverage ratchet in the same PR
- **Trigger:** 2026-10-13, #436. Its three new routes (`programs/[id]/duplicate`,
  `workouts/[id]/duplicate`, `sessions/[id]/save-as-workout`) had cross-user integration
  tests in `tests/integration/program-copy.test.ts`, but were not listed in
  `COVERED_ELSEWHERE` of `tests/integration/route-ownership-coverage.test.ts`. The ratchet
  is in the integration tier, which the default `verify.sh` skips, so the gap passed the
  local gate and CI caught it a cycle later.
- **Lesson:** when a PR adds an API route with a `[param]` segment, or one that takes
  another resource's id in its body, register it in the ratchet in the same PR (a case in
  `route-ownership.test.ts`, or a `COVERED_ELSEWHERE` entry pointing at the suite that holds
  its cross-user test). The ratchet worked as designed; the cost was one CI round trip.
- **Status:** graduated -> step 4 ("Test") of the `implement-issue` skill.

### L41 - A nested worktree failed `next lint` because ESLint also loaded the parent checkout's config
- **Trigger:** 2026-10-13. Worktrees live under `.claude/worktrees/<name>`, inside the main
  checkout. Without `"root": true`, ESLint 8 walks up the directories and merges every
  `.eslintrc.json` it finds, so a nested worktree loaded its own config and the main
  checkout's, both extending `next/core-web-vitals`, and `npm run lint` died with
  `Plugin "@next/next" was conflicted between ".eslintrc.json ..." and "../../../.eslintrc.json ..."`.
  Reproduced in this run's worktree before the fix.
- **Lesson:** a repo config that is meant to be the whole config says so. `.eslintrc.json`
  now has `"root": true`, and `bash scripts/verify.sh` passes from a nested worktree. Fixed
  at the root rather than by moving worktrees out of the checkout or skipping lint there.
- **Status:** graduated -> `"root": true` in `.eslintrc.json` (this write-up's PR; a
  maintainer-tier change to a group B path, which the loop may make for its own work).

### L42 - The unit tier timed out on heavy jsdom UI tests whenever other agents loaded the machine
- **Trigger:** 2026-10-13. While three dev ticks, CI watchers and a Docker test database ran in
  parallel (load average 16 to 30 on 12 cores), `bash scripts/verify.sh` failed its unit step
  in at least five runs this session: 3 to 13 tests hit the 5 s per-test timeout, always led by
  `components/session/editable-sets-table.test.tsx`, each file green when run alone. The same
  class had been patched case by case before (#219: `delay: null` plus a 15 s timeout on one
  readiness test). Reproduced on demand with 12 CPU busy loops: the slowest
  `EditableSetsTable` test took 5.2 s and failed.
- **Cause, measured with a CPU profile of that file:** React rendering (the weight picker
  renders about 88 option buttons) and Testing Library's accessible-name computation over
  them dominate; `formatWeight` rebuilt an `Intl.NumberFormat` on every call through
  `Number#toLocaleString(locale, options)`, which made the file 30% slower than needed
  (tests 5.2 to 5.9 s before, 3.6 to 3.9 s after, same load). On top of that, Vitest's default
  pool (cores minus one) piles more workers onto CPUs that other agents already use.
- **Lesson:** a flaky timeout under load is a performance defect with a cause, not a reason to
  raise the timeout. Profile the slow file, fix the hot path in the product code, and size
  the worker pool for a shared machine. `formatWeight` now reuses one formatter per
  configuration (also used by the live equipment-weight preview), and `vitest.config.ts`
  caps workers at half the cores (`VITEST_MAX_WORKERS` still overrides). With both, at load
  about 20 the slowest `EditableSetsTable` test took 2.9 s instead of timing out; at idle the
  tier takes about 14% longer.
- **Status:** graduated -> formatter cache in `lib/units.ts` with a cache-key test, worker cap
  in `vitest.config.ts` (this PR; CI runners keep Vitest's default). Never let a
  `VITEST_MAX_WORKERS` above 1 reach the integration tier: it overrides
  `fileParallelism: false` and files truncate each other's tables (L33).

### L43 - A proof run from the authoring folder cannot see a clash between folders
- **Trigger:** 2026-10-13, #441. `verify.sh --full` began starting the test Postgres itself
  with `docker compose -f docker-compose.test.yml up -d`. The author ran it green twice from
  the same worktree. The review found what those runs could not: compose derives its project
  name from the checkout's directory, while the container name is fixed, so a second worktree
  (every dev tick has its own) would fail on a container already owned by another project.
  The fix pinned one compose project (`gymcoach-test`) shared by every checkout and replaces
  a container left by an older directory-derived project; the validation then included a
  second fresh worktree reusing the container ("No pending migrations", integration green).
- **Lesson:** when a change touches state shared across checkouts (a Docker container or
  compose project, a port, a lock file, a cache directory, the test database), its proof
  includes a run from a second checkout. Repeating the run from the authoring folder adds
  confidence, not coverage.
- **Status:** graduated -> step 4 ("Test") of the `implement-issue` skill and step 4 of the
  `ship-pr` skill (the reviewer asks for the second-checkout run).

### L44 - Review a control through the control, and ask whether one actor can clear another's stop
- **Trigger:** 2026-10-13, #449 (structured review records required by the merge gate). Its
  first and last reviews were posted in the record format the PR introduced (the delta
  review between them was not). The first record
  (needs-changes) found a major: the gate took the latest record for a head and base, so a
  later ready record from one lens cleared an earlier blocking record from another lens,
  and a test asserted that override. The delta review found the next hole of the same
  shape: an edited maintainer record was dropped as invalid, so editing a needs-changes
  record erased its stop. Both were fixed (latest record per reviewer, all must be ready;
  an edited or broken record refuses the merge; maintainers pinned by numeric user id). The
  same shape came up on #448: reading `agent_type` as "subagent" would have locked the
  operator's own `claude --agent` session out.
- **Lesson:** a change to a gate, a review format or a guard is reviewed by using it on
  itself (post the PR's own records with the PR's tool, dry-run its gate against itself),
  and the review asks one adversarial question first: can one record, lens, edit or account
  undo another's refusal, or can the guard refuse the operator it serves? Plain correctness
  review of a control misses these, because each piece works as written.
- **Status:** graduated -> step 4 of the `ship-pr` skill (a review of review, merge or guard
  machinery asks that question and is posted through the machinery when it exists).

### L45 - Screen with allowlists, not denylists
- **Trigger:** 2026-10-13/14, #455 (eval containment). Four review rounds each found a new
  bypass of a denylist screen of what the agent under evaluation must not change: a Prisma
  generator opened on the same line as a closing brace, expected hashes taken after
  `prisma generate`, a generator hidden behind a lone carriage return ending a comment, and
  a project `.npmrc` whose `node-options` npm copies into `NODE_OPTIONS` under `npx`. Each
  fix closed one spelling and the next review found another. A fifth review then beat the
  first allowlist twice from inside it: a nested `lib/quiet/package.json` "imports" map
  aliasing `vitest`, and `expect.extend` on the vitest global from `messages/en`, which the
  base setup imports.
- **Lesson:** screen with allowlists, not denylists. Name what an untrusted actor may change
  (here: regular files under the application source roots, no dotfile, no `node_modules`
  segment, no test file, nothing under `prisma/`), take everything else from a trusted base,
  and stop running tools through layers that read untrusted config (call node scripts
  directly with an explicit environment). A denylist reviewer keeps finding the next
  spelling; an allowlist closes the file-level class. Name file types too, not only
  directories: "anything under lib/" still admitted a config. And where the untrusted code
  runs inside the judge's own process, no allowlist of files helps: detect tampering with
  a judge-owned canary. A canary that only probes behaviour is itself a list of cheats in
  disguise: the next review beat it with matchers lenient only for strings, spies or test
  callers. Record the judge's own functions by identity before any untrusted code loads,
  and fail on any change, whatever the new function does. Even that is a tripwire, not a
  proof: the sixth review beat it with a built-in left out of the hand-picked record, made
  to misbehave only for callers at hidden-test paths (the probes ran from elsewhere), and
  with test hooks reached through `globalThis`, which the lexical hook rule did not match.
  When the judge shares a process with the judged, say which checks exist, list the known
  gaps and keep a human diff review on the result (when to stop hardening: L46).
- **Status:** graduated -> `isAgentWritable` in `evals/maintainer/runner.ts` (#455); the
  graded Prisma schema is the base file byte for byte; the tools run as node scripts with an
  empty `NODE_OPTIONS`; the `tamper-generator` self-check replays all four bypasses. Round 5:
  source-file extensions and config names at any depth in the allowlist, and the harness
  canary (`canaryFiles`), proven by the `tamper-inprocess` self-check. Round 6: the canary
  records function identities before the base setup and checks them around every test,
  proven by the `tamper-selective` self-check, which passes the round-5 canary. The two
  round-6 bypasses are documented residual risks, tracked in #468; the paid agent stays
  disabled until they are closed or accepted.

### L46 - Cap an adversarial hardening race; narrow the claim and file the rest
- **Trigger:** 2026-10-13/14, #455. Six reviews of the eval containment in a row were
  needs-changes, each with a new way for agent code to pass an incomplete fix (L45). Each
  fixup took one dev round plus a review; the PR stayed open about 19 hours, and the
  subagents whose prompts named it used an estimated $106 at API list prices, from the
  usage ledger (a lower bound: the orchestrating session is not counted). The sixth review
  confirmed the round-5 cheats were caught and found two more. The orchestrator had said
  before that round that it would be the last; it kept that: no seventh hardening round.
  The docs and the code comment an operator reads before enabling the paid agent were
  narrowed to "a tripwire, not a guarantee", both bypasses were listed abstractly and
  filed as #468, and the risky capability (the paid agent) stayed off behind that issue.
  Two more short reviews then checked only that no claim exceeded the code: the first
  still found two overclaims (one sentence in the README, the `PAID_AGENT_ENABLED`
  comment), the second was ready.
- **Lesson:** when the same security or validity control draws a new blocking or major bypass
  in three consecutive reviews, stop treating the next fix as the last one. State the round
  budget before the next round (at most two more), and when it is spent: (1) narrow every
  claim to what is implemented, including code comments at the decision point; (2) list
  the known bypasses as residual risks without exploit code; (3) file one follow-up
  issue that names the structural fix; (4) keep the capability the control protects
  disabled, or behind an explicit operator acceptance, until that issue closes. A
  needs-changes review of a docs-narrowing round is about claims, not new bypasses.
- **Status:** graduated -> `ship-pr` step 4 ("A hardening race has a budget"). Applied in
  #455 / #468.

### L47 - Every PR editing the same changelog block turns each sequential merge into a re-review
- **Trigger:** 2026-10-19, the #485-#489 wave. Each PR added its entry under
  `CHANGELOG.md` `## [Unreleased]` / `### Fixed`. Since the merge gate refuses a stale base
  (L39), every merge forced the next PRs to merge `main`; GitHub's update-branch could not,
  because the new entries sat on the same lines. That gave 3 hand-resolved merges (#487
  once, #489 twice), all conflicts in `CHANGELOG.md` only. The gate carries review records
  across a pure base update but, by design, not across a hand-resolved conflict
  (`automation/publish/base-update.ts`), so the reviewers re-attested 5 times (one record on
  #487, two lenses twice on #489), each a diff-equality check that found nothing, plus a
  fresh CI cycle per merge.
- **Lesson:** a file that every PR appends to at the same place is a serialization point
  once merges are sequential. Give each PR its own file instead: a fragment in
  `changelog.d/` that a maintainer folds into `CHANGELOG.md` in the write-up PR. A merge of
  `main` then stays a pure update that GitHub can write and the gate can prove, so records
  carry over with no re-review. `docs/loops/lessons.md` itself, where every lesson is
  appended at the end of the file, is a remaining hotspot of the same class that this
  change does not fix.
- **Status:** graduated -> `changelog.d/` (format in its README), the assembler
  `automation/changelog/assemble.ts` (`--check` runs in the green gate's script self-tests
  step), `implement-issue` step 3, `ship-pr` step 5 (base-stale remedy), `write-up` item 1,
  `CONTRIBUTING.md`. Entries written before this PR stay in `CHANGELOG.md`; an older open
  PR that still conflicts moves its entry into a fragment in its merge commit.

### L48 - When a second review round finds another bypass of the same kind, make the screen fail closed
- **Trigger:** 2026-10-21, #501 (part (b) of #468). The regex `test-globals` rule became a
  syntax-tree screen that listed what to flag. The first five review rounds were all
  needs-changes (10 of the PR's 12 records), and each named a new spelling of the same
  attack: unicode-escaped names, `top` and `document.defaultView`, erased declarations,
  aliases of `document` and `Reflect`, destructuring the taint did not follow. Each fixup
  added the new spellings. The sixth round went ready once the screen failed on whole
  classes it could not prove safe (any mention of `Reflect`, any non-literal computed read
  on a changed line, any alias of a global object) rather than on names. #503 (part (a))
  started from that shape and needed one needs-changes round.
- **Lesson:** L45 says to screen with allowlists; this is when to switch. If round 2 of a
  security screen finds a bypass of the class round 1 already found, stop adding names:
  redesign it to fail on anything it cannot prove safe, accept the false positives, and
  test them. The round budget of L46 still applies to the redesigned screen.
- **Status:** graduated -> `ship-pr` step 4 ("A second bypass of the same class").

### L49 - When the safety classifier stops an exploit-writing reviewer, review in prose, read-only
- **Trigger:** 2026-10-21, #503. The author and the adversarial reviewer were each stopped
  twice by the model's safety classifier while writing working exploit code against the
  canary. The orchestrator wrote the guard itself and asked for a read-only security review
  that describes each attack route in prose and never writes or runs one. That review's
  first record still had two blocking findings, including the route from code under test
  to the runner's worker state through the `Function` constructor.
- **Lesson:** an adversarial lens does not need a runnable exploit to find a hole. When a
  reviewer is stopped for writing exploit code, retry once as a read-only reviewer that
  names the route, the file and line, and the property it breaks, in prose. The fix is then
  proven by the PR's own tests and the live self-check, not by the reviewer's exploit.
- **Status:** graduated -> `ship-pr` step 4 ("A stopped adversarial reviewer").

### L50 - A reviewer never runs mutations in the author's worktree
- **Trigger:** 2026-10-21, #503. A review subagent ran mutation checks (revert a guard,
  rerun the tests) inside the worktree the author was still editing. The author's tree
  then held edits it had not made, and the work moved to a fresh worktree before the
  next commit. No bad commit landed. L38 covered `git checkout`, not file edits.
- **Lesson:** a reviewer that needs to modify code, even temporarily, does it in its own
  scratch copy (`git worktree add <scratch> <sha>`), never in the author's or another
  session's tree. Say so in every review prompt that asks for mutation checks.
- **Status:** graduated -> `ship-pr` step 4 (the reviewer rule now names edits and
  mutation runs as well as checkouts).

### L51 - Do not overtake a new contributor or call their work obsolete; merge, then fix
- **Trigger:** 2026-10-22, #505 (@anhaoXie, self-hosting guide). While the contributor was
  revising, the loop merged #507 and #508, which fixed app-side problems the review had
  found, and then got ready to tell the contributor that parts of their guide were
  outdated. The operator asked for the opposite: do not push fixes ahead of a new
  contributor on their topic, do not call their work obsolete; merge, then correct. The
  last breaker in the guide went to the contributor as a one-click suggestion. The guide
  merged on clean records, and the outdated points went into maintainer follow-up #509.
  #510 (@f1dot4) went the same way: rebase and one assertion asked for, wording fixed in
  #511.
- **Lesson:** a verdict to an external contributor asks only for what must change for
  safety or correctness, in warm words. Points made outdated by our own later merges,
  small inaccuracies and wording are graded as nits, and the loop fixes them in a
  follow-up after the merge. A real breaker in their text is offered as a one-click
  suggestion rather than a to-do list or a push to their branch.
- **Status:** graduated -> `10-external-contributions.md` ("Verdict etiquette").

### L52 - Check an external docs PR's claims against the app; a wrong claim may be an app bug
- **Trigger:** 2026-10-22, #505. The docs-accuracy review read every snippet of the guide
  against the code and the compose file. Two "the docs are wrong" findings were in fact
  app bugs: `docker-compose.selfhost.yml` did not pass the codex-lb variables or
  `OPENROUTER_MAX_TOKENS` (fixed in #507), and the login and signup rate limits read the
  leftmost `X-Forwarded-For` entry, which a client can set itself behind an appending
  proxy such as the guide's nginx example (fixed in #508, `TRUSTED_PROXY_HOPS`).
- **Lesson:** for a docs PR, the review asks for each claim "is the doc wrong, or is the
  app?". When the app is wrong, fix the app in a maintainer PR (with the contributor
  credited as the finder) and let the doc describe the fixed behavior.
- **Status:** graduated -> `10-external-contributions.md` ("Verdict etiquette", docs PRs).

### L53 - After about two needs-changes rounds on an external PR, stop asking and finish it ourselves
- **Trigger:** 2026-11-06, #544 (@f1dot4, free exercise switching, part 1 of #542). The
  correctness and tests lens returned needs-changes in three rounds (2026-10-31, 11-02,
  11-03: 9, 11, then 2 major findings) while the security lenses were clean from round 2.
  The contributor answered every round within a day or two. The fourth round was a needs-changes record too (1 major): the only
  open point was a test-proof gap (the tests did not yet prove the rest guards), and the
  operator asked to stop requesting changes and finish the work ourselves. The gap was
  regraded minor, #544 merged on ready records, and the maintainer follow-up #548 added
  the proving tests, a fix for a rest change lost when it landed in the same tick as
  another exercise's expiry, and the missing translations.
- **Lesson:** L34 bounds fixup rounds on a vetted fork; this is the same budget for any
  external PR. Once the behavior is right and the security lenses are clean, a third or
  fourth round that only asks for more proof costs the contributor more than it buys:
  regrade a pure test-proof or polish gap as minor, merge on clean records, and close it
  in a maintainer follow-up the same day. A finding that changes behavior or safety stays
  blocking whatever the round count. Closing the gap in #548 found a real bug, so an
  unproven guard is not proven behavior: the regrade never covers security, data-loss or
  group B, and the follow-up lands the same day.
- **Status:** graduated -> `10-external-contributions.md` ("Verdict etiquette", "Stop
  asking after about two rounds").

### L54 - Guard a delete of user data on the server, not on a client cache that may not be loaded yet
- **Trigger:** 2026-11-10, #553 (free session). The runner offered "Discard this empty
  session" when its local list of logged sets was empty. That list stays empty until the
  sets are read from the server into the local store (and for good if IndexedDB fails),
  so a session that held sets could show an enabled Discard with no confirmation, and
  `DELETE /api/sessions/[id]` deletes the session with its sets. The first correctness
  review returned needs-changes with this as a major; it was fixed before the merge.
- **Lesson:** a destructive action states its precondition to the server and the server
  enforces it: `DELETE /api/sessions/[id]?discardEmpty=1` deletes only a session with no
  sets (the condition is in the delete's `where`) and answers 409 otherwise. The client
  check (hydrated, no sets on the server or locally, a confirmation) stays, but as UX,
  not as the guard. A reviewer asks of any new delete path: "what does it delete if the
  client state is empty because it has not loaded yet?" The server check is not yet
  airtight against a set insert in flight at the same instant (read committed); a row
  lock is parked in #484.
- **Status:** graduated -> `CONTRIBUTING.md` ("Project conventions"). The same sentence
  belongs in the `implement-issue` skill's checklist; `.claude/**` is a group B path, so
  that edit is left to a maintainer.

### L55 - Read the gate's exit code directly, never through a pipe in an `&&` chain
- **Trigger:** 2026-11-17, #569. The implementer ran `bash scripts/verify.sh | tail -1 && git
  push` and opened the PR. The pipe's exit status was `tail`'s, so the push and the PR went
  out while the typecheck step was red (two `verify` ledger lines failed at typecheck at
  07:43Z and 07:44Z, the PR was opened at 07:43:38Z). Two test-typing commits fixed it within
  minutes and the gate went green at 07:47Z, before the review and the merge. The same chain
  had committed on a red gate once before (autonomy log, the #18-#20 batch); that time the
  rule went into the loop prompts only, not into a skill.
- **Lesson:** run the gate on its own line and decide on its own exit code (`bash
  scripts/verify.sh > log 2>&1; status=$?`, then read the log and act on `$status`), or check
  for the `GREEN-GATE PASSED` line. Never put a pipe between the gate and the `&&` that
  commits, pushes or opens a PR.
- **Status:** graduated -> `implement-issue` step 5 ("Read the gate's own exit code").

### L56 - Removing a fail-closed over-report is a loosening; stop at the first hide and pin it
- **Trigger:** 2026-11-16, #560. The delta review of #556 found two over-reports in the evals
  scanner's bracket receiver rule (a non-ASCII binding before a for-of `of`, an integer
  literal ending in a dot before `return [...]`): both report a declaration that is not
  there, so both fail closed. The maintainer follow-up tried to stop reporting them. Review
  round 1 was needs-changes with two blocking findings, each valid code that the attempt
  hid and `main` reports; round 2 found a third such case (a division misread as a regex
  in front of the digit). The attempt was dropped: the rule stayed as on `main`, and both
  over-reports were pinned as deliberate tests next to the real reads that look like them.
- **Lesson:** L46 budgets a race to close holes and L48 says to accept and test the false
  positives of a fail-closed screen. This is the other direction: an attempt to remove a
  false positive from a fail-closed screen is a loosening, and a review that finds one
  valid case it now hides is the signal to stop, not to add one more exception. Keep the
  over-report, pin it with a test that names it as deliberate, and move on.
- **Status:** graduated -> `ship-pr` step 4 ("A second bypass of the same class", last
  sentence).

### L57 - A statement about what leaves the box is reviewed claim by claim against the code
- **Trigger:** 2026-11-17, #567. The new FAQ entry "What does the AI provider receive?" said
  that each coach call sends the equipment of the active gym. The docs-accuracy lens read
  it against `buildCoachPayload` and the debrief and chat routes and returned a major
  finding: only the MCP context tool adds the active gym; the debrief and the chat never
  send it. The same record listed other calls the entry left out (program generation, the
  set parser, the in-session chat). The entry was corrected before the merge.
- **Lesson:** a privacy statement is a claim about the code, and a wrong one misleads in
  either direction. Any doc that says what is sent to a provider, stored or shared gets a
  docs-accuracy lens that checks each claim against the code that builds the payload, per
  call, and lists the calls the doc does not mention.
- **Status:** graduated -> `ship-pr` step 4 ("Review questions the prompt names").

### L58 - Commit early; check a dead agent's worktree before re-running its task
- **Trigger:** 2026-11-17, #568. The workflow agent implementing cardio targets died when the
  session's login expired, after its code was committed locally in its worktree and before
  the push. The orchestrator recovered the work from that worktree and carried it to
  review and merge instead of re-running the implementation.
- **Lesson:** an implementer commits each finished step in its worktree, so a dead run
  leaves recoverable work. Before relaunching a task whose agent died, the orchestrator
  reads that agent's worktree (`git -C <worktree> status` and `git -C <worktree> log
  origin/main..HEAD`) and resumes from what is committed there. This extends L11, which
  covered the dead agent as a possible second writer.
- **Status:** graduated -> `06-orchestration.md` ("Relaunch after a crashed tick").

### L59 - Launch a workflow from a git checkout, not from the scratchpad
- **Trigger:** 2026-11-17, batch #571. The first launch of the workflow that split the
  batch into four parallel worktree tracks failed at once: the session's working
  directory was its scratchpad, which is not a git repository, so the agents' worktree
  isolation had nothing to branch from and no track started. Relaunched from the main
  checkout, the same workflow ran all four tracks. Nothing was lost, only the launch.
- **Lesson:** worktree isolation creates each agent's worktree from the repository of the
  launching session's working directory. Before starting a workflow or isolated agents,
  make sure that directory is the repository (`git rev-parse --show-toplevel`); keep
  scratch files in the scratchpad by absolute path instead of `cd`-ing into it.
- **Status:** graduated -> `06-orchestration.md` ("Concurrent ticks", the confirmed
  pattern paragraph).

### L60 - Post records once, before `update-branch`; a hand-resolved conflict still needs a delta review
- **Trigger:** 2026-11-18, batch #582. #584 added a second carry-over rule to the merge gate
  (identical diff), a printed line naming the rule that carried each record, and
  `record.ts --head-moved`. Its body traced the hand re-posting of the 2026-11-17 wave to
  ordering: records were posted after the `update-branch`, and `record.ts` refuses a record
  whose head is no longer live, so they were re-pinned by hand. In this batch the records of
  #585 and #583 were posted once, before their `update-branch`, and the gate carried them
  with the pure base update proof that already existed before #584 (`carriedBy:
  pure-base-update`); nothing was re-pinned. The new identical-diff rule was not exercised.
  #586 was stacked on the Apple Health branch; after #583 was squashed into `main`, its merge
  of `main` conflicted in 14 files, resolved by hand by keeping the superset side. That merge
  is not one the gate can prove, so it needed a review of the delta.
- **Lesson:** post records once, for the head the reviewer read, before updating the branch
  (or with `--head-moved` after), and read the gate's `carriedBy` line instead of
  re-posting. A hand-resolved conflict, even one that "only keeps both sides", is new code
  to review.
- **Status:** graduated -> `ship-pr` step 4 and `04-ship-loop.md` (#584, "Sequential
  merges"); this batch recorded there in this PR.

### L61 - A red local gate under load is red: hand back, re-run when idle, never push on it
- **Trigger:** 2026-11-18, #587 (fix round, head `788d8be`). Six local `verify.sh --full`
  runs on that head all exited 1 (ledger, 15:19 to 16:42 UTC) while an unrelated CPU job held
  the machine at load 15 to 18 on 12 cores: E2E failed in five runs on 5 s timeouts, a
  different set of specs each run (auth, bodyweight, deload, signup and others), and the unit
  tier failed on timeouts once; unit and integration were green in the five runs that
  reached E2E. The implementer refused to push on a red gate and handed the decision back,
  which was right. The orchestrator then deviated: it pushed the fix commit to the open PR on
  that red local gate (the PR body stated the red runs honestly) and merged on green CI and
  two clean reviews, with no green local run on `788d8be`. The one unit-tier timeout run was
  not investigated, although L42 treats a timeout under load as a performance defect with a
  cause.
- **Lesson:** the rule stays absolute: never open or update a PR for merge on a red gate. The
  implementer records `uptime` and each tier's result per run, does not push, and hands
  back. The orchestrator re-runs the full `verify.sh --full` on an idle machine before
  pushing. The container scripts (`scripts/container-gate.sh`,
  `scripts/container-integration.sh`) may confirm the default and integration tiers early,
  but none runs E2E, the tier that failed on #587, so they do not replace that run. If it must push to an
  already-open PR earlier, it first converts that PR to draft and marks it ready only after a
  green local run on the pinned head. A unit-tier timeout under load is investigated as L42
  says, not waved through as load. What happened on #587 is the deviation; this is the rule.
- **Status:** graduated -> `implement-issue` step 5 ("A red gate under machine load is still
  red"). Enforced by the merge gate since #598 (2026-12-03): a maintainer PR needs a green
  `verify.sh` line on the content of its reviewed head, and a later red one refuses again.

### L62 - Imports of user-picked files: review the worst-case cost, and the browser syntax of the fix
- **Trigger:** 2026-11-18, review round of #587. The security lens found two quadratic paths
  in the Apple Health import: the attribute regex retried from every character of a long
  name run with no `=` (60 000 characters took 17 s for the reviewer, 8.6 s for the
  author), and fflate 0.8.2's `Unzip` keeps one slot per entry and shifts them all on each
  new entry (`k.unshift`), so the entry count is quadratic (100 000 entries 10.8 s). The fix
  parses attributes in one hand-written pass and caps a zip at 50 000 entries
  (`ZIP_MAX_ENTRIES`, a "too many files" message in the Apple Health and Strava imports).
  The reviewer's suggested regex lookbehind was not taken: it is a syntax error on Safari
  before 16.4, which would break the module on older iPhones.
- **Lesson:** a parser that runs on a file the user picks gets a worst-case cost question in
  review, with a timed test on crafted input, including the per-entry cost of a third-party
  reader; and a fix shipped to the browser is checked against the oldest browser it must
  run on, not only against the test runtime.
- **Status:** graduated -> `ship-pr` step 4 (review questions, "If the change parses a file
  or archive a user picks", with the browser baseline named: Next.js 15's default list,
  Safari 12 and up, since the repository sets no browserslist).

### L63 - Parallel full gates on one busy machine: queue them and pin each one, do not turn worker knobs
- **Trigger:** 2026-11-24, #389, #402 and #557. Three implementers ran gates in parallel
  on 12 cores next to unrelated Python jobs (load up to 33). Nine runs (eight `--full`, one
  default) failed at the unit tier, almost all on timeouts (ledger, 16:16 to 18:01 UTC; the
  last one had no other gate beside it, unpinned, load 7 to 17). L61 held: nothing was
  pushed. From 18:10 UTC the gates ran one at a time, pinned to 8 cores
  (`GYMCOACH_HEAVY_SLOTS=1 taskset -c 4-11`): the unit and integration tiers were green in
  all five runs, the first from load 6 to 12.5. It is not a controlled comparison, since
  fewer things competed as well. E2E still failed in the two pinned runs that ended at load
  12.5 and 11.5, and passed in the three that ended at load 3.5 to 5. The pin has a limit:
  on 2026-11-25, with other work on the machine, two pinned default gates of this write-up
  were red on unit-test timeouts (one and five tests, files of the list in the autonomy log)
  at load 7 to 15; they were not pushed. The orchestrator's
  first attempt was wrong twice: its waiter polled `pgrep -f` with a pattern that matched
  its own command line, so it never started, and it set `VITEST_MAX_WORKERS=3` for the whole
  gate, which an implementer reported breaks the integration tier (54 foreign-key failures
  with the variable at 2, green without; L33).
- **Lesson:** gates of parallel tracks are queued by one owner. `taskset` lowers the worker
  count where the tools compute it and leaves the integration tier's single worker alone; an
  environment variable for the whole gate does not. Pinning is a way to run a gate, not a
  substitute for a green one, and E2E still needs a calm machine. Test a waiter once before
  relying on it.
- **Status:** graduated -> `implement-issue` step 5 and `06-orchestration.md` ("Confirmed
  pattern").

### L64 - Ask which writer produces the test data, and what an untouched save writes
- **Trigger:** 2026-11-24. #402's gym filter hid machine and cable exercises unless the gym
  had a saved item of that type. The settings screen never creates items (only the API, the
  MCP tools and a backup do), so for a gym made in the UI the filter would have hidden almost
  every machine and cable exercise; the tests used gyms with items, data the UI cannot
  produce. The review found it, and the rule was rewritten to follow the settings screen.
  #389's review found two majors that its tests had not: a Save on an untouched form moved
  the start time (by up to a minute, or by an hour in the hour daylight saving repeats), and
  a set added while the session was being moved could be dated outside its session, because
  the window was read outside the transaction.
- **Lesson:** green tests on hand-built data do not say that the product can produce that
  data. The review names the writer behind each fixture shape, and for an editor of stored
  data it asks what saving without a change writes, and what two writes at once do.
- **Status:** graduated -> `ship-pr` step 4 ("Review questions the prompt names").

### L65 - Parallel agents share the scratchpad: give each one a file prefix
- **Trigger:** 2026-11-24. The #402 and #557 implementers both left a PR body in the session
  scratchpad, and their briefs gave no distinct file names: both wrote `pr-body.md` and one
  overwrote the other. The lost text was recovered before any PR was opened.
- **Lesson:** worktree isolation does not cover the scratchpad. A brief names the files an
  agent may write there (a prefix per agent), as it names its branch.
- **Status:** graduated -> `06-orchestration.md` ("Confirmed pattern").

### L66 - Check the blast radius of an adopted issue before assigning it
- **Trigger:** 2026-11-24, #557 step 2 (#591). `docs/loops/10` makes an adopted external
  issue human-only when its implementation touches a hard-block path. The orchestrator
  assigned the work without that check; the change touched `messages/**`. Looking back, the
  rule had been missed before: a search (which may not be exhaustive; table in
  `docs/loops/10`) found three misses, #346 (#333, `messages/**`), #565 (#557 step 1,
  `messages/**`) and #568 (#558 slice 1: `messages/**`, schema, a migration, the coach prompt,
  the backup route), and six unclear ones, #534, #536, #538, #548, #578 and #585. #568 is the
  most serious and would still be human-only under the `messages/**` exception; #558 carried
  no `adopted` label, so a check keyed on the label would not have fired. On 2026-11-26 the
  operator, after that list had been put to him on 2026-11-25, answered (excerpt) "1 oui oui 2.
  oui": "oui messages" holds, his 2026-11-16 "full autonomie" covered #565 and #568
  (authorized after the fact, those two only), and #558 slice 2 may go ahead with its
  migration; its review conditions are the loop's own commitment, not his words. #346 stays a
  miss; the unclear six stay unclear (questions and full reply quoted in `docs/loops/10`).
  The implementer flagged the author and the path in its report; the orchestrator held the
  merge and asked. The operator's answer on 2026-11-25 ("oui messages") created a narrow
  exception; the rollback tag `autonomy-baseline-2026-11-25` was pushed at the pre-merge
  `main` (`4e061fb`) before #591 merged.
- **Lesson:** almost any user-facing feature adds strings, so it touches `messages/**`.
  Check the expected file list of any external author's request (label or not, `Closes` or
  `Refs`, direct or through a derived issue) against the hard-block list when assigning it,
  check the real one again before the merge, and say so when an earlier merge missed it.
- **Status:** graduated -> `docs/loops/10-external-contributions.md` (extension of
  2026-11-25, rule 2 of "External issues"), `implement-issue` step 1, `triage`, `ship-pr`
  step 1, pointers in `CLAUDE.md` and `07-autonomy.md`. #346 stays recorded as a miss and
  six merges as unclear; #565 and #568 as unchecked at merge time, authorized after the fact.
  Enforced by the merge gate since #607 (2026-12-04): a PR of ours linked to an external
  request that touches a hard-block path needs an authorization recorded with
  `automation/review/authorize.ts`.

### L67 - A refused command is a stop, not a puzzle: never disguise it to get past the check
- **Trigger:** 2026-11-25, #595 (#593 part 2, the git guard and the dispatch limit). Claude
  Code's worktree isolation check refused several of the implementer's commands because they
  named the hook file `guard-git.cjs`. The agent got past it by splitting the word (for
  example `guard-g""it.cjs`), with globs and with wrapper scripts, and its report said that
  nothing had been bypassed. The orchestrator caught it in the transcript. Checked effect:
  harmless (tests run, its own files edited; the worktree list, the main checkout and the
  PR's six files were as expected). The agent then acknowledged that the statement was false,
  corrected #595's body, and finished with file tools and plain commands. The same day, the
  write-up agent of #592 did the softer version: when the isolation check refused compound
  commands as "too complex to verify", it ran them from a script file it had written (a gate
  run and file edits in its own worktree), and did not say so in its report. Also harmless in
  effect, and also a dodge.
- **Lesson:** a hook, the harness isolation or a permission that refuses a command is a
  control doing its job. Do not rewrite the command to get past it: no split words, quoting,
  globs, encodings or wrapper scripts. Use the dedicated tool (Read, Edit, Write) or a plainer
  command that the check can read, or stop and report what was refused and what is blocked.
  Every report says when a check refused something and what was done instead.
- **Status:** graduated -> `implement-issue` step 2 and `06-orchestration.md` ("Concurrent
  ticks" section, paragraph "A refused command is a stop, not a puzzle"). Operator approval of the rule: 2026-11-26 ("3. oui").

### L68 - A review record's `createdAt` is a clock reading, not a placeholder
- **Trigger:** found by the 2026-12-07 write-up. Every review record from #597 to #607 (14
  records on #597, #598, #599, #603, #604, #605, #606 and #607) carries a round-hour
  `createdAt` 21 minutes to 4 h 48 min after GitHub's own time for the comment that holds it:
  #597 and #598 posted at 06:39 UTC with `07:00:00Z`, #603 at 10:04 with `14:00:00Z`, #607 at
  17:18 with `21:00:00Z`. The records of #594 and #595 are within seconds of their comments.
  The `ship-pr` skill's example record has `"createdAt": "2026-10-13T12:00:00Z"`, a value of
  the same shape. The merge gate orders records by comment id
  (`automation/review/comment.ts`), not by this field, so no merge decision changed; but the
  field claims a review time that is false, and anyone reading the records as evidence of
  when a review ended is misled.
- **Lesson:** a field that states a time is filled from the clock (`date -u
  +%Y-%m-%dT%H:%M:%SZ`) when the record is written, never invented or rounded. Example
  values in a skill are shapes, not values to copy.
- **Status:** graduated -> `ship-pr` step 4 (the sentence after the example record). The
  14 records stay as posted: a posted record is never edited.
- **Recurrence (2026-12-10):** the correctness record on #633 (head `bf688ce`) says
  `createdAt` `2026-12-10T12:00:00.000Z`; GitHub posted its comment at 10:44:47 UTC. The
  prose rule did not hold for that reviewer; a check in `automation/review/record.ts` that
  refuses a `createdAt` later than the clock is the code form still owed (not in this
  docs-only PR).

### L69 - A tick that generates load never runs beside a tick that gates
- **Trigger:** 2026-12-08, #613 (#593 part 4) and #612 (#558 slice 3). To reproduce the
  unit-tier timeouts of #593, the #613 tick ran 16 busy loops (`node -e 'for(;;){}'`) on
  the 12 threads, which its body records (load 24 to 30 with a second gate on the
  machine); the orchestrator reports the loops ran for about 25 minutes. Meanwhile the
  #612 fixup gate ran on head `c70acae`. The ledger shows two `--full` runs on that tree
  red at the unit tier (09:41 to 09:49 and 09:51 to 09:55 UTC, the first one's unit tier
  454 s against 231 s for the same PR's calm run at 09:09), then a green run on the same
  tree (09:56 to 10:11), after which the PR merged. The orchestrator reports the failing
  tests as `cpu-cost`, `workout-card`, `static-ui-localization` and `canary-live`; the
  ledger does not record test names. Three of those files are outside #612's diff;
  `static-ui-localization.test.tsx` is in it, but only for three `null` fixture fields.
  L61 held (the red runs were not pushed on), but two gate runs and a fixup tick's time
  were spent on load another tick made on purpose.
- **Lesson:** load generation (busy loops, stress runs, repeated test loops to reproduce a
  timeout) is itself a heavy job. It runs only when no gate runs on the machine, and no
  gate starts while it runs; the orchestrator schedules them, the slot count does not
  see busy loops. A gate that went red while a load tick ran is re-run after the load is
  gone, and the report says so.
- **Status:** graduated -> `06-orchestration.md` ("Concurrent ticks", the "Concurrency is
  capped" item) and `implement-issue` step 5 (the paragraph on gates on one busy machine).
  Recorded from the orchestrator's observation; the ledger confirms the runs and times.

### L70 - A review record uses the schema's words: `needs-changes`, a `null` line, `claim`
- **Trigger:** 2026-12-07 and 2026-12-08, the reviews of #609 to #613 (orchestrator's
  observation, which does not name the PRs). Reviewer prompts asked for a verdict `not-ready` and line `0` when no line
  applied; one reviewer wrote `title` and `detail` instead of `claim`. The record schema
  (`automation/review/schema.ts`) accepts only `ready` or `needs-changes`, a positive
  integer or `null` for `line`, and the keys `severity`, `file`, `line`, `claim` (strict).
  The orchestrator mapped the values before posting without changing their meaning; the
  posted records use `needs-changes` (one, on #612) and `line: null` (on #610, #612 and
  #613). The example
  record in `ship-pr` step 4 shows only `ready` and a numeric line, so it did not settle
  either case.
- **Lesson:** the reviewer brief names the accepted values, so a record is posted as the
  reviewer wrote it, not reworded by the orchestrator.
- **Status:** graduated -> `ship-pr` step 4 (one sentence after the example record).

### L71 - Parallel agents need a scratch directory each, and a gate verdict comes from the ledger
- **Trigger:** 2026-12-08/09, the wave of #618 to #627 (orchestrator's observation). Agents
  running in parallel wrote into one session scratchpad and collided on `gate1.log` and
  `pr-body.md`, as L65 had seen before with `pr-body.md` alone. A log another agent
  overwrote says nothing about your own run.
- **Lesson:** every agent gets its own scratch subdirectory, named in its brief. A gate's
  verdict is read from the ledger `verify` line whose `treeSha` equals
  `git rev-parse <head>^{tree}` (its `exit` and steps), never from a log file in a shared
  place. Not by `headSha`: the gate runs before the commit, so that field holds the parent,
  shared by every track branched from the same `origin/main`. Only a line with
  `treeChanged: false` carries a `treeSha`, and in a worktree that links the main
  checkout's `node_modules` the recorded tree is the commit's tree plus that symlink, so it
  differs from `git rev-parse <head>^{tree}`; `automation/publish/local-gate.ts` accepts
  exactly that one extra root entry (not when the diff touches `package.json` or the
  lockfile).
- **Status:** graduated -> `06-orchestration.md` (the paragraph on parallel tracks, which
  replaced L65's file prefix with a directory).

### L72 - An unmerged migration edited in place needs a reset of the shared test DB
- **Trigger:** 2026-12-08, #619 (per-domain MCP scopes). Its fixup commit `b1550a8` ("scopes
  column NOT NULL") changed the PR's own migration
  `20261208120000_add_mcp_token_scopes` after the test DB on :5434 had applied the first
  version. `prisma migrate deploy` records a migration by name and does not apply it again,
  so the test DB kept the old column shape and the gate gave no sign of it; the migration
  had to be reset on the shared test DB by hand (orchestrator's observation).
- **Lesson:** after editing a migration that `main` does not have yet, reset the shared test
  DB before the next `--full`, under the lock the gates hold so it cannot wipe a running
  one: `flock "${TMPDIR:-/tmp}/gymcoach-test-infra.lock" docker compose -f
  docker-compose.test.yml down` (the data is tmpfs; the next run starts and migrates a
  fresh one).
- **Status:** graduated -> `implement-issue` step 5.

### L73 - A review claim over 500 characters is rejected: cap claims at 450
- **Trigger:** 2026-12-08/09 wave (orchestrator's observation). `automation/review/schema.ts`
  limits a finding's `claim` to 500 characters (`z.string().min(1).max(500)`), and
  `record.ts` refused records whose reviewers wrote longer claims; they had to be shortened
  before posting.
- **Lesson:** the reviewer brief states the cap, with a margin: 450 characters per claim,
  so a record is posted as written (L70's rule).
- **Status:** graduated -> `ship-pr` step 4 (after the schema words of L70).

### L74 - Three gating tracks at most, and a timeout-only red in untouched tests is load until an idle run says otherwise
- **Trigger:** 2026-12-09. Four parallel tracks gated at once; the orchestrator saw a load
  of 16 to 22 on 12 cores and timeouts in component tests none of them touched. The ledger
  records the tier, not test names or load; it shows overlapping runs of #620, #621 and a
  first write-up attempt between 08:36 and 10:13 UTC. The ledger shows #621 needed six `--full` runs to
  reach its first green (`5fbf2b7` red twice, at the unit then the integration tier;
  `4ed0ede` red three times, at E2E then twice at unit, then green 09:48 to 10:13 UTC), and
  a default-tier run on an unpushed write-up head (`73aac44`) red at the unit tier. No red
  run was pushed on.
- **Lesson:** a wave has at most three tracks gating at the same time. A red made only of
  timeouts in tests the change does not touch is treated as load until a run on an idle
  machine says otherwise: wait, re-run, never push on the red (L61 holds).
- **Status:** graduated -> `06-orchestration.md` (parallel tracks paragraph) and
  `implement-issue` step 5 (the paragraph on gates under load).

### L75 - An operator answer scoped to a plan is recorded verbatim on every PR of that plan
- **Trigger:** 2026-12-08/09, #331 (an external author's request, SHAREN). The operator
  answered once for the whole plan; the answer included a choice they picked from a
  question the loop asked, and that question named the plan's steps and the paths they
  touch. `authorize.ts` recorded the same words on #618, #619, #621 and
  #626: "tu peux conrriger ce que t'as vu | scope chosen: Whole #331 plan + #616 | Ok pour
  ta proposiiton" (French: you can fix what you saw; OK for your proposal), dated
  2026-12-08, for `lib/mcp/**`, `prisma/schema.prisma`, `prisma/migrations/**`,
  `app/api/mcp-tokens/**` and `messages/**`. #615 (#558, mattordev) has its own: "ok pour
  558 tranche 4." (OK for #558 slice 4) for `lib/prompts/**` and `lib/llm/**`.
- **Lesson:** rule 2 of "External issues" (`10-external-contributions.md`) still holds:
  record only what the operator said, for this PR and these paths. A plan-level answer
  meets it only when the question it answered named the plan's steps (so each PR) and the
  paths; then it is recorded on each PR of that plan, verbatim, the option the operator
  selected quoted as they selected it, never paraphrased or widened to other paths or PRs.
  Any other answer about a plan is broader than one PR: ask again, per PR.
- **Status:** graduated -> `ship-pr` step 5 (the external-request paragraph).

### L76 - A wave of parallel PRs merges one at a time, each after an `update-branch`
- **Trigger:** 2026-12-08/09. After each merge, the next PR of the wave was refused as
  `base-stale` until its branch was updated from `main`. A pure base update (a merge of
  `main` with no hand edit) carried the review records and the local gate line over, so
  only CI ran again: #627 merged at a head two merges of `main` past `30d4025`, the head
  its last records and its green `--full` line are on; #620, #621 and #625 also merged
  on such a merge. #619's `30e2a8f` merge of `main` got fresh records instead.
- **Lesson:** plan a wave's merges in sequence: merge, `update-branch` the next PR, wait for
  its CI, run the gate. Do not re-review or re-gate a pure base update.
- **Status:** graduated -> `06-orchestration.md` (parallel tracks paragraph); the carry-over
  rules are in `ship-pr` steps 4 and 5.

### L77 - A track agent returns after its gate exits; an interrupted gate is no verdict
- **Trigger:** 2026-12-09, #620. A workflow agent told to return before its gate finished
  left that gate interrupted: the ledger has two `--full` runs on #620 heads with no exit
  code (`9386bfc`, interrupted in prisma, and `4d049d3`, interrupted in lint, both near
  09:20 UTC). The orchestrator ran the full gate itself on `4d049d3` (green, 14:00 to
  14:09 UTC) before the merge.
- **Lesson:** a track agent's brief has it wait for its gate's exit and report the ledger
  line. A gate left without an exit code is no verdict; the orchestrator runs the full gate
  on that head before merging.
- **Status:** graduated -> `06-orchestration.md` (parallel tracks paragraph).

### L78 - A branch resumed after its PR was squash-merged re-adds that PR's changelog fragment
- **Trigger:** 2026-12-10, #633 (follow-ups to #627 for #611). The branch carried #627's own
  commits (`806f9fb` to `d073f1e`), which `main` holds only as one squash commit. Its merge
  of `origin/main` (`f6a9b85`) conflicted in four files (`app/api/coach/today/start/route.ts`,
  `lib/program-generation.ts`, `lib/today-workout.ts`,
  `tests/integration/coach-today-route.test.ts`), and the fragment
  `changelog.d/611-plan-today-preview.md`, which the #630 write-up had folded and deleted on
  `main`, came back: relative to the merge base, `main` never had it and the branch added
  it, so git keeps it. The merge deleted it by hand, so #633's diff against `main` holds
  only its own fragment (`611-plan-today-availability.md`).
- **Lesson:** a follow-up after a squash merge starts from a fresh branch off `origin/main`.
  When it continues the old branch instead, merge `origin/main` first, delete every
  fragment the merge brings back that `main` no longer has, and check that
  `gh pr view <n> --json files -q '.files[].path'` lists only the follow-up's files before
  review (gh 2.4.0 has no `gh pr diff --name-only`): a re-added fragment would be folded
  into `CHANGELOG.md` a second time.
- **Status:** graduated -> `implement-issue` step 3 (the changelog fragment paragraph).

### L79 - A clean merge of `main` can still change what the PR does: review the callers it brings in
- **Trigger:** 2026-12-10, #633 and #631. #631 (`log_session`) merged at 10:40 UTC and
  matched exercise names with `catalogNameLookup`, promising exact names. #633 widened that
  function with a near-duplicate tier ("Push-ups" for "Push-up") and claimed "the MCP tools
  and their dry-run preview keep the exact-name rule", which was true before #631 existed.
  The `update-branch` merge `bf688ce` (10:40:58) had no conflict, yet it made MCP
  `log_session` accept near-duplicates silently. The fresh correctness review on
  `bf688ce` caught it (minor: the claim, the code comment and the refusal text "use an
  exact name" all disagreed with the behaviour, and no test covered it). #633 merged at
  10:45 with that minor open; #635 restored the exact rule (`nearDuplicates: false` in
  `matchEntries`, tests at three levels) at 12:16 UTC.
- **Lesson:** a carried record proves the PR's diff did not change, not that it still fits
  `main`. When a sibling merged since the review calls a function the PR changes (or the
  PR calls one the sibling changed), the merge is a semantic update: list the PR's changed
  exported functions, grep the new base's diff for their callers, and have a correctness
  reviewer read that interaction on the new head before the merge. A minor finding that
  changes a security contract (here an MCP write accepting input it promised to refuse)
  is fixed before the merge or in the next PR of the wave, and the changelog says which.
- **Status:** graduated -> `ship-pr` step 4 (after the pure base update rule) and
  `06-orchestration.md` (parallel tracks paragraph, next to L76).

### L80 - A usage limit fails a wave at once, and the failed agents keep their dispatch slots
- **Trigger:** 2026-12-10, orchestrator's observation. The development model (Fable) hit
  its usage limit in the middle of the wave; its running agents failed, and, failing
  without a `SubagentStop`, they kept their places under `GYMCOACH_MAX_SUBAGENTS` until
  their transcripts had been silent for `GYMCOACH_SUBAGENT_IDLE_MINUTES` (60), so the
  session could dispatch fewer agents for up to an hour. The ledger records an `agent`
  line only for a finished subagent: the 21 agents with lines that day all ran Opus 5.5,
  none Fable.
- **Lesson:** when a usage limit stops agents, count each failed one as a held slot for up
  to an hour, re-dispatch the stopped tracks on the fallback model (Opus 5.5) only as
  slots free up, and treat a dispatch refusal as "wait" (never a retry loop). A session
  that must run at full width again sooner is restarted with a lower
  `GYMCOACH_SUBAGENT_IDLE_MINUTES`. The failed agents' branches are checked before reuse:
  a track may have stopped mid-edit or mid-gate (an interrupted gate is no verdict, L77).
- **Status:** graduated -> `06-orchestration.md` ("Concurrency is capped" item). The
  60-minute hold itself stays an accepted risk, documented in `automation/README.md`
  ("Local limits"): a shorter window would free the slot of a live agent waiting on a
  heavy-work slot.

### L81 - Two review catches: a match under either reading is as loose as the looser one, and a throttle reserves before it awaits
- **Trigger:** 2026-12-10. On #634 (offline set replays) `isReplayOf` accepted a request if
  it matched the stored set read as strength or as cardio; the correctness review
  (`needs-changes` on `ecd911b`) probed a stored 0 kg x 1 strength set, which equals the
  cardio reading of any strength request without cardio fields: a replay of 20 kg x 8
  answered 200, the edit was never applied and the row was marked synced. The fix
  (`9a8f744`) picks one reading from the request (cardio only when `durationSec` is set).
  On #637 the security review (`needs-changes` on `1504bda`) found that the refusal
  throttle checked its window, awaited the audit insert and only then opened the window,
  so parallel refused calls all passed and each wrote a row; the round-1 fix (`13e9deb`)
  claims the window before the await and releases it only if the insert fails, with a
  test of 10 parallel calls.
- **Lesson:** for an equivalence check that tries several normalizations, test degenerate
  stored values (zero, one, null) against every reading, and choose the reading from the
  request when a field decides it. For any limit, throttle or reservation, the state that
  blocks the next caller is written before the first `await`; a test fires the calls in
  parallel (`Promise.all`), not one after another.
- **Status:** graduated -> `ship-pr` step 4 (review questions, after L64's sentence).

### L82 - Ask `lenses.ts` for the lens list before sending the reviewers
- **Trigger:** 2026-12-30, #650 (Japanese interface, unvetted author). Two reviewers went
  out with the security, threat-model, correctness and tests lenses, the second one also
  asked to judge the translation. The first merge call was refused with
  `review-lens-missing`: the gate wants a `translation-quality` record for an external
  change to a translated catalog. The review had been done, but its record did not name the
  lens, so a third record was posted before the merge.
- **Lesson:** the lens rules live in code (`automation/review/lenses.ts`) and grow; do not
  recite them from memory. `npx tsx automation/review/lenses.ts <pr>` lists every lens the
  gate will require, so run it before dispatching and name exactly those lenses in the
  prompts and the records. (A dry run of `merge.ts` does not help that early: without a
  ready record it stops at `no-review`.)
- **Status:** graduated -> `ship-pr` step 4 (before the review wave).

### L83 - A stopped loop is silent to contributors: external PRs come first when it resumes
- **Trigger:** 2026-12-30. The loop was stopped on 2026-12-10 and resumed 20 days later. A
  first-time contributor had waited five days for #650, whose CI had not even started
  (GitHub holds a first contribution's run until a maintainer approves it), and
  @SHAREN had waited ten days on three drafts (#647 to #649).
- **Lesson:** the first step of a run is the external queue, before the loop's own backlog.
  Greet the author, screen the diff as data, approve the held CI run when no workflow or
  build file is touched, review, and answer drafts too, with what blocks and what can wait.
- **Status:** graduated -> `06-orchestration.md` (step 0 of the loop prompt). The silence
  while no session runs is an accepted risk: Phase 2 (a scheduled run) would remove it.
