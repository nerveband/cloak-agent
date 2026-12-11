---
title: Upstream release comparison
date: 2026-12-11
tags: [dependencies, parity, release]
status: active
---

Compared the ten agent-browser releases from v0.39.2 through v0.45.0 with cloak-agent's local Chromium workflow, using a checkout of v0.45.0 at `f0a9835` to check parser behavior. CloakBrowser's wrapper is at 0.8.0. Its latest Pro build, Chromium 158.0.8127.36.1, falls below this branch's 159.0.8154.58 security floor. [agent-browser releases](https://github.com/vercel-labs/agent-browser/releases) · [CloakBrowser releases](https://github.com/CloakHQ/CloakBrowser/releases)

| Upstream work | Cloak-agent status |
|---|---|
| Nested frames, ref targeting, frame evaluation, and literal storage keys | Added iframe targeting from the selected frame and frame-scoped `eval`. Bulk storage reads preserve `__proto__`, and an explicitly empty key is readable. |
| Snapshot and pointer reliability | Exposed click buttons and modifiers in the CLI. Existing refs bind to the captured DOM node. Playwright handles locator actionability and keyboard state. Multi-match snapshot scopes, annotations, and snapshot hints remain gaps. |
| Downloads, state, and browser controls | Missing persistent download waits, state inventory, live state restore, background-tab controls, and full cookie CLI options. Saved-state application uses Playwright launch options. |
| Chrome security, streaming, and WebMCP | The browser version floor is enforced. The local stream already rejects browser origins. WebMCP availability on Chrome 159 still needs a native check. |
| Providers, Firefox and other browser engines, attach mode, MCP transports, saved flows, dashboard, and npm packaging | Outside the local Chromium release model used in previous upstream reviews. |

The prior PR cycle records scope and verification, runs native tests and the CLI audit, and validates local release archives before publication. [Tailgate PR](https://github.com/nerveband/cloak-agent/pull/1) · [Patch PR](https://github.com/nerveband/cloak-agent/pull/2) · [Chrome security PR](https://github.com/nerveband/cloak-agent/pull/3)

## Reusable Lessons

- Read each upstream release since the last reviewed tag. Separate shared CLI behavior from engine and distribution features.
- Archive checks can verify packaged files and checksums while native browser tests are blocked by an older installed Chrome.
