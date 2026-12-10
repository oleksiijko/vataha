# UI design brief: calm agent orchestrator

Source: 21 Mobbin web searches (screens + one flow search), December 2026. Every pattern below cites the screen it came from. Links are Mobbin URLs (reference-style, defined at the bottom). No Mobbin access error or AI usage notice was returned.

The goal: show only what the user needs in order to act. Explanations go behind a "?" or appear on hover. The app has to look calm in both dark and light themes.

---

## Principles

1. **One primary action per view, and it changes with state.** Zapier's step panel has one footer button, and while disabled it says what is missing: "To continue, choose an event" ([Zapier step panel][zapier-step]). Descript turns the composer's send button into "Approve plan" while the agent waits ([Descript approve plan][descript-approve]). Vercel shows one "Redeploy" on a failed build ([Vercel build failed][vercel-failed]). Rule: each screen has exactly one accent-filled button. Everything else is ghost or outline.
2. **Collapse agent work to one line per burst; expand on demand.** Obvious writes "Ran through 5 things ›" between paragraphs ([Obvious chat][obvious-chat]). Cursor's background agent writes "Listed 21 items in 4 directories, read 6 files, and used grep" ([Cursor agent flow][cursor-flow]). Emergent folds a sub-agent into "↪ 3 Testing Agent messages" ([Emergent chat][emergent-chat]). Rule: tool calls, thinking and sub-agents never render as full blocks by default.
3. **Metadata lives in the inspector, not on the card.** Linear's board card has three rows: id, status and title, one meta row ([Linear board][linear-board]). Everything else opens in a properties panel ([Linear board + properties][linear-board-props]). Rule: a task card shows at most 3 facts. The rest goes to the inspector or a hover card.
4. **Explanations are opt-in.** Mixpanel puts an (i) next to section headings only, never on every row ([Mixpanel settings][mixpanel-info]). Square marks a term with a dotted underline that shows a tooltip ([Square tooltip][square-tooltip]). Grammarly explains only the option that is currently selected, in one line under the control ([Grammarly set goals][grammarly-goals]).
5. **Colour means status; there is one accent.** Linear and Vercel are neutral greyscale with colour only on status glyphs and the primary button ([Vercel deployment][vercel-ok]). Rule: never colour icons, labels or harness names decoratively.
6. **Quiet frame, inset content, borders over shadows.** Linear, Railway and ElevenLabs place the content on a rounded inset panel over a sidebar-coloured window background ([ElevenLabs shell][elevenlabs-shell], [Railway shell][railway-shell]). Only popovers and dialogs get a shadow.
7. **An empty state offers exactly two ways in: build it yourself, or describe it.** n8n offers "Add first step…" or "Build with AI" ([n8n empty canvas][n8n-empty]). Copy.ai puts a "describe your workflow" composer under an empty canvas ([Copy.ai empty canvas][copyai-empty]). Langdock does the same for workflows ([Langdock create workflow][langdock-workflow]).
8. **Pickers live inside the composer as plain text.** Claude shows "Opus 4.6 Extended ▾" as text next to the send button and keeps everything else behind "+" ([Claude composer][claude-composer]). Notion and Dash do the same ([Notion composer][notion-composer], [Dash composer][dash-composer]). Rule: no form rows above the chat box.
9. **Attention is a queue, not a scatter of badges.** Linear's Inbox is one list. Each row has an unread dot, a title, a reason ("Overdue") and a time, and a count shows in the sidebar ([Linear inbox][linear-inbox]). Devin's session list gives each item one status line, such as "PR is ready" ([Devin command menu + sessions][devin-cmd]).
10. **Setup is progressive, shows progress and can be dismissed.** ManyChat offers "3 quick steps" with a progress bar. Finished steps are struck through, the next step is the only emphasised card and future steps are muted ([ManyChat setup][manychat-setup]). Searchable keeps a "Getting Started 1 of 6" card in the sidebar with an ×, so the user can dismiss it ([Searchable checklist][searchable-checklist]).

---

## Per surface

### 1. App shell & navigation

**Patterns to adopt**

- Inset content panel (radius 12, 1px border) on a window background that matches the sidebar, with an 8px gap to the window edges ([ElevenLabs shell][elevenlabs-shell], [Railway shell][railway-shell], [Linear board][linear-board]).
- Workspace/project switcher at the top of the sidebar, a few primary items, small uppercase group labels, and utilities pinned to the bottom ([Grok console][grok-sidebar], [Vapi sidebar][vapi-sidebar]).
- Group live work in the sidebar by state, not by type. Cursor uses "In Progress / Ready to open / Awaiting follow-up". Each row has a title and a "2m · model" meta line, plus a diff count ([Cursor agent flow][cursor-flow]).
- A count badge on Inbox only ([Linear inbox][linear-inbox]).

**Avoid**

- Vapi-style deep trees with three groups and "More" in each ([Vapi sidebar][vapi-sidebar]).
- Promo or upsell cards in the sidebar.
- Coloured section icons.

**Our screen**

- Regions: sidebar 232px, collapsible to a 52px icon rail with `[`. The main panel is inset. The inspector or thread panel is 400px on the right and opens only on demand.
- Sidebar, top to bottom:
  - Project switcher (folder name ▾).
  - Search `⌘K`.
  - Primary items: **Home** (setup chat), **Inbox** (count), **Board**, **Rooms**, **Blocks** (pipelines). That is five items, no more.
  - Group label "Active", listing running and waiting tasks in groups "Needs you / Running / Ready for review". Each row: status glyph, title (1 line), and a 12px meta line with agent and elapsed time. Rows only; no nested trees.
  - Bottom: Settings, and "?" (Help panel).
- Hidden: every per-task affordance, harness status and version info. These live in Settings or the inspector.
- Single primary action: **New task** (`⌘N`), a 32px button under the switcher.

