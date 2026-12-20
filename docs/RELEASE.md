# Cutting a release

The owner publishes releases manually. The tag workflow creates or updates a
**draft**; it never publishes it. Do not announce installation as available until
the assets are verified and the draft is published.

## Prepare and tag

- [ ] Merge the intended changes to `main` and review the release diff and
      [changelog](../CHANGELOG.md). Confirm no unrelated work is included.
- [ ] Set `package.json`'s `version` to `0.1.0` (already set for the first release).
      For later releases, bump it and add the matching changelog entry. The CLI and
      health response read this version; no separate version constant is needed.
- [ ] Install the locked dependencies and complete the integration checks on the
      combined release branch: `bun run check`, `bun run build` and `bun run e2e`
      once the build-phase restriction is lifted. Record actual results and
      unresolved failures; packaging alone is not a test pass.
- [ ] Commit the release changes. The owner creates an annotated `v0.1.0` tag at
      the reviewed commit and pushes that tag. The tag and package version must agree:
      the workflow accepts any `v*` tag and does not enforce this match.
- [ ] Wait for [release.yml](../.github/workflows/release.yml). It runs
      `bun install --frozen-lockfile` and `bun run package <target>` on matching
      runners, builds the UI, and embeds it with migrations and notices.

The draft must contain these five executables, a `.sha256` file for each, and
`SHA256SUMS` (11 assets total):

| System              | Asset                    |
| ------------------- | ------------------------ |
| macOS Apple Silicon | `vataha-darwin-arm64`    |
| macOS Intel         | `vataha-darwin-x64`      |
| Linux glibc x64     | `vataha-linux-x64`       |
| Linux glibc arm64   | `vataha-linux-arm64`     |
| Windows x64         | `vataha-windows-x64.exe` |

The workflow generates draft notes and replaces existing assets on rerun. It
refuses to modify a published release. Builds are unsigned and not notarized.

## Verify the downloads

- [ ] Download the draft assets through GitHub's release page while signed in as
      a maintainer. Verify the downloaded bytes, not just CI's build output.
- [ ] With all five executables and `SHA256SUMS` in one folder, check the manifest:

```sh
# macOS
shasum -a 256 -c SHA256SUMS
# Linux
sha256sum -c SHA256SUMS
```

For a single executable, use its `.sha256` file instead of `SHA256SUMS`.
On Windows, compare this hash with the first field in the asset's `.sha256` file
and its matching line in `SHA256SUMS`:

```powershell
Get-FileHash .\vataha-windows-x64.exe -Algorithm SHA256
```

- [ ] Confirm the per-asset checksums agree with `SHA256SUMS`. Stop on a mismatch.
      These hashes detect changed bytes; they are not a code signature.

## Smoke-test every executable

- [ ] Run each asset on its matching OS and architecture, outside the checkout,
      without relying on a Bun installation or `node_modules`. Record the OS,
      architecture, asset hash and result for each of the five targets.
- [ ] Set `VATAHA_DATA_DIR` to a newly created temporary directory,
      `VATAHA_FAKE_ENGINE=1`, and `VATAHA_PORT` to the assigned test port
      (`VATAHA_E2E_PORT`). Never use the user's data or ports 4317, 4318, 4747, 5173
      or 5174. Do not launch a real engine during this smoke test.
- [ ] On macOS/Linux, make the file executable. Run the commands below using the
      downloaded asset's path in place of `vataha`. On Windows use
      `.\vataha-windows-x64.exe`.

```sh
vataha --help
vataha --version
vataha start --background --no-open
vataha status
vataha logs
```

- [ ] Confirm version `0.1.0`, the assigned port, one running instance and readable
      background logs. Repeat start with `--no-open`; it must reuse the same instance.
- [ ] In an interactive test session, run `vataha open`. Check the embedded UI
      loads; add a temporary Git project with an initial commit, create an Agent on
      the fake engine, and complete a Task. Confirm streamed chat and Changes work.
      Keep authentication tokens out of logs and reports.
- [ ] Run `vataha stop`, then `vataha status`. Stop must succeed; status must
      report not running and exit 1. Confirm only the instance started here stopped.
- [ ] Test autostart on/off/status only in a disposable OS user account. Confirm
      next-login startup and removal; off must leave a running app alive.
- [ ] Separately record real-engine login and adapter-download verification on
      authorized test accounts, including checksum-failure/Retry behavior. Fake
      engines do not establish provider compatibility. Carry unresolved limitations
      into the release notes.

## Publish

- [ ] Review generated notes against the changelog, add known limits and record
      smoke-test evidence. Confirm the release title and tag are `v0.1.0`.
- [ ] The **owner manually publishes the draft** in GitHub after checks pass.
      Neither the workflow nor a documentation agent publishes it.
- [ ] Verify the public asset links and both installers against the published
      release in disposable environments. Installers resolve the latest published
      release and cannot test against a draft. Confirm checksum verification and PATH
      instructions, then announce the release.
