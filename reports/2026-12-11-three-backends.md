---
title: Three selectable Chromium backends
date: 2026-12-11
client: internal
tags: [browser, backends, compatibility, qa]
status: active
---

## Result

`launch` accepts `--backend aliasmode|apostate|cloakbrowser|auto` and the daemon
honors `CLOAK_AGENT_BACKEND`. New sessions use AliasMode when it is installed,
then Apostate where supported, then CloakBrowser. Named profiles keep the engine
that created them. The launch response, `runtime_status`, and `doctor` report
the effective backend, version, and executable.

AliasMode runs as a standalone build through the existing Playwright path.
Apostate runs through its official Node SDK (`@heretic-tech/apostate` 0.5.1),
which resolves, downloads, and verifies its own browser and drives this repo's
`playwright-core` 1.65.2. CloakBrowser keeps its existing launch code, license
check, and one-process session limit untouched.

## Effective default by platform

| Host | No flag | `--backend auto` |
| - | - | - |
| macOS arm64/x64, AliasMode installed | aliasmode | aliasmode |
| macOS arm64/x64, no AliasMode | apostate | apostate |
| Linux x64, AliasMode installed | aliasmode | aliasmode |
| Linux x64, no AliasMode | apostate | apostate |
| Linux arm64 | apostate | apostate |
| Windows x64, AliasMode installed | aliasmode | aliasmode |
| Windows x64, no AliasMode | apostate | apostate |
| Windows arm64 | cloakbrowser | cloakbrowser |

New named profiles use the preferred available engine. Existing named profiles
resolve to their stored engine before the preference runs, and raw
`--user-data-dir` paths stay on CloakBrowser because they carry no engine record.
The default is resolved before launch; no engine changes after a launch failure.

## Usage

```bash
cloak-agent launch https://example.com --backend aliasmode
cloak-agent launch https://example.com --backend apostate --profile shop
CLOAK_AGENT_BACKEND=auto cloak-agent open https://example.com
cloak-agent profile create shop --backend=aliasmode
cloak-agent --output json doctor
```

AliasMode resolution order: `--executable-path`, then
`CLOAK_AGENT_ALIASMODE_PATH`, then
`~/.cloak-agent/backends/aliasmode/current.json`. The receipt is
`{"executable": "...", "version": "..."}`. Missing or unsupported builds fail
with the release URL, the SHA256SUMS requirement, and the platform matrix.

Apostate resolution belongs to the SDK. `CLOAK_AGENT_APOSTATE_PATH` overrides it.

## Feature matrix (implemented and checked)

| Capability | cloakbrowser | aliasmode | apostate |
| - | - | - | - |
| Headless and headed launch | yes, unchanged | yes, verified | yes, verified |
| Persistent named profile | yes | yes, separate tree | yes, separate tree |
| Temporary profile without a name | yes | yes, removed on close | yes, removed on close |
| Exclusive profile writer lock | yes | yes | yes |
| Proxy with credentials | yes, unchanged | yes, verified via relay | yes, verified via relay |
| Proxy bypass | yes | yes | rejected before launch |
| Locale and timezone | yes | yes, fingerprint switches | yes, SDK options |
| Fingerprint seed and platform | CloakBrowser flags | `--fingerprint*` switches | SDK seed and persona |
| GeoIP | yes | rejected | yes, off by default |
| Extensions | yes | passed as Chromium switches | rejected |
| Viewport | yes | window size and context | rejected |
| Color scheme, TLS overrides, context options | yes | yes | rejected |
| CloakBrowser license, humanize, WebMCP, browser pin | yes | rejected | rejected |

Rejections list every unsupported flag before a process starts and point back
to `--backend cloakbrowser`.

## Configuration defaults

