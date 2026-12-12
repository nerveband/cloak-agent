# cloak-agent

Browser automation CLI for AI agents that websites can't detect.

Most browser automation tools get flagged by bot detection within seconds. cloak-agent doesn't. It pairs a Go CLI with [CloakBrowser](https://github.com/CloakHQ/CloakBrowser)'s stealth Chromium — a browser patched at the C++ source level so detection sites see a real browser, because it is one.

The CLI is built for AI agents, not humans. Every command returns compact text. Page snapshots use accessibility tree refs (`@e1`, `@e2`) instead of raw HTML, cutting token usage by 10-50x. Agents send one shell command per action and get back exactly what they need.

```bash
cloak-agent open https://example.com
cloak-agent snapshot -i
# - link "More information..." [ref=e1]

cloak-agent click @e1
cloak-agent stealth status
# All 30 detection tests passed
```

## How it works

Two processes, one job:

1. **Go CLI** (this binary) — parses your command, sends JSON over a Unix socket, prints the response. Sub-millisecond overhead.
2. **Node.js daemon** (runs in background) — manages the stealth Chromium browser via Playwright. Starts automatically on first command, stays alive between commands.

The daemon runs a locally installed CloakBrowser Pro Chromium with its sandbox enabled.
It reads the vendor cache for the selected channel or version. An explicit
`--executable-path` or `CLOAK_AGENT_EXECUTABLE_PATH` must point to an installed
CloakBrowser build. Launch fails if the vendor binary is missing or unsupported.

## Browser backends

Three Chromium engines are selectable. CloakBrowser stays the default, so
existing invocations, profiles, licenses, and stealth behavior do not change.

```bash
cloak-agent launch https://example.com --backend aliasmode
CLOAK_AGENT_BACKEND=apostate cloak-agent open https://example.com
```

| Backend | Published builds | Selection |
| - | - | - |
| `cloakbrowser` (default) | Vendor Pro build for the host | Always available to existing callers |
| `aliasmode` | macOS arm64/x64, Windows x64, Linux x64 | `--backend aliasmode` |
| `apostate` | macOS arm64/x64, Linux x64/arm64, Windows x64 | `--backend apostate` |

`--backend auto` picks AliasMode where it publishes a build and Apostate on
Linux ARM64, where AliasMode does not. The launch response and
`cloak-agent doctor` report the effective backend, version, and executable.
Environment variables are read per command, so a warm daemon still honors a
later `CLOAK_AGENT_BACKEND` or engine path.

### AliasMode Chromium