### 2. Board

**Patterns to adopt**

- Column header: status glyph, name, count. "…" and "+" appear on hover only ([Linear board][linear-board]).
- Card, 3 rows: id/context line, then status glyph + title, then one meta row of small chips ([Linear board][linear-board]).
- Rarely used columns collapse into a "Hidden columns" rail on the right ([Linear hidden columns][linear-hidden-cols]).
- When filters hide items, a footer reads "1 issue hidden by filters · Clear filters" ([Linear board][linear-board]).
- Multi-select shows a floating bottom bar: "6 selected · ⌘ Actions" ([Linear selection bar][linear-selection]).
- Card properties are switched on and off in a Display popover with property chips, not shown by default ([Linear board + properties][linear-board-props]).

**Avoid**

- Badges for model, effort, worktree path, todo count and file count all on the card at once. That is the current overload.
- Always-visible per-card buttons.
- Coloured column backgrounds.

**Our screen**

- Columns visible by default: Backlog, Running, Needs you, Review, Done. Archived and rare states go to the hidden rail. Column width is 288px with a 12px gap, and the column background is transparent.
- Card: padding 12, radius 8, 1px border. Contents:
  - Row 1: status glyph (14px) + title, 13/20 medium, 2 lines max.
  - Row 2, 12px muted: harness glyph + agent/profile name · one context chip (pipeline "2/5", or branch, or todo "3/7"; pick the most relevant, never more than one) · right-aligned relative time.
  - Unread: a 6px accent dot replaces the time.
  - Needs you: a 2px amber left border, plus an amber "Answer" chip in place of the time.
- On hover: one icon button at the top right with the state's action (Run, Stop or Open). The card is never taller because of hover.
- Hover card after 600ms: model, effort, folder, branch, files sent.
- Single primary action: **New task** (header). Column "+" appears only on hover.

### 3. Agent chat (task transcript)

**Patterns to adopt**

- Tool bursts become one muted line with a check and a chevron, expanding inline ([Obvious chat][obvious-chat], [Cursor agent flow][cursor-flow]).
- "Thought for 3s" as one muted line. Each turn ends with a footer: "Worked for 12s · 11:18 AM · …" ([v0 chat][v0-chat]).
- Step checklists for plans: a check per item, a chevron for detail, and "Processing…" on the live step ([Lindy steps][lindy-steps]).
- Reasoning collapsed under a summary line with a duration; the tool chip shows "Using tool: name ✓ ⌄" ([Retool agent chat][retool-chat]).
- A sub-agent folds into "↪ 3 Testing Agent messages" ([Emergent chat][emergent-chat]).
- A long user prompt is clamped with "Show more" ([Obvious chat][obvious-chat]).
- A turn header with the model and "Ran for 46s", plus Checkpoint / View changes / Restore ([AI Studio chat][aistudio-chat]).
- Thinking steps can open in a side panel instead of inline ([Gemini thinking steps][gemini-thinking]).

**Avoid**

- Rendering each tool_use/tool_result as its own bordered block.
- Status lines interleaved with prose.
- Timestamps on every message.

**Our screen**

- Layout: one reading column, max-width 720px, centered. User messages are right-aligned bubbles (surface-2, radius 12, max 80% width, clamped at 8 lines). Agent prose is unbubbled, full width, 14/22.
- Between prose, each contiguous tool run becomes one 12px muted row: "Read 6 files · edited 2 · ran 3 commands ›". Expanding it shows rows of icon 14, verb and mono target. A failed tool turns its row danger and auto-expands that one row.
- Thinking: "Thought for 12s ›" (muted, italic body when expanded).
- Sub-agents: "↪ Explore agent · 14 steps ›", which opens its stream in the same column with a back link.
- Turn footer, on hover only: "Worked for 2m 13s · 11:18 · Copy · ⋯".
- Header (48px): title (14 semibold), then 12px mono muted "folder › branch". Right side: the single state action (Stop while running, **Review changes** when done) and "⋯".
- Hidden: run list, per-run status badges, permission-mode chips, usage chips. Usage lives in "⋯ › Details".

### 4. Composer

**Patterns to adopt**

- One "+" menu for attachments, screenshots, project/folder references, connectors and research, with a check on toggles. The model sits as plain text by the send button ([Claude composer][claude-composer], [ChatGPT composer][chatgpt-composer]).
- The model menu shows one-line descriptions and an "Auto/Best" option at the top ([Dash composer][dash-composer], [Notion composer][notion-composer]).
- Attachments render as chips above the text; one active-tool chip sits in the bottom row ([Langdock composer][langdock-composer], [Productboard composer][productboard-composer]).
- Mode as a small chip ("Normal ▾"). Repository and environment context goes on a muted line under the box ([Devin home][devin-home]).

**Avoid**

- Gemini/Slack-style formatting toolbars.
- Showing mode, model and effort as three separate selects.
- Sparkle buttons.

**Our screen**

- Box: radius 12, 1px border, min-height 52px, grows to 40% of the viewport. The placeholder names the target: "Message Claude in agetor/…" or "Message room or @agent".
- Bottom row, left: "+" (Attach files, Add folder, Skills, MCP, Prompts). Bottom row, right:
  - Plain-text "Claude · Opus ▾". One menu holds agent, model and effort, with one-line descriptions.
  - The mode chip appears only when the mode differs from the harness default.
  - Send (32px accent circle). It becomes Stop (square) while running, and the answer button ("Approve", "Send answer") while a question is pending.
- `@` opens the file mention list and `/` opens commands. "Save for later" moves to `⌥↵` and the "+" menu.
- Single primary action: Send.

### 5. Rooms (multi-agent channel)

**Patterns to adopt**

