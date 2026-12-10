# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **Report a vulnerability**
button on the repository's Security tab, which opens a private advisory with
the maintainers. Include what you found, how to reproduce it and the version
(`vataha --version`).

Only the latest release and `main` receive fixes.

## What Vataha protects, and what it does not

- The core listens on `127.0.0.1` only.
- Every API request and the WebSocket need a per-install token kept in
  `<data dir>/token` (mode 600). Tokens are compared in constant time.
- Requests from other web origins, or addressed to another host name, are
  refused.
- Each agent session gets its own MCP key, which grants only that session's
  tools.

**Agents are not sandboxed.** An engine runs with your user account's full
privileges in the task's folder and can read, change or delete anything you
can. That is by design and is not a vulnerability; run Vataha only with
engines and projects you trust.
