# Changelog

## 0.12.0 (2026-12-14)

- Manage automatic upgrades on macOS, Linux and Windows with
  `cloak-agent auto-update enable`, `disable`, `status` and `check`.
- Run `enable` to migrate the previous Mac scheduler. Ordinary commands no
  longer contact GitHub for update notices.
- Verify a candidate daemon before activation. A failed probe preserves the
  selected release and pauses scheduled upgrades. Manual rollback remains available.

## 0.11.0 (2026-12-14)

- Enable automatic updates on macOS with `./scripts/auto-upgrade-macos.sh enable`
  from the extracted release. The job checks GitHub at login and every six hours.
- Test each new daemon in a separate session. If the check fails, pause automatic
  updates and attempt to restore the previous version. Active sessions keep running.

## 0.10.0 (2026-12-14)

- Use `--wait-lock 30s` on launch or open to wait for a local profile writer.
  Timeouts report the owner, return exit code 70 and allow retries.
- Run parallel sessions with `--readonly --profile NAME`. Each gets a temporary
  copy that is discarded on close. Website actions can still affect the account.
- See active writers in `profile list` and use the documented headed login flow
  to refresh a client login before opening new snapshots.

## 0.9.1 (2026-12-13)

- Enable the Chromium sandbox (`chromiumSandbox: true`) and match CloakBrowser
  Playwright default-arg exclusions on AliasMode launches, including removing
  `--disable-extensions` when extensions are passed.
- Apply WebRTC/QUIC privacy flags (`browserPrivacyArgs`), `--disable-background-networking`,
  sandbox enforcement, and context-settings replay across relaunches on Apostate,
  allow Tailgate's internal `<-loopback>` bypass on Apostate, and preserve
  `allowedDomains` service-worker blocking and launch context options in isolated
  windows on alternate backends.
- Fix `cloak-agent doctor` to respect `CLOAK_AGENT_INSTALL_DIR`, auto-discover
  extracted AliasMode builds without `current.json` (and fall back when a receipt
  is stale), and report cached Apostate binary paths and installation state.
- Keep `CLOAK_AGENT_EXECUTABLE_PATH`, `CLOAK_AGENT_ALIASMODE_PATH`, and
  `CLOAK_AGENT_APOSTATE_PATH` isolated per engine during default and `auto`
  launches, add Windows `.exe` discovery and natural version sorting for AliasMode,
  and forward `--headed` on `open`/`navigate` to warm daemons.
- Fix `profile create` and `profile list`: accept `--backend <name>` in addition
  to `--backend=<name>`, avoid auto-launching a browser for `profile create`,
  respect `CLOAK_AGENT_BACKEND` and `CLOAK_AGENT_INSTALL_DIR`, include all
  backends in `profile list` and `--count`, validate profile names, and avoid
  leaving empty profile directories after failed launches.
- Make `daemon stop` and `daemon restart` send `SIGTERM` before `SIGKILL` so
  transient profile directories, profile locks, and `.stream` files clean up
  gracefully; automatically recycle idle version-mismatched daemons while leaving
  active sessions untouched; reset `effectiveBackend` on `close()`; and align CLI
  help text and `skills/SKILL.md` with the v0.9 default backend order.

## 0.9.0 (2026-12-11)

- Prefer AliasMode for new sessions when it is installed, then Apostate where
  supported, then CloakBrowser. Named profiles keep their existing engine, and
  raw `--user-data-dir` paths stay on CloakBrowser unless an engine is named.

## 0.8.0 (2026-12-11)

- Add selectable AliasMode Chromium and Apostate backends beside CloakBrowser.
  Choose with `--backend` or `CLOAK_AGENT_BACKEND`; CloakBrowser remains the
  default. Unsupported backend options fail before launch, profiles are stored
  per backend with an exclusive writer lock, and diagnostics report the
  effective backend, version, and executable.
- Read backend environment settings per command so a running daemon honors
  them, auto-discover extracted AliasMode builds, and ship the agent skill in
  release archives.

## 0.7.0 (2026-12-11)

- Require the installed CloakBrowser Pro Chromium and reject stock Chrome.
  Use the vendor's 158.0.8127.36.1 release as the supported baseline.
- Enforce proxy-safe WebRTC settings, disable page peer connections on proxied
  sessions, and remove HeadlessChrome markers from headless UA overrides.
- Run isolated windows and bundled DevTools in separate contexts within one
  CloakBrowser process. Restore HTML replacement and WebM recording on the
  licensed runtime.

- Add namespace isolation, domain allowlists, action policies and confirmations,
  and browser output boundaries and limits. Recover safety settings after a
  daemon restart.
