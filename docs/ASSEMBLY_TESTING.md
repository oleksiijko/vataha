# Assembly core verification

The assembly suite uses real git in temporary repositories, temporary data
folders, fake sessions and the fake ACP engine. HTTP tests start the real core
on port 0. No real engine, remote, push or user CLI configuration is involved.
`src/test-setup.ts` excludes global/system git configuration. Tests use argv
arrays and Bun/Node scripts, including a check script controlled by a flag
file (`pass`, `fail`, `flaky`, `wait`). They exercise the same shell and process
helpers as the app. A fake engine is still required for predictable turn
completion, Stop and queued-prompt assertions.

Run the suite with `bun run check`. For the integration-specific tests:

```sh
bun test src/core/assembly src/core/sessions/session-manager.test.ts src/core/advisor/metrics.test.ts
```

The real-core browser scenario is `e2e/assembly.core.spec.ts`. Run it after
`bun run build` with `VATAHA_E2E_PORT=4841 bunx playwright test
--project=core-assembly`. The full suite uses the same base port and separate
cores per group; the assembly core uses 5741 and the fake GitHub uses 6341.
The port allocator skips Chromium's refused 5060 and 5061 ports. Every test
core uses the fake GitHub instead of the user's GitHub CLI, and Playwright
also excludes global/system git configuration.

The browser creates an assembly with two parts and a dependency through the
real UI. It checks that both land, the dependent's first commit starts at the
verified tip, and the source task stays unarchived. Pause queues new work;
Resume produces a real conflict. The fake ACP engine rereads a zod-validated
`git-script:` fixture each turn, merges and resolves that conflict, then the
UI approves the held dropped-line resolution. Exclude preserves already
landed code, Update from base checks the combined tree, and Finish locally
fast-forwards the original checkout. The check command reads and asserts the API, screen, retained API work and
base-update files. A deliberately broken base update must fail without moving
the verified tip before corrected content can land. This scenario intercepts no HTTP routes and scripts no production
behavior. It also reads the test database to assert zero room-wake records and zero
wake-origin turns, with real landing-origin turns as a positive control, and captures both themes
at desktop and narrow widths.

## Binding design coverage

The test names below are search terms in `src/core/assembly/service.test.ts`
unless another file is named. The original t1b–t12 review repositories were
read as seeds and were not modified.

| Design           | Behavior and evidence                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §1 Model         | `routes.test.ts`: source unchanged; local-base validation, including revision-expression refusals; card has no agent, detached folder, room membership, separate part workspaces; read-only agents refused at creation and after an agent edit; setup MCP lists parts.                                                                               |
| §2 Landing       | `a failed combined check` (t1b); serial queue and active-part skipping; counted failures/new-tip reset; dirty, drift, operation, markers and history guards; exact checked tree and CAS.                                                                                                                                                             |
| §3 Agent context | Fake ACP prompt test in `routes.test.ts` verifies part preamble, contract delivery, held dispatch, no extra wake and no repeated acknowledged contract edit. `text.test.ts` checks fence/hidden-character attacks in check output, filenames and titles.                                                                                             |
| §4 Check outputs | `untracked check outputs`; `remembered check outputs cannot be committed`; `copied files do not block`. Both untracked exemptions and committed-artifact refusals are covered.                                                                                                                                                                       |
| §5 Lazy sync     | `pause stops lazy sync`; submodule consumer sync; dirty workspace unchanged; pending contract/overlap notices survive an unsent prompt and service restart.                                                                                                                                                                                          |
| §6 Overlap       | `the Advisor pairs assembly parts` (t6) checks both pairing and Changes' actual merge base. `unrelated recent worktrees` checks filtering before the worktree cap. Warning deduplication and zero room wakes are asserted.                                                                                                                           |
| §7 Lifecycle     | Dependent cut from the verified tip; removed dependency blocked/start-anyway; exclusion retains landed code; pause; current-git Done guard; delete/archive during a check or setup waits; full-family safeguard.                                                                                                                                     |
| §8 Base/finish   | Base check once and no starts on red; explicit checks-mode change; copy/setup before creation check; failed base update keeps coworker work (t2); manifest setup; local finish refuses dirty/wrong-branch/unisolated-writer/outdated-base states, then performs ff-only; PR delegation returns Task metadata and surfaces the git service’s refusal. |
| §9 Data/API      | Shared cycle/schema tests, `view.test.ts`, route tests, migration backfill and monotonic landing revisions across equal-time/backdated corrections, derived task/dependency changes and part deletion. `lastLanding`, log pages and emitted frames carry the same fields.                                                                            |
| §10 UI contract  | All approved core route shapes and read models exist, including finish preview, folder path, typed recovery actions, required consent fields and stale-consent 409s. The merged Integration UI is covered by parsed-mock Playwright regressions, including stale-write reload and preserved drafts.                                                  |
| §11 Exclusions   | No coordinator, contract versions, graph canvas, batching, cross-repository integration or flow integration block was added.                                                                                                                                                                                                                         |
| §12 Regressions  | The detailed cases below run against real git; portable parsers and EBUSY handling are exercised locally. OS execution is reported separately.                                                                                                                                                                                                       |

