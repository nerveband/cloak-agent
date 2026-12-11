---
title: Chromium command parity with agent-browser v0.45.0
date: 2026-12-11
tags: [browser, parity, release]
status: active
---

The scope is agent-browser v0.45.0's Chromium CLI. Separate engines, browser attachment, MCP distribution, and the dashboard are outside the agreed scope. The upstream native action inventory has 151 identifiers. The audit found schemas for 150 of the 151 identifiers. The remaining identifier, device_list, lists Xcode simulators and belongs to the excluded iOS backend. The inventory omits some newer experimental commands and cannot establish output compatibility by itself. [Upstream action inventory](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/native/parity_tests.rs)

This pass adds frame-aware semantic and positional locators, text extraction, touch taps, multi-option select by label or value, tab list and numeric close, link destinations on snapshots, and literal option-looking values after the argument marker. State files support named save and load, inventory, rename, count summaries, age-based cleanup, and deletion. State summaries omit cookie and storage values. HAR capture supports all, text, and no response bodies, with private exports and retry after a failed output write.

| Family | Verified work |
|---|---|
| Snapshots and images | Cursor hints, numbered annotations, and snapshot, URL, and image diffs passed on both binaries against the same loopback fixture. |
| Tabs and browser settings | Background modes, isolated windows, clipboard, permissions, and settings across relaunch implemented and verified. The upstream headless clipboard difference is recorded below. |
| Sessions and storage | Automatic restore, portable sessionStorage, encrypted state, cookie import, and named login passed the loopback comparison. |
| Network and debugging | CORS route fulfillment, response bodies, React diagnostics, vitals, and accessibility audits implemented and checked. |
| Command contract | Added native protocol aliases, batch, streaming controls, saved flows, recording options, and WebMCP invocation controls. Verified gaps are below. |
| CloakBrowser launch API | Added local runtime selection, safe overrides, persistent profile paths, license input, and HTTP(S) and SOCKS relay support. |
| Snapshot performance | Batched ref resolution, kept a per-document ref index, and added tree-only output. |

The official agent-browser binary and the cloak-agent checkout both passed a loopback fixture for positional and placeholder locators, multi-select by label, and HAR text capture. The cloak-agent fixture also saved, listed, summarized, and renamed named state, then replayed its cookie after restarting Chrome and the daemon.

