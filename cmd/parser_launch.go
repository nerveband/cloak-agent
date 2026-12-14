package cmd

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var chromiumArgBoundary = regexp.MustCompile(`,[ \t]*(--)`)

func parseLaunchArgs(rest []string) (map[string]interface{}, error) {
	m := map[string]interface{}{"action": "launch"}

	for i := 0; i < len(rest); i++ {
		switch rest[i] {
		case "--enable":
			if i+1 == len(rest) {
				return nil, fmt.Errorf("--enable requires a feature")
			}
			i++
			if err := addEnabledFeatures(m, rest[i]); err != nil {
				return nil, err
			}
		case "--backend":
			if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
				return nil, fmt.Errorf("--backend requires cloakbrowser, aliasmode, apostate, or auto")
			}
			i++
			switch rest[i] {
			case "cloakbrowser", "aliasmode", "apostate", "auto":
				m["backend"] = rest[i]
			default:
				return nil, fmt.Errorf("unknown backend %q: use cloakbrowser, aliasmode, apostate, or auto", rest[i])
			}
		case "--headed":
			m["headless"] = false
		case "--headless":
			m["headless"] = true
		case "--no-stealth-args":
			m["stealthArgs"] = false
		case "--stealth-args":
			m["stealthArgs"] = true
		case "--no-humanize":
			m["humanize"] = false
		case "--no-geoip":
			m["geoip"] = false
		case "--user-data-dir", "--browser-version", "--release-channel", "--color-scheme",
			"--license-file", "--proxy-bypass", "--wait", "--wait-until", "--timezone-id":
			flag := rest[i]
			if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
				return nil, fmt.Errorf("%s requires a value", flag)
			}
			field := map[string]string{
				"--user-data-dir": "userDataDir", "--browser-version": "browserVersion",
				"--release-channel": "releaseChannel", "--color-scheme": "colorScheme",
				"--license-file": "licenseFile", "--proxy-bypass": "proxyBypass",
				"--wait": "waitUntil", "--wait-until": "waitUntil", "--timezone-id": "timezone",
			}[flag]
			i++
			m[field] = rest[i]
		case "--launch-options":
			if i+1 == len(rest) {
				return nil, fmt.Errorf("--launch-options requires a JSON object")
			}
			i++
			var options map[string]interface{}
			if err := json.Unmarshal([]byte(rest[i]), &options); err != nil || options == nil {
				return nil, fmt.Errorf("--launch-options requires a JSON object")
			}
			m["launchOptions"] = options
		case "--readonly":
			m["profileReadonly"] = true
		case "--wait-lock":
			if i+1 == len(rest) {
				return nil, fmt.Errorf("--wait-lock requires milliseconds or a duration")
			}
			i++
			value := rest[i]
			if _, err := strconv.ParseUint(value, 10, 32); err == nil {
				value += "ms"
			}
			d, err := time.ParseDuration(value)
			if err != nil || d < 0 || d%time.Millisecond != 0 || d.Milliseconds() > 2147483647 {
				return nil, fmt.Errorf("--wait-lock requires 0 to 2147483647 whole milliseconds or an equivalent duration")
			}
			m["waitLockMs"] = d.Milliseconds()
		case "--profile":
			if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
				return nil, fmt.Errorf("--profile requires a name or path")
			}
			i++
			if strings.ContainsAny(rest[i], "/\\") || rest[i] == "." {
				m["userDataDir"] = rest[i]
			} else {
				m["profile"] = rest[i]
			}
		case "--init-script":
			if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
				return nil, fmt.Errorf("--init-script requires a path")
			}
			i++
			scripts, _ := m["initScripts"].([]string)
			m["initScripts"] = append(scripts, rest[i])
		case "--proxy":
			if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
				return nil, fmt.Errorf("--proxy requires a server address")
			}
			i++
			if strings.Contains(rest[i], "@") {
				return nil, fmt.Errorf("pass proxy credentials via the daemon environment or private JSON input")
			}
			m["proxy"] = rest[i]
		case "--timezone":
			if i+1 < len(rest) {
				m["timezone"] = rest[i+1]
				i++
			}
		case "--locale":
			if i+1 < len(rest) {
				m["locale"] = rest[i+1]
				i++
			}
		case "--geoip":
			m["geoip"] = true
		case "--extension":
			if i+1 < len(rest) {
				existing, _ := m["extensionPaths"].([]string)
				m["extensionPaths"] = append(existing, rest[i+1])
				i++
			}
		case "--humanize":
			m["humanize"] = true
		case "--human-preset":
			if i+1 < len(rest) {
				m["humanPreset"] = rest[i+1]
				i++
			}
		case "--human-config":
			if i+1 < len(rest) {
				var cfg map[string]interface{}
				if err := json.Unmarshal([]byte(rest[i+1]), &cfg); err != nil {
					return nil, fmt.Errorf("--human-config requires a JSON object: %w", err)
				}
				m["humanConfig"] = cfg
				i++
			}
		case "--fingerprint-seed":
			if i+1 < len(rest) {
				if n, err := strconv.Atoi(rest[i+1]); err == nil {
					m["fingerprintSeed"] = n
				}
				i++
			}
		case "--platform":
			if i+1 < len(rest) {
				m["platform"] = rest[i+1]
				i++
			}
		case "--gpu-vendor":
			if i+1 < len(rest) {
				m["gpuVendor"] = rest[i+1]
				i++
			}
		case "--gpu-renderer":
			if i+1 < len(rest) {
				m["gpuRenderer"] = rest[i+1]
				i++
			}
		case "--user-agent":
			if i+1 < len(rest) {
				m["userAgent"] = rest[i+1]
				i++
			}
		case "--executable-path":
			if i+1 < len(rest) {
				m["executablePath"] = rest[i+1]
				i++
			}
		case "--storage-state", "--state":
			if i+1 < len(rest) {
				m["storageState"] = rest[i+1]
				i++
			}
		case "--ignore-https-errors":
			m["ignoreHTTPSErrors"] = true
		case "--context-options":
			if i+1 < len(rest) {
				var opts map[string]interface{}
				if err := json.Unmarshal([]byte(rest[i+1]), &opts); err != nil {
					return nil, fmt.Errorf("--context-options requires a JSON object: %w", err)
				}
				m["contextOptions"] = opts
				i++
			}
		case "--viewport":
			if i+1 < len(rest) {
				addViewport(m, rest[i+1])
				i++
			}
		case "--webmcp":
			m["webmcp"] = true
		case "--no-webmcp":
			m["webmcp"] = false
		case "--arg":
			if i+1 < len(rest) {
				addLaunchArg(m, rest[i+1])
				i++
			}
		case "--args":
			if i+1 == len(rest) {
				return nil, fmt.Errorf("--args requires Chromium switches")
			}
			i++
			raw := chromiumArgBoundary.ReplaceAllString(rest[i], "\n$1")
			for _, value := range strings.Split(raw, "\n") {
				if arg := strings.TrimSpace(value); arg != "" {
					addLaunchArg(m, arg)
				}
			}
		default:
			if strings.HasPrefix(rest[i], "--arg=") {
				addLaunchArg(m, strings.TrimPrefix(rest[i], "--arg="))
			} else if strings.HasPrefix(rest[i], "--") {
				return nil, fmt.Errorf("unknown launch option: %s", rest[i])
			} else if m["url"] == nil {
				m["url"] = rest[i]
			} else {
				return nil, fmt.Errorf("launch accepts at most one URL")
			}
		}
	}

	if m["profileReadonly"] == true && (m["profile"] == nil || m["profile"] == "" || m["userDataDir"] != nil || m["waitLockMs"] != nil) {
		return nil, fmt.Errorf("--readonly requires a named profile without --wait-lock or --user-data-dir")
	}
	if m["waitLockMs"] != nil && m["profile"] == nil && m["userDataDir"] == nil {
		return nil, fmt.Errorf("--wait-lock requires a persistent profile")
	}
	return m, nil
}

