# Vataha user guide

[Back to Vataha](../README.md) · [Run from source](../README.md#quick-start) · [CLI commands](#cli-commands) · [Engines and logins](#engines-and-logins)

## First run

Once Vataha is running, open [Agent chat](http://127.0.0.1:4747/?chat=agent)
on this computer. You can bookmark a chat or open it in another tab. Vataha
connects automatically without an account. If your system blocks the browser
check, run `vataha open` from the same user account that started Vataha.

1. Choose **Add project** to open a local folder or clone a repository. For worktree
   isolation, use a Git repository with at least one commit; non-Git folders are used directly.
2. Open **Settings → Engines**, pick an engine and follow its sign-in instructions.
   Packaged Claude Code and Codex ACP adapters offer **Download** on first use:
   you confirm it and each pinned package is checked against its SHA-512 checksum.
   Codex's default command-line driver needs no adapter download; source checkouts use installed dependencies.
3. In **Home → Agent chat**, select or create an Agent, write the first message
   and choose **Start chat**. This creates a Task that you can reopen from
   **Recent chats**. Choose **New task** for branch and other launch options.
   Review any setup commands before allowing them to run.

## Features

- **Editing with Codex CLI.** Choose **Agents → Codex → Edit workspace** to
  let Codex change files and run tests in the task workspace. Review the
  changes and commit them yourself. Existing chats keep their launch settings.
  Start a new chat or apply the updated Agent on the task's next turn.
  Claude Code can request approval for edits under **Ask first**.
- **Tasks and live chat:** isolated worktrees, streamed messages, tool calls,
  questions, permissions, changes, GitHub/Bitbucket pull requests and GitLab merge requests.
- **GitHub PR feedback.** In a task, open **Changes → Git → PR feedback & checks**.
  Find a check, file or reviewer, select specific items and preview the message.
  Edit the instructions, then send it to the task’s agent or save it for later.
  Refresh loads the latest PR head and clears the selection.
  To answer a code comment, choose **Reply** beside it, read the thread and
  write your response. **Preview reply** shows the exact text. Only **Post on
  GitHub** publishes it, using the active GitHub credentials. This requires
  pull request write access. If the thread changed, **Refresh thread** keeps
  your text for another review. Check GitHub before retrying an unconfirmed post.
- **GitHub and GitLab issues:** import an issue into a task, retain its thread locally and prefill PR closing text. Provider usage limits can resume automatically, with a countdown and cancellation.
- **Rooms** let agents on different engines exchange messages with loop limits.
  Agents are prompted to share their planned edits, ask for specific reviews
  and report test results. Agents in the same project can see each other's
  branch names. Uncommitted edits stay in the task's working folder.
  Search by text or sender, pin messages in this browser, or turn a message
  into a Task draft for review. In Room history, select up to five messages
  across searches, choose a saved Flow and give the agents a goal. The run
  keeps the quotes and a link to the original Room in its Timeline.
- **Flows:** connect Agent, Team, Gate, Switch and Subflow blocks; validate structured
  outputs, set token/time budgets, and replay runs. Try **Decision room** for a
  read-only review. Two agents present opposing cases, then a moderator records
  a decision and an acceptance test. Engines with Room tools can post each
  contribution in the run's Room.
- **What if…** opens a fresh Room to challenge a completed decision. Change
  one assumption in **Flows → Runs**. The agents get the original question and
  your change. Earlier answers and Room messages stay out of their prompts.
  Compare the two decisions, open either discussion or draft a Task from a
  proposed acceptance test. Each variation uses the project's current files
  and Agent settings. A proposed test still needs to be run.
- **Setup chat:** describe your goal and review proposals to create your setup.
  Setup chat requires Claude Code with ACP. With a task-only engine such as
  Codex, use **Agent chat** on Home after selecting a Project.
- **Assembly:** split a task into parts, land their changes on an integration
  branch, run checks and finish locally or through a pull request.
- **Composer:** reusable saved prompts, saved follow-ups, sent-message history,
  quotes, slash commands reported by the engine, and a skills/commands picker with
  supported configured MCP connections. Insertions stay in the draft until Send.
- **Files and images:** `@` references, pasted/dropped attachments, delivered-file
  tiles and Markdown images. ACP receives uploaded images when supported; remote
  HTTPS images load only on request. Reported context compactions retain summaries.
- **Git hosting:** per-host tokens, self-hosted GitLab, upstream fork targets and authenticated HTTPS cloning. Bitbucket Cloud uses email + API token; its retired native issues and app passwords are not supported.
- **Git workspaces:** choose a base or reuse a local branch, configure branch naming,
  inspect worktrees and clone repositories. PR prefill uses explicit issue metadata.
- **Plans and subagents:** review supported Claude ACP plan-approval requests and
  browse reported native subagent conversations in separate tabs.
- **Settings:** browser-local font sizing, engine/account enable switches, reported
  ACP and Codex CLI quotas, opt-in archived tool-output retention and manual database compaction.
- **Export/import:** share selected Agents and Flows, with a preview before import.
- **Floor, Inbox and Advisor:** watch the crew, handle requests and inspect tips.
  To get background alerts when a task finishes, enable **Settings → General →
  Notifications** and **Ready for review**. Select an alert to open the task.

## Review and move work

A Flow keeps its Agent settings across steps and restarts. Finish active runs
before upgrading from a version without saved Agent settings. A run missing
these settings will be blocked before launching the affected Agent. Start a new
run to use the current settings.

Choose **Pause after step** to finish the current block and wait before the
next one. Time limits continue during a pause. When an Agent leads directly
to a Gate through a single exit, write a note and choose **Request changes**
to repeat that step. Review the new result before approving. In the timeline,
expand **Summary** to copy structured output as JSON or **Review note** to
read your instructions.

In **Agents → Share → Import**, preview a Vataha bundle or a `.agetor.json`
v1/v2 export. Imported profiles from the latter use **Ask first**. Check the
preview for unsupported steps or choose to import only the profiles. Tasks,
session history and credentials stay on the source machine. In Quick Research,
facts, hypotheses and reports become text fields in each run. They are not
indexed across runs and source references are not verified. Exporting a
Flow expands nested flows into standalone steps.

To switch agents mid-task, open **Launch settings** → **Change agent for the
next run**. The new session keeps the workspace and receives the task prompt
and queued messages. **Handoff context** is optional. Write a note or choose
**Use last reply** and edit it before confirming. The note goes to the next
session once. Approving again replaces the note, even if you leave it blank.

When the engine reports at least 80% usage, the task shows its latest quota
and reset time if available. **Change agent** opens the same handoff dialog.
Vataha never switches accounts automatically. Reports expire after 30 minutes.

### Start from a terminal chat or work across repositories

- In **New task**, choose **Import Claude or Codex chat (.jsonl)** and pick
  a single transcript up to 16 MiB. Edit the last 8,000 characters of visible
  conversation and enter a new prompt. The browser reads only the selected
  file. The first message to a fresh Session includes the reviewed excerpt.
  If the Agent changes before launch, the excerpt is skipped. Import the same
  chat again in this Project to open the original Task.
- For two to five different Git repositories, enable **Work in a separate
  copy** and choose **Link other projects**. Each Project gets the same prompt
  and Agent, its own branch from its current HEAD, checks and pull request
  controls. Open a linked Project to review or retry it independently.
  Imported chats and issue threads stay in one Project.
- If a Task's working folder or branch changes, check the reported mismatch
  and restore the expected worktree before retrying. Vataha leaves local edits
  in place. Setup and check scripts receive `VATAHA_WORKSPACE_ID`. Each check
  also gets a temporary `VATAHA_TEST_DIR`, removed when the command finishes.
  Point your test database or scratch files there to avoid sharing them.

## Engines and logins

| Engine      | Drivers                             |
| ----------- | ----------------------------------- |
| Claude Code | ACP adapter                         |
| Codex       | Command line (default), ACP adapter |
| Gemini CLI  | Command line (default), native ACP  |
| Antigravity | Native ACP (default), command line  |
| Cursor      | Command line — experimental         |
| Grok Build  | ACP — experimental                  |
| Custom      | Your ACP command                    |

Each engine uses your own login and subscription; Vataha does not include model
access. Settings supports separate named accounts. Provider API credentials in
your environment can use API billing instead of a subscription. Cursor and Grok
Build have not been verified with real sessions; see [engine limits](ARCHITECTURE.md#5-engines).

Claude Code tasks use the MCP servers Vataha passes to the session. Add
external tools under **Settings → Connections** if you previously relied on
Claude's local MCP configuration. Claude's built-in tools remain available
in Task sessions.

If the Codex ACP adapter reports that your account cannot use a model, choose
a model your account supports or select **Command line** in **Settings →
Engines** and start a new Session.

## Local data and security

Vataha listens only on `127.0.0.1` (port 4747 by default). The browser gets a
temporary key after Vataha checks the page origin and local user. Keep this
port private. A proxy or port forward running as you can give other people
access to your projects and agents. The CLI uses a separate key on disk.
Engines still need their own logins and contact their providers.

The packaged app does not load `.env` or `bunfig.toml`; keep `--no-env-file` when
running from a clone. Review command consent prompts and project permission
rules. Command-line drivers cannot enforce those rules and run read-only under
**Ask first**. **Edit workspace** requests the Codex CLI's own
`workspace-write` sandbox. Vataha itself does not sandbox agents. Commands you approve and engines you
allow to work freely run with your user privileges. See [security details](ARCHITECTURE.md#security)
and [vulnerability reporting](../SECURITY.md).

Data lives in `~/.vataha` (`%USERPROFILE%\.vataha` on Windows), including the
SQLite database, workspaces, adapters and background log. `VATAHA_DATA_DIR`
overrides the folder; `VATAHA_PORT` overrides the port.

## Lifecycle

```sh
vataha start --background  # detached; opens the browser
vataha status
vataha open
vataha logs                # log path and last 50 lines
vataha stop
vataha autostart on
vataha autostart status
vataha autostart off
vataha --help
```

Plain `vataha` runs in the foreground; Ctrl+C stops it. Add `--no-open` to a
start command to suppress the browser. From a clone, replace `vataha` with
`bun --no-env-file src/cli/index.ts`.

Start at login is opt-in, also under **Settings → General**: a macOS LaunchAgent,
a Linux systemd user unit (or XDG startup entry), or a Windows Startup script.
Turning it off leaves the current app running. Repeating start reuses the running
app; stop authenticates the instance rather than killing a saved PID.

## CLI commands

Run `vataha tui --no-open` for a live terminal task list, or add
`--project NAME` to filter it. Use arrows/j/k, `m` to compose, `g` to answer,
`s` to start/stop, `r` to resume, `x` to cancel, Enter to expand flow steps,
and `?` for help. The core must already be running. The TUI uses its same
local token and API; q or Ctrl+C restores the terminal without stopping tasks.

Alongside lifecycle commands, the CLI supports task listing, creation, chat,
permission/question answers, logs, diffs, archive/restore and removal; project
listing/addition/removal; Agent listing, inspection and duplication; bundle
export/import; Flow listing, runs and status; settings and database compaction.
`vataha add --issue https://github.com/owner/repo/issues/42 --project <project-id>`
creates a task from an issue. Use `vataha --help` for arguments. API commands accept `--json` and `--no-open`;
import/export and compaction offer `--dry-run` previews.

Run `vataha feedback TASK --json` for the linked GitHub PR’s head SHA, check
results, commit statuses, submitted reviews and comments. Check `warnings`
before treating an empty list as complete. This command only reads GitHub.

Run `vataha flows status RUN_ID --json` and use the displayed `run.revision`
for the action you reviewed. For example, `vataha flows request-changes RUN_ID
--revision 6 --note "Check empty results"`. The same revision check applies to
`pause`, `resume`, `approve`, `retry`, `skip` and `stop`. Resume also cancels
a queued pause.

Plan permission answers require `--plan-revision` and `--plan-text` matching the
plan reviewed in `logs TASK`. Ordinary permission answers use `--permission`.
Quota data appears only when the engine reports it. Retention is off by default;
when enabled, it permanently reduces large completed tool outputs on archived
Tasks while retaining messages and inputs. Database compaction is separate from
engine context compaction and refuses while Tasks are active.

## Testing with real engines

From a source checkout, `bun run check` uses local fixtures. The commands below
use your installed engines and can consume account quota. Each runs in a
temporary folder. Add `--feedback` to either `smoke-engines.ts` command below
to check an exact random code in a synthetic PR comment. The test uses a
local MCP echo tool and needs no GitHub account. The last command sends three
short prompts and checks a different random code at each switch between
Claude Code and Codex.

```sh
bun --no-env-file scripts/smoke-engines.ts --engine claude-code
bun --no-env-file scripts/smoke-engines.ts --engine codex --driver exec
bun --no-env-file scripts/smoke-handoff.ts --live
```

## Standalone builds

You need Git and your chosen engine's CLI and login. Standalone executables need
neither Bun nor a clone. Installers use the latest **published** release; they
will not work until the owner publishes the first draft.

### macOS and Linux

```sh
curl -fsSL https://raw.githubusercontent.com/oleksiijko/vataha/main/scripts/install.sh -o install-vataha.sh
sh install-vataha.sh
```

### Windows x64 in PowerShell

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/oleksiijko/vataha/main/scripts/install.ps1 -OutFile install-vataha.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-vataha.ps1
```

Inspect the script before running it. Both installers verify SHA-256 and update
your user PATH, without administrator access. Open a new terminal and run `vataha`.

### Manual downloads

Get the asset for your system and its `.sha256` file
from [Releases](https://github.com/oleksiijko/vataha/releases). Compare the checksum
before running it; see [verification commands](RELEASE.md#verify-the-downloads).
On macOS/Linux, make the downloaded file executable, for example:

```sh
chmod +x vataha-darwin-arm64
./vataha-darwin-arm64
```

Use your asset's name; on Windows run `.\vataha-windows-x64.exe` in PowerShell.
Builds are unsigned and not notarized. Keep the executable at a stable path if
you enable start at login.