`--backend` works per command. `CLOAK_AGENT_BACKEND`, `CLOAK_AGENT_ALIASMODE_PATH`,
`CLOAK_AGENT_APOSTATE_PATH`, and `CLOAK_AGENT_EXECUTABLE_PATH` are read by the Go
CLI on every launch or open and forwarded in the request, so a daemon started
before the variables were set still honors them. No restart is required.

AliasMode resolves an explicit path first, then the environment, then
`~/.cloak-agent/backends/aliasmode/current.json`, then a bounded scan of
`~/.cloak-agent/backends/aliasmode` for an extracted build. Apostate resolves its
own browser through the SDK. A plain `open` inherits the selected backend through
the navigate request.

## Profiles, locking, cleanup

CloakBrowser keeps `~/.cloak-agent/profiles/<name>`. AliasMode and Apostate use
`~/.cloak-agent/profiles/<backend>/<name>`, so no engine reads another's data.
Each persistent directory gets `.cloak-agent.lock` with PID and owner. A live
owner blocks the second launch with its PID; a dead owner is reclaimed. The lock
is released on close, launch failure, or daemon shutdown. Named profiles survive
restart; unnamed launches use a temporary directory under the system temp dir
that is deleted on close.

## Verification run

Host: m1pro-server, macOS arm64 (darwin 27.2.0). Gate: `server-pressure gate
--kind heavy` returned GO.

| Check | Result |
| - | - |
| `go test ./...` | pass |
| `go build ./...` | pass |
| `npx vitest run` (full daemon suite) | 23 files, 178 passed, 8 skipped |
| New backend unit tests (`tests/backends.test.ts`) | 20 passed |
| Live AliasMode suite (`tests/backend-live.test.ts`) | 4 passed |
| Live Apostate suite | 4 passed |
| CLI launch, default backend on this host | `aliasmode` 159.0.8154.34 |
| Default fallback when AliasMode is absent | `apostate`, then `cloakbrowser` |
| Legacy named profile without `--backend` | `cloakbrowser` |
| Raw `--user-data-dir` without `--backend` | `cloakbrowser` |
| CLI launch, AliasMode | 159.0.8154.34 |
| CLI launch, Apostate | 155.0.8059.31 |
| Two concurrent keyless sessions, cookie isolation | pass on both alternates |
| Persistent profile across restart (localStorage) | pass on both alternates |
| Second writer on one profile | rejected with owner PID |
| Authenticated HTTP proxy | pass on both alternates |
| Locale `de-DE`, timezone `Europe/Berlin` | pass on both alternates |
| Headed and headless launch | pass on both alternates |
| Unsupported option rejection | pre-launch, exit 1, no browser started |
| AliasMode artifact integrity | SHA256 matched published SHA256SUMS.txt |
| Apostate artifact | installed and verified by the official SDK/CLI |
| Leftover Chromium processes after close | none |

The live suites are opt-in: `CLOAK_AGENT_LIVE_BACKENDS=1
CLOAK_AGENT_LIVE_BACKEND=aliasmode|apostate npx vitest run
tests/backend-live.test.ts --project unit`.

## Release and install verification

`goreleaser release --snapshot --clean` produced darwin arm64/amd64, linux
arm64/amd64, and windows amd64 archives. `shasum -a 256 -c checksums.txt`
passed for all five, and the archives carry `daemon/dist`, the release manifests,
and install scripts. The Windows ZIP was inspected, not executed.

The darwin arm64 archive was extracted and installed with both
`CLOAK_AGENT_INSTALL_DIR` and `CLOAK_AGENT_LINK_DIR` pointed at temporary
directories. The installer installed 28 production packages, exposed the link,
and the installed binary reported the snapshot version and the `backend` schema
enum. From that install, CloakBrowser 158.0.8127.36.1 and Apostate
155.0.8059.31 launched and closed; AliasMode 159.0.8154.34 launched with
`CLOAK_AGENT_ALIASMODE_PATH` set, which the CLI now forwards per command. The
temporary install, link, and socket directories were removed afterward.

