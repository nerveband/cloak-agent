package cmd

import (
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"strconv"
	"strings"
)

// GlobalFlags holds CLI-wide flags extracted before the subcommand.
type GlobalFlags struct {
	Namespace          string
	ActionPolicy       string
	ConfirmActions     string
	ConfirmInteractive bool
	AllowedDomains     string
	ContentBoundaries  bool
	MaxOutput          *int
	FlagError          error
	Restore            bool
	RestoreKey         string
	RestoreOptions     map[string]string
	CaptureFlow        bool
	Relaunch           bool   // --relaunch
	Annotate           bool   // --annotate on screenshot
	Session            string // --session <name>, default "default"
	JSONOutput         bool   // --json / --output json
	HumanOutput        bool   // --output human
	Quiet              bool   // --quiet / -q
	InputMode          string // --input json
	InputFile          string // --input-file <path>
	Timeout            int    // --timeout <ms>
	Headed             bool   // --headed
	DryRun             bool   // --dry-run
	Fields             string // --fields <comma-separated list>
	Limit              int    // --limit <n>
	IDOnly             bool   // --id-only
	CountOnly          bool   // --count
	Yes                bool   // --yes / -y
	Tailgate           bool   // --tailgate
	TailgateRoute      string // --tailgate-route <name>
	Direct             bool   // --direct: explicitly select direct egress
	CACert             string // --ca-cert <path>
	ClearCACert        bool   // --no-ca-cert
}

// ParseGlobalFlags extracts global flags from args and returns the remaining
// positional arguments.
func ParseGlobalFlags(args []string) (GlobalFlags, []string) {
	gf := GlobalFlags{Session: "default"}
	var rest []string

	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--namespace", "--action-policy", "--confirm-actions", "--allowed-domains", "--max-output":
			flag := args[i]
			if i+1 == len(args) || strings.HasPrefix(args[i+1], "--") {
				gf.FlagError = fmt.Errorf("%s requires a value", flag)
				continue
			}
			i++
			switch flag {
			case "--namespace":
				gf.Namespace = args[i]
			case "--action-policy":
				gf.ActionPolicy = args[i]
			case "--confirm-actions":
				gf.ConfirmActions = args[i]
			case "--allowed-domains":
				gf.AllowedDomains = args[i]
				if strings.Trim(args[i], ", \t\r\n") == "" {
					gf.FlagError = fmt.Errorf("--allowed-domains must list at least one domain")
				}
			case "--max-output":
				if n, err := strconv.Atoi(args[i]); err == nil && n >= 0 {
					gf.MaxOutput = &n
				}
			}
		case "--content-boundaries":
			gf.ContentBoundaries = true
		case "--confirm-interactive":
			gf.ConfirmInteractive = true
		case "--":
			if len(rest) == 0 {
				return gf, append(rest, args[i+1:]...)
			}
			return gf, append(rest, args[i:]...)
		case "--session":
			if i+1 < len(args) {
				gf.Session = args[i+1]
				i++
			}
		case "--annotate":
			gf.Annotate = true
		case "--capture":
			if i+1 < len(args) && args[i+1] == "flow" {
				gf.CaptureFlow = true
				i++
			} else {
				rest = append(rest, args[i])
			}
		case "--relaunch":
			gf.Relaunch = true
		case "--restore":
			gf.Restore = true
			if len(rest) == 0 && i+2 < len(args) && !strings.HasPrefix(args[i+1], "-") && restoreCommand(args[i+2]) {
				gf.RestoreKey = args[i+1]
				i++
			}
		case "--restore-save", "--restore-check-url", "--restore-check-text", "--restore-check-fn":
			if i+1 < len(args) {
				if gf.RestoreOptions == nil {
					gf.RestoreOptions = make(map[string]string)
				}
				keys := map[string]string{"--restore-save": "save", "--restore-check-url": "checkURL",
					"--restore-check-text": "checkText", "--restore-check-fn": "checkFunction"}
				gf.RestoreOptions[keys[args[i]]] = args[i+1]
				i++
			}
		case "--json":
			gf.JSONOutput = true
		case "--output":
			if len(rest) >= 2 && rest[0] == "flow" && rest[1] == "save" && i+1 < len(args) && args[i+1] != "json" && args[i+1] != "human" {
				rest = append(rest, args[i], args[i+1])
				i++
				continue
			}
			if len(rest) >= 2 && rest[0] == "diff" && rest[1] == "screenshot" &&
				i+1 < len(args) && args[i+1] != "json" && args[i+1] != "human" {
				rest = append(rest, args[i], args[i+1])
				i++
				continue
			}
			if i+1 < len(args) {
				if args[i+1] == "json" {
					gf.JSONOutput = true
				}
				if args[i+1] == "human" {
					gf.HumanOutput = true
				}
				i++
			}
		case "--quiet", "-q":
			gf.Quiet = true
		case "--input":
			if i+1 < len(args) {
				gf.InputMode = args[i+1]
				i++
			}
		case "--input-file":
			if i+1 < len(args) {
				gf.InputFile = args[i+1]
				i++
			}
		case "--timeout":
			if i+1 < len(args) {
				if v, err := strconv.Atoi(args[i+1]); err == nil {
					gf.Timeout = v
				}
				i++
			}
		case "--headed":
			gf.Headed = true
		case "--dry-run":
			gf.DryRun = true
		case "--yes", "-y", "--force":
			gf.Yes = true
		case "--tailgate":
			gf.Tailgate = true
		case "--direct":
			gf.Direct = true
			gf.Tailgate = false
		case "--tailgate-route":
			if i+1 < len(args) {
				gf.Tailgate = true
				gf.TailgateRoute = args[i+1]
				i++
			}
		case "--ca-cert":
			if i+1 < len(args) {
				gf.CACert = args[i+1]
				gf.ClearCACert = false
				i++
			}
		case "--no-ca-cert":
			gf.CACert = ""
			gf.ClearCACert = true
		case "--fields", "--limit":
			if len(rest) >= 2 && rest[0] == "flow" && rest[1] == "run" {
				rest = append(rest, args[i])
				if i+1 < len(args) {
					i++
					rest = append(rest, args[i])
				}
				continue
			}
			if i+1 < len(args) {
				if args[i] == "--fields" {
					gf.Fields = args[i+1]
				} else if v, err := strconv.Atoi(args[i+1]); err == nil {
					gf.Limit = v
				}
				i++
			}
		case "--id-only":
			gf.IDOnly = true
		case "--count":
			gf.CountOnly = true
		default:
			if key, ok := strings.CutPrefix(args[i], "--restore="); ok {
				gf.Restore, gf.RestoreKey = true, key
			} else {
				rest = append(rest, args[i])
			}
		}
	}
	return gf, rest
}