## Required real-git regressions

| Scenario                                     | Test evidence                                                                                                                                                                                                                                   |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Re-land after a failed check retains work    | `a failed combined check leaves the branch and the part intact` (t1b)                                                                                                                                                                           |
| Failed base update preserves coworker commit | `a failed base update keeps the coworker's commit` (t2)                                                                                                                                                                                         |
| Ours resolution drops integration lines      | `a merge that drops the integration side` (t3); original line owner remains correct after a later part edits that file                                                                                                                          |
| Stop never lands                             | `Stop never queues`: an active fake turn commits work, then the task is stopped; the landing log remains empty                                                                                                                                  |
| Branch drift and markers refused             | The same test checks both separately, with no attempt spent and typed refusal reasons (t12)                                                                                                                                                     |
| Rewritten landed history held                | `rewriting a landed commit` (t7), plus reset to the base with no commits ahead                                                                                                                                                                  |
| Actual overlap diff base                     | Advisor and Changes assertions after an agent merge (t6)                                                                                                                                                                                        |
| Submodule bump checked out                   | Integration folder and the next-turn consumer both read the new submodule content (t8); fixture uses local linked checkouts and creates no remote                                                                                               |
| Outputs neither block nor get committed      | Cleanliness exception and candidate-tree refusal, including copied paths                                                                                                                                                                        |
| CAS refusal                                  | Move the integration ref while a controlled check waits; the external tip is not overwritten                                                                                                                                                    |
| Crash after every landing phase              | Queue, sync, check, candidate creation, CAS, database record, detached checkout and notification; dependent starts and exactly one room line                                                                                                    |
| Crash during base update                     | Queue, merge, check, candidate, CAS, record and detach; checked tree, base SHA and one room line                                                                                                                                                |
| Ownership-aware merge abort                  | Own and foreign part MERGE_HEAD markers; integration-folder marker; a foreign merge is untouched                                                                                                                                                |
| Full core restart                            | `routes.test.ts` closes/reopens the database and starts the real core after a persisted post-CAS checkpoint; the candidate is adopted and the dependent starts from it                                                                          |
| CRLF                                         | `git.test.ts` creates real CRLF conflicts, diff3 output and marker widths 7/11; both keep-both and dropped-line resolutions                                                                                                                     |
| Flaky check                                  | Controlled script fails once, then passes; exactly two invocations before advance                                                                                                                                                               |
| Family delete safeguard                      | Both part branches and the integration branch point to the same tip; deleting the family still refuses because no outside ref saves that work (t11)                                                                                             |
| Mechanical git configuration                 | Executable test hooks prove ordinary git invokes them, while mechanical merge/CAS/checkout do not; signing, rerere and merge.ff settings cannot override assembly behavior (t9)                                                                 |
| Pending prompt during landing                | Fake ACP session keeps the prompt item queued, then dispatches it after landing (t4); queued active parts are skipped and requeued after completion; archive/delete holds the queue until the session stops, while refused deletion releases it |

## Negative checks and limits

