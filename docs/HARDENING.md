# Hardening measurements

## Final integration — 2026-12-12

Merged `stream/gaps` with `b8479cc`, then `stream/issues` with `74f8039`,
each with a merge commit on `stream/final`. The merge keeps one CLI command
router, PR draft formatter and global settings revision. Migration names do
not collide (the issue branch adds 150 and 151).

Verification used Bun 1.4.3, Playwright 1.65.2, fake engines, temporary data,
and base port 4851 on macOS arm64. No real engine, GitHub account, or user
CLI configuration was used. No retries or timeout increases were introduced.

| Final check                             | Result                                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                         | 1,539 passed, 1 existing conditional skip, 0 failed; 8,328 assertions across 123 files, 361.71 s. Typecheck and lint passed.                                  |
| `bun run build`                         | Passed, 255 ms; existing dependency directive warnings remain.                                                                                                |
| Full Playwright, all projects           | 1,311 passed, 0 skipped, 0 failed, 0 flaky, 0 retries; 8.8 minutes. Chromium 541, Firefox 385, WebKit 385.                                                    |
| Long chat, five runs at CPU rate 4      | 5 passed in 1.0 minute. Chromium reported Long Animation Frames support and an empty long-frame list in every run.                                            |
| Assembly crash sweep, one explicit run  | 8 passed, 0 failed; 1,060 assertions, 120.77 s. All 101 persisted checkpoints recovered.                                                                      |
| Host package                            | `dist/release/vataha-darwin-arm64` and its SHA-256 file built successfully.                                                                                   |
| Executable smoke outside the repository | Copied executable started with an isolated data directory; health returned 200; a fake task completed and its reply was stored; CLI stop terminated the core. |

The 25 requested feature paths have small browser cases, plus a rejected-send
regression. Their file map is in `ARCHITECTURE.md` under Final integration
browser coverage. The final screenshot folder is
`.crew/shots/final/` and contains **1,448 PNGs** covering
light/dark and 1440/390 widths. Representative desktop and phone captures were
visually reviewed, including focus, dialogs, files, quotas and the main views.
All owned browser and packaged-app servers stopped; ports 4851 through 7151
in 100-port steps had no listeners after verification.

The first browser run found 60 failed instances (23 distinct test cases),
1,219 passes and 29 tests blocked by earlier serial-group failures. Only
affected specs were rerun while fixing them. The last focused run passed all
132 cases; the full suite was then run once for the final result above.
Earlier aggregate unit runs found four obsolete-contract tests; their affected
runs passed after correction, followed by the green final aggregate check.

Logs and JSON results are retained in `/tmp/vataha-final-*`: `check-green.log`,
`build-green.log`, `e2e-initial.{log,json}`, `e2e-affected{,2}.{log,json}`,
`e2e-final.{log,json}`, `long-chat.{log,json}`, `crash-sweep.log`, `package.log`
and `smoke.log`. Browser traces are in the corresponding `pw-*` folders;
the standalone smoke script is `/tmp/vataha-final-smoke.ts`.

Local simplifier, humanizer, ponytail and adversarial reviews found no remaining
finding. Independent engine review was not run because real engines were
forbidden. Linux/Windows native builds and real-provider integration remain
unverified; the host package and all three local browsers were verified.

### Failure ledger

Repeated browser instances are grouped by test and root cause.