// ParseArgs maps human-friendly CLI commands into JSON command objects (as a
// map). Returns an error for unknown or malformed commands.
func ParseArgs(args []string) (map[string]interface{}, error) {
	if len(args) >= 3 && args[0] == "--enable" {
		command, err := ParseArgs(args[2:])
		if err != nil {
			return nil, err
		}
		switch command["action"] {
		case "launch", "navigate":
			return command, addEnabledFeatures(command, args[1])
		default:
			return nil, fmt.Errorf("--enable requires open or launch")
		}
	}
	if len(args) == 0 {
		return nil, fmt.Errorf("no command provided")
	}

	cmd := args[0]
	rest := args[1:]

	switch cmd {

	// ── launch / navigation ─────────────────────────────────────────────
	case "launch":
		return parseLaunchArgs(rest)

	// ── navigation ──────────────────────────────────────────────────────
	case "open", "goto", "navigate":
		m := map[string]interface{}{"action": "launch"}
		for i := 0; i < len(rest); i++ {
			switch arg := rest[i]; arg {
			case "--wait", "--wait-until", "--enable":
				if i+1 == len(rest) || strings.HasPrefix(rest[i+1], "--") {
					return nil, fmt.Errorf("%s requires a value", arg)
				}
				i++
				if arg == "--enable" {
					if err := addEnabledFeatures(m, rest[i]); err != nil {
						return nil, err
					}
				} else {
					m["waitUntil"] = rest[i]
				}
			default:
				if strings.HasPrefix(arg, "--") {
					launch, err := parseLaunchArgs(rest)
					if err != nil {
						return nil, err
					}
					if url, ok := launch["url"].(string); ok {
						launch["url"] = navigationURL(url)
					}
					return launch, nil
				}
				if strings.HasPrefix(arg, "-") || m["url"] != nil {
					return nil, fmt.Errorf("unexpected navigation argument: %s", arg)
				}
				m["action"], m["url"] = "navigate", navigationURL(arg)
			}
		}
		return m, nil

	case "back":
		return map[string]interface{}{"action": "back"}, nil
	case "forward":
		return map[string]interface{}{"action": "forward"}, nil
	case "reload":
		return map[string]interface{}{"action": "reload"}, nil
	case "pushstate":
		if len(rest) < 1 {
			return nil, fmt.Errorf("pushstate requires a URL")
		}
		return map[string]interface{}{"action": "pushstate", "url": rest[0]}, nil
	case "close", "quit", "exit":
		if len(rest) == 1 && rest[0] == "--all" {
			return map[string]interface{}{"action": "close_all"}, nil
		}
		if len(rest) != 0 {
			return nil, fmt.Errorf("close accepts only --all")
		}
		return map[string]interface{}{"action": "close"}, nil
	case "doctor":
		return map[string]interface{}{"action": "doctor"}, nil

	// ── snapshot ────────────────────────────────────────────────────────
	case "snapshot":
		m := map[string]interface{}{"action": "snapshot"}
		for i := 0; i < len(rest); i++ {
			switch rest[i] {
			case "-i", "--interactive":
				m["interactive"] = true
			case "-c", "--compact":
				m["compact"] = true
			case "--text":
				m["textOnly"] = true
			case "--delta":
				m["delta"] = true
			case "--full":
				m["full"] = true
			case "-u", "--urls":
				m["urls"] = true
			case "-C", "--cursor":
				m["cursor"] = true
			case "-d", "--depth", "--max-depth":
				if i+1 >= len(rest) {
					return nil, fmt.Errorf("snapshot requires a depth")
				}
				i++
				n, err := strconv.Atoi(rest[i])
				if err != nil || n < 0 {
					return nil, fmt.Errorf("snapshot requires a nonnegative integer depth")
				}
				m["maxDepth"] = n
			case "-s", "--selector":
				if i+1 >= len(rest) || strings.HasPrefix(rest[i+1], "-") {
					return nil, fmt.Errorf("snapshot requires a selector")
				}
				i++
				m["selector"] = rest[i]
			default:
				return nil, fmt.Errorf("unknown snapshot argument: %s", rest[i])
			}
		}
		if m["textOnly"] == true && (m["delta"] == true || m["full"] == true) {
			return nil, fmt.Errorf("snapshot --text cannot be combined with --delta or --full")
		}
		return m, nil

	// ── interaction ─────────────────────────────────────────────────────
	case "click", "dblclick":
		if len(rest) < 1 {
			return nil, fmt.Errorf("%s requires a selector", cmd)
		}
		command := map[string]interface{}{"action": cmd, "selector": rest[0]}
		for i := 1; i < len(rest); i++ {
			flag := rest[i]
			if flag != "--button" && flag != "--modifiers" {
				return nil, fmt.Errorf("unknown %s argument: %s", cmd, flag)
			}
			if i+1 >= len(rest) {
				return nil, fmt.Errorf("%s requires a value", flag)
			}
			i++
			value := strings.ToLower(rest[i])
			if flag == "--button" {
				switch value {
				case "left", "middle", "right":
					command["button"] = value
				default:
					return nil, fmt.Errorf("invalid mouse button: %s", rest[i])
				}
				continue
			}
			var modifiers []string
			for _, modifier := range strings.Split(value, ",") {
				switch strings.TrimSpace(modifier) {
				case "alt":
					modifiers = append(modifiers, "Alt")
				case "control", "ctrl":
					modifiers = append(modifiers, "Control")
				case "meta", "cmd", "command", "super":
					modifiers = append(modifiers, "Meta")
				case "shift":
					modifiers = append(modifiers, "Shift")
				default:
					return nil, fmt.Errorf("invalid click modifier: %s", modifier)
				}
			}
			command["modifiers"] = modifiers
		}
		return command, nil

	case "fill":
		if len(rest) > 1 && rest[1] == "--" && len(rest) > 2 {
			rest = append([]string{rest[0]}, rest[2:]...)
		}
		if len(rest) < 2 {
			return nil, fmt.Errorf("fill requires a selector and a value")
		}
		return map[string]interface{}{"action": "fill", "selector": rest[0], "value": rest[1]}, nil

	case "type":
		if len(rest) > 1 && rest[1] == "--" && len(rest) > 2 {
			rest = append([]string{rest[0]}, rest[2:]...)
		}
		if len(rest) < 2 {
			return nil, fmt.Errorf("type requires a selector and text")
		}
		return map[string]interface{}{"action": "type", "selector": rest[0], "text": rest[1]}, nil

	case "press", "key":
		if len(rest) < 1 {
			return nil, fmt.Errorf("press requires a key")
		}
		return map[string]interface{}{"action": "press", "key": rest[0]}, nil
	case "keydown", "keyup":
		if len(rest) < 1 {
			return nil, fmt.Errorf("%s requires a key", cmd)
		}
		return map[string]interface{}{"action": cmd, "key": rest[0]}, nil
	case "keyboard":
		if len(rest) < 2 {
			return nil, fmt.Errorf("keyboard requires type|inserttext and text")
		}
		switch rest[0] {
		case "type":
			return map[string]interface{}{"action": "keyboard_type", "text": rest[1]}, nil
		case "inserttext":
			return map[string]interface{}{"action": "keyboard_inserttext", "text": rest[1]}, nil
		default:
			return nil, fmt.Errorf("keyboard requires type or inserttext")
		}

	case "hover":
		if len(rest) < 1 {
			return nil, fmt.Errorf("hover requires a selector")
		}
		return map[string]interface{}{"action": "hover", "selector": rest[0]}, nil

	case "focus":
		if len(rest) < 1 {
			return nil, fmt.Errorf("focus requires a selector")
		}
		return map[string]interface{}{"action": "focus", "selector": rest[0]}, nil

	case "check":
		if len(rest) < 1 {
			return nil, fmt.Errorf("check requires a selector")
		}
		return map[string]interface{}{"action": "check", "selector": rest[0]}, nil

	case "uncheck":
		if len(rest) < 1 {
			return nil, fmt.Errorf("uncheck requires a selector")
		}
		return map[string]interface{}{"action": "uncheck", "selector": rest[0]}, nil

	case "select":
		return parseSelectCommand(rest)

	case "tap":
		if len(rest) != 1 {
			return nil, fmt.Errorf("tap requires a selector")
		}
		return map[string]interface{}{"action": "tap", "selector": rest[0]}, nil

	case "upload":
		if len(rest) < 2 {
			return nil, fmt.Errorf("upload requires a selector and a file")
		}
		return map[string]interface{}{"action": "upload", "selector": rest[0], "files": []string{rest[1]}}, nil

	case "drag":
		if len(rest) < 2 {
			return nil, fmt.Errorf("drag requires a source and target")
		}
		return map[string]interface{}{"action": "drag", "source": rest[0], "target": rest[1]}, nil

	case "highlight":
		if len(rest) < 1 {
			return nil, fmt.Errorf("highlight requires a selector")
		}
		return map[string]interface{}{"action": "highlight", "selector": rest[0]}, nil

	// ── scroll ──────────────────────────────────────────────────────────
	case "scroll":
		if len(rest) < 2 {
			return nil, fmt.Errorf("scroll requires a direction and amount")
		}
		if x, err := strconv.Atoi(rest[0]); err == nil {
			y, err := strconv.Atoi(rest[1])
			if err != nil {
				return nil, fmt.Errorf("scroll y must be numeric: %s", rest[1])
			}
			return map[string]interface{}{"action": "scroll", "x": x, "y": y}, nil
		}
		amount, err := strconv.Atoi(rest[1])
		if err != nil {
			return nil, fmt.Errorf("scroll amount must be numeric: %s", rest[1])
		}
		x := 0
		y := 0
		switch rest[0] {
		case "down":
			y = amount
		case "up":
			y = -amount
		case "right":
			x = amount
		case "left":
			x = -amount
		default:
			return nil, fmt.Errorf("scroll direction must be one of up, down, left, right")
		}
		return map[string]interface{}{"action": "scroll", "x": x, "y": y}, nil

	case "scrollintoview":
		if len(rest) < 1 {
			return nil, fmt.Errorf("scrollintoview requires a selector")
		}
		return map[string]interface{}{"action": "scrollintoview", "selector": rest[0]}, nil

	// ── getters ─────────────────────────────────────────────────────────
	case "get":
		if len(rest) < 1 {
			return nil, fmt.Errorf("get requires a subcommand")
		}
		switch rest[0] {
		case "url":
			return map[string]interface{}{"action": "url"}, nil
		case "title":
			return map[string]interface{}{"action": "title"}, nil
		case "text":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get text requires a selector")
			}
			return map[string]interface{}{"action": "gettext", "selector": rest[1]}, nil
		case "html":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get html requires a selector")
			}
			return map[string]interface{}{"action": "innerhtml", "selector": rest[1]}, nil
		case "value":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get value requires a selector")
			}
			return map[string]interface{}{"action": "inputvalue", "selector": rest[1]}, nil
		case "attr":
			if len(rest) < 3 {
				return nil, fmt.Errorf("get attr requires a selector and attribute name")
			}
			return map[string]interface{}{"action": "getattribute", "selector": rest[1], "name": rest[2]}, nil
		case "count":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get count requires a selector")
			}
			return map[string]interface{}{"action": "count", "selector": rest[1]}, nil
		case "box":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get box requires a selector")
			}
			return map[string]interface{}{"action": "boundingbox", "selector": rest[1]}, nil
		case "styles":
			if len(rest) < 2 {
				return nil, fmt.Errorf("get styles requires a selector")
			}
			return map[string]interface{}{"action": "styles", "selector": rest[1]}, nil
		default:
			return nil, fmt.Errorf("unknown get subcommand: %s", rest[0])
		}

	// ── is queries ──────────────────────────────────────────────────────
	case "is":
		if len(rest) < 2 {
			return nil, fmt.Errorf("is requires a subcommand and selector")
		}
		switch rest[0] {
		case "visible":
			return map[string]interface{}{"action": "isvisible", "selector": rest[1]}, nil
		case "enabled":
			return map[string]interface{}{"action": "isenabled", "selector": rest[1]}, nil
		case "checked":
			return map[string]interface{}{"action": "ischecked", "selector": rest[1]}, nil
		default:
			return nil, fmt.Errorf("unknown is subcommand: %s", rest[0])
		}

	// ── screenshot / pdf ────────────────────────────────────────────────
	case "diff":
		return parseDiffCommand(rest)

	case "screenshot":
		m := map[string]interface{}{"action": "screenshot"}
		var positional []string
		for i := 0; i < len(rest); i++ {
			switch rest[i] {
			case "--full", "-f":
				m["fullPage"] = true
			case "--annotate":
				m["annotate"] = true
			case "--format", "--quality", "--screenshot-dir", "--screenshot-format", "--screenshot-quality":
				option := rest[i]
				i++
				if i == len(rest) {
					return nil, fmt.Errorf("screenshot %s requires a value", option)
				}
				switch option {
				case "--format", "--screenshot-format":
					if rest[i] != "png" && rest[i] != "jpeg" {
						return nil, fmt.Errorf("screenshot format must be png or jpeg")
					}
					m["type"] = rest[i]
				case "--quality", "--screenshot-quality":
					value, err := strconv.Atoi(rest[i])
					if err != nil || value < 0 || value > 100 {
						return nil, fmt.Errorf("screenshot quality must be an integer from 0 to 100")
					}
					m["quality"] = value
				case "--screenshot-dir":
					dir, err := absoluteArtifactPath(rest[i])
					if err != nil {
						return nil, err
					}
					m["screenshotDir"] = dir
				}
			case "--if-changed":
				m["ifChanged"] = true
			case "--threshold":
				if i+1 >= len(rest) {
					return nil, fmt.Errorf("screenshot requires a threshold")
				}
				i++
				n, err := strconv.ParseFloat(rest[i], 64)
				if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || n < 0 || n > 1 {
					return nil, fmt.Errorf("screenshot threshold requires a number from 0 to 1")
				}
				m["threshold"] = n
			case "-s", "--selector":
				if i+1 >= len(rest) || strings.HasPrefix(rest[i+1], "-") {
					return nil, fmt.Errorf("screenshot requires a selector")
				}
				i++
				m["selector"] = rest[i]
			default:
				if strings.HasPrefix(rest[i], "-") {
					return nil, fmt.Errorf("unknown screenshot argument: %s", rest[i])
				}
				positional = append(positional, rest[i])
			}
		}
		switch len(positional) {
		case 0:
		case 1:
			if m["selector"] != nil || screenshotLooksLikePath(positional[0]) {
				m["path"] = positional[0]
			} else {
				m["selector"] = positional[0]
			}
		case 2:
			if m["selector"] != nil {
				return nil, fmt.Errorf("screenshot accepts one selector and one path")
			}
			m["selector"], m["path"] = positional[0], positional[1]
		default:
			return nil, fmt.Errorf("screenshot accepts one selector and one path")
		}
		if _, ok := m["threshold"]; ok && m["ifChanged"] != true {
			return nil, fmt.Errorf("--threshold requires --if-changed")
		}
		return m, nil

	case "pdf":
		if len(rest) < 1 {
			return nil, fmt.Errorf("pdf requires a path")
		}
		return map[string]interface{}{"action": "pdf", "path": rest[0]}, nil

	// ── eval ────────────────────────────────────────────────────────────
	case "eval":
		return parseEval(rest)

	case "content", "setcontent", "clear", "selectall", "innertext", "setvalue", "dispatch",
		"bringtofront", "mainframe", "confirm", "deny", "addscript", "addstyle", "addinitscript", "removeinitscript",
		"evalhandle", "expose", "pause", "inspect", "timezone", "locale", "user_agent", "inserttext":
		return parseCompatCommand(cmd, rest)
	case "flow":
		return parseFlow(rest)
	case "batch":
		return parseBatch(rest)
	case "stream":
		return parseStream(rest)

	case "read":
		m := map[string]interface{}{"action": "read"}
		if len(rest) > 0 {
			m["url"] = rest[0]
		}
		return m, nil

	case "cdp":
		if len(rest) < 1 {
			return nil, fmt.Errorf("cdp requires a CDP method, for example Runtime.evaluate")
		}
		m := map[string]interface{}{"action": "cdp", "method": rest[0]}
		if len(rest) > 1 {
			var params interface{}
			if err := json.Unmarshal([]byte(rest[1]), &params); err != nil {
				return nil, fmt.Errorf("invalid JSON for CDP params: %w", err)
			}
			obj, ok := params.(map[string]interface{})
			if !ok {
				return nil, fmt.Errorf("CDP params must be a JSON object")
			}
			m["params"] = obj
		}
		return m, nil

	// ── wait ────────────────────────────────────────────────────────────
	case "download":
		if len(rest) != 2 {
			return nil, fmt.Errorf("download requires a selector and an output path")
		}
		path, err := filepath.Abs(rest[1])
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{"action": "download", "selector": rest[0], "path": path}, nil
	case "wait":
		if len(rest) < 1 {
			return nil, fmt.Errorf("wait requires an argument")
		}
		// Check for flag-based waits first.
		switch rest[0] {
		case "--download":
			if len(rest) > 2 || (len(rest) == 2 && strings.HasPrefix(rest[1], "--")) {
				return nil, fmt.Errorf("wait --download accepts one optional output path")
			}
			command := map[string]interface{}{"action": "waitfordownload"}
			if len(rest) == 2 {
				path, err := filepath.Abs(rest[1])
				if err != nil {
					return nil, err
				}
				command["path"] = path
			}
			return command, nil
		case "--text":
			if len(rest) < 2 {
				return nil, fmt.Errorf("wait --text requires a value")
			}
			return map[string]interface{}{"action": "wait", "selector": "text=" + rest[1]}, nil
		case "--url":
			if len(rest) < 2 {
				return nil, fmt.Errorf("wait --url requires a pattern")
			}
			return map[string]interface{}{"action": "waitforurl", "url": rest[1]}, nil
		case "--load":
			if len(rest) < 2 {
				return nil, fmt.Errorf("wait --load requires a state")
			}
			return map[string]interface{}{"action": "waitforloadstate", "state": rest[1]}, nil
		case "--fn":
			if len(rest) < 2 {
				return nil, fmt.Errorf("wait --fn requires an expression")
			}
			return map[string]interface{}{"action": "waitforfunction", "expression": rest[1]}, nil
		}
		// Numeric = timeout, otherwise selector.
		if ms, err := strconv.Atoi(rest[0]); err == nil {
			return map[string]interface{}{"action": "wait", "timeout": ms}, nil
		}
		m := map[string]interface{}{"action": "wait", "selector": rest[0]}
		for i := 1; i < len(rest); i++ {
			if rest[i] == "--state" && i+1 < len(rest) {
				m["state"] = rest[i+1]
				i++
			}
		}
		return m, nil

	// ── tabs ────────────────────────────────────────────────────────────
	case "tab":
		if len(rest) == 0 {
			return map[string]interface{}{"action": "tab_list"}, nil
		}
		switch rest[0] {
		case "new":
			m := map[string]interface{}{"action": "tab_new"}
			for i := 1; i < len(rest); i++ {
				switch rest[i] {
				case "--label":
					if i+1 == len(rest) {
						return nil, fmt.Errorf("tab new --label requires a name")
					}
					m["label"] = rest[i+1]
					i++
				case "--":
					if i+2 != len(rest) || m["url"] != nil {
						return nil, fmt.Errorf("tab new accepts one URL")
					}
					m["url"] = rest[i+1]
					i++
				default:
					if strings.HasPrefix(rest[i], "--") || m["url"] != nil {
						return nil, fmt.Errorf("tab new expects a URL or --label <name>")
					}
					m["url"] = rest[i]
				}
			}
			return m, nil
		case "keep":
			if len(rest) < 2 || len(rest) > 3 {
				return nil, fmt.Errorf("tab keep requires live, throttled, or frozen and an optional tab")
			}
			switch rest[1] {
			case "live", "throttled", "frozen":
			default:
				return nil, fmt.Errorf("invalid tab keep mode: %s", rest[1])
			}
			m := map[string]interface{}{"action": "tab_keep", "keep": rest[1]}
			if len(rest) == 3 {
				m["tabId"] = rest[2]
			}
			return m, nil
		case "list":
			return map[string]interface{}{"action": "tab_list"}, nil
		case "close":
			m := map[string]interface{}{"action": "tab_close"}
			if len(rest) > 1 {
				if index, err := strconv.Atoi(rest[1]); err == nil {
					m["index"] = index
				} else {
					m["target"] = rest[1]
				}
			}
			return m, nil
		default:
			if n, err := strconv.Atoi(rest[0]); err == nil {
				return map[string]interface{}{"action": "tab_switch", "index": n}, nil
			}
			return map[string]interface{}{"action": "tab_switch", "target": rest[0]}, nil
		}

	case "window":
		if len(rest) != 1 || rest[0] != "new" {
			return nil, fmt.Errorf("window requires the new subcommand")
		}
		return map[string]interface{}{"action": "window_new"}, nil

	case "clipboard":
		if len(rest) == 0 {
			return map[string]interface{}{"action": "clipboard", "operation": "read"}, nil
		}
		switch rest[0] {
		case "read", "copy", "paste":
			if len(rest) != 1 {
				return nil, fmt.Errorf("clipboard %s takes no arguments", rest[0])
			}
			return map[string]interface{}{"action": "clipboard", "operation": rest[0]}, nil
		case "write":
			value := rest[1:]
			if len(value) > 0 && value[0] == "--" {
				value = value[1:]
			}
			if len(value) == 0 {
				return nil, fmt.Errorf("clipboard write requires text")
			}
			return map[string]interface{}{"action": "clipboard", "operation": "write", "text": strings.Join(value, " ")}, nil
		default:
			return nil, fmt.Errorf("unknown clipboard operation: %s", rest[0])
		}

	case "frame":
		if len(rest) < 1 {
			return nil, fmt.Errorf("frame requires a selector or main")
		}
		return map[string]interface{}{"action": "frame", "selector": rest[0]}, nil

	// ── cookies ─────────────────────────────────────────────────────────
	case "cookies":
		if len(rest) == 0 {
			return map[string]interface{}{"action": "cookies_get"}, nil
		}
		switch rest[0] {
		case "get":
			command := map[string]interface{}{"action": "cookies_get"}
			if len(rest) > 1 {
				command["urls"] = rest[1:]
			}
			return command, nil
		case "set":
			for _, arg := range rest[1:] {
				if arg == "--curl" {
					return parseCookieImport(rest[1:])
				}
			}
			return parseCookieArgs(rest[1:])
		case "import":
			return parseCookieImport(append([]string{"--curl"}, rest[1:]...))
		case "clear":
			return map[string]interface{}{"action": "cookies_clear"}, nil
		default:
			return nil, fmt.Errorf("unknown cookies subcommand: %s", rest[0])
		}

	// ── storage ─────────────────────────────────────────────────────────
	case "storage":
		if len(rest) < 1 {
			return nil, fmt.Errorf("storage requires a type (local)")
		}
		stype := rest[0] // e.g. "local"
		if stype != "local" && stype != "session" {
			return nil, fmt.Errorf("storage type must be local or session")
		}
		sub := rest[1:]
		if len(sub) == 0 {
			return map[string]interface{}{"action": "storage_get", "type": stype}, nil
		}
		switch sub[0] {
		case "set":
			if len(sub) < 3 {
				return nil, fmt.Errorf("storage set requires a key and value")
			}
			return map[string]interface{}{"action": "storage_set", "type": stype, "key": sub[1], "value": sub[2]}, nil
		case "clear":
			return map[string]interface{}{"action": "storage_clear", "type": stype}, nil
		default:
			// storage local <key>
			return map[string]interface{}{"action": "storage_get", "type": stype, "key": sub[0]}, nil
		}

	// ── state ───────────────────────────────────────────────────────────
	case "state":
		return parseStateCommand(rest)
	case "auth", "credentials":
		return parseAuthCommand(cmd, rest)

	// ── set ─────────────────────────────────────────────────────────────
	case "set":
		if len(rest) < 1 {
			return nil, fmt.Errorf("set requires a subcommand")
		}
		switch rest[0] {
		case "viewport":
			if len(rest) < 3 {
				return nil, fmt.Errorf("set viewport requires width and height")
			}
			w, err := strconv.Atoi(rest[1])
			if err != nil {
				return nil, fmt.Errorf("viewport width must be numeric: %s", rest[1])
			}
			h, err := strconv.Atoi(rest[2])
			if err != nil {
				return nil, fmt.Errorf("viewport height must be numeric: %s", rest[2])
			}
			m := map[string]interface{}{"action": "viewport", "width": w, "height": h}
			if len(rest) == 4 {
				scale, err := strconv.ParseFloat(rest[3], 64)
				if err != nil || scale <= 0 || math.IsNaN(scale) || math.IsInf(scale, 0) {
					return nil, fmt.Errorf("viewport scale must be a finite positive number")
				}
				m["deviceScaleFactor"] = scale
			} else if len(rest) > 4 {
				return nil, fmt.Errorf("set viewport accepts width, height, and an optional scale")
			}
			return m, nil
		case "device":
			if len(rest) < 2 {
				return nil, fmt.Errorf("set device requires a name")
			}
			return map[string]interface{}{"action": "device", "name": rest[1]}, nil
		case "geo", "geolocation":
			if len(rest) < 3 {
				return nil, fmt.Errorf("set geo requires latitude and longitude")
			}
			lat, err := strconv.ParseFloat(rest[1], 64)
			if err != nil {
				return nil, fmt.Errorf("latitude must be numeric: %s", rest[1])
			}
			lon, err := strconv.ParseFloat(rest[2], 64)
			if err != nil {
				return nil, fmt.Errorf("longitude must be numeric: %s", rest[2])
			}
			return map[string]interface{}{"action": "geolocation", "latitude": lat, "longitude": lon}, nil
		case "offline":
			enabled := true
			if len(rest) > 1 {
				switch rest[1] {
				case "on", "true":
				case "off", "false":
					enabled = false
				default:
					return nil, fmt.Errorf("set offline requires on or off")
				}
			}
			return map[string]interface{}{"action": "offline", "enabled": enabled}, nil
		case "permissions":
			if len(rest) < 2 {
				return nil, fmt.Errorf("set permissions requires at least one permission")
			}
			return map[string]interface{}{"action": "permissions", "permissions": rest[1:]}, nil
		case "headers":
			if len(rest) < 2 {
				return nil, fmt.Errorf("set headers requires a JSON string")
			}
			var headers interface{}
			if err := json.Unmarshal([]byte(rest[1]), &headers); err != nil {
				return nil, fmt.Errorf("invalid JSON for headers: %w", err)
			}
			return map[string]interface{}{"action": "headers", "headers": headers}, nil
		case "credentials", "auth":
			if len(rest) < 3 {
				return nil, fmt.Errorf("set credentials requires username and password")
			}
			return map[string]interface{}{"action": "credentials", "username": rest[1], "password": rest[2]}, nil
		case "media":
			media := map[string]interface{}{"action": "emulatemedia", "colorScheme": "no-preference", "reducedMotion": "no-preference"}
			for _, mode := range rest[1:] {
				switch mode {
				case "dark", "light", "no-preference":
					media["colorScheme"] = mode
				case "reduce", "reduced-motion":
					media["reducedMotion"] = "reduce"
				case "print", "screen":
					media["media"] = mode
				default:
					return nil, fmt.Errorf("unknown media setting: %s", mode)
				}
			}
			return media, nil
		default:
			return nil, fmt.Errorf("unknown set subcommand: %s", rest[0])
		}

	// ── console / errors ────────────────────────────────────────────────
	case "console":
		m := map[string]interface{}{"action": "console"}
		for _, a := range rest {
			if a == "--clear" {
				m["clear"] = true
			}
		}
		return m, nil

	case "errors":
		m := map[string]interface{}{"action": "errors"}
		for _, a := range rest {
			if a == "--clear" {
				m["clear"] = true
			}
		}
		return m, nil

	case "react":
		return parseReactCommand(rest)
	case "web-vitals", "vitals":
		return parseAuditCommand("vitals", rest)
	case "a11y":
		return parseAuditCommand("a11y", rest)

	// ── network ─────────────────────────────────────────────────────────
	case "network":
		if len(rest) < 1 {
			return nil, fmt.Errorf("network requires a subcommand")
		}
		switch rest[0] {
		case "har":
			return parseHARCommand(rest[1:])
		case "route":
			return parseNetworkRoute(rest[1:])
		case "responsebody", "response-body":
			if len(rest) != 2 {
				return nil, fmt.Errorf("network responsebody requires a URL pattern")
			}
			return map[string]interface{}{"action": "responsebody", "url": rest[1]}, nil
		case "unroute":
			m := map[string]interface{}{"action": "unroute"}
			if len(rest) > 1 {
				m["url"] = rest[1]
			}
			return m, nil
		case "requests":
			m := map[string]interface{}{"action": "requests"}
			for i := 1; i < len(rest); i++ {
				if rest[i] == "--clear" {
					m["clear"] = true
					continue
				}
				if i+1 < len(rest) {
					switch rest[i] {
					case "--filter":
						m["filter"] = rest[i+1]
						i++
					case "--type":
						m["resourceTypes"] = strings.Split(rest[i+1], ",")
						i++
					case "--method":
						m["method"] = rest[i+1]
						i++
					case "--status":
						m["status"] = rest[i+1]
						i++
					}
				}
			}
			return m, nil
		case "request":
			if len(rest) < 2 {
				return nil, fmt.Errorf("network request requires a request id")
			}
			return map[string]interface{}{"action": "request_detail", "requestId": rest[1]}, nil
		default:
			return nil, fmt.Errorf("unknown network subcommand: %s", rest[0])
		}

	// ── dialog ──────────────────────────────────────────────────────────
	case "dialog":
		if len(rest) < 1 {
			return nil, fmt.Errorf("dialog requires accept or dismiss")
		}
		switch rest[0] {
		case "accept":
			m := map[string]interface{}{"action": "dialog", "accept": true}
			if len(rest) > 1 {
				m["promptText"] = rest[1]
			}
			return m, nil
		case "dismiss":
			return map[string]interface{}{"action": "dialog", "accept": false}, nil
		case "status":
			return map[string]interface{}{"action": "dialog_status"}, nil
		default:
			return nil, fmt.Errorf("dialog requires accept, dismiss, or status")
		}

	// ── trace ───────────────────────────────────────────────────────────
	case "trace":
		if len(rest) < 1 {
			return nil, fmt.Errorf("trace requires a subcommand")
		}
		switch rest[0] {
		case "start":
			return map[string]interface{}{"action": "trace_start"}, nil
		case "stop":
			if len(rest) < 2 {
				return nil, fmt.Errorf("trace stop requires a path")
			}
			return map[string]interface{}{"action": "trace_stop", "path": rest[1]}, nil
		default:
			return nil, fmt.Errorf("unknown trace subcommand: %s", rest[0])
		}

	// ── record ──────────────────────────────────────────────────────────
	case "webmcp":
		return parseWebMCPArgs(rest)
	case "record":
		return parseRecordArgs(rest)

	case "profiler":
		if len(rest) < 1 {
			return nil, fmt.Errorf("profiler requires start or stop")
		}
		switch rest[0] {
		case "start":
			return map[string]interface{}{"action": "profiler_start"}, nil
		case "stop":
			m := map[string]interface{}{"action": "profiler_stop"}
			if len(rest) > 1 {
				m["path"] = rest[1]
			}
			return m, nil
		default:
			return nil, fmt.Errorf("profiler requires start or stop")
		}

	// ── find ────────────────────────────────────────────────────────────
	case "find":
		return parseFindCommand(rest)

	// ── mouse ───────────────────────────────────────────────────────────
	case "mouse":
		if len(rest) < 1 {
			return nil, fmt.Errorf("mouse requires a subcommand")
		}
		switch rest[0] {
		case "move":
			if len(rest) < 3 {
				return nil, fmt.Errorf("mouse move requires x and y")
			}
			x, err := strconv.Atoi(rest[1])
			if err != nil {
				return nil, fmt.Errorf("mouse move x must be numeric: %s", rest[1])
			}
			y, err := strconv.Atoi(rest[2])
			if err != nil {
				return nil, fmt.Errorf("mouse move y must be numeric: %s", rest[2])
			}
			return map[string]interface{}{"action": "mousemove", "x": x, "y": y}, nil
		case "down":
			if len(rest) < 2 {
				return nil, fmt.Errorf("mouse down requires a button")
			}
			return map[string]interface{}{"action": "mousedown", "button": rest[1]}, nil
		case "up":
			if len(rest) < 2 {
				return nil, fmt.Errorf("mouse up requires a button")
			}
			return map[string]interface{}{"action": "mouseup", "button": rest[1]}, nil
		case "wheel":
			if len(rest) < 2 {
				return nil, fmt.Errorf("mouse wheel requires a delta")
			}
			delta, err := strconv.Atoi(rest[1])
			if err != nil {
				return nil, fmt.Errorf("mouse wheel delta must be numeric: %s", rest[1])
			}
			deltaX := 0
			if len(rest) > 2 {
				deltaX, err = strconv.Atoi(rest[2])
				if err != nil || len(rest) > 3 {
					return nil, fmt.Errorf("mouse wheel accepts a numeric vertical and optional horizontal delta")
				}
			}
			return map[string]interface{}{"action": "wheel", "deltaX": deltaX, "deltaY": delta}, nil
		default:
			return nil, fmt.Errorf("unknown mouse subcommand: %s", rest[0])
		}

	// ── schema ──────────────────────────────────────────────────────────
	case "schema":
		if len(rest) == 0 {
			return map[string]interface{}{"action": "schema", "all": true}, nil
		}
		if rest[0] == "--list" {
			return map[string]interface{}{"action": "schema", "all": true}, nil
		}
		return map[string]interface{}{"action": "schema", "command": rest[0]}, nil

	// ── cloak-agent exclusive ───────────────────────────────────────────
	case "stealth":
		if len(rest) < 1 {
			return nil, fmt.Errorf("stealth requires a subcommand")
		}
		switch rest[0] {
		case "status":
			return map[string]interface{}{"action": "stealth_status"}, nil
		case "binary", "license":
			m := map[string]interface{}{"action": "stealth_" + rest[0]}
			if len(rest) == 1 {
				return m, nil
			}
			option, field := "--executable-path", "executablePath"
			if rest[0] == "license" {
				option, field = "--license-file", "licenseFile"
			}
			if len(rest) != 3 || rest[1] != option || strings.HasPrefix(rest[2], "--") {
				return nil, fmt.Errorf("stealth %s accepts %s <path>", rest[0], option)
			}
			m[field] = rest[2]
			return m, nil
		default:
			return nil, fmt.Errorf("unknown stealth subcommand: %s", rest[0])
		}

	case "fingerprint":
		if len(rest) < 1 {
			return nil, fmt.Errorf("fingerprint requires a subcommand")
		}
		switch rest[0] {
		case "rotate":
			m := map[string]interface{}{"action": "fingerprint_rotate"}
			for i := 1; i < len(rest); i++ {
				if rest[i] == "--seed" && i+1 < len(rest) {
					if n, err := strconv.Atoi(rest[i+1]); err == nil {
						m["seed"] = n
					}
					i++
				}
			}
			return m, nil
		default:
			return nil, fmt.Errorf("unknown fingerprint subcommand: %s", rest[0])
		}

	case "profile":
		if len(rest) < 1 {
			return nil, fmt.Errorf("profile requires a subcommand")
		}
		switch rest[0] {
		case "create":
			if len(rest) < 2 {
				return nil, fmt.Errorf("profile create requires a name")
			}
			m := map[string]interface{}{"action": "profile_create", "name": rest[1]}
			if len(rest) > 2 {
				var backend string
				switch {
				case len(rest) == 3 && strings.HasPrefix(rest[2], "--backend="):
					backend = strings.TrimPrefix(rest[2], "--backend=")
				case len(rest) == 4 && rest[2] == "--backend":
					backend = rest[3]
				default:
					return nil, fmt.Errorf("profile create accepts only --backend <name> or --backend=<name> after the profile name")
				}
				switch backend {
				case "cloakbrowser", "aliasmode", "apostate", "auto":
					m["backend"] = backend
				default:
					return nil, fmt.Errorf("unknown backend %q: use cloakbrowser, aliasmode, apostate, or auto", backend)
				}
			}
			return m, nil
		case "list":
			return map[string]interface{}{"action": "profile_list"}, nil
		default:
			return nil, fmt.Errorf("unknown profile subcommand: %s", rest[0])
		}

	case "tailgate":
		if len(rest) < 1 {
			return nil, fmt.Errorf("tailgate requires setup, import, status, stop, or doctor")
		}
		switch rest[0] {
		case "status", "stop", "doctor":
			m := map[string]interface{}{"action": "tailgate_" + rest[0]}
			if len(rest) > 1 {
				m["route"] = rest[1]
			}
			return m, nil
		case "import":
			m := map[string]interface{}{"action": "tailgate_import"}
			for i := 1; i < len(rest); i++ {
				switch rest[i] {
				case "--route":
					if i+1 >= len(rest) {
						return nil, fmt.Errorf("tailgate import --route requires a name")
					}
					m["route"] = rest[i+1]
					i++
				default:
					if strings.HasPrefix(rest[i], "-") {
						return nil, fmt.Errorf("unknown tailgate import option: %s", rest[i])
					}
					if _, exists := m["route"]; exists {
						return nil, fmt.Errorf("tailgate import accepts one route name")
					}
					m["route"] = rest[i]
				}
			}
			return m, nil
		case "setup":
			if len(rest) < 2 {
				return nil, fmt.Errorf("tailgate setup requires a host")
			}
			m := map[string]interface{}{"action": "tailgate_setup", "host": rest[1]}
			for i := 2; i < len(rest); i++ {
				switch rest[i] {
				case "--route":
					if i+1 < len(rest) {
						m["route"] = rest[i+1]
						i++
					}
				case "--key", "--identity-file":
					if i+1 < len(rest) {
						m["identityFile"] = rest[i+1]
						i++
					}
				case "--known-hosts":
					if i+1 < len(rest) {
						m["knownHostsFile"] = rest[i+1]
						i++
					}
				case "--ssh-config":
					if i+1 < len(rest) {
						m["sshConfig"] = rest[i+1]
						i++
					}
				case "--user":
					if i+1 < len(rest) {
						m["user"] = rest[i+1]
						i++
					}
				case "--port":
					if i+1 < len(rest) {
						m["port"] = rest[i+1]
						i++
					}
				case "--agent", "--ssh-agent":
					m["useAgent"] = true
				default:
					return nil, fmt.Errorf("unknown tailgate setup option: %s", rest[i])
				}
			}
			return m, nil
		default:
			return nil, fmt.Errorf("unknown tailgate subcommand: %s", rest[0])
		}
	case "session":
		if len(rest) < 1 {
			return map[string]interface{}{"action": "session_info"}, nil
		}
		switch rest[0] {
		case "list":
			return map[string]interface{}{"action": "session_list"}, nil
		default:
			return nil, fmt.Errorf("unknown session subcommand: %s", rest[0])
		}

	case "daemon":
		if len(rest) < 1 {
			return nil, fmt.Errorf("daemon requires a subcommand")
		}
		switch rest[0] {
		case "start":
			return map[string]interface{}{"action": "daemon_start"}, nil
		case "stop":
			return map[string]interface{}{"action": "daemon_stop"}, nil
		case "restart":
			return map[string]interface{}{"action": "daemon_restart"}, nil
		case "status":
			return map[string]interface{}{"action": "daemon_status"}, nil
		case "log", "logs":
			return map[string]interface{}{"action": "daemon_logs"}, nil
		default:
			return nil, fmt.Errorf("unknown daemon subcommand: %s", rest[0])
		}

	default:
		return nil, fmt.Errorf("unknown command: %s", strings.Join(args, " "))
	}
}

