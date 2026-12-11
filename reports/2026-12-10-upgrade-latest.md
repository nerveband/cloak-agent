---
title: Upstream dependency upgrade
date: 2026-12-10
tags: [dependencies, chromium, security]
status: active
---

## Version changes

| Dependency | Before | After |
|---|---|---|
| CloakBrowser npm | 0.7.0 | 0.8.0 |
| CloakBrowser upstream Pro Stable | 155.0.8059.39 | 158.0.8127.36.1 (below the new floor) |
| Playwright Core | 1.64.1 | 1.65.2 |
| ws | 8.22.0 | 8.23.2 |
| tar override | 7.5.22 | 8.1.7 |
| Vitest | 5.0.5 | 5.1.2 |
| Node 22 types | 22.20.5 | 22.20.8 |
| Go | 1.26.10 | 1.27.5 |
| go-selfupdate / x/sys | 1.7.0 / 0.49.0 | 1.7.1 / 0.51.0 |
| setup-go / setup-node | 7.0.0 / 7.1.0 | 7.1.0 / 7.2.0 |
| Chromium minimum | 156.0.8078.73 | 159.0.8154.58 |

Checked `npm view`, `gh release list`, the Go download index, and `go list -m -u all` before and after updating. pngjs, Zod, TypeScript, PNG and WebSocket types, checkout, upload-artifact, and goreleaser-action were current. Node types track the supported Node 22 line. `go get -u ./...` updated the project's dependencies, including go-selfupdate's move to go-github/v93. Remaining module updates belong to the upstream dependency graph outside the project's build and test packages. [Go downloads](https://go.dev/dl/)

## Compatibility and security

CloakBrowser 0.8.0 requires Node 22.12, already the minimum here, and rejects launch-time viewport emulation. The CLI converts viewport dimensions to Chromium's window-size flag. Upstream also moved to tar 8 and supports Playwright 1.65. The application still uses system Chrome with the sandbox enabled and rejects an explicit sandbox disable flag. [CloakBrowser changelog](https://github.com/CloakHQ/CloakBrowser/blob/main/CHANGELOG.md) · [Pro build](https://github.com/CloakHQ/CloakBrowser/releases/tag/chromium-v158.0.8127.36.1-pro)

The new floor follows December 8 desktop Stable, which fixes CVE-2026-147933 and other vulnerabilities. [Chrome security bulletin](https://chromereleases.googleblog.com/2026/12/stable-channel-update-for-desktop_01009249016.html)

Chrome 160.0.8195.19 was in an Early Stable rollout for a small Windows and
macOS cohort as of December 11. The December 8 security bulletin remained the
broad desktop baseline reviewed for this upgrade. [Chrome Early Stable bulletin](https://chromereleases.googleblog.com/2026/12/early-stable-update-for-desktop_01645175185.html?hl=en)

## Verification

The first native run refused Chrome 158.0.8127.108 because it was below the floor. With user approval, Google's updater installed Chrome 159.0.8154.59. Browser tests, sandboxed navigation, interactive snapshots, loopback proxy routing, and cookie and localStorage replay then passed. The stock Chrome stealth diagnostic returned 27 passes and four failures. The user approved installing the local snapshot with those results disclosed, and the original binary and bundle pointer were backed up.

The December 11 Chromium command follow-up passed the Go tests and the daemon suite with 128 passes and four skips. Its comparison against the official agent-browser v0.45.0 binary and the remaining gaps are recorded in the [Chromium parity report](2026-12-11-chromium-command-parity.md).

## Reusable Lessons

- Check the wrapper, browser build, and desktop security bulletin independently. A current wrapper can ship alongside a browser build below the project's security floor.
- Preserve launch errors through automatic CLI startup so a version refusal is visible from the first command.