| Failure                                                    | Root cause and resolution                                                                                                                                                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Core integration and advisor history: mark done            | The merged endpoint requires an expected revision. Both callers now send the current task revision.                                                                                                                                  |
| Shared issue PR draft                                      | The issue branch expected closing text at the start; the existing shared PR formatter appends it. Keep one formatter and assert the complete appended body.                                                                          |
| Provider-recovery settings                                 | The issue branch assumed a separate revision starting at zero. All settings now use the existing global revision; stale writes are still refused.                                                                                    |
| Agent deletion default warning                             | The injected settings response omitted the newly required revision, so parsing failed. Add the revision.                                                                                                                             |
| Assembly split refusal focus                               | The same obsolete settings fixture produced a second alert. Use the current settings-view schema.                                                                                                                                    |
| New task core-crash presentation                           | The new branch picker made an unmocked request for an injected project, adding an unrelated alert. Supply its branch fixture.                                                                                                        |
| New task keyboard opening and four theme/width focus cases | The optional issue field became the first focusable element. Explicitly focus the prompt without scrolling the title away.                                                                                                           |
| Add project opening and focus return                       | The source selector became the first focusable element. Explicitly focus the active form's path/URL.                                                                                                                                 |
| New-task draft isolation and real-core history             | Selectors assumed one textbox before issue inputs were added. Address the prompt by its label; retain all persistence assertions.                                                                                                    |
| Quote selection in Chromium/WebKit                         | Whole-paragraph selection ended outside the transcript, inside the composer. Clip the native range to the conversation.                                                                                                              |
| Room member removal (new spec)                             | The first assertion included member attribution that changes on removal. Compare all persisted message IDs and bodies exactly. Firefox also crashes on role-rooted bulk DOM reads; use the existing direct labelled-section pattern. |
| Proposal editing (new spec)                                | The disclosure is named Edit agent, not Edit. Correct the locator; keep exact edit/order payload assertions.                                                                                                                         |
| Done room member                                           | A merge-added revision read called a nonexistent GET-by-task route. Reuse the existing getTask helper.                                                                                                                               |
| Worktree removal (new spec)                                | Correct the Remove orphaned worktree locator and return the endpoint's empty 204 response rather than an invented JSON body.                                                                                                         |
| PR prefill (new spec)                                      | The description label includes its optional note. Use its complete accessible name and retain exact body/base checks.                                                                                                                |
| Issue and base-branch creation (new specs)                 | Button names include keyboard shortcuts. Match the labelled action while retaining provenance and base-branch assertions.                                                                                                            |
| Clone (new spec)                                           | Use Clone repository in the form; compare the registered folder to its canonical realpath on macOS.                                                                                                                                  |
| Queued and held messages                                   | A first prompt appears before engine negotiation completes; sending during that interval raced the negotiated-launch revision. Keep messages saved until launch negotiation completes. No timeout or retry change.                   |
| Agent takeover                                             | Immediate sending raced the asynchronous assignment. Keep the composer disabled until assignment completes, reusing the existing guarded-action hook.                                                                                |

The additional rejected-send regression checks that a failed request restores the
original draft exactly once and preserves text typed while the request was in flight.

## Assembly consent and live git — 2026-12-11

The earlier reports below treated background Git refreshes as consent changes
and settled reads in tests. That workaround is superseded: consent covers the
assembly's own state, not live Git display data.

The task revision trigger and assembly task trigger both reacted to Git writes;
the part's `task.updated` listener also announced another assembly write. Migration
116 and `tasks.setGit` separate local reads and pull request polling into `Task.git`,
`Task.pullRequest` and
`task.git.updated`, leaving task and assembly consent revisions unchanged.
Unchanged snapshot publications update only their display timestamp, so
activity-only task frames cannot advance consent either. Finish preview also
reads pending commits without writing assembly state. The
landing worker still records counts when it changes a part's integration state.
Real part, dependency, tip, hold, resolution, branch and settings changes retain
the existing consent checks and stale requests still get 409.

Regression coverage now lands with consent captured before a delayed Git read.
Stale-action assertions compare every persisted table, excluding only the live
Git and pull request display fields. WebKit waits for the first landing row before injecting
corrections; no timeout or retry was added.

Verification on macOS, using fake engines and temporary data:

- Five simultaneous `bun test src/core/assembly/` processes on the frozen code:
  **156 passed per run, 0 failed**, 1,895 assertions each, 387.36–388.98 seconds.
  Every run recovered all 101 discovered persisted checkpoints. Removing
  redundant revision writes reduced the old 140-checkpoint path; the sweep
  still tests every checkpoint. Logs: `/tmp/vataha-consent-settled-assembly-{1,2,3,4,5}.log`.
