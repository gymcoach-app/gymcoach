# Maintainer automation

Tooling for the autonomous maintainer, kept apart from the GymCoach application:
the app never imports this directory and the Docker image does not ship it
(`.dockerignore`). See the
[implementation roadmap](../docs/loops/11-autonomous-development-roadmap.md).

## Git guard and review snapshots (milestone 2, lessons L15 and L38)

- `hooks/guard-git.cjs` - a PreToolUse hook for the Bash tool, wired in
  `.claude/settings.json`. It reads the hook JSON on stdin, parses the command (quotes,
  `&&`/`;`/`|`, subshells, `$(...)`, `bash -c`, here-documents, `cd`/`pushd`, `git -C`)
  and exits 2 with a reason when a git command would move `HEAD` or clobber the tree of a
  checkout the session does not own. Claude Code puts `agent_id` in a subagent's hook
  input and leaves it out for the main session (checked live on Claude Code 2.1.296, the
  minimum version assumed). `agent_type` is not used: Claude Code also sets it for a main
  session started with `claude --agent`. If a version ever omitted `agent_id` for a
  subagent, the guard would treat it as a main session (fail open); the session-start
  canary below catches that. The rules differ:
  - "moves HEAD or clobbers": `git checkout <ref>` (including `-b`, `--detach`), `git switch`,
    `git reset --hard|--keep|--merge|--soft` and `git reset <commit>`, `git clean -f`,
    `rebase`, `cherry-pick`, `am`, `revert`, `update-ref`, `symbolic-ref <name> <ref>`,
    `read-tree -u`, and path-wide or sourced restores (`git checkout -- .`,
    `git checkout <commit> -- <path>`, `git restore .`, `git restore --source=...`);
    plus `git checkout-index -f`, `git apply -R`, `git worktree add --force|-B` and
    `git submodule update --force`, and a git subcommand only known at run time
    (`git $x`, `git $(...)`);
  - a **subagent** is refused those in a **primary checkout** (its `.git` is a directory,
    such as the main checkout) and in a **linked worktree other than the one containing its
    cwd**; it is also refused, wherever it runs, `git worktree remove|move|prune` (its own
    worktree included: the orchestrator removes worktrees), `git branch -D|-d|-f|-M|-m|-C`
    (the orchestrator cleans up) and `git update-ref` on a branch ref, on `--stdin` or on a
    ref named by a variable (a branch belongs to every worktree; `HEAD`, `ORIG_HEAD` and
    non-branch refs keep the "moves HEAD" rule); in its own worktree, `checkout -B`,
    `switch -C` and `worktree add -B` of a branch that another worktree has checked out
    (read from the git directory); and `git pull`, `git merge` and `git commit --amend` in
    a primary checkout. `gh pr checkout` counts as a `git checkout <ref>`, for the main
    session too: `cd <another session's worktree> && gh pr checkout <n>` is refused to it
    like `git checkout` there, which it was not before #593;
  - the **main session** (operator or orchestrator) may do them in a primary checkout, but
    not in another session's linked worktree;
  - refused for everyone, because the stash stack is shared by every worktree: `git stash`,
    `git stash push|save` without a message, `pop`, `drop`, `clear`, `branch`, and `apply`
    without an explicit stash commit sha;
  - allowed: read-only git, `fetch`, `commit`, `push`, `worktree add -b` (and, outside a
    primary checkout or for the main session, `pull` and `merge`),
    restoring a single file (`git checkout -- <file>`, `git restore <file>`),
    `git reset [HEAD] [--] <paths>`, tagged stash pushes, `git stash apply <sha>`.
  The parser follows shell keywords and groups (`if`/`then`, `do`/`done`, `{ }`, `!`),
  `function f { }`, wrappers (`env`, `command`, `time`, `timeout`, `nice`, `xargs`, `sudo`,
  `stdbuf`, `taskset`, `setsid`; the
  chdir of `env -C`/`--chdir` and `sudo -D` is applied), `cd` options (`cd -P`, `cd --`),
  an absolute `git -C /path` even after `cd -`, git spelled with quotes or a backslash, any
  `-c` flag cluster of a shell (`bash -lc`, `sh -ec`), the commands of `eval` and of
  `trap '<commands>' <signal>`, command substitutions inside a word (`"$(...)"` in double
  quotes, backticks in or out of them; a `cd` inside one stays inside it) and in the body
  of a here-document whose delimiter is unquoted (the shell expands that body; with
  `<<'EOF'`, `<<"EOF"` or `<<\EOF` the body is text; every here-document announced on a
  line has its body skipped), and treats
  `GIT_DIR=`/`GIT_WORK_TREE=`
  (also exported) as an unknown target. `-h`/`--help` right after a stash or worktree
  action, or among the options of `git branch`, is read as the usage request it is (git
  prints the usage and changes nothing), and the value of `git branch --sort`/`--format`
  is not read as flags. A message body is prose, not commands: the close of a `"$(...)"`
  is looked for as a shell would (not inside quotes, a comment, a `case` pattern or the
  body of a here-document), and a string that does not read that way (no close, a
  substitution that is not shell code) is read the plain way, as before #593: nothing is
  refused because of it and none of its backticks is taken for a command. That look-ahead
  is bounded (16 characters per character of the command, 40 levels of nesting; past a
  bound, the plain reading again), and the same script from the same directory is read
  once. Unbalanced quotes alone (an apostrophe in prose) are
  not refused, at the top level or inside `bash -c`, `eval` and `trap`; a guarded git
  command next to them is. A guarded command whose target it
  cannot resolve (`cd "$DIR"`, `cd -` followed by a relative path, `--work-tree`,
  `xargs git checkout`) is refused; a main session's `git worktree remove|move|prune` is
  allowed wherever its shell is (the merge-gate cleanup). Session-start canary:
  `node automation/hooks/guard-git.cjs --self-test` checks the decision logic, and the
  subagent probe in `docs/loops/06-orchestration.md` checks that Claude Code still sends
  `agent_id`. A bug in
  the guard itself allows the command, so a broken guard cannot block every Bash call. It
  runs on old Node too (no modern syntax) and takes about 30 ms. The operator turns it off
  for one session by starting Claude Code with `GYMCOACH_GIT_GUARD=off`; an assignment
  inside the command has no effect.
- `review/snapshot.sh <pr> [dir]` - fetches the PR head into `refs/remotes/pr/<pr>`, adds
  a detached worktree at that SHA (default `${TMPDIR:-/tmp}/gymcoach-review/pr-<n>-<sha12>`),
  makes it read-only and prints its path; `--remove <dir>` deletes it, and refuses any path
  outside `${TMPDIR:-/tmp}/gymcoach-review/` or a worktree that is not detached. For reading
  only: never start `claude`, `npm` or `eslint` inside a snapshot of a fork PR (its
  `.claude/settings.json` hooks and configs would run); external code still runs only in CI.
  If a snapshot directory is deleted by hand, `git worktree prune` drops the stale entry.

