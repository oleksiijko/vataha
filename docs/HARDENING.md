# Hardening measurements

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
