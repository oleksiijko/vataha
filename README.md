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

Supported browsers: current Chrome, Edge and other Chromium browsers, Firefox,
and Safari. Playwright tests Chromium, Firefox and WebKit (Safari's engine).

## Quick start

Choose an installer, a downloaded executable, or a clone. The standalone app
needs neither Bun nor a clone. Git and your chosen engine's own login are still
needed to run coding tasks. Installers use the latest **published** release;
a draft release is not available to them.

**Installer — macOS or Linux:**

```sh
curl -fsSL https://raw.githubusercontent.com/oleksiijko/vataha/main/scripts/install.sh -o install-vataha.sh
sh install-vataha.sh
vataha
```

**Installer — Windows x64 (PowerShell):**

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/oleksiijko/vataha/main/scripts/install.ps1 -OutFile install-vataha.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-vataha.ps1
# Open a new terminal so it picks up the user PATH.
vataha
```

The installers verify SHA-256 before replacing the executable. They use
`~/.local/bin` on macOS/Linux and `%LOCALAPPDATA%\Vataha\bin` on Windows,
update your shell/user PATH, and print each change. No sudo or administrator
account is required. You can inspect the downloaded script before running it.

**Downloaded executable:** get the matching asset and its `.sha256` file from
[Releases](https://github.com/oleksiijko/vataha/releases). Targets are
`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, and `windows-x64`.
Linux builds target glibc distributions; Alpine/musl is not a release target.

```sh
# macOS example; use your downloaded asset's name.
shasum -a 256 vataha-darwin-arm64  # compare with its .sha256 file
chmod +x vataha-darwin-arm64
./vataha-darwin-arm64
# Linux: sha256sum vataha-linux-x64, then chmod +x and run it.
```

```powershell
Get-FileHash .\vataha-windows-x64.exe -Algorithm SHA256 # compare with its .sha256 file
.\vataha-windows-x64.exe
```

Keep the executable at a stable path before enabling start at login. These
builds are not signed/notarized; the OS may ask you to approve a downloaded app.

**From a clone — all three systems:** install [Bun](https://bun.sh) 1.4.3 or
newer and Git, then:

```sh
git clone https://github.com/oleksiijko/vataha.git
cd vataha
bun install
bun run build
bun --no-env-file src/cli/index.ts
```

Pass CLI commands after `src/cli/index.ts` when running from a clone:

```sh
vataha start --background  # detached; a second start opens the running app
vataha status
vataha open
vataha logs                # log path and last 50 lines
vataha stop                # graceful authenticated shutdown
vataha autostart on        # opt in; also available in Settings → General
vataha autostart status
vataha autostart off
```

Use `--no-open` with a start command to suppress the browser. Data lives in
`~/.vataha` (`VATAHA_DATA_DIR` overrides it). The core binds `127.0.0.1:4747`
(`VATAHA_PORT` overrides it). `runtime.json` records the PID, port, and instance
identity; `vataha.log` contains background output. A PID alone never authorizes
shutdown. A damaged record produces a recovery message rather than killing a
possibly unrelated process.

Start at login writes a macOS LaunchAgent, a Linux systemd user unit (or XDG
`.desktop` file when no user systemd manager is available), or a Windows Startup
folder script. It retains your data directory, port, and executable-search PATH.
It starts silently on the next login. Turning it off removes Vataha's named
startup files and leaves the current app running.

The compiled app disables `.env` and `bunfig.toml` loading at build time. From a
clone, `--no-env-file` stops Bun loading `.env`; without it, Vataha refuses to
start beside `.env` or `.env.*`. Packaged executables carry that flag in their
runtime arguments too, so the same refusal guard recognizes a safe launch.

To package the current machine's target, run `bun run package`, or pass a target
such as `bun run package linux-arm64`. Output is
`dist/release/vataha-<target>[.exe]` and its `.sha256`. Compilation runs in a
throwaway folder. The executable contains Vataha, its UI, migrations and notices.

Packaged Claude Code and Codex ACP adapters are downloaded only after you choose
**Download** in Settings → Engines or on a task that needs one. Status shows
progress and offers **Retry** on failure. Each npm tarball comes from
`registry.npmjs.org`, at the version and SHA-512 integrity pinned in `bun.lock`.
The complete dependency tree is installed atomically under
`<dataDir>/adapters/<name>@<version>/` and reused. Codex's command-line driver
does not need the ACP download. Clones still use the adapters in `node_modules`.

Claude ACP's JavaScript runs with Vataha's own Bun runtime using the supported
[`BUN_BE_BUN=1`](https://bun.sh/docs/compiler/executables#act-as-the-bun-cli)
mechanism; no separate Bun or Node installation is required. Its entry clears
that flag before starting children. Fake engines, MCP shim and the stdio
launcher dispatch inside the executable. Engine detection checks the actual
launch: an ACP initialize handshake or the exec command's version response.

The tag-only release workflow builds all five targets on matching runners and
uploads the executables and `SHA256SUMS` to a **draft** release. Publishing that
draft remains a maintainer action.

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

| Engine                       | How Vataha runs it                                            |
| ---------------------------- | ------------------------------------------------------------- |
| Claude Code                  | `@agentclientprotocol/claude-agent-acp` (download on request) |
| Codex                        | `@zed-industries/codex-acp` (download on request)             |
| Gemini CLI                   | `gemini --acp`                                                |
| Antigravity                  | `agy acp`                                                     |
| Grok Build (formerly Cursor) | its ACP server (experimental until verified)                  |
| Custom                       | any command that speaks ACP over stdio                        |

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