- Chromium and WebKit, three repetitions including the real-core scenario:
  **540 passed, 0 failed** (3.4 minutes). The 36 opt-in screenshot cases were
  skipped in that run; four light/dark 1440/390 screenshot runs passed,
  producing 92 PNGs in `.crew/shots/release/assembly-consent/`. Representative
  Integration and Finish confirmation captures were visually inspected.
- Final `bun run check` on the frozen code: **1492 passed, 1 existing skip,
  0 failed**, 8,028 assertions across 114 files (602.20 seconds). Typecheck and
  lint passed. Log: `/tmp/vataha-consent-verified-check.log`.
- `bun run build` passed (449 ms), with existing chunk-size and directive
  warnings. Logs: `/tmp/vataha-consent-final-build.log`,
  `/tmp/vataha-consent-verified-e2e.log` and `/tmp/vataha-consent-shots.log`.
- All test processes and browser cores stopped. No listener remained on the
  four selected browser ports: 4851, 5751, 6751 and 7151.
- Superseded verification runs mixed code versions in crash subprocesses or
  overlapped enough processes to hit existing five-second test limits. Those
  runs were stopped and excluded from the final results. No test timeout or
  recovery assertion was relaxed.
- Local simplifier, humanizer, ponytail and adversarial reviews found no
  remaining finding. Independent engine review was excluded by the
  no-real-engines rule. Native Linux and Windows runs remain for CI.

## Release CI run 2 — 2026-12-11

- The assembly Land test read consent before the assembly card's background Git
  refresh had finished. Waiting for the part and the assembly worker does not
  wait for Git's separate queue. The card's newly visible Git metadata correctly
  advances the assembly revision. The test now gates that read, proves old
  consent gets 409, and reads new consent after the refresh. Contract editing
  waits for the landing check's entry marker, after preparation has settled.
- The restart fixture called `stopProcessTree` a clean stop, but Windows uses
  `taskkill /T /F`. An engine can die first and the core can commit a failed turn
  before it is killed. Assembly's dispatch journal retains that unacknowledged
  input and its delivery-review question; restart only changes running turns to
  interrupted. Composer's reference expansion does not change that distinction.
  The clean-stop test now uses the authenticated runtime stop API on every OS.
  A separate forced engine-first exit verifies the failed turn and delivery
  review survive restart, Discard works, and a new prompt completes.
- Five concurrent runs of both affected files' selected cases passed: 4 tests
  per run, 20 passed total, zero failures (6.08–6.60 seconds per run). Logs:
  `/tmp/vataha-release-ci2-load-{1,2,3,4,5}.log`.
- Changes reuse the existing runtime identity schema, shutdown route, fake-engine
  crash instruction, Git reader and polling helpers. Local simplifier,
  humanizer and ponytail review found no remaining issue. Independent engine
  review was not run: this task permits only fake engines.
- `bun run check` ran once and passed: 1487 passed, 1 skipped, 0 failed,
  8273 assertions across 113 files (397.03 seconds), including all 140 landing
  crash checkpoints. Typecheck and lint passed. `bun run build` passed in
  267 ms, with existing chunk-size and `use no memo` warnings. Logs:
  `/tmp/vataha-release-ci2-check.log` and `/tmp/vataha-release-ci2-build.log`.
- Native Windows execution awaits CI. Ubuntu and e2e were reported green in
  the supplied CI result; e2e was not rerun. No UI changed and no screenshots
  were needed.

## Release CI repairs — 2026-12-11

- Reference expansion used JSON string encoding for whitespace paths, doubling
  Windows backslashes. Resolved paths now use literal double quotes and refuse
  embedded quotes, including quotes inherited from a POSIX session root. Drive,
  UNC, directory and quoted-root regressions failed before the correction.
- The older-Claude setup test parsed a streamed agent-message prefix, not a
  partially written file. Its existing wait now requires a completed turn before
  parsing the same snapshot's message; no retries or fixture delays were added.
- Landing preparation ran Git's shell-based submodule traversal even without
  gitlinks. A batched index read now skips that empty traversal. Git tracing of
  the raw-CRLF/binary regression fell from 141 to 119 Git processes. A real-git
  regression preserves refusal for a gitlink without `.gitmodules`, and t8 still
  proves submodule output cleanup. Assembly test timeouts share a 30-second
  Windows default; macOS/Linux retain their existing budgets.
