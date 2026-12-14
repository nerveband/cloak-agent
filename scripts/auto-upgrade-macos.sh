#!/bin/bash
# Per-user launchd job for managed macOS installations.
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CLOAK_AGENT_INSTALL_DIR="$HOME/.cloak-agent"
root="$CLOAK_AGENT_INSTALL_DIR"
cli="$root/bin/cloak-agent"
label=com.nerveband.cloak-agent.upgrade
plist="$HOME/Library/LaunchAgents/$label.plist"
job="gui/$(id -u)/$label"
runner="$root/auto-upgrade-macos.sh"
log="$HOME/Library/Logs/$label.log"
pause="$root/auto-upgrade.paused"

case "${1:-}" in
    enable)
        test -x "$cli" && test -f "$root/current.json" || exit 1
        mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
        if launchctl print "$job" >/dev/null 2>&1; then
            echo "Already loaded: $job"
            exit 0
        fi
        if [[ "$0" != "$runner" ]]; then
            install -m 700 "$0" "$runner"
        fi
        plutil -create xml1 "$plist"
        plutil -insert Label -string "$label" "$plist"
        plutil -insert ProgramArguments -json '["/bin/bash"]' "$plist"
        plutil -insert ProgramArguments.1 -string "$runner" "$plist"
        plutil -insert ProgramArguments.2 -string run "$plist"
        plutil -insert StartInterval -integer 21600 "$plist"
        plutil -insert RunAtLoad -bool YES "$plist"
        plutil -insert StandardOutPath -string "$log" "$plist"
        plutil -insert StandardErrorPath -string "$log" "$plist"
        plutil -lint "$plist"
        launchctl bootstrap "gui/$(id -u)" "$plist"
        exit 0
        ;;
    disable)
        if launchctl print "$job" >/dev/null 2>&1; then
            launchctl bootout "$job"
        fi
        rm -f "$plist"
        exit 0
        ;;
    run) ;;
    *) echo "Usage: $0 enable|disable|run" >&2; exit 64 ;;
esac

date -u
if [[ -e "$pause" ]]; then
    echo "Automatic updates paused. Review $pause before resuming."
    exit 0
fi
current() { plutil -extract current raw "$root/current.json"; }
before=$(current)
previous="$root/releases/$before/cloak-agent"
test -x "$previous"
"$cli" upgrade
after=$(current)
if [[ "$after" == "$before" ]]; then exit 0; fi

# Probe through the normal launcher, with no access to live session sockets.
CLOAK_AGENT_SOCKET_DIR=$(mktemp -d /private/tmp/cloak-probe.XXXXXXXX)
export CLOAK_AGENT_SOCKET_DIR
probe() { "$cli" --quiet --json --session upgrade-check "$@"; }
if probe schema launch | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!r.ok || !r.data) process.exit(1)' &&
    probe close >/dev/null; then
    echo "Verified $after"
    exit 0
fi
probe close >/dev/null 2>&1 || true
echo "Health check failed for $after. Pausing automatic upgrades." | tee "$pause"
if [[ "$(current)" == "$after" && "$(plutil -extract previous raw "$root/current.json")" == "$before" ]]; then
    "$previous" rollback
    echo "Restored $before"
fi
exit 1