- Slack channel rows: avatar, name, time, with consecutive messages grouped. A sticky date pill, and system events inline in muted text. "1 reply · Today at 2:54" with a mini avatar opens a right thread panel ([Slack channel + thread][slack-thread]).
- Agents as participants with an "AI" badge after the name. Pinned messages, an avatar stack in the header and a right Files panel ([hilos AI participants][hilos-room]).
- Human messages labelled with the sender's name. The AI answer is unbubbled. Membership events are centered 12px muted text. The placeholder "Send a message or @ChatGPT" addresses an agent by mention ([ChatGPT group chat][chatgpt-group]).
- Group vs Just me tabs separate a shared channel from a private side-chat ([Mindtrip group chat][mindtrip-group]).
- An internal-note composer states its visibility: "visible to you and Alex" ([Front discussion][front-discussion]).

**Avoid**

- Chat bubbles for every participant. They become unreadable with 4+ agents.
- Avatars larger than 24px.
- A formatting toolbar.

**Our screen**

- Layout: a message list (max 760px) on the left, aligned left for everyone, including the user. Participant identity comes from a 24px avatar (harness glyph on a neutral tile) and name, 13 semibold, plus a 12px muted role ("planner").
- Consecutive messages from one sender within 5 minutes are grouped.
- An agent's own work while it posts becomes a live row: "Builder is working · 3 steps ›".
- System events ("Reviewer joined", "Planner handed off to Builder") are centered 12px muted text.
- Threads open in the 400px right panel.
- Header: room name · avatar stack with count · "Pause room" (outline) · "⋯".
- Composer: "Message room or @agent". A plain message goes to everyone; an @mention goes to one agent.
- Single primary action: Send.

### 6. Blocks canvas (pipeline editor)

**Patterns to adopt**

- Node tile with icon, label under it and a muted subtitle; a status check in the corner. Edge labels show volume ("1 item"). A "+" sits at the end of the last node. A dot grid background. Zoom controls at the bottom left, the primary "Execute workflow" at the bottom center, a vertical tool rail on the right and "Editor / Executions" tabs at the top center ([n8n canvas][n8n-setup], [n8n success][n8n-success]).
- A warning triangle on a misconfigured node ([n8n warning][n8n-warning]).
- Cards with a header (icon + name) and a body that summarises the config. If/else shows labelled output rows, each with its own port. A right panel "Add block" with search and groups "Logic / Action" ([Plain workflow][plain-workflow]).
- The palette groups "Control / Actions" with one-line descriptions, under tabs "Select step | AI". New flows start with a dashed "+ Select step" placeholder ([Remote automation][remote-automation]).
- The selected node gets an accent border. The config panel uses a Setup → Test stepper and a footer CTA that names what is missing ([Zapier step panel][zapier-step]).
- Node cards with a small type label, the name and a right tag ("Step 1", "End"). A floating "Ask Copilot" input above the toolbar ([AirOps canvas][airops-canvas]).
- Empty canvas: "Add first step…" or "Build with AI" ([n8n empty canvas][n8n-empty]). Two example prompts above a describe box ([Copy.ai empty canvas][copyai-empty]).
- Numbered vertical steps with a dashed slot for the next one. Options in the "next step" picker carry descriptions ([Pipedrive automation][pipedrive-automation]).

**Avoid**

- Minimap, sticky notes and multiple floating toolbars by default.
- Showing every handle at all times.
- Config forms inside nodes.

**Our screen**

- Regions: canvas (full panel), a right panel 360px that switches between Add block (palette) and the selected block's config, a bottom-center toolbar and a top-center "Edit | Runs" segmented control.
- Node: 240×56, radius 8, 1px border.
  - Left: a 32px icon tile with the harness glyph or a control icon.
  - Text: an 11px muted type line ("Agent · Claude" or "If/else") and a 13 medium name.
  - Status corner icon, 14px: ✓ success, ! warning, spinner while running.
  - Handles appear only on hover or selection. Edge labels appear only for branches ("yes", "no").
- Empty: two dashed 96px tiles, "Add first block" and "Describe it", plus a bottom describe composer with 2 example chips.
- Palette: search, then groups "Agents / Control / Checks". Each row has a 16px icon, a name and a 12px description.
- Config panel: a name field and an agent picker. Everything advanced goes under "More options ›". The footer CTA names the missing field.
- Bottom-left: zoom −/+/fit. Bottom-center: **Run** (accent), the single primary action.

### 7. Run view (pipeline run / job activity)

**Patterns to adopt**

- Stacked accordion rows, one per step, each with duration and a status icon on the right (check, clock, red !) ([Vercel deployment][vercel-ok]).
- A failed run leads with an error card ("Build Failed", the message) above a key-facts grid of Created / Status / Duration / Environment, with a coloured status dot ([Vercel build failed][vercel-failed]).
- The log panel shows a line count, error and warning counts, and "Find in logs ⌘F". Warning rows are tinted amber and error rows red ([Vercel build logs][vercel-logs]).
- Edges turn green as they execute; a toast confirms success ([n8n success][n8n-success]).

**Avoid**

- Raw JSON handoffs inline.
- Every run event on screen at once.

**Our screen**

- The canvas stays visible in Runs mode, with node states. Below it, or in the right panel: a 4-cell facts row (Status · Started · Duration · Tokens), then one accordion row per executed step (status icon, step name, agent, duration).
- The failed or blocked step auto-expands, with an error card and one **Retry** button.
- A handoff JSON opens behind "View handoff ›".
- Logs: mono 12/18, timestamps muted, filtered to warnings and errors by default with an "All lines" toggle.
- Single primary action by status: Retry (blocked), Stop (running), Restart (done).

### 8. Inspector (detail side panel)

**Patterns to adopt**

