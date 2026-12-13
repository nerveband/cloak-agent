package cmd

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestEnsureCommandIDPreservesExistingID(t *testing.T) {
	command := map[string]interface{}{
		"action": "title",
		"id":     "x1",
	}

	ensureCommandID(command)

	if got := command["id"]; got != "x1" {
		t.Fatalf("expected existing id to be preserved, got %v", got)
	}
}

func TestEnsureCommandIDAddsIDWhenMissing(t *testing.T) {
	command := map[string]interface{}{"action": "title"}

	ensureCommandID(command)

	id, ok := command["id"].(string)
	if !ok || id == "" {
		t.Fatalf("expected generated string id, got %#v", command["id"])
	}
}

func TestApplyGlobalCommandFlagsSetsLaunchHeadlessFalse(t *testing.T) {
	command := map[string]interface{}{"action": "launch"}

	applyGlobalCommandFlags(command, GlobalFlags{DryRun: true, Headed: true})

	if got := command["dryRun"]; got != true {
		t.Fatalf("expected dryRun=true, got %v", got)
	}
	if got := command["headless"]; got != false {
		t.Fatalf("expected headless=false, got %v", got)
	}
}
func TestApplyGlobalCommandFlagsAddsCACert(t *testing.T) {
	command := map[string]interface{}{"action": "launch"}
	if err := applyGlobalCommandFlags(command, GlobalFlags{CACert: "/tmp/proxy-ca.pem"}); err != nil {
		t.Fatal(err)
	}
	if got := command["caCert"]; got != "/tmp/proxy-ca.pem" {
		t.Fatalf("expected caCert, got %v", got)
	}
}

func TestApplyGlobalCommandFlagsReadsCACertEnvironment(t *testing.T) {
	t.Setenv("CLOAK_AGENT_CA_CERT", "/tmp/env-ca.pem")
	command := map[string]interface{}{"action": "launch"}
	if err := applyGlobalCommandFlags(command, GlobalFlags{}); err != nil {
		t.Fatal(err)
	}
	if got := command["caCert"]; got != "/tmp/env-ca.pem" {
		t.Fatalf("expected environment caCert, got %v", got)
	}
}

func TestApplyGlobalCommandFlagsRejectsUnsafeCACombinations(t *testing.T) {
	tests := []map[string]interface{}{
		{"action": "launch", "profile": "named"},
		{"action": "launch", "ignoreHTTPSErrors": true},
	}
	for _, command := range tests {
		if err := applyGlobalCommandFlags(command, GlobalFlags{CACert: "/tmp/proxy-ca.pem"}); err == nil {
			t.Fatalf("expected CA conflict for %#v", command)
		}
	}
}

func TestApplyGlobalCommandFlagsClearCAWinsOverEnvironment(t *testing.T) {
	t.Setenv("CLOAK_AGENT_CA_CERT", "/tmp/env-ca.pem")
	command := map[string]interface{}{"action": "launch"}
	if err := applyGlobalCommandFlags(command, GlobalFlags{ClearCACert: true}); err != nil {
		t.Fatal(err)
	}
	if got := command["clearCaCert"]; got != true {
		t.Fatalf("expected clearCaCert=true, got %v", got)
	}
	if _, ok := command["caCert"]; ok {
		t.Fatal("clear flag must suppress environment CA")
	}
}

func TestApplyGlobalCommandFlagsSetsNavigateHeadlessFalse(t *testing.T) {
	command := map[string]interface{}{"action": "navigate", "url": "https://example.com"}
	if err := applyGlobalCommandFlags(command, GlobalFlags{Headed: true}); err != nil {
		t.Fatal(err)
	}
	if got := command["headless"]; got != false {
		t.Fatalf("expected headless=false on navigate with --headed, got %v", got)
	}
}

func TestBackendDoctorDiscoversExtractedAliasModeAndApostate(t *testing.T) {
	installDir := t.TempDir()
	apostateCache := t.TempDir()
	t.Setenv("CLOAK_AGENT_INSTALL_DIR", installDir)
	t.Setenv("CLOAK_AGENT_ALIASMODE_PATH", "")
	t.Setenv("CLOAK_AGENT_APOSTATE_PATH", "")
	t.Setenv("APOSTATE_BINARY", "")
	t.Setenv("APOSTATE_CACHE_DIR", apostateCache)

	// Empty install dir should report aliasmode not installed even if the host has one under $HOME.
	empty := backendDoctorData()
	aliasEmpty := empty["aliasmode"].(map[string]interface{})
	if aliasEmpty["installed"] != false || aliasEmpty["path"] != "" {
		t.Fatalf("expected missing aliasmode in empty install dir, got %#v", aliasEmpty)
	}

	// Write a stale receipt plus two extracted versions (9 vs 34) to test fallback and natural sort.
	aliasRoot := filepath.Join(installDir, "backends", "aliasmode")
	if err := os.MkdirAll(aliasRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(aliasRoot, "current.json"), []byte(`{"executable":"/nonexistent/Chromium"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	binName := "Chromium"
	if runtime.GOOS == "windows" {
		binName = "chrome.exe"
	}
	older := filepath.Join(aliasRoot, "159.0.8154.9", "Chromium.app", "Contents", "MacOS", binName)
	newer := filepath.Join(aliasRoot, "159.0.8154.34", "Chromium.app", "Contents", "MacOS", binName)
	for _, p := range []string{older, newer} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	// Create a cached Apostate binary.
	apoBin := filepath.Join(apostateCache, "155.0.8059.31", "macos-arm64", "install", "Chromium.app", "Contents", "MacOS", binName)
	if err := os.MkdirAll(filepath.Dir(apoBin), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(apoBin, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	found := backendDoctorData()
	aliasFound := found["aliasmode"].(map[string]interface{})
	if aliasFound["installed"] != true {
		t.Fatalf("expected aliasmode installed=true, got %#v", aliasFound)
	}
	if gotPath, _ := aliasFound["path"].(string); !strings.Contains(gotPath, "159.0.8154.34") {
		t.Fatalf("expected natural-sorted newer aliasmode 159.0.8154.34, got %q", gotPath)
	}

	apoFound := found["apostate"].(map[string]interface{})
	if apoFound["binaryInstalled"] != true || apoFound["installed"] != true {
		t.Fatalf("expected apostate binaryInstalled=true, got %#v", apoFound)
	}
	if gotPath, _ := apoFound["path"].(string); !strings.Contains(gotPath, "155.0.8059.31") {
		t.Fatalf("expected discovered apostate path, got %q", gotPath)
	}
}
