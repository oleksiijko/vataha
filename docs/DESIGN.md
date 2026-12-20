# Vataha — design

The visual system and the specification of every screen. It turns the research
in `docs/research/` into decisions: `ui-patterns.md` (patterns from shipping
products, with sources), `user-pain-points.md` and `top-company-practices.md`
(what people need), plus an audit of an existing orchestrator's interface whose
lessons are written here as rules. When this file and the research disagree,
this file wins.

## 1. Principles

1. **Show what is needed to act, nothing else.** Every screen answers one
   question. Facts that do not change the next action (ids, paths, branch
   names, timestamps, token counts) live on hover or in the inspector.
2. **One primary action per screen, and it follows the state.** Start becomes
   Stop; when an agent is waiting, the composer's button becomes the answer.
3. **Explanations are opt-in.** No helper paragraphs. A `?` sits next to a
   section heading or a non-obvious setting; unfamiliar terms get a dotted
   underline with a tooltip; every icon-only control has a tooltip.
4. **Agent work reads as one line.** A burst of tool calls collapses to
   "Read 6 files · edited 2 · ran 3 commands"; thinking to "Thought for 12s".
   Details open on click.
5. **Colour is status.** Neutral surfaces, ink for emphasis, four status
   colours. The brand colour appears only in the logo and to mark the user.
6. **Honest state.** A status is shown only when the core reported it. A quiet
   agent says how long it has been quiet rather than looking alive.
7. **Review is a destination.** When an agent stops, its changes are the first
   thing on screen.
8. **Two ways in.** Every empty screen offers doing it by hand and describing
   it in words.
9. **Keyboard first.** `⌘K` reaches everything; focus is always visible.
10. **Calm.** Borders instead of shadows, 120–200 ms motion, no bounce, nothing
    moves unless something happened.

## 2. Tokens

All colours are HSL CSS variables defined for `:root` (light) and `.dark`.
Components use the semantic names only — never a raw colour or a palette class.

| Token                | Light        | Dark        | Use                                              |
| -------------------- | ------------ | ----------- | ------------------------------------------------ |
| `background`         | 240 5% 96%   | 240 6% 6%   | window and sidebar                               |
| `surface`            | 0 0% 100%    | 240 5% 9%   | the inset content panel                          |
| `surface-2`          | 240 5% 97.5% | 240 5% 12%  | hover, user bubble, code                         |
| `raised`             | 0 0% 100%    | 240 5% 14%  | popovers, cards on the canvas                    |
| `border`             | 240 6% 90%   | 240 4% 17%  | every 1px line                                   |
| `foreground`         | 240 10% 10%  | 0 0% 95%    | text                                             |
| `accent`             | 240 5% 93%   | 240 5% 18%  | row hover and selected row, skeletons            |
| `muted-foreground`   | 240 4% 43%   | 240 5% 62%  | secondary text, icons                            |
| `primary`            | 240 10% 10%  | 0 0% 95%    | primary button fill, selection, unread dot (ink) |
| `primary-foreground` | 0 0% 100%    | 240 6% 6%   | text on `primary`                                |
| `ring`               | 211 90% 52%  | 211 90% 64% | focus ring only                                  |
| `success`            | 152 60% 38%  | 152 55% 50% | done, checks passed                              |
| `warning`            | 36 92% 48%   | 38 92% 58%  | needs you                                        |
| `info`               | 211 90% 52%  | 211 90% 64% | working                                          |
| `danger`             | 0 72% 52%    | 0 75% 63%   | failed, destructive                              |
| `brand`              | 16 100% 60%  | 16 100% 60% | logo, the user's own marker                      |

Each status colour has a `-foreground` pair and is used as a tint for banners
and log rows: the hue at 10% (light) or 15% (dark) over the surface, text in
the `-foreground` pair. The base hue is for glyphs, dots and borders; status
_text_ always uses the pair, because the base hues miss WCAG AA as text on a
light surface or tint (warning on white is 2.5:1). Light pairs: success 152 65%
26%, warning 32 90% 30%, info 211 85% 38%, danger 0 70% 42%. Dark pairs equal
the base hue except danger, 0 85% 72%. `muted-foreground` is 43% rather than
46% so it holds 4.5:1 on the `accent` hover row too. `accent` is a neutral
step, not a colour: the name follows shadcn, where "accent" is the hover fill.
The highlight colour (`primary`) is ink on purpose: a coloured one would sit
too close to either "working" blue or "needs you" amber.

Agents carry an identity colour chosen from eight fixed muted hues. It appears
only on the agent's avatar tile (tinted background, coloured initial), never on
text, borders or buttons. The tile is the hue at 12% (light) or 14% (dark) over
the surface; the initial is the hue itself, tuned per hue to reach 4.5:1 on its
own tile over every surface, a selected row (`accent`) included
(`src/web/agent-colors.test.ts` checks it):

| Hue    | Light       | Dark        |
| ------ | ----------- | ----------- |
| red    | 2 52% 40%   | 2 52% 72%   |
| orange | 22 58% 35%  | 22 58% 70%  |
| amber  | 38 62% 30%  | 38 62% 68%  |
| green  | 145 38% 30% | 145 38% 68% |
| teal   | 178 42% 28% | 178 42% 66% |
| blue   | 214 52% 40% | 214 52% 72% |
| violet | 262 42% 45% | 262 42% 74% |
| pink   | 326 46% 40% | 326 46% 73% |

**Type.** Geist Sans; Geist Mono for paths, branches, code and logs. Weights
400, 500, 600.

| Token      | Size / line                 | Weight  | Use                                   |
| ---------- | --------------------------- | ------- | ------------------------------------- |
| `label`    | 11 / 16, +0.02em, uppercase | 500     | sidebar group labels, block type line |
| `meta`     | 12 / 16                     | 400     | card meta, timestamps                 |
| `ui`       | 13 / 20                     | 400–500 | default UI, card titles, rows         |
| `body`     | 14 / 22                     | 400     | chat prose, room messages             |
| `title-sm` | 16 / 24                     | 600     | panel titles                          |
| `title`    | 20 / 28                     | 600     | page titles                           |
| `display`  | 24 / 32                     | 600     | empty-state headline                  |
| `mono`     | 12 / 18                     | 400     | paths, logs, diff                     |

**Spacing.** 4 px base: 2, 4, 6, 8, 12, 16, 20, 24, 32, 48, 64. Card padding 12;
inspector padding 16; settings padding 20; column gap 12; section gap 24.

**Radii.** 4 (kbd, tiny chips) · 6 (buttons, inputs, menu items, agent avatar
tiles and engine tiles) · 8 (cards, blocks) · 12 (inset panel, popovers,
composer, dialogs, palette) · full (status dots, send button). Avatars are
tiles, not circles, so they read as the same family as engine tiles.

**Elevation.** Level 0 is flat with a 1 px border (cards, blocks, the inset
panel). Level 1 (popover, menu, hover card): `0 4px 16px -4px hsl(0 0% 0% / .12)`
plus a border. Level 2 (dialog, palette): `0 16px 48px -12px hsl(0 0% 0% / .28)`
over a backdrop. In dark mode elevation is a lighter surface step plus a
border, shadows at half opacity.

**Density.** Sidebar and list rows 32 px; menu items 28; buttons and inputs 32
(28 small, 36 in dialogs); board card min-height 64; inspector rows 32;
settings rows 56 with a one-line description.

**Icons.** lucide, stroke 1.5; 16 px in buttons and navigation, 14 px in meta
rows and chips. Muted by default, coloured only for status. An engine is a
monochrome glyph on a neutral tile.

**Motion.** Hover and press 120 ms ease-out; panels slide 180 ms
`cubic-bezier(0.2, 0, 0, 1)`; dialogs and the palette fade and scale from 0.98
in 200 ms. Working: a 1.6 s opacity pulse on the status dot only. Needs you: a
2 s opacity pulse on the 2 px border. Everything is instant under
`prefers-reduced-motion`.

**Themes.** Auto (default), Dark, Light, switched from the palette and
remembered per browser. The theme class is set before first paint by a small
blocking script in `<head>` (`assets/theme.js`, served as `/theme.js`), so
there is no flash. It is a file rather than an inline script because the
core's Content-Security-Policy allows no inline scripts. Auto follows a system
change while the app is open.

## 3. Status language

One table, used by the board, the sidebar, the inbox, rooms and flows.

| Task status | Glyph                         | Colour     | Label     | Primary action                                             |
| ----------- | ----------------------------- | ---------- | --------- | ---------------------------------------------------------- |
| `todo`      | hollow circle                 | muted      | To do     | Start                                                      |
| `working`   | pulsing dot                   | info       | Working   | Stop                                                       |
| `needs_you` | filled dot + 2 px left border | warning    | Needs you | the answer (Approve, Send answer, Retry, Continue, Resume) |
| `review`    | half-filled circle            | foreground | Review    | Mark done                                                  |
| `done`      | check                         | success    | Done      | —                                                          |

`needs_you` is never shown as a bare word. Its label says what is needed:
"Needs an answer" (permission or question), "Waiting for approval" (gate),
"Failed", "Interrupted", "Room paused". A status colour is shown only for a
state the core reported; something disabled or unavailable is muted, never
green.

A failed check gate shows a small danger chip "Checks failed" on a Review card;
a passed one shows nothing on the card and a success row in the inspector. A
working task with no event for 60 s shows "quiet for 1m" (then 2m, 5m…) in
place of its live line.

## 4. Shell

- **Local access.** Opening a bookmark, a chat or a new tab connects
  automatically. Show a loading skeleton while verifying the connection.
  If access fails, offer **Try again** on the same page and mention
  `vataha open` as a fallback. Engine logins remain in Settings.
- **Layout.** The window background holds a sidebar (240 px, collapsible to a
  56 px icon rail, automatic below 1200 px) and one rounded inset content
  panel (`surface`, radius 12, 8 px from the window edges).
- **Desktop sidebar.** The Vataha mark and collapse button sit above the
  project switcher and Search. Home, Inbox, Board, Worktrees, Rooms and Flows
  follow. Inbox shows a warning count when attention is needed. Active tasks
  are grouped by status with counts. Agents, Advisor, Settings and Keyboard
  shortcuts sit at the bottom. In the rail, tooltips name the destinations
  and the Inbox count becomes a warning dot.
- **Phone navigation.** Below 768 px a top bar holds the navigation menu,
  project switcher, Inbox when attention is needed and Search. The content
  uses the full remaining width.
- **Top of the content panel.** Page title on the left; the page's one primary
  action on the right; nothing else. A page with two or three views may use a
  segmented switch as its title ("Board | Floor", "7 days | 30 days"): ink
  selection on a raised segment, arrow keys move between options.
