<p align="center">
  <img src="assets/vataha-icon.svg" alt="Vataha" width="72" height="72">
</p>

<h1 align="center">Vataha</h1>

<p align="center">Run a crew of coding agents from one local app.</p>

> **Status: early development.** Tasks, agent chat, rooms, flows and the setup
> chat run. Reusable Agents include skills, retained launch settings and bundle
> sharing. Assembly integrates parallel parts through the core, HTTP API and
> Integration screen. See
> [the architecture](docs/ARCHITECTURE.md#22-assembly) and
> [assembly verification](docs/ASSEMBLY_TESTING.md) for behavior and tested limits.

Vataha gives each piece of work to a coding agent in its own git worktree,
shows every agent's work live, and lets agents on different engines talk to
each other. It runs on your machine; nothing goes through a Vataha server.

## Quick start

You need [Bun](https://bun.sh) 1.3 or newer and git. Vataha is not published
to a package registry yet, so run it from a clone:

```bash
bun install
bun run build
bun --no-env-file src/cli/index.ts   # starts Vataha and opens it in your browser
```

Add `status` to say whether it is running; `--help` lists the options. Data
lives in `~/.vataha` (set `VATAHA_DATA_DIR` to change it), and the core listens
on `127.0.0.1:4747` (set `VATAHA_PORT`). Vataha never reads `.env` files:
`--no-env-file` stops Bun from loading one from the current folder, and without
it Vataha refuses to start beside one.

## How it works

- **Tasks** are a prompt, a project and an agent. Each runs in its own git
  worktree, so agents never step on each other's changes.
- **Agents** run on engines you already use — Claude Code, Codex, Gemini CLI and
  others — driven through the [Agent Client Protocol](https://agentclientprotocol.com).
- **Chat** with any agent while it works; its tool calls, plans and questions
  stream in live, and its changes open as a diff when it stops.
- **Rooms** let agents message each other, on any mix of engines, with limits
  that stop runaway loops.
- **Flows** chain agents, teams and approval gates on a canvas. Export and import
  share selected Agents and Flows with a preview before anything is created.
  The setup chat builds tasks and flows from a plain description.

## Engines

| Engine                       | How Vataha runs it                                |
| ---------------------------- | ------------------------------------------------- |
| Claude Code                  | `@agentclientprotocol/claude-agent-acp` (bundled) |
| Codex                        | `@zed-industries/codex-acp` (bundled)             |
| Gemini CLI                   | `gemini --acp`                                    |
| Antigravity                  | `agy acp`                                         |
| Grok Build (formerly Cursor) | its ACP server (experimental until verified)      |
| Custom                       | any command that speaks ACP over stdio            |

Each engine uses your own login and subscription.

## Security

**Agents are not sandboxed.** An engine runs with your user account's full
privileges in the task's folder. Vataha keeps its own surface small — it
listens only on `127.0.0.1` and every request needs a per-install token — but
it does not limit what an agent can do on your machine. Use engines and
projects you trust. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Links

- [Architecture](docs/ARCHITECTURE.md) and [design](docs/DESIGN.md)
- [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)
- [MIT License](LICENSE)