The independent review's conditional-filter and assume-unchanged proofs now
have failing-first real-git regressions in `service.test.ts`. All four initially
advanced unchecked bytes (part-only filter, repository-wide filter,
assume-unchanged and skip-worktree). Combined checks now run in an owned landing
folder, hashing every blob without filters before/after setup and after checks.
Tests also cover raw CRLF/binary bytes, tracked edits by a check, ignored
output removal, setup on every attempt, changed setup inputs and folder cleanup.
Every preparation removes ignored dependencies and reruns approved setup. Check outputs remain visible and cannot
enter a later committed candidate.

The independent modify/delete, binary and `-diff` resolution proofs failed
before the guard distinguished uninspectable output from a complete parse
with no drops. A textconv fixture also failed first; it verifies that neither
the diff nor ownership lookup executes the converter. The diff-indicator
control and existing real-git CRLF/diff3/custom-marker/keep-both tests remain.
Unsupported output and older Git now use the binding review sentence and
remain held until explicit approval.

The reverse-parent proof is covered with the integrated parent first or
second, at the verified tip or a descendant. Six cases failed first: reverse
order, descendants and unsupported parent arrangements. Octopus merges and
merges with zero or two parents descending from the tip remain held. Both
parent regions also retain real-git CRLF, diff3 and marker-size coverage.

`sessions/dispatch-recovery.test.ts` runs actual child-process crashes before
launch, while opening the frozen launch, after spawning the fake ACP engine, before the
engine send, after receipt, before acknowledgment and after acknowledgment. Three checkpoints lost the first held input before
the fix. Receipt logs from the fake engine now prove automatic unsent recovery
is offered once, acknowledged input is not replayed, and an ambiguous send is
held through repeated recovery and manager reopening. Resend explicitly repeats
every persisted text block, including preamble and context; Discard sends only
the next queued input. Both retain original
hidden input and never send the decision itself to the agent. Migration 081
adds the dispatch journal and backfills unique ids without releasing old queues;
fresh/stepwise migration and foreign-key tests cover it.

`assembly/landing-crash.test.ts` discovers the real successful part/base paths
and terminates a separate process after each observed durable store write,
outer transaction, merge, ref advance and folder detach. It reopens SQLite
through the real core, verifies committed contents and checked status, checks
one notification and dependency startup, then repeats recovery to prove no
second landing or notification. The sweep exposed and now covers a dependent
interrupted before its first turn. Separate real-git rename/rename and divergent
submodule resolutions are held without changing the verified tip. The observed
sweep also covers SQL directive loss (17 checkpoints), driver sync (14), driver
resolution (17), symlink representation (13), ignored output (20) and queued
base consent (6), alongside 32 part and 21 base checkpoints: 140 in total.
The negative paths must retain the protected verified tip after repeated recovery.
A base operation interrupted before its consent is validated may be refused
when recovery changes its revision; the sweep accepts that explicit refusal,
not an advance using newly invented consent.

Consent regressions reject missing revisions, stale dependency/exclusion/base
requests, wrong base tips, and an Exclude whose revision changes while it waits.
The stale route test compares the full database before/after refusal. Browser
tests preserve the original confirmation snapshot across live changes, then
capture new consent only after reopening, in both themes at 1440 and 390 px.
The real-core startup test dispatches two saved hidden inputs once with no
extra Continue prompt. A shutdown-before-send test retains prepared input.
The after-spawn process crash also verifies that the original preamble reaches
the resumed engine; an engine session id alone does not prove it was sent.

The requested universal exactly-once replay is not implementable with the
installed ACP v1 or exec drivers. SDK 2.14.0's `schema/v1/schema.unstable.json`
defines `PromptRequest` without an idempotency key and `PromptResponse` only
after completion. `engines/exec/exec-session.ts` passes input via argv/stdin
without a deduplication protocol. There is no atomic transaction shared by
SQLite and either engine. The after-send receipt proves work may have arrived
despite no local acknowledgment. The safe recovery policy retains uncertain
input for explicit Resend/Discard instead of claiming exactly-once delivery.

