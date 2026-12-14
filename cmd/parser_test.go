package cmd

import (
	"fmt"
	"strings"

	"testing"
)

// assertEq checks that m[key] equals want, using fmt.Sprintf for comparison
// so that int(2) and float64(2) match.
func assertEq(t *testing.T, m map[string]interface{}, key string, want interface{}) {
	t.Helper()
	got, ok := m[key]
	if !ok {
		t.Errorf("key %q not found in result", key)
		return
	}
	if fmt.Sprintf("%v", got) != fmt.Sprintf("%v", want) {
		t.Errorf("key %q = %v (%T), want %v (%T)", key, got, got, want, want)
	}
}

func TestParseTailgateCommands(t *testing.T) {
	m, err := ParseArgs([]string{"tailgate", "doctor", "route-a"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tailgate_doctor")
	assertEq(t, m, "route", "route-a")

	flags, rest := ParseGlobalFlags([]string{"--session", "routed", "--tailgate-route", "route-a", "open", "https://example.com"})
	if !flags.Tailgate || flags.TailgateRoute != "route-a" || flags.Session != "routed" {
		t.Fatalf("unexpected flags: %#v", flags)
	}
	if len(rest) != 2 || rest[0] != "open" {
		t.Fatalf("unexpected rest: %#v", rest)
	}

	imported, err := ParseArgs([]string{"tailgate", "import", "--route", "browser-harness"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, imported, "action", "tailgate_import")
	assertEq(t, imported, "route", "browser-harness")

	positional, err := ParseArgs([]string{"tailgate", "import", "browser-harness"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, positional, "route", "browser-harness")
}

func assertNoKey(t *testing.T, m map[string]interface{}, key string) {
	t.Helper()
	if _, ok := m[key]; ok {
		t.Errorf("expected key %q to be absent, but found %v", key, m[key])
	}
}

// ─── ParseArgs tests ────────────────────────────────────────────────────────

func TestParseArgs_OpenURL(t *testing.T) {
	m, err := ParseArgs([]string{"open", "https://example.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "navigate")
	assertEq(t, m, "url", "https://example.com")
}

func TestParseArgs_OpenURLWithWait(t *testing.T) {
	m, err := ParseArgs([]string{"open", "https://example.com", "--wait", "networkidle"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "navigate")
	assertEq(t, m, "waitUntil", "networkidle")
}

func TestParseArgs_OpenWithoutURLLaunchesBlank(t *testing.T) {
	m, err := ParseArgs([]string{"open"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "launch")
}

func TestParseArgs_AgentBrowserParityCommands(t *testing.T) {
	tests := []struct {
		args   []string
		action string
	}{
		{[]string{"goto", "https://example.com"}, "navigate"},
		{[]string{"keyboard", "type", "hello"}, "keyboard_type"},
		{[]string{"keyboard", "inserttext", "hello"}, "keyboard_inserttext"},
		{[]string{"keydown", "Shift"}, "keydown"},
		{[]string{"keyup", "Shift"}, "keyup"},
		{[]string{"read"}, "read"},
		{[]string{"get", "styles", "@e1"}, "styles"},
		{[]string{"frame", "main"}, "frame"},
		{[]string{"dialog", "status"}, "dialog_status"},
		{[]string{"pushstate", "/dashboard"}, "pushstate"},
		{[]string{"profiler", "start"}, "profiler_start"},
	}
	for _, tt := range tests {
		m, err := ParseArgs(tt.args)
		if err != nil {
			t.Fatalf("%v: %v", tt.args, err)
		}
		assertEq(t, m, "action", tt.action)
	}
}

func TestParseArgs_WaitState(t *testing.T) {
	m, err := ParseArgs([]string{"wait", "#spinner", "--state", "hidden"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "selector", "#spinner")
	assertEq(t, m, "state", "hidden")
}

func TestParseArgs_TabIDsLabelsAndNetworkFilters(t *testing.T) {
	tab, err := ParseArgs([]string{"tab", "new", "--label", "docs", "https://example.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, tab, "label", "docs")
	assertEq(t, tab, "url", "https://example.com")

	switchTab, err := ParseArgs([]string{"tab", "t2"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, switchTab, "target", "t2")

	requests, err := ParseArgs([]string{"network", "requests", "--type", "xhr,fetch", "--method", "POST", "--status", "2xx"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, requests, "method", "POST")
	assertEq(t, requests, "status", "2xx")
}

func TestParseArgs_SnapshotText(t *testing.T) {
	m, err := ParseArgs([]string{"snapshot", "-i", "--text"})
	if err != nil || m["action"] != "snapshot" || m["textOnly"] != true || m["interactive"] != true {
		t.Fatalf("snapshot text parse = %v, %v", m, err)
	}
	if _, err := ParseArgs([]string{"snapshot", "--text", "--delta"}); err == nil {
		t.Fatal("snapshot text requires a full tree without revision metadata")
	}
}

func TestParseArgs_OpenWithWrapperOptions(t *testing.T) {
	m, err := ParseArgs([]string{"open", "example.com", "--proxy", "socks5://127.0.0.1:1080",
		"--proxy-bypass", "127.0.0.1", "--no-stealth-args", "--timezone-id", "America/Chicago",
		"--user-data-dir", "/tmp/profile", "--browser-version", "159.0.8154.59", "--release-channel", "stable",
		"--color-scheme", "dark", "--license-file", "/tmp/license", "--launch-options", `{"slowMo":10}`, "--wait", "load"})
	if err != nil {
		t.Fatal(err)
	}
	for key, expected := range map[string]interface{}{
		"action": "launch", "url": "https://example.com", "proxy": "socks5://127.0.0.1:1080",
		"proxyBypass": "127.0.0.1", "stealthArgs": false, "timezone": "America/Chicago",
		"userDataDir": "/tmp/profile", "browserVersion": "159.0.8154.59", "releaseChannel": "stable",
		"colorScheme": "dark", "licenseFile": "/tmp/license", "waitUntil": "load",
	} {
		if m[key] != expected {
			t.Errorf("%s = %v, want %v", key, m[key], expected)
		}
	}
	if opts, ok := m["launchOptions"].(map[string]interface{}); !ok || opts["slowMo"] != float64(10) {
		t.Errorf("unexpected launch options %v", m["launchOptions"])
	}
	if _, err := ParseArgs([]string{"open", "example.com", "--proxy", "http://user:example@localhost:3128"}); err == nil {
		t.Fatal("expected CLI to reject inline credentials")
	}
}

func TestParseArgs_StartWithChromiumFlags(t *testing.T) {
	m, err := ParseArgs([]string{"open", "https://example.com", "--profile", "./test-profile", "--state", "saved.json",
		"--args", "--disable-features=Translate,HttpsUpgrades,--disable-gpu\n--window-size=640,480",
		"--init-script", "first.js", "--init-script", "second.js"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "userDataDir", "./test-profile")
	assertEq(t, m, "storageState", "saved.json")
	if fmt.Sprint(m["args"]) != "[--disable-features=Translate,HttpsUpgrades --disable-gpu --window-size=640,480]" {
		t.Fatalf("unexpected browser arguments %v", m["args"])
	}
	if fmt.Sprint(m["initScripts"]) != "[first.js second.js]" {
		t.Fatalf("unexpected bootstrap scripts %v", m["initScripts"])
	}
}

func TestParseArgs_LaunchWithOptions(t *testing.T) {
	m, err := ParseArgs([]string{"launch", "https://example.com", "--profile", "shop", "--proxy", "http://proxy:8080", "--timezone", "America/New_York", "--locale", "en-US", "--viewport", "1440x900", "--geoip", "--fingerprint-seed", "42", "--arg", "--disable-gpu"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "launch")
	assertEq(t, m, "url", "https://example.com")
	assertEq(t, m, "profile", "shop")
	assertEq(t, m, "proxy", "http://proxy:8080")
	assertEq(t, m, "timezone", "America/New_York")
	assertEq(t, m, "locale", "en-US")
	assertEq(t, m, "geoip", true)
	assertEq(t, m, "fingerprintSeed", 42)
	vp, ok := m["viewport"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected viewport map, got %T", m["viewport"])
	}
	if fmt.Sprintf("%v", vp["width"]) != "1440" || fmt.Sprintf("%v", vp["height"]) != "900" {
		t.Fatalf("unexpected viewport: %#v", vp)
	}
	args, ok := m["args"].([]string)
	if !ok || len(args) != 1 || args[0] != "--disable-gpu" {
		t.Fatalf("unexpected args: %#v", m["args"])
	}
}

func TestParseArgs_LaunchBackend(t *testing.T) {
	m, err := ParseArgs([]string{"launch", "https://example.com", "--backend", "apostate"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "backend", "apostate")
	for _, backend := range []string{"cloakbrowser", "aliasmode", "auto"} {
		m, err = ParseArgs([]string{"launch", "--backend", backend})
		if err != nil {
			t.Fatal(err)
		}
		assertEq(t, m, "backend", backend)
	}
	if _, err := ParseArgs([]string{"launch", "--backend", "chrome"}); err == nil {
		t.Fatal("launch accepted an unknown backend")
	}
	if _, err := ParseArgs([]string{"launch", "--backend"}); err == nil {
		t.Fatal("launch accepted --backend without a value")
	}
}

func TestParseArgs_ProfileCreateBackend(t *testing.T) {
	m, err := ParseArgs([]string{"profile", "create", "shop", "--backend=aliasmode"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "profile_create")
	assertEq(t, m, "name", "shop")
	assertEq(t, m, "backend", "aliasmode")

	spaced, err := ParseArgs([]string{"profile", "create", "shop", "--backend", "apostate"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, spaced, "action", "profile_create")
	assertEq(t, spaced, "name", "shop")
	assertEq(t, spaced, "backend", "apostate")

	auto, err := ParseArgs([]string{"profile", "create", "shop", "--backend", "auto"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, auto, "backend", "auto")

	if _, err := ParseArgs([]string{"profile", "create", "shop", "--backend=chrome"}); err == nil {
		t.Fatal("profile create accepted an unknown backend")
	}
	if _, err := ParseArgs([]string{"profile", "create", "shop", "--backend"}); err == nil {
		t.Fatal("profile create accepted --backend without a value")
	}
	if _, err := ParseArgs([]string{"profile", "create", "shop", "--backend=aliasmode", "extra"}); err == nil {
		t.Fatal("profile create accepted trailing arguments")
	}
}

func TestParseArgs_LaunchWithAdvancedOptions(t *testing.T) {
	m, err := ParseArgs([]string{
		"launch",
		"--user-agent", "CustomAgent/1.0",
		"--executable-path", "/tmp/cloakbrowser",
		"--storage-state", "state.json",
		"--ignore-https-errors",
		"--humanize",
		"--human-preset", "careful",
		"--human-config", `{"clickDelay":120}`,
		"--context-options", `{"permissions":["geolocation"]}`,
	})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "launch")
	assertEq(t, m, "userAgent", "CustomAgent/1.0")
	assertEq(t, m, "executablePath", "/tmp/cloakbrowser")
	assertEq(t, m, "storageState", "state.json")
	assertEq(t, m, "ignoreHTTPSErrors", true)
	assertEq(t, m, "humanize", true)
	assertEq(t, m, "humanPreset", "careful")
	humanConfig, ok := m["humanConfig"].(map[string]interface{})
	if !ok || fmt.Sprintf("%v", humanConfig["clickDelay"]) != "120" {
		t.Fatalf("unexpected humanConfig: %#v", m["humanConfig"])
	}
	contextOptions, ok := m["contextOptions"].(map[string]interface{})
	if !ok {
		t.Fatalf("unexpected contextOptions: %#v", m["contextOptions"])
	}
	permissions, ok := contextOptions["permissions"].([]interface{})
	if !ok || len(permissions) != 1 || permissions[0] != "geolocation" {
		t.Fatalf("unexpected permissions: %#v", contextOptions["permissions"])
	}
}

func TestParseArgs_SnapshotInteractive(t *testing.T) {
	m, err := ParseArgs([]string{"snapshot", "-i"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "snapshot")
	assertEq(t, m, "interactive", true)
}

func TestParseArgs_SnapshotCompact(t *testing.T) {
	m, err := ParseArgs([]string{"snapshot", "-c"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "snapshot")
	assertEq(t, m, "compact", true)
}

func TestParseArgs_SnapshotDepth(t *testing.T) {
	m, err := ParseArgs([]string{"snapshot", "-d", "3"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "snapshot")
	assertEq(t, m, "maxDepth", 3)
}

func TestParseArgs_SnapshotSelector(t *testing.T) {
	m, err := ParseArgs([]string{"snapshot", "-s", "#main"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "snapshot")
	assertEq(t, m, "selector", "#main")
}

func TestParseArgs_Click(t *testing.T) {
	m, err := ParseArgs([]string{"click", "@e1"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "click")
	assertEq(t, m, "selector", "@e1")
}

func TestParseArgs_Fill(t *testing.T) {
	m, err := ParseArgs([]string{"fill", "@e2", "hello"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "fill")
	assertEq(t, m, "selector", "@e2")
	assertEq(t, m, "value", "hello")
}

func TestParseArgs_StealthStatus(t *testing.T) {
	m, err := ParseArgs([]string{"stealth", "status"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "stealth_status")
}

func TestParseArgs_FingerprintRotate(t *testing.T) {
	m, err := ParseArgs([]string{"fingerprint", "rotate"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "fingerprint_rotate")
	assertNoKey(t, m, "seed")
}

func TestParseArgs_FingerprintRotateWithSeed(t *testing.T) {
	m, err := ParseArgs([]string{"fingerprint", "rotate", "--seed", "42"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "fingerprint_rotate")
	assertEq(t, m, "seed", 42)
}

func TestParseArgs_ProfileCreate(t *testing.T) {
	m, err := ParseArgs([]string{"profile", "create", "myprofile"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "profile_create")
	assertEq(t, m, "name", "myprofile")
}

func TestParseArgs_ProfileList(t *testing.T) {
	m, err := ParseArgs([]string{"profile", "list"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "profile_list")
}

func TestParseArgs_Close(t *testing.T) {
	m, err := ParseArgs([]string{"close"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "close")
}

func TestParseArgs_ScreenshotFull(t *testing.T) {
	m, err := ParseArgs([]string{"screenshot", "--full", "path.png"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "screenshot")
	assertEq(t, m, "fullPage", true)
	assertEq(t, m, "path", "path.png")
}

func TestParseArgs_ScreenshotNoArgs(t *testing.T) {
	m, err := ParseArgs([]string{"screenshot"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "screenshot")
	assertNoKey(t, m, "path")
	assertNoKey(t, m, "fullPage")
}

func TestParseArgs_GetText(t *testing.T) {
	m, err := ParseArgs([]string{"get", "text", "@e1"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "gettext")
	assertEq(t, m, "selector", "@e1")
}

func TestParseArgs_GetAttrUsesNameField(t *testing.T) {
	m, err := ParseArgs([]string{"get", "attr", "@e1", "href"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "getattribute")
	assertEq(t, m, "selector", "@e1")
	assertEq(t, m, "name", "href")
	assertNoKey(t, m, "attribute")
}

func TestParseArgs_GetTitle(t *testing.T) {
	m, err := ParseArgs([]string{"get", "title"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "title")
}

func TestParseArgs_GetURL(t *testing.T) {
	m, err := ParseArgs([]string{"get", "url"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "url")
}

func TestParseArgs_Back(t *testing.T) {
	m, err := ParseArgs([]string{"back"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "back")
}

func TestParseArgs_Forward(t *testing.T) {
	m, err := ParseArgs([]string{"forward"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "forward")
}

func TestParseArgs_Reload(t *testing.T) {
	m, err := ParseArgs([]string{"reload"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "reload")
}

func TestParseArgs_Tab(t *testing.T) {
	m, err := ParseArgs([]string{"tab"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tab_list")
}

func TestParseArgs_TabNew(t *testing.T) {
	m, err := ParseArgs([]string{"tab", "new"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tab_new")
	assertNoKey(t, m, "url")
}

func TestParseArgs_TabNewURL(t *testing.T) {
	m, err := ParseArgs([]string{"tab", "new", "https://example.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tab_new")
	assertEq(t, m, "url", "https://example.com")
}

func TestParseArgs_TabSwitch(t *testing.T) {
	m, err := ParseArgs([]string{"tab", "2"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tab_switch")
	assertEq(t, m, "index", 2)
}

func TestParseArgs_TabClose(t *testing.T) {
	m, err := ParseArgs([]string{"tab", "close"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "tab_close")
}

func TestParseArgs_SelectReturnsArrayValues(t *testing.T) {
	m, err := ParseArgs([]string{"select", "@e1", "blue"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "select")
	values, ok := m["values"].([]string)
	if !ok {
		t.Fatalf("expected []string values, got %T", m["values"])
	}
	if len(values) != 1 || values[0] != "blue" {
		t.Fatalf("unexpected values: %#v", values)
	}
}

func TestParseArgs_UploadReturnsArrayFiles(t *testing.T) {
	m, err := ParseArgs([]string{"upload", "@e1", "file.pdf"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "upload")
	files, ok := m["files"].([]string)
	if !ok {
		t.Fatalf("expected []string files, got %T", m["files"])
	}
	if len(files) != 1 || files[0] != "file.pdf" {
		t.Fatalf("unexpected files: %#v", files)
	}
}

func TestParseArgs_ScrollDownMapsToPositiveY(t *testing.T) {
	m, err := ParseArgs([]string{"scroll", "down", "500"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "scroll")
	assertEq(t, m, "x", 0)
	assertEq(t, m, "y", 500)
	assertNoKey(t, m, "direction")
	assertNoKey(t, m, "amount")
}

func TestParseArgs_ScrollUpMapsToNegativeY(t *testing.T) {
	m, err := ParseArgs([]string{"scroll", "up", "300"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "scroll")
	assertEq(t, m, "x", 0)
	assertEq(t, m, "y", -300)
}

func TestParseArgs_EvalUsesExpressionField(t *testing.T) {
	m, err := ParseArgs([]string{"eval", "document.title"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "evaluate")
	assertEq(t, m, "expression", "document.title")
	assertNoKey(t, m, "script")
}

func TestParseArgs_CDPWithParams(t *testing.T) {
	m, err := ParseArgs([]string{"cdp", "Runtime.evaluate", `{"expression":"document.title","returnByValue":true}`})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "cdp")
	assertEq(t, m, "method", "Runtime.evaluate")
	params, ok := m["params"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected params map, got %T", m["params"])
	}
	if params["expression"] != "document.title" || params["returnByValue"] != true {
		t.Fatalf("unexpected params: %#v", params)
	}
}

func TestParseArgs_CDPRejectsNonObjectParams(t *testing.T) {
	_, err := ParseArgs([]string{"cdp", "Runtime.evaluate", `"bad"`})
	if err == nil {
		t.Fatal("expected error for non-object CDP params")
	}
}
func TestParseGlobalFlagsCACert(t *testing.T) {
	flags, rest := ParseGlobalFlags([]string{"--ca-cert", "/tmp/proxy-ca.pem", "launch", "https://example.com"})
	if flags.CACert != "/tmp/proxy-ca.pem" || flags.ClearCACert {
		t.Fatalf("unexpected CA flags: %#v", flags)
	}
	if len(rest) != 2 || rest[0] != "launch" {
		t.Fatalf("unexpected remaining args: %#v", rest)
	}
}

func TestParseGlobalFlagsNoCACertClearsEarlierValue(t *testing.T) {
	flags, _ := ParseGlobalFlags([]string{"--ca-cert", "/tmp/proxy-ca.pem", "--no-ca-cert", "launch"})
	if flags.CACert != "" || !flags.ClearCACert {
		t.Fatalf("unexpected CA flags: %#v", flags)
	}
}

func TestParseArgs_SetDeviceUsesNameField(t *testing.T) {
	m, err := ParseArgs([]string{"set", "device", "iPhone 14"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "device")
	assertEq(t, m, "name", "iPhone 14")
	assertNoKey(t, m, "device")
}

func TestParseArgs_SetOfflineUsesEnabledField(t *testing.T) {
	m, err := ParseArgs([]string{"set", "offline", "on"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "offline")
	assertEq(t, m, "enabled", true)
	assertNoKey(t, m, "offline")
}

func TestParseArgs_DialogAcceptWithPrompt(t *testing.T) {
	m, err := ParseArgs([]string{"dialog", "accept", "hello"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "dialog")
	assertEq(t, m, "accept", true)
	assertEq(t, m, "promptText", "hello")
	assertNoKey(t, m, "response")
}

func TestParseArgs_DialogDismiss(t *testing.T) {
	m, err := ParseArgs([]string{"dialog", "dismiss"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "dialog")
	assertEq(t, m, "accept", false)
}

func TestParseArgs_NetworkRouteAbort(t *testing.T) {
	m, err := ParseArgs([]string{"network", "route", "https://example.com", "--abort"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "route")
	assertEq(t, m, "url", "https://example.com")
	assertEq(t, m, "handler", "abort")
	assertNoKey(t, m, "abort")
}

func TestParseArgs_NetworkRouteFulfill(t *testing.T) {
	m, err := ParseArgs([]string{"network", "route", "https://example.com", "--body", "{}"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "route")
	assertEq(t, m, "url", "https://example.com")
	assertEq(t, m, "handler", "fulfill")
	assertEq(t, m, "body", "{}")
	assertNoKey(t, m, "response")
}

func TestParseArgs_NetworkUnrouteOptionalURL(t *testing.T) {
	m, err := ParseArgs([]string{"network", "unroute", "https://example.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "unroute")
	assertEq(t, m, "url", "https://example.com")
}

func TestParseArgs_FindLabelFill(t *testing.T) {
	m, err := ParseArgs([]string{"find", "label", "Email", "fill", "user@test.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "getbylabel")
	assertEq(t, m, "text", "Email")
	assertEq(t, m, "subaction", "fill")
	assertEq(t, m, "value", "user@test.com")
}

func TestParseArgs_MouseWheelIncludesDeltaX(t *testing.T) {
	m, err := ParseArgs([]string{"mouse", "wheel", "100"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "wheel")
	assertEq(t, m, "deltaX", 0)
	assertEq(t, m, "deltaY", 100)
}

func TestParseArgs_Schema(t *testing.T) {
	m, err := ParseArgs([]string{"schema"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "schema")
	assertEq(t, m, "all", true)
}

func TestParseArgs_SchemaCommand(t *testing.T) {
	m, err := ParseArgs([]string{"schema", "navigate"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "schema")
	assertEq(t, m, "command", "navigate")
}

func TestParseArgs_DaemonStart(t *testing.T) {
	m, err := ParseArgs([]string{"daemon", "start"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "daemon_start")
}

func TestParseArgs_DaemonStatus(t *testing.T) {
	m, err := ParseArgs([]string{"daemon", "status"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "daemon_status")
}

func TestParseArgs_UnknownCommand(t *testing.T) {
	_, err := ParseArgs([]string{"bogus"})
	if err == nil {
		t.Fatal("expected error for unknown command")
	}
}

// ─── ParseRawJSON tests ────────────────────────────────────────────────────

func TestParseRawJSON_Valid(t *testing.T) {
	m, err := ParseRawJSON(`{"action":"navigate","url":"https://example.com"}`)
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "navigate")
	assertEq(t, m, "url", "https://example.com")
}

func TestParseRawJSON_Invalid(t *testing.T) {
	_, err := ParseRawJSON(`{not json}`)
	if err == nil {
		t.Fatal("expected error for invalid JSON")
	}
}

// ─── ParseGlobalFlags tests ────────────────────────────────────────────────

func TestParseGlobalFlags_Defaults(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"open", "https://example.com"})
	if gf.Session != "default" {
		t.Errorf("Session = %q, want %q", gf.Session, "default")
	}
	if gf.JSONOutput {
		t.Error("JSONOutput should be false by default")
	}
	if gf.DryRun {
		t.Error("DryRun should be false by default")
	}
	if len(rest) != 2 || rest[0] != "open" || rest[1] != "https://example.com" {
		t.Errorf("remaining args = %v, want [open https://example.com]", rest)
	}
}

func TestParseGlobalFlags_Session(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"--session", "mysess", "snapshot"})
	if gf.Session != "mysess" {
		t.Errorf("Session = %q, want %q", gf.Session, "mysess")
	}
	if len(rest) != 1 || rest[0] != "snapshot" {
		t.Errorf("remaining args = %v, want [snapshot]", rest)
	}
}

func TestParseGlobalFlags_JSON(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"--json", "close"})
	if !gf.JSONOutput {
		t.Error("JSONOutput should be true")
	}
	if len(rest) != 1 || rest[0] != "close" {
		t.Errorf("remaining args = %v, want [close]", rest)
	}
}

func TestParseGlobalFlags_OutputAndInputFlags(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"--output", "json", "--input", "json", "open", "https://example.com"})
	if !gf.JSONOutput {
		t.Error("JSONOutput should be true when --output json is provided")
	}
	if gf.InputMode != "json" {
		t.Errorf("InputMode = %q, want json", gf.InputMode)
	}
	if len(rest) != 2 || rest[0] != "open" || rest[1] != "https://example.com" {
		t.Errorf("remaining args = %v, want [open https://example.com]", rest)
	}
}

func TestParseGlobalFlags_InputFile(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"--input-file", "payload.json"})
	if gf.InputFile != "payload.json" {
		t.Errorf("InputFile = %q, want payload.json", gf.InputFile)
	}
	if len(rest) != 0 {
		t.Errorf("remaining args = %v, want []", rest)
	}
}

func TestParseGlobalFlags_DryRun(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{"--dry-run", "click", "@e1"})
	if !gf.DryRun {
		t.Error("DryRun should be true")
	}
	if len(rest) != 2 || rest[0] != "click" {
		t.Errorf("remaining args = %v, want [click @e1]", rest)
	}
}

func TestParseGlobalFlags_AllFlags(t *testing.T) {
	gf, rest := ParseGlobalFlags([]string{
		"--session", "s1",
		"--json",
		"--timeout", "5000",
		"--headed",
		"--dry-run",
		"--fields", "action,url",
		"open", "https://example.com",
	})
	if gf.Session != "s1" {
		t.Errorf("Session = %q, want %q", gf.Session, "s1")
	}
	if !gf.JSONOutput {
		t.Error("JSONOutput should be true")
	}
	if gf.Timeout != 5000 {
		t.Errorf("Timeout = %d, want 5000", gf.Timeout)
	}
	if !gf.Headed {
		t.Error("Headed should be true")
	}
	if !gf.DryRun {
		t.Error("DryRun should be true")
	}
	if gf.Fields != "action,url" {
		t.Errorf("Fields = %q, want %q", gf.Fields, "action,url")
	}
	if len(rest) != 2 || rest[0] != "open" {
		t.Errorf("remaining args = %v, want [open https://example.com]", rest)
	}
}

func TestParseRecordCommands(t *testing.T) {
	m, err := ParseArgs([]string{"record", "start", "demo.webm"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "recording_start")
	assertEq(t, m, "path", "demo.webm")
	if _, ok := m["fps"]; ok {
		t.Errorf("fps should default in the daemon, got %v", m["fps"])
	}

	m, err = ParseArgs([]string{"record", "start", "demo.webm", "--fps", "60"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "fps", 60)

	m, err = ParseArgs([]string{"record", "restart", "next.mp4", "--fps=15"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "recording_restart")
	assertEq(t, m, "path", "next.mp4")
	assertEq(t, m, "fps", 15)

	m, err = ParseArgs([]string{"record", "stop"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, m, "action", "recording_stop")

	for _, args := range [][]string{
		{"record"},
		{"record", "start"},
		{"record", "start", "demo.webm", "--fps"},
		{"record", "start", "demo.webm", "--fps", "fast"},
		{"record", "start", "a.webm", "https://example.test", "extra"},
		{"record", "start", "demo.webm", "--container", "webm"},
		{"record", "stop", "--fps", "30"},
		{"record", "unknown"},
	} {
		if _, err := ParseArgs(args); err == nil {
			t.Errorf("ParseArgs(%v) expected an error", args)
		}
	}
}

func TestRecordingRejectsInvalidCLIArguments(t *testing.T) {
	for _, args := range [][]string{
		{"record", "start", "take.webm", "--fps", "0"},
		{"record", "start", "take.webm", "--fps=-1"},
		{"record", "restart", "take.webm", "--fps", "61"},
		{"record", "stop", "extra"},
	} {
		if _, err := ParseArgs(args); err == nil {
			t.Fatalf("accepted invalid request: %v", args)
		}
	}
}

func TestLaunchDoesNotSilentlyDropFeatureFlags(t *testing.T) {
	if _, err := ParseArgs([]string{"launch", "--unknown-flag"}); err == nil {
		t.Fatal("unknown flag silently discarded")
	}
	command, err := ParseArgs([]string{"launch", "--arg=--enable-features=WebMCPTesting", "--webmcp"})
	if err != nil {
		t.Fatal(err)
	}
	if command["webmcp"] != true {
		t.Fatal("WebMCP not enabled")
	}
	args, ok := command["args"].([]string)
	if !ok || len(args) != 1 || args[0] != "--enable-features=WebMCPTesting" {
		t.Fatalf("feature flag lost: %#v", command)
	}
}

func TestWebMCPRejectsInvalidArguments(t *testing.T) {
	for _, args := range [][]string{{"webmcp", "call"}, {"webmcp", "call", "tool", "[]"}, {"webmcp", "list", "one", "extra"}} {
		if _, err := ParseArgs(args); err == nil {
			t.Fatalf("accepted invalid WebMCP request: %v", args)
		}
	}
}

func TestSnapshotAndConditionalScreenshotOptions(t *testing.T) {
	snapshot, err := ParseArgs([]string{"snapshot", "--delta", "--full", "--selector", "#main"})
	if err != nil || snapshot["delta"] != true || snapshot["full"] != true || snapshot["selector"] != "#main" {
		t.Fatalf("unexpected snapshot: %#v %v", snapshot, err)
	}
	shot, err := ParseArgs([]string{"screenshot", "out.png", "--if-changed", "--threshold", "0.01", "-s", "main"})
	if err != nil || shot["ifChanged"] != true || shot["threshold"] != 0.01 || shot["selector"] != "main" {
		t.Fatalf("unexpected screenshot: %#v %v", shot, err)
	}
	for _, args := range [][]string{
		{"snapshot", "--unknown"}, {"snapshot", "-s"}, {"snapshot", "-d", "-1"},
		{"screenshot", "--threshold", "0.1"}, {"screenshot", "--if-changed", "--threshold", "NaN"},
		{"screenshot", "--if-changed", "--threshold", "1.1"}, {"screenshot", "a.png", "b.png", "c.png"}, {"screenshot", "--unknown"},
	} {
		if _, err := ParseArgs(args); err == nil {
			t.Fatalf("expected validation error for %v", args)
		}
	}
}

func TestClickButtonAndModifiers(t *testing.T) {
	for _, action := range []string{"click", "dblclick"} {
		command, err := ParseArgs([]string{action, "@e1", "--button", "middle", "--modifiers", "ctrl,Shift"})
		if err != nil {
			t.Fatal(err)
		}
		assertEq(t, command, "action", action)
		assertEq(t, command, "button", "middle")
		assertEq(t, command, "modifiers", []string{"Control", "Shift"})
	}
	for _, args := range [][]string{
		{"click", "@e1", "--button"},
		{"click", "@e1", "--button", "back"},
		{"dblclick", "@e1", "--modifiers", "shift,unknown"},
		{"dblclick", "@e1", "--unknown"},
	} {
		if _, err := ParseArgs(args); err == nil {
			t.Errorf("expected invalid click arguments to fail: %v", args)
		}
	}
}

func TestParseScopedCookies(t *testing.T) {
	command, err := ParseArgs([]string{
		"cookies", "set", "fixture", "value", "--url", "https://example.com",
		"--http-only", "--secure", "--same-site", "Strict", "--expires", "1839000000",
	})
	if err != nil {
		t.Fatal(err)
	}
	cookies := command["cookies"].([]map[string]interface{})
	assertEq(t, cookies[0], "url", "https://example.com")
	assertEq(t, cookies[0], "httpOnly", true)
	assertEq(t, cookies[0], "secure", true)
	assertEq(t, cookies[0], "sameSite", "Strict")
	assertEq(t, cookies[0], "expires", 1839000000)
	if _, err := ParseArgs([]string{"cookies", "set", "fixture", "value", "--same-site", "invalid"}); err == nil {
		t.Fatal("expected an invalid SameSite value to fail")
	}
}

func TestChromiumParityCommands(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want map[string]interface{}
	}{
		{[]string{"find", "role", "button", "--name", "First", "--exact"}, map[string]interface{}{"subaction": "click", "name": "First", "exact": true}},
		{[]string{"find", "placeholder", "Search", "fill", "--", "--exact"}, map[string]interface{}{"action": "getbyplaceholder", "value": "--exact"}},
		{[]string{"find", "nth", "-1", ".item", "text"}, map[string]interface{}{"action": "nth", "index": -1, "selector": ".item"}},
		{[]string{"network", "har", "start", "--content", "none"}, map[string]interface{}{"action": "har_start", "content": "none"}},
		{[]string{"state", "save", "--name", "checkout"}, map[string]interface{}{"action": "state_save", "sessionName": "checkout"}},
		{[]string{"state", "clean", "--older-than", "14"}, map[string]interface{}{"action": "state_clean", "days": 14}},
		{[]string{"tab", "list"}, map[string]interface{}{"action": "tab_list"}},
		{[]string{"tab", "close", "1"}, map[string]interface{}{"action": "tab_close", "index": 1}},
		{[]string{"select", "#pick", "--by=label", "One", "Two"}, map[string]interface{}{"action": "select", "by": "label"}},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			got, err := ParseArgs(tc.args)
			if err != nil {
				t.Fatal(err)
			}
			for key, want := range tc.want {
				assertEq(t, got, key, want)
			}
		})
	}
}

func TestLiteralArgumentsSkipGlobalFlags(t *testing.T) {
	flags, args := ParseGlobalFlags([]string{"--output", "json", "find", "placeholder", "Search", "fill", "--", "--session", "literal"})
	if !flags.JSONOutput || flags.Session != "default" {
		t.Fatalf("incorrect global flags: %+v", flags)
	}
	command, err := ParseArgs(args)
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, command, "value", "--session literal")
}

func TestCaptureParityParser(t *testing.T) {
	for _, test := range []struct {
		args []string
		key  string
		want interface{}
	}{
		{[]string{"snapshot", "-i", "-C"}, "cursor", true},
		{[]string{"screenshot", "#target", "shot.png", "--annotate"}, "selector", "#target"},
		{[]string{"screenshot", "shot.png", "-f"}, "fullPage", true},
		{[]string{"diff", "snapshot", "-i", "--urls"}, "urls", true},
		{[]string{"diff", "url", "http://example.test/", "http://example.test/other", "--screenshot", "--full"}, "fullPage", true},
		{[]string{"diff", "screenshot", "-b", "before.png", "--output", "after.png"}, "action", "diff_screenshot"},
	} {
		t.Run(strings.Join(test.args, " "), func(t *testing.T) {
			_, args := ParseGlobalFlags(test.args)
			command, err := ParseArgs(args)
			if err != nil {
				t.Fatal(err)
			}
			assertEq(t, command, test.key, test.want)
		})
	}
	if _, err := ParseArgs([]string{"diff", "url", "a", "b", "--full"}); err == nil {
		t.Fatal("invalid diff URL flags accepted")
	}
}

func TestBrowserSettingsParityParser(t *testing.T) {
	for _, tc := range []struct {
		args []string
		key  string
		want interface{}
	}{
		{[]string{"tab", "keep", "frozen", "t2"}, "tabId", "t2"},
		{[]string{"window", "new"}, "action", "window_new"},
		{[]string{"clipboard", "write", "one", "two"}, "text", "one two"},
		{[]string{"set", "permissions", "clipboard-read"}, "action", "permissions"},
		{[]string{"set", "viewport", "800", "600", "1.5"}, "deviceScaleFactor", 1.5},
		{[]string{"set", "media", "dark", "reduced-motion"}, "reducedMotion", "reduce"},
		{[]string{"set", "offline"}, "enabled", true},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			command, err := ParseArgs(tc.args)
			if err != nil {
				t.Fatal(err)
			}
			assertEq(t, command, tc.key, tc.want)
		})
	}
}

func TestRestoreAndAuthParser(t *testing.T) {
	for _, args := range [][]string{
		{"--session", "fixture", "--restore", "open", "http://localhost:8080"},
		{"--restore", "fixture", "open", "http://localhost:8080"},
	} {
		flags, rest := ParseGlobalFlags(args)
		if !flags.Restore {
			t.Fatal("missing restore setting")
		}
		command, err := ParseArgs(rest)
		if err != nil {
			t.Fatal(err)
		}
		if err := applyGlobalCommandFlags(command, flags); err != nil {
			t.Fatal(err)
		}
		if restore := command["restore"].(map[string]string); restore["name"] != "fixture" {
			t.Fatalf("wrong restore setting: %v", restore)
		}
	}
	auth, err := ParseArgs([]string{"auth", "save", "fixture", "--url", "https://example.com", "--username", "example", "--password-stdin"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, auth, "_passwordStdin", true)
	cookies, err := ParseArgs([]string{"cookies", "set", "--curl", "cookies.txt", "--domain", "example.com"})
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, cookies, "action", "cookies_import")
}

func TestNetworkAndDebuggingArguments(t *testing.T) {
	tests := []struct {
		args []string
		want map[string]interface{}
	}{
		{[]string{"network", "route", "**/api/*", "--body", "{}", "--allow-origin", "https://app.invalid", "--resource-type", "xhr,fetch"},
			map[string]interface{}{"action": "route", "handler": "fulfill", "allowOrigin": "https://app.invalid"}},
		{[]string{"network", "requests", "--clear"}, map[string]interface{}{"action": "requests", "clear": true}},
		{[]string{"network", "response-body", "/api"}, map[string]interface{}{"action": "responsebody", "url": "/api"}},
		{[]string{"open", "--enable", "react-devtools", "https://app.invalid"}, map[string]interface{}{"action": "navigate", "url": "https://app.invalid"}},
		{[]string{"react", "inspect", "2"}, map[string]interface{}{"action": "react_inspect", "fiberId": int64(2)}},
		{[]string{"react", "suspense", "--only-dynamic"}, map[string]interface{}{"action": "react_suspense", "onlyDynamic": true}},
		{[]string{"web-vitals", "https://app.invalid"}, map[string]interface{}{"action": "vitals", "url": "https://app.invalid"}},
		{[]string{"a11y", "--tags", "wcag2a", "-s", "main"}, map[string]interface{}{"action": "a11y", "tags": "wcag2a", "selector": "main"}},
	}
	for _, test := range tests {
		t.Run(strings.Join(test.args, " "), func(t *testing.T) {
			got, err := ParseArgs(test.args)
			if err != nil {
				t.Fatal(err)
			}
			for key, value := range test.want {
				assertEq(t, got, key, value)
			}
		})
	}
	for _, args := range [][]string{
		{"network", "route", "**/api/*", "--allow-origin", "https://app.invalid"},
		{"open", "--enable"}, {"react", "inspect", "-1"}, {"a11y", "--selector"},
	} {
		if _, err := ParseArgs(args); err == nil {
			t.Errorf("expected validation error for %q", args)
		}
	}
}

func TestChromiumContractCommands(t *testing.T) {
	cases := []struct {
		args []string
		key  string
		want interface{}
	}{
		{[]string{"open", "example.test"}, "url", "https://example.test"},
		{[]string{"eval", "-b", "MSArIDI="}, "expression", "1 + 2"},
		{[]string{"eval", "--stdin"}, "_scriptStdin", true},
		{[]string{"mouse", "wheel", "2", "-3"}, "deltaX", -3},
		{[]string{"session"}, "action", "session_info"},
		{[]string{"webmcp", "invoke", "example", "--detach"}, "detach", true},
		{[]string{"removeinitscript", "init-1"}, "identifier", "init-1"},
		{[]string{"stream", "enable", "--port", "0"}, "port", 0},
		{[]string{"batch", "--omit-command", `eval '1 + 2'`, `["get","title"]`}, "omitCommand", true},
		{[]string{"flow", "run", "example", "--allow-write", "s2r1"}, "allowWrite", "s2r1"},
	}
	for _, item := range cases {
		t.Run(strings.Join(item.args, " "), func(t *testing.T) {
			command, err := ParseArgs(item.args)
			if err != nil {
				t.Fatal(err)
			}
			assertEq(t, command, item.key, item.want)
		})
	}
}

func TestFlowRunFiltersKeepCommandScope(t *testing.T) {
	flags, rest := ParseGlobalFlags([]string{"--json", "flow", "run", "review", "--fields", "name", "--where", "name=fix", "--limit", "1"})
	if !flags.JSONOutput || flags.Fields != "" || flags.Limit != 0 {
		t.Fatalf("unexpected global flags: %+v", flags)
	}
	command, err := ParseArgs(rest)
	if err != nil {
		t.Fatal(err)
	}
	assertEq(t, command, "fields", "name")
	assertEq(t, command, "limit", uint64(1))
	assertEq(t, command, "where", map[string]string{"name": "fix"})
}

func TestInspectCommand(t *testing.T) {
	command, err := ParseArgs([]string{"inspect"})
	if err != nil || command["action"] != "inspect" {
		t.Fatalf("inspect command = %v, %v", command, err)
	}
	command, err = ParseArgs([]string{"inspect", "--no-open"})
	if err != nil || command["noOpen"] != true {
		t.Fatalf("inspect --no-open command = %v, %v", command, err)
	}
	if _, err := ParseArgs([]string{"inspect", "--port", "3000"}); err == nil {
		t.Fatal("inspect accepted a fixed port")
	}
}

func TestApplyBackendEnvironment(t *testing.T) {
	t.Setenv("CLOAK_AGENT_BACKEND", "aliasmode")
	t.Setenv("CLOAK_AGENT_ALIASMODE_PATH", "/opt/aliasmode/Chromium")
	t.Setenv("CLOAK_AGENT_APOSTATE_PATH", "/opt/apostate/Chromium")
	t.Setenv("CLOAK_AGENT_EXECUTABLE_PATH", "/opt/cloak/Chromium")

	m := map[string]interface{}{"action": "navigate", "url": "https://example.com"}
	applyBackendEnvironment(m)
	assertEq(t, m, "backend", "aliasmode")
	assertEq(t, m, "executablePath", "/opt/aliasmode/Chromium")

	explicit := map[string]interface{}{"action": "launch", "backend": "apostate", "executablePath": "/opt/apostate/node"}
	applyBackendEnvironment(explicit)
	assertEq(t, explicit, "backend", "apostate")
	assertEq(t, explicit, "executablePath", "/opt/apostate/node")

	profileCreate := map[string]interface{}{"action": "profile_create", "name": "shop"}
	applyBackendEnvironment(profileCreate)
	assertEq(t, profileCreate, "backend", "aliasmode")
	assertEq(t, profileCreate, "aliasmodePath", "/opt/aliasmode/Chromium")
	assertNoKey(t, profileCreate, "executablePath")

	// When backend is empty or auto, keep per-engine path overrides separate so
	// CLOAK_AGENT_EXECUTABLE_PATH never overrides AliasMode or Apostate.
	t.Setenv("CLOAK_AGENT_BACKEND", "")
	autoNav := map[string]interface{}{"action": "navigate", "url": "https://example.com"}
	applyBackendEnvironment(autoNav)
	assertNoKey(t, autoNav, "executablePath")
	assertEq(t, autoNav, "aliasmodePath", "/opt/aliasmode/Chromium")
	assertEq(t, autoNav, "apostatePath", "/opt/apostate/Chromium")
	assertEq(t, autoNav, "cloakbrowserPath", "/opt/cloak/Chromium")

	ignored := map[string]interface{}{"action": "snapshot"}
	applyBackendEnvironment(ignored)
	if _, ok := ignored["backend"]; ok {
		t.Fatal("snapshot must not gain a backend")
	}
}

func TestProfileConcurrency(t *testing.T) {
	for _, verb := range []string{"open", "launch"} {
		for value, want := range map[string]int64{"0": 0, "125": 125, "1.5s": 1500, "1m5s": 65000} {
			m, err := ParseArgs([]string{verb, "https://example.com", "--profile", "org", "--wait-lock", value})
			if err != nil {
				t.Fatal(err)
			}
			assertEq(t, m, "action", "launch")
			assertEq(t, m, "waitLockMs", want)
		}
		m, err := ParseArgs([]string{verb, "--readonly", "--profile", "org"})
		if err != nil {
			t.Fatal(err)
		}
		assertEq(t, m, "profileReadonly", true)
	}
	for _, args := range []string{"--readonly", "--readonly --profile ./dir", "--profile org --readonly --wait-lock 0", "--wait-lock 1s", "--profile org --wait-lock", "--profile org --wait-lock -2s", "--profile org --wait-lock 1us", "--profile org --wait-lock 2147483648"} {
		if _, err := ParseArgs(append([]string{"launch"}, strings.Fields(args)...)); err == nil {
			t.Errorf("accepted %s", args)
		}
	}
}