func addViewport(m map[string]interface{}, value string) {
	parts := strings.Split(strings.ToLower(value), "x")
	if len(parts) != 2 {
		return
	}
	w, wErr := strconv.Atoi(parts[0])
	h, hErr := strconv.Atoi(parts[1])
	if wErr == nil && hErr == nil {
		m["viewport"] = map[string]interface{}{"width": w, "height": h}
	}
}

func addLaunchArg(m map[string]interface{}, arg string) {
	if existing, ok := m["args"].([]string); ok {
		m["args"] = append(existing, arg)
		return
	}
	m["args"] = []string{arg}
}

// applyBackendEnvironment lets CLOAK_AGENT_BACKEND and the per-engine path
// variables take effect per command instead of only when the daemon starts.
func applyBackendEnvironment(m map[string]interface{}) {
	action, _ := m["action"].(string)
	if action != "launch" && action != "navigate" && action != "profile_create" {
		return
	}
	backend, _ := m["backend"].(string)
	if backend == "" {
		backend = strings.TrimSpace(os.Getenv("CLOAK_AGENT_BACKEND"))
		if backend != "" {
			m["backend"] = backend
		}
	}
	aliasPath := strings.TrimSpace(os.Getenv("CLOAK_AGENT_ALIASMODE_PATH"))
	if action == "profile_create" {
		if aliasPath != "" {
			m["aliasmodePath"] = aliasPath
		}
		return
	}
	if _, ok := m["executablePath"]; ok {
		return
	}
	apostatePath := strings.TrimSpace(os.Getenv("CLOAK_AGENT_APOSTATE_PATH"))
	cloakPath := strings.TrimSpace(os.Getenv("CLOAK_AGENT_EXECUTABLE_PATH"))
	switch backend {
	case "aliasmode":
		if aliasPath != "" {
			m["executablePath"] = aliasPath
		}
	case "apostate":
		if apostatePath != "" {
			m["executablePath"] = apostatePath
		}
	case "cloakbrowser":
		if cloakPath != "" {
			m["executablePath"] = cloakPath
		}
	case "", "auto":
		if aliasPath != "" {
			m["aliasmodePath"] = aliasPath
		}
		if apostatePath != "" {
			m["apostatePath"] = apostatePath
		}
		if cloakPath != "" {
			m["cloakbrowserPath"] = cloakPath
		}
	}
}
