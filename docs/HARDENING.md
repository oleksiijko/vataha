# Hardening measurements

Measured on macOS with the installed Playwright Chromium, production UI, 4× CDP CPU
throttling, one worker and no concurrent checks started by this stream. Baseline is
`2da7b5b`. The original long-chat test and its 50 ms assertion are unchanged.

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