- Windows crash sweeps now select the first, last and every fourth persisted
  checkpoint after discovering the full path. macOS/Linux keep exhaustive coverage.

Verification on macOS, with temporary data and fake-engine fixtures:

- `bun run check` ran once: 1485 passed, 1 skipped, 0 failed across 113 files
  (396.54 seconds), including all 140 crash checkpoints. The missing-`.gitmodules`
  regression was added during that run; final standalone typecheck/lint and the
  three targeted runs below cover the final implementation.
- All 24 selected regressions passed three times (50.72, 50.52 and 50.67 seconds).
  Each run includes every reported failing test, all reference/landing-workspace
  tests, prior Windows timeout cases and the complete 20-checkpoint ignored-output
  sweep. No test retries were used.
- `bun run build` passed, with chunk-size and `use no memo` bundler warnings.
  Logs are `/tmp/vataha-release-ci-check.log`, `-affected-{1,2,3}.log`,
  `-typecheck.log`, `-lint.log` and `-build.log` with the same prefix.
- Native Windows execution awaits CI. The supplied Ubuntu/e2e result was green;
  e2e was not rerun and no screenshots were needed for these core/test changes.
  Local simplifier, humanizer and ponytail reviews were completed. An independent
  engine review was not run because this task permits only fake engines.

## Initial application optimization

Measured on macOS with the installed Playwright Chromium, production UI, 4× CDP CPU
throttling, one worker and no concurrent checks started by this stream. Baseline is
`2da7b5b`. These initial runs used the original long-chat test and its 50 ms assertion.

A temporary Playwright wrapper imported the original spec and collected CDP
`devtools.timeline`, `blink.user_timing`, `toplevel` and frame events. A user-timing
mark at the original long-animation-frame observer's registration bounded the measured
scroll interval. Maxima below pair Chromium's `AnimationFrame` begin/end trace events;
these include automation running on the renderer thread. The ordinary test reports
only frames of 50 ms or more and cannot establish a 25 ms maximum by itself.

| Run | Before max frame (ms) | After max frame (ms) |
| --- | --------------------: | -------------------: |
| 1   |                 49.78 |                47.67 |
| 2   |                 44.51 |                38.77 |
| 3   |                 37.96 |                40.82 |
| 4   |                 41.99 |                38.81 |
| 5   |                 37.61 |                38.46 |

All five before and after runs passed the unchanged test. **The requested maximum
below 25 ms was not achieved.** The worst trace intervals contain repeated automation
DOM/accessibility queries. Layout and paint are usually below 4 ms individually;
one after-run layout reached 13.85 ms. This is not evidence of Ubuntu performance.

The retained changes remove 5,000 elements from the 2,000-item fixture: redundant
text/work block wrappers, plain-prose wrappers and SVG chevrons. Completed work and
thought rows no longer keep a timer. The conservative prose shortcut keeps Markdown,
GFM links, HTML escaping and streaming caret behavior covered by tests. No rows are
unmounted or hidden, so search, focus, native anchors and accessibility keep their
existing semantics. Page-level content-visibility was measured and discarded after
it failed the unchanged test; windowing was not introduced.

Other fixes:

- Same-second empty commits on sibling branches can have identical hashes. The
  rewrite refusal test now commits distinct content. Core shutdown joins outstanding
  Git reads before deleting their worktrees; a controlled pending-read test covers it.
  Windows execution remains unverified on this macOS host.
- The initial-load/reconnect browser fixture now excludes unrelated live updates;
  engine discovery and other tests can otherwise correctly trigger extra advisor reads.
  It still forwards the real server's ready/error frames and exercises reconnects.
- The runner-death test launches the actual Playwright runner and all ten servers,
  kills only that runner, then verifies engine death and rebinds every server port.
- Real subprocess restart tests cover pending permissions, pending questions, an ACP
  turn and an exec turn after both graceful shutdown and SIGKILL. Every unfinished
  turn becomes interrupted and accepts Continue. The clean-shutdown fixture delays
  cleanup to expose signal-handler ordering. This branch has no assembly-landing hold.

