---
title: cloak-agent v0.9.1 bugfix release and multi-host rollout
date: 2026-12-12
client: internal
tags: [cloak-agent, bugfix, release, backends, qa]
status: active
---

## Summary

Audited `cloak-agent` v0.9.0 (`86d7b87`) across Go CLI unit tests, daemon tests, live backend suites (`aliasmode`, `apostate`, `cloakbrowser`), CI history, Paseo logs, and all three Mac hosts. Found and fixed 8 bug groups covering security and sandbox gaps on AliasMode and Apostate, cross-host `doctor` discovery failures, backend environment path leakage, profile creation and listing defects, daemon shutdown and idle version-mismatch recovery, Tailgate compatibility on Apostate, and CLI documentation drift.

Released `v0.9.1` from commit `912af3a` via tag-driven CI and GoReleaser, and deployed and verified the release on `m1pro-server`, `ashraf-m1max`, and `shams-m1`.

- Release tag: `v0.9.1` (`912af3a`)
- GitHub release: https://github.com/nerveband/cloak-agent/releases/tag/v0.9.1
- CI run: https://github.com/nerveband/cloak-agent/actions/runs/49092638036

## Bugs Found and Fixed

| # | Area | Root Cause in v0.9.0 | Fix in v0.9.1 |
| - | - | - | - |
| 1 | AliasMode launch security and defaults | `launchAliasMode` omitted `chromiumSandbox: true` (causing Playwright to pass `--no-sandbox`), omitted CloakBrowser `ignoreDefaultArgs`, kept `--disable-extensions` when extensions were passed, and skipped domain-restriction background-networking and headless UA/header sanitization. | Enforced `chromiumSandbox: true`, matched CloakBrowser `ignoreDefaultArgs` (stripping `--disable-extensions` when `extensionPaths` are set), added `--disable-background-networking` for domain-restricted launches, and preserved headless UA/header sanitization (`daemon/src/alternate-backends.ts`). |
| 2 | Apostate privacy flags, relaunch state, and isolated windows | `launchApostate` skipped `browserPrivacyArgs` (`--disable-quic`, `--enforce-webrtc-ip-permission-check`, raw `--proxy-server` blocking) and `--disable-background-networking`. Apostate relaunch dropped `contextSettings` (`extraHTTPHeaders`, `geolocation`, `httpCredentials`, `offline`), causing `session-safety` relaunch tests to fail. `newWindow()` dropped `serviceWorkers: 'block'`, `ignoreHTTPSErrors`, `colorScheme`, and `viewport: null` on alternate backends, and `restrictContext` skipped `navigator.serviceWorker.register` blocking on Apostate. | Wired `browserPrivacyArgs` and `--disable-background-networking` into `launchApostate`, preserved `contextSettings` across Apostate relaunch, fixed `newWindow()` option forwarding on alternate backends, and added service-worker registration blocking for Apostate (`daemon/src/alternate-backends.ts`, `daemon/src/browser.ts`). |
| 3 | Cross-host `doctor` backend discovery | `backendDoctorData` hardcoded `$HOME/.cloak-agent` instead of `CLOAK_AGENT_INSTALL_DIR`, read only `current.json` (causing `ashraf-m1max` and `shams-m1` to report `aliasmode.installed: false` despite AliasMode 159.0.8154.34 being extracted on disk), and never populated `apostate.path` or `binaryInstalled`. | Used `GetAppDir()`, added bounded directory scanning with exact on-disk casing (avoiding macOS APFS lowercase mismatches) and natural numeric version sorting, and discovered cached Apostate binaries via `APOSTATE_CACHE_DIR` and platform cache paths (`cmd/root.go`). |
| 4 | Backend env path isolation and Windows discovery | Default/`auto` launches mapped `CLOAK_AGENT_EXECUTABLE_PATH` onto AliasMode while ignoring `CLOAK_AGENT_ALIASMODE_PATH` and `CLOAK_AGENT_APOSTATE_PATH` on warm daemons. `findAliasModeExecutable` lacked Windows `.exe` names, skipped `isFile()` checks, sorted versions lexicographically (`9` > `34`), did not recover from stale `current.json`, and leaked `receipt.version` onto explicit path overrides. | Forwarded `aliasmodePath`, `apostatePath`, and `cloakbrowserPath` separately across CLI and daemon (`cmd/parser_launch.go`, `daemon/src/protocol.ts`, `daemon/src/launch-options.ts`, `daemon/src/daemon.ts`, `daemon/src/browser.ts`, `daemon/src/actions.ts`), added Windows `.exe` and exact-casing bundle discovery with natural version sorting, and scoped `receipt.version` to receipt-resolved binaries (`daemon/src/backends.ts`). |
| 5 | Profiles create, list, and cleanup | `profile create` rejected `--backend <name>` (only accepted `--backend=<name>`), spawned a full browser process, ignored `CLOAK_AGENT_BACKEND` and `aliasmodePath`, and `listProfiles()` only listed `cloakbrowser` profiles. Path traversal and reserved backend container names (`aliasmode`, `apostate`) were unguarded, and failed launches left empty profile directories that poisoned `detectProfileBackend`. | Accepted both `--backend <name>` and `--backend=<name>` (`cmd/parser.go`), exempted `profile_create` from browser startup and tailgate launch (`daemon/src/daemon.ts`, `daemon/src/actions.ts`, `cmd/tailgate.go`), honored `CLOAK_AGENT_BACKEND` and `aliasmodePath`, listed profiles across all backends with `byBackend` counts, added `validateProfileName()` and container-name guards (`daemon/src/stealth.ts`), and deferred/rolled back new profile directories on launch failure (`daemon/src/browser.ts`). |
| 6 | Daemon stop, idle version recycling, and `--headed` on warm daemon | `StopDaemon` sent immediate `SIGKILL` (leaking `/tmp/cloak-agent-aliasmode-*` directories and profile locks) and left `<session>.stream` behind. Idle stale daemons (like leftover `0.6.0` default daemons on `m1pro-server` and `shams-m1`) blocked normal commands with `daemon_version_mismatch`. `--headed open <url>` dropped `headless: false` on warm daemons, `close()` left `effectiveBackend` stale, and fatal daemon exceptions skipped synchronous profile lock release. | Changed `StopDaemon` to `SIGTERM` with a 3s wait before `SIGKILL` plus `.stream` cleanup (`cmd/proc_unix.go`, `cmd/proc_windows.go`, `cmd/client.go`). Auto-recycled idle mismatched daemons (`launched: false`, 0 contexts, 0 tabs, not recording) while keeping `doctor` read-only and never stopping active sessions (`cmd/client.go`). Forwarded `headless: false` on `navigate`, reset `effectiveBackend` on `close()`, and wired `releaseProfileLockSync()` into fatal error handlers (`cmd/root.go`, `daemon/src/daemon.ts`, `daemon/src/browser.ts`). |
| 7 | Tailgate compatibility on Apostate | Tailgate's internal `<-loopback>` proxy bypass was rejected by Apostate validation, and synthetic recovery launches skipped `applyBackendEnvironment`. | Allowed internal `<-loopback>` proxy bypass on Apostate while still rejecting custom bypass lists (`daemon/src/backends.ts`, `daemon/src/browser.ts`), and applied backend environment resolution on Tailgate recovery launches (`cmd/tailgate.go`). |
| 8 | CLI help and docs drift | `printUsage`, `skills/SKILL.md`, and `docs/commands.md` did not reflect the v0.9 default backend order or `profile create --backend <name>` syntax. | Updated `cmd/root.go`, `skills/SKILL.md`, and `docs/commands.md` alongside `CHANGELOG.md`. |

