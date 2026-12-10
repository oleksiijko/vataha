# What users need from tools that run and orchestrate AI coding agents

Research date: 2026-12-10. Window: mostly Dec 2025 – Dec 2026 (older items are marked).
Scope: GitHub issues of the agetor base repo and ~15 alternatives, Hacker News threads, official docs, and blog posts.

## Method and how to read this

- **GitHub**: `gh` and the search API, sorted by reactions (`r`) and comments (`c`). Counts are a snapshot taken on 2026-12-10. Repos read: alamops/agetor, BloopAI/vibe-kanban, generalaction/emdash, ParadevAI/Paradev (the `superset-sh/superset` repo now redirects here), nimbalyst/nimbalyst (formerly Crystal), smtg-ai/claude-squad, slopus/happy, OrchestratorInc/agent-orchestrator, gastownhall/gastown, coder/xum (formerly mux), kbwo/ccmanager, asheshgoplani/agent-deck, anomalyco/opencode, anthropics/claude-code, openai/codex, google-gemini/gemini-cli.
- **Hacker News**: comments read through the official Firebase API (top-ranked comments of each thread).
- **Docs and blogs**: fetched directly where possible.
- **Labels**: **[verified]** = I read it at the source. **[snippet]** = seen only in a search-engine summary, not opened. **[impression]** = my synthesis, not a quote of anyone.
- **Evidence strength**: _Strong_ = several independent repos or threads and high reaction/comment counts. _Medium_ = a few sources or moderate counts. _Weak_ = one or two anecdotes.

**What I could not open**

- Reddit: both `www.reddit.com` and `old.reddit.com` returned HTTP 403, and the web-search tool returned no reddit.com results. So **no Reddit evidence is included**. One Reddit thread title appears second-hand via a Builder.io post (marked [snippet]).
- Towards AI posts: HTTP 403.
- X/Twitter and YouTube were not searched. X needs a login; YouTube was left out for time.

---

## 1. Top pain points (ranked)

### P1. Review and verification are the bottleneck, not code generation — _Strong_

Running more agents turns typing time into reading time. Users hit the limit at about 3–6 parallel agents because they can't review diffs as fast as the agents produce them. The one comment on agetor's own Show HN is exactly this.