Regressions were observed before fixes for copied/committed artifacts,
shutdown/requeue, attempt reset and attention, reset history, notice durability,
line ownership, merge-only work, custom markers, local-branch validation,
startup recovery gating, crowded overlap scans, changed agent capability,
prompt fencing, landing revisions and queued dispatch during deletion. UI-handoff
regressions also failed first for stale assembly edits, both Finish ways,
approval of an older held landing with the same HEAD, and omitted-line counts.
The running-landing consent test proves all fields of a stale edit stay unchanged
after waiting, and both Finish ways recheck the reviewed tip. Approval holds
queued prompts while reading git and refuses a changed HEAD. A failing-first
frame test catches a revision captured before the card status changed. Unsafe
variants without the post-wait tip check, the post-read HEAD check or derived
revision trigger were also caught, then restored. Deliberately naive temporary
variants also failed the corresponding tests when check/guard/CAS/recovery/ownership
logic, submodule checkout, output exemptions, overlap grouping/base, dependency
base selection, prompt holding, active-part skipping, Stop exclusion, flaky
retry or the family safeguard was removed. Those variants were restored and
are not part of the implementation.

Recovery tests reconstruct persistent git/SQLite checkpoints, including a real
database close/reopen. They do not simulate power loss inside SQLite or kill a
real engine. The older-Git fallback is tested by disabling the capability
probe while retaining real git merges; an actual pre-2.36 binary was not run.
EBUSY is injected into the retry boundary; a real Windows file-lock scenario
was not run. CRLF fixtures run on macOS and are included in the normal suite
for Windows CI, but Windows and Linux were not executed in this workspace.

The independent engine-based review was not run because this task prohibits
real engines. Local adversarial, code-simplifier, code-humanizer and
ponytail-review passes covered the changed code and its callers. The real-core
browser workflow failed first with an unlanded part and waiting dependent,
then passed with the scripted fake engine. It also exposed an assembly-card
revision changed by the git service without a corresponding assembly frame;
the core regression now covers that event path. Finish preview keeps its
revision when no commits changed and publishes newly discovered commits.
The browser test also catches long branch descriptions overflowing their
label at a narrow width.

The full browser suite caught the before-turn queue dropping a handoff's
display text. `session-manager.test.ts` verifies that displayed and hidden
prompts keep their original input across a restart while gated; the existing
real-core takeover tests verify the chat still shows only the user's words.
Real engines and remote PR creation remain unverified.

## Design clarifications

First-parent equality cannot prove that a post-crash branch advance was
checked. `recovery refuses an unrelated commit` constructs an external commit
whose first parent is the saved tip and proves it must not be adopted. Recovery
therefore also requires the persisted candidate SHA and check result.

The initial red-base and no-check paths qualify the phrase “verified tip”:
their check states are explicitly `failed`/`none`. They are never reported as a
passed check. A failure on a moved verified tip resets attempts to zero and is
not counted, following the engine brief's explicit rule. Pending context is
acknowledged on completed turns, allowing repeats after interruption rather
than losing an undelivered notice. Ambiguous duplicate lines are held without
guessing a landing owner.

A reset all the way to the base records a closed `rewritten_history` refusal
for the UI's Re-land action. It preserves the previous landed log entry and
never exposes an empty queued/running landing or spends an attempt.

## Schema integration

The unreleased UI migration 076 duplicates the core’s review columns. The
merged sequence keeps 075 (schema), 076 (recovery state) and 077 (review metadata
and revision triggers). `db.test.ts` migrates an empty database one file at a
time and compares its full schema with a fresh database, checks each column
exists once, and runs SQLite integrity and foreign-key checks. `view.test.ts`
retains the populated migration/backfill and revision regression cases.

Migration 078 separately adds `session_prompts`, retaining engine input even
when it has no chat item or different display text. Its backfill regression
verifies that existing queued messages retain their order and origin, while
sent history stays sent. Removing that backfill made the test fail before
the migration was restored. It is included in the fresh/stepwise schema and
integrity checks above.

## Correctness re-review regressions

The SQL directive proof failed first with an inspected resolution and no drops.
The reader now counts both sides of each hunk. Automatic and mixed manual
`merge=ours` proofs also failed first; neither sync nor remerge inspection may
execute the driver or advance the verified tip. Explicit user review remains
necessary for these paths.