- **Command palette (`⌘K`).** Actions (New task, New agent, New flow, Go to…,
  Switch theme) and search over tasks, agents, flows and rooms. `?` opens the
  shortcut list. "G then a letter" goes to a screen (G H Home, G I Inbox,
  G B Board, G R Rooms, G F Flows, G A Agents, G V Advisor, G S Settings);
  `⌘\` collapses the sidebar. Single-key shortcuts never fire while typing or
  inside an open dialog, menu or popover. The flow editor and run view show
  the rail even on a wide window.
- **Window size.** The shell fits the viewport. Below 1280 px the inspector
  overlays the chat.
- **Nothing is permanently open** except the sidebar. Forms, pickers and
  editors appear when asked for and leave when done.
- **Switching never blanks the screen.** Moving between tasks, rooms or flows
  keeps the previous content until the new content is ready; a skeleton is
  shown only on a first load.
- **Attention reaches the user.** When something starts needing the user and
  the window is not focused, a system notification is shown (permission is
  requested only in Settings) and the tab title carries the
  count. Inside the app a toast appears only if the user is on another screen;
  clicking it lands on the exact request.

## 5. Screens

### Home — Agent chat and Setup

With a Project selected, the header switches between **Agent chat** and
**Setup**. The tab remembers the choice. Setup proposals and prefilled setup
requests always open Setup.

- **Agent chat** shows the selected Agent, Project and whether work happens in
  a separate Git worktree or directly in the folder. The first message starts
  a single Task. Enter starts it and Shift+Enter inserts a line. A failed
  create leaves the draft in place. After a lost response, retrying that draft
  opens the same Task even after a reload. A failed start opens the Task for retry.
- Recent chats links to the four most recently updated single Tasks in this
  Project, excluding To do and archived Tasks. Each row shows status, title,
  Agent when available and time. All tasks opens the Board.

#### Setup

- A single 720 px column, centred. Empty state: the mark, the headline "What
  should the crew do?", three suggestion buttons and the setup composer.
  With setup chat available and a project selected, the header also offers
  New task. The first message moves the composer to the bottom.
- The assistant's proposals render as a **plan card**: one row per item with a
  checkbox and a type glyph, a "Create N items" primary button and a "Not now"
  link. After confirmation each row becomes its result with an Open link.
- Until all three are done, a dismissable "Get started · 1 of 3" card sits
  above the composer: Install an engine, Add a project, Create a task.
- With no engine installed the composer is disabled and its place shows one
  action: "Set up an engine".

As built (home-ui):

- Home reuses the task conversation, work groups, notices, streaming cursor and
  history scrolling directly. Plan cards are shared with task history too.
- Each plan row has a collapsed Review disclosure for its full name, prompt,
  commands and other creation details. This keeps consent reviewable without
  making the conversation a form. Invalid subsets retain their checkboxes and
  show the core's refusal; a stale answer reloads the card without retrying it.
  Agent details remain the configuration captured with the proposal; a changed
  agent requires a new plan. The core stores only confirmed rows after apply, so
  unchecked rows leave the result card. Each created or updated result has an Open link.
- Executable values use literal `InlineCode`, preserving backticks, quotes and
  whitespace; connection arguments appear separately, including empty arguments.
- Break-down cards offer Run in order and name the actual result: one flow with
  N steps or N tasks. They disclose source-task archival before confirmation.
  Flow steps share one Open flow result link.
- Flow review shows the expanded saved graph: role/agent bindings, read/write
  access, instructions, start block, step/round limits, predicates and labelled
  edges. A legacy template without its expanded graph requires a fresh plan.
- Pending plans come from a separate query, so transcript pagination cannot hide
  consent in Home or Inbox. Home includes an active card missing from its page.
- Setup chat availability requires an installed ACP engine that can turn off its own
  tools, using the core's shared capability rule. An incompatible installed
  engine still offers Set up an engine.
- Get started uses installed-engine, project and task state. Its dismissal is
  saved in the `getStartedDismissed` user setting; completion is never cached as
  a guess. The project and task steps open the existing creation dialogs.
- `/?describe=…` and Flows' `/?prompt=…` both prefill the composer, appending to
  an existing draft to preserve unsent work. The consumed parameter is removed
  so reload does not append it again. Drafts use the task composer's storage.
- Start over is a secondary header action with a confirmation naming the
  conversation, draft and unanswered plans that will be lost. Created objects
  stay. The action is unavailable while a plan is being applied.

### Inbox

- A list grouped by what is needed: Questions and permissions, Failed or
  interrupted, Waiting for approval, Paused rooms, Ready for review.
- Row: status glyph, task title, one line saying what is needed, and the
  answer inline — option buttons for a permission or question, Retry /
  Continue, Approve / Stop, Resume, Open.
- Empty state: "Nothing needs you."

As built (ui-board), and why it differs:

- No "Ready for review" group: a finished task waits on the Board's Review
  column, and the Inbox lists only what blocks work. Two groups were added in
  its place: "Checks failed" (a task in Review whose checks still fail, with
  Review and Mark done) and "Setup proposals" (the setup chat's open
  proposals, with a Review link to the exact consent card in Home).
- Setup proposal summaries offer Review only; creation and dismissal happen on
  the complete Home card. The destination focuses that card, even outside the
  newest transcript page, without following later messages.
- "Waiting for approval" rows offer Open only, not Approve / Stop: approving a
  gate needs the flow run's id, which the task does not carry; the run view
  approves.
- A paused room is one row with Resume and Open room; the tasks it holds fold
  into it ("2 tasks wait for it"). A task paused by a room that is not paused
  any more keeps its own row.
- A question row has its option buttons and a field for an answer in words.
  Every row also links to its task.
- The sidebar count is the number of Inbox rows, computed by the same
  function, so the two never disagree.
- Enter on an empty answer field shows "Write an answer first" under it.
- An answer the core refuses with 409 (answered elsewhere while the live socket
  missed it) reloads that task's items and the state, so the row leaves.
- When a row leaves while it holds focus, focus moves to the row now in its
  place, else the one before, else the page heading (`useKeepFocus`). When an
  answered row stays (the task still waits) and only its buttons go, focus
  moves to the row itself.
- The checks line shows the core's backtick spans as inline code
  (`InlineCode`).

### Board

- Five columns share the available width. Each has a status glyph, name
  and count. Below 1280 px Done and an empty To do collapse to rails.
  Below 1024 px a status selector shows one column at a time. It starts on
  Needs you if populated, otherwise the first nonempty column. Changing a
  filter picks a populated column again.
- A card shows its title, assigned agent, time and status. A separate line
  holds the live activity or request. Needs you has a warning edge and a
  label naming the action. Click opens the task. The menu is available by
  pointer and keyboard.
- **New task** (primary action, also `N`) starts with the prompt. Prompts,
  chat import and issue import are alternative ways to fill it in.
- **Break down** is available through the setup chat. As built (v0.1.0),
  proposal rows can be selected, with a Run in order switch and a Create
  action; there is no row editor, reorder control or Board card-menu entry.
  Ask the assistant to revise the plan. Nothing is created before Create.
- The page title is a two-way switch, Board | Floor. The choice is remembered
  per project; Board is the default and is never replaced.

As built (ui-board), and why it differs:

- Filters: search and an agent picker (shown when more than one agent has
  tasks here). Search matches every word in the title or the prompt.
- The card menu has Open; Start, Stop, Retry or Continue (whichever moves the
  task on); Mark done; Archive; Delete. Not built: Add to room.
  Archived tasks have a separate view (history note below).
- The "Task actions" ⋯ icon is visible on hover and keyboard focus of
  the card and always on devices without hover. It is not a Tab stop (the
  cards move with the arrow keys and "." opens the menu); its tooltip names
  ".". The right-click menu alone was hard to find. An action that cannot run
  stays in the menu's arrow order, dimmed, with its reason linked by
  `aria-describedby`.
- The filter for an agent that no longer has tasks here resets to All agents;
  the agent picker stays while a filter is set.
- The hover card shows the branch row only when the task has a branch.
- Board and Floor share `TaskSurface`. The Board hover retains its prompt and
  facts, opening to the right. Floor opts into a live/quiet line, bottom placement
  and viewport collision padding for 390 px. Opening a menu or task closes it.
  The title switch remembers explicit selections per project.
- While the state loads: five column placeholders, and the project switcher
  is a placeholder too (never "No project").
- A card that moves (Mark done) keeps focus; one that leaves hands it to the
  card now in its place, else the one before, else the page heading. After
  creating a task, focus goes to its new card when it is on the board.
- Needs you: the chip says what is needed ("Needs an answer", "Failed",
  "Waiting for approval"…) rather than "Answer", and a third line gives the
  core's detail. A card in Review whose checks fail carries a "Checks failed"
  chip.
- Keyboard on a card: Enter opens, Shift+F10 or "." opens the menu, Delete or
  Backspace deletes, arrows move between cards; `aria-keyshortcuts` lists all
  four.
- A collapsed rail opens its column on click until the page is left.
- Delete asks first. When the core refuses because the task's copy holds
  unmerged commits or uncommitted changes, the dialog lists them and offers
  "Delete anyway".
- On an empty board, add a project or create the first task. The Agent
  picker supports inline creation.
- New task keeps Project, Agent, Work in a separate copy and Start now
  visible. Linked projects, branch selection and issue fields expand on
  demand. Validation reveals a hidden field before focusing it. Enter follows
  Start now, ⌘/Ctrl+Enter creates without starting and Shift+Enter adds a line.
  With no git repository the copy switch is off and says why. Closing it by
  any means keeps the draft (prompt, project, agent, switches) until the task
  is created, including across reloads (history note below). A task created for a project other than the board's shows a
  "Task created" toast with Open.
- Add project (opened from the project switcher, the palette and the empty
  states) asks for the folder's path — a browser cannot open a folder picker,
  so the field says where to copy it from — then an optional name and setup
  and check commands, each with one line of explanation. The core's refusals
  appear under the field they concern. A command field never joins what was
  pasted: a paste or drop with a line break inside it is refused with "Use one
  line — join the commands with &&" (`CommandField`), where a plain input
  would join the lines silently. A break only at the start or end (a line
  copied from a terminal) is accepted and dropped.
- Failures follow section 7 through one helper (`describeFailure`,
  `FailureMessage`, `toastFailure`): a 4xx the core explained shows its
  message. A 502 carrying the core's sentence keeps it visible and offers HTTP
  details. Other 5xx, an answer that is not JSON or no answer shows "Vataha hit an
  error. Try again; if it keeps happening, the terminal running Vataha shows
  why." with the raw text behind Details. A failed action's toast names the
  button pressed ("Could not retry the task"). Shared confirmations keep the
  full failure, including Details and commands as copyable code.
- As built (v0.1.0): at 390 px the Board uses a status selector and one column;
  the shell and dialogs fit the viewport.
- A card whose branch is committed, pushed, in an open or merged pull
  request, or diverged carries a git chip on line 2 ("Committed", "PR #12",
  "Merged"…), with the state in a sentence on hover and for screen readers
  ("Committed; 2 commits not pushed"). Merged is success, diverged warning, the
  rest neutral. The hover card adds a Git row. A card with uncommitted files or
  no changes has no chip: Review already says it needs a look.

### Task — chat

- **Header.** Back, title (click to rename), status glyph and label, the
  primary action from the status table, and a `⋯` menu (Add to room, Archive,
  Delete, Copy branch name). An inspector toggle sits at the far right.
- The header always carries the action that moves the task forward — Start on
  a task that has not run, Stop while it works, Mark done in Review — so the
  user never has to go back to the board to act.
- **Conversation.** One 720 px column. The user's messages are right-aligned
  bubbles on `surface-2`; the agent's prose has no bubble. Streaming text shows
  a caret. The view sticks to the bottom unless the user scrolled up, then a
  "Jump to latest" pill appears.
- **Message actions.** The time and sender stay visible. Hover, keyboard
  focus or touch reveals Copy and, in an editable chat, Reply with quote on
  Agent messages or Reuse on the user's own messages. Both append to the draft
  and leave sending to the user.
- **Collapsed work.** Consecutive tool calls fold into one line ("Read 6
  files · edited 2 · ran 3 commands ›") that opens to a list of tool rows;
  each row opens to its input and output. Thoughts fold to "Thought for 12s ›".
  A room digest is one chip ("3 new room messages ›"). Notices are centred
  muted lines.
- **No protocol text.** The conversation never shows raw JSON, tool ids,
  internal markers or session ids. A tool row has a human title ("Edited
  src/api.ts", "Ran bun test"); raw input and output are one click away.
- **Plan.** When the agent publishes a plan, a compact checklist is pinned
  above the composer ("3 of 7 done ›"), collapsed by default.
- **Requests.** The answer controls belong to the request above the
  composer. Long requests scroll within the card and leave the chat visible.
- **Composer.** The top row identifies the Agent and explains delivery.
  Under it are an expanding field (2–8 lines), attachment, prompt, history
  and skill controls, and the current action. Enter follows the action,
  Shift+Enter inserts a newline. Each task keeps its own unsent draft.
  Before launch, Task prompt shows the text Start will send and its recipient.
- **Inspector** (400 px, closed while working, opens on Changes when the task
  reaches Review). Tabs: **Changes** — file list with added/removed counts and
  the diff; selecting lines opens a comment field; "Send N comments" returns
  them to the agent as one message. **Details** — 32 px property rows:
  project, branch (copy), folder (open), agent, engine, autonomy, started
  from, checks, usage.
- Empty state before the first run: the prompt, and Start.

**As built — where the task page differs from the above, and why** (ui-task,
December 2026):

- Long chats load 100 items at a time. Fixed sequence ranges form separate
  render and layout boundaries, so loading history stays responsive without
  unmounting messages or closing open tool details. The task page and flow
  chat sheet share this behavior and preserve the visible scroll position.
- **As built (hardening):** after a restart, unfinished work shows Interrupted
  in Needs you with Continue, including cancelled permission requests. A saved
  question stays answerable and does not hide the interrupted turn.
- **As built (hardening):** completed work rows have no clock timer. Plain prose
  avoids the Markdown parser and a redundant wrapper; work chevrons use CSS to
  keep long transcripts small. Every loaded message stays mounted and searchable.
- **Inspector tabs are Changes, Checks, Details and Room.** Checks lists each
  round (command, result, output tail) and has its own "Checks could not run"
  state; Room shows the latest messages and links to the room. Both were asked
  for after this section was written.
- **No "Add to room" in the `⋯` menu.** There is no route that adds a running
  task to a room; the menu has Stop the agent, Copy branch name, Archive and
  Delete.
- **Model and mode are read-only chips; there is no effort picker.** The core
  has no per-task model, mode or effort: they belong to the agent. The chips
  show the agent's values in the engine's own words, only when the engine
  reports models and modes. Before the first run the agent itself can be
  chosen, and so can a new one for a task whose agent was deleted, whenever no
  turn runs (`PATCH /api/tasks/:id` with `agentId`; 409 while a turn or a
  check runs). That closes the old agent's session; the next turn opens a fresh
  one for the new agent, whose first prompt is the task's prompt, then
  "Another agent worked on this task before you; its changes are in the
  workspace.", then the message, then any messages the old session still held
  or queued, in order. The chat shows each message once: the new turn's bubble
  holds only the new message (none after Continue), held messages keep their
  bubbles where they were written, now unmarked, and one line before the turn
  says "Sent to <agent> with the task's prompt and N earlier messages; <agent>
  was told another agent worked here before." The page has no place for raw
  agent input, so the full text is not shown. The chat shows every session of
  the task in order.
- **A queued message cannot be removed.** The core has no route for it. A
  queued message says "Queued"; after a Stop it says "Held" and the composer
  says it goes out first with the next message.
- **Below 1280 px the inspector is a sheet**, not an overlay on the chat: the
  shared sheet already handles focus, Escape and narrow screens.
- **The inspector shortcut is D**, not I: G then I already opens the Inbox.
- **The shell drops its 1024 × 700 minimum below the md breakpoint** so the
  page works on a 390 px phone; above it the minimum stands.
- **Check rounds come from the loaded chat.** The core keeps no check history
  outside the conversation, so on a long chat the Checks tab lists only the
  rounds whose messages are loaded and says so.
- **A signed-out engine is shown from the engine's own notice.** The banner
  shows the engine's problem with its install hint, or, for an installed engine
  that needs attention (signed out, too old for a model), its notice with the
  fix it names.
- **Back goes to the previous page when there is one**, otherwise to the
  board.
- **An archived chat has one notice**, where the composer would be. Nothing in
  its history can be acted on: proposals read "Not answered", unsent messages
  "Not sent", and errors drop their next-step advice.
- **Next steps under a notice name only what the task offers.** Warnings
  suggest nothing. Errors suggest Continue only while the task offers it, and
  sending a message only while it takes messages.
- **Drafts are per tab.** Each tab keeps its own draft per task across a reload
  (sessionStorage); the latest draft from any tab fills only a tab that opens
  with none of its own (localStorage).
- **The page's code loads on first visit.** It carries the Markdown renderer;
  the app shows the task skeleton while it loads.
- **Git is a section at the top of Changes**, not a tab: review the diff,
  then commit, push or open a pull request in the same place. It shows the
  status in words ("Uncommitted changes (3 files)", "Committed (2 not
  pushed)", "PR #12 open"; "Not read yet" before a read comes back, "No branch
  to read" after one finds none), the pull request's link, and the actions the
  state offers, the first one primary: Commit (asks the agent), then Open pull
  request on GitHub or Push elsewhere. Mark done, once the pull request is
  merged, is secondary here: the header's is the primary one. An archived task
  offers none. A diverged branch offers nothing but its command to copy;
  Vataha never force-pushes. A refusal (a 4xx, or a 502 carrying git's or
  GitHub's reason) shows the core's sentence under the buttons, its commands
  as code to copy. "Read git again" refreshes it and says why it waits while
  another git action runs; its "GitHub could not be read" note lasts until the
  next read comes back. Buttons stay focusable while an action runs, and focus
  stays in the section when the pressed one goes.
- **PR feedback & checks** appears for an active task with a linked GitHub
  PR. The task page owns the dialog across inspector layout changes. Show
  the repository, request number and short head SHA. Group checks separately
  from reviews and discussion, with state text, author, location and links
  to GitHub. Display missing sections as warnings and offer retry on failure.
  Start with no selection. Filtering preserves checked rows. Refresh clears
  them. **Preview message** shows the exact selected data with editable
  instructions. Back preserves edits. A changed task requires another preview.
  **Save for later** stores a message locally. **Send to agent** is the only
  action that sends it. The task's existing draft stays untouched.
- **Reply on GitHub** is available beside inline comments in complete threads.
  Open the full thread even from a filtered result. Show the linked PR, commit,
  path, author and plain text. Keep the draft separate from the agent message.
  **Preview reply** shows the exact outgoing text. **Edit** returns to the
  draft and **Post on GitHub** publishes once. Hold the dialog open during
  publication. After an error, allow copying the draft or refreshing the
  thread with the text intact. A new preview is required. A confirmed reply
  links to GitHub and refreshes the list.
- **The pull request dialog** starts from the core's draft (title, prompt,
  base) with every field editable; the form is seeded once, so a later re-read
  (a reconnect) never replaces what was typed, and the "could not be
  prepared" view shows only when there is no draft at all. While it runs it
  lists its two steps: push the branch (marked "already on GitHub" when origin
  has every commit) and open the pull request. A refusal shows under the step
  it stopped, its commands as code; only the open step's refusals about the
  base land under "Merge into", and GitHub's link to Settings → GitHub. It
  cannot be closed mid-step, and ends on "View on GitHub", focused once. A
  task archived while it is open turns it into "This task was archived" with
  only Close. A draft the core refuses (no token) says how to sign in and
  links to Settings → GitHub. The task page owns it, so it stays open when the
  inspector turns into a sheet.

### Integration

An assembly is one task card whose parts work in their own branches. Its page
opens on **Integration**, with **Combined changes** and **Contract** beside it.
The card itself runs no agent. The UI uses the derived part state supplied by
the core; a stopped agent does not mean its code has landed.

- **Board.** The card says “N of M landed” and has a warning dot for a conflict
  or held landing. Its parts sit underneath in a native, keyboard-operable
  disclosure. Filtering for a part retains its card; flow children stay hidden.
  The hover card lists every part and its state. Arrow keys skip collapsed parts.
  The card keeps the git badge after Finish opens a pull request.
- **Integration.** The verified commit, check result, branch and copyable folder
  come first. Checks say passed, failed, running or not checked. With checks
  off, one notice says “No check command — combined code is merged but not
  verified.” No folder-opening action is offered: there is no route for it.
- **Parts.** Rows show plain state words with a tooltip and “N commits not
  landed”. Land now and Exclude are in the row menu. A typed refusal reason
  offers Re-land for rewritten history or Adopt branch for branch drift.
  Exclude asks for confirmation and says that what already landed stays.
  Cancel returns focus to the row menu; a removed row uses `useKeepFocus`.
  A held resolution shows dropped lines and who landed them before Approve
  resolution. An incomplete list names the omitted count and requires “I have
  seen that N lines are not shown”. Approval sends the reviewed landing id and
  part HEAD. A changed resolution clears that acknowledgement.
  Blocked rows name the removed dependency and offer Remove
  dependency or Start anyway. Waiting rows name the parts they need.
- **Landing log.** A timeline shows status, detail, expandable file/conflict
  lists and capped check output. Earlier entries load using the last landing
  id. Refreshing the first page resets paging while retaining newer revisions
  of matching entries. Loading, empty, read failure and pagination failure have
  their own states.
- **Actions.** Finish is the page's primary action, enabled once every remaining
  part is landed or excluded, including when no parts remain. The finish
  preview decides whether it can proceed. More contains Pause integration / Resume,
  Update from the base branch and the combined-check mode. Base-update outcomes
  appear above the parts and in the log. Update confirms both branches, merging
  the base and running checks; a paused integration queues the update. Cancel
  returns focus to More. Pause leaves parts working. Actions guard repeated
  submissions synchronously. Pending actions and refusals survive tab changes.
- **Combined changes** reuses the task Changes view on the assembly card:
  integration branch versus base. **Contract** is plain text, capped at
  `CONTRACT_MAX`; saving sends the contract and expected revision. Running parts
  get changes at their next turn. A concurrent edit preserves the draft and offers Reload.
- **Finish.** Read the preview before offering Local merge or Pull request.
  Every refusal uses the core's sentence, including commands as copyable code.
  Local merge confirms the branch names and commit count. Known refusals stay
  visible as plain sentences with confirmation disabled. A live assembly change
  refreshes the preview before another submission. The confirmation survives
  preview refreshes and errors; preview reads pause during a finish request.
  Both ways send the reviewed verified tip. Pull request title and body are
  editable. Its Task answer retains the git stream's pull request metadata.
  Nothing announces success before the action succeeds.
- **Split into parts…** is in a single task's More menu. The standalone
  dialog accepts editable initial parts and a contract for the future Break
  down entry point. Each part has a prompt, optional title, agent and selected
  dependencies. The shared schema checks the 12-part cap, self-dependencies
  and cycles. The source task stays as it is. A module store keyed by source
  task id keeps drafts across closing, unmounts and refetch errors, clearing
  them only after creation. A refusal preserves the draft and focuses the error.
- **Inbox.** Landing attention appears under “Integration needs you”, with the
  reason, Open part and Open integration. An assembly ready to finish has a
  Finish link that opens its preview. Working and ordinary review states add
  no integration entry.

Implementation: `src/web/features/assembly/`, API methods in `lib/api.ts`,
queries in `lib/assemblies.ts`, landing cache merges in `lib/assembly-store.ts`.
As built: live git counts update through `task.git.updated`, independently of
assembly consent. They do not reset a reviewed action or Finish confirmation.
Finish preview reads current git state without changing the assembly revision.

Assembly and landing snapshots use increasing `revision` values, never clocks,
to reject older copies. The core must stamp each revision in the change's
transaction and reject stale approval, finish and PATCH preconditions atomically
with 409 and a sentence explaining what changed. `refusalReason` controls the
offered recovery; prose is displayed without interpreting it.

As built (assembly consent recovery): Exclude and Update from base retain the
revision shown when their confirmation opened; Update also retains the verified
tip. Live frames do not silently refresh that consent. A stale response remains
in the shared confirmation, and reopening it captures the latest snapshot.
Dependency removal sends the displayed revision. The existing layout and shared
controls are unchanged.

As built (assembly correctness re-review): Finish freezes the branch names,
commit count and tip shown by its confirmation. A live change disables Merge
and asks the user to close and review again. Adopt branch now reads and shows
the exact branch name and HEAD in the shared confirmation before submitting
that snapshot. These confirmations prevent a live update from changing what
the user approves. Delivery reviews temporarily replace the free-form composer
with Resend and Discard; they describe a saved delivery decision, not an agent
question, because arbitrary text cannot answer that decision.

All views use the shared kit, theme tokens and visible keyboard focus. The
Integration view, log, contract, diffs and dialogs fit at 390 px; the board
retains its existing horizontal column scrolling. Browser coverage combines
parsed mock routes and live-frame regressions with a real-core fake-engine
workflow that checks combined file contents, conflict approval and local finish.

### Rooms

As built: room writes send the displayed revision. A 409 reloads the room and
keeps the message draft for an explicit retry. Older room frames cannot move
a member out of its current room.

- A room list (240 px) inside the page and the channel beside it.
- **Channel.** Left-aligned rows: avatar tile, name, an "AI" badge for agents,
  time on hover, text. System events are centred muted lines. The user's rows
  carry the brand marker.
- **Composer** offers `@` completion and shows the members named in the draft.
  Reply adds the sender's handle once, preserving the draft and leaving any
  mentions in the original message behind. Mentions can wake members on Send.
  The draft survives a reload of this tab. Returning during a post keeps Send
  disabled until it finishes and preserves any text added meanwhile. Flow
  replay hides Reply and the composer.
- **Room history** searches by text or sender, including older pages.
  Choosing a result scrolls to and focuses the original message. The message
  menu pins a message in this browser or opens **New task** with an editable
  title and quoted context. Start now defaults to off. Each message keeps its
  own Task draft, separate from the one opened with N.
- **Run flow from message** opens the run dialog for one message. In Room
  history, **Select messages for a flow** switches rows from navigation to
  selection. Search and Pinned keep the selection. **Choose flow** shows the
  count out of five and opens a chronological preview. Cancelling returns to
  the selection. The same selection mode opens from the Room header.
  A Flow's Room shows its goal on one line below the header. Expand it
  to read the whole goal.
- **Members panel** (right, 280 px, toggle): each member with status glyph and
  live line; clicking opens the task.
- **Header.** Room name; a pause toggle as an icon button with a tooltip.
  A paused room shows a banner with the reason and a "Resume" primary button.
- Empty state: "No rooms yet" with "New room" and a one-line `?` on what rooms
  are for.

As built (ui-rooms), and why it differs:

- `/rooms` with no room open is a full-width list: members, "Live" with how
  many members work or need you (or "Paused" with the reason), the latest
  line and its time. "No members" or "Everyone is done" replaces "Live" when
  naming anyone would wake nobody. The member stack is at least three avatars
  wide, so names line up, and grows with "+N" up to 7 rem; it never runs into
  the name. The 240 px list sits beside a room once one is open. A narrow
  list beside an empty channel could not show who is in each room or why it
  stopped.
- A title or room name that does not fit is cut with an ellipsis and shows in
  full in a tooltip on hover, only when it is cut (`Truncated` in
  `ui/layout.tsx`, used by the shared page header too).
- Names and titles inside a line are isolated (`<bdi>`, `NameList` in
  `ui/identity.tsx`), so a right-to-left mark in a name cannot reorder the
  text around it. An avatar's initial is the name's first letter or digit.
- The empty state says what a room is in two sentences under "No rooms yet"
  instead of a `?`, so the first screen explains itself before anyone clicks.
- Each agent row names the task it speaks for beside the agent's name: one
  agent can work on several tasks in different rooms.
- Under your own message, each member it named shows "@Ada has read it" or
  "@Ada hasn't read it yet", from the read marks the core reports. The core's
  post route answers with the message only, not with who woke; a done member
  and a failed wake arrive as the core's own system lines.
- The pause banner says which kind of pause it is, from the pause kind the
  core gives with the room (`wake-limit` when it stopped itself), never from
  the reason's words or the last message. When the room stopped itself: "The room paused itself", the core's
  reason, and that resuming lets the agents wake each other again with the
  count starting from zero. Otherwise: messages still arrive, but naming a
  member wakes nobody. The header button only changes its label ("Pause the
  room" / "Resume the room"); it is not also a pressed toggle.
- Members panel: Add lists open tasks; a task already in another room is
  shown but cannot be picked (a task joins one room). Remove opens a confirmation
  bound to the displayed room revision. Messages stay and the task continues;
  a conflict reloads the room and requires opening a fresh confirmation.
- A long room loads 50 messages at a time; older ones load when you scroll to
  the top or with "Load earlier messages". The view follows new messages only
  while you are at the bottom; otherwise "N new · Jump to latest" appears. A
  message you send from this window always brings you to the bottom; one
  posted from another window while you read history only counts in "N new".
- Live frames reach a room only while it is on screen, so a room's messages
  and the list's latest line are read again each time they come on screen.
- A draft in the composer is kept per room until the page is reloaded. Text
  typed while a message is sending stays in the composer.
- The `@` list puts an exact handle first, then handles that start with what
  you typed, shortest first, then the rest.
- A message whose agent's task was deleted (the core keeps it with no sender)
  is signed "A removed agent" and never grouped with the next one.
- In the members panel the handle truncates too and takes at most half the
  line, so a long handle never hides the name.
- The list's latest line is one request per room, because the state carries
  no last message.

### Flows

- **List.** Flow cards (name, block count, last run state) and "New flow".
  Empty state offers "Add first block" and "Describe it".
- On the editor and the run view the app sidebar collapses to its icon rail so
  the canvas gets the width. Leaving with unsaved changes asks first.
- **Editor.** Canvas in the centre. One right panel (320 px) shows the block
  palette when nothing is selected and the selected block's settings
  otherwise. Top: the flow name (inline rename) and Edit | Runs tabs. Bottom
  centre: **Run**, the primary action; when the flow cannot run, the button is
  disabled and names what is missing.
- **Blocks** are 240 × 56: a type glyph tile, the name, one summary line (the
  agent's name, "3 agents", "Approval"). Edge labels appear on hover or
  selection. Selection is a 2 px ink outline.
- **Decision room** assigns Advocate and Skeptic to a parallel Team, then
  Moderator to the decision. The three roles can reuse an Agent.
- **What if…** appears in Runs and on an eligible finished run. The dialog
  keeps the original question visible, locks the Project and asks for the
  changed assumption. The user can adjust the budgets before starting.
- **Compare decisions** shows the original question and change above the two
  decisions. The columns stack on narrow screens. Each has its proposed test,
  Copy, Draft task, View run and the available Room link. A further What if
  starts from the original question again. View run keeps the canvas and
  replay accessible. Compare returns to the answers.
- **Run dialog.** From a Room, show the quotes and a saved Flow picker above
  the goal and project. Only Run starts work. Timeline keeps the quoted
  context and links back to the source Room. The Room tab opens the full
  conversation even after a run finishes. Replay itself remains read-only.
- A run that has not started shows one button: Start.
- **Run view.** The same canvas, read-only, with block states (pending muted,
  active pulsing info, done success check, blocked warning, failed danger).
  The right panel has Timeline and Room tabs. Clicking a block opens that
  task's chat in a side sheet.
- **Control blocks** — condition, loop, command — use the same 240 × 56 block
  with a control glyph and a summary that reads as a sentence: "If tests
  passed", "Until approved, at most 3 times", "Run bun test". Their outgoing
  edges always show their labels (yes / no, again / done, ok / failed). A
  condition is built from three pickers — what, comparison, value — not typed
  as an expression.
- **New flow** offers "Blank" and four templates as cards with a small
  diagram each. Choosing a template asks one thing: which agent plays each
  role.
- **Race and debate blocks.** Summary lines: "3 agents, one wins" and
  "Author and critic". A flow with a race says "Runs up to N agents on the
  same job" in the run dialog. When a race waits for the user, the run view
  shows the contenders in columns — summary, then Changes — each with "Pick
  this one".
- **Replay.** A finished run has a scrubber at the bottom centre in place of
  Run: play or pause, 1× / 4× / 16×, the time. Blocks take the state they had
  at that moment; clicking opens the task chat at that time.
- The editor and the run view have a Canvas | Floor switch next to the flow
  name.

**As built (flows-ui).** The list, four templates, all eight block settings,
editor, run history, live run, race picker and replay are implemented.

- The right panel stays 320 px at widths of at least 1024 px. Below that it
  opens as a sheet from **Block panel** or **Timeline and room**, leaving a
  usable canvas at 390 px. Race columns stack in a scrollable area on phones.
  Dialogs and task chat take precedence over those sheets. Resizing fits the
  graph again; normal live frames preserve its viewport and node measurements.
- **Save flow** is a secondary toolbar icon. Run names the problem while a
  draft is unsaved or invalid. Navigation and browser unload guard edits;
  changes from another window offer **Reload flow** instead of overwriting the
  local draft. A rejected save keeps the draft and offers **Review current flow**
  with the changed blocks and current prompts. Save locks fields, Undo, Redo,
  Auto layout and canvas mutations until the write finishes. Native field validity keeps an invalid numeric draft visible
  until it is corrected or explicitly discarded by undo or navigation.
- Undo/redo stores serialized graphs after 350 ms without changes and adds
  checkpoints before structural edits, so a quick Delete can be undone by
  itself. Recording pauses during a drag; one completed move is one undo step.
  Auto layout handles branches, cycles and disconnected blocks.
  Keyboard connections use **Connect to** and **Label** in block settings.
  Enter/Space opens a focused block; Delete/Backspace ignore fields and layers.
- Templates ask only for role assignments. Research starts with two researchers;
  members can be changed in the editor. The check template uses the selected
  project's check command, falling back to `bun test`; it remains an editable
  `CommandField`. The empty Runs tab offers **Start**, which opens the run
  dialog: the core creates a run only when its goal and project are submitted.
- As built (v0.1.0), the Canvas | Floor switch opens the implemented Floor
  scoped to the Flow or run. **Describe it** navigates to
  `/?prompt=Create%20a%20flow%20that%20`; Home displays that draft. The user
  sends it through the setup chat and reviews the resulting proposal.
- Consent actions ignore repeated clicks from the same gesture and remain inert
  for 600 ms after a new decision arrives. Pending requests also guard against
  duplicates. Refusals preserve keyboard focus; transitions focus the next action
  or the run heading. Long approval prompts and objections scroll above the
  actions, including at 390 px.
- Child permissions and questions show **Needs an answer** on the block and run,
  using the board's status language. Retained active entries in a stopped run
  never pulse, even when replay fails to load. Race Picks carry the head and
  comparison base shown in Changes; a refusal refreshes the review before another
  pick is possible.
- Replay loads the paged event history before enabling its scrubber. It uses
  task creation events to include late judges and critics and filters room
  messages by time. The core stores only the latest version of each transcript
  item, so items changed after the selected moment are hidden with a short
  notice. Exact partial-message playback requires timestamped item revisions
  or persisted deltas from the core. Existing events without a blocked `kind`
  retain the older failure presentation. Edges follow recorded port decisions;
  parallel edges to one block do not imply both were taken. The badge says
  **Final result** while the scrubber shows an earlier moment.

Verified with the real core and fake engines: template creation, save/reload,
all settings, validation, approval, race pick, retry/skip/stop and refusal text,
replay, stale frames, 20 successive updates of a graph with an edge, keyboard
editing, empty/error recovery and both themes at 1440 and 390 px. Screenshots
are in `.crew/shots/flows-ui/`.

### Floor

- Reached from the board's title switch and from a flow. The sidebar collapses
  to its rail, as on the canvas. Only choosing Board or Floor in the title
  switch writes the project preference; changing project applies its own
  preference. Direct links never change it.
- **Look.** A flat plan seen from above on `background`. No perspective, no
  illustration, no characters. A room is a `surface` rectangle (radius 12,
  1 px border) with its name in `label` type at the top left. A desk is a
  56 × 40 tile (radius 8). An agent is a 16 px dot in its agent colour with
  its name beneath. The user is one coral dot at the bottom centre, labelled
  "You" — the only brand colour on the screen, and the same picture as the
  mark: the crew fanned out above the lead.
- **States** follow section 3. Working: a pulsing info ring around the dot;
  after 60 s without core-reported activity (`activityAt`) the ring stops and the hover card says "quiet
  for 1m". Needs you: a warning flag above the dot with the label of what is
  needed. Review: task chips stack beside the You dot, newest on top, a count
  above three. To do: a small stack with a count beside the desk. Done:
  nothing.
- **Messages.** A room message draws a 1 px line from the sender to each
  mentioned agent for two seconds. With reduced motion the line appears and
  disappears without animation. The lifetime starts at the message timestamp;
  duplicate or replayed frames never restart it.
- **Tips.** A room, desk or agent the advisor has a tip about carries a 16 px
  warning marker at its top right. Hover shows the tip's sentence; click
  opens the tip. No other text is drawn on the plan.
- Hover on a dot shows the board card's hover card; click opens the task chat
  in a side sheet; right-click opens the board card's menu.
- **Arrange** (from a flow). A tray of agents along the bottom. Drop a dot
  into a room to put that agent in the block; drag from a room's door (a
  12 px handle on its edge, shown on hover) to another room to connect them.
  The primary action stays Run.
- Pinch or `⌘+` / `⌘−` zooms, dragging the background pans, `F` fits.
  Two contacts start a pinch even on desks; its release never activates a desk.
- Empty state: "Nobody is working" with "New task".
- No scores, levels or decoration. Every mark on the plan is a state the core
  reported.

As built (floor-ui), and integration details:

- The plan uses HTML and SVG with native scrolling and pointer gestures. It
  does not use the canvas library proposed in ARCHITECTURE §17: the 50-agent,
  10-room browser test measures animation-frame intervals during panning.
- Live rooms come from the core's Room members, which identify tasks. Tasks
  outside a room share one desk per agent in the open area. A desk opens its
  most urgent task: Needs you, Working, Review, To do, then Done. Review tasks
  also appear beside You; the count above three opens the complete list. This
  keeps every review task reachable without expanding the plan indefinitely.
  Flow parents needing approval, a pick or recovery have labelled chips beside
  You linking to their run; they never create an agent desk.
- A run opens `/floor?run=<id>`: its frozen graph, live block states and run
  status are read-only. Canvas and Open run return to the run controls. The saved
  flow remains editable at `/floor?flow=<id>`.
- Arrange packs rooms without overlap, ordered by the blocks' saved positions.
  It preserves those positions when assigning an agent or adding a connection;
  it does not move the canvas's rooms. The tray and doors also open keyboard
  choosers. Debate assignment asks for Author or Critic, and a control block's
  connection asks for its named way on. Existing connections form an accessible
  list naming source, destination and label; their direction markers expose the
  full label on hover and keyboard focus.
- A stale Arrange write keeps its chooser and destination, role and label,
  explains that the edit was not saved, and reloads the latest flow. Retrying
  requires an explicit submit against that revision; there is no optimistic edit.
  Failed writes remain visible and can be deliberately retried. Run stays the
  primary action and uses the real run route.
- Agent and task tip targets are supported, including both tasks in a file
  overlap tip. A block target marks its Arrange room. The core currently emits
  no room targets: a live room marker needs a `room` tip subject and an Advisor
  rule that produces it. Room tip targets are explicitly deferred by the Floor
  review; no marker is invented from room membership.
- The shared task chat is used in the side sheet, including permission answers,
  the composer and inspector. Reopening a chat refreshes its items because a
  closed chat no longer watches the session. Deleting from the sheet closes it
  onto the Floor; closing after its review chip disappears returns focus to a
  remaining dot, or the title switch when no dot remains.
- Flows is merged: Arrange reuses `RunFlowDialog`, including its race-count
  notice and pending guards. Run opens the created run. Floor and Flows share
  `TaskChatSheet`, preserving task selection and historical conversation views.
  Graph validation, revisions and conflict reload have one implementation.

As built (assembly/main integration): Floor gives assembly parts their agents' desks;
the sessionless integration card appears in the review stack without an invented
desk. Its review sheet reuses Integration, and Back closes the sheet and returns
focus to the card.

### Project

- Opened from the project switcher ("Project notes") and the palette. One
  720 px column with the project name as the title.
- **Notes** are rows grouped by kind: Facts, Decisions, Cautions, Parts. A row
  shows the title, the first file it refers to and, when stale, a muted "may
  be outdated" — never a warning colour. Clicking opens the note in a sheet:
  the text, its files as links, which task wrote it, and Edit and Delete.
- The primary action is "Add note". Search is the only filter.
- Empty state: "No notes yet. Agents add them as they work." with "Add note".
- The map of the project will be a second view here (Notes | Map); until it
  exists there is no switch.

As built (advisor-ui):

- The project page is `/projects/:id`, with Notes, Settings, and Rules and
  limits tabs. These tabs expose the configuration requested for this stream;
  there is still no Map tab. The content is 720 px wide inside its padding.
- Settings reuses the project form and `CommandField`. Copy-file patterns are
  one per line. The approved project file, its source, and any pending review
  appear below the form. The older Settings → Projects detail links here.
- An agent note's file opens `/tasks/:id?view=changes&file=…`; that file expands
  when it is part of the task's diff. Other notes offer a copyable relative
  path. Files absent from the diff are not claimed to have changes.
- Add note is create-only in the core, including agent writes. Editing and
  deleting send the revision the user opened; stale writes return the core's
  refusal and retain the draft.
- Note sheets truncate their header title and repeat the full title wrapped in
  the body. After a configuration review leaves, focus returns to the Project
  file heading through `useKeepFocus`.

### Advisor

- One 720 px column, like Home. The only control is the period: 7 days |
  30 days.
- **Numbers.** One row of plain figures: Waited for you, In review now,
  Checks passed first time, Tokens per finished task. Each has a `?` saying
  how it is counted; a figure the engines did not report shows "—". No
  charts.
- **Tips**, most serious first. A tip is one row: a sentence that states the
  number ("Tasks waited for you 3 h 10 m this week, mostly for permission to
  run tests"), the agent or project it is about, and one button named after
  what it does ("Set to Work freely", "Open check command"). The row menu has
  "Dismiss for a week" and "How this is counted". A warning tip has the 2 px
  warning border on the left.
- Applying a change shows a toast with Undo.
- Empty states: "Not enough finished work yet" (tips need about five finished
  tasks) and "Nothing to fix".

As built (advisor-ui):

- The period is the only view control. Figures wrap into two columns on small
  screens. Counting definitions and missing-usage explanations are in `?`
  popovers; the core's tips retain their severity order.
- Only Set to Work freely changes configuration. Its Undo calls the exact
  agent PATCH route with the previous autonomy returned by the core. The other tip kinds navigate to their
  named destination and offer no Undo because the core performs no mutation.
- A project can show a current overlap or backlog tip before five tasks
  finish; the insufficient-history sentence remains visible, as the core
  returns those tips independently of `enoughData`.
- The Advisor and rule editor use the same engine limitation sentence as the
  core's task notice. The sidebar count reflects the current project's
  seven-day tips.

### Agents

- A grid of agent cards: avatar tile, name, engine glyph and model on the
  second line. "New agent" is the primary action.
- The editor opens as a right sheet: name, colour, engine, model, autonomy
  ("Ask first" / "Work freely", with a `?`), instructions. Codex on the
  command line offers a middle option, "Edit workspace". It leaves changes
  for review. Switching to another engine without that mode restores
  "Ask first". Engine-specific
  modes sit under "Advanced".
- The sheet has a Record section: finished tasks, checks passed first time,
  median turn time, tokens per finished task ("—" where the engine reports no
  usage). When the advisor finds the record good enough, one line — "Ready to
  work freely" — with the button.

As built (ui-rooms), and why it differs:

- Updated by advisor-ui: the sheet now includes the 30-day Record section
  and the core-backed Work freely action when eligible. Dismissal is shared
  with Advisor.
- No effort field and no sign-in state yet. Main now reports both (an
  engine's `status.loggedIn` and `notice`; efforts as `modes` with
  `modeSupport` for exec engines), but the editor does not show them: a
  follow-up for this screen. The editor shows an engine that is not
  installed, or that reported a problem, in the engine list
  (" — not installed") and in a notice under it with the fix and "Check
  again".
- A card's third line says how freely the agent works ("Asks first" /
  "Read-only" / "Edits workspace" / "Works freely") and how many tasks it has, and warns when its engine is not
  set up.
- Model: an engine lists its models after its first task. Until then the
  field reads "The engine's default" and says so. A stored model the engine
  no longer lists stays selectable, marked "(no longer listed)". Mode, under
  Advanced, appears only when the engine lists modes.
- Delete asks first and says what the core does: "Its tasks keep their
  history. To start one again, choose another agent on the task's page.", and
  "It is the default agent; new tasks will need another one." when it is.
- Closing the sheet with unsaved edits asks "Discard changes?" first (the
  shared `ConfirmDialog` in `ui/confirm-dialog.tsx`).
- If the agent is changed in another window while the sheet is open, a bar
  says so with Reload, which keeps the fields you changed. Saving sends only
  those fields with the opened revision. A stale save refreshes state, retains
  the draft and offers Reload without retrying.
- A name clash is the core's to judge (its 409 is shown on the field): the
  core folds case for ASCII only, so a client check would refuse names the
  core accepts.
- The palette has "New room" and "New agent"; an agent in the palette opens
  its editor (`/agents?agent=<id>`). `/agents?new=1` opens a new agent, for
  the Board's New task dialog to link to.

### Settings

- A section list on the left: General (theme), Engines (installed, version,
  how to install, custom engines), Projects (path, setup command, check
  command — each with a `?`), Connections (external MCP servers), About.
- Rows are 56 px with a one-line description; destructive actions are in a
  row menu and ask for confirmation.
- Settings is a page, not a dialog. One concern per section; preferences and
  maintenance tools are never mixed. Each kind of thing (agents, flows,
  projects) has exactly one list in the app.
- **Rules and limits** (per project). Limits are a short list of numbers, the
  default shown as the placeholder. A permission rule is a row that reads as a
  sentence — "Mira · may run · bun test · without asking" — built from three
  pickers; there is no syntax to learn. A line at the top says whether the
  project file in the repository is the source and offers "Save to
  repository" when it is not. A changed project file is reviewed in the Inbox
  as plain rows: what was, what will be.

**As built** (`src/web/features/settings/`, `/settings?section=…&project=<id>`).
Where the screen differs from the above, and why:

- Sections are General, Engines, Connections, Projects and GitHub. There is no
  About section: the version is a row in General. Project Rules and limits live
  on the Project page, reached from the project switcher, board menu, palette
  and Settings → Projects.
- As built (install): General also has **Start at login**, using the existing
  setting row and switch. It reads the OS startup state from the core, shows
  loading and retry states, and names changed files after saving. It is a
  machine preference shared with the CLI, so it is not stored in the browser.
- General shows a **default agent**, not a default engine: the core keeps only
  `defaultAgentId`, and a new task takes the agent of the last task first.
  The data folder row shows the folder the core reports in `GET /api/state`.
- Notifications are off until turned on, and kept per browser like the theme,
  since the browser's permission is per browser too. A blocked or missing
  permission disables the switch and says how to fix it. When enabled,
  a second switch, **Ready for review**, adds background notifications for
  completed top-level work. It starts off and never adds in-app toasts.
- As built (install, lazy adapters): Engine details and blocked Tasks share an
  adapter notice with estimated size, Download, per-file byte progress and Retry.
  The engine row says Adapter needed / Downloading adapter / Download failed.
  These states use existing buttons, borders and semantic text tokens; task
  creation never starts the download. The notice replaces CLI install advice
  while the adapter is missing, because it needs a different action.
- As built (accounts, P60/U14/U18): Engines use compact rows containing the
  name, account, status and one Manage/Set up action. Details open in a dialog
  so six default engines and additional accounts can be scanned at 390 px.
  Installation commands and driver mechanics use disclosures; commands use
  read-only `CommandField` with `CopyButton`, and prose uses inline code without
  copy icons separating punctuation. Status problems and capability restrictions
  remain beside the relevant choice inside details.
- Add engine offers Another account and Custom engine. Named accounts have a
  name, optional executable path, private configuration folder and account-specific
  sign-in instructions. Account edit/delete and driver writes share the guarded
  action lock and configuration revisions. A stale account edit keeps its draft;
  Reload shows the latest saved name/executable before an explicit save. Removal
  preserves the folder and is refused while an Agent or Session uses the account.
  As built (accounts review): the refusal names dependent Agents and Task/Setup
  Sessions. Invalid or shared account folders show a restore-or-change-account
  error. Renaming keeps the executable unless explicitly changed.
- Engine model lists and the Agent editor share `ModelDiscovery`: unknown-model
  feedback, a short Hint explaining discovery/defaults, and Refresh models.
  Curated exec lists are labeled Suggested models. Errors remain visible with
  retry; a delayed request answer cannot overwrite a newer live engine check.
  As built (accounts review): failed exec discovery keeps the last reported
  models and shows the retryable problem beside them; it never relabels that
  failure as a successful refresh of suggested models.
  The Agent engine picker lists each named account and uses its base engine glyph.
  These updates supersede the earlier first-task-only Agent model note above.
- `ui/field.tsx` extends the existing CommandField with a read-only copy mode.
  Editable setup/check fields keep their multiline-paste guard. Account command
  paths and quoted login instructions fit the control and copy in full even
  when the visible input scrolls horizontally.
- Connections reach every agent whose engine can use them: the core has no
  per-agent list. The engines whose agents don't all get connections are
  named above the list, and the rows and the dialog say the same. The list is
  read again whenever the section opens (no live frame carries connections).
- A project's isolation is shown, not set: the core decides it from whether
  the folder is a git repository; a repository with no commits is told to
  commit once first. Saving sends only the fields changed here, diffed against
  what the form was filled from; a change from another window is followed
  when nothing was edited, and named with a Reload offer when something was.
  Remove is in the row menu as specified; the core decides whether the project
  can go, and its refusal shows under the button.
- Core messages (hints, notices, problems) are rendered through `InlineCode`,
  which shows each `` `command` `` as code with a copy button.
- The off track of a switch has its own token, `--control-off`, at 3:1
  against every surface; `--border` was too faint for a control.
- As built (v0.1.0): at 390 px Settings navigation wraps above the section;
  the shell and dialogs fit the viewport.
- **GitHub** says where the next pull request takes its token from ("Using
  gh's sign-in", "Using a saved token", "Not signed in", with what to run) and
  takes a token in a write-only field: once saved it is never shown again, and
  Forget asks first. In a narrow window the field takes the row and the
  buttons wrap below it. A `?` says which permissions a token needs; one line says
  that a fork's origin opens the pull request inside the fork.

As built (advisor-ui, project configuration):

- Permission rules use a sheet with Agent, Action and Decision pickers, file
  pattern, and separate program/argument inputs. Rows reuse the core's plain
  descriptions and preserve first-match order; their menus edit, move or
  delete. Warnings name engines used by the crew, rather than every installed
  engine. Limits show defaults as placeholders and the check timeout in seconds.
- Configuration reviews share one component between the Project page and the
  Inbox's Configuration changes to review group. It shows the core's Now /
  After approving rows. Invalid files offer only Reject; deletions offer
  Confirm deletion / Keep the approved version. A changed hash cannot be
  approved using a stale review.
- The core has no file watcher. Reviews refresh every 30 seconds while the
  app is active, on focus/entry, and after project events; Read file again is
  available on the Project page. A rejected file stays visible as rejected.
- These views fit 390 px using the responsive sidebar, stacked review values
  and full-width sheets. Settings saves preserve fields outside the form by
  sending the opened configuration's revision with the core's replacement.
  The core checks it atomically, so another writer's changes cannot be lost.

## 6. Help system

- `Hint`: a 14 px `?` button that opens a popover with at most three short
  sentences and an optional "Learn more" link. Used next to section headings
  and non-obvious settings, never next to every field.
- `Term`: a dotted-underline word with a tooltip, for vocabulary (engine,
  autonomy, room, block, check gate).
- Tooltips on every icon-only control, with the shortcut when there is one.
- A disabled control says why in its tooltip.
- Copy: sentence case, verbs on buttons, no exclamation marks, no product
  jargon on the main surfaces. "Engine" appears only in Agents and Settings.

## 7. States every view must have

Loading (a skeleton of the real layout, not a spinner in the middle), empty
(a headline, at most one sentence, two ways in), error (what happened and one
action that helps), and long content (titles truncate with a tooltip, lists
virtualise or page). Errors from the core are shown in the user's terms, with
the raw message available under "Details".

## 8. Checklist for a UI change

- Uses tokens and the primitives in `src/web/ui`; no raw colours, no one-off
  spacing.
- One primary action; everything else in a menu.
- No paragraph of help text on screen.
- Dark and light both checked at 1440 × 900 and 1024 × 700.
- Reachable and operable from the keyboard; visible focus; `Escape` closes the
  topmost layer and returns focus.
- Reduced motion respected.
- Empty, loading and error states present.
- **Clarity test.** Someone who has never seen the app looks at the screen for
  five seconds and can say what it is for and what the main button does.
  Before a wave is accepted, a reviewer who has not read this document is
  shown a screenshot of every screen with real-looking data and asked those
  two questions. A screen that fails is reworked, not explained with more
  text.
- The component preview (`/__preview`, development builds only) is a parts
  shelf for contributors. It is not a screen of the product.

### As built (crew)

- **New task** accepts a single Claude Code or Codex transcript from a file
  picker. The editable excerpt shows its source and a clipping hint when needed.
  Remove chat discards it. Duplicate imports offer **Open existing task**.
  The prompt remains separate and required.
- **Link other projects** appears for a standalone isolated Task using the
  current branch. It lists additional Projects up to five total. The primary
  action shows the count. Each Board card shows the group size. On a Task,
  **Linked projects** is collapsible and shows completion, attention, status,
  checks and pull requests. Each link opens that Project's Task.
- **QuotaNotice** appears under the Task header when a fresh report reaches
  80%. Show the engine, meter, percentage, report age and available reset time.
  Dismissal lasts for the reported window in this tab, or just the current report
  when the reset is unknown. **Change agent** opens the launch dialog with the
  Agent picker visible. Only an explicit confirmation changes the next run.

- Task Details, the header and composer use retained Session launch settings.
  Before first run they follow the Agent. The launch dialog shows engine,
  driver, requested and negotiated model/mode, effective autonomy, instructions
  and skills. A command-line Agent configured to ask first shows **Read-only**
  on Home, in the picker and on the Task. The Task header shows access and
  driver first. Unknown effective values in the dialog say unknown; changed defaults are separate. Its explicit next-run action
  previews the new settings, preserves history and starts a new Session.
  **Handoff context** starts empty. **Use last reply** copies the latest loaded
  top-level Agent reply for this Session into an editable field. Cancel clears
  the draft. The confirmation lists what goes to the new Agent.
  Between turns the same dialog offers another Agent without requiring deletion.
- The header puts the launch chip beside task status instead of repeating
  project and branch metadata. Long chips truncate with the full value on hover;
  the dialog and Details wrap complete values for review.
- The empty Board offers New task even with no Agents, so a first Agent can
  be created in place. One searchable Agent picker serves New task, the pre-start composer, Flow
  template roles and block settings. Options show engine/model/autonomy/readiness.
  Details opens the same summary; New agent opens the existing editor in place
  and returns to the preserved draft with the created Agent selected.
- Mode/Effort is adjacent to Model, replacing the generic Advanced disclosure.
  Unsupported controls remain absent. Autonomy uses the Settings capability
  wording, including read-only Ask first for command-line drivers.
- Agent menus add Duplicate: an unused copy name, settings, instructions and
  skills, with no task duplication. The editor includes discovered and manually
  named skills and identifies unsupported engines. Agent instructions in chat
  are a collapsed block, never the raw wrapper tags.
- Agents and Flows add an outlined Share menu. Export selects Agents and Flows,
  shows required dependencies and offers Copy or Download file. Import accepts
  one file, drop or paste, shows full expandable text/graph details, engine
  mapping, final names and warnings, and requires Confirm import. Cancel writes
  nothing; a changed fingerprint requires Preview again. The footer stays
  outside the scrolling review at 390 px. A persistent third-party note and every
  Flow command remain outside collapsed details, using read-only `CommandField`.
  Failed previews offer Retry; replacing nonempty input by file or drop asks
  before discarding the input and mapping. Mapping offers only compatible kinds,
  with visible readiness, unknown-model and unknown-skill warnings. Lost answers
  keep a visible warning and block confirmation until the attempted plan is
  reconciled. No third-party text is rendered as HTML.
- Agent edits and deletes are revision checked. A stale save keeps the draft
  and offers Reload; deletion reloads the shown Agent before another attempt.
  These replace the earlier assumption that a partial patch alone protects
  concurrent edits. New task drafts survive inline creation and reloads in
  per-tab sessionStorage, as described in the history implementation below.
## As built — history

- **Board, sidebar and task hover.** A small ink dot means new agent messages,
  independent of the amber attention edge or status glyph. Opening a visible
  chat clears it; the card menu offers Mark as unread once there is output.
  The shared task hover content contains the same marker and “New messages”
  label; the implemented Floor also uses this shared hover content. The dot does
  not pulse or show a count.
  A cached conversation acknowledges output only after its current HTTP refresh
  succeeds. Live frames keep rendering during a failed refresh, while the refresh
  error and Try again remain visible and the unread marker remains set.
- **Archived.** Project menu → Archived tasks opens `/board/archived`, scoped
  to the current project. Search matches title and prompt; rows show title,
  status and Restore, with 50 rows per page. Board is the return action. This
  replaces the planned column-menu archive view because archive is independent
  of current task status. Loading, empty, no-match, load failure and per-row
  restore refusal have distinct states. A refused stale restore offers Reload
  archived tasks; the action is never automatically retried. An occupied folder
  refusal explains moving the files or recovering the original folder, with
  the saved path rendered through `InlineCode`.
- **Find.** Cmd/Ctrl+F focuses Board's filter or opens task history search.
  Task More actions also offers Find in conversation. Nested dialogs and menus
  keep the shortcut. Search returns one result per matching message, newest
  first; next/previous (Enter/Shift+Enter in the input) load its surrounding
  messages, open collapsed content and outline the matching block. The count
  has a plus while more results remain. This adds retrieval beyond browser Find,
  which only sees rendered messages. A separate bounded window prevents gaps
  in the live transcript. Back to latest and Escape close search. Result jumps
  scroll the conversation only, preserving the header at phone widths. Reopening
  refetches results and context; live item changes refresh both without waiting
  for the stream to stop.
- **Failure triage.** Inbox and board cards show the core's safe one-line
  summary, retaining Open and Retry. Recognized failures have actionable
  explanations; an unknown error directs the user to the task. Raw error
  excerpts are deliberately excluded from these surfaces because they can
  contain credentials. Checks that cannot start retain a fixed safe recovery
  summary so the Checks panel can open and show its recovery alert.
- **New task draft.** One draft per tab survives reloads in sessionStorage.
  Tabs never seed or overwrite each other's draft; old shared copies are
  discarded. Chat excerpts and linked Project selections are never saved.
  Clearing the draft updates all
  copies owned by that tab, and a successful create clears it. If storage is
  unavailable, a single error toast tells the user to
  keep the tab open or copy the prompt. The draft remains in memory.

History views are exercised in both themes at 1440 × 900, 1024 × 700 and
390 × 844. No additional primary action or new color token was introduced.

## As built — UI audit fixes

- Dialogs constrain their grid track, wrap long text and footer actions, and
  scroll within the viewport. Long project paths stay complete in confirmations.
- Below 1280 px, room members use the shared Sheet with Close, Escape and focus
  return. Room and task desktop panel preferences never open a narrow sheet on
  resize; narrow panels open only by explicit action or a task Changes link.
  Room member removal stays hidden until the core supports it.
- Below 768 px, Board shows a wrapping status selector with counts and one
  column, initially Needs you. Working and every other status remain reachable
  without sideways scrolling. Task titles get two lines and Details moves into
  More actions, leaving the primary action visible. Crew's desktop hierarchy
  already keeps branch and project metadata out of the header.
- Connections ask before discarding an edited draft on dismissal. Notes invite
  the first project decision and show one accessible title in the reader.
- The shortcut reference includes task details, composing, stopping and answers;
  its wording distinguishes single-key and contextual shortcuts.

## As built — composer

- When sending is blocked, Enter and **Save for later** save the draft
  locally. A question has its own answer field. Once delivery is possible,
  Enter follows **Send** or **Queue** and the bookmark still saves locally.
  **Saved messages** shows the count and manual delivery controls when a
  message exists. Launch never sends these messages. Each can be edited,
  deleted or sent individually. Reordering appears for two or more messages.
  Delivery review keeps this draft/save path available while blocking sends; its
  request card offers only Resend and Discard, with no free-text answer.
  Archived tasks show the saved text without mutation controls.
- Every saved-message action carries the collection revision. Conflicts reload
  the current collection and retain the edit; accepting the latest revision is an
  explicit action. An edit deleted elsewhere can be saved as a new message.
- The shared reference field is used for messages, saved-message edits and diff
  feedback. Its combobox supports arrows, Enter, Escape and Tab to descend into
  folders, including quoted names with spaces. Verified references are highlighted;
  unresolved references have a quiet advisory and remain sendable as typed.
- Changes offers Expand diff. It uses the available width on both desktop and
  phone; each diff scrolls horizontally inside its own bounds. Click or keyboard
  activate a line to select it; Shift-click extends across files. The inline
  composer sends or saves labelled, fenced snippets. Separate ranges keep their
  own old/new line numbers. A changed diff requires selecting again, keeping the
  typed message, so newly changed code is never silently substituted.
- This replaces the previously deferred line-comment system with an ordinary
  message containing selected lines: one send/save path, without a second comment
  backend. File disclosures still offer the narrow review path.
- Git beside Changes shows the branch, ahead/behind counts and separate tracked
  uncommitted/untracked counts in words. Without a remote branch, ahead is labelled
  "of base". Counts refresh on entry, when the displayed diff changes, and after
  every completed turn, including turns followed immediately by queued work.

## As built — integration polish

- Flow-template load failures keep Try again visible and focused during a
  background refresh. A successful read replaces it with the Agent choices.
- Cut-off names, paths and titles use the shared `Truncated` tooltip, including
  two-line mobile titles. Settings renders core command spans directly through
  `InlineCode`, retaining copy controls and punctuation spacing.
- Task chat subscribes before its initial history read, including before the first
  Session exists. Reloading still preserves drafts and saved messages. Composer’s
  Saved for later behavior supersedes the old “send when it starts” backlog item;
  it does not reintroduce an automatic send.
- Git refreshes when either the displayed file list or diff changes, including
  binary-only changes. A refresh requested during another Git action runs after
  that action settles. Entry refresh and explicit retry remain available.

## As built — browser compatibility

- Shared buttons focus their activating control on browser-generated clicks
  before changing the UI. Programmatic clicks leave focus to the action so a
  rejected competing action cannot steal it during refusal recovery. Safari
  does not focus buttons on mouse clicks, so dialogs and sheets otherwise lose
  their return target and removed rows cannot preserve the user's place. This
  keeps the existing focus-return contract consistent across browsers; layout
  and tokens are unchanged.
- New task, Add project, Add engine and Account dialogs let Radix focus the
  first control on opening. React's `autoFocus` runs before Radix can record
  the opener, losing the return target when the dialog closes.
- A dialog opened from a dropdown item returns focus to the menu's trigger,
  since the item disappears when the menu's exit animation finishes.

## As built — composer2

- Composer adds compact Prompts, History and Skills & commands controls. They
  use existing dialogs and rows, with Send remaining the primary action.
  Prompts is also available in New task. Saving a reusable prompt is distinct
  from Save for later. Prompt edit conflicts keep the draft and show the latest
  saved text before the user explicitly adopts its revision.
- Slash suggestions share the reference field's keyboard list: arrows select,
  Enter/Tab insert and Escape dismisses. The capability picker includes discovered
  skills, supported configured MCP connections and reported plugin commands.
  It never substitutes a fabricated list when an engine reports nothing.
- Paste, drop on the message field, or Attach files uploads into the task folder.
  Chips expose Open, Reveal and Remove; image previews and text/download views
  share the file dialog. Files remain on disk after removing a draft reference
  so older conversations keep working. Upload refusals preserve the draft.
- Transcript file links render compact tiles with Open/Reveal; Markdown file
  counts and tool-resource cards make delivered files visible. Local raster
  images render inline. Remote HTTPS images stay behind Load remote image to
  preserve the existing privacy boundary. HTML/SVG never execute in previews.
- Selected transcript text offers Quote selection. Quotes, saved prompts,
  capabilities and earlier messages insert into the draft; Send stays explicit.
  Sent history contains user wording, without launch instructions or internal
  preambles. Paged history supports long conversations.
- Compaction is a quiet Context compacted line with a closed Compaction summary
  disclosure. In-progress, failed and cancelled events use their actual status.
  These changes extend the previous task-chat specification using existing
  tokens and primitives; no new color or primary action was introduced.
- Build-phase verification used the fake engine in Chrome through native
  accessibility controls on ports 4872/5372. No Playwright, production build or
  screenshot set was run. Theme/viewport visual sweeps remain for integration.

## As built — workgit

- New task adds a base-branch picker and a reuse-existing-branch switch under
  separate-copy isolation. Both use the existing branch endpoint and per-tab draft.
  An optional GitHub issue number supplies PR closing text without guessing intent.
- Project settings adds a branch-template field with a live example and a Hint.
  It uses the existing template rather than introducing a second naming system;
  revision conflicts retain the edit and require an explicit rebase or reset.
- Worktrees is a sidebar destination (`G W`). Compact, wrapping rows show the
  task/project, branch, folder, size and state. Task links, reveal and copy actions
  reuse the shared kit. Only removable orphaned rows offer a confirmation dialog.
  Detached or external worktrees are listed but cannot be removed here.
- Add project offers Existing folder and Clone repository. Clone status and
  Cancel remain available when the dialog is reopened or the browser reloads.
  Errors retain partial folders and say how to proceed. Explanation is opt-in.
- A real plan-approval request shows its text in the existing warning request
  card, with explicit Approve plan and Reject plan actions. Read-only progress
  plans keep the existing compact plan presentation.
- Native subagents appear as underlined task conversation tabs only when reported
  by the engine. Their conversations are read-only except for pending permission
  answers; the Main tab keeps the task composer. Metadata updates do not add noise
  to the main conversation.
- Build-phase verification used targeted unit tests, typecheck and lint, plus a
  native Chrome check against the fake engine on ports 5837–5839. No Playwright,
  screenshot sets, full check or production build were run in this phase.

## As built — app settings and CLI

- General adds Font size with the existing Select and SettingRow. Cmd/Ctrl +, − and 0
  change/reset the browser-persisted 80–150% type scale; layout dimensions stay fixed.
- Maintenance is a separate section so retention and compaction are separate from
  appearance/defaults. Archived history accepts a day count or `off`; its Hint explains
  the permanent tool-output reduction. Off is the default to avoid surprise data loss.
  Compact database shows current/reclaimable sizes and a confirmation with estimated
  final size. It explains the temporary pause and refuses while work is running.
- Engine details add Enabled for new turns and Account quota. Disabled is a neutral
  badge, existing turns finish, and disabled engines cannot be selected for a new agent.
  Quota uses provider labels, reported values/windows/reset timestamps and the last
  report time. Missing data is stated plainly; no percentages or reset times are inferred.
- Browser exercise (fake engine, ports 6857/6859): keyboard scale/reset and reload
  persistence, dark/light selection, retention save, compact preview/execute, engine
  disable/enable and reported quota. No Playwright or screenshot sets in build phase.

## As built — release gaps

- Board cards for independent, idle single tasks can be dragged to Done, including
  its collapsed rail. The core's Mark done action checks the displayed revision;
  a refusal leaves the card in place and reloads state. Other columns are not drop
  targets: starting work retains the explicit Start action. The existing keyboard
  menu ("." or Shift+F10) provides Mark done and Archive, including on mobile.
- Proposal rows retain their compact Review disclosure and add Edit for names,
  task titles/prompts/base branches/start flags, agent model/mode/instructions/autonomy,
  project paths/commands, and connection URLs/commands/existing arguments. Captured
  object references and flow graphs stay in Review. Up/down buttons reorder rows;
  unchecking removes a row from the applied plan. The core rejects invalid dependency
  order without creating anything. Draft fields and order stay local until Create,
  and apply sends the displayed proposal revision. The editor uses existing form
  controls and design tokens; there is no separate save action.

## As built — issue tasks and provider recovery

New task has an optional GitHub issue URL and secondary Import button. An import
prefills editable Title, Type and Prompt; importing disables submission and
prompt editing, errors stay by the URL, and the draft retains provenance across
closing/reopening. Changing project or URL requires another import. The task
header offers View issue, and Details includes Type. These additions keep the
existing dialog, fields and responsive two-column-to-one-column form layout.

A provider-limited task keeps the existing Failed status and Continue action.
A compact strip below its header shows the resume date, countdown and attempt
count, with Cancel auto-resume. It says "Configured delay; engine gave no reset
time" when needed. Persisted status lines explain scheduling, firing,
cancellation and giving up. Settings → General adds the auto-resume switch and
an explicit Save for the fallback delay, using existing rows and error/loading
states. No new status color or page is introduced.

## As built — final integration verification

- New task opens with the prompt focused; the optional issue URL does not take
  initial focus. Add project opens on Folder (or Repository URL when restoring
  the clone form). Focusing leaves the dialog title in view on a phone.
- The first prompt appears before engine launch negotiation finishes. During
  that interval, Enter saves the draft; queuing becomes available when the
  negotiated launch is reported. Changing an agent temporarily disables the
  composer until the selected agent is stored. Existing revision checks remain.
- Quoting clips the native selection to the conversation. Chromium and WebKit
  can extend a whole-paragraph selection into the composer; outside text is
  excluded from the quote.
- The issue importer and manual PR closing reference have distinct labels:
  GitHub issue URL and GitHub issue number. Imported issue provenance takes
  precedence over the manual number when both are present.

## As built — flow extensions (flowsplus)

Subflow and Switch join the existing block palette and use its glyph tiles,
320 px settings panel and responsive sheet. A subflow picks a saved flow and
provides an Open flow link. Switch cases reuse the three-picker predicate
editor, ordered first match followed by `default`. Agent-producing blocks have
compact named output-field rows with a scalar type picker; critics/judges keep
their existing completion contracts.

The Run dialog adds optional token and minute limits. Unsupported token usage
is explained beside its disabled field. Budget holds say **Budget reached** in
warning styling, with revision-guarded Retry to raise a reached limit and Stop.
The run's side panel shows reported token totals (marked incomplete when any
report is missing) and raised limits. These controls extend the original run
specification to bound unattended work, without adding a new screen.

## As built — Git hosting (stream/providers)

- Settings → Git hosting replaces the GitHub-only section. Compact host rows show
  saved-token state and Connect/Replace/Forget. Add GitLab host opens the same
  labelled form for a self-hosted instance. Bitbucket adds Atlassian email; tokens
  stay write-only. Permission details live in the existing Hint. Existing spacing,
  design tokens, setting rows and confirmation dialogs are reused.
- GitLab task actions say Open merge request and status badges say MR. The issue
  importer now says Issue URL and accepts GitHub and GitLab; retired Bitbucket issue
  URLs explain the upstream removal. All requests retain the open-in-browser link.
- The request dialog shows the upstream repository before submission. One guarded
  core operation pushes if needed and creates the request, replacing the old two
  separately submitted steps so stale consent is checked before either side effect.
  Progress stays indeterminate until the result is known. Conflicts keep edited
  fields and require explicit review of the refreshed destination and revision.
- Native Chrome accessibility interaction checked host rows, self-hosted GitLab
  validation and the Bitbucket form with the fake engine on ports 5847/5849. No
  Playwright or screenshot sets were run; full visual/theme/viewport verification
  remains for the integration phase.

## As built — terminal UI

The terminal is a keyboard-first companion to the browser. It uses the same
status labels and glyphs, with `!` for attention, `•` for unread output and an
inverse row for selection. It inherits terminal foreground/background instead
of translating CSS colours into a fixed palette; this keeps light and dark
terminal themes usable without guessing their backgrounds. No animations.

At 90 columns and above, the task list sits beside live output. Below that,
Tab switches between list and output; Enter opens output or expands a flow's
steps. Below 24 columns or 10 rows, it asks for a larger terminal and permits
exit. Long output and help scroll with Page Up/Down; `[` pages older history.
The footer provides shortcuts and visible loading/errors; `?` opens full help.

`m` opens a draft for the selected task, `g` opens the first loaded pending
question/permission, and Escape returns to the list/output without losing the
draft. Arrows choose @/command suggestions; Tab inserts, Enter submits. Permission
options require a number and Enter, with no preselected approval. Full request
and plan content can be scrolled before answering. `s` follows Start/Stop, `r`
continues failed/interrupted work and `x` cancels through the same Stop API as
the CLI. Flow approvals and retries use the browser or `vataha flows`. Task creation remains
available through the browser and `vataha add`.

## As built — final extension verification

PR validation keeps focus on the invalid field after the request finishes and the
fields are enabled again. Form-level failures focus the submit action. This restores
the established keyboard behavior; Git hosting's labels and revision guards remain.

A closing dialog, sheet or palette preserves focus moved to another control before
Radix's deferred close callback. With no new focus target, it still returns to its
opener. The failing-first layer regression covers this in all three browsers.

## Flow review and import

- Home offers **Start a new task** when an enabled engine is ready for tasks
  but no engine supports setup chat. The assistant stays disabled and links
  to Engines. Existing setup conversations and drafts stay available.
- The Flow run footer offers **Pause after step** while a block with successors
  runs. **Cancel pause** withdraws it. **Resume** appears at the next boundary.
  A pause retains the active wall-clock budget.
- At an eligible gate, expand the previous Agent result, enter review instructions
  and choose **Request changes**. This returns to the same gate after rework.
  A new decision clears the previous note. **Approve** stays the primary action.
  Review and Timeline expose structured output fields with **Copy output as JSON**.
  Approval and rework notes can be reopened in the timeline.
- The crew import dialog accepts portable v1/v2 files and offers **Import only
  agents from this file**. Changing the selection invalidates the preview.
  Nested exports contain standalone steps and include their required Agents.
