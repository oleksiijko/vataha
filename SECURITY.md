# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **Report a vulnerability**
button on the repository's Security tab, which opens a private advisory with
the maintainers. Include what you found, how to reproduce it and the version
(`vataha --version`).

Only the latest release and `main` receive fixes.

## What Vataha protects, and what it does not

- The core listens on `127.0.0.1` only.
- App data and the WebSocket require a bearer token. Health is public.
  The CLI keeps its token in `<data dir>/token` (mode 600). Automatic browser
  access uses a separate in-memory token that expires when the core stops.
  Only the CLI token grants access to runtime identity and shutdown.
- The browser requests its key from the same origin. Vataha checks the
  local TCP client's OS account. Processes running as that user are trusted.
  Do not forward the port or place a proxy in front of it.
- Requests from other web origins, or addressed to another host name, are
  refused.
- Each agent session gets its own MCP key, which grants only that session's
  tools.

**Vataha does not sandbox agents itself.** Engines run under your account.
Codex CLI's **Edit workspace** uses its `workspace-write` sandbox even in
linked worktrees. Codex enforces those limits according to its configuration
and platform. This mode allows commands without approval. **Work freely**
can run with your full privileges. Use only trusted engines and projects.