- A peek that slides over the list. Header: → close, ⤢ expand. Title, then an inline chip row of key properties (status, priority, assignee, dates), then a collapsible "Details ▾" group ([Plane peek][plane-peek]).
- Properties in a right rail where unset values are muted actions ("Set priority", "Assign"), with prev/next "2/5 ↑↓" ([Linear issue detail][linear-issue]).
- Property rows as icon + label + value, with tabs carrying counts ([TheyDo panel][theydo-panel]).
- Minimal drawer: title, subtitle, one action, a Details card ([incident.io drawer][incident-drawer]).

**Avoid**

- Canny-style three-column detail panels holding forms, insights and upsells together ([Canny idea][canny-idea]).

**Our screen**

- 400px panel over the board, without a dim. Esc closes it.
- Header: close, expand to full chat, prev/next.
- Body: title (16 semibold), a chip row (status · agent · model), then "Details ▾" with rows (folder, branch, worktree, base, created). Then "Files sent", then "Danger ›" (Archive, Delete).
- Unset values read as actions, for example "Add a profile".
- Single primary action: the state action (Run / Stop / Open chat).

### 9. Command palette

**Patterns to adopt**

- Group headings "Actions / Navigation". The first action takes inline arguments: "Start session _with a prompt…_". Shortcuts align right. The footer shows "↑↓ Navigate · esc Close · ↵ Select" ([Devin command menu][devin-cmd]).
- Sequential shortcuts ("G then I") ([Graphite command menu][graphite-cmd]).
- Create actions with muted hints ("Use AI to create a new skill"), then entity groups (Agents, Teams), with "Open ↵" on the active row ([Gumloop command menu][gumloop-cmd]).
- A row can carry a subtitle and a "New" badge ([incident.io command menu][incident-cmd]).
- A side preview card for the active row, with shortcut actions in the footer ([Dash find][dash-hover]).

**Our screen**

- 560px wide, 20vh from the top, radius 12, with a shadow. Input height 44px. Rows 36px: icon 16, label, muted hint, kbd on the right.
- Groups: Actions ("New task _with a prompt…_", "New room", "New block flow"), Go to (G then B/I/R/P), Tasks (recent), Agents.
- Footer hint bar.

### 10. Onboarding & setup chat

**Patterns to adopt**

- Conversational setup: the user asks "help me set up my workspace". The agent shows "Thinking 2m 21s" and "View all steps 4" with checked steps. A right "Guided Setup" panel holds 4–5 cards, with the completed one muted and checked ([Unify guided setup][unify-setup]).
- "3 quick steps" with a progress bar. Done steps are struck through; the next step is the only bordered white card ([ManyChat setup][manychat-setup]).
- Locked future steps, and one expanded step with a "View docs" link ([Adaline quests][adaline-quests]).
- A centered composer plus a "Get started with Devin 2 of 4" checklist below it ([Devin home][devin-home]).
- Three creation entry points in the sidebar: "Create agent with AI / Start from a template / Create agent manually". Each modal section says "You can also do this later" ([LangChain Fleet create agent][langchain-create]).
- An agent editor with a live preview pane ([Langdock create agent flow][langdock-agent-flow]). A template picker sheet ([ElevenLabs template flow][elevenlabs-template-flow]).

**Avoid**

- Lemni-style long numbered setup pages with a button per step ([Lemni setup][lemni-setup]).
- Product tours longer than 4 steps.

**Our screen (Home = setup chat)**

- With no tasks yet: a centered 24px headline, "What should your agents do?", a composer, and 3 example chips. Under it, a "Get started · 1 of 3" checklist: Install an agent CLI → Pick a project folder → Run a first task. It can be dismissed.
- When the assistant proposes something, it renders a **Plan card**. The card lists items to create, each a row with a checkbox, an icon (task / agent / pipeline), a name and a 12px summary. "Edit" opens the item. A single **Create 3 items** button finishes the card.
- After creation, the card collapses to "Created 3 items · Open board ›".
- A sidebar "Getting started 1/3" mini card persists until dismissed.

### 11. Settings

**Patterns to adopt**

- Settings replace the sidebar ("‹ Back to app") with grouped navigation. Content is a 640px centered column. Each section is a heading plus a rounded card of rows: label (14) and description (12 muted) on the left, the control on the right ([Linear preferences][linear-prefs]).
- Channel rows show a status dot and chevron ("● Disabled") that drill in ([Linear notifications][linear-notif]).
- "Danger zone" comes last. A feature unavailable on the current plan shows as a muted row ([Linear workspace][linear-workspace]).
- One flat list of sections ([Squarespace settings][squarespace-settings]).

**Our screen**

- Nav groups:
  - General: Appearance, Notifications, Shortcuts.
  - Agents: Harnesses, Agent profiles.
  - Work: Git & hosts, Pipelines defaults.
  - Data: Storage & retention.
- Harness rows show "● Installed · v2.1" or "● Not logged in" with a chevron to detail.
- Advanced flags live inside detail pages, never on the first level.

### 12. Help & progressive disclosure

**Patterns to adopt**

- (i) beside section headings only ([Mixpanel settings][mixpanel-info]).
- Dotted underline on a term, opening a dark tooltip with one sentence ([Square tooltip][square-tooltip]).
- An explanation of the selected option, one line under the segmented control ([Grammarly set goals][grammarly-goals]).
- A global "?" bottom-left opening a Learning center panel with tips, keyboard shortcuts and what's new ([Whereby learning center][whereby-help]).
- A coach mark with "Next" and "2/4", used only in a first-run tour ([Aboard coach mark][aboard-coach]).
- An inline info callout only where a decision has non-obvious consequences ([Fresha info callout][fresha-callout]).
- The icon-button tooltip shows its shortcut ("Add sticky note ⇧S") ([n8n tooltip][n8n-tooltip]).

**Our rules**