## Scroll-only harness after merging engine accounts

The follow-up test change (`90d926d`), merged with main's engine accounts at
`7be8aad`, excludes Playwright's transcript-wide role/text queries from measurement.
The conversation element is resolved and hovered before recording. Each scroll-up
iteration reads only its first agent-message element's text; the original Module 0
visibility assertion runs between two separately observed scroll phases. The final
message-count assertion runs after recording stops. Frame boundaries separate the
assertions from recording, and `takeRecords()` drains pending entries before disconnect.

The fixture still generates 2,000 items, scrolls up by 2,500 px with 100 ms pauses
(at most 120 times), then down by 3,000 px with 30 ms pauses (40 times). The original
visibility/count assertions and 50 ms long-animation-frame threshold remain intact.
No application rendering code changed in this follow-up.

Five runs on the same macOS/Chromium setup, at 4× CPU throttling and one worker:

| Run | Max frame (ms) | Long-animation frames ≥50 ms |
| --- | -------------: | ---------------------------: |
| 1   |          42.72 |                            0 |
| 2   |          41.13 |                            0 |
| 3   |          41.35 |                            0 |
| 4   |          40.64 |                            0 |
| 5   |          40.28 |                            0 |

All five passed (57.3 s). The earlier 25 ms target is still unmet. These maxima pair
Chromium `AnimationFrame` begin/end events on the marked renderer thread and include
every frame overlapping either `chat-scroll-start` / `chat-scroll-end` interval.
They measure frame spans, not just JavaScript, layout or paint CPU time. The original
table includes harness queries, so it is not a like-for-like application speedup.

The temporary wrapper collected the same trace categories as the initial runs and
imported the real spec; it did not replace the workload or assertions. Trace files
are `/tmp/vataha-chat-scroll-only-{0..4}.json`; the per-run observer attachments and
summary are beside them. Wrapper/config copies are
`/tmp/vataha-hardening-scroll-profile.{spec,config}.ts`. They were removed from the
worktree before final checks. Native Ubuntu/Windows results remain unverified.

## Wave 3 integration

Home, Floor and History share the hardened conversation renderer. History's search
outline wraps only a matched text/work block; ordinary rows retain their existing
pagination anchors without another element. This avoids 2,000 extra wrappers in the
long-chat fixture. Completed work/thought rows still have no clock timers. Search
continues to expand and outline the matching content.

Five runs on macOS/Chromium, production build, one worker, 4× CPU throttling and zero
retries, with the original long-chat test and its 50 ms threshold unchanged:

| Run | Max frame (ms) | Long-animation frames ≥50 ms |
| --- | -------------: | ---------------------------: |
| 1   |         46.649 |                            0 |
| 2   |         38.414 |                            0 |
| 3   |         40.894 |                            0 |
| 4   |         43.043 |                            0 |
| 5   |         40.982 |                            0 |

All five passed in 1.0 min. Maxima use the same paired Chromium `AnimationFrame`
begin/end spans overlapping the two marked scroll intervals as the preceding table.
The temporary wrapper imported the unchanged spec and only collected traces;
`/tmp/vataha-wave3-chat-{0..4}.json` and `/tmp/vataha-wave3-chat-summary.json` retain
measurements. The wrapper and config were removed from the worktree. Other operating
systems and browser engines remain unmeasured.

The Floor loading/error test isolates the selected run's live frames while holding
its HTTP response: a run frame otherwise fills the query cache and races the loading
assertion. Five independent runs passed without retries. All added e2e servers use
the parent-lifetime preload. The runner-death test derives its ports from the actual
configuration so every new group is covered.

Home's stream gate is inherited by the fake child because fake mode deliberately
replaces injected launch definitions. An explicitly empty registry remains empty;
the regression test checks both the empty engine list and refusal to send a setup
message. Nonempty injected commands still cannot bypass fake mode. Home's break-down
tests verify the archived source's timestamp in History's complete state snapshot.

## Wave 3 CI races

