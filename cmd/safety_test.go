package cmd

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestSafetyFlags(t *testing.T) {
	flags, rest := ParseGlobalFlags([]string{"--namespace", "Worktree: One", "open", "https://example.com",
		"--allowed-domains", "example.com,*.other.example", "--confirm-actions", "navigate",
		"--action-policy", "policy.json", "--confirm-interactive", "--content-boundaries", "--max-output", "10"})
	if err := loadSafetyFlags(&flags); err != nil || flags.Namespace != "worktree-one" || !flags.ContentBoundaries ||
		!flags.ConfirmInteractive || flags.MaxOutput == nil || *flags.MaxOutput != 10 {
		t.Fatalf("flags = %+v, %v", flags, err)
	}
	command, err := ParseArgs(rest)
	if err != nil {
		t.Fatal(err)
	}
	flags.Direct = true
	if err := applySafetyFlags(command, flags); err != nil {
		t.Fatal(err)
	}
	settings := command["settings"].(map[string]interface{})
	if len(settings["allowedDomains"].([]string)) != 2 || settings["confirmActions"] != "navigate" ||
		!filepath.IsAbs(settings["actionPolicy"].(string)) {
		t.Fatalf("settings = %v", settings)
	}
	invalid, _ := ParseGlobalFlags([]string{"open", "example.com", "--allowed-domains", " , "})
	if loadSafetyFlags(&invalid) == nil {
		t.Fatal("expected empty list rejection")
	}
}

func TestNamespaceSeparatesEndpoints(t *testing.T) {
	t.Setenv("CLOAK_AGENT_SOCKET_DIR", t.TempDir())
	t.Setenv("CLOAK_AGENT_NAMESPACE", "")
	bare := GetSocketDir()
	port := GetPortForSession("default")
	t.Setenv("CLOAK_AGENT_NAMESPACE", "one")
	if GetSocketDir() != filepath.Join(bare, "namespaces", "one", "run") ||
		GetPortForSession("default") == port || !strings.HasSuffix(GetPidFile("default"), "default.pid") {
		t.Fatal("namespace did not isolate endpoints")
	}
}

func TestSafetyOutput(t *testing.T) {
	limit := 2
	response := Response{OK: true, Data: map[string]interface{}{"tree": "é😀茶", "url": "https://example.com"}}
	flags := GlobalFlags{ContentBoundaries: true, MaxOutput: &limit}
	formatted := FormatResponse(response, flags)
	if !strings.Contains(formatted, "é😀\n[truncated: showing 2 of 3 chars.") || !strings.Contains(formatted, "origin=https://example.com") {
		t.Fatalf("human output = %s", formatted)
	}
	flags.JSONOutput = true
	var decoded map[string]json.RawMessage
	if err := json.Unmarshal([]byte(FormatResponse(response, flags)), &decoded); err != nil || decoded["_boundary"] == nil ||
		!strings.Contains(string(decoded["data"]), "é😀茶") {
		t.Fatalf("JSON output = %v, %v", decoded, err)
	}
}