- `HelpHint`: a 14px "?" circle, muted, 4px after a heading. On click (not hover), a popover opens: 280px wide, 2–3 sentences, an optional "Learn more" link.
- `TermHint`: a 1px dotted underline on jargon ("worktree", "harness", "handoff"). Tooltip after 400ms.
- Icon buttons always get a tooltip with the label and shortcut, after a 500ms delay.
- No permanent helper paragraphs under fields. Placeholders and the selected-option line carry the meaning.

### 13. Diff review

**Patterns to adopt**

- File tree with +/− counts per file. Split diff. Sticky file header with "Mark as viewed". Collapsed unchanged hunks ("5 lines · All 362 lines") ([Devin review][devin-review]).
- A per-file "Viewed" checkbox and a file menu (Copy link, Open in editor) ([Graphite diff][graphite-diff]).
- A "Ready for review" card above the chat composer with a summary and Cancel / **Apply changes to main version** ([Replit review][replit-review]).
- The task chat stays on the left and the Diff/Logs tabs on the right. The header reads "+28 −0 · View PR"; a "File (1)" card in chat lists the changed files ([ChatGPT Codex diff][codex-diff]).

**Our screen**

- Opened from "Review changes": a split view with the chat (420px) on the left and the diff on the right.
- The diff has a file list at the top or a 220px tree, unified by default with a split toggle.
- File header: path in mono, +n −m, a Viewed checkbox.
- Hunks are collapsed beyond 3 context lines.
- A bottom bar holds one primary, **Commit & push** (or Create PR), plus a ghost Discard.
- Selecting lines offers "Ask about this" (which feeds the composer).

### 14. Attention & notifications

**Patterns to adopt**

- Inbox rows: unread dot, title, reason, relative time. Read rows are dimmed. Selecting a row opens the detail on the right. Snooze menu ([Linear inbox][linear-inbox], [Linear snooze][linear-snooze]).
- An undo toast at the bottom right: "Notification deleted · Undo" ([Linear undo toast][linear-undo]).
- The answer action sits in the composer itself ([Descript approve plan][descript-approve]).
- Review-and-confirm dialog with per-item Dismiss / Publish ([Wix approval][wix-approve]).

**Our screen**

- Inbox: a 360px list plus the chat on the right.
- Row: a 6px dot, the task title, the reason (12 muted: "asks a question", "ready for review", "failed: exit 1", "pipeline blocked") and the time.
- Hover actions: Snooze, Mark read.
- Board cards mirror the state with the amber border.
- Toasts: bottom right, 360px, auto-dismiss after 5s, with one action ("Open", "Undo").
- OS notifications only when the window is unfocused.
- Never more than one toast per task; new ones replace old ones.

---

## Visual system recommendation

**Type** (Geist Sans; Geist Mono for paths, branches, code and logs; weights 400/500/600 only)

| Token           | Size/line                 | Weight  | Use                                  |
| --------------- | ------------------------- | ------- | ------------------------------------ |
| `text-label`    | 11/16, +0.02em, uppercase | 500     | sidebar group labels, node type line |
| `text-meta`     | 12/16                     | 400     | card meta, timestamps, descriptions  |
| `text-ui`       | 13/20                     | 400–500 | default UI, card titles, rows        |
| `text-body`     | 14/22                     | 400     | chat prose, room messages            |
| `text-title-sm` | 16/24                     | 600     | panel titles                         |
| `text-title`    | 20/28                     | 600     | page titles                          |
| `text-display`  | 24/32                     | 600     | empty-state headline                 |
| `mono`          | 12/18                     | 400     | paths, logs, diff                    |

**Spacing:** 4px base, scale 2, 4, 6, 8, 12, 16, 20, 24, 32, 48, 64.

- Card padding 12. Panel padding 16 (inspector) and 20 (settings).
- Column gap 12. Section gap 24.

**Radii:** 4 (kbd, tiny chips) · 6 (buttons, inputs, menu items) · 8 (cards, nodes, rows-as-cards) · 12 (inset panel, popovers, composer, dialogs, palette) · full (avatars, status dots, send button).

**Elevation:**

- Level 0: flat with a 1px border. This covers cards, nodes and the inset panel.
- Level 1, popover/menu/hover card: `0 4px 16px -4px hsl(0 0% 0% / .12)` plus a border.
- Level 2, dialog/palette: `0 16px 48px -12px hsl(0 0% 0% / .28)` plus a backdrop of `hsl(0 0% 0% / .4)` (light) or `.6` (dark).
- In dark mode, elevation is a lighter surface step plus a border, with the shadow at half opacity.

**Colour roles** (HSL, map onto the existing `index.css` tokens: background, card, muted, border, primary, success, warning, info, danger)

| Role                                                       | Light        | Dark        |
| ---------------------------------------------------------- | ------------ | ----------- |
| app background (window + sidebar)                          | 240 5% 96%   | 240 6% 6%   |
| surface (inset panel)                                      | 0 0% 100%    | 240 5% 9%   |
| surface-2 (hover, user bubble, code)                       | 240 5% 97.5% | 240 5% 12%  |
| raised (popover, card on canvas)                           | 0 0% 100%    | 240 5% 14%  |
| border                                                     | 240 6% 90%   | 240 4% 17%  |
| text                                                       | 240 10% 10%  | 0 0% 95%    |
| text-muted                                                 | 240 4% 46%   | 240 5% 62%  |
| accent (primary button, selection, unread dot, focus ring) | 234 80% 58%  | 234 90% 70% |
| success                                                    | 152 60% 38%  | 152 55% 50% |
| warning (needs you)                                        | 36 92% 48%   | 38 92% 58%  |
| info (running)                                             | 211 90% 52%  | 211 90% 64% |
| danger (failed)                                            | 0 72% 52%    | 0 75% 63%   |

Status tints for log rows and banners use the status hue at `/10` (light) or `/15` (dark) on the background, with the text in the status colour.

**Density:**