Limits: "own" means the worktree containing the session's current directory, so a session
that `cd`s into another worktree in one call and runs a checkout in the next is treated as
its owner; a git call hidden in a variable (`$GIT`, `eval "$cmd"`), an alias (`git co`), a
shell function defined elsewhere, a script file, a here-document fed to a shell or a
wrapper the parser does not know (`flock`, `watch`, `strace`) is not
inspected; a `$'...'` string is read as a plain quoted one, so an escaped quote in it
(`$'it\'s'`) can hide the commands up to the next quote; a `<<` that is a shift inside
`$((...))`, bare or inside a quoted `$(...)`, is read as a here-document, so
`echo $((1<<2))` can hide the lines after it; the target of a here-string (`<<<word`) is
skipped like a redirection target, so a substitution in it is read for some spellings
only (`<<<$(...)` is, backticks are not); `merge` and `pull` are not guarded; `git branch -D` by the main session is
allowed (git itself refuses to delete a branch checked out in a worktree); the hook guards
Claude Code sessions in this project, not humans or other tools.

It is a guard against accidents, not a sandbox, and issue #593 drew the line there. The
incident: a subagent's `git worktree remove` went through while similar commands were
refused. Cause: the guard allowed a removal whose path, resolved against the shell's
directory, lay inside the worktree holding the subagent's cwd, and two readings of that
path were wrong. Git also takes a worktree by the last component of its path (checked on
git 2.34.1 in a throwaway repository: from `agent-a`, `git worktree remove agent-b` removed
the sibling), and a path in a variable (`"$WT"`, `$(pwd)`) is not a path yet; both resolved
to "inside its own worktree" and passed. Since no reading of the command can tell a
subagent's own worktree from somebody else's, a subagent is now refused every
`worktree remove|move|prune`, its own worktree included, which is also what the
orchestration rules say (the orchestrator removes worktrees). The same check of command
forms (58 forms of 4 destructive commands, in `guard-git.test.ts`) found the forms listed
above that were not read (`"$(...)"`, backticks, `eval`, `trap`, `taskset`, `setsid`,
`function f { }`), and three ways to reach a branch from the subagent's own worktree that
git 2.34.1 does not stop: `update-ref` on `refs/heads/*`, and `checkout -B` / `switch -C`
of a branch checked out elsewhere. Not covered, on purpose: deleting a remote branch
(`git push --delete`, `git push origin :branch`), `git tag -d`, `git symbolic-ref` on a
shared ref, a branch a subagent force-creates while another worktree is in the middle of
a rebase on it (its `HEAD` is detached then), a branch name only known at run time, and
anything that takes deliberate effort to hide.

## Merge gate (milestone 2)

- `publish/gate.ts` - pure decision: a PR may be merged at an approved SHA only when
  it is open, not a draft, targets `main`, is `clean`, its head is still the approved
  SHA, and every allowlisted CI check, from the pinned CI app and one check suite,
  succeeded on that exact SHA (latest rerun in that suite decides). Empty, missing,
  pending, skipped, neutral, foreign-app, second-suite and other-SHA checks refuse
  the merge. It also needs a review record (below) for that head and the PR's current
  base SHA. For that pair, the latest record of each reviewer (kind, model and lens set)
  counts, and every one must be ready with no blocking or major finding: one lens never
  overrides another lens's stop, only the same reviewer can retract its own verdict with
  a later record (`no-review`, `review-for-other-head`, `review-for-other-base`,
  `review-not-ready`). A maintainer comment with the review marker that was edited after
  posting or does not parse refuses the merge (`review-comment-invalid`): an edit must not
  erase a stop. Post a fresh record and delete the broken comment.
  The PR's base must be the live tip of `main` (`base-stale`, lesson L39): the pulls API
  base only moves on a push, so the CLI reads `refs/heads/main` itself. Merging
  `origin/main` into the branch is the remedy, and CI must then pass on that new head.