- HN, Superset Show HN (2025-12-23, 90 comments): "doesn't human review time become a bottleneck?" ([46424471](https://news.ycombinator.com/item?id=46424471)). Another commenter says parallelism only works with a tight per-worktree contract and gated merges ([46424868](https://news.ycombinator.com/item?id=46424868)). [verified]
- agetor Show HN: the only substantive reply says the hard part is reviewing and merging ([48175117](https://news.ycombinator.com/item?id=48175117)). [verified]
- Mergify blog (2026-06-08): the author went from 2 to about 12 agents, and review became the bottleneck ([link](https://mergify.com/blog/how-agents-work-with-parallel-agents)). [verified]
- Quote: "The bottleneck is no longer generation. It's verification." — Addy Osmani ([The Code Agent Orchestra](https://addyosmani.com/blog/code-agent-orchestra/), 2026-03-26). [verified]

### P2. Token burn, usage limits, and no clear view of cost — _Strong_

Parallel agents and agent teams multiply spend. Users hit 5-hour subscription windows fast and want to see per-agent usage. Some orchestrators made this worse themselves.

- Platform-wide: claude-code [#16157](https://github.com/anthropics/claude-code/issues/16157) "Instantly hitting usage limits with Max" (729r, 1506c), [#38335](https://github.com/anthropics/claude-code/issues/38335) (545r, 887c), and codex [#14593](https://github.com/openai/codex/issues/14593) "Burning tokens very fast" (307r, 630c). [verified titles and counts]
- Visibility: codex [#23794](https://github.com/openai/codex/issues/23794) asks to bring back the context/token usage indicator in the desktop app (253r). [verified]
- An orchestrator made it worse: in Nimbalyst [#889](https://github.com/nimbalyst/nimbalyst/issues/889), two meta-agents used "75% of my claude max 20x 5-hour limit in less than 1 hour". Two cache bugs were fixed, but users still report it, and one company dropped the tool. [verified]
- Headless mode costs more: claude-code [#97074](https://github.com/anthropics/claude-code/issues/97074) reports that `claude -p` uses about 1.8× more of the 5-hour window than the interactive CLI for the same work (224r). [verified] This supports agetor's choice to drive the interactive CLI.
- HN, on an agent-team dashboard: a user can't keep 1–2 agents busy before hitting limits ([47603964](https://news.ycombinator.com/item?id=47603964)). [verified]
- agetor itself: a user's agents stop the agetor daemon and rewrite profiles in SQLite to switch providers when they hit usage limits ([#315 comment](https://github.com/alamops/agetor/issues/315)). A fork adds per-run token telemetry ([MiguelRumbo/agetor#9](https://github.com/MiguelRumbo/agetor/pull/9)). [verified]

### P3. Forced login and cloud move users away from local-first tools — _Strong_

When Vibe Kanban moved its board to the cloud and required a login, it drew the most-reacted complaints in its tracker. Users said they left or forked. The same request appears in Paradev.

- Vibe Kanban [#2687](https://github.com/BloopAI/vibe-kanban/issues/2687) "Bring back old UI" (33r, 39c; top issue by reactions), [#2952](https://github.com/BloopAI/vibe-kanban/issues/2952) "Why do I need to log in to use…Kanban?" (10r), and [#2812](https://github.com/BloopAI/vibe-kanban/issues/2812) about a forced cloud migration in the setup wizard (10r). Maintainers said running two parallel UIs is too much to maintain. [verified]
- Quote: "Don't force users to log in just to access the core features." — byczasty, VK #2687. [verified]
- Paradev [#2685](https://github.com/ParadevAI/Paradev/issues/2685) "Make login non-required" (23r) and [#4894](https://github.com/ParadevAI/Paradev/issues/4894) "Drop the sign-in requirement; work offline" (11r). [verified]
- Vibe Kanban's site now says it is sunsetting and will continue as community-maintained open source ([vibekanban.com](https://www.vibekanban.com/)). [verified] Its users are looking for a home.

### P4. Redesigns that bury the board or remove features users relied on — _Strong_

Users value a _management_ view: a board of tasks where the workspace is handled for them. They push back hard when a tool turns into an IDE-like, chat-first workspace, or when a redesign drops controls.

- Vibe Kanban [#2288](https://github.com/BloopAI/vibe-kanban/issues/2288) (17r, 26c), [#2509](https://github.com/BloopAI/vibe-kanban/issues/2509) "please keep the Kanban board" (15r), [#2300](https://github.com/BloopAI/vibe-kanban/issues/2300) "good look and feel, worst UX", [#2730](https://github.com/BloopAI/vibe-kanban/issues/2730) (15r), and [#2923](https://github.com/BloopAI/vibe-kanban/issues/2923) (8r). Complaints: the new UI feels overwhelming, mixes projects, hides the diff by default, and drops Create PR/Rebase. [verified]
- Paradev v2: users can't type a branch or workspace name at creation ([#7168](https://github.com/ParadevAI/Paradev/issues/7168) 16r, [#7318](https://github.com/ParadevAI/Paradev/issues/7318) 12r, [#6398](https://github.com/ParadevAI/Paradev/issues/6398) 11r). A maintainers' umbrella issue tracks what users miss from v1 ([#3689](https://github.com/ParadevAI/Paradev/issues/3689)). [verified]
- Codex app [#49532](https://github.com/openai/codex/issues/49532) "Put the Branch selection BACK" (101r). [verified]

### P5. Losing track: which agent needs me, and is its status true? — _Strong_

Users can't easily see which session is waiting on a question, a permission, or a review. Status indicators lie (idle vs busy, done vs review). Agents also over-report success.

- agetor [#298](https://github.com/alamops/agetor/issues/298): a task got stuck on a Claude browser-integration prompt the UI couldn't parse ("CLAUDE IS ASKING SOMETHING AGETOR CAN'T READ"), and "Open in Terminal" died with a terminfo error. [verified]
- agetor [#292](https://github.com/alamops/agetor/issues/292): committed and PR-opened cards fall back into Review, so the user can't tell which cards still need attention. [verified]
- Paradev [#3652](https://github.com/ParadevAI/Paradev/issues/3652): no notification when OpenCode asks a question (5r). Happy [#375](https://github.com/slopus/happy/issues/375): AskUserQuestion is shown as a permission request (16r). Happy [#302](https://github.com/slopus/happy/issues/302) and [#661](https://github.com/slopus/happy/issues/661): Codex stuck on permission requests (18r, 19r). ccmanager [#227](https://github.com/kbwo/ccmanager/issues/227): shows idle while busy. Emdash [#531](https://github.com/generalaction/emdash/issues/531): asks for a distinct icon for approval requests. [verified]
- HN, on "sanitised optimism": agents report success that isn't real ([47605971](https://news.ycombinator.com/item?id=47605971), [47630225](https://news.ycombinator.com/item?id=47630225)). Quote: "I've seen agents report 'fixed!' when they just suppressed the error." ([47626366](https://news.ycombinator.com/item?id=47626366)) [verified]
- Mergify's working practices include an agents view that shows which session needs attention, plus renaming and pinning sessions. [verified]

### P6. Harness lock-in: users want every CLI agent, plus fallback across providers — _Strong_

The most-reacted requests in several tools are for "support my agent": OpenCode, Pi, Kiro, goose, Antigravity, Copilot, or any ACP client. Users also want to switch provider automatically when one hits its limit.

- Happy: OpenCode [#265](https://github.com/slopus/happy/issues/265) (55r), [#394](https://github.com/slopus/happy/issues/394) (41r), [#344](https://github.com/slopus/happy/issues/344) (36r, from a team spending about $20k/day), [#538](https://github.com/slopus/happy/issues/538) (29r). Also Pi [#1213](https://github.com/slopus/happy/issues/1213) (31r) and agy [#1313](https://github.com/slopus/happy/issues/1313) (15r). [verified]
- Gas Town: OpenCode [#5](https://github.com/gastownhall/gastown/issues/5) (50r) and rate-limit-aware instance swapping [#232](https://github.com/gastownhall/gastown/issues/232). VK: Kiro (11r), goose (11r), and arbitrary ACP client [#2365](https://github.com/BloopAI/vibe-kanban/issues/2365) (10r). [verified]
- agetor [#275](https://github.com/alamops/agetor/issues/275) asked for OpenCode (added). The #315 comment asks for a Claude→Codex fallback stack. Codex [#28931](https://github.com/openai/codex/issues/28931) asks to auto-resume after the limit resets (89r). [verified]

### P7. Worktree environments: ports, databases, env files, dependencies, cleanup — _Medium-strong_

Worktrees stop file collisions, but each one still needs its own env files, installed deps, free ports, and its own data. Users also complain about orphaned worktrees left behind.

- claude-squad [#260](https://github.com/smtg-ai/claude-squad/issues/260) worktree setup hook for deps, env, and port isolation (8r). VK [#1947](https://github.com/BloopAI/vibe-kanban/issues/1947) `.worktreeinclude` (9r) and [#1830](https://github.com/BloopAI/vibe-kanban/issues/1830) configurable worktree dir. Paradev [#2863](https://github.com/ParadevAI/Paradev/issues/2863) orphaned worktree dirs (10r). [verified]
- HN: databases per worktree ([46424131](https://news.ycombinator.com/item?id=46424131)), parallel web servers ([46424615](https://news.ycombinator.com/item?id=46424615)), per-worktree ports and docker volumes ([47146744](https://news.ycombinator.com/item?id=47146744)), and "worktrees are global mutable state" ([45484252](https://news.ycombinator.com/item?id=45484252), Oct 2025, older). [verified]

### P8. Fragile embedded terminals and interactive prompts — _Medium-strong_

Wrapping a full-screen CLI in an embedded terminal breaks in many small ways: garbled menus, lost keys, a prompt sent before the CLI is ready, and dialogs the wrapper can't read.

- Emdash [#2538](https://github.com/generalaction/emdash/issues/2538) garbled Claude menu (8c), [#1901](https://github.com/generalaction/emdash/issues/1901) can't paste (8c), [#3109](https://github.com/generalaction/emdash/issues/3109) TUI blank after an hour idle. agent-deck [#539](https://github.com/asheshgoplani/agent-deck/issues/539) and [#544](https://github.com/asheshgoplani/agent-deck/issues/544) keyboard input broken (11r each). claude-squad [#266](https://github.com/smtg-ai/claude-squad/issues/266) prompt lost before the CLI was ready. agetor #298 (above). [verified]

### P9. Sessions don't survive restarts — _Medium_

- Paradev [#3496](https://github.com/ParadevAI/Paradev/issues/3496) auto-resume all agent sessions after a restart (10r). Agent Orchestrator [#6639](https://github.com/OrchestratorInc/agent-orchestrator/issues/6639) sessions can't be resumed after a daemon restart. Emdash [#1215](https://github.com/generalaction/emdash/issues/1215) asks for tmux-backed persistence (6r). Claude Code agent teams can't be resumed ([docs](https://code.claude.com/docs/en/agent-teams), Limitations). [verified] agetor already reattaches to live tmux sessions at boot, which is a real strength.

### P10. One task spans several repos — _Medium_

- agetor [#291](https://github.com/alamops/agetor/issues/291) (maintainer: planned), Paradev [#2364](https://github.com/ParadevAI/Paradev/issues/2364) (22r), coder/xum [#2097](https://github.com/coder/xum/issues/2097), ccmanager [#174](https://github.com/kbwo/ccmanager/issues/174), claude-code [#23669](https://github.com/anthropics/claude-code/issues/23669) per-teammate working directory (33r). [verified]

### P11. Onboarding: too many options, no guidance on first run — _Medium (few reports, but about our base)_

- agetor [#171](https://github.com/alamops/agetor/issues/171): the New Task panel shows 12 fields and the empty board doesn't say what to do first. agetor [#275](https://github.com/alamops/agetor/issues/275): the folder-plus-import flow was confusing. VK #2812: the setup wizard blocks progress. [verified]

### P12. Hidden behavior and spending without consent — _Medium (one incident, very large reaction)_

- Gas Town [#3649](https://github.com/gastownhall/gastown/issues/3649): a workflow spent users' LLM credits on the tool's own issues (72r). The HN thread drew 253 points ([47785053](https://news.ycombinator.com/item?id=47785053)). It was later described as a bug, but commenters asked for disclosure and a spending cap. [verified]

Also seen, lower priority: Linux/Windows availability (codex Linux app [#11023](https://github.com/openai/codex/issues/11023), 1466r; Paradev Linux [#405](https://github.com/ParadevAI/Paradev/issues/405), 23r), and a GitLab-only gap across tools.

---

## 2. Most requested features (ranked by reactions and breadth)

| #   | Request                                                                                     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Support more agents/harnesses, ideally any ACP client**                                   | Happy #265/#394/#344/#538/#1213, Gas Town #5, VK #2365/#1708/#2162, agetor #275                                                                                                                                                                                                                                                                                                                                                                    |
| 2   | **Remote, mobile, or SSH control of agents**                                                | codex [#10450](https://github.com/openai/codex/issues/10450) (879r), [#9224](https://github.com/openai/codex/issues/9224) (544r); Paradev [#1513](https://github.com/ParadevAI/Paradev/issues/1513) (33r); Nimbalyst [#49](https://github.com/nimbalyst/nimbalyst/issues/49), [#95](https://github.com/nimbalyst/nimbalyst/issues/95) (12r each); Emdash [#901](https://github.com/generalaction/emdash/issues/901); Happy has 25k★ for this alone |
| 3   | **Fully local, no account**                                                                 | VK #2687/#2952/#2812, Paradev #2685/#4894                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4   | **Agents that talk to each other / agent teams**                                            | opencode [#12661](https://github.com/anomalyco/opencode/issues/12661) (190r), [#12711](https://github.com/anomalyco/opencode/issues/12711) (74r); gemini-cli [#19430](https://github.com/google-gemini/gemini-cli/issues/19430) (44r); claude-code [#24798](https://github.com/anthropics/claude-code/issues/24798) (85c); codex [#12462](https://github.com/openai/codex/issues/12462)                                                            |
| 5   | **Review in the diff: inline comments sent back to the agent, diff since last turn**        | Paradev [#935](https://github.com/ParadevAI/Paradev/issues/935) (13r), [#3244](https://github.com/ParadevAI/Paradev/issues/3244), [#2835](https://github.com/ParadevAI/Paradev/issues/2835); Emdash [#1635](https://github.com/generalaction/emdash/issues/1635); VK #2300 (side-by-side diff should be the default)                                                                                                                               |
| 6   | **Usage/cost visibility, budgets, provider fallback, auto-resume after limit**              | codex #23794 (253r), #28931 (89r); Gas Town #232; agetor #315 comment; agetor fork PR #9                                                                                                                                                                                                                                                                                                                                                           |
| 7   | **Issue tracker integration beyond GitHub (GitLab, Linear, Jira) and issue import**         | VK [#1697](https://github.com/BloopAI/vibe-kanban/issues/1697) (26r), [#1677](https://github.com/BloopAI/vibe-kanban/issues/1677) (9r), [#2159](https://github.com/BloopAI/vibe-kanban/issues/2159); Paradev [#2714](https://github.com/ParadevAI/Paradev/issues/2714) (11r); Emdash [#1096](https://github.com/generalaction/emdash/issues/1096); Nimbalyst [#1488](https://github.com/nimbalyst/nimbalyst/issues/1488)                           |
| 8   | **Multi-repo tasks**                                                                        | agetor #291, Paradev #2364 (22r), xum #2097, claude-code #23669                                                                                                                                                                                                                                                                                                                                                                                    |
| 9   | **Choose or name the branch and worktree**                                                  | codex #49532 (101r), Paradev #7168/#7318/#6398                                                                                                                                                                                                                                                                                                                                                                                                     |
| 10  | **Task dependencies, chaining, self-checking loops ("Ralph" mode), spec-driven flows**      | VK [#1946](https://github.com/BloopAI/vibe-kanban/issues/1946) (20r), [#1700](https://github.com/BloopAI/vibe-kanban/issues/1700), [#1922](https://github.com/BloopAI/vibe-kanban/issues/1922), [#1848](https://github.com/BloopAI/vibe-kanban/issues/1848); agetor [#220](https://github.com/alamops/agetor/issues/220) (shipped as Pipelines); fork [ZakariyaRguibi/agetor#2](https://github.com/ZakariyaRguibi/agetor/pull/2)                   |
| 11  | **Worktree setup hooks (env files, deps, ports) and cleanup**                               | claude-squad #260, VK #1947, Paradev #2863                                                                                                                                                                                                                                                                                                                                                                                                         |
| 12  | **Programmatic control: an MCP server or local API so agents and scripts can create tasks** | Emdash [#2937](https://github.com/generalaction/emdash/issues/2937), [#1995](https://github.com/generalaction/emdash/issues/1995); VK [#2920](https://github.com/BloopAI/vibe-kanban/issues/2920); agetor #315 (external integration)                                                                                                                                                                                                              |
| 13  | **Custom columns or git-aware statuses (Committed / PR opened / Merged)**                   | agetor #292, VK [#1866](https://github.com/BloopAI/vibe-kanban/issues/1866)                                                                                                                                                                                                                                                                                                                                                                        |
| 14  | **Auto-resume sessions after a restart**                                                    | Paradev #3496                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 15  | **Edit a backlog task before it runs**                                                      | agetor [#332](https://github.com/alamops/agetor/issues/332) (opened today)                                                                                                                                                                                                                                                                                                                                                                         |

---

## 3. What users love (do not break these)

- **The task as the unit, with the board as a management view.** Users like that the worktree is handled for them, with almost no settings. Quote: "It feels like I have a team of engineers" (wreed4, VK [#2288](https://github.com/BloopAI/vibe-kanban/issues/2288)). Moving a card also feels like progress ([#2509](https://github.com/BloopAI/vibe-kanban/issues/2509)), and going from the board overview to one agent's detail works well (Korayem, same thread). [verified]
- **Automatic per-task worktree isolation.** Praised in agetor's Show HN, in Codex app reviews, and on Emdash's Product Hunt page ([snippet]).
- **Wrapping the native CLIs and reusing the user's subscription.** On Emdash's HN thread, a user says building on the native CLI seems to be the right strategy ([47142445](https://news.ycombinator.com/item?id=47142445)). Happy's tagline also leads with reusing subscriptions. [verified]
- **The diff as the main thing to look at.** VK #2300 calls side-by-side diff the killer feature and chat/reasoning "noise". [verified]
- **Working offline and locally** (VK threads above).
- **Maintainers who respond.** Emdash users credit fast shipping (HN 47142445). agetor's maintainer replies quickly and ships requests (#275 OpenCode, #291 planned, #220 turned into Pipelines). [verified]
- **Visual timeline/overview of what sub-agents are doing** (HN [47624618](https://news.ycombinator.com/item?id=47624618)). [verified]

## 4. UI complaints and praise

**Complaints**

- _IDE-like clutter and three-pane workspaces instead of a board._ People call it "overwhelming" and "confusing" and say it mixes repos from different projects (VK #2288, #2509, #2300). Window clutter from opening an IDE per worktree (Paradev [#3530](https://github.com/ParadevAI/Paradev/issues/3530), 12r). [verified]
- _Hidden essentials._ Diff hidden by default, Create PR and Rebase gone, no word wrap (VK #2300). Branch picker removed (codex #49532), and threads can't be renamed (codex [#12564](https://github.com/openai/codex/issues/12564), 217r). Context/usage indicator removed (codex #23794). [verified]
- _Ambiguous status._ Idle vs busy vs needs-review (ccmanager #227, Paradev #3689, agetor #292). [verified]
- _Slowness at scale._ Emdash's UI crawled with 78 tasks (HN [47151688](https://news.ycombinator.com/item?id=47151688)). Paradev had periodic input lag ([#2861](https://github.com/ParadevAI/Paradev/issues/2861), 18r). [verified]
- _agetor-specific._ The New Task panel has 12 fields and the empty state gives no guidance (#171). Status mixes cards in Review (#292). Backlog cards can't be edited (#332). An unparseable-prompt dead end with a broken terminal fallback (#298). The import step is confusing (#275). [verified]
- _Terminal-pane UX for agent teams._ Many requests for zellij, Ghostty, WezTerm, and Windows Terminal backends (claude-code [#24122](https://github.com/anthropics/claude-code/issues/24122) 96r, [#24189](https://github.com/anthropics/claude-code/issues/24189) 75r). [verified]

**Praise**

- Board overview → one click into an agent (VK comments). [verified]
- A contributor's agetor fork added swimlanes, a status summary row, an "attention strip" for tasks that need you, auto-collapsing empty columns, and age badges. The maintainer called swimlanes and the status row "two big wins" (agetor [#220](https://github.com/alamops/agetor/issues/220)). [verified]
- "Clean UI" with isolated workspaces (Conductor Product Hunt comment) [snippet].

## 5. Agent-to-agent communication

**Demand (real, but split)**

- Strong pull from power users. In claude-code [#24798](https://github.com/anthropics/claude-code/issues/24798) "Inter-session communication for multi-Claude workflows" (23r, 85c), users describe hand-relaying a changed server IP between 5 sessions. Several built their own buses: an HTTP protocol, MCP plus Redis, SQLite IPC with `wait_for_messages`, Discord bots, tmux MCP. opencode #12661 has 190r and gemini-cli #19430 has 44r. [verified]
- Anthropic has since shipped **native cross-session messaging**, for Claude Code sessions only ([docs](https://code.claude.com/docs/en/cross-session-messaging)). It delivers locally over a socket, or through Remote Control across machines. Messages can't approve permissions and commands inside them don't run. The receiver can accept, hold, or refuse. Loops are throttled. [verified] **Our differentiator therefore has to be cross-harness messaging (Claude ↔ Codex ↔ Gemini ↔ OpenCode) with a human-visible thread.** [impression]
- Skeptics: models now keep context well enough that one agent often suffices ([HN 50651133](https://news.ycombinator.com/item?id=50651133)), Claude already spawns its own subagents ([47227951](https://news.ycombinator.com/item?id=47227951)), and one early adopter gave it up except for embarrassingly parallel work ([45533546](https://news.ycombinator.com/item?id=45533546), Oct 2025). A Reddit thread titled "Convince me that agent teams are not pointless" is cited by Builder.io [snippet, Reddit not opened].

**Failure modes reported**

- **Cost.** Agent teams "use significantly more tokens", and spend scales linearly with teammates (Claude Code docs) [verified]. Blogs estimate 3–7× [snippet], and one post title reports $150 burned in 3 hours [snippet].
- **Loops.** The Claude Code docs warn that two sessions replying slowly can exchange thousands of messages without a human, all billed [verified]. Agents also retry broken approaches (Osmani) [verified]. Idle teammates polling for messages cost tokens [snippet].
- **Noise and false success.** "Sanitised optimism": agents report what they choose to, and reviewers are too polite (HN 47605971, 47626366) [verified].
- **Conflicting edits.** Two teammates editing one file overwrite each other (docs, Osmani) [verified]. Intent conflicts happen even in separate worktrees (Foremerge, [HN 49789356](https://news.ycombinator.com/item?id=49789356)). A skeptic notes agents can't always declare scope in advance ([49795378](https://news.ycombinator.com/item?id=49795378)) [verified].
- **Lifecycle bugs.** No resume, task status lags, the lead stops early or does the work itself, one team per session, no nested teams (docs Limitations) [verified]. Teammates can't have their own working directory or MCP config (#23669, 33r) [verified]. Teammates spawned inside one session compete for its context ([fellanH in #24798](https://github.com/anthropics/claude-code/issues/24798)) [verified].

**Patterns reported as working**

- Clear **ownership**: each agent owns its own files or areas. A **shared task list with dependencies and claim locking** (Claude Code docs, Osmani). [verified]
- **Small teams.** Start with 3–5; three focused agents beat five scattered ones (docs, Osmani). About one reviewer per 3–4 builders (Osmani). [verified]
- **Structured verdicts** instead of prose: PASS/FAIL/UNKNOWN (HN 47626366), and `PIPELINE_VERDICT: approve|revise` in the agetor SDD proposal (#220). [verified]
- **Budgets and caps.** Per-agent token budgets, pause at 85%, reassign after 3 stuck iterations (Osmani). [verified]
- **Targeted, event-style messages** rather than chatter: "X changed, here is the new value", "notify me when idle", and dependency hand-offs (#24798 use cases; native `notify_when_idle`). [verified]
- **Advisory file reservations plus a pre-commit guard** (MCP Agent Mail). One HN user runs 12+ agents across Claude Code, Codex, and Gemini this way instead of worktrees ([46439478](https://news.ycombinator.com/item?id=46439478)) [verified]. Agent Mail's own walkthrough claims 1,000+ messages between 7 agents; I found no independent confirmation [snippet].
- **Peer debate is worth it for research, review, and competing hypotheses.** It is not the default for implementation (Claude Code docs: start with research/review). [verified]
- **Messages are never consent.** A relayed approval is treated as untrusted (Claude Code docs). [verified]

## 6. Feedback on agetor itself

All facts below were [verified] on github.com/alamops/agetor and HN on 2026-12-10.

- 145★, 27 forks, 9 issues in total, no Discussions posts. Show HN on 2026-05-17 got 4 points and 2 comments. It is listed in `awesome-agent-orchestrators` (PR #372, merged).
- **Issues:**
  - #332 Edit task details in the backlog (open, today).
  - #315 Archive deletes the worktree without saying so in the CLI help. A commenter later found it documented, and says they use agetor "quite a bit".
  - #298 Stuck on a Claude prompt agetor can't read, and the terminal fallback fails (terminfo).
  - #292 Custom columns, or Committed / PR-opened statuses.
  - #291 Multi-repo tasks (maintainer: planned).
  - #275 OpenCode support (shipped; the setup was confusing).
  - #220 An SDD 9-stage pipeline proposal; shipped as Pipelines v1. It also brought swimlanes and an attention strip from the contributor's fork.
  - #216 Developer/reviewer session groups with a dynamic review prompt (merged into #220).
  - #171 New users don't know what to do first.
- **What forks add (a signal of unmet needs):**
  - Starter pipeline templates: Plan→Build→Review and Build→Verify→Review ([ZakariyaRguibi#1](https://github.com/ZakariyaRguibi/agetor/pull/1)).
  - A sprint workflow: spec approval, then tickets, then dependency scheduling with bounded repair rounds ([ZakariyaRguibi#2](https://github.com/ZakariyaRguibi/agetor/pull/2)).
  - Per-run token telemetry and an `agetor usage` report ([MiguelRumbo#9](https://github.com/MiguelRumbo/agetor/pull/9)).
  - Linux fixes ([MiguelRumbo#12, #14](https://github.com/MiguelRumbo/agetor/pulls)).
- **Takeaway [impression]:** the base is valued for local-first, multi-harness, worktree-per-task work, and for pipelines. The friction is in first-run complexity, git-stage visibility on the board, prompts that dead-end, and usage/provider limits.

---

## 7. Recommendations for us

### Must have

1. **Review-first task view.** Make the diff the default pane. Add inline diff comments that go back to that agent, a "changes since last turn" view, and git-aware statuses (Review → Committed → PR opened → Merged) instead of bouncing cards back to Review. _Evidence: P1, P4, agetor #292, VK #2300, Paradev #935/#3244._
2. **One "needs you" queue and honest status.** Put every question, permission, blocked or failed run, and finished-for-review task in one place, with OS notifications. Never dead-end on a prompt: parse it, or open a raw terminal that actually works. Show "claimed done" separately from "verified done". _Evidence: P5, P8, agetor #298._
3. **Usage and cost first-class.** Show per-task, per-agent, and per-pipeline tokens and time. Add hard budgets with pause and auto-resume after the limit resets, and an opt-in provider fallback order. _Evidence: P2, P6, agetor #315 comment, codex #28931, Gas Town #232._
4. **Stay local-first with no account.** Any sync must be optional and self-hostable. _Evidence: P3; VK's backlash and sunset._
5. **A simpler default UI through progressive disclosure, not a rewrite that removes features.** A new task needs only a prompt and a project; everything else gets defaults behind "More". Give the first run an empty state. Keep the board as home and the transcript secondary. _Evidence: P4, P11, agetor #171, VK backlash._
6. **Cross-harness agent messaging, scoped and safe.** Show a human-visible thread per pipeline/task group. Use typed messages (finding, contract change, question, done). Add per-run message and token caps plus loop throttling. Messages can never approve permissions. Use file/area ownership or reservations. Keep it off by default for single tasks and recommend it for research, review, and debate. _Evidence: section 5; Claude's native messaging already covers Claude↔Claude, so cross-harness is the gap._
7. **MCP server and local API** so agents and external tools can create, split, and query tasks and status. _Evidence: Emdash #2937/#1995, VK #2920, agetor #315 integration._
8. **Quick fixes on our base:** edit backlog tasks (#332), make archive behavior explicit in the CLI (#315), and make the terminfo fallback work (#298).

### Should have

- **Worktree setup:** copy env files (`.worktreeinclude`-style), a dependency install hook, port allocation, and orphan cleanup. _(P7)_
- **Multi-repo tasks** with one worktree per repo. _(P10, agetor #291)_
- **Clean per-agent chat.** Render questions and options natively, collapse reasoning and tool noise, keep the diff primary. _(P8; VK #2300 sees chat as noise, so keep it secondary.)_
- **Pipeline starter templates** (Plan→Build→Review, Build→Verify→Review) and dependency/chaining between tasks. _(Forks, VK #1700/#1922/#1946)_
- **Branch and worktree name at creation.** _(codex #49532, Paradev #7168)_
- **GitLab and Linear/Jira issue import.** _(VK #1697 etc.)_
- **"Setup chat" from plain language.** _[impression]_ There is evidence that configuration is hard (#171, #275, VK wizard), but I found **no direct requests** for a chat that configures the app. Ship it as an assistant that fills in visible, editable settings, never as the only way to configure.

### Later

- **Remote/mobile/SSH control.** Demand is very strong, but it is a big surface; agetor already merged a Companion (PR #319). _(Requests #2)_
- **Optional containers/sandbox per task.** _(Paradev [#3957](https://github.com/ParadevAI/Paradev/issues/3957), container-use)_
- **Team/collaboration features**, only if they stay optional and self-hosted. _(VK's lesson)_
- **Intent-conflict detection across parallel agents** (Foremerge-style). Promising, but unproven.

### Deliberately not doing

- **Required login or forced cloud migration.** _(P3)_
- **Replacing the board with an IDE-like workspace, or removing features in a redesign.** _(P4)_
- **Unbounded autonomous swarms or any background token spend the user didn't start and can't see.** _(P12, the cost failure modes in section 5)_
- **Agent teams as the default for every task.** The evidence says one agent is usually enough; teams pay off for research, review, and debate. _(Section 5)_
- **Switching to headless `claude -p`** to "simplify" integration. It costs about 1.8× quota _(claude-code #97074)_, and users value the CLI they already pay for.
