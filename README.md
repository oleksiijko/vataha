<p align="center">
  <img src="assets/vataha-icon.svg" alt="" width="76" height="76">
</p>

<h1 align="center">Vataha</h1>

<p align="center">
  <strong>Claude Code and Codex in one room.</strong><br>
  Run coding agents in parallel, let them talk to each other, and review their changes locally.
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/oleksiijko/vataha/main/docs/media/vataha-en.mp4"><strong>Watch the 38-second demo</strong></a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="docs/GUIDE.md">User guide</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT license</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/room-dark.png">
  <img src="docs/media/room-light.png" alt="Claude asks Codex about duplicate events during pagination. A third agent tests the CSV export in the same Room." width="100%">
</picture>

A new event arrives while someone is paging through an audit log. Could a row show up twice?
In Vataha, Claude can ask Codex that question directly. You can read the exchange,
ask another agent to reproduce the bug, and turn the discussion into a test plan.

Vataha runs on your computer and opens in your browser. It uses the coding tools
you already have. You bring your own provider accounts.

## Quick start

Install Git, [Bun](https://bun.sh/) 1.4.3 or newer, and at least one supported
coding CLI. Sign in to that CLI, then run the following commands.

```sh
git clone https://github.com/oleksiijko/vataha.git
cd vataha
bun install --frozen-lockfile
bun run build
bun --no-env-file src/cli/index.ts
```

Open [Vataha on localhost](http://127.0.0.1:4747/) if the browser doesn't open automatically.
No Vataha account is required. The source build works on macOS, Linux and Windows.
[Standalone builds](docs/GUIDE.md#standalone-builds) require a published release.

1. **Add a project.** Pick a trusted Git repository with at least one commit so each Task can get its own worktree.
2. **Choose an Agent.** Check **Settings → Engines**. In **Home → Agent chat**, choose an Agent, enter a prompt and select **Start chat**.
3. **Bring in a second Agent.** Start a second Task. In **Rooms → New room**, add both Tasks and mention the Agent you want to hear from.

> **To let Codex edit files**, choose **Agents → Codex → Edit workspace** with the command-line driver.
> Existing Tasks keep their launch settings. Apply the updated Agent for the next turn or start a new Task.
> Claude Code can request edit permissions through **Ask first**.

## From a question to a reviewed change

### Give each agent a branch

Use the Board to see who is working, which decisions need you, and what is ready
for review. In a Git project, separate worktrees keep parallel edits apart.
Agents can share a Room while their uncommitted changes stay in their own folders.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/board-dark.png">
  <img src="docs/media/board-light.png" alt="The Board shows ten Tasks, including a migration waiting for permission and two changes ready for review." width="100%">
</picture>

### Turn the discussion into a Flow

Select up to five messages in Room history and choose a saved Flow. The run keeps
the quotes and a link to the discussion. In this example, Codex implements a change.
A passing test run waits for your approval. A failure goes to Claude for investigation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/flow-dark.png">
  <img src="docs/media/flow-light.png" alt="A Flow branches on the result of bun test, with approval on success and a Claude investigation on failure." width="100%">
</picture>

### Review the diff beside the chat

Open a Task to see the conversation, tool calls, changed files and checks together.
Comment on a line to request a fix. If you switch Agents, the new Session keeps
the worktree and receives the handoff text you approve.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/task-dark.png">
  <img src="docs/media/task-light.png" alt="A Claude Code Task with a page size decision, a test summary and the corresponding Git diff." width="100%">
</picture>

_The screenshots and [video](docs/media/vataha-en.mp4) use a sample project. [English captions](docs/media/vataha-en.vtt) are available separately._

## Engines and permissions

| Engine                | How Vataha connects                           |
| --------------------- | --------------------------------------------- |
| Claude Code           | Agent Client Protocol (ACP) adapter           |
| Codex                 | Command line by default, optional ACP adapter |
| Gemini CLI            | Command line or native ACP                    |
| Antigravity           | Native ACP or command line                    |
| Cursor and Grok Build | Experimental                                  |
| Custom engines        | Your ACP command                              |

The local server listens on `127.0.0.1` and stores data in `~/.vataha`.
Your engines still contact their providers and can incur usage charges.
Keep the port private. Git worktrees separate file changes, but they do not
sandbox commands. Read [permissions and local data](docs/GUIDE.md#local-data-and-security)
before enabling unattended edits.

## Prefer the terminal?

With the server running, open a second terminal in the checkout.

```sh
bun --no-env-file src/cli/index.ts tui --no-open
bun --no-env-file src/cli/index.ts ls --json
```

The [CLI guide](docs/GUIDE.md#cli-commands) covers creating Tasks, answering
requests, reading diffs, and running Flows.

## Development

```sh
bun run dev     # Start the core and Vite
bun run check   # TypeScript, Biome and unit tests
bun run e2e     # Build the UI and run Playwright with test engines
```

See [Contributing](CONTRIBUTING.md) for setup and
[real-engine tests](docs/GUIDE.md#testing-with-real-engines) for opt-in checks
with your own Claude Code and Codex accounts.

[Architecture](docs/ARCHITECTURE.md) · [Design](docs/DESIGN.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
