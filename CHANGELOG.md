# Changelog

## v0.1.0

First public release. Publication is manual; this entry does not mean the draft
has been published.

### Tasks and collaboration

- Tasks in Git worktrees (direct folder access for non-Git projects), a status board,
  live chat, tool calls, questions and permission requests.
- Changes review, diff-line feedback, Git actions and GitHub pull requests.
- Conversation search, unread markers, archive/restore, retained task drafts,
  saved messages and `@` file references.
- Reusable saved prompts, reported slash/plugin commands, skills and supported
  MCP connection browsing, quotes and paged sent-message history.
- Attachments through paste/drop/upload, sent-file tiles, safe local Markdown
  images, opt-in remote images and native ACP image delivery when supported.
- Reported context-compaction summaries; explicit Claude ACP plan approval and
  separate native subagent conversations with permission answers.
- Base/existing branch selection, branch templates, Worktrees inventory and guarded
  orphan removal, repository cloning and issue-aware pull-request prefill.
- Rooms with agent messaging and loop limits; an Inbox for requests and failures.
- Assembly with dependent parts, an integration branch, landing checks, conflict
  recovery and local or pull-request finish.

### Crew and workflows

- Reusable Agents with instructions, skills and retained Session launch settings;
  named engine accounts, model discovery and driver capability notices.
- Claude Code, Codex, Gemini CLI and Antigravity integrations; experimental Cursor
  and Grok Build integrations; custom ACP commands.
- Flow editing, templates, Agent/Team/Gate and control blocks, live runs and replay.
- Setup chat with reviewed proposals; Agent and Flow export/import with dependency
  selection, engine mapping and confirmation.
- Floor views, Advisor tips and Agent records, project notes, permission rules,
  limits and project configuration review.
- Built-in MCP tools and external MCP connections where the engine supports them.

### Local app and distribution

- Local HTTP/WebSocket core, SQLite persistence, token authentication and session
  MCP keys; command consent and revision checks for reviewed changes.
- Light/dark themes, keyboard controls and responsive layouts; Chromium, Firefox
  and WebKit test projects.
- Browser-local font size and keyboard scaling; engine/account enable switches and
  provider-reported ACP quotas, without inferred quota values.
- Opt-in archived tool-output retention and manual database compaction with an
  estimate, revision guard and refusal while Tasks are active.
- CLI task/project/Agent commands, chat and request answers, logs/diffs, Flow runs,
  configuration, bundle previews and compaction. Plan answers carry reviewed text
  and revision; JSON output and explicit destructive-action confirmation are supported.
- Standalone executables for macOS arm64/x64, Linux glibc arm64/x64 and Windows
  x64, with SHA-256 files and installer scripts.
- Explicit first-use ACP adapter downloads with pinned SHA-512 integrity checks.
- Foreground/background CLI, status, open, logs, authenticated stop and opt-in
  start at login. Tag automation prepares a draft release for the owner.

### Known limits

- Cursor and Grok Build remain experimental. Real engine/account behavior and
  packaged execution on every target need release smoke testing.
- Engines are not sandboxed. Command-line drivers cannot enforce project
  permission rules; Ask first uses their read-only mode.
- Export/import shares Agents and Flows, not a full data backup. Room member
  removal and the project map are not implemented.
- Executables are unsigned and not notarized; Linux musl and Windows arm64 are
  not packaged.
