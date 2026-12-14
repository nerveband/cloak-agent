package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type AutoStatus struct {
	Enabled   bool   `json:"enabled"`
	Paused    bool   `json:"paused"`
	Scheduler string `json:"scheduler"`
	Version   string `json:"version"`
	LastCheck string `json:"lastCheck,omitempty"`
	Result    string `json:"result,omitempty"`
}

func (s AutoStatus) String() string {
	state := "disabled"
	if s.Enabled {
		state = "enabled every six hours"
	}
	if s.Paused {
		state += " (paused after failed verification)"
	}
	msg := fmt.Sprintf("Automatic updates %s via %s. Installed version %s.", state, s.Scheduler, s.Version)
	if s.LastCheck != "" {
		msg += fmt.Sprintf(" Last check %s. %s", s.LastCheck, s.Result)
	}
	return msg
}

var errProbe = errors.New("staged daemon failed its health check")

// Exercise the candidate with its own daemon before changing current.json.
// A rejected candidate never becomes the default, even briefly.
func probeRelease(parent context.Context, stage string) error {
	dir, err := os.MkdirTemp("", "ca-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	session := filepath.Base(dir)
	var env []string
	for _, v := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(v), "CLOAK_AGENT_") {
			env = append(env, v)
		}
	}
	env = append(env, "CLOAK_AGENT_INSTALL_DIR="+dir, "CLOAK_AGENT_SOCKET_DIR="+dir)
	run := func(args ...string) ([]byte, error) {
		ctx, cancel := context.WithTimeout(parent, 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, filepath.Join(stage, BinaryName()), append([]string{"--quiet", "--json", "--session", session}, args...)...)
		cmd.Env = env
		return cmd.Output()
	}
	raw, err := run("schema", "launch")
	var reply struct {
		OK   bool           `json:"ok"`
		Data map[string]any `json:"data"`
	}
	if _, statErr := os.Stat(filepath.Join(dir, session+".pid")); statErr == nil {
		if _, closeErr := run("close"); closeErr != nil {
			return fmt.Errorf("%w: closing test session: %v", errProbe, closeErr)
		}
	}
	if err != nil {
		return fmt.Errorf("%w: %v", errProbe, err)
	}
	if json.Unmarshal(raw, &reply) != nil || !reply.OK || len(reply.Data) == 0 {
		return errProbe
	}
	return nil
}

func Automatic(action, version string) (AutoStatus, error) {
	var s AutoStatus
	root, err := appDir()
	if err != nil {
		return s, err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return s, err
	}
	job := schedule{home: home, root: root, platform: runtime.GOOS}
	record := filepath.Join(root, "auto-update.json")
	pause := filepath.Join(root, "auto-upgrade.paused")
	if raw, e := os.ReadFile(record); e == nil {
		if err = json.Unmarshal(raw, &s); err != nil && action == "status" {
			return s, err
		}
	} else if !os.IsNotExist(e) {
		return s, e
	}
	s.Version = version
	s.Scheduler = map[string]string{"darwin": "launchd", "linux": "systemd", "windows": "Task Scheduler"}[runtime.GOOS]
	_, err = os.Stat(pause)
	if err != nil && !os.IsNotExist(err) {
		return s, err
	}
	s.Paused = err == nil
	switch action {
	case "enable", "disable", "status", "check":
	default:
		return s, fmt.Errorf("auto-update requires enable, disable, status or check")
	}
	if action == "enable" || action == "check" {
		if _, err = ReadInstallation(root); err != nil {
			return s, fmt.Errorf("auto-update requires a managed installation: %w", err)
		}
		if _, err = os.Stat(job.binary()); err != nil {
			return s, err
		}
	}
	s.Enabled, err = job.manage(action)
	if err != nil {
		return s, err
	}
	if action == "enable" && s.Paused {
		if err = os.Remove(pause); err != nil {
			return s, err
		}
		s.Paused = false
	}
	if action != "check" || s.Paused {
		return s, nil
	}
	return checkRelease(root, s, upgrade)
}

func checkRelease(root string, s AutoStatus, install func(string, bool) (string, bool, error)) (AutoStatus, error) {
	pause := filepath.Join(root, "auto-upgrade.paused")
	s.LastCheck = time.Now().UTC().Format(time.RFC3339)
	latest, changed, checkErr := install(s.Version, false)
	switch {
	case checkErr != nil:
		s.Result = "Update failed. Current installation retained."
		if errors.Is(checkErr, errProbe) {
			s.Paused = true
			if err := os.WriteFile(pause, []byte(s.Result), 0600); err != nil {
				return s, errors.Join(checkErr, err)
			}
		}
	case changed:
		s.Version = latest
		s.Result = "Verified and installed " + latest + "."
	default:
		s.Result = "No newer release available."
	}
	return s, errors.Join(checkErr, writeJSON(root, "auto-update.json", s))
}