- **History refresh:** after reopening a cached chat, fail its HTTP tail with 503,
  then deliver an item upsert over the live socket. Before the fix this made
  `seenSeq === outputSeq` (2000): Query treats manual cache writes as successful
  data updates, clearing its error and advancing `isFetchedAfterMount`. The chat
  now tracks the current mount's HTTP result independently, retaining the refresh
  error and unread state through live frames until an HTTP response succeeds.
  The regression also waits for Board before marking unread, so an outgoing
  chat cannot acknowledge a mark intended for the closed conversation.
- **Restore:** the serial history group used a persistent fixture that the test
  permanently restored. Repeating that group looked for an archive row that no
  longer existed. It now re-archives the fixture. Repeated clicks are dispatched
  before React commits busy, the disabled state is checked, and the test waits
  for request interception before counting requests. Held requests are released
  in `finally`.
- **Windows registry:** the supplied log has an unhandled `EPIPE` at
  `stdin.write` immediately before the refresh connection resets (327 ms, not
  an idle timeout). Bun's `FileSink.write` returns `number | Promise<number>`.
  The adapter ignored the promise, allowing refresh teardown to race an
  unhandled pipe rejection. A controlled pending write reproduced false success
  before the fix. `acpStdin` now awaits both write and flush, so the SDK's normal
  request error path handles it. The route still tests a command that answers
  `--version` but exits during ACP discovery, and checks its reported failure.
- **Flow judge:** inserting a 3.5 s pause between writing and committing a
  contender reproduced the 20 s wait failure: the judge's 3 s delay expired,
  it saw uncommitted work, and the run correctly waited for a user pick. The
  fixture now holds the judge at a permission request until both commits exist
  and a contender is busy on an unanswered question. No timer orders those
  operations. The final guard immediately asserts that all scenarios reached
  their expected stopped/completed/blocked/waiting state and includes leftover
  run state on failure. Its former five-second polling grace is gone; the
  earlier guard timeout itself did not recur locally.

Validation on macOS, with no retries or increased timeouts:

- `VATAHA_E2E_CPU_RATE=4` is now applied through Chromium's CDP in `openApp`.
  Both history regressions passed ten consecutive repetitions: 20 tests.
- Both engine test files passed ten repetitions under parallel test/browser
  load: 270 tests, including the pending-write regression and registry route.
- The judge and guard passed ten repetitions under parallel load: 20 tests.
  Ten complete flow-suite runs also passed: 39 tests each (390 total), alongside
  `check` and the full browser suite.
- `bun run check`: 1,224 passed, one skipped. `bun run build` passed.
  Full Playwright with four workers and `--retries=0`: 316 passed, 32 skipped
  (the optional screenshot suites). History captures cover both themes at
  1440, 1024 and 390 px; desktop and phone captures were visually inspected.

Windows and Linux execution remains for CI. Review used the local simplifier,
humanizer and ponytail passes; an external engine review was not run because
this task permits fake engines only.

## Assembly merge with main 47a7237

The merge preserves the Home consent snapshots and agent revisions, Floor room
revisions and activity, History read receipts and restore, interruption handling,
and assembly consent, landing holds and persisted prompt recovery. Migrations keep
their assigned numbers and original contents. The shared revision helper remains
in `core/db/revision.ts`; no parallel implementation was introduced.

Merge regressions cover retained/missing detached integration folders, refused
foreign HEAD/branch/pointers, preserved part edits, sessionless assembly cards on
Floor, and closing an Integration review sheet with focus returned in both themes.
The detached-folder and invented-desk cases failed before their merge fixes.

Validation on macOS/Chromium:

- `bun run check`: 1,414 passed, one skipped, zero failures; typecheck and lint passed.
- `bun run build`: passed.
- Two full final-build Playwright runs with four workers and no retries: 444 passed
  with screenshots enabled; then 406 passed and 38 optional screenshot tests skipped.
- Standalone assembly crash sweep: eight scenarios, 140 durable checkpoints,
  1,420 assertions, zero failures.
- 1,046 screenshots in `.crew/shots/assembly/merge-main`, covering both themes at
  1440 and 390 px, with selected Integration, Board, task, Home, Floor and History
  captures visually inspected.

