# Contributing to Vataha

Thanks for helping. Vataha is early, so the architecture is still the main
document: read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing
the core, and [docs/DESIGN.md](docs/DESIGN.md) before changing the interface.
[AGENTS.md](AGENTS.md) lists the rules every change follows, whether a person
or a coding agent writes it.

## Setup

You need [Bun](https://bun.sh) 1.4.3 or newer and Git.

```bash
bun install
bun run dev        # core on 127.0.0.1:4747 + Vite on 127.0.0.1:5174, data in ~/.vataha-dev
```

Open the local development link the core prints. Keep any access token private.

## Checks

```bash
bun run check      # typecheck + lint + unit tests
bun run e2e        # builds the UI, then runs Playwright
bun run format     # apply Biome formatting and import order
```

`bun run check` must pass before a pull request is reviewed. Tests use a
temporary data folder; never point a test at `~/.vataha`.

## Pull requests

- Keep a pull request to one change, and say how you verified it.
- Add or update tests for behaviour you change. Do not weaken a test to make
  it pass.
- Database changes are new numbered migrations; an applied migration is never
  edited.
- Write original code, or adapt code from agetor under the rule in `AGENTS.md` ("Sources").
  Use libraries through their published packages.

By contributing you agree that your work is released under the
[MIT License](LICENSE) and that you follow the [code of conduct](CODE_OF_CONDUCT.md).