AliasMode is a standalone Chromium build, driven through the daemon's existing
Playwright launcher. Install it from the
[releases page](https://github.com/aliasmode/aliasmode-chromium/releases), check
the asset against `SHA256SUMS.txt`, then point the daemon at the binary:

```bash
export CLOAK_AGENT_ALIASMODE_PATH=/path/to/Chromium.app/Contents/MacOS/Chromium
```

Without either setting, the daemon finds a build extracted under
`~/.cloak-agent/backends/aliasmode`. Alternatively, write `current.json` with
`{"executable": "..."}`. The build must match the host architecture.

### Apostate

Apostate's Node SDK is a daemon dependency and resolves, downloads, and verifies
its own browser. `npx apostate install` pre-installs it; `CLOAK_AGENT_APOSTATE_PATH`
overrides the executable. The SDK drives this repository's `playwright-core`, so
the daemon keeps one driver stack.

### Compatibility and profiles

Options an engine cannot honor fail before launch, naming the flag and pointing
back to `--backend cloakbrowser`. AliasMode maps seed, platform, locale,
timezone, window size, extensions, proxy, and launch args. Apostate maps seed,
platform, locale, timezone, GeoIP, proxy, user agent, and args; it rejects
extensions, viewport, color scheme, TLS overrides, context options, proxy
bypass, and CloakBrowser-only licensing, humanization, and WebMCP options.

Named profiles live under `~/.cloak-agent/profiles/<name>` for CloakBrowser and
`~/.cloak-agent/profiles/<backend>/<name>` for the others. A lock file stops two
processes from writing one profile; distinct profiles run together. Launches
without a profile use a temporary directory that is removed on close.

AliasMode and Apostate are GPL-3.0 projects; review their licenses before
redistributing their binaries.

## Install

### Prerequisites

- Go 1.27.5+
- Node.js 22.12+
- npm

### From source

```bash
git clone https://github.com/nerveband/cloak-agent.git
cd cloak-agent
make build
```

This builds the Go binary (`./cloak-agent`) and compiles the daemon TypeScript. The `install` flow below also installs daemon dependencies.

### Install globally

```bash
make install
# or, from a source checkout or an already installed binary layout:
./cloak-agent install
```

Source installs copy the binary and daemon to `~/.cloak-agent/`, install daemon production dependencies, and expose `cloak-agent` through an existing writable PATH directory when possible. If no writable PATH directory exists, the installer links to `~/.local/bin` and prints the PATH line only when needed. Installed-layout installs run the same daemon/bootstrap steps in place. The CLI installer leaves the browser cache alone. Install the licensed vendor build separately with the official `cloakbrowser install` command.

Release archives bundle the Go CLI with the compiled daemon and its locked npm
manifests. Keep the executable and `daemon/` directory together, then run
`./cloak-agent install` on Linux or macOS. On Windows, extract the complete ZIP
and run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
```

This installs the daemon dependencies in the extracted
layout. Windows CI verifies the native Go build and unit-level daemon behavior.
Browser execution still requires an explicit native Windows runtime test; a Go
cross-build is not a native test.

To remove only the installed executable and daemon while preserving browser
profiles, Tailgate config, and state:

```bash
./scripts/uninstall.sh
```

Use `./scripts/uninstall.sh --purge` only when you explicitly want those user
profiles and config roots removed as well.

Current runtime baseline (locked in `daemon/package-lock.json`):

- `cloakbrowser` `0.8.0` for the launch wrapper (stealth flags, humanize, geoip). Its binary download is disabled.
- `playwright-core` `1.65.2` for browser control.
- `proxy-chain` `3.0.4` for authenticated HTTP and SOCKS proxies. Optional GeoIP
  lookup uses `mmdb-lib` `3.0.5` and `socks-proxy-agent` `10.1.0`.
- `ws` `8.23.2` for the optional CDP-backed local viewport stream server.

The minimum supported vendor release is CloakBrowser Pro `158.0.8127.36.1`.
Check the CloakBrowser release notes for its security fixes. WebMCP availability
depends on the installed vendor build.

CloakBrowser 0.8.0 sizes the browser window instead of emulating a viewport.
The CLI's `--viewport WxH` flag now sets the window size. An explicit
`--arg --window-size=W,H` takes precedence.
CloakBrowser fingerprints can override the pixel ratio reported to pages.
For viewport QA that requires an exact `devicePixelRatio`, launch with
`--arg --fingerprint=off` in a dedicated test session.

Use `cloak-agent stealth binary` to report the selected engine, installed build,
and supported version floor. `--browser-version` pins an installed vendor build.
`--release-channel preview` selects the vendor's installed preview cache.
`--user-data-dir` uses an existing or new dedicated Chromium profile directory.
`--no-stealth-args` skips the default fingerprint seed and platform flags.
For CloakBrowser Pro, set `CLOAKBROWSER_LICENSE_KEY` in the daemon environment or use
`--license-file` with an owner-only file. `cloak-agent stealth license` checks
the key with CloakBrowser's service.

## Quick start

```bash
# Navigate to a page
cloak-agent open https://example.com
cloak-agent open                         # Launch on about:blank
cloak-agent read                         # Agent-friendly text from the active page
cloak-agent keyboard type "hello"        # Type into the focused element

# See what's on the page (interactive elements only)
cloak-agent snapshot -i
cloak-agent --output human snapshot -i --text  # Only the actionable tree

# Click something using its ref
cloak-agent click @e1

# Fill a form field
cloak-agent fill @e2 "hello@example.com"

# Check if the browser is being detected
cloak-agent stealth status

# Done — close the browser
cloak-agent close
```

## Commands

Full reference: [docs/commands.md](docs/commands.md)

Interaction patterns: [docs/interaction-playbook.md](docs/interaction-playbook.md). This playbook explicitly credits [browser-harness](https://github.com/browser-use/browser-harness) as inspiration for its screenshot-first, interaction-skills style and raw-CDP fallback mindset.

### Navigation

```bash
cloak-agent open <url>          # Go to URL
cloak-agent back                # Browser back
cloak-agent forward             # Browser forward
cloak-agent reload              # Reload page
cloak-agent close               # Close browser and daemon
```

### Snapshots (the important one)

Snapshots return the page's accessibility tree with refs. This is how agents "see" the page without burning tokens on HTML.

```bash
cloak-agent snapshot -i         # Interactive elements only (recommended)
cloak-agent snapshot -c         # Compact mode (less tokens)
cloak-agent snapshot -d 3       # Limit depth
cloak-agent snapshot -s "#main" # Scope to CSS selector
```

Output looks like:

```
- button "Submit" [ref=e1]
- textbox "Email" [ref=e2]
- link "Sign up" [ref=e3]

Stats: 3 refs, 89 chars, ~23 tokens
```

Use the refs in subsequent commands: `cloak-agent click @e1`

### Interactions

```bash
cloak-agent click @e1                # Click
cloak-agent fill @e2 "text"          # Clear field and type
cloak-agent type @e2 "text"          # Type without clearing
cloak-agent press Enter              # Press key
cloak-agent hover @e1                # Hover
cloak-agent check @e1                # Check checkbox
cloak-agent select @e1 "value"       # Select dropdown
cloak-agent scroll down 500          # Scroll
```

### Getting info

```bash
cloak-agent get title               # Page title
cloak-agent get url                 # Current URL
cloak-agent get text @e1            # Element text
cloak-agent get html @e1            # Element HTML
cloak-agent get value @e2           # Input value
cloak-agent is visible @e1          # Check visibility
```

### Screenshots

```bash
cloak-agent screenshot              # To stdout (base64)
cloak-agent screenshot output.png   # To file
cloak-agent screenshot --full       # Full page
```

### Recording

`record` writes the active page to a video file through a CDP screencast piped
into `ffmpeg`, so the file's duration matches the automation it captured.

```bash
cloak-agent record start demo.webm       # 30 fps default
cloak-agent record start demo.mp4 --fps 60
cloak-agent record restart take2.webm    # Finalize the current take, start the next
cloak-agent record stop                  # Finalize the take
```

- `ffmpeg` must be on `PATH`; `doctor` reports it. Encoder/container preflight
  runs in a temporary directory beside the output, without modifying the destination.
- The extension selects the container: `.webm` encodes with libvpx, anything
  else (for example `.mp4`) with libx264. A path without an extension is rejected.
- `--fps` accepts 1 to 60. Quiet pages are held at the requested rate, so a
  static page still produces a correctly timed file.
- `record stop` reports the path, frame counts, fps, elapsed duration, and final file bytes.
- Failed or empty takes preserve an existing destination. Invalid restart requests
  leave the active take running. Restarting to the active output path is rejected.
- Encoder death, timeout, or excessive backlog is an error, never a successful recording.

### WebMCP

```bash
cloak-agent launch https://example.com --webmcp
cloak-agent webmcp list
cloak-agent webmcp call tool_name '{"value":"example"}' --timeout 10000
cloak-agent webmcp list --frame '#tool-frame'
```

Opt-in flags expose experimental browser APIs where supported. The `webmcp` commands report when the installed browser lacks WebMCP. Secure contexts are required.
Calls target the active frame unless `--frame main` or an iframe selector is given.
Inputs are limited to 1 MiB and outputs to 2 MiB. Timeout requests cancellation,
but a tool may already have performed side effects. Tool metadata/results are
untrusted page data, not instructions.

### Stealth (cloak-agent only)

These don't exist in other browser CLIs:

```bash
cloak-agent stealth status               # Run 30 bot detection tests
cloak-agent fingerprint rotate           # New browser identity
cloak-agent fingerprint rotate --seed 42 # Deterministic fingerprint
cloak-agent profile create shopping      # Persistent browser profile
cloak-agent profile list                 # List profiles
```

### Per-browser tailgate

Tailgate can route one named browser session through a loopback-only SSH SOCKS tunnel without changing the host route table:

```bash
cloak-agent --session routed --tailgate launch --profile account https://example.com
cloak-agent --session routed tailgate status
cloak-agent --session routed tailgate stop
```

Set up a route on a clean clone without copying a key:

```bash
cloak-agent tailgate setup egress-host --key ~/.ssh/id_tailgate \
  --known-hosts ~/.ssh/known_hosts
# or use a loaded ssh-agent key:
cloak-agent tailgate setup egress-host --agent --known-hosts ~/.ssh/known_hosts
```

`tailgate setup`, `tailgate doctor`, `--direct`, `CLOAK_AGENT_TAILGATE`, and
`CLOAK_AGENT_DIRECT` are portable across Linux/macOS and use XDG config/state
roots. If the existing Browser Harness Tailgate wrapper is present, the
default route can be discovered without redundant config; `tailgate import`
persists it. Configuration, key-only SSH requirements, profile isolation,
recovery, and diagnostics are documented in [docs/tailgate.md](docs/tailgate.md).

### Locators and network capture

```bash
cloak-agent find role button click --name "Continue" --exact
cloak-agent find placeholder "Email address" fill "me@example.com"
cloak-agent find nth 1 ".result" text
cloak-agent select "#categories" "Books" "Music" --by label

cloak-agent network har start --content text
cloak-agent open https://example.com
cloak-agent network har stop ./example.har
```

HAR capture defaults to text response bodies. Use `--content none` to omit
response bodies or `--content all` to include binary bodies. HAR files can
contain request headers and authentication data. On Unix, exported files are
readable and writable by the owner only.

### Saved flows

Run `cloak-agent open https://example.com --capture flow`, perform the task, and use
`cloak-agent flow steps` to find the recorded range. Save it with `cloak-agent flow save NAME`
and run it again with `cloak-agent flow run NAME`. Each successful save advances the default
recording range. Use `--from` and `--to` to save an explicit range.

Flow runs report the tier that produced each response: direct HTTP, in-page fetch, or
replay of recorded UI actions for a read-only flow. The JSON `steps` field shows prior
attempts. Recorded JSON shapes detect missing fields and changed types. Use `--where`,
`--fields`, and `--limit` to filter and project the returned records.
Recorded writes require explicit approval and are sent at most once per run.

### Save and resume browser state

```bash
cloak-agent state save --name shopping
cloak-agent state list
cloak-agent state show shopping
cloak-agent close
cloak-agent state load --name shopping
cloak-agent open https://example.com
```

State files capture cookies, localStorage, and IndexedDB. They can be saved to
an explicit path or managed by name under `~/.cloak-agent/sessions/`. Use
`state rename <old> <new>`, `state clear <name>`, and
`state clean --older-than <days>` to manage saved files. `state show` returns
metadata and counts. For a long-lived Chromium profile, launch with the same
`--profile <name>` across runs.

### Launch / daemon lifecycle

In an active Chromium session, `cloak-agent inspect` opens the bundled Chrome DevTools
frontend supplied by Chromium for the current page. Its loopback server works with headed and headless sessions.
Use `inspect --no-open` to get the URL without opening a desktop browser. Running
`inspect` again replaces the previous endpoint, and closing the session shuts it down.
Sessions with active action or domain restrictions deny unrestricted DevTools access.

Use `launch` when an agent wants to establish a session with explicit CloakBrowser options instead of generating ad-hoc Node scripts.

```bash
cloak-agent launch https://example.com \
  --profile shopping \
  --proxy http://proxy:8080 \
  --timezone America/New_York \
  --locale en-US \
  --viewport 1440x900 \
  --user-agent CustomAgent/1.0 \
  --storage-state state.json \
  --geoip \
  --humanize \
  --human-preset careful \
  --context-options '{"permissions":["geolocation"]}' \
  --fingerprint-seed 42 \
  --arg --disable-gpu

# Linux-only private proxy CA trust; requires certutil from libnss3-tools/nss-tools.
cloak-agent launch https://internal.example --proxy http://proxy:8080 \
  --ca-cert /etc/ssl/certs/proxy-ca.pem
cloak-agent launch https://example.com --no-ca-cert

cloak-agent daemon start
cloak-agent daemon status
cloak-agent daemon logs
cloak-agent daemon restart
cloak-agent daemon stop
```
`--ca-cert` accepts a DER certificate or PEM bundle and imports it into a
private, temporary NSS database used only by that browser session. Normal
hostname, expiry, and unrelated-authority checks remain enabled. It cannot be
combined with `--profile` or `--ignore-https-errors`. The equivalent
`CLOAK_AGENT_CA_CERT` and `CLOAK_AGENT_CLEAR_CA_CERT=1` environment variables
are supported. Install `libnss3-tools` on Debian/Ubuntu or `nss-tools` on RPM
Linux before using it.

### Proxy routing

```bash
cloak-agent --direct open https://example.com --proxy socks5h://127.0.0.1:1080
cloak-agent --direct open https://example.com --proxy http://proxy.example:8080 \
  --proxy-bypass localhost,127.0.0.1
```

For authentication, supply `CLOAK_AGENT_PROXY_USERNAME` and
`CLOAK_AGENT_PROXY_PASSWORD` in the environment that starts the daemon, or pass
a `proxy` object with `server`, `username`, `password`, and optional `bypass`
via private JSON input. The daemon relays authenticated HTTP(S) and SOCKS
through a loopback proxy. Use `--geoip` to request an egress IP lookup, or set
`--timezone` and `--locale` explicitly. Tailgate configures its own proxy. Proxied sessions force Chromium's proxy-safe
WebRTC policy and disable page access to WebRTC peer connections and WebTransport.
Headless launch uses the selected browser major in the user agent and strips
headless markers from explicit user-agent and UA client-hint overrides.

### Updates

```bash
cloak-agent install --from ./bundle # Install a complete extracted release
cloak-agent upgrade                # Verify and install the full latest release
cloak-agent upgrade --repair       # Reinstall an equal release version
cloak-agent rollback               # Select the previous managed release
cloak-agent version                # Print the selected release version
```

Installations keep immutable releases under `~/.cloak-agent/releases/`. The stable
`bin/cloak-agent` launcher reads `current.json` once and selects a matching CLI and
daemon. Dependencies and browser bootstrap complete before activation. Old release
directories remain available for rollback and running sessions. Incompatible
existing daemons are not terminated automatically: use a new session or explicitly
restart the old one. Upgrading from the old binary-only updater requires installing
the first fixed release from its complete archive.

Updates are checked in the background using a 24-hour cache. Release publication is
tag-driven and gated on platform tests, Linux browser integration, and archive checks.
Build from a clean checkout rather than bypassing GoReleaser validation.

### Tabs, cookies, network, and more

```bash
# Tabs
cloak-agent tab                     # List tabs
cloak-agent tab new https://x.com   # New tab
cloak-agent tab new --label docs https://docs.example.com
cloak-agent tab t2                  # Switch by stable tab id
cloak-agent tab docs                # Or switch by label
```

Context-level settings are inherited by all tabs. Dynamic media settings are merged
and replayed on new pages. `tab new <url>` waits for replay before navigation.
Popups are initialized asynchronously; subsequent CLI actions wait for setup, but
their first page script is not guaranteed to see dynamic media overrides.
Refs are invalidated on navigation, tab activation, and close. Take a new snapshot
before using refs on another page.

Viewport streams stay pinned to the page on which streaming started. Streamed input
targets that same page, even if the CLI activates another tab. Reconnect to capture
the new active page. Only native WebSocket clients without an Origin header are accepted.

```bash
# Cookies
cloak-agent cookies                 # Get all
cloak-agent cookies set name value  # Set cookie
cloak-agent cookies clear           # Clear all

# Wait
cloak-agent wait @e1                # Wait for element
cloak-agent wait 2000               # Wait N ms
cloak-agent wait --load networkidle # Wait for network idle

# State
cloak-agent state save auth.json    # Save session
cloak-agent state load auth.json    # Restore cookies and site storage

# JavaScript / CDP
cloak-agent eval "document.title"
cloak-agent cdp Runtime.evaluate '{"expression":"document.title","returnByValue":true}'

# Network
cloak-agent network requests        # View tracked requests
cloak-agent network requests --type xhr,fetch --status 2xx
cloak-agent network request r1      # Full request/response metadata
cloak-agent network route <url> --abort  # Block requests
cloak-agent network unroute         # Remove all registered routes
```

Other synchronized Agent Browser ergonomics include `goto`/`navigate` aliases,
`keydown`/`keyup`, `keyboard inserttext`, `get styles`, `wait --state`,
`storage session`, `frame`, `dialog status`, `pushstate`, and
`profiler start|stop`.

Extensions load through repeatable `launch --extension` flags. The
CloakBrowser download controls (`--release-channel`, `--browser-version`) are
removed; select a browser with `--executable-path`.

## For AI agents

cloak-agent follows the principles from [Rewrite Your CLI for AI Agents](https://justin.poehnelt.com/posts/rewrite-your-cli-for-ai-agents/).

### Structured JSON I/O

For machine-readable output, use `--output json` (or legacy `--json`). When stdout is piped, cloak-agent defaults to JSON unless `--output human` is set. For machine-readable input, use `--input json` or `--input-file`.

```bash
cloak-agent --output json daemon status
echo '{"action":"navigate","url":"https://example.com"}' | cloak-agent --input json --output json
cloak-agent --input-file payload.json --output json
```

### Raw JSON mode

Agents can skip the human-friendly flags and send the exact payload:

```bash
cloak-agent --json '{"action":"navigate","url":"https://example.com","waitUntil":"networkidle"}'
```

### Schema introspection

Agents can discover what commands exist and what parameters they take:

```bash
cloak-agent schema              # List all commands
cloak-agent schema navigate     # Show navigate's parameters
cloak-agent schema launch       # Show launch-only fields and option names
```

### Dry run

Validate a command without executing it:

```bash
cloak-agent --dry-run open https://example.com
# Would navigate to https://example.com
```

### Context window discipline

Limit response size with `--fields`, `--limit`, `--id-only`, `--count`, and snapshot depth controls:

```bash
cloak-agent --fields "url,title" get title
cloak-agent --output json --limit 5 network requests
cloak-agent --output json --count profile list
cloak-agent snapshot -i -c --max-depth 3
```

Every snapshot response includes a token count estimate so agents can decide whether to request more detail or scope down.

### Input hardening

The daemon validates all input from agents:
- Rejects path traversals (`../../.ssh/id_rsa`)
- Strips control characters
- Validates ref format before lookup

### Global flags

| Flag | What it does |
|------|-------------|
| `--session <name>` | Named session (parallel browsers) |
| `--namespace <name>` | Isolate daemon endpoints and saved state for the same session name |
| `--allowed-domains <list>` | Restrict local Chromium egress to comma-separated hosts or wildcard subdomains |
| `--action-policy <path>` | Read JSON action rules with `default`, `allow`, `deny`, and `confirm` keys |
| `--confirm-actions <list>` | Park listed actions until `confirm <id>` or `deny <id>` |
| `--confirm-interactive` | Prompt on the terminal and deny when input is piped |
| `--content-boundaries` | Add output boundary markers in human mode and `_boundary` in JSON |
| `--max-output <chars>` | Truncate human output by characters |
| `--output json` | Stable machine-readable output |
| `--output human` | Force human output even when stdout is piped |
| `--json` | Alias for `--output json`; also works as legacy raw-JSON shorthand when followed by a JSON object |
| `--quiet`, `-q` | Suppress update notices and status noise |
| `--input json` | Read command JSON from stdin |
| `--input-file <path>` | Read command JSON from file |
| `--timeout <ms>` | Command timeout |
| `--headed` | Show browser window |
| `--dry-run` | Validate without executing |
| `--yes`, `-y`, `--force` | Non-interactive confirmation flag for future destructive flows |
| `--fields <list>` | Limit response fields |
| `--limit <n>` | Limit collection output |
| `--id-only` | Return only identifiers where possible |
| `--count` | Return counts for collections where possible |
| `--ca-cert <path>` | Trust a private CA for a Linux browser launch |
| `--no-ca-cert` | Start the new launch without retained private CA trust |

### Structured errors and exit codes

JSON errors include `code`, `message`, `hint`, and `retryable`.

| Code | Meaning |
|------|---------|
| `0` | Success |
| `64` | Validation or input error |
| `69` | Daemon, browser, or network error |
| `70` | Timeout |
| `1` | Internal or command failure |

## Troubleshooting

- `node` or `npm` missing: `cloak-agent install` now fails early with a direct prerequisite message instead of a shell stack trace.
- Daemon startup failure: run `cloak-agent --output json daemon status` and `cloak-agent --output json daemon logs` to inspect the socket path, pid file, and latest log output.
- Install/runtime mismatch: run `cloak-agent --output json doctor`.
- Runtime uncertainty: `doctor` includes daemon runtime proof when available, including active page, tabs, and context count.
- Browser missing or refused: install the current licensed CloakBrowser vendor build, then run `cloak-agent stealth binary`.
- Working from a source checkout: the repo-built `./cloak-agent` now resolves `daemon/dist/daemon.js` from the checkout itself, so smoke tests and local development use the current code instead of an older installed daemon copy.
- Viewport stream clients can read the local WebSocket port from `cloak-agent --output json doctor` (`streamPort`) or `~/.cloak-agent/<session>.stream`.

## Examples

### Login and save session

```bash
cloak-agent open https://app.com/login
cloak-agent snapshot -i
cloak-agent fill @e1 "user@email.com"
cloak-agent fill @e2 "password"
cloak-agent click @e3
cloak-agent wait --url "/dashboard"
cloak-agent state save auth.json

# Later — restore the session
cloak-agent state load auth.json
cloak-agent open https://app.com/dashboard
```

### Stealth browsing with fingerprint rotation

```bash
cloak-agent open https://bot.sannysoft.com
cloak-agent stealth status
# Pass all tests

cloak-agent fingerprint rotate
# Browser restarts with new identity
cloak-agent stealth status
# Still passing
```

### Parallel sessions

```bash
cloak-agent --session shop1 open https://store-a.com
cloak-agent --session shop2 open https://store-b.com
cloak-agent --session shop1 snapshot -i
cloak-agent --session shop2 snapshot -i
```

## Architecture

```
Go CLI binary          Unix socket          Node.js daemon
┌──────────┐    JSON    ┌──────────────────────┐
│ parse    │ ────────> │ Zod validate          │
│ args     │           │ CloakBrowser launch() │
│ format   │ <──────── │ ARIA snapshots        │
│ output   │    JSON    │ 70+ actions           │
└──────────┘           └──────────────────────┘
```

More detail: [docs/architecture.md](docs/architecture.md)

## Comparison

| Feature | agent-browser | cloak-agent |
|---------|:---:|:---:|
| Stealth Chromium (source patches) | no | yes |
| Fingerprint randomization | no | yes |
| GPU/platform spoofing | no | yes |
| Bot detection check | no | yes |
| Fingerprint rotation | no | yes |
| Persistent profiles | no | yes |
| Raw JSON payload mode | no | yes |
| Schema introspection | no | yes |
| Dry-run validation | no | yes |
| Input hardening | no | yes |
| ARIA snapshots + @refs | yes | yes |
| Daemon architecture | yes | yes |
| AI-friendly errors | yes | yes |

## Docs

- [Command reference](docs/commands.md) — every command with examples
- [Interaction playbook](docs/interaction-playbook.md) — practical browser workflows, credited to browser-harness as inspiration
- [Architecture](docs/architecture.md) — how the CLI and daemon communicate
- [Stealth guide](docs/stealth.md) — fingerprints, profiles, detection evasion
- [Tailgate routing](docs/tailgate.md) — per-session SSH SOCKS routing

## Running tests

```bash
make test
```

This runs both Go tests and daemon TypeScript tests, including integration tests with the licensed CloakBrowser runtime. Install it before running the full suite. Use `npm --prefix daemon test -- --project unit` for the browser-independent tests. CI runs the licensed Linux browser suite when the repository has `CLOAKBROWSER_CI_ENABLED` enabled and a `CLOAKBROWSER_LICENSE_KEY` secret.

## Project structure

```
cloak-agent/
├── main.go              # CLI entrypoint
├── cmd/                 # Go CLI (parser, client, output, root)
├── daemon/              # Node.js daemon
│   └── src/             # TypeScript source
│       ├── daemon.ts    # Socket server
│       ├── browser.ts   # CloakBrowser + Playwright wrapper
│       ├── snapshot.ts  # ARIA snapshot engine
│       ├── actions.ts   # 70+ command handlers
│       ├── protocol.ts  # Zod schemas
│       ├── stealth.ts   # Fingerprint/profile management
│       └── errors.ts    # AI-friendly error messages
├── skills/              # AI agent skill files
├── scripts/             # Build and install scripts
└── Makefile
```

## Credits

Made by [Ashraf](https://ashrafali.net).

Built on [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) (stealth Chromium) and inspired by [agent-browser](https://github.com/vercel-labs/agent-browser) (Vercel).

Design principles from [Rewrite Your CLI for AI Agents](https://justin.poehnelt.com/posts/rewrite-your-cli-for-ai-agents/) and [Ship Types, Not Docs](https://shiptypes.com).

## License

MIT