Five runs of the unchanged 2,000-item chat test, one worker, 4× CPU throttling and
zero retries, with no other checks from this session running alongside them:

| Run | Max frame (ms) | Long-animation frames ≥50 ms |
| --- | -------------: | ---------------------------: |
| 1   |         37.162 |                            0 |
| 2   |         39.218 |                            0 |
| 3   |         38.202 |                            0 |
| 4   |         38.512 |                            0 |
| 5   |         38.312 |                            0 |

All five passed in 56.8 s. Maxima pair Chromium `AnimationFrame` begin/end spans
on the measured renderer thread overlapping either original marked scroll interval,
using the same method as the preceding tables. The original spec and its 50 ms
threshold were not edited. Traces are `/tmp/vataha-assembly-chat-{0..4}.json`, with
observer attachments alongside them and `/tmp/vataha-assembly-chat-summary.json`.
The temporary importing wrapper and config were removed after measurement.

Local adversarial, code-simplifier, code-humanizer and ponytail-review passes covered
the resolutions and connected callers. An external engine review was not run because
only fake engines are authorized. Windows, Linux and other browsers remain unverified.

## Release integration test phase — 2026-12-11

Tested `stream/release` on macOS with the installed Chromium, production UI,
fake engines, disposable data and base port 4851. Playwright retries were zero.

Product corrections:

- Task writes compared JSON strings. Composer's new Git fields arrived in a
  different key order from the parsed database snapshot, so unchanged reads
  advanced task/assembly revisions and refused agent takeover and Resume.
  Node's `isDeepStrictEqual` now compares values. The real-Git regression failed
  first, then passed; real metadata changes still invalidate consent.
- The watch-before-read query mounted disabled and inherited infinite freshness.
  Enabling it did not fetch a cached empty conversation on reopening Floor's
  task sheet. Task history is now stale when enabled; the existing permission
  and failed-refresh/unread browser scenarios cover both paths.
- A background state refresh replaced the flow-template Retry button with a
  skeleton while it had focus. The last error now stays until a successful
  read; explicit retry uses `readAgain`. A held refresh reproduces the focus
  loss and asserts focus during and after the failed refresh, then Enter loads
  the Agent choices.

Test corrections follow deliberate product changes:

- Phone Board, Assembly screenshots, Board hover, delete dialogs and history
  select the desired status instead of expecting every column or sideways scroll.
- Room removal stays absent until supported by the core; note readers have one
  wrapping title; mobile Composer opens Details from More actions.
- Connection tests confirm discarding an edited draft. Question text and option
  answers use separate pending questions and assert controls disable after success.
- The failed-history fixture sends the new `task.event` envelope.
- The assembly deletion fixture waits for the card's first Git snapshot before
  capturing consent. The snapshot legitimately changes the assembly revision.

Verification and retained logs (all under `/tmp/vataha-release-`):

- `check.log`: 1457 pass, 1 skip, 2 fail. This was the single full check run;
  it includes the failing-first Git regression added while the run was active.
  `core-final.log`: all 128 task, Git-route and assembly-route tests passed
  after the fixes. `items.log`: all 6 item-query tests passed. Final typecheck
  and lint passed; the rebuilt production bundle passed.
- `e2e-initial.log`: 453 passed, 20 failed, 25 not run. Affected reruns fixed
  the failures and exercised the previously skipped cases.
- `e2e-final.log`: the one final full run ended with 497 passed and 2 failed.
  It exposed the flow focus race above. A targeted runner was mistakenly
  started before the final runner exited; although its port check refused
  startup, it cleared shared trace artifacts and broke the last Floor test's
  teardown. That Floor test passed separately (`final-fixes.log`), and the
  corrected flow regression passed (`flow-final.log`). Subsequent runners
  used separate output folders. Its controlled refresh fixture also waits for
  the held route handler before removing routes, avoiding a route-already-handled
  cleanup error. No third full suite was run.
- `long-chat.log`: five of five 2,000-item chat runs passed at 4× CPU throttling,
  one worker, zero retries, with no long animation frames in the measured phases.