- `publish/base-update.ts` - proves with git, in the trusted gate tree, which updates
  of the approved head were pure base updates: a merge commit with exactly two parents,
  the second one the live tip of `main` (a commit on `main` for an older hop, up to 5
  hops), the same `.gitattributes` files on both parents, nested ones included and
  compared from NUL-separated `ls-tree -z` output so a quoted (non-ASCII) path is not
  missed (the reviewed head therefore cannot pick a built-in merge driver such as
  `merge=union` for the re-merge), and a tree equal to a clean re-merge of the two
  parents done in a throwaway worktree. Git runs without the host's global or system
  config or attributes files (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_ATTR_NOSYSTEM=1`, `core.attributesFile=/dev/null`), with hooks and rerere off
  and a fixed identity. Records on the head before such a hop carry over to the new
  head: stops always, so merging `main` never erases one, and ready records only when
  git proves their base is on `main` (a stacked PR retargeted to `main` carries
  nothing; a base never fetched is not on `main`, since all of `main` is fetched, and
  no longer refuses the merge). A hand edit, a conflict
  resolution or an extra commit ends the chain (the old records are stale, as before).
  The CLI only runs git when the approved head is a two-parent merge and some record is
  for another head, fetching into a ref namespace private to the run and deleting it
  after; when it runs, any git failure refuses the merge (`base-update-unverified`).
  The same module proves the identical-diff carry-over (#582) for each record pin
  (base, head) the hops do not carry: the record head is an ancestor of the approved
  head; every commit added since on the first-parent chain is a two-parent merge whose
  second parent is on `main` (at most 20); `git patch-id --stable` of the PR diff and
  the PR's file list are the same before and after; every file of the PR has the same
  mode and blob on both sides of both diffs (`git diff --raw`, so a whitespace-only
  edit, a moved hunk or a binary change that patch-id does not see refuses, and so does
  a PR file `main` changed too); the record base is on `main` and the approved head
  contains the live tip. A stop on a head some pin carried always counts. The CLI
  prints one line per carried record with the rule and what git proved; a refused pin
  is named in the `review-for-other-head` detail.
  Tested against real git in a throwaway repository (`base-update.test.ts`). For a fork
  PR, `gh api -X PUT repos/gymcoach-app/gymcoach/pulls/<n>/update-branch -f
  expected_head_sha=<head>` writes the base update when `maintainerCanModify` is set and
  the tier rules allow it.
- `publish/local-gate.ts` (pure rule) and `publish/local-gate-collect.ts` (ledger and
  git) - **a green local gate on the reviewed head** (#596 part A, lessons L55 and L61;
  #587 was merged with six red local runs and no green one on its head). A
  maintainer-authored PR merges only when the run ledger (below, "Green-gate runs in the
  ledger") holds a `verify` line that is green, of the required tier, on the content of
  the approved head.
  - **Which lines count.** `treeChanged: false` (the files were the same before the
    first step and at exit; a line written before that comparison existed never
    counts), exit 0, every recorded step `passed`, and the steps of the tier all there
    (`lint`, `typecheck`, `unit`, `build`, plus `integration` and `e2e` for `full`), so a
    full-tier line that stops before E2E is not green whatever its exit code.
  - **Which content.** The line's `treeSha` must be the tree of the head commit. The
    tree decides, not the line's `headSha`: the gate usually runs before the commit, so
    HEAD is then the parent while the tree is already the commit's. One difference is
    accepted, and git proves it (`git diff-tree`, not recursive, in the gate tree): the
    checked tree is the head's tree plus exactly one added root entry, a symlink named
    `node_modules`. An agent worktree links the main checkout's install, and
    `.gitignore` ignores only the directory form, so such a run is recorded
    `dirty: true` although it checked the commit's files. Any other dirty tree (an edit, an extra file, a `node_modules` file, a
    nested or renamed link) is not the head's content and does not count. The proof
    reads the dirty tree's objects, which the recorder wrote to the object store of the
    clone that ran the gate: worktrees of one clone share them; a run from another
    clone, or one `git gc` collected, cannot be read and is reported as a near miss
    (commit first and run on a clean checkout, or run again).
  - **Which head.** The approved head, or a head the gate carries review records from,
    by the same two proofs and the same links to the live tip (a pure base update hop,
    or an identical-diff carry-over that carried): every commit added since is a merge
    of `main`, the PR's own content is what was gated, and CI must still pass on the new
    head. A merge with a hand edit or an extra commit carries nothing, so the new head
    needs its own run. The pure-update hops are verified whenever the approved head
    is a two-parent merge, whatever the review records cover: when every record is
    already on the merged head (reviews posted after an `update-branch`, the run made
    before it, as on #577, #579 and #580), the CLI proves the hops for the local gate
    alone (`localGateBaseUpdates`) and the review evidence is untouched; a hand-edited
    merge proves no hop and the run on the parent does not count. The identical-diff
    proof needs a record pin, so it only extends the local gate when a review record is
    for the older head. If git cannot verify the hops, no older head counts and the
    refusal names the git error.
  - **A diff that changes the install.** The symlink match says nothing about what the
    link points to. When the diff touches the root `package.json` or `package-lock.json`
    (or its paths could not be read), a green run through the symlink does not count:
    it may have tested the main checkout's older install. Gate such a change in a
    checkout with its own `npm ci` (a real `node_modules` directory is ignored, so the
    trees are equal). A red run through the symlink still counts.
  - **Docs-only diffs** may use the default tier (a full-tier line also counts). A path
    is documentation when it is under `docs/`, or is a Markdown file at the repository
    root or under `.claude/`, `.github/`, `automation/`, `changelog.d/` or `evals/`
    (`isLocalGateDocsPath`, an allowlist: Markdown under `app/`, `lib/`, `public/`,
    `prisma/`, `messages/` or any new directory is code). The paths are the ones lens
    routing reads at the approved SHA, renamed-from paths included; unknown paths or an
    empty diff need the full tier. The two tiers `--full` adds drive the built app
    against Postgres and a browser and read none of these files, while the default tier
    does (unit tests parse the policy and the baseline, the changelog fragments are
    checked), so a docs-only PR is never exempt, only spared the tiers that cannot see
    its diff.
  - **A red run newer than a green one refuses** (`local-gate-red`): on the same
    content the latest verdict decides, as for a CI rerun. A tree that passed and then
    failed has a test that depends on something other than the tree, and L61 says that
    red is red until a later run is green. A red run is a non-zero exit with a failed
    step other than the two lock waits (`slot`, `infra-lock`, where none of the change's
    code runs). A run with no exit code (the gate's own shell died from a signal during
    a step) or with no failed step is no verdict; when a signal kills only a step's
    child and the shell survives, that step fails like any other and the run is red,
    which fails safe (run again). A red run of any tier counts (the default tier is
    part of the full one), and a green default-tier run never clears a red full one.
    "The same content" spans every head that counts: a red run on an older carried
    head, newer than a green run on the approved head, overrides it; and a red run on
    the approved head overrides a green run on an older carried head whatever their
    times.
  - **Ledger disabled, missing or unreadable refuses**, with the reason and the remedy
    (`local-gate-ledger-disabled` when `GYMCOACH_USAGE_LEDGER=off` in the gate's
    environment, `-missing` with the path it looked at, `-unreadable` with the error
    code); a git failure refuses too (`local-gate-unverified`), and no matching green
    line is `local-gate-missing`, with the near misses (a green default-tier line where
    the full tier is needed, failed runs, runs whose files changed while they ran).
    **No flag waives the check**, and none is needed: a maintainer's code may always be
    run on this machine, so the remedy is always the run the rule asks for
    (`bash scripts/verify.sh --full` on a checkout of the head, its own exit 0, with the
    ledger on), then the merge gate again.
  - **External authors are exempt, and the output says so.** The execution gate of
    `docs/loops/10-external-contributions.md` forbids running a vetted or unvetted
    author's code on the host, so no such line may exist; CI is their only executor.
    The tier comes from the pulls API author id, like lens routing; an unknown author
    (no `user` in the payload) is `unvetted` there, so it is exempt here too while the
    external lenses apply, and the printed reason names that case.
  - **Ledger location and sharing.** The gate resolves the ledger like the recorder:
    `GYMCOACH_USAGE_LEDGER_PATH`, else `${XDG_DATA_HOME:-~/.local/share}/gymcoach-runs/ledger.jsonl`
    (a test pins the two to the same answer). It is per user and per machine, shared by
    every checkout and worktree; a line is matched by the tree it checked, never by a
    branch name or a path, so a run in any checkout of that content counts and a run on
    other content cannot. Running the gate and merging under different `HOME`,
    `XDG_DATA_HOME` or ledger paths, or on two machines, finds no line and refuses.
  - **Output.** The decision carries `localGate` and the CLI prints one line: the
    ledger file, the accepted line's number, tier, exit, time, HEAD and tree, the head
    whose content it checked and how the trees compare.
  - **Limits.** The ledger is a local file the loop itself writes: like the review
    records posted from the shared maintainer account, the check prevents slips (a push
    or a merge on a red or missing run), not forgery. Equal start and exit trees do not
    prove nothing changed in between (see the ledger section). A run on an older head
    says nothing about the `main` merged in since; CI on the new head covers that.
- `publish/external-request.ts` (pure rule) and `publish/external-request-collect.ts`
  (GitHub reads) - **an external request on a hard-block path** (#596 part B, rule 2 of
  "External issues" in `docs/loops/10-external-contributions.md`; #346, #565 and #568
  went through without this check). A maintainer-authored PR that implements an
  external author's request and touches a hard-block path (group A or B) merges only
  when an operator authorization is recorded on it for every such path, or when every
  such path is under `messages/` and every request is an external issue (the
  2026-11-25 exception).
  - **The link to a request.** Only these forms are read, so write them: `Closes #n`,
    `Fixes #n`, `Resolves #n` (any tense), `Refs #n` and `Adopted from #n`. The keyword
    may be bold or italic (`**Closes** #n`) and take a colon; the reference may be
    `#n`, `gymcoach-app/gymcoach#n`, the issue or PR URL, or a Markdown link
    `[#n](https://github.com/gymcoach-app/gymcoach/issues/n)`, and one keyword may take a
    list (`#1, #2 and #3`, `#1 #2`). Titles, "Part of #n" and bare mentions are not
    read. Each linked issue or PR is read from the issues API:
    an author who is not a maintainer (`MAINTAINERS`, numeric id; a deleted author
    counts as external) makes it an external request. A maintainer issue is followed to
    its source when its body carries the **derivation marker**, a line
    `Adopted from #n` (up to 3 hops; #333 already read "Adopted from #331"). A
    maintainer issue's own `Refs` links are not followed: a batch issue names many
    issues, and only the marker says "this came from that request" (the marker is
    scanned on its own, so `Refs #331` next to `Adopted from #331` keeps it). A PR of
    ours that the body links (a follow-up, `Refs #604`) is followed one hop through its
    own body's links, so #604's `Refs #601` reaches #601's author. A maintainer issue
    labelled `adopted` with no marker refuses (`external-request-unresolved`) when the PR
    touches a hard-block path: add the marker, never guess. A GitHub error refuses
    (`external-request-unverified`), and so do unknown changed paths on a PR that links
    an external request. A mention without a keyword is not a link.
  - **The hard-block paths** are `isHardBlock` in `review/lenses.ts`: group A
    (`isGroupA`, already used by lens routing) or group B (`isGroupB`, the group B list
    of docs/loops/10; container, ignore and env files match on their name anywhere,
    stricter than the policy's root-level globs). They are read with git at the approved
    SHA, renamed-from paths included (`publish/changed-paths.ts`), never from the live
    head.
  - **Where an authorization is recorded.** A PR comment posted by
    `review/authorize.ts`, with the marker `<!-- gymcoach-authorization v1 -->` and one
    fenced JSON block (`review/authorization.ts`): the PR number, the authorized paths
    (exact paths or `dir/**`), the operator's words verbatim and the date they were
    said. It counts under the review-record rules: a maintainer author (numeric id),
    never edited, one marker, valid for this PR; and, stricter than a review record, the
    whole body must be exactly what `authorize.ts` writes for that record (the words a
    reader sees above the JSON are the recorded ones), and every path must be a
    hard-block path or a `dir/**` under which every file is one (`lib/**` never counts).
    A comment that does not count is named in the refusal. It binds paths, not a head: the operator agrees to a scope, so a
    fixup that stays inside it keeps the authorization and one that adds another
    hard-block path is refused until that path is authorized too. Every hard-block path
    the PR touches must be covered, `messages/` ones included when other hard-block
    paths sit next to them.
  - **The `messages/**` exception** keeps the conditions of rule 2: when every
    hard-block path is under `messages/` and every request is an issue, no authorization
    is needed. Rule 2 is about adopted issues: a request that is a contributor's own PR
    (a maintainer follow-up such as #548 to #544) gets no exception. The gate
    passes `externalRequest` to lens routing, which then requires `security` (the
    egress/backdoor lens; `egress-backdoor` is an alias) and `threat-model` on group A
    paths instead of advising them. That applies to every PR of ours that links an
    external request, authorized or not, so it is not checked twice. The rollback tag
    before the merge stays a step of the `ship-pr` skill, as for every group A merge;
    the gate does not read tags.
  - **The refusal** (`external-request-unauthorized`) names the PR, each request with its
    external author and link chain, every uncovered hard-block path, any authorization
    comment that does not count, and the exact command to record one. That command
    suggests the hard-block directory as the scope (`lib/llm/**`) and an exact path
    otherwise; exact paths are stricter, and either may be recorded as long as it is
    what the operator agreed to.
  - **External authors** are not checked here: their PRs fall under the hard-block
    rules for external PRs (lens routing and the vetting passes).
  - **Output.** The decision carries `externalRequest`; the CLI prints one line, and on
    an authorized merge the comment id, the operator's words, the date and the paths.
  - **Limits.** The loop and the operator post from the same GitHub account, so the gate
    cannot tell whether the operator or the loop wrote an authorization: the check
    prevents slips (a merge nobody asked the operator about), not forgery. A request
    that no PR body link and no marker names (a contributor credited only in prose, a
    batch issue with no marker) is not seen; the marker is the remedy. The PR body is
    read live when the gate runs, so an edit that drops the link before the merge
    bypasses the check; that is within the same limit (slips, not forgery).
- `publish/checks.ts` - the allowlist (the five jobs of `.github/workflows/ci.yml`) and
  the pinned CI app (`CI_APP_ID`, GitHub Actions). The gate refuses when either
  disagrees with the repository's required status checks; when the rules cannot be
  read, the allowlist and the pinned app still apply (fail closed).
- `publish/merge.ts` - the only way the maintainer merges (see the `ship-pr` skill,
  which runs it from a detached worktree of freshly fetched `origin/main`). Dry run by
  default; `--merge` calls the merge endpoint with `sha=<approved>`, then deletes a
  same-repo head branch (never a fork's; `--keep-branch` to keep it). It reads the run
  ledger for the local green gate above and prints the line it accepted, and follows
  the PR body's links for the external-request check above. Strict argument
  parsing; re-reads an unknown mergeable state up to 5 times. Exit codes: 0 merged or
  mergeable, 1 refused, 2 usage error, 3 `gh`, network or any unexpected error (one
  line, no stack; check the PR before any retry).

  ```bash
  npx tsx automation/publish/merge.ts 123 --sha <reviewed-40-hex-sha>
  npx tsx automation/publish/merge.ts 123 --sha <sha> --merge --method squash \
    --title "feat: ... (#123)" --message "Closes #120"
  ```

## Review records (milestones 2 and 4)

- `review/schema.ts` - one structured review of one PR at one base and head SHA:
  reviewer, lenses, files inspected, files not read in full, findings (blocking, major,
  minor, nit, with file, line and claim) and the verdict. A `ready` verdict cannot carry
  a blocking or major finding.
- `review/comment.ts` - the record travels as a PR comment: a short summary, the marker
  `<!-- gymcoach-review v1 -->` and one fenced JSON block. Only comments authored by a
  maintainer account (`MAINTAINERS` in `publish/checks.ts`, matched on the numeric user
  id, never the login, which a renamed account frees for reuse) count; anyone can post a
  look-alike, so the author decides, not the content. An edited record is refused (post
  a new one instead). Malformed maintainer records are reported and ignored, never
  counted. Not checked: `performed_via_github_app` (an app acting with a maintainer's
  own user token posts as that maintainer).
- `review/lenses.ts` - lens routing: which review lenses a PR needs, from its changed
  paths (renamed-from paths included) and its author's trust tier. Each rule returns a
  group of lenses, any one of which satisfies it, and the reason it applies:

  | Rule | Applies when | Needs one of |
  |---|---|---|
  | `base` | every PR | `correctness`, `tests` |
  | `group-a-security` | a group A path (docs/loops/10) | `security` (advisory for a maintainer, unless the PR implements an external request) |
  | `group-a-threat-model` | a group A path | `threat-model` (same) |
  | `external-security` | the author is not a maintainer | `security` |
  | `docs-accuracy` | every path is `*.md` or under `docs/` | `docs-accuracy` |
  | `translation-quality` | a `messages/<locale>/` path, locale not `en` | `translation-quality` (advisory for a maintainer) |

  Rules only add requirements. The group A conditions of docs/loops/10 apply to external
  PRs and to our own PRs that implement an external request (`externalRequest`, rule 2 of
  "External issues"); the loop's other work on those paths is governed by the charter, so
  for a maintainer the two group A lenses, like translation quality, are otherwise advice the decision reports, not
  a refusal. Lens names are compared trimmed and lowercase, and these spellings from past
  records are aliases: `egress-backdoor`, `backdoor-egress` and `egress` for `security`,
  `docs` for `docs-accuracy`, `test` for `tests`. Any other name satisfies nothing. The
  tier fails closed: a maintainer matches on the numeric user id, a missing author is
  unvetted, and vetted logins come from the policy file next to the running module (the
  trusted tree, whatever the cwd). The merge gate takes the union of lenses over the
  records that count for the approved head and passed, and refuses with
  `review-lens-missing`, naming the rule and its reason, when a group is uncovered.
  Advisory groups are listed in the decision's `advisories`.
- `publish/changed-paths.ts` - the paths the gate routes on, read with git in the trusted
  gate tree for the approved SHA, never from the files API (which lists the PR's live
  head, so a push after approval could change the routing): it fetches the PR head and
  `main` into a private ref namespace, checks the approved commit is present, and diffs
  it against its merge base with `main` with rename detection, listing both paths of a
  rename or copy. Any git error refuses (`changed-files-unreadable`).
  `npx tsx automation/review/lenses.ts <pr>` prints the groups for a live PR from the
  files API, to plan the reviewers before the gate runs; for a PR of ours it also follows
  the PR body's links and names the external requests it implements.
- `review/record.ts` - posts a record after validating it and checking that its head
  and base are the PR's live head and base and that `gh` is a maintainer account; it
  also refuses a `createdAt` more than 5 minutes ahead of the local clock (lesson L68),
  a check on posting only, so records already posted still count. `--dry-run` prints the comment. `--head-moved` posts a record whose head or base is
  no longer live, unchanged (a review that finished after a branch update): the gate
  decides with git whether it carries over. Exit codes as for `merge.ts`.

  ```bash
  npx tsx automation/review/record.ts 123 --file review.json
  ```
- `review/authorize.ts` - records the operator's authorization for hard-block paths on a
  PR of ours that implements an external request (above, "an external request on a
  hard-block path"). Run it only after the operator said yes for this PR and these
  paths, quoting their words as written, in their language, with the day they said
  them; never paraphrase a broader answer into one, never on the loop's own initiative.
  It refuses a path that is not a hard-block path (a typo would authorize nothing), a
  date in the future, a closed PR and a `gh` account that is not a maintainer.
  `--dry-run` prints the comment. Exit codes as for `merge.ts`.

  ```bash
  npx tsx automation/review/authorize.ts 123 --paths 'prisma/schema.prisma,prisma/migrations/**' \
    --words "<the operator's words, verbatim>" --date 2026-11-26
  ```

A fixup push changes the head and a push after merging `main` into the branch changes
the base, so the previous record stops matching and a fresh review must post a new
one. "Base" is GitHub's `base.sha`: it does not move when `main` advances without a
push, so a base that moved under a reviewed PR is not yet revalidated mechanically
(lesson L39 remains a procedure). Records are only as trustworthy as the maintainer
account that posts them: the gate proves a record exists for the right commits, not
that the review was independent, since the loop posts records from the same account that
authors its PRs. `record.ts` sends the comment body on stdin, so a large record never
hits the argument size limit.

Limits: closing and reopening a PR, or opening a second PR at the same head SHA,
starts a second check suite, and the gate then refuses that SHA for good (fail
closed, `check-suite-mismatch`); the remedy is a new commit, a review of it, and a
new gate run. The trusted copy is whatever `origin/main` holds, which is why
`automation/**` is a group B path in `docs/loops/10-external-contributions.md`. It runs with the caller's gh credentials, so it constrains the agent that
follows the skill, not a determined one with the same token.

## Run records (milestone 1)

- `records/schema.ts` - versioned Zod schemas (schema version 1) for task, run,
  review and outcome records. A measurement is either known, with a unit, or
  unknown, with a reason. A value the workflow does not record is unknown, never 0.
- `baseline/build.ts` - pure builder: raw GitHub and git data in, records out.
- `baseline/report.ts` - the Markdown report; every rate states its denominator.
- `baseline/collect.ts` - read-only collector (`gh api` GET calls and `git log`).
  Run `git fetch` first: revert detection reads the local `origin/main`.

  ```bash
  git fetch origin
  npx tsx automation/baseline/collect.ts --since 2026-08-14 --window-days 14 \
    --out docs/loops/baseline/2026-10-13
  ```

- `baseline/render.ts` - re-renders `report.md` from a collected `runs.jsonl` and
  `meta.json` without calling GitHub (`npx tsx automation/baseline/render.ts <dir>`).
  Both scripts format the report with the repo's Prettier config, so a re-render
  reproduces the committed `report.md` byte for byte.

Outputs are public metadata only: PR numbers, logins, SHAs, timestamps, check
names and conclusions. PR and issue bodies, comment text and commit messages are
read in memory to find references and trailers, and are never written.

Author classes: `loop` is the maintainer account with a Claude Co-Authored-By
trailer on the PR commits; `maintainer-unattributed` is the maintainer account
without one; `external-vetted` uses the grant date in
`docs/loops/10-external-contributions.md`; everyone else is `external`. The
trailer shows Claude wrote the commits, not that the run was unattended.

Reviews: a reviewer is a `bot` (login ending in `[bot]`), a `maintainer`, or
`other-human`; bot reviews are reported apart from the human review line. A
posted verdict counts only when a maintainer comment names a verdict and the head
it reviewed (`head \`<sha>\``); the short SHA is resolved against the PR's commits.

Follow-ups: a bug-labelled issue or an issue or PR titled `fix`/`bug` that cites
the PR within the window; a fix PR closed unmerged does not count. Revert and
follow-up rates are reported over runs whose window has closed, with observing
runs apart. CI: skipped and neutral checks are not decisive, and a running check
leaves the head's CI outcome unknown.

## Agent usage (milestone 1)

- `usage/build.ts` - pure parser and linker: Claude Code session transcript lines
  in, per-run usage records out (`usage/schema.ts`, usage schema version 1).
- `usage/prices.ts` - dated API list prices per model, used only for an
  API-equivalent cost estimate; a model or speed without a verified price keeps the
  cost unknown.
- `usage/enrich.ts` - writes `usage.jsonl` (one record per run, keyed by `runId`)
  and `usage-meta.json` next to a baseline's `runs.jsonl`, and re-renders
  `report.md`. `render.ts` reads them when present.

  ```bash
  npx tsx automation/usage/enrich.ts --dir docs/loops/baseline/2026-10-13 \
    --transcripts ~/.claude/projects/<project-slug>
  ```

Attribution, never guessed:

- `head-branch`: the session worked, from inside an agent worktree
  (`.claude/worktrees/`), on exactly one branch other than `main`, a detached HEAD or
  a fresh `worktree-agent-*` branch, and that branch is the PR's head branch. A
  branch seen while a session sat in the main checkout is whatever that checkout
  had checked out, so it is not evidence.
- `pr-reference`: the session worked on no branch of its own and its task prompt
  names exactly one PR (`pull/<n>/head` first, else `PR #<n>`) in the baseline. A
  session on its own branch that is no run's head branch stays unattributed even if
  it names a PR: the PR is context, not its task.
- Conflicting, ambiguous or missing evidence leaves a session unattributed.
  Orchestrating (main) sessions span many runs: their usage is totalled apart and
  only their link count is recorded per run. Review subagents count toward the run
  they review, so for an external PR the attributed usage is the maintainer side.

Each API response is counted once, at its final usage, even when logged per
streamed block. A response held by an orchestrating transcript and a subagent one
(a fork copies its parent's turns) goes to orchestration; one held by several
subagents goes to the unattributed side; the result does not depend on file order.
A token count the transcript did not record (a missing field, a cache write without
its TTL split) stays unknown, never 0; records without a response id, model or
usage are dropped and counted. Only `claude-*` model ids are published, anything
else is `other` (unpriced). Skill version is known only for a skill invoked through
the Skill tool (`<skill>@<commit>` of its `SKILL.md` at session start).

Privacy: transcripts are read in memory (`cwd` only to tell an agent worktree from
the main checkout, the first prompt only for PR numbers). The outputs hold token
counts, estimated cost, durations, counts, model ids and skill versions, never
prompts, tool output, paths, branch names or session ids. The script also makes
read-only `gh api` GET calls for PR head branches (PR numbers from `runs.jsonl`
only), and `git log` for skill versions.

Limits: only transcripts still on this machine are visible; Claude Code removes old
session files automatically, so the window starts at the oldest retained one
(2026-09-11 here), cannot be regenerated later, and runs created within 48 hours of
its start are flagged possibly partial. Work outside Claude Code is invisible.
Per-run cost is a lower bound. Summed session time is not human-attended time:
parallel subagents overlap and sessions include idle waits. The estimate is not an
amount billed.

## Run-time usage ledger (milestone 1)

The transcript scan above only sees transcripts that are still on the machine.
Since this change, every Claude Code session in this project also records usage
**at run time**, through hooks wired in `.claude/settings.json`:

- `hooks/record-usage.cjs` runs on `SubagentStop`, `SessionEnd` and
  `UserPromptSubmit`, and appends at most one line per event to a ledger outside
  the repository: `${XDG_DATA_HOME:-~/.local/share}/gymcoach-runs/ledger.jsonl`
  (or `GYMCOACH_USAGE_LEDGER_PATH`). `GYMCOACH_USAGE_LEDGER=off` at launch
  disables it.
  - `agent` line, when a subagent finishes: its own transcript
    (`agent_transcript_path` in the hook input) summarised with the same rules as
    `usage/build.ts` (one entry per response id at its final usage, unknown never
    0, `claude-*` model ids only), as token sums per model and speed, plus response
    and dropped counts, first and last timestamps, skills invoked through the Skill
    tool, PR numbers named in its task prompt, the Claude Code version, and
    SHA-256 prefixes of the worktree branches it worked on. A fork's transcript
    starts with a copy of its parent's turn; responses also present in the parent
    transcript are left out and counted (`inheritedResponses`, null when the parent
    could not be read).
  - `session` line, when a session ends: the main session's own usage and the PR
    numbers it linked.
  - `prompt` line, when a prompt arrives: only whether it was a harness
    notification (a background task finishing) or anything else.
- `ledger/schema.ts` - the ledger line schema (version 1).
- `ledger/attribute.ts` - pure: ledger lines in, the session summaries
  `usage/build.ts` already attributes, so the ledger produces the same
  `usage.jsonl` shape with the same rules (head branch, compared as hashes, or a
  single PR reference). The latest line per agent or session wins.
- `ledger/collect.ts` - writes `usage.jsonl` and `usage-meta.json` (with
  `source: "ledger"`) for the runs of a baseline into a separate directory:

  ```bash
  npx tsx automation/ledger/collect.ts --dir docs/loops/baseline/<date> --out <dir>
  ```

### Green-gate runs in the ledger

`scripts/verify.sh` records each of its runs in the same ledger, as a `verify`
line, from its exit handler (`scripts/verify-steps.sh` keeps the step
bookkeeping, `ledger/record-verify.cjs` writes the line). Same file and same
switches as the usage hook (`GYMCOACH_USAGE_LEDGER=off`,
`GYMCOACH_USAGE_LEDGER_PATH`), because a run's evidence is read by joining both;
the line kind keeps them apart, and the usage attribution ignores it.

- A line holds: the tier (`default` or `full`), the exit code (null when the shell
  died from a signal during a step), each step's fixed
  name (`slot`, `prisma`, `lint`, `typecheck`, `unit`, `script-tests`, `build`,
  `infra-lock`, `test-db`, `integration`, `e2e`), outcome (`passed`, `failed`,
  or `interrupted` for a step still open when the shell exited) and duration in
  ms, the start and end times, HEAD's SHA, whether the tree was dirty, the
  **tree SHA of the checked files**, a hash of the branch name, and the hashed
  Claude Code session id (`CLAUDE_CODE_SESSION_ID`, the hook's `sessionKey`) when
  the gate ran inside Claude Code. No names, paths or output.
- The tree SHA is the point: the gate usually runs before the commit, so HEAD
  alone does not say what passed. On a dirty tree it is computed with a temporary
  index (a copy of the real one, else `read-tree HEAD`; then `add -A`, `write-tree`):
  it stores blob and tree objects that `git gc` later collects, and touches no ref
  and not the real index (the dirty check runs `git --no-optional-locks status`).
  The copy keeps the real index's modification time, cut down to a whole second
  (#596): git rehashes a file whose size and times are unchanged only when the file is
  not older than the index, so a fresh copy made a same-size edit in the second of
  the last index write come out as HEAD's tree (16 of 400 tries, and every try when
  the recorder ran in the next second; `ledger/record-verify.git.test.ts`).
  The tree is taken before the first step and again at exit, and recorded only when
  the two agree; a file changed while the gate ran (an agent editing during a
  background run) leaves `treeSha` null and `treeChanged` true. A recorded
  `treeSha` means the same tree at start and at exit, not that nothing changed in
  between: an edit reverted before the gate ended (or a stash or checkout round
  trip) leaves the two equal although some steps saw other content. With that
  caveat, a PR head whose tree is a recorded `treeSha` had that content gated, at
  the steps the line lists; for a squash merge, that is the merged content only if
  the base did not move after the gate.
- Signals: `verify.sh` sets no INT or TERM trap, because bash defers a trapped
  signal until the running step ends. A killed gate dies at once with the signal's
  own status (a calling loop still sees death by SIGINT); bash still runs the EXIT
  trap, which records the open step as `interrupted` with exit null. The trap
  closes the heavy slot and the test-infra lock before it starts the recorder, so a
  waiting run does not wait for it (one node process and a few git calls, usually
  well under a second; each git call has a 20 s timeout).
- Fail-open: recording never changes the gate's exit code or output (one stderr
  line, `record-verify: skipped (<code>)`, when the line cannot be written).
  Self-tested by `scripts/verify-steps.test.sh` in the default gate, including a
  file edited mid-run and real TERM and INT signals to a gate blocked in a step.
- `ledger/verify.ts` - pure: verify lines in, one record per PR run
  (`verify.jsonl`, written by `ledger/collect.ts` next to `usage.jsonl`, with
  `verify-meta.json`): the number of gate runs, green runs and green `--full`
  runs, the last green run (time, tier, HEAD and tree), and whether a green run
  checked exactly the PR's final head tree, and at which tier. A gate run belongs
  to a PR run by the hashed head branch (after any earlier PR run on the same branch
  name closed) or by the head tree, before the PR closed; one that matches two runs
  is left out and counted. Unknown, never 0: recording is per checkout (a worktree
  created before the recorder merged runs an older `verify.sh` and writes nothing),
  so counts are known only for a run that at least one recorded gate run matches,
  created after the first recorded gate run, and touched by no ambiguous gate run;
  every other run has unknown counts, so a run that was never gated (an external PR,
  whose code is never run locally) is unknown too, not 0. `finalHeadGreen` is known
  true whenever a recorded green gate run checked the exact final head tree, and
  known false only for a run whose counts are known and none of whose green gate
  runs left its tree unrecorded. So a known `gateRuns` is never 0: the records
  with known counts are exactly the gated runs, and a rollup over them (a share of
  PR runs gated, a mean `gateRuns`) is biased upward by construction; do not build
  such a metric on these records.

Limits: gate runs outside `verify.sh` (a lone `npx vitest`, CI) are not recorded;
the head tree comes from the local clone or `gh api`, and is unknown when neither
has it; attempts inside an agent (edits between gate runs) are still not counted,
only gate runs.

Human interventions: a session's prompts are counted (`ledger.prompts` in the
meta), split into harness notifications and other prompts. They are not
attributed to a run, because one orchestrating session spans many runs, so the
per-run human-interventions measure stays unknown. "Other" includes a scripted
`claude -p` prompt, so it is an upper bound on operator prompts.

Privacy: the hook reads transcripts and prompts in memory only. A line holds
numbers, model ids, skill names, public PR numbers, random agent ids and 16-hex
SHA-256 prefixes of the session id and of branch names; never prompt or message
text, tool output, paths or branch names. It prints nothing on stdout.

Failure policy: fail open. Any error ends the hook with exit 0 and no line, so a
broken ledger never blocks an agent; the line is written with one append call.
Checked live on Claude Code 2.1.296: one `agent` line per finished subagent; a
ledger path that cannot be written left the agent's run unaffected. Limits: a
`SessionEnd` hook can be cancelled when the CLI exits first (seen once, with a
failing write), so a session line can be missing; usage outside Claude Code, and
before this hook, is not recorded; attribution is as conservative as the
transcript scan.

Flush race (mitigated in the milestone 2 limits PR): `SubagentStop` fires a few
tens of milliseconds before Claude Code writes the subagent's last records, so a
first read often saw no response at all; 3 of the first 4 live `agent` lines had
`responses: 0`. An `agent` line is now written only once the transcript holds at
least one response and has stopped growing (two sizes 150 ms apart are equal), or
after 2 s, whichever comes first. A write that lands more than 2 s after the
hook starts would still be missed; none was seen.

## Local limits: heavy-work slots and subagent dispatch (milestone 2)

Two machine-level limits replace "be careful when running ticks in parallel".
Both were motivated by one session (2026-10-13) where three or four dev ticks
plus Docker pushed the load average to ~20: Playwright pages crashed with
`ERR_INSUFFICIENT_RESOURCES` and jsdom tests crossed their timeouts (L42).

- **Heavy-work slots** (`scripts/heavy-slot.sh`, sourced by `scripts/verify.sh`).
  A `verify.sh` run takes one of N machine-wide slots before it lints, tests and
  builds: N = `GYMCOACH_HEAVY_SLOTS`, default max(1, cores / 4). A slot is a
  `flock` on `${TMPDIR:-/tmp}/gymcoach-heavy/slot-<i>`, so the kernel releases it
  when the run dies; there is no stale-lock cleanup to get wrong. A run that finds
  every slot taken waits (up to `GYMCOACH_HEAVY_WAIT` seconds, default 3600) and
  prints each holder's pid, start time and label. Lock order: heavy slot first,
  then the `--full` test-infra lock, and long-lived children get `8>&- 9>&-`, so
  the two locks cannot deadlock and a zombie next-server (L12) holds neither.
  `GYMCOACH_HEAVY_SLOTS=off` skips it for one run. Every child of `verify.sh`, default
  tier included, gets `8>&-`, so an orphaned worker cannot keep a slot. Only
  `verify.sh` takes a slot: `scripts/container-gate.sh`, `container-run.sh` and
  `container-integration.sh` runs (inside Docker) take none. Self-test:
  `scripts/heavy-slot.test.sh` (run by the default gate).
- **Subagent dispatch limit** (`hooks/dispatch-limit.cjs`, wired in
  `.claude/settings.json` on `PreToolUse` for the Agent tool, `SubagentStart`,
  `SubagentStop` and `SessionEnd`). A session may have at most
  `GYMCOACH_MAX_SUBAGENTS` (default 3) subagents running or starting; the next
  Agent call is refused with a reason that tells the model to wait for a
  completion notification. Running means between `SubagentStart` and
  `SubagentStop` (subagents run in the background by default, so the Agent call
  itself returns at once); an accepted call leaves a two-minute reservation so
  several Agent calls in one turn cannot overshoot. With
  `GYMCOACH_SESSION_TOKEN_BUDGET` set, a new subagent is also refused once the
  session's finished subagents spent more tokens than the budget at full or write
  rates (input, output, cache writes, from the run-time ledger; cache reads not
  counted). It is a token budget, not a cost budget: cache reads, often the
  largest share of an agent's tokens, are left out, and cache writes count once.
  With the ledger off (`GYMCOACH_USAGE_LEDGER=off`) the budget cannot be measured:
  the hook says so once on stderr and does not enforce it. The ledger read is cached
  by the ledger's size and mtime. Subagents already running finish: the in-flight
  overrun is bounded by the concurrency limit. Only the Agent tool is ever refused;
  the hook fails open on any error, and says so (see "When the check cannot run" below).
  State lives in
  `${XDG_STATE_HOME:-~/.local/state}/gymcoach-runs/agents/<session key>/`.
  `SubagentStop` does not always fire: a background subagent stopped with
  TaskStop produced none on Claude Code 2.1.296 (probe in a throwaway repo), and
  a crash can skip it. So a running entry counts only while its subagent looks
  alive: its transcript (`<session transcript dir>/<session id>/subagents/agent-<id>.jsonl`)
  was written within `GYMCOACH_SUBAGENT_IDLE_MINUTES` (default 60: real subagent
  transcripts here stay silent for up to 46 minutes during one long tool call, such as
  a wait on a heavy-work slot or the `--full` lock); an entry whose transcript cannot
  be derived counts for `GYMCOACH_SUBAGENT_STALE_HOURS` (default 2). A subagent running
  one silent command longer than the idle window stops counting early, so the limit can
  be loose, never stuck. The long default has a cost: a subagent that crashed or was
  stopped without a `SubagentStop` keeps its place until its transcript has been silent
  for 60 minutes, so the session can run one subagent fewer for up to an hour (lower
  `GYMCOACH_SUBAGENT_IDLE_MINUTES` for that session, or wait). `SubagentStop`
  removes its own entry without the lock, so a busy lock never leaves a finished
  subagent counted. The refusal names these recovery paths.
  `GYMCOACH_MAX_SUBAGENTS=off` disables the concurrency limit.
  **When the check cannot run** (issue #593: the hook's own test exited 0 instead of 2
  once at load ~30). Two rules, in this order. An error is never turned into a refusal: a
  refusal only comes from a count or a spend that was read, so a broken hook or a broken
  state directory cannot lock the operator out. And a check that was skipped or weakened
  is never silent. Before #593 three paths lifted the limit without a refusal: a state
  lock still held after the 3 s wait (the call went through uncounted, no reservation; a
  `SubagentStart` wrote no running entry, so that subagent was never counted), a state
  directory that could not be listed (counted as zero subagents, nothing printed), and an
  entry cut short (read as started in 1970, so expired). Now a busy lock is not an error:
  the hook waits 3 s (sleeping, not spinning), then does its work without the lock. It
  still counts, still refuses at the limit, still leaves its reservation or its running
  entry; every state file is written whole (temp file, then rename), so what is lost is
  only exactness between calls that race (N calls deciding at the same instant can
  overshoot by N-1, where the old path lifted the limit for all of them). A lock that
  can never be taken therefore blocks nobody. A directory that cannot be listed is an
  error again (the call goes through, visibly), and an unreadable entry is not counted,
  visibly. "Visibly" means three places: a `dispatch-limit: ...` line on stderr, the
  same text as a hook `systemMessage` on stdout when the call is let through (stderr of
  a passing hook only reaches the debug log), and one line per event in
  `<state root>/skipped.log` (time, event, reason code such as `lock-busy` or
  `skipped-EACCES`, session key; capped at 1 MB, no path and no text). What was tried
  for the original failure: the test's two calls replayed 360 times on 4 cores under
  100 busy loops (load average 36 to 93, slowest hook 1.3 s) never exited 0, and in
  that test nothing else holds the lock, so the lock deadline cannot be what fired
  there; the cause of that one run stays unknown. The test now asserts that its first
  call printed nothing and puts the hook's stderr in the failure message, so a repeat
  names its reason. Not covered: a hook that Claude Code kills at its own 10 s hook
  timeout says nothing, and the call goes through.

Checked live on Claude Code 2.1.296 in a throwaway repository (trivial "reply ok"
subagents on Haiku): with a limit of 3, four parallel Agent calls in one message
gave three accepted and the fourth refused with the hook's reason, and a fifth
call after the first three finished was accepted; with a budget of 1 token, the
first subagent ran and the second was refused ("finished subagents used 62
tokens"). Limits: the slots cover `verify.sh` only (a bare `npm run build` or
Playwright run outside it takes no slot); the dispatch limit is per session, not
machine-wide, so two orchestrating sessions get three subagents each; the token
budget sees only finished subagents and only what the ledger recorded, and is checked
against recorded spend, so it can lag by one agent (the usage line of the last finished
subagent may reach the ledger about 2 s after its `SubagentStop`: the 2 s cap plus one
150 ms poll and a read); turn,
retry and wall-time budgets are not enforced yet.

## Changelog fragments (milestone 4, lesson L47)

- `changelog/assemble.ts` - folds the fragments in `changelog.d/` (one file per change,
  `<issue-or-pr>-<slug>.md` with a `section` front matter; format in
  [`changelog.d/README.md`](../changelog.d/README.md)) into `CHANGELOG.md`:
  `npx tsx automation/changelog/assemble.ts`. Each entry goes at the top of its section
  under `## [Unreleased]`, newest number first; a missing section is created at its Keep a
  Changelog position; existing entries are kept as they are; the folded files are deleted.
  An entry already present in its section, as a whole entry (a one-line fragment does not
  match the first line of a longer entry), is skipped and named in the output, so a rerun
  after a partial fold adds no duplicate; CRLF line endings are kept.
  `--check` only validates the fragments (name, known section, one non-empty entry without
  a bullet or blank lines, no em or en dash) and runs in the green gate's script
  self-tests step. Exit codes: 0 done, 1 an invalid fragment, 2 usage error. `--dir` and
  `--changelog` point it at other paths.
- Why: with a stale base refused (L39), every merge makes the next PRs merge `main`; when
  they all edit the same `## [Unreleased]` lines that merge conflicts, a hand-resolved
  conflict is not a pure base update, and every review record must be posted again. New
  files never conflict, so the merge stays one the gate can prove.

## Related: replayable evaluation tasks

The maintainer's evaluation harness (roadmap milestone 3) lives in
[`evals/maintainer/`](../evals/maintainer/README.md): versioned tasks replayed
from frozen snapshots of this repository, hidden graders, and a runner that
records pass, fail or infra-error per run.
