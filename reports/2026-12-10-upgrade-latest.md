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

## Verification

The heavy-work gate allowed execution. Build and Go tests passed. The daemon suite recorded 101 passes, 2 skips, and 19 failures across two browser suites after the installed Chrome 158.0.8127.108 was refused. The rebuilt daemon reported that refusal for open, snapshot, and stealth status, and close succeeded. Native browser behavior remains unverified. The existing installation and system Chrome were left in place.

## Reusable Lessons

- Check the wrapper, browser build, and desktop security bulletin independently. A current wrapper can ship alongside a browser build below the project's security floor.
- Preserve launch errors through automatic CLI startup so a version refusal is visible from the first command.