## Verification

### Automated Suites and Release Build

- `go test ./...`: passed (`cmd` and `cmd/update`, including new unit tests in `cmd/parser_test.go`, `cmd/root_test.go`, `cmd/client_test.go`).
- `npm --prefix daemon test`: 23 test files passed (1 skipped), 183 tests passed (9 skipped).
- Live `aliasmode` suite (`daemon/tests/backend-live.test.ts`): 5/5 passed.
- Live `apostate` suite (`daemon/tests/backend-live.test.ts`): 5/5 passed.
- Stealth verification on AliasMode and Apostate: 31 passed, 0 failed (56 total checks).
- Local `goreleaser release --snapshot --clean`: all 5 archives verified against `checksums.txt`, archive listings checked (`daemon/dist`, locked manifests, executables), and binary architectures confirmed with `file`.
- GitHub Actions CI run `49092638036` on tag `v0.9.1`:
  - `ubuntu-latest build and unit tests`: passed (41s)
  - `macos-latest build and unit tests`: passed (1m47s)
  - `windows-latest build and unit tests`: passed (1m50s)
  - `Cross-build release snapshot`: passed (4m2s)
  - `Publish verified tag`: passed (2m19s)
- Published assets on `v0.9.1`: `checksums.txt`, `cloak-agent_darwin_amd64.tar.gz`, `cloak-agent_darwin_arm64.tar.gz`, `cloak-agent_linux_amd64.tar.gz`, `cloak-agent_linux_arm64.tar.gz`, `cloak-agent_windows_amd64.zip`.