The repository skill (`skills/SKILL.md`) and `docs/commands.md` document backend
selection, per-engine profiles, the unsupported-flag behavior, and the relevant
environment variables. Release archives include `skills/`; the published v0.9.0
darwin archive carries all five skill files.

## Release and distribution

Main fast-forwarded to `c97b0db` and tag `v0.8.0` was pushed. CI passed on macOS,
Ubuntu, and Windows, and the release job published six assets: five platform
archives plus `checksums.txt`. The release is public and not a prerelease.

Tag `v0.9.0` followed at `66e48e9`; CI passed and the release published six
assets. Installed v0.9.0 on m1pro-server, ashraf-m1max, and shams-m1. All three
report `cloak-agent v0.9.0` and expose `auto` in the launch schema. Existing
daemons keep their prior process until a new session starts, so no running
session was interrupted.

Default verification after upgrade: a fresh launch on each host reported
`aliasmode` 159.0.8154.34. The verified macOS arm64 build was copied to
`~/.cloak-agent/backends/aliasmode` on m1max and shams-m1; Gatekeeper allowed
it. The Apostate fallback still works when AliasMode is missing; m1max also
needed a one-off Apostate browser install with a longer download timeout
because the SDK's 30 second default expired on its link.

The skill library change was committed and pushed to the private skills
repository as `6127120`. m1max and shams-m1 fast-forwarded to that commit and ran
`skillshare sync`; m1max had unrelated local edits in `paseo-handoff`, so its
update used `git merge --ff-only` and left those edits in place.

## Observed limits and untested targets

- Cookie rows written by AliasMode on this macOS host are encrypted but no
  persistent OSCrypt key is stored, so cookies did not survive a restart. Stock
  Chrome under Playwright behaves the same here because Playwright passes
  `--use-mock-keychain`. Local storage and other profile data did persist.
  Apostate cookie persistence across restart was not separately asserted.
- Extensions were not exercised end to end on either alternate engine.
- Linux and Windows builds, Linux ARM64 Apostate, SOCKS/HTTPS proxies, proxy
  bypass on AliasMode, and cancellation with SIGKILL were not run on this host.
  Stale-lock reclamation is covered by a unit test.
- The AliasMode archive came from the official release with curl, so it carried
  no quarantine attribute. No xattr stripping or `spctl` override was used, and
  no Gatekeeper block appeared.
- AliasMode and Apostate are GPL-3.0 projects. The Apostate SDK is now a daemon
  dependency with its lockfile entry; redistribution should be reviewed against
  that license.
- The AliasMode desktop app and its Local API are untouched.

## Changed files

- `daemon/src/backends.ts`, `daemon/src/alternate-backends.ts`,
  `daemon/src/profile-lock.ts`: selection, compatibility checks, launchers, lock.
- `daemon/src/browser.ts`: backend branch, per-engine profiles, lock lifecycle,
  runtime diagnostics, isolated-window fallback.
- `daemon/src/stealth.ts`: backend-qualified profile paths and grouped listing.
- `daemon/src/protocol.ts`, `launch-options.ts`, `daemon.ts`, `actions.ts`:
  `backend` plumbing, launch diagnostics, profile backend selection.
- `cmd/parser_launch.go`, `cmd/parser.go`, `cmd/root.go`: `--backend`,
  `profile create --backend=`, doctor fields.
- Tests and docs: backend unit and live suites, parser tests, README, CHANGELOG.

## Reusable Lessons

Changing the default is safe only when existing named profiles are detected
first; raw user-data directories need an explicit engine. Prefer the new engine
for fresh sessions and resolve before launch.
A lock file beside the profile catches the multi-process case that an in-process
mutex cannot. Playwright's `--use-mock-keychain` makes Chromium cookie encryption
ephemeral on macOS, so profile persistence tests should assert storage that is
not OS-keychain encrypted unless the launcher owns the keychain path.