- Replay saved flows through direct HTTP, browser fetch, and recorded UI actions.
  Verify recorded JSON response shapes and report replay attempts.
- Serve the bundled Chrome DevTools frontend on loopback for the active page,
  including headless sessions.

- Add local Chromium version pins, dedicated profile directories, color
  scheme, license file support, and controls for default fingerprint args.
  Keep the browser sandbox and minimum version check on every launch.
- Support HTTP(S) and SOCKS proxies with optional authentication and bypass
  rules. Keep proxy credentials out of Chromium command-line arguments.
- Add snapshot and image comparisons, annotation, tab lifecycle and isolated
  windows, encrypted session restore, response bodies, and WCAG diagnostics.
- Resolve snapshot refs in bounded batches, limit extraction with `--depth`,
  and return the actionable tree alone with `snapshot --text`.
- Accept Chromium argument lists, explicit profile paths, and startup scripts
  on navigation. Restore print media after a new tab's first navigation.

- Add managed browser state files with list, count summaries, rename and
  cleanup. Named state files use the same cookie and storage replay as explicit
  paths.
- Add HAR recording with selectable response bodies and private output files.
- Add frame-aware semantic and positional locators, touch taps, select by label
  or value, and multiple option selection. Support explicit tab listing and
  closing tabs by numeric index.
- Add link destinations to interactive snapshots with `--urls` and preserve
  literal option-looking text after `--`.

- Capture all matching snapshot scopes and keep each element's ref stable.
  Scope cookie reads by URL and preserve cookie attributes on writes.
- Save a download by clicking a ref or wait for a download already in progress.

- Restore cookies, localStorage, and IndexedDB with `state load`. Save state
  files atomically with owner-only permissions on Unix.

- Review agent-browser releases through v0.45.0. Enter nested iframes by selector
  or snapshot ref and run `eval` in the selected frame. Preserve keys like
  `__proto__` and the empty string in storage reads. Expose mouse buttons and
  held modifiers for `click` and `dblclick`.

- Raise the Chromium floor to 159.0.8154.58 for the December 8 Chrome Stable
  security update, including CVE-2026-147933, in the former stock Chrome runtime.
- Upgrade CloakBrowser to 0.8.0, Playwright Core to 1.65.2, ws to 8.23.2,
  tar to 8.1.7, Vitest to 5.1.2, and Node 22 types to 22.20.8. Translate
  viewport options to browser window dimensions for CloakBrowser 0.8.0.
- Upgrade the Go baseline to 1.27.5, refresh Go modules, and update setup-go
  to 7.1.0 and setup-node to 7.2.0 in CI.

- Security (CVE-2026-118306, -118331, -118344, -118348): launch the installed
  Google Chrome, or `--executable-path`, with the Chromium sandbox on, and
  refuse any browser older than Chromium 156.0.8078.73. CloakBrowser's
  `--no-sandbox` default is dropped; cloak-agent supplies the fingerprint seed
  itself and keeps the per-profile `.cloakbrowser-seed`.
- Never download a browser: `cloak-agent install` no longer runs
  `cloakbrowser install`, and the `launch --release-channel` and
  `--browser-version` download controls are removed. No CloakBrowser build met
  the floor at release (keyless macOS 145, Pro 155, preview 156.0.8078.47).
- Upgrade the CloakBrowser wrapper to 0.7.0.

## 0.6.0 (2026-10-21)

- Compare agent-browser releases through v0.39.1. Add snapshot deltas with
  revisions and reconstructible line patches; `--full` refreshes the baseline.
- Keep snapshot refs bound to surviving DOM elements. Replaced elements cannot
  inherit old refs. Scope snapshots to the requested selector and active frame,
  including selected roots and open shadow DOM. Element counts also resolve refs
  within the selected frame.
- Add `screenshot --if-changed` with an optional changed-pixel fraction threshold.
  Isolate history by tab and capture mode; unchanged captures omit image output
  and leave the requested output file untouched.
- Report `outcome_unknown` with `retryable: false` after a mutating command loses
  its daemon response. Invalid or mismatched responses receive the same treatment.
  Existing sessions with a different daemon version also reject automatic retry.
- Reject invalid snapshot and screenshot arguments. Correct schema safety
  metadata for evaluation, keyboard input, frame selection, profiler operations,
  file output, and semantic actions.
- Upgrade CloakBrowser to 0.6.3, Playwright Core to 1.64.1, ws to 8.22.0,
  Zod to 4.6.7, TypeScript to 7.0.2, Vitest to 5.0.5, and Go dependencies.
  Require Node.js 22.12+ and Go 1.26.10+ for source builds.

## 0.5.1 (2026-09-14)

- Install and upgrade complete checksum-verified bundles into immutable release
  directories. Activate a matching executable/daemon pair through one pointer;
  add equal-version repair and rollback without terminating existing sessions.
