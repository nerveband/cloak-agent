package update

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestAutoUpdateCheck(t *testing.T) {
	for _, tc := range []struct {
		name            string
		failure         error
		changed, paused bool
	}{
		{"unchanged", nil, false, false}, {"new release", nil, true, false},
		{"network failure", errors.New("offline"), false, false},
		{"probe failed", fmt.Errorf("%w: failed", errProbe), false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			status, err := checkRelease(root, AutoStatus{Version: "1.0.0"}, func(version string, repair bool) (string, bool, error) {
				if repair || version != "1.0.0" {
					t.Fatal("unexpected upgrade parameters")
				}
				return "1.1.0", tc.changed, tc.failure
			})
			if !errors.Is(err, tc.failure) || status.Paused != tc.paused || status.LastCheck == "" || (status.Version == "1.1.0") != tc.changed {
				t.Fatalf("%+v %v", status, err)
			}
			_, err = os.Stat(filepath.Join(root, "auto-upgrade.paused"))
			if (err == nil) != tc.paused {
				t.Fatal("wrong pause state")
			}
			raw, err := os.ReadFile(filepath.Join(root, "auto-update.json"))
			var saved AutoStatus
			if err != nil || json.Unmarshal(raw, &saved) != nil || saved != status {
				t.Fatal("check record missing or invalid")
			}
		})
	}
}

func TestProbeRejectsInvalidResponse(t *testing.T) {
	t.Setenv("CLOAK_INSTALL_TEST_VERSION", "1.0.0")
	if err := probeRelease(context.Background(), bundleFixture(t, "1.0.0")); !errors.Is(err, errProbe) {
		t.Fatalf("unexpected probe: %v", err)
	}
}

func TestManagedInstallRequired(t *testing.T) {
	t.Setenv("CLOAK_AGENT_INSTALL_DIR", t.TempDir())
	for _, action := range []string{"enable", "check", "invalid"} {
		if _, err := Automatic(action, "1.0.0"); err == nil {
			t.Fatalf("accepted %s", action)
		}
	}
}

func TestMacJob(t *testing.T) {
	s := schedule{root: "/Users/a & b/.cloak-agent"}
	content := s.plist("/usr/bin:/a&b")
	var doc struct {
		Args     []string `xml:"dict>array>string"`
		Interval int      `xml:"dict>integer"`
	}
	if err := xml.Unmarshal([]byte(content), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Interval != 21600 || strings.Join(doc.Args, " ") != s.binary()+" auto-update check" {
		t.Fatalf("%+v", doc)
	}
}

func TestLinuxTimer(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux units")
	}
	dir := t.TempDir()
	s := schedule{root: filepath.Join(dir, "space % test")}
	binary := s.binary()
	if err := os.MkdirAll(filepath.Dir(binary), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/bin/true", binary); err != nil {
		t.Fatal(err)
	}
	service := filepath.Join(dir, unit+".service")
	timer := filepath.Join(dir, unit+".timer")
	if err := os.WriteFile(service, []byte(s.service("/usr/bin")), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(timer, []byte(timerUnit), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := exec.LookPath("systemd-analyze"); err != nil {
		t.Skip("systemd-analyze unavailable")
	}
	if out, err := exec.Command("systemd-analyze", "verify", service, timer).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
}