func semanticLocatorNeedsValue(subaction string) bool {
	switch subaction {
	case "fill", "type", "select":
		return true
	default:
		return false
	}
}

// parseRecordArgs maps `record start|restart <path> [--fps N]` and
// `record stop` onto the daemon's recording actions. Path extension and fps
// range are validated by the daemon so the CLI and JSON surfaces agree.
func parseCookieArgs(args []string) (map[string]interface{}, error) {
	if len(args) < 2 || strings.HasPrefix(args[0], "--") {
		return nil, fmt.Errorf("cookies set requires a name and value")
	}
	cookie := map[string]interface{}{"name": args[0], "value": args[1]}
	for i := 2; i < len(args); i++ {
		flag := args[i]
		switch flag {
		case "--http-only", "--httpOnly":
			cookie["httpOnly"] = true
			continue
		case "--secure":
			cookie["secure"] = true
			continue
		case "--url", "--domain", "--path", "--same-site", "--sameSite", "--expires":
		default:
			return nil, fmt.Errorf("unknown cookies set argument: %s", flag)
		}
		if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") || args[i+1] == "" {
			return nil, fmt.Errorf("%s requires a value", flag)
		}
		i++
		value := args[i]
		switch flag {
		case "--same-site", "--sameSite":
			switch value {
			case "Strict", "Lax", "None":
				cookie["sameSite"] = value
			default:
				return nil, fmt.Errorf("--same-site requires Strict, Lax, or None")
			}
		case "--expires":
			expires, err := strconv.ParseInt(value, 10, 64)
			if err != nil {
				return nil, fmt.Errorf("--expires requires a Unix timestamp in seconds")
			}
			cookie["expires"] = expires
		default:
			cookie[strings.TrimPrefix(flag, "--")] = value
		}
	}
	return map[string]interface{}{"action": "cookies_set", "cookies": []map[string]interface{}{cookie}}, nil
}