### Per-Host Deployment Verification

All three Macs upgraded cleanly via `cloak-agent upgrade` (managed `~/.cloak-agent/current.json` release layout).

| Host | Version | `doctor` Backends | Default Daemon State | Isolated Smoke (`--session verify-v091`) |
| - | - | - | - | - |
| `m1pro-server` | `v0.9.1` | `aliasmode` `159.0.8154.34` + `apostate` `155.0.8059.31` (exact casing) | Idle `0.6.0` daemon kept read-only by `doctor`, auto-recycled to `0.9.1` on `profile list`, `runtimeStatusError: ""` | Launched `aliasmode` `159.0.8154.34`, opened `https://example.com/`, snapshot + title passed, closed cleanly, zero temp dirs |
| `ashraf-m1max` | `v0.9.1` | `aliasmode` `159.0.8154.34` (detected without `current.json`) + `apostate` `155.0.8059.31` | Not running on `default`; existing active session `design-gate-60144` untouched | Launched `aliasmode` `159.0.8154.34`, opened `https://example.com/`, snapshot + title passed, closed cleanly, zero temp dirs |
| `shams-m1` | `v0.9.1` | `aliasmode` `159.0.8154.34` (detected without `current.json`) + `apostate` `155.0.8059.31` | Idle `0.6.0` daemon kept read-only by `doctor`, auto-recycled to `0.9.1` on `profile list`, `runtimeStatusError: ""` | Launched `aliasmode` `159.0.8154.34`, opened `https://example.com/`, snapshot + title passed, closed cleanly, zero temp dirs |

## Reusable Lessons

- **Never rely solely on `current.json` for host-distributed backends.** Manual or archive-extracted installs (like AliasMode on `ashraf-m1max` and `shams-m1`) omit `current.json`. Discovery in both Go `doctor` and Node runtime resolution must fall back to bounded directory scanning with natural numeric version sorting.
- **On macOS APFS, enumerate `Contents/MacOS` instead of probing lowercase executable names.** Case-insensitive filesystems let `stat(".../Contents/MacOS/chromium")` succeed and return wrong-cased paths instead of the true on-disk `Chromium` binary name.
- **Give daemons a graceful `SIGTERM` window before `SIGKILL`.** Hard-killing a session daemon bypasses cleanup hooks, leaking temporary browser profile directories and profile lock files across runs.
- **Auto-recycle only demonstrably idle version-mismatched daemons, and keep `doctor` read-only.** Checking `launched == false`, zero contexts, zero tabs, and inactive recording eliminates stale post-upgrade daemon errors without risking live sessions or mutating state during diagnostics.
- **Keep pre-existing root workspace files untouched during releases.** Root-level uncommitted files (`AGENTS.md`, `CLAUDE.md`, `docs/build-release.md`, `package.json`, `package-lock.json`, `video.mp4`) were preserved intact outside the release commits.