- Sidebar and list rows 32px. Menu items 28px. Buttons and inputs 32px default (28 small, 36 large in dialogs). Board card min-height 64px.
- Inspector property rows 32px. Settings rows 56px with a description.

**Icons:** lucide at stroke 1.5.

- Sizes: 16px in buttons and nav, 14px in meta rows and chips, 20px only inside a 40px empty-state tile.
- Muted foreground by default; coloured only for status.
- Harness identity is a monochrome glyph on a neutral 20/24px tile, never a brand colour block.

**Motion:**

- Hover and press 120ms ease-out.
- Panels and inspector slide 180ms `cubic-bezier(0.2,0,0,1)`. Dialogs and palette 200ms fade + scale from 0.98.
- Running indicator: a 1.6s opacity pulse on the status dot only.
- Needs-you glow: 2s opacity pulse on the 2px border.
- No bounce. Everything above becomes instant under `prefers-reduced-motion`.

---

## Component inventory

| Component                                                   | Purpose                                                          | States                                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `AppShell`                                                  | window background + sidebar + inset panel + optional right panel | sidebar expanded/rail; right panel closed/open                                    |
| `SidebarNavItem`                                            | primary nav row                                                  | default, hover, active, with count                                                |
| `SidebarSectionLabel`                                       | 11px uppercase group label                                       | static, collapsible                                                               |
| `ActiveTaskRow`                                             | sidebar live task row                                            | running, needs-you, ready, unread                                                 |
| `StatusGlyph`                                               | 14px task/step status icon (ring fill like Linear)               | backlog, running (spinner), needs-you, review, done, failed, cancelled            |
| `TaskCard`                                                  | 3-fact board card                                                | default, hover (action button), selected, unread, needs-you, dragging             |
| `ColumnHeader`                                              | glyph + name + count                                             | default, hover (+ and …), collapsed in rail                                       |
| `SelectionBar`                                              | floating multi-select actions                                    | hidden, n selected                                                                |
| `DisplayMenu`                                               | toggles card properties and grouping                             | open/closed                                                                       |
| `HoverCard`                                                 | delayed detail preview                                           | hidden, visible (600ms)                                                           |
| `Inspector`                                                 | right peek panel                                                 | closed, open, expanded, loading                                                   |
| `PropertyRow` / `PropertyChip`                              | key/value or inline chip                                         | set, unset (muted action), editing, read-only                                     |
| `ChatHeader`                                                | title + path + one state action                                  | running, idle, needs-you, done                                                    |
| `UserMessage`                                               | right bubble                                                     | default, clamped ("Show more"), with attachments                                  |
| `AgentMessage`                                              | unbubbled prose                                                  | streaming, complete                                                               |
| `StepGroup`                                                 | one-line tool-burst summary                                      | collapsed, expanded, contains error                                               |
| `ToolRow`                                                   | single tool call in an expanded group                            | running, ok, error                                                                |
| `ThinkingRow`                                               | "Thought for Ns"                                                 | collapsed, expanded, live                                                         |
| `SubagentRow`                                               | folded sub-agent                                                 | running, done, opened                                                             |
| `TurnFooter`                                                | "Worked for … · time · actions"                                  | hidden, hover-visible                                                             |
| `AskCard`                                                   | agent question or permission above composer                      | single choice, multi choice, free text, submitting, resolved                      |
| `PlanCard`                                                  | setup-chat proposal with checkable items                         | proposed, editing, creating, created                                              |
| `Composer`                                                  | text box + "+" + picker + send                                   | empty, typing, attachments, running (Stop), awaiting answer, disabled with reason |
| `AgentModelPicker`                                          | one menu: agent, model, effort with descriptions                 | closed, open, unavailable model                                                   |
| `ModeChip`                                                  | non-default mode indicator                                       | hidden (default), shown                                                           |
| `MentionMenu`                                               | @ files / / commands popover                                     | open, empty, error                                                                |
| `AttachmentChip`                                            | file/folder chip                                                 | default, missing, removable                                                       |
| `RoomMessage`                                               | left-aligned participant message                                 | grouped, first-of-group, agent (AI badge), human, pinned                          |
| `SystemEvent`                                               | centered muted event line                                        | static                                                                            |
| `ThreadPanel`                                               | right replies panel                                              | closed, open                                                                      |
| `ParticipantStack`                                          | header avatar stack + count                                      | ≤3 avatars, overflow count                                                        |
| `CanvasNode`                                                | 240×56 block                                                     | default, hover (handles), selected, running, success, warning, error, skipped     |
| `ControlNode`                                               | if/else, wait, approval                                          | same as CanvasNode + labelled output ports                                        |
| `AddNodeGhost`                                              | dashed placeholder / end "+"                                     | default, hover, drop target                                                       |
| `NodePalette`                                               | grouped searchable block list                                    | browsing, searching, empty result                                                 |
| `NodeConfigPanel`                                           | selected block settings                                          | valid, missing field (CTA names it), advanced expanded                            |
| `CanvasToolbar`                                             | zoom/fit + primary Run                                           | idle, running (Stop)                                                              |
| `EdgeLabel`                                                 | branch label                                                     | hidden, shown on branches                                                         |
| `RunFacts`                                                  | 4-cell key facts row                                             | loading, value                                                                    |
| `RunStepRow`                                                | accordion step with duration                                     | pending, running, success, failed (auto-expanded), skipped                        |
| `LogViewer`                                                 | mono log with find                                               | streaming, filtered, find active, empty                                           |
| `ErrorCard`                                                 | top-of-run failure summary                                       | with Retry, without action                                                        |
| `CommandPalette`                                            | ⌘K actions/navigation                                            | empty query, results, no results, argument mode                                   |
| `Checklist`                                                 | getting-started steps                                            | n of m, step done/next/locked, dismissed                                          |
| `EmptyState`                                                | headline + two entry points                                      | build-it / describe-it                                                            |
| `HelpHint`                                                  | "?" click popover                                                | closed, open                                                                      |
| `TermHint`                                                  | dotted-underline tooltip term                                    | idle, tooltip                                                                     |
| `Tooltip`                                                   | icon-button label + shortcut                                     | 500ms delay                                                                       |
| `Kbd`                                                       | shortcut key                                                     | default                                                                           |
| `CoachMark`                                                 | first-run tour step                                              | step n/4, last step                                                               |
| `DiffViewer`                                                | file list + hunks                                                | unified, split, collapsed context, viewed                                         |
| `DiffFileHeader`                                            | sticky path + counts + Viewed                                    | expanded, collapsed, viewed                                                       |
| `ReviewBar`                                                 | bottom primary for changes                                       | commit, create PR, busy, done                                                     |
| `InboxRow`                                                  | attention queue item                                             | unread, read, snoozed, selected                                                   |
| `Toast`                                                     | transient result + one action                                    | success, info, warning, error                                                     |
| `SettingsSection` / `SettingsRow`                           | heading + card of rows                                           | toggle, select, navigation (status dot + chevron), danger                         |
| `SegmentedControl`                                          | 2–4 options + selected-option explanation line                   | default, disabled                                                                 |
| `Switch`, `Select`, `Button` (primary/outline/ghost/danger) | primitives                                                       | default, hover, focus, disabled, loading                                          |