func parseRecordArgs(rest []string) (map[string]interface{}, error) {
	if len(rest) < 1 {
		return nil, fmt.Errorf("record requires a subcommand")
	}
	sub := rest[0]
	if sub == "stop" {
		if len(rest) != 1 {
			return nil, fmt.Errorf("record stop does not accept arguments")
		}
		return map[string]interface{}{"action": "recording_stop"}, nil
	}
	if sub != "start" && sub != "restart" {
		return nil, fmt.Errorf("unknown record subcommand: %s", sub)
	}

	command := map[string]interface{}{"action": "recording_" + sub}
	positional := []string{}
	for i := 1; i < len(rest); i++ {
		arg := rest[i]
		name, inline, hasInline := strings.Cut(arg, "=")
		switch name {
		case "--":
			positional = append(positional, rest[i+1:]...)
			i = len(rest)
		case "--cursor":
			command["cursor"] = true
		case "--contact-sheet":
			command["contactSheet"] = true
		case "--fps", "--contact-sheet-threshold":
			value := inline
			if !hasInline {
				if i+1 == len(rest) {
					return nil, fmt.Errorf("%s requires a value", name)
				}
				i++
				value = rest[i]
			}
			if name == "--fps" {
				fps, err := strconv.Atoi(value)
				if err != nil || fps < 1 || fps > 60 {
					return nil, fmt.Errorf("--fps must be between 1 and 60")
				}
				command["fps"] = fps
			} else {
				threshold, err := strconv.ParseFloat(value, 64)
				if err != nil || math.IsNaN(threshold) || threshold < 0 || threshold > 1 {
					return nil, fmt.Errorf("--contact-sheet-threshold must be between 0 and 1")
				}
				command["contactSheet"], command["contactSheetThreshold"] = true, threshold
			}
		default:
			if strings.HasPrefix(arg, "--") {
				return nil, fmt.Errorf("unknown record option: %s", arg)
			}
			positional = append(positional, arg)
		}
	}
	if len(positional) < 1 || len(positional) > 2 {
		return nil, fmt.Errorf("record %s requires an output path and accepts one optional URL", sub)
	}
	if filepath.Ext(positional[0]) == "" {
		return nil, fmt.Errorf("recording path requires a filename extension")
	}
	command["path"] = positional[0]
	if len(positional) == 2 {
		command["url"] = navigationURL(positional[1])
	}
	return command, nil
}

// ParseRawJSON parses a raw JSON string into a map.
func ParseRawJSON(input string) (map[string]interface{}, error) {
	var m map[string]interface{}
	if err := json.Unmarshal([]byte(input), &m); err != nil {
		return nil, fmt.Errorf("invalid JSON: %w", err)
	}
	return m, nil
}

func restoreCommand(name string) bool {
	switch name {
	case "open", "goto", "navigate", "launch", "snapshot", "close", "auth", "state",
		"tab", "get", "click", "fill", "hover", "eval", "screenshot", "cookies":
		return true
	default:
		return false
	}
}
