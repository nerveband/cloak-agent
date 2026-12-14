package update

import (
	"context"
	"fmt"
	"html"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const label = "com.nerveband.cloak-agent.upgrade"
const unit = "cloak-agent-update"

type schedule struct{ home, root, platform string }

func (s schedule) binary() string { return filepath.Join(s.root, "bin", BinaryName()) }

func schedulerCommand(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("%s: %w: %s", name, err, strings.TrimSpace(string(out)))
	}
	return strings.TrimSpace(string(out)), nil
}

func (s schedule) manage(action string) (bool, error) {
	switch s.platform {
	case "darwin":
		return s.launchd(action)
	case "linux":
		return s.systemd(action)
	case "windows":
		return s.windows(action)
	default:
		return false, fmt.Errorf("unsupported scheduler on %s", s.platform)
	}
}

// Capture only runtime directories, never the interactive shell's full environment.
func runtimePath() (string, error) {
	var dirs []string
	for _, name := range []string{"node", "npm"} {
		path, err := exec.LookPath(name)
		if err != nil {
			return "", err
		}
		dirs = append(dirs, filepath.Dir(path))
	}
	return strings.Join(dirs, ":") + ":/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", nil
}

func (s schedule) plist(path string) string {
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>%s</string>
<key>ProgramArguments</key><array><string>%s</string><string>auto-update</string><string>check</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>%s</string></dict>
<key>StartInterval</key><integer>21600</integer>
<key>RunAtLoad</key><true/>
</dict></plist>
`, label, html.EscapeString(s.binary()), html.EscapeString(path))
}

func (s schedule) launchd(action string) (bool, error) {
	dir := filepath.Join(s.home, "Library", "LaunchAgents")
	file := filepath.Join(dir, label+".plist")
	domain := "gui/" + strconv.Itoa(os.Getuid())
	target := domain + "/" + label
	previous, err := os.ReadFile(file)
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}
	if len(previous) == 0 && action != "enable" {
		return false, nil
	}
	status, queryErr := schedulerCommand("launchctl", "print", target)
	loaded := queryErr == nil
	legacy := strings.Contains(string(previous), "auto-upgrade-macos.sh")
	if action == "status" || action == "check" {
		return loaded && !legacy, nil
	}
	if loaded && !legacy && action == "enable" {
		return true, nil
	}
	if loaded && strings.Contains(status, "state = running") {
		return true, fmt.Errorf("update in progress, retry after it finishes")
	}
	var data string
	if action == "enable" {
		path, err := runtimePath()
		if err != nil {
			return false, err
		}
		data = s.plist(path)
		if err = os.MkdirAll(dir, 0700); err != nil {
			return false, err
		}
	}
	if loaded {
		if _, err = schedulerCommand("launchctl", "bootout", target); err != nil {
			return true, err
		}
	}
	if action == "disable" {
		if err = os.Remove(file); err != nil {
			return false, err
		}
	} else {
		if err = os.WriteFile(file, []byte(data), 0600); err == nil {
			_, err = schedulerCommand("launchctl", "bootstrap", domain, file)
		}
		if err != nil {
			if len(previous) > 0 {
				if restoreErr := os.WriteFile(file, previous, 0600); restoreErr == nil && loaded {
					_, _ = schedulerCommand("launchctl", "bootstrap", domain, file)
				}
			} else {
				_ = os.Remove(file)
			}
			return false, err
		}
	}
	if legacy {
		old := filepath.Join(s.home, ".cloak-agent", "auto-upgrade-macos.sh")
		if err = os.Remove(old); err != nil && !os.IsNotExist(err) {
			return action == "enable", err
		}
	}
	return action == "enable", nil
}

func unitQuote(value string) string {
	return strconv.Quote(strings.ReplaceAll(value, "%", "%%"))
}

func (s schedule) service(path string) string {
	return fmt.Sprintf(`[Unit]
Description=Check for cloak-agent releases
[Service]
Type=oneshot
Environment=%s
ExecStart=%s auto-update check
TimeoutStartSec=12min
`, unitQuote("PATH="+path), unitQuote(strings.ReplaceAll(s.binary(), "$", "$$")))
}

const timerUnit = `[Unit]
Description=Update cloak-agent every six hours
[Timer]
OnCalendar=*-*-* 00,06,12,18:00:00
Persistent=true
[Install]
WantedBy=timers.target
`

func (s schedule) systemd(action string) (bool, error) {
	config, err := os.UserConfigDir()
	if err != nil {
		return false, err
	}
	dir := filepath.Join(config, "systemd", "user")
	timer := unit + ".timer"
	service := filepath.Join(dir, unit+".service")
	file := filepath.Join(dir, timer)
	ctl := func(args ...string) (string, error) {
		return schedulerCommand("systemctl", append([]string{"--user", "--no-pager"}, args...)...)
	}
	if action != "enable" {
		if _, err = os.Stat(file); os.IsNotExist(err) {
			return false, nil
		} else if err != nil {
			return false, err
		}
		if action != "disable" {
			state, err := ctl("is-enabled", timer)
			if state == "disabled" {
				return false, nil
			}
			return state == "enabled", err
		}
		if _, err = ctl("disable", "--now", timer); err != nil {
			return false, err
		}
		for _, name := range []string{file, service} {
			if err = os.Remove(name); err != nil && !os.IsNotExist(err) {
				return false, err
			}
		}
		_, err = ctl("daemon-reload")
		return false, err
	}
	path, err := runtimePath()
	if err != nil {
		return false, err
	}
	if _, err = ctl("show", "--property=Version"); err != nil {
		return false, fmt.Errorf("a systemd user manager is required: %w", err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return false, err
	}
	if err = os.WriteFile(service, []byte(s.service(path)), 0600); err != nil {
		return false, err
	}
	if err = os.WriteFile(file, []byte(timerUnit), 0600); err != nil {
		return false, err
	}
	if _, err = ctl("daemon-reload"); err != nil {
		return false, err
	}
	_, err = ctl("enable", "--now", timer)
	return err == nil, err
}

func (s schedule) windows(action string) (bool, error) {
	const setup = `$ErrorActionPreference = 'Stop'
$name = 'cloak-agent-update-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$task = Get-ScheduledTask | Where-Object { $_.TaskName -eq $name -and $_.TaskPath -eq '\' }
`
	script := setup
	switch action {
	case "enable":
		script += `$action = New-ScheduledTaskAction -Execute $env:CLOAK_AGENT_UPDATE_BINARY -Argument 'auto-update check'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 6)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
'Enabled'`
	case "disable":
		script += `if ($task) { Unregister-ScheduledTask -InputObject $task -Confirm:$false }`
	default:
		script += `if ($task -and $task.State -ne 'Disabled') { 'Enabled' }`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	cmd.Env = append(os.Environ(), "CLOAK_AGENT_UPDATE_BINARY="+s.binary())
	out, err := cmd.CombinedOutput()
	if err != nil {
		return false, fmt.Errorf("Task Scheduler: %w: %s", err, out)
	}
	return strings.TrimSpace(string(out)) == "Enabled", nil
}