Build and Go tests passed at source commit `a4e9245`. The daemon suite passed
148 tests with four skips. Two skips cover Linux-only CA trust and two depend
on native WebMCP availability. Native tests used Google Chrome 159.0.8154.59
with the sandbox enabled, CloakBrowser 0.8.0 and Playwright 1.65.2. CloakBrowser
Pro Chromium 158.0.8127.36.1 remains below the 159.0.8154.58 floor.
[CloakBrowser releases](https://github.com/CloakHQ/CloakBrowser/releases)

The capture tests also verified actionable cursor refs, temporary overlay cleanup, PNG diff artifacts, and that URL comparison leaves the active tab on the second URL. Image baselines support PNG and JPEG, the two screenshot output formats. Cloak-agent retains its existing base64 response for unannotated captures without a path.

Both CLIs passed the loopback freeze and thaw workflow, isolated cookie storage in a new window, and carried viewport scale, color scheme, and reduced motion across an explicit relaunch. Cloak-agent uses a separate sandboxed Chromium process for an isolated window so persistent profiles can open one without sharing storage. Cloak-agent also transferred fixture text through headless copy and paste. Upstream reported success for both clipboard commands but left the fixture input empty in that comparison.

Both binaries passed encrypted state replay and named login against the same fixture. Cloak-agent uses the upstream encrypted state format and accepts named credential passwords through standard input. The daemon tests cover portable sessionStorage, encrypted state, cookie import, and the same-origin restriction on automated login.

Both CLIs passed the same loopback fixture for CORS preflight and response fulfillment, React tree/inspect/render/Suspense, Web Vitals, and WCAG audits. The daemon tests separately checked body retrieval, request clearing, and an isolated cross-origin iframe audit. Cloak-agent uses axe-core 4.14.1. The reference embeds 4.12.1, so individual rules may differ.

The paired command fixture verified base64 and standard-input evaluation, indexed batch results, default screenshot files, saved fetch replay, and recording with a contact sheet. Daemon regressions also exercised native input, init-script removal, retained time zone, CDP object handles, batch errors, and the saved-flow write gate. Saved flows currently replay captured same-origin fetch/XHR requests through the browser context. The reference can also try direct and UI-command replay and performs more response-shape validation. DevTools uses Chromium’s headed DevTools window instead of the reference’s inspection server. Cloak-agent retains its structured error and exit-code contract and accepts credential passwords through standard input. These differences prevent a claim of full command-contract equivalence.

The startup fixture passed on both CLIs for script execution before the first
page script, dedicated profile paths, state-file launch, and Chromium argument
lists. Cloak-agent accepts a state file together with a dedicated profile.
The reference rejects this combination. The audit also found reference flags
for domain restrictions, general action policy and confirmations, daemon
namespacing, output boundaries, and output limits that lack equivalent
cloak-agent controls.

The wrapper audit covered normal and persistent Playwright contexts, headless
mode, extensions, viewport and window arguments, explicit seed/platform/GPU
hints, default fingerprint toggles, human behavior presets and overrides, locale
and time zone aliases, GeoIP, color scheme, user agent, profiles, proxy
authentication and bypass, license input, and local build pins. Raw launch
options expose timeout, slow motion, and signal handling. Cloak-agent owns the
executable, environment, and sandbox flags. The library's download/cache
mutations and its separate Puppeteer adapter are outside this launcher.
The Chrome tests passed authenticated HTTP navigation and request-client
tunneling, direct bypass, SOCKS5 authentication with proxy-side DNS, persistent
seed reuse, and explicit locale, time zone, and color scheme. Vendor license
validation and public GeoIP were untested. The current Pro release is below the
floor, so its native fingerprint and WebRTC behavior cannot be verified here.

The browser-use audit covered parallel acquisition of page state, indexing
nodes for actions, and returning only relevant interactive data. Cloak-agent
keeps Playwright's accessibility extraction, batches independent ref
resolution, applies explicit depth limits during capture, and renders ref
labels in one pass. It reuses node identities while a document is live. It
still takes a fresh accessibility snapshot on every call, including delta
requests, so DOM edits cannot leave cached output stale. [browser-use DOM service](https://github.com/browser-use/browser-use/blob/main/browser_use/dom/service.py)

Local benchmark with system Chrome, 240 interactive controls across 120
sections, one warmup and five measured CLI runs per mode. Medians include
command roundtrip time. Output measurements are JSON bytes.

| Command | Before | After | Bytes |
|---|---:|---:|---:|
| Interactive snapshot | 1,329 ms | 486 ms | 7,730 |
| Full snapshot | 2,180 ms | 667 ms | 23,625 |
| Unchanged interactive delta | 1,477 ms | 447 ms | 160 |
| Hover by ref | 272 ms | 196 ms | 68 |
| Interactive snapshot with `--text` | | 455 ms | 7,643 |

Interactive output on this fixture used about a third of full snapshot bytes.
An unchanged delta omitted the tree. `--text` omits metadata and can print
the bare tree with `--output human`. Hover timing varied between runs and
does not establish a change to action latency.

## Release verification

GoReleaser produced `0.6.0-SNAPSHOT-a4e9245` from a clean clone. Checksums
passed for both Darwin and both Linux tarballs and the Windows ZIP. All five
archives included the compiled daemon and both locked npm manifests. Native
installation and execution were verified on Darwin arm64. The remaining
archives were verified as cross-builds.

The final loopback run passed the paired capture, tabs, sessions, diagnostics,
command, and startup fixtures. The separate SOCKS fixture passed as well. The
reference's headless clipboard behavior remains documented above.

The stock Chrome smoke opened example.com, returned interactive refs, ran
the stealth check and closed Chrome. It reproduced 27 passes and the four
previously disclosed failures across 56 rows. The failing rows were
CHR_MEMORY, HEADCHR_UA, User Agent (Old), and WebDriver (New). The user
previously approved local installation with those results.

The managed install replaced `0.6.0-SNAPSHOT-b498ac1` with
`0.6.0-SNAPSHOT-a4e9245`. The command on PATH returned the new version and
repeated the smoke in an isolated daemon session. The previous managed release
remains available for rollback. Both pre-existing backup files passed
SHA-256 comparison after activation.

## Reusable Lessons

- Compare public commands on both binaries against a loopback fixture. A protocol name match alone cannot establish CLI compatibility.
- Use explicit Chrome version and sandbox checks. A wrapper upgrade does not make an older Chromium build safe to launch.
- Keep browser-state files and HAR exports private. Verify replay from a fresh daemon so an existing cookie cannot make the test pass.
- Recheck session settings after a real navigation. Chrome can preserve color
  emulation while clearing the selected media type during the same transition.