<!-- Mobbin references -->
[linear-board]: https://mobbin.com/screens/fc208a44-dbf9-4f79-b9b0-db57f9840964?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-hidden-cols]: https://mobbin.com/screens/410846e7-09d4-4ed8-baf2-ec94d96c29f4?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-board-props]: https://mobbin.com/screens/a6f3c2e2-cbe0-4559-bda7-54ee9d405692?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-selection]: https://mobbin.com/screens/980af8d9-c125-4164-90ed-727692cd6946?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[vapi-sidebar]: https://mobbin.com/screens/96cc6786-d268-4b44-be65-3e8b97280d3c?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[railway-shell]: https://mobbin.com/screens/f6875c37-4c4d-41b9-8f24-fbb710e48911?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[squarespace-settings]: https://mobbin.com/screens/3c1a8c75-175f-49ec-96df-24d3074af92f?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[grok-sidebar]: https://mobbin.com/screens/c9e9045d-cf41-43ef-ac3b-5f1fc0d1e6f4?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[elevenlabs-shell]: https://mobbin.com/screens/04904a61-3564-47f9-8e09-f9280e0687e9?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[lindy-steps]: https://mobbin.com/screens/9f4affd5-f387-4149-860e-95c83f9bbba5?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[gemini-thinking]: https://mobbin.com/screens/19fa8a36-4f95-4ea2-ad23-533e31965ddb?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[retool-chat]: https://mobbin.com/screens/f85c86fe-c95a-4b49-a06b-0c838fffadb1?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[obvious-chat]: https://mobbin.com/screens/5348bafb-96f8-4bc0-81d0-2616db6e7da3?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[zapier-assistant]: https://mobbin.com/screens/cb65c41e-e7b6-4bd9-af40-cd92d768e90d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[emergent-chat]: https://mobbin.com/screens/86cbbf94-2db2-44ad-a2e3-0061173190a0?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[v0-chat]: https://mobbin.com/screens/3b277566-69d7-4d63-9ae3-df982e896119?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[devin-home]: https://mobbin.com/screens/abccb0a6-ceeb-441e-b802-6e180f85e888?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[aistudio-chat]: https://mobbin.com/screens/7b4e8430-808c-4720-a543-2a5a528b940c?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[productboard-composer]: https://mobbin.com/screens/5358d8e6-5ae8-462a-8ef3-08da69024e2d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[chatgpt-composer]: https://mobbin.com/screens/18548847-534b-4263-9ffb-3f6cfdda7582?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[langdock-composer]: https://mobbin.com/screens/b66870ae-8d47-493d-b1b6-e6c01173ad96?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[claude-composer]: https://mobbin.com/screens/be54eee2-7dce-401c-87f7-05decb33155c?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[dash-composer]: https://mobbin.com/screens/536f1280-e59b-43c4-8dd0-3f0e91e15695?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[notion-composer]: https://mobbin.com/screens/58188761-2d93-43a2-be51-df5fee96707a?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[slack-thread]: https://mobbin.com/screens/df83b7e6-f17d-42ea-b8b7-91ef3dfe9fa9?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[chatgpt-group]: https://mobbin.com/screens/a04e3ef2-23f5-4700-aea5-1a798eb32576?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[mindtrip-group]: https://mobbin.com/screens/2202353e-5217-473e-8c7e-f08f2cda84f2?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[hilos-room]: https://mobbin.com/screens/60bb0bc3-3788-48ef-9add-db2cb1768018?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[front-discussion]: https://mobbin.com/screens/e8511de2-eaee-486f-8071-4d184bb24274?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[n8n-setup]: https://mobbin.com/screens/5b9c4929-8739-45e6-9e90-71a37264845f?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[n8n-warning]: https://mobbin.com/screens/2db9d494-e07f-40aa-8bb8-d08edfea7145?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[n8n-success]: https://mobbin.com/screens/034e04a5-e6c9-4fe5-9954-b73700528e3d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[n8n-tooltip]: https://mobbin.com/screens/0b42e7f6-fea4-422b-b01e-96b185e96573?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[remote-automation]: https://mobbin.com/screens/f54adf66-225d-467a-a7f6-65327700c496?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[plain-workflow]: https://mobbin.com/screens/eb96bd12-ef00-4896-8d46-111ae483753a?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[pipedrive-automation]: https://mobbin.com/screens/c878ffe9-29df-4eed-a916-eea99ad2b3cc?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[zapier-step]: https://mobbin.com/screens/5c940305-bfb2-405f-b7a4-8c80d831fc53?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[incident-addstep]: https://mobbin.com/screens/af565947-a4d6-49bf-938d-73e58f8caed8?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[vercel-logs]: https://mobbin.com/screens/50a79ff4-37c0-4a9b-8df3-29599652a9fb?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[vercel-failed]: https://mobbin.com/screens/ff81f1e9-25b1-46f9-8448-31fa40a77e4b?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[vercel-ok]: https://mobbin.com/screens/bcd88c7b-6a42-4e01-b9ea-01fac8247bd2?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[canny-idea]: https://mobbin.com/screens/ebb40bdb-3613-4336-a530-a82a98489211?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-issue]: https://mobbin.com/screens/f00cc4fb-4083-43fc-a0fb-703a6c4ef771?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[theydo-panel]: https://mobbin.com/screens/adf946d3-fb37-4bcc-bd60-594f396ec7ba?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[incident-drawer]: https://mobbin.com/screens/36336a62-3753-49f0-a0ab-b89de9ca9d7e?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[plane-peek]: https://mobbin.com/screens/1057bcff-6cac-407e-b9ed-5ca4cc29c4eb?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[incident-cmd]: https://mobbin.com/screens/907900ee-1dca-4726-ae50-9e043eecfbe4?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[devin-cmd]: https://mobbin.com/screens/274435b9-f420-4a7c-ab68-82514c1419f9?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[graphite-cmd]: https://mobbin.com/screens/c51b44f5-056e-40b3-91b0-bfa98c755693?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[gumloop-cmd]: https://mobbin.com/screens/e9e0911a-09a4-4c72-bb98-6ac9357fa590?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[lemni-setup]: https://mobbin.com/screens/ab89f4ab-f412-404f-bed4-687afa06f2ed?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[searchable-checklist]: https://mobbin.com/screens/0f3fa1fa-86f1-48cc-b24b-f7816bc675fc?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[unify-setup]: https://mobbin.com/screens/f052ea4e-6160-4ebb-a51a-8cf513b3bd37?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[adaline-quests]: https://mobbin.com/screens/8ad4a415-bff7-4350-91af-75519784b729?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[manychat-setup]: https://mobbin.com/screens/1d26ec3a-1315-45e9-b02d-75e76f8a4454?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[langdock-agent-flow]: https://mobbin.com/flows/b02f0a98-e879-4661-ab63-4fae5b41625a?tab=screens&utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[elevenlabs-template-flow]: https://mobbin.com/flows/30b06265-b521-4f96-b487-4626729caa98?tab=screens&utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[cursor-flow]: https://mobbin.com/flows/4358ab22-eea3-40ac-b4d0-e72c95c3c24f?tab=screens&utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-prefs]: https://mobbin.com/screens/d4e47b31-9152-40c7-a400-c6725e8de647?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-notif]: https://mobbin.com/screens/a0ffb988-a36b-4f3a-b4f6-b14310088981?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-workspace]: https://mobbin.com/screens/60dd3590-48ba-4a6b-933a-7f8ef3ab8b6d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[fresha-callout]: https://mobbin.com/screens/b477bc41-043f-45f9-9b3c-fa6acd7b4606?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[mixpanel-info]: https://mobbin.com/screens/a4e090d5-bc7a-4b67-86a0-a484ea0eaea1?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[square-tooltip]: https://mobbin.com/screens/afbe8fd9-3b5e-4075-837a-9deb79d16841?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[whereby-help]: https://mobbin.com/screens/03facc76-f1e3-4561-88f8-5e54926ba894?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[grammarly-goals]: https://mobbin.com/screens/583ba6b6-d15a-4d7b-9385-98eb157e58b4?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[devin-review]: https://mobbin.com/screens/e48cb198-fd26-4a92-b17a-a988aa5cbef8?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[graphite-diff]: https://mobbin.com/screens/5dfd7106-acf3-4654-a28e-b3c4a9f86756?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[replit-review]: https://mobbin.com/screens/e92dd0ec-6660-4610-930a-38900c351734?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[codex-diff]: https://mobbin.com/screens/652d7e4c-c722-49ef-a46e-172935e49c7d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-inbox]: https://mobbin.com/screens/18c6955a-c42f-4cc1-9aa2-0276456720fb?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-undo]: https://mobbin.com/screens/14cbb61d-2120-46fa-b29c-b7678e4b85cc?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[linear-snooze]: https://mobbin.com/screens/17c8ce50-57d6-4a36-aeba-700bcb563fc6?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[descript-approve]: https://mobbin.com/screens/58151c1c-fa16-45ec-92a3-f778e57c5080?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[wix-approve]: https://mobbin.com/screens/35f261f5-eab7-4824-8575-661043bd2341?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[langchain-create]: https://mobbin.com/screens/556a78c0-46f9-43f8-8ab4-78de428a82e8?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[n8n-empty]: https://mobbin.com/screens/1ac5f491-1bd0-497c-bfc1-b2805df1fc9b?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[copyai-empty]: https://mobbin.com/screens/1cd3e5bc-8188-4db3-9605-016ebf009f34?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[langdock-workflow]: https://mobbin.com/screens/da0d5367-4be8-41ae-a059-0d856a551066?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[airops-canvas]: https://mobbin.com/screens/57248cd6-96d1-45cf-b140-abd3c608640a?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[copilot-templates]: https://mobbin.com/screens/984abf74-92c3-4fc0-85ce-115d2124bd18?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[dash-hover]: https://mobbin.com/screens/0567ef26-d68b-4674-a6ee-8d255bbe7990?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
[aboard-coach]: https://mobbin.com/screens/e8e9fc98-9ada-402d-970f-d1b077d2460d?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp
