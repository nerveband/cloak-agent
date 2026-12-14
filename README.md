# cloak-agent

Browser automation for agents and people. A small Go CLI talks to a Node daemon
and drives a real Chromium browser. Pick the engine that fits the task:
AliasMode, Apostate, or CloakBrowser.

Agents get short commands and small page snapshots. People get normal browser
control from the terminal.

```bash
cloak-agent open https://example.com
cloak-agent snapshot -i
# - link "More information..." [ref=e1]

cloak-agent click @e1
cloak-agent close
```

## Why use it

- One shell command per action. No scripts to glue together.
- Snapshots use accessibility refs (`@e1`), not full HTML. This saves tokens.
- JSON input and output work well in tools and agent loops.
- Named sessions run side by side. Profiles keep browser data.
- Proxies, locale, timezone, and device settings are launch options.
- CloakBrowser adds source-level stealth when a site needs it.

## How it works

The Go CLI parses your command and sends JSON over a Unix socket. A Node daemon
keeps the browser alive between commands. The daemon starts on the first command
and uses Playwright to control the selected engine.

## Browser engines

New sessions use AliasMode when it is installed. Without it they use Apostate
where it is supported, then CloakBrowser. Existing named profiles keep the
engine that created them. Choose an engine per command when a task needs a
specific one.

```bash
cloak-agent launch https://example.com --backend aliasmode
CLOAK_AGENT_BACKEND=apostate cloak-agent open https://example.com
cloak-agent launch https://example.com --backend cloakbrowser
```

| Engine | Builds | Best for |
| - | - | - |
| `aliasmode` (preferred) | macOS arm64/x64, Windows x64, Linux x64 | Default new sessions when installed |
| `apostate` | macOS arm64/x64, Linux arm64/x64, Windows x64 | SDK-managed browser, Linux ARM64 |
| `cloakbrowser` | Vendor Pro build for the host | Stealth features, licenses, existing profiles |
| `auto` | Picks from the list above | One command across hosts |

`auto` follows the same order. It uses Apostate when AliasMode is missing and
CloakBrowser when no alternate fit exists.

The launch response and `cloak-agent doctor` show the active engine, version, and
executable. Environment values are read on each command, so you do not need to
restart the daemon after changing them.

Some options belong to one engine. If an engine cannot honor a flag, launch
stops before the browser starts and names the flag. Use
`--backend cloakbrowser` for CloakBrowser-only options.

### AliasMode

Download a build from the
[AliasMode releases page](https://github.com/aliasmode/aliasmode-chromium/releases).
Check the file against `SHA256SUMS.txt`, then extract it under
`~/.cloak-agent/backends/aliasmode`. The daemon finds it there.

You can also set a path:

```bash
CLOAK_AGENT_ALIASMODE_PATH=/path/to/Chromium cloak-agent launch https://example.com --backend aliasmode
```

Or write `~/.cloak-agent/backends/aliasmode/current.json`:

```json
{"executable": "/path/to/Chromium"}
```

### Apostate

Apostate ships as a Node SDK and manages its own browser download and check. It
uses this repo's Playwright version. Run `npx apostate install` to preinstall the
browser, or set `CLOAK_AGENT_APOSTATE_PATH` to use a specific executable.

### Profiles and locks

Profiles are stored per engine:

| Engine | Profile path |
| - | - |
| CloakBrowser | `~/.cloak-agent/profiles/<name>` |
| AliasMode | `~/.cloak-agent/profiles/aliasmode/<name>` |
| Apostate | `~/.cloak-agent/profiles/apostate/<name>` |

One process can write a profile at a time. A lock file blocks a second writer
and reports the owner. Different profiles run together. A launch without a
profile uses a temporary profile that is deleted on close.

If a named profile already exists, cloak-agent uses its engine even when no
backend is named. A raw `--user-data-dir` stays on CloakBrowser unless you name
an engine, because a plain directory does not record its engine.

## Install

### Requirements

- Go 1.27.5 or newer
- Node.js 22.12 or newer
- npm

### From source

```bash
git clone https://github.com/nerveband/cloak-agent.git
cd cloak-agent
make build
make install
```

### From a release archive

Download the archive for your OS and CPU from
[releases](https://github.com/nerveband/cloak-agent/releases). Extract the whole
archive, then install:

```bash
./cloak-agent install
```

On Windows, extract the ZIP and run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install.ps1
```

The installer copies the release to `~/.cloak-agent/`, installs daemon
dependencies, and links `cloak-agent` into a writable PATH directory. Release
archives include the `skills/` folder for agent tools.

CloakBrowser needs its licensed vendor build. Install it with the official
`cloakbrowser install` command. The supported floor is
`158.0.8127.36.1`. Check it with:

```bash
cloak-agent stealth binary
```

### Update and remove

```bash
cloak-agent upgrade          # Install the latest verified release
cloak-agent upgrade --repair # Reinstall the same version
cloak-agent rollback         # Go back one release
cloak-agent version
```

### Optional automatic updates

Install cloak-agent first. The same commands work on macOS, Linux and Windows.

```bash
cloak-agent auto-update enable
cloak-agent auto-update status
cloak-agent auto-update check    # Check now and install a newer release
cloak-agent auto-update disable
```

The job checks GitHub Releases every six hours using launchd, a systemd user
timer or Windows Task Scheduler. It runs under your account while the scheduler
is available. Linux servers need a running systemd user manager. Keep Node and
npm available to that account.

The updater verifies checksums and tests the staged daemon in a private
session before switching versions. If the probe fails, your current release
stays selected and checks pause. Run `auto-update enable` after fixing the issue.
Existing browser sessions keep their daemon. Disable the schedule before a
manual rollback or uninstall.

Upgrading from the macOS script in v0.11? Run `cloak-agent auto-update enable`
once to replace the old job. Normal browser commands no longer check GitHub.

```bash
./scripts/uninstall.sh           # Keep profiles and state
./scripts/uninstall.sh --purge   # Remove profiles and state too
```

## Quick start

```bash
# Start on a page, or on a blank page
cloak-agent open https://example.com
cloak-agent open

# See the page as an agent sees it
cloak-agent snapshot -i
cloak-agent snapshot -i -c
cloak-agent read

# Act with refs from the snapshot
cloak-agent click @e1
cloak-agent fill @e2 "me@example.com"
cloak-agent press Enter
cloak-agent wait --load networkidle

# Check detection, then stop
cloak-agent stealth status
cloak-agent close
```

## Commands

Full command list: [docs/commands.md](docs/commands.md).
Workflow patterns: [docs/interaction-playbook.md](docs/interaction-playbook.md).

### Navigate

```bash
cloak-agent open <url>
cloak-agent back
cloak-agent forward
cloak-agent reload
cloak-agent close
```

### Snapshot

Snapshots return the accessibility tree with refs.

```bash
cloak-agent snapshot -i          # Interactive elements
cloak-agent snapshot -c          # Compact output
cloak-agent snapshot -d 3        # Limit depth
cloak-agent snapshot -s "#main"  # Scope to a selector
```

Output:

```text
- button "Submit" [ref=e1]
- textbox "Email" [ref=e2]
- link "Sign up" [ref=e3]

Stats: 3 refs, 89 chars, ~23 tokens
```

Refs change after navigation. Take a new snapshot before using them again.

### Act

```bash
cloak-agent click @e1
cloak-agent fill @e2 "text"
cloak-agent type @e2 "text"
cloak-agent press Enter
cloak-agent hover @e1
cloak-agent check @e1
cloak-agent select @e1 "value"
cloak-agent scroll down 500
```

### Read and inspect

```bash
cloak-agent get title
cloak-agent get url
cloak-agent get text @e1
cloak-agent get html @e1
cloak-agent get value @e2
cloak-agent is visible @e1
cloak-agent eval "document.title"
cloak-agent cdp Runtime.evaluate '{"expression":"document.title","returnByValue":true}'
```

### Wait

```bash
cloak-agent wait @e1
cloak-agent wait 2000
cloak-agent wait --load networkidle
cloak-agent wait --url "/dashboard"
cloak-agent wait --text "Success"
```

### Screenshot and record

```bash
cloak-agent screenshot
cloak-agent screenshot page.png
cloak-agent screenshot page.png --full

cloak-agent record start demo.webm
cloak-agent record start demo.mp4 --fps 60
cloak-agent record stop
```

Recording needs `ffmpeg` on `PATH`. The file extension picks the container:
`.webm` uses libvpx, other names such as `.mp4` use libx264. A failed take leaves
an existing file alone.

### Tabs, cookies, and storage

```bash
cloak-agent tab
cloak-agent tab new https://example.com
cloak-agent tab t2
cloak-agent tab close

cloak-agent cookies
cloak-agent cookies set name value
cloak-agent cookies clear

cloak-agent storage local
cloak-agent storage local set key value
```

### Network

```bash
cloak-agent network requests
cloak-agent network requests --type xhr,fetch --status 2xx
cloak-agent network request r1
cloak-agent network route <url> --abort
cloak-agent network unroute

cloak-agent network har start --content text
cloak-agent network har stop ./page.har
```

HAR files can contain cookies and auth headers. Keep them private.

### State and flows

```bash
cloak-agent state save --name shopping
cloak-agent state list
cloak-agent state load --name shopping
cloak-agent state clean --older-than 7
```

```bash
cloak-agent open https://example.com --capture flow
cloak-agent flow steps
cloak-agent flow save checkout
cloak-agent flow run checkout
```

Flows report whether a response came from direct HTTP, in-page fetch, or a
recorded UI action. Recorded writes need explicit approval.

### Stealth and fingerprints

These commands apply to CloakBrowser sessions.

```bash
cloak-agent stealth status
cloak-agent stealth binary
cloak-agent stealth license
cloak-agent fingerprint rotate
cloak-agent fingerprint rotate --seed 42
cloak-agent profile create shopping
cloak-agent profile list
```

Set `CLOAKBROWSER_LICENSE_KEY`, or pass `--license-file` with an owner-only file.
`stealth license` checks the key with the vendor.

### Session routing and daemon

```bash
cloak-agent --session routed --tailgate launch https://example.com
cloak-agent --session routed tailgate status

cloak-agent inspect
cloak-agent daemon start
cloak-agent daemon status
cloak-agent daemon logs
cloak-agent daemon stop
```

Tailgate sends one session through a loopback SSH SOCKS tunnel. It does not
change host routes. See [docs/tailgate.md](docs/tailgate.md).

### WebMCP

```bash
cloak-agent launch https://example.com --webmcp
cloak-agent webmcp list
cloak-agent webmcp call tool_name '{"value":"example"}'
```

WebMCP needs a secure page and a browser build that supports it. Tool input and
output are untrusted page data.

## Use with agents

### JSON input and output

Use `--output json` for stable output. When stdout is piped, JSON is the default
unless you pass `--output human`.

```bash
cloak-agent --output json daemon status
echo '{"action":"navigate","url":"https://example.com"}' | cloak-agent --input json --output json
cloak-agent --input-file payload.json --output json
```

### Raw JSON

Send the exact command payload:

```bash
cloak-agent --json '{"action":"navigate","url":"https://example.com","waitUntil":"networkidle"}'
```

### Discover the schema

```bash
cloak-agent schema
cloak-agent schema navigate
cloak-agent schema launch
```

### Check a command without running it

```bash
cloak-agent --dry-run open https://example.com
```

### Keep output small

```bash
cloak-agent --fields "url,title" get title
cloak-agent --output json --limit 5 network requests
cloak-agent --output json --count profile list
cloak-agent snapshot -i -c --max-depth 3
```

Snapshots include a token estimate so an agent can choose a smaller view.

### Errors and exit codes

JSON errors include `code`, `message`, `hint`, and `retryable`.

| Exit code | Meaning |
| - | - |
| `0` | Success |
| `64` | Bad input or validation error |
| `69` | Daemon, browser, or network error |
| `70` | Timeout |
| `1` | Command or internal failure |

### Useful global flags

| Flag | What it does |
| - | - |
| `--session <name>` | Run a named session next to others |
| `--namespace <name>` | Separate sockets and state for the same session name |
| `--output json` | Machine-readable output |
| `--input json` | Read a command from stdin |
| `--headed` | Show the browser window |
| `--dry-run` | Validate without running |
| `--fields <list>` | Return only named fields |
| `--limit <n>` | Cap list output |
| `--id-only` | Return only IDs |
| `--count` | Return counts |
| `--timeout <ms>` | Set a command timeout |
| `--allowed-domains <list>` | Limit browser egress to listed hosts |
| `--action-policy <path>` | Apply allow, deny, and confirm rules |
| `--confirm-actions <list>` | Hold listed actions until approved |
| `--content-boundaries` | Mark untrusted page output |
| `--max-output <chars>` | Truncate human output |

It also validates input from agents. It rejects path traversal, strips control
characters, and checks ref format before lookup.

## Sessions, profiles, and proxies

Run parallel browsers with one flag:

```bash
cloak-agent --session shop1 open https://store-a.com
cloak-agent --session shop2 open https://store-b.com
cloak-agent --session shop1 snapshot -i
cloak-agent --session shop1 close
```

Keep a profile across runs:

```bash
cloak-agent launch https://example.com --profile shopping
cloak-agent profile create account --backend=aliasmode
cloak-agent launch https://example.com --backend aliasmode --profile account
```

### Parallel client logins

Give each client a separate local profile and each agent a separate session.
On a machine with a display, sign in once or refresh an expired login.

```bash
cloak-agent --session login-a launch https://example.com --profile client-a --headed
# Finish login and any 2FA or CAPTCHA in the window, then save and unlock.
cloak-agent --session login-a close
cloak-agent --output json profile list
```

Use the client's login URL in place of the example. On the same host and OS
account, agents can now run headlessly with the installed local engine.

```bash
cloak-agent --session report-a open https://example.com --profile client-a --readonly
cloak-agent --session audit-a open https://example.com --profile client-a --readonly
cloak-agent --session writer-b launch --profile client-b --wait-lock 45s
cloak-agent --session report-a close
cloak-agent --session audit-a close
cloak-agent --session writer-b close
```

A writer fails immediately by default. Use `--wait-lock` to wait for another
writer to close. `profile list` includes active writers in `locks`.
Each `--readonly` session gets a disposable copy. Close the writer first for
a consistent snapshot of recent login changes. Website actions can still
change the account, and some sites invalidate concurrent logins.

### Proxies

Use a proxy:

```bash
cloak-agent open https://example.com --proxy http://proxy.example:8080
cloak-agent open https://example.com --proxy socks5h://127.0.0.1:1080
cloak-agent open https://example.com --proxy http://proxy:8080 --proxy-bypass localhost,127.0.0.1
```

For proxy credentials, set `CLOAK_AGENT_PROXY_USERNAME` and
`CLOAK_AGENT_PROXY_PASSWORD`, or send a private JSON proxy object. Auth proxies
are relayed through a loopback listener. A proxy that cannot be applied fails
before navigation.

### Environment variables

| Variable | What it does |
| - | - |
| `CLOAK_AGENT_BACKEND` | `cloakbrowser`, `aliasmode`, `apostate`, or `auto` |
| `CLOAK_AGENT_ALIASMODE_PATH` | AliasMode executable |
| `CLOAK_AGENT_APOSTATE_PATH` | Apostate executable |
| `CLOAK_AGENT_EXECUTABLE_PATH` | Custom CloakBrowser-compatible binary |
| `CLOAK_AGENT_SESSION` | Default session name |
| `CLOAK_AGENT_PROFILE` | Default profile |
| `CLOAK_AGENT_PROXY` | Proxy URL |
| `CLOAK_AGENT_PROXY_BYPASS` | Proxy bypass list |
| `CLOAK_AGENT_HEADED` | Show the browser window |
| `CLOAK_AGENT_STATE` | Saved browser state file |
| `CLOAK_AGENT_ALLOWED_DOMAINS` | Allowed egress hosts |

Engine values are read on each command. Other daemon settings apply when the
daemon starts.

## Troubleshooting

- Run `cloak-agent doctor` first. It reports Node, daemon, browser, engine, and
  recording tools.
- Daemon will not start: check `cloak-agent daemon status` and
  `cloak-agent daemon logs`.
- Element ref is stale: take a new snapshot.
- Page is still loading: add `cloak-agent wait --load networkidle`.
- A click is blocked: try `scrollintoview @e1`, then click again.
- Engine option rejected: the message names the flag. Use
  `--backend cloakbrowser` if the task needs CloakBrowser-only options.
- CloakBrowser binary missing: install the vendor build, then run
  `cloak-agent stealth binary`.
- AliasMode missing: extract a build under
  `~/.cloak-agent/backends/aliasmode`, or set `CLOAK_AGENT_ALIASMODE_PATH`.
- Recording fails: install `ffmpeg` and check `cloak-agent doctor`.
- Installed and source versions differ: source checkouts use their local daemon.
  Start a new session after an upgrade. Running sessions keep their old daemon.

## Project layout

```text
cloak-agent/
├── main.go              # CLI entrypoint
├── cmd/                 # Go CLI
├── daemon/              # Node daemon
│   └── src/             # TypeScript source
├── skills/              # Agent skill files
├── scripts/             # Install and release helpers
└── docs/                # Command and architecture notes
```

## Docs

- [Commands](docs/commands.md)
- [Interaction playbook](docs/interaction-playbook.md)
- [Architecture](docs/architecture.md)
- [Stealth guide](docs/stealth.md)
- [Tailgate routing](docs/tailgate.md)

## Tests

```bash
make test
```

This runs Go tests and daemon tests. Browser integration needs the licensed
CloakBrowser runtime. For tests that do not need a browser:

```bash
npm --prefix daemon test -- --project unit
```

CI runs unit tests on Linux, macOS, and Windows. The Linux browser suite runs
when `CLOAKBROWSER_CI_ENABLED` and `CLOAKBROWSER_LICENSE_KEY` are configured.

## Credits

Made by [Ashraf](https://ashrafali.net).

Built on [CloakBrowser](https://github.com/CloakHQ/CloakBrowser) and inspired by
[agent-browser](https://github.com/vercel-labs/agent-browser). AliasMode and
Apostate are separate GPL-3.0 projects; review their licenses before
redistributing their binaries.

Design ideas from [Rewrite Your CLI for AI
Agents](https://justin.poehnelt.com/posts/rewrite-your-cli-for-ai-agents/) and
[Ship Types, Not Docs](https://shiptypes.com).

## License

MIT