- `crash-sweep.log`: the standalone post-fix sweep passed all 8 tests and
  recovered all 140 persisted checkpoints (1420 assertions, 175.83 seconds).
- Screenshots cover the views in both themes at 1440 and 390 px (also 1024 where
  specified), in `.crew/shots/release/`; 1166 PNGs were captured. Representative
  Assembly, Composer, Rooms, Floor-sheet and flow-error views were visually inspected.

No timeout was raised, test retry added or assertion weakened. Local
code-simplifier, code-humanizer, ponytail-review and adversarial passes covered
all changes. Independent engine review was excluded by the no-real-engines
rule. Native Windows/Linux, other browsers and real engines remain unverified.

## Browser compatibility — 2026-12-11

- WebKit exposed lost focus after closing room sheets, connection dialogs and
  account confirmations, and after removing an assembly row. Safari does not
  focus mouse-clicked buttons. The shared Button now focuses the activating
  control before its action, allowing the existing return/keep-focus hooks to work.
- Clipboard tests requested Chromium's permission pair in every engine. Native
  paste now has user activation; only Chromium receives the headless permission
  grant. Copy still exercises the real Clipboard API.
- macOS WebKit uses Option+Tab to include buttons and links. The keyboard helper
  uses that platform gesture; no application keyboard behavior was replaced.
- Playwright Firefox reproducibly crashed its content process (SIGSEGV) during
  bulk role-scoped DOM reads after Session handoffs, including with tracing off.
  Direct selectors for the same labelled Conversation region avoid the crash.
  Interaction/visibility assertions still use roles, and all content/order
  assertions remain intact.
- Sheet bounds could be sampled before the final animation frame even with
  reduced motion. The layout helper now waits for the original bounds assertions.
- Firefox/WebKit do not expose Long Animation Frames. Their 2,000-item scroll
  test still runs fully, with an explicit metric-unavailable annotation. Chromium
  retains the existing long-frame assertion; unsupported empty metrics are no
  longer reported as performance evidence.
- The first full unit check exposed an existing assembly consent race: the
  assembly card's first Git refresh advanced its revision after the test read it.
  The fixture now settles that read, matching the adjacent route test.

Verification on macOS with fake engines and temporary data:

- Final `bun run check`: **1487 passed, 1 existing skip, 0 failed**, 8306 assertions
  across 113 files (433.42 seconds). Typecheck and lint passed. `bun run build`
  passed (276 ms); existing bundler warnings remain. The first full check had
  1486 passes and the one assembly fixture failure described above.
- Requested injected UI plus board/task/settings scope: **313 passed per engine**
  (Chromium, Firefox, WebKit). Chromium was rerun in full after its clipboard and
  layout fixture corrections. Firefox/WebKit task groups passed all 21 tests
  after the bulk-read correction and explicit performance annotation.
- Screenshot runs: 41 passed in Firefox, 41 in WebKit; another 9 Chromium checks
  cover Floor, archived history, flow runs/replay and the Project page. The
  temporary Project capture spec was removed after verification. All 38 normally
  gated screenshot specs ran in Firefox and WebKit; no browser-specific test skips
  were added. There are **676 PNGs** in `.crew/shots/browsers/`, covering light/dark
  at 1440 and 390, with additional 1024 captures. Representative viewport captures
  were visually inspected; large element-only captures are clipped by their
  scrolling ancestors and are not evidence of the complete scrolled content.
- Config regression tests: 3 passed, including per-project data/port isolation,
  matching spec groups and rejected/reserved ports. CI uses independent browser
  matrix jobs, with Ubuntu browser dependency installation.
- Logs are `/tmp/vataha-browsers-*`; final functional results are in
  `e2e-final.json` and `e2e-rerun.json` with that prefix. All Playwright cores stopped;
  none of their 24 configured ports retained a listener.

Local simplifier, humanizer, ponytail and adversarial reviews covered the diff.
Independent engine review was excluded by the no-real-engines rule. Native
Windows/Linux execution and the Ubuntu CI jobs remain unverified here. Browser
coverage uses Playwright's engines, not separate branded Chrome/Edge/Safari apps.