The symlink/includeIf, executable-mode, ignored JavaScript and nested-repository
proofs failed first in `landing-workspace.test.ts`. Candidate verification now
checks filesystem types as well as blobs. All untracked output is removed before
each attempt, including ignored files and nested repositories; approved setup
runs again, without a dependency cache.

The ten-item correctness re-review adds failing-first proofs for hunk header
lookalikes, driver sync/resolution, filesystem types, ignored output, shutdown
with uncertain delivery, exact replay blocks, stale part-action consent, queued
base consent, frozen Finish and delivery-only choices. Custom driver names are
held; Git's built-in merge values are accepted. The replay gate regression
ensures new contract/overlap context remains pending. Migration 083 preserves
ordinary questions while marking dispatch-owned questions. Browser regressions
cover Finish, Adopt and delivery reviews in both themes at 1440 and 390 px.

## Main merge regressions

History restore covers an archived assembly family with both a retained and a
missing integration folder. The integration folder remains detached at the verified
tip, parts retain unsaved files, and changed HEAD, missing branch and another part's
Git pointer all refuse without restoring the family. The existing ownership helper
serves ordinary and integration worktrees; migration numbers stay unchanged.

The Crew merge retains private launch extras, requested/effective settings and
revision-bound next-run approval alongside dispatch recovery. The launch crash
checkpoint now interrupts opening the frozen launch, after queued input exists;
extras are captured earlier, at session creation. A failing-first session regression
keeps the first gated message before its accepted-handover notice, matching the
real-core browser assertion. Later queued messages still move after the prior turn.
All migration numbers and contents remain unchanged.

## Windows assembly regressions

The merge guard already used `check-attr --all -z`, but treated every explicit
`merge` attribute as a custom driver. Built-in `text`, `binary`, `union`, `set`,
`unset` and `unspecified` values now pass. A real-git test covers CRLF attribute
rules, nested paths with spaces, historical attributes and effective info rules
like those supplied by Git for Windows. Custom drivers remain held.

Candidate verification honors `core.fileMode=false`: the index mode must match
the candidate tree, while raw bytes and filesystem types are still verified.
Portable tests accept an indexed executable on a non-executable filesystem and
reject staged mode changes in both directions. A separate POSIX check retains
coverage of an unstaged chmod when file modes are enabled.

The logged `git diff` usage tail came from the passing Advisor test that supplies
a non-repository folder. `changedNames` puts its options before the revision and
`--`; no rejected Windows option or assembly failure was found at that call.

The five 5-second timeouts reached later landings, check retries, setup or local
finish, without merge-driver failures. Windows single-landing tests in the log
take roughly 2–3 seconds, and the existing multi-retry test takes 14 seconds.
The real-git assembly test files now share `testing.ts:assemblyTestTimeout`:
30 seconds on Windows, retaining the existing defaults on macOS/Linux (including
15 seconds for the counted-failures scenario). Per-test Windows numbers are removed.
Landing preparation uses one batched index read to skip Git's shell-based submodule
traversal when there are no gitlinks. A gitlink with missing `.gitmodules` still refuses;
submodule cleanup remains covered by a stale-output assertion in t8. Setup and raw
verification still run on every attempt.

Windows crash sweeps discover the full path, then test its first, last and every
fourth persisted checkpoint. macOS/Linux still test every checkpoint. Test names
and logs identify sampled coverage and report recovered/total checkpoints.
Windows execution awaits CI; simulated Windows reference paths and the ordinary
assembly path are exercised locally.

## Live git and consent

Migration 116 keeps card and part git display writes out of both task and
assembly consent revisions. Service tests cover repeated count changes, their
separate live channel, pull request polling, unchanged consent, and 409 after
a real assembly edit.
The real prompt-queue route test captures consent before releasing a delayed
background card refresh and successfully lands with that original consent.
No pre-consent refresh is required. Finish preview reads newly committed work
and refuses unfinished parts without writing assembly state. The browser
revision-ordering test waits for the initial landing row before injecting live
corrections, so it also works when WebKit loads that query later.