- Bind daemon lookup to the executable rather than the working directory, verify
  component versions, and reject incompatible active daemons with recovery guidance.
- Make recording output transactional, handle encoder death and stdin failures,
  bound teardown, preserve active takes on invalid restart, use exact-rate monotonic
  timing, and report actual output-file bytes.
- Invalidate refs across page transitions and merge dynamic media settings.
  Explicit tabs await setup; popup first-script media inheritance is not guaranteed.
- Keep stream input pinned to the pictured page, reject all supplied Origins
  including null/file origins, and serialize stream lifecycle operations.
- Add opt-in capability-detected WebMCP list/call with frame selection and bounds.
  Correct the prior claim that WebMCP requires a licensed Chromium 151 runtime.
- Require Node.js 22+ for cloak-agent. Fix ffmpeg CI prerequisites and platform
  CA tests, replace the wording-based CLI score with isolated behavioral checks,
  and gate release publication on CI. Snapshot manifests match the built version.
- Correct the prior SSH ownership diagnosis: an unmapped agent namespace can show
  root-owned host files as nobody; that is not evidence of host corruption.

The v0.5.0 entries below describe the original release intent. Recording failure
handling, timing, popup guarantees, and updater completeness were overstated there
and are corrected by this remediation.

## 0.5.0 — 2026-09-14

- Replace the `record` stubs with real video recording. `record start <path>
  [--fps N]`, `record restart`, and `record stop` capture the active page through
  a dedicated CDP screencast piped into `ffmpeg` at 1-60 fps (default 30),
  holding frames so a static page still produces a correctly timed file.
  `.webm` encodes with libvpx and any other extension with libx264. Missing
  ffmpeg, an extensionless path, or an out-of-range rate fails before any
  browser or file state changes; an empty take reports `No frames captured`
  instead of leaving a broken file; `record restart` keeps the previous take.
- New tabs inherit the session's setup before their first navigation, including
  page-level media emulation that previously applied only to the active page.
- Refs are invalidated when the active page navigates (full document, History
  API, or fragment), so a click after navigation reports a stale ref instead of
  binding to whatever now matches the old role and name.
- The viewport stream emits `url` messages and stamps `metadata.url` on frames
  for the streamed page's main-frame navigation. The stream handshake now
  requires a loopback `Host` header in addition to the existing origin checks,
  closes the inbound payload at 256 KB, and schema-validates client input.
- `doctor` reports ffmpeg availability for recording.
- Update the locked CloakBrowser wrapper from 0.5.8 to 0.5.10 (humanized
  selector fixes, seat reporting in `info`, license and geoip launch-abort
  behavior). The keyless Linux x64 runtime remains Chromium 146.0.7680.177.5;
  a license key selects the Chromium 151 Pro build.

## 0.4.3 — 2026-08-24

- Scope update-check caches to the installed version so an upgrade never
  advertises an older cached release as newer.

## 0.4.2 — 2026-08-24

- Update the locked CloakBrowser wrapper from 0.5.3 to 0.5.8. The latest free
  Linux runtime remains Chromium 146.0.7680.177.5.

## 0.4.1 — 2026-08-24

- Make the Unix installer consume prebuilt release archives directly instead
  of requiring the source-only `scripts/build.sh`.

## 0.4.0 — 2026-08-24

- Add Linux private proxy CA trust through `--ca-cert`, isolated temporary NSS
  databases, PEM bundle and DER validation, and explicit `--no-ca-cert`
  clearing without disabling ordinary TLS verification.
- Sync the compatibility review through agent-browser 0.35.0. External Chrome
  tab pinning and provider-specific deployment skills remain intentionally
  outside cloak-agent's local CloakBrowser architecture.

## 0.3.1 — 2026-08-03

- Fix parsing of the documented `tailgate import --route NAME` form.

## 0.3.0 — 2026-08-03

- Add native per-browser Tailgate routing through a loopback-only SSH dynamic
  SOCKS tunnel, with direct mode, named routes, setup/import/doctor/status/stop,
  strict key-only SSH, recovery state, and route/profile isolation.
- Add XDG-aware fresh-install setup, ssh-agent support, Browser Harness
  compatibility discovery/import, atomic staged installation, and a preserving
  uninstall path.
- Lock CloakBrowser 0.5.3, Playwright Core 1.62.1, and ws 8.21.2; document
  current CloakBrowser/runtime and agent-browser parity decisions.
- Harden structured lifecycle, schema/help/docs alignment, stale-state recovery,
  local SOCKS/control endpoint validation, atomic loopback-port reservations,
  and direct/routed profile recovery across daemon restarts.
