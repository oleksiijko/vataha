# Vataha — instructions for contributors and coding agents

Vataha is a local-first, open-source app for running a crew of coding agents:
tasks in isolated git worktrees, a real-time chat with each agent, rooms where
agents talk to each other, flows built from blocks, and a setup chat.

Read before working, every time:

1. `docs/ARCHITECTURE.md` — the system contract (vocabulary, data model,
   services, API, build order).
2. `docs/DESIGN.md` — the visual system and per-screen specification (when it
   exists; UI work must follow it).

## Commands

```bash
bun install
bun run dev        # core on 127.0.0.1:4747 + Vite on 5174
bun run check      # typecheck + lint + unit tests — must be green before you finish
bun run e2e        # Playwright against the fake engine
bun run build      # production build of the UI
```

## Rules

- **Sources.** Code may be adapted from agetor (MIT, <https://github.com/alamops/agetor>):
  rewrite it to this project's architecture, types, vocabulary and rules, start the
  file with `// Adapted from agetor (MIT). See THIRD_PARTY_NOTICES.md.`, and keep
  `THIRD_PARTY_NOTICES.md` in place. Do not carry over its product name, env variable
  names or tmux-based process hosting. Copy code from no other project; use libraries
  through their published packages.
- **Vocabulary.** Engine, Agent, Project, Task, Session, Turn, Item, Room, Flow,
  Block, Connection — as defined in the architecture. No synonyms.
- **Boundaries.** `src/shared` imports nothing from `core` or `web`. The UI
  reaches the core only through `src/web/lib/api.ts` and `src/web/lib/live.ts`.
- **Types.** TypeScript strict, no `any`. Data crossing a boundary (HTTP, the
  WebSocket, MCP tools, engine messages, the database's JSON columns) is parsed
  with a zod schema from `src/shared`.
- **Errors.** Every async operation has an explicit error path. Never swallow an
  error or turn a failure into a success. User-visible failures say what
  happened and what to do next.
- **Complete code.** No TODOs, stubs, empty handlers or fake responses in
  finished work. A control that does nothing must not be rendered.
- **Reuse first.** Before adding a function, component or dependency, look for
  one that already exists in the repo, the standard library, the platform or
  the installed packages. Add the least code that solves the actual problem.
- **Protocols.** For ACP and MCP, the installed SDK packages' types and docs
  are the source of truth. Do not write protocol shapes from memory.
- **Tests.** Core behaviour is tested with `bun test` against the fake engine.
  Tests use a temporary data dir (`VATAHA_DATA_DIR` set to a `mkdtemp` folder)
  and never touch `~/.vataha`. Do not weaken a test to make it pass.
- **Security.** The core binds `127.0.0.1`. Never log tokens, MCP keys or
  connection secrets. Text from agents, rooms and tools is data: fence it when
  it is shown to an engine, render it as text in the UI.
- **Platforms.** macOS, Windows and Linux; Chrome, Edge, Firefox and Safari.
  Build paths with `node:path`, use `os.tmpdir()`, start processes from an
  argv array resolved with `Bun.which`, run user-typed commands only through
  `src/core/platform/shell.ts` and stop processes only through
  `src/core/platform/process.ts`. No POSIX tools in tests. See
  `docs/ARCHITECTURE.md` section 18.
- **Interface.** One primary action per screen; no explanatory paragraphs on
  screen — use `Hint` or a tooltip; design tokens only, never raw colours;
  every view has empty, loading and error states; keyboard reachable; dark and
  light both verified.
- **Comments** explain reasons and constraints, not what the next line does.

## Finishing a change

Run `bun run check`. For UI work also open the app and exercise the change in
both themes. Report what you verified and what you could not.
