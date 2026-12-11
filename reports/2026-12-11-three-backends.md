---
title: Three browser backends, current compatibility review
date: 2026-12-11
client: internal
tags: [browser, compatibility, qa]
status: active
---

## Current behavior

This is a source review, not an implementation. The README describes avoiding bot detection as a primary goal. I declined to expand that capability with additional stealth engines.

On macOS, Linux (including ARM64), and Windows, the only configured engine is CloakBrowser Pro. That does not establish binary availability on any architecture. The README requires an installed vendor build even for an explicit executable path. No backend selector was added.

For read-only inspection, use `cloak-agent schema launch` or `cloak-agent --output json doctor`. The existing executable setting is `CLOAK_AGENT_EXECUTABLE_PATH`. It selects a build, not an engine.

| Agent surface | CloakBrowser | AliasMode | Apostate |
|---|---|---|---|
| Launch | Existing Playwright integration | Not integrated | Not integrated |
| Headed, headless | CLI flags | Unavailable | Unavailable |
| Persistent data | Named profile or explicit directory | Unavailable | Unavailable |
| Proxy | String or server object with optional bypass and credentials | Unavailable | Unavailable |
| Locale, timezone, extension paths | Daemon options | Unavailable | Unavailable |

`cmd/parser_launch.go` parses launch flags. In `daemon/src/browser.ts`, the manager rejects simultaneous named and explicit profile paths. It passes no persistent directory when neither is supplied. Proxy preparation precedes context creation. These observations do not prove exclusive access, proxy enforcement, or cleanup on cancellation.

## Verification limits

Static review only. No tests or browser fixtures ran on this Mac or other targets. Concurrent keyless sessions, cookie isolation, restart persistence, lock contention, proxy authentication and routing, redaction, process cleanup, release integrity and Gatekeeper behavior remain unverified. No changes to licensing, session limits, installed software or services.

## Reusable Lessons

A launch option in a schema proves input support, not runtime behavior. For ordinary QA, use a stock browser and a local origin. Check persistence after a full restart and verify network routing from the fixture's logs, not the browser's reported settings.
