---
title: Chromium command parity baseline
date: 2026-12-11
tags: [browser, parity, release]
status: active
---

Scope is agent-browser v0.45.0's Chromium commands, flags, and observable behavior. Separate engines, browser attachment, MCP distribution, and the dashboard are outside the agreed scope. Keep cloak-agent's Go and Playwright architecture and its patched-browser floor. [Upstream Chromium action inventory](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/native/parity_tests.rs)

The upstream Chromium action test lists 151 identifiers. Cloak-agent recognizes 86 of those exact identifiers and has 14 additional public schema identifiers. Exact-name overlap measures protocol names only. Some remaining names map to existing commands, including keyboard and mouse operations, frame reset, viewport media settings, and video recording. Identical names still require argument and behavior checks.

| Command family | Remaining parity work |
|---|---|
| Find and interact | Locator aliases, multi-select, touch, fill and select preconditions, plus global literal argument handling |
| Capture and compare | Screenshot annotations, snapshot hints, snapshot, URL, and image diff commands, and recording options |
| Sessions and storage | State list, show, rename, clear, and clean. Cookie import, named authentication, and profile behavior |
| Tabs and browser controls | Background-tab lifecycle, isolated windows, clipboard, permissions, and retained settings after relaunch |
| Network and debugging | HAR capture, route CORS options, response inspection, React, vitals, and accessibility commands |
| Command behavior | Compare flags, JSON schemas, output shapes and errors, then run paired local-fixture cases through both actual Chromium CLIs |

Recent ports cover nested frames, evaluation in the selected frame, click modifiers, browser state replay, literal storage keys, multi-match snapshots, cookie attributes, and download capture. An isolated fixture passed on both the official agent-browser v0.45.0 binary and the cloak-agent checkout for navigation, multi-match snapshots, cookie attributes, and downloads. Exact upstream stealth behavior depends on a CloakBrowser Chromium build that meets the security floor. System Chrome can exercise the Playwright wrapper and shared browser commands today.

## Reusable Lessons

- Use the upstream native action inventory to find gaps and the public CLI to verify aliases, options, and behavior independently.
- Keep verified browser command parity distinct from bot-detection scores and from cross-build archive verification.
