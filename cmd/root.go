package cmd

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/nerveband/cloak-agent/cmd/update"
)

var Version = "0.12.0"

func Execute(args []string) error {
	if handled, err := dispatchInstalled(args); handled || err != nil {
		return err
	}
	if len(args) == 0 {
		printUsage()
		return nil
	}

	flags, remaining := ParseGlobalFlags(args)
	if err := loadSafetyFlags(&flags); err != nil {
		return NewCLIError("validation_error", err.Error(), "Run 'cloak-agent --help' for valid arguments.", false, ExitValidation)
	}
	if flags.Namespace != "" || os.Getenv("CLOAK_AGENT_NAMESPACE") != "" {
		defer setTemporaryEnv("CLOAK_AGENT_NAMESPACE", flags.Namespace)()
	}
	if flags.JSONOutput || (!flags.HumanOutput && WantsJSON(args)) {
		flags.JSONOutput = true
	}

	// Handle --version
	if args[0] == "--version" || args[0] == "-v" {
		fmt.Printf("cloak-agent v%s\n", Version)
		return nil
	}

	// Handle --help
	if args[0] == "--help" || args[0] == "-h" {
		printUsage()
		return nil
	}
	for _, arg := range args[1:] {
		if arg == "--help" || arg == "-h" {
			printUsage()
			return nil
		}
	}

	// Handle install subcommand
	if args[0] == "install" {
		return handleInstall(args[1:])
	}

	if len(remaining) > 0 && remaining[0] == "auto-update" {
		if len(remaining) != 2 {
			return fmt.Errorf("auto-update requires enable, disable, status or check")
		}
		if flags.DryRun && remaining[1] != "status" {
			return fmt.Errorf("auto-update requires an explicit command without --dry-run, use status to inspect")
		}
		result, err := update.Automatic(remaining[1], Version)
		if err != nil {
			return err
		}
		if flags.JSONOutput {
			return json.NewEncoder(os.Stdout).Encode(map[string]any{"ok": true, "data": result})
		}
		fmt.Println(result)
		return nil
	}

	// Handle upgrade subcommand
	if args[0] == "upgrade" {
		repair := len(args) == 2 && args[1] == "--repair"
		if len(args) > 1 && !repair {
			return fmt.Errorf("upgrade accepts only --repair")
		}
		_, err := update.Upgrade(Version, repair)
		return err
	}
	if args[0] == "rollback" {
		if len(args) != 1 {
			return fmt.Errorf("rollback does not accept arguments")
		}
		return update.Rollback(GetAppDir())
	}

	// Handle version subcommand
	if args[0] == "version" {
		fmt.Printf("cloak-agent v%s\n", Version)
		return nil
	}

	if len(remaining) == 0 && flags.InputFile == "" && flags.InputMode == "" {
		printUsage()
		return nil
	}

	var command map[string]interface{}
	var err error

	switch {
	case flags.InputFile != "":
		payload, readErr := os.ReadFile(flags.InputFile)
		if readErr != nil {
			return fmt.Errorf("failed to read input file: %w", readErr)
		}
		command, err = ParseRawJSON(string(payload))
		if err != nil {
			return fmt.Errorf("invalid JSON in %s: %w", flags.InputFile, err)
		}
	case flags.InputMode == "json":
		payload, readErr := ioReadAll(os.Stdin)
		if readErr != nil {
			return fmt.Errorf("failed to read JSON input from stdin: %w", readErr)
		}
		command, err = ParseRawJSON(strings.TrimSpace(string(payload)))
		if err != nil {
			return fmt.Errorf("invalid JSON from stdin: %w", err)
		}
	case len(remaining) > 0 && len(remaining[0]) > 0 && remaining[0][0] == '{':
		command, err = ParseRawJSON(remaining[0])
		if err != nil {
			return fmt.Errorf("invalid JSON: %w", err)
		}
	default:
		command, err = ParseArgs(remaining)
		if err != nil {
			return NewCLIError("validation_error", err.Error(), "Run 'cloak-agent --help' for valid arguments.", false, ExitValidation)
		}
	}

	// Handle special non-daemon commands
	if handled, specialErr := executeSpecialCommand(command, flags); handled {
		return specialErr
	}

	ensureCommandID(command)
	if err := applySafetyFlags(command, flags); err != nil {
		return err
	}
	if err := applyGlobalCommandFlags(command, flags); err != nil {
		return err
	}
	if command["action"] == "batch" {
		if err := readBatch(command); err != nil {
			return err
		}
	}
	if command["action"] == "screenshot" && len(remaining) > 0 && remaining[0] == "screenshot" && command["path"] == nil && command["screenshotDir"] == nil {
		directory := os.Getenv("CLOAK_AGENT_SCREENSHOT_DIR")
		if directory == "" {
			directory = filepath.Join(GetAppDir(), "tmp", "screenshots")
		}
		command["screenshotDir"] = directory
	}
	if useStdin, _ := command["_scriptStdin"].(bool); useStdin {
		delete(command, "_scriptStdin")
		const maxScriptBytes = 1024 * 1024
		source, err := io.ReadAll(io.LimitReader(os.Stdin, maxScriptBytes+1))
		if err != nil || len(source) > maxScriptBytes {
			return fmt.Errorf("could not read script from standard input")
		}
		command["expression"] = string(source)
	}
	if useStdin, _ := command["_passwordStdin"].(bool); useStdin {
		delete(command, "_passwordStdin")
		if flags.DryRun {
			command["password"] = ""
		} else {
			const maxPasswordBytes = 64 * 1024
			secret, err := io.ReadAll(io.LimitReader(os.Stdin, maxPasswordBytes+1))
			if err != nil || len(secret) > maxPasswordBytes {
				return fmt.Errorf("could not read password from standard input")
			}
			command["password"] = strings.TrimSuffix(strings.TrimSuffix(string(secret), "\n"), "\r")
		}
	}

	if err := prepareTailgate(command, flags); err != nil {
		return err
	}
	applyBackendEnvironment(command)
	pendingTailgateRoute, _ := command["_tailgateRoute"].(string)
	pendingTailgateProfile, _ := command["_tailgateProfile"].(string)
	delete(command, "_tailgateRoute")
	delete(command, "_tailgateProfile")

	var restoreHeadedEnv func()
	if action, ok := command["action"].(string); ok && flags.Headed && action != "launch" {
		restoreHeadedEnv = setTemporaryEnv("CLOAK_AGENT_HEADED", "1")
		defer restoreHeadedEnv()
	}

	if action, _ := command["action"].(string); flags.JSONOutput &&
		(action == "react_tree" || action == "react_suspense" || action == "react_renders_stop") {
		command["json"] = true
	}

	// Marshal to JSON
	jsonBytes, err := json.Marshal(command)
	if err != nil {
		return fmt.Errorf("failed to marshal command: %w", err)
	}

	// Send to daemon
	timeout := time.Duration(flags.Timeout) * time.Millisecond
	if timeout == 0 {
		timeout = defaultTimeout
	}
	if action, _ := command["action"].(string); strings.HasPrefix(action, "webmcp_") || action == "download" || action == "waitfordownload" || action == "responsebody" || action == "flow_save" || action == "flow_run" {
		if flags.Timeout > 0 {
			command["timeout"] = flags.Timeout
		}
		if value, ok := command["timeout"].(float64); ok {
			timeout = time.Duration(value)*time.Millisecond + 2*time.Second
		}
		if value, ok := command["timeout"].(uint64); ok {
			timeout = time.Duration(value)*time.Millisecond + 2*time.Second
		}
		if value, ok := command["timeout"].(int); ok {
			timeout = time.Duration(value)*time.Millisecond + 2*time.Second
		}
		jsonBytes, err = json.Marshal(command)
		if err != nil {
			return err
		}
	}

	if command["action"] == "launch" {
		var wait int64
		switch value := command["waitLockMs"].(type) {
		case int64:
			wait = value
		case float64:
			wait = int64(value)
		}
		if wait > 0 && wait <= 2147483647 {
			timeout += time.Duration(wait) * time.Millisecond
		}
	}
	respBytes, err := SendCommand(flags.Session, jsonBytes, timeout)
	if err != nil {
		var cliErr *CLIError
		outcomeUnknown := errors.As(err, &cliErr) && cliErr.Code == "outcome_unknown"
		if pendingTailgateRoute != "" && !outcomeUnknown {
			_ = releaseTailgateSession(flags.Session, pendingTailgateRoute)
		}
		return fmt.Errorf("failed to send command: %w", err)
	}

	// Parse response
	var resp Response
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		if pendingTailgateRoute != "" {
			_ = releaseTailgateSession(flags.Session, pendingTailgateRoute)
		}
		return fmt.Errorf("invalid response from daemon: %w", err)
	}
	if flags.ConfirmInteractive {
		resp, err = confirmInteractively(resp, flags.Session, timeout)
		if err != nil {
			return err
		}
	}

	if command["action"] == "batch" && resp.IsSuccess() {
		results, _ := resp.Data.([]interface{})
		failed := false
		for _, value := range results {
			item, _ := value.(map[string]interface{})
			success, _ := item["success"].(bool)
			failed = failed || !success
			if !flags.JSONOutput {
				if success {
					fmt.Println(FormatResponse(Response{OK: true, Data: item["result"]}, flags))
				} else {
					fmt.Fprintln(os.Stderr, "Error:", item["error"])
				}
			}
		}
		if flags.JSONOutput {
			if err := json.NewEncoder(os.Stdout).Encode(results); err != nil {
				return err
			}
		}
		if failed {
			return silentExit(ExitInternal)
		}
		return nil
	}

	if !resp.IsSuccess() {
		if pendingTailgateRoute != "" {
			// The tunnel is only useful to a successfully launched browser. Best
			// effort cleanup is intentionally performed before returning the daemon
			// error; a later doctor/stop still fails closed if it cannot verify it.
			_ = releaseTailgateSession(flags.Session, pendingTailgateRoute)
		}
		if resp.Code == "profile_lock_timeout" {
			failure := NewCLIError(resp.Code, resp.Error, "Close the writer or increase --wait-lock.", true, ExitTimeout)
			failure.Details = resp.Details
			return failure
		}
		if flags.ContentBoundaries {
			PrintResponse(resp, flags)
			return silentExit(ExitInternal)
		}
		return NewCLIError("command_failed", resp.Error, "Inspect the command response, re-snapshot stale refs, or run with --dry-run before mutating actions.", false, ExitInternal)
	}
	if pendingTailgateRoute != "" && pendingConfirmation(resp.Data) == nil {
		state, stateErr := readTailgateState(flags.Session)
		if stateErr != nil {
			_ = releaseTailgateSession(flags.Session, pendingTailgateRoute)
			return fmt.Errorf("tailgate launch succeeded but its recovery state could not be recorded")
		}
		state.Profile = pendingTailgateProfile
		state.ProfileReadonly = command["profileReadonly"] == true
		if err := commitTailgateLaunch(flags.Session, pendingTailgateRoute, state); err != nil {
			_ = releaseTailgateSession(flags.Session, pendingTailgateRoute)
			return fmt.Errorf("tailgate launch succeeded but its recovery state could not be recorded")
		}
	}
	if action, _ := command["action"].(string); action == "launch" && pendingTailgateRoute == "" && !flags.DryRun && pendingConfirmation(resp.Data) == nil {
		// Direct launches keep the named profile and access mode in a private per-session
		// descriptor. Proxy/host material is never persisted here; routed launches
		// use the separate Tailgate descriptor above.
		profile, _ := command["profile"].(string)
		if err := commitDirectLaunchProfile(flags.Session, directLaunchState{Profile: profile, ProfileReadonly: command["profileReadonly"] == true}); err != nil {
			return fmt.Errorf("direct launch succeeded but its profile state could not be recorded")
		}
	}
	if action, _ := command["action"].(string); action == "close" && !flags.DryRun && pendingConfirmation(resp.Data) == nil {
		if err := cleanupTailgateAfterClose(flags.Session); err != nil {
			return err
		}
	}

	// Format and print only after all local recovery bookkeeping succeeds.
	if data, ok := resp.Data.(map[string]interface{}); command["action"] == "inspect" && ok &&
		data["opened"] == true && !flags.JSONOutput && !flags.ContentBoundaries && flags.Fields == "" && flags.MaxOutput == nil {
		fmt.Printf("Opened DevTools: %s\n", data["url"])
	} else {
		PrintResponse(resp, flags)
	}

	return nil
}

func executeSpecialCommand(command map[string]interface{}, flags GlobalFlags) (bool, error) {
	action, ok := command["action"].(string)
	if !ok {
		return false, nil
	}

	switch action {
	case "close_all":
		return true, closeAllSessions(flags)
	case "session_list":
		return true, handleSessionList(flags)
	case "session_info":
		printSpecialResponse(flags, map[string]interface{}{"session": flags.Session})
		return true, nil
	case "daemon_start":
		return true, handleDaemonStart(flags)
	case "daemon_stop":
		return true, handleDaemonStop(flags)
	case "daemon_restart":
		return true, handleDaemonRestart(flags)
	case "daemon_status":
		return true, handleDaemonStatus(flags)
	case "daemon_logs":
		return true, handleDaemonLogs(flags)
	case "doctor":
		return true, handleDoctor(flags)
	case "tailgate_status", "tailgate_stop", "tailgate_doctor":
		return true, handleTailgateCommand(action, command, flags)
	case "tailgate_setup", "tailgate_import":
		return true, handleTailgateSetup(action, command, flags)
	default:
		return false, nil
	}
}

func ensureCommandID(command map[string]interface{}) {
	if id, ok := command["id"].(string); ok && strings.TrimSpace(id) != "" {
		return
	}
	command["id"] = generateID()
}

func applyGlobalCommandFlags(command map[string]interface{}, flags GlobalFlags) error {
	if flags.DryRun {
		command["dryRun"] = true
	}
	action, _ := command["action"].(string)
	if flags.Restore || len(flags.RestoreOptions) > 0 {
		options := flags.RestoreOptions
		if options == nil {
			options = make(map[string]string)
		}
		if flags.Restore {
			key := flags.RestoreKey
			if key == "" {
				key = flags.Session
			}
			options["name"] = key
		}
		command["restore"] = options
	}
	if flags.CaptureFlow {
		command["captureFlow"] = true
	}
	if flags.Relaunch {
		command["relaunch"] = true
	}
	if flags.Annotate && action == "screenshot" {
		command["annotate"] = true
	}
	if flags.Headed && (action == "launch" || action == "navigate") {
		command["headless"] = false
	}
	if action == "launch" {
		caCert := flags.CACert
		clearCACert := flags.ClearCACert
		if caCert == "" && !clearCACert {
			caCert = strings.TrimSpace(os.Getenv("CLOAK_AGENT_CA_CERT"))
			clearCACert = envBool("CLOAK_AGENT_CLEAR_CA_CERT")
		}
		if caCert != "" && clearCACert {
			return fmt.Errorf("cannot use --ca-cert with --no-ca-cert")
		}
		if caCert != "" {
			if _, hasProfile := command["profile"]; hasProfile {
				return fmt.Errorf("--ca-cert cannot be combined with --profile")
			}
			if ignore, _ := command["ignoreHTTPSErrors"].(bool); ignore {
				return fmt.Errorf("--ca-cert cannot be combined with --ignore-https-errors")
			}
			command["caCert"] = caCert
		}
		if clearCACert {
			command["clearCaCert"] = true
		}
	}
	if flags.Limit > 0 {
		command["limit"] = flags.Limit
	}
	if flags.CountOnly {
		command["countOnly"] = true
	}
	if flags.IDOnly {
		command["idOnly"] = true
	}
	if flags.Yes {
		command["yes"] = true
	}
	return nil
}

func envBool(name string) bool {
	value := strings.TrimSpace(os.Getenv(name))
	return value == "1" || strings.EqualFold(value, "true")
}

func generateID() string {
	b := make([]byte, 4)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func setTemporaryEnv(key string, value string) func() {
	prev, hadPrev := os.LookupEnv(key)
	os.Setenv(key, value)
	return func() {
		if hadPrev {
			os.Setenv(key, prev)
			return
		}
		os.Unsetenv(key)
	}
}

func handleInstall(args []string) error {
	source := executableDir()
	if len(args) != 0 {
		if len(args) != 2 || args[0] != "--from" {
			return fmt.Errorf("install accepts --from <bundle-directory>")
		}
		source = args[1]
	} else if !fileExists(filepath.Join(source, "daemon", "dist", "daemon.js")) {
		return fmt.Errorf("install requires a complete release bundle; use install --from <directory>")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	if err := update.InstallBundle(ctx, source, GetAppDir(), Version); err != nil {
		return err
	}
	fmt.Printf("Installed complete release %s at %s. Command: %s\n", Version, GetAppDir(), filepath.Join(GetAppDir(), "bin", update.BinaryName()))
	return nil
}

func closeAllSessions(flags GlobalFlags) error {
	var closed []string
	entries, err := os.ReadDir(GetSocketDir())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, entry := range entries {
		session, ok := strings.CutSuffix(entry.Name(), ".pid")
		if !ok || !IsDaemonRunning(session) {
			continue
		}
		if !flags.DryRun {
			command := map[string]interface{}{"id": generateID(), "action": "close"}
			if err := applySafetyFlags(command, flags); err != nil {
				return err
			}
			payload, err := json.Marshal(command)
			if err != nil {
				return err
			}
			raw, err := SendCommand(session, payload, defaultTimeout)
			if err != nil {
				return fmt.Errorf("close session %s: %w", session, err)
			}
			var result Response
			if err := json.Unmarshal(raw, &result); err != nil {
				return fmt.Errorf("read close response for %s: %w", session, err)
			}
			if pendingConfirmation(result.Data) != nil {
				if !flags.ConfirmInteractive {
					return fmt.Errorf("close session %s is waiting for confirmation", session)
				}
				result, err = confirmInteractively(result, session, defaultTimeout)
				if err != nil {
					return err
				}
			}
			if !result.IsSuccess() {
				return fmt.Errorf("close session %s: %s", session, result.Error)
			}
			if err := cleanupTailgateAfterClose(session); err != nil {
				return err
			}
		}
		closed = append(closed, session)
	}
	if closed == nil {
		closed = []string{}
	}
	printSpecialResponse(flags, map[string]interface{}{"sessions": closed, "dryRun": flags.DryRun})
	return nil
}

func handleSessionList(flags GlobalFlags) error {
	// PID files exist for both Unix-socket and Windows-TCP sessions.
	dir := GetSocketDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		if flags.JSONOutput {
			printSpecialResponse(flags, map[string]interface{}{"sessions": []map[string]string{}})
			return nil
		}
		fmt.Println("No active sessions")
		return nil
	}
	sessions := make([]map[string]string, 0)
	found := false
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".pid") {
			session := strings.TrimSuffix(name, ".pid")
			running := IsDaemonRunning(session)
			status := "stopped"
			if running {
				status = "running"
			}
			sessions = append(sessions, map[string]string{
				"session": session,
				"status":  status,
			})
			if !flags.JSONOutput {
				fmt.Printf("  %s (%s)\n", session, status)
			}
			found = true
		}
	}
	if flags.JSONOutput {
		printSpecialResponse(flags, map[string]interface{}{"sessions": sessions})
		return nil
	}
	if !found {
		fmt.Println("No active sessions")
	}
	return nil
}

func printSpecialResponse(flags GlobalFlags, data interface{}) {
	PrintResponse(Response{ID: generateID(), OK: true, Success: true, Data: data}, flags)
}

func daemonStatusData(session string) map[string]interface{} {
	running := IsDaemonRunning(session)
	status := "stopped"
	if running {
		status = "running"
	}
	return map[string]interface{}{
		"session": session,
		"status":  status,
		"socket":  GetSocketPath(session),
		"pidfile": GetPidFile(session),
		"log":     GetLogFile(session),
	}
}

func handleDaemonStart(flags GlobalFlags) error {
	alreadyRunning := IsDaemonRunning(flags.Session)
	if !alreadyRunning {
		if err := StartDaemon(flags.Session); err != nil {
			return err
		}
	}
	data := daemonStatusData(flags.Session)
	data["message"] = fmt.Sprintf("cloak-agent daemon %s for session %q", map[bool]string{true: "already running", false: "started"}[alreadyRunning], flags.Session)
	printSpecialResponse(flags, data)
	return nil
}

func handleDaemonStop(flags GlobalFlags) error {
	if err := StopDaemon(flags.Session); err != nil {
		return err
	}
	data := daemonStatusData(flags.Session)
	data["message"] = fmt.Sprintf("cloak-agent daemon stopped for session %q", flags.Session)
	printSpecialResponse(flags, data)
	return nil
}

func handleDaemonRestart(flags GlobalFlags) error {
	_ = StopDaemon(flags.Session)
	if err := StartDaemon(flags.Session); err != nil {
		return err
	}
	data := daemonStatusData(flags.Session)
	data["message"] = fmt.Sprintf("cloak-agent daemon restarted for session %q", flags.Session)
	printSpecialResponse(flags, data)
	return nil
}

func handleDaemonStatus(flags GlobalFlags) error {
	printSpecialResponse(flags, daemonStatusData(flags.Session))
	return nil
}

func handleDaemonLogs(flags GlobalFlags) error {
	data, err := os.ReadFile(GetLogFile(flags.Session))
	if err != nil {
		if os.IsNotExist(err) {
			payload := map[string]interface{}{"session": flags.Session, "log": "", "missing": true}
			if flags.JSONOutput {
				printSpecialResponse(flags, payload)
				return nil
			}
			fmt.Printf("No daemon log file for session %q yet.\n", flags.Session)
			return nil
		}
		return fmt.Errorf("failed to read daemon log: %w", err)
	}
	if flags.JSONOutput {
		printSpecialResponse(flags, map[string]interface{}{"session": flags.Session, "log": string(data)})
		return nil
	}
	fmt.Print(string(data))
	return nil
}

func handleDoctor(flags GlobalFlags) error {
	nodePath, nodeErr := exec.LookPath("node")
	npmPath, npmErr := exec.LookPath("npm")
	npxPath, npxErr := exec.LookPath("npx")
	ffmpegPath, ffmpegErr := exec.LookPath("ffmpeg")
	daemonDir := findInstalledDaemonDir()
	daemonJS, daemonErr := findDaemonJS()
	cloakBrowserVersion := ""
	daemonVersion := ""
	if daemonErr == nil {
		daemonDir = filepath.Dir(filepath.Dir(daemonJS))
		if raw, err := os.ReadFile(filepath.Join(daemonDir, "package.json")); err == nil {
			var pkg struct {
				Version string `json:"version"`
			}
			if json.Unmarshal(raw, &pkg) == nil {
				daemonVersion = pkg.Version
			}
		}
	}
	nodeVersion := ""
	nodeSupported := false
	if nodeErr == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		output, err := exec.CommandContext(ctx, nodePath, "--version").Output()
		cancel()
		nodeVersion = strings.TrimSpace(string(output))
		var major, minor int
		if _, scanErr := fmt.Sscanf(nodeVersion, "v%d.%d.", &major, &minor); err == nil && scanErr == nil {
			nodeSupported = major > 22 || (major == 22 && minor >= 12)
		}
	}
	if daemonDir != "" {
		if raw, err := os.ReadFile(filepath.Join(daemonDir, "node_modules", "cloakbrowser", "package.json")); err == nil {
			var pkg struct {
				Version string `json:"version"`
			}
			if json.Unmarshal(raw, &pkg) == nil {
				cloakBrowserVersion = pkg.Version
			}
		}
	}
	streamPort := ""
	if raw, err := os.ReadFile(GetStreamPortFile(flags.Session)); err == nil {
		streamPort = strings.TrimSpace(string(raw))
	}
	runtimeStatus, runtimeStatusErr := queryRuntimeStatus(flags.Session)
	homeDir, err := os.UserHomeDir()
	if err != nil || homeDir == "" {
		homeDir = os.Getenv("HOME")
	}
	data := map[string]interface{}{
		"version":             Version,
		"appDir":              GetAppDir(),
		"socketDir":           GetSocketDir(),
		"session":             flags.Session,
		"daemonRunning":       IsDaemonRunning(flags.Session),
		"streamPort":          streamPort,
		"runtimeStatus":       runtimeStatus,
		"runtimeStatusError":  "",
		"installedDaemon":     daemonDir,
		"daemonJS":            daemonJS,
		"daemonJSError":       "",
		"node":                nodePath,
		"nodeVersion":         nodeVersion,
		"daemonVersion":       daemonVersion,
		"npm":                 npmPath,
		"npx":                 npxPath,
		"cloakBrowserCache":   filepath.Join(homeDir, ".cloakbrowser"),
		"cloakBrowserWrapper": cloakBrowserVersion,
		"backendPreference":   strings.TrimSpace(os.Getenv("CLOAK_AGENT_BACKEND")),
		"backends":            backendDoctorData(),
		"ffmpeg":              ffmpegPath,
		"checks": map[string]bool{
			"node":              nodeErr == nil,
			"nodeSupported":     nodeSupported,
			"componentVersions": daemonVersion == Version,
			"npm":               npmErr == nil,
			"npx":               npxErr == nil,
			"ffmpeg":            ffmpegErr == nil,
			"daemonDir":         daemonDir != "",
			"daemonFile":        daemonErr == nil,
		},
		"tailgate": tailgateDoctorData(flags.Session, ""),
	}
	if daemonErr != nil {
		data["daemonJSError"] = daemonErr.Error()
	}
	if runtimeStatusErr != nil {
		data["runtimeStatusError"] = runtimeStatusErr.Error()
	}
	printSpecialResponse(flags, data)
	return nil
}

func backendDoctorData() map[string]interface{} {
	appDir := GetAppDir()
	aliasMode := strings.TrimSpace(os.Getenv("CLOAK_AGENT_ALIASMODE_PATH"))
	if aliasMode == "" {
		receipt := filepath.Join(appDir, "backends", "aliasmode", "current.json")
		if raw, err := os.ReadFile(receipt); err == nil {
			var data struct {
				Executable string `json:"executable"`
				Version    string `json:"version"`
			}
			if json.Unmarshal(raw, &data) == nil && isExecutableFile(data.Executable) {
				aliasMode = data.Executable
			}
		}
		if aliasMode == "" {
			aliasMode = findExtractedBackendExecutable(filepath.Join(appDir, "backends", "aliasmode"), aliasModeBinaryNames)
		}
	}
	apostate := strings.TrimSpace(os.Getenv("CLOAK_AGENT_APOSTATE_PATH"))
	if apostate == "" {
		apostate = strings.TrimSpace(os.Getenv("APOSTATE_BINARY"))
	}
	if apostate == "" {
		apostate = findExtractedBackendExecutable(apostateCacheDir(), apostateBinaryNames)
	}
	sdkInstalled := apostateSDKInstalled()
	apostateBinaryInstalled := isExecutableFile(apostate)
	return map[string]interface{}{
		"aliasmode": map[string]interface{}{
			"path":      aliasMode,
			"installed": isExecutableFile(aliasMode),
		},
		"apostate": map[string]interface{}{
			"path":            apostate,
			"installed":       apostateBinaryInstalled || sdkInstalled,
			"binaryInstalled": apostateBinaryInstalled,
			"sdkInstalled":    sdkInstalled,
		},
	}
}

var aliasModeBinaryNames = []string{
	"AliasMode Chromium", "AliasMode-Chromium", "Chromium", "chrome", "chromium", "aliasmode-chromium",
	"AliasMode Chromium.exe", "AliasMode-Chromium.exe", "Chromium.exe", "chrome.exe", "chromium.exe", "aliasmode-chromium.exe",
}

var apostateBinaryNames = []string{
	"Chromium", "chrome", "chromium", "Chromium.exe", "chrome.exe", "chromium.exe",
}

func isExecutableFile(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true
	}
	return info.Mode()&0o111 != 0
}

func apostateCacheDir() string {
	if dir := strings.TrimSpace(os.Getenv("APOSTATE_CACHE_DIR")); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = os.Getenv("HOME")
	}
	switch runtime.GOOS {
	case "darwin":
		return filepath.Join(home, "Library", "Caches", "apostate")
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		if base == "" {
			base = os.Getenv("TEMP")
		}
		if base == "" {
			base = home
		}
		return filepath.Join(base, "apostate", "cache")
	default:
		base := os.Getenv("XDG_CACHE_HOME")
		if base == "" {
			base = filepath.Join(home, ".cache")
		}
		return filepath.Join(base, "apostate")
	}
}

func findExtractedBackendExecutable(root string, names []string) string {
	if root == "" {
		return ""
	}
	nameSet := make(map[string]bool, len(names))
	for _, n := range names {
		nameSet[n] = true
	}
	var candidates []string
	var collect func(dir string, depth int)
	collect = func(dir string, depth int) {
		if depth > 5 {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, entry := range entries {
			full := filepath.Join(dir, entry.Name())
			if !entry.IsDir() {
				if nameSet[entry.Name()] {
					candidates = append(candidates, full)
				}
				continue
			}
			if macEntries, macErr := os.ReadDir(filepath.Join(full, "Contents", "MacOS")); macErr == nil {
				for _, macEntry := range macEntries {
					if !macEntry.IsDir() && nameSet[macEntry.Name()] {
						candidates = append(candidates, filepath.Join(full, "Contents", "MacOS", macEntry.Name()))
					}
				}
			}
			if !strings.HasSuffix(entry.Name(), ".app") {
				collect(full, depth+1)
			}
		}
	}
	collect(root, 0)
	for _, base := range []string{filepath.Join(root, "current"), root} {
		if entries, err := os.ReadDir(base); err == nil {
			for _, entry := range entries {
				if !entry.IsDir() && nameSet[entry.Name()] {
					candidates = append(candidates, filepath.Join(base, entry.Name()))
				}
			}
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		return compareNatural(candidates[i], candidates[j]) > 0
	})
	seen := make(map[string]bool, len(candidates))
	for _, candidate := range candidates {
		if seen[candidate] {
			continue
		}
		seen[candidate] = true
		if isExecutableFile(candidate) {
			if resolved, err := filepath.EvalSymlinks(candidate); err == nil {
				return resolved
			}
			return candidate
		}
	}
	return ""
}

func compareNatural(a, b string) int {
	ia, ib := 0, 0
	for ia < len(a) && ib < len(b) {
		da := a[ia] >= '0' && a[ia] <= '9'
		db := b[ib] >= '0' && b[ib] <= '9'
		if da && db {
			ja, jb := ia, ib
			for ja < len(a) && a[ja] >= '0' && a[ja] <= '9' {
				ja++
			}
			for jb < len(b) && b[jb] >= '0' && b[jb] <= '9' {
				jb++
			}
			na, errA := strconv.ParseUint(a[ia:ja], 10, 64)
			nb, errB := strconv.ParseUint(b[ib:jb], 10, 64)
			if errA == nil && errB == nil && na != nb {
				if na < nb {
					return -1
				}
				return 1
			}
			if a[ia:ja] != b[ib:jb] {
				if a[ia:ja] < b[ib:jb] {
					return -1
				}
				return 1
			}
			ia, ib = ja, jb
			continue
		}
		if a[ia] != b[ib] {
			if a[ia] < b[ib] {
				return -1
			}
			return 1
		}
		ia++
		ib++
	}
	if len(a) < len(b) {
		return -1
	}
	if len(a) > len(b) {
		return 1
	}
	return 0
}

func apostateSDKInstalled() bool {
	dir := findInstalledDaemonDir()
	if dir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(dir, "node_modules", "@heretic-tech", "apostate", "package.json"))
	return err == nil && !info.IsDir()
}

func queryRuntimeStatus(session string) (interface{}, error) {
	if !IsDaemonRunning(session) {
		return nil, nil
	}
	payload := map[string]interface{}{
		"id":     generateID(),
		"action": "runtime_status",
	}
	jsonBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	respBytes, err := SendCommand(session, jsonBytes, 2*time.Second)
	if err != nil {
		return nil, err
	}
	var resp Response
	if err := json.Unmarshal(respBytes, &resp); err != nil {
		return nil, err
	}
	if !resp.IsSuccess() {
		return nil, fmt.Errorf("%s", resp.Error)
	}
	return resp.Data, nil
}

func ioReadAll(f *os.File) ([]byte, error) {
	var buf bytes.Buffer
	_, err := buf.ReadFrom(f)
	return buf.Bytes(), err
}

func printUsage() {
	fmt.Println(`cloak-agent - stealth browser automation CLI for AI agents

Usage:
  cloak-agent <command> [args...]
  cloak-agent --output json <command> [args...]
  cloak-agent --input json [--output json] < payload.json
  cloak-agent --input-file payload.json [--output json]
  cloak-agent --json '{"action":"navigate","url":"..."}'   # legacy shorthand

Examples:
  cloak-agent open https://example.com
  cloak-agent snapshot -i -c --max-depth 3
  cloak-agent --output json doctor
  cloak-agent --dry-run click @e1

Navigation:
  open [url]                     Launch blank or navigate to URL (goto/navigate aliases)
  launch [url] [flags...]        Launch browser/session (--backend cloakbrowser|aliasmode|apostate|auto)
  back, forward, reload          History navigation
  pushstate <url>                SPA navigation without a document reload
  close                          Close browser and daemon

Interaction:
  click <ref>                    Click element
  fill <ref> <text>              Fill input field
  type <ref> <text>              Type text (keystroke by keystroke)
  press <key>                    Press keyboard key
  keydown|keyup <key>            Hold or release a keyboard key
  keyboard type|inserttext <txt> Input text into the focused element
  hover, focus, check, uncheck   Element interactions
  select <ref> <value...>        Select one or more dropdown options (--by value|label)
  tap <ref>                      Tap an element with touch input
  find <locator> <value> [action] Locate by role, text, label, placeholder, alt, title, or testid
  find first|last <selector>    Act on the first or last match
  find nth <index> <selector>   Act on a zero-based match (negative counts from the end)
  scroll up|down|left|right <n>  Scroll page

Inspection:
  snapshot [-i] [-c] [-d N]      Get page structure with @refs
  snapshot --max-depth N         Alias for snapshot -d N
  snapshot --urls                Include link destinations in snapshots
  snapshot --delta [--full]      Return baseline, unchanged revision, or line patch
  snapshot --text                Return only the tree, with actionable refs
  read [url]                     Read agent-friendly rendered page text
  get title|url|text|html|value  Get page/element info
  get styles <ref>               Get computed styles
  screenshot [path] [--full]     Take screenshot
  screenshot --if-changed       Skip unchanged PNG captures
    [--threshold 0..1]          Allow a fraction of changed pixels
  is visible|enabled|checked     Check element state

Debugging:
  open [url] --enable react-devtools
  inspect [--no-open]
  react tree|inspect|renders|suspense
  a11y [url] [--tags csv] [--selector css]
  vitals [url]                   Measure Core Web Vitals
  network route <pattern>        Mock or block requests
  network responsebody <pattern> Wait for a matching response and read its body

Daemon / sessions:
  daemon start|stop|restart      Manage persistent daemon for a session
  daemon status|logs             Inspect daemon state and logs
  session list                   List known sessions
  doctor                         Check install, daemon, Node, browser runtime, and ffmpeg
  state save|load <path>         Save or replay browser storage
  state save|load --name <name>  Save or replay a managed state file
  state list|show|rename         Inspect or rename managed state files
  state clear <name>|--all       Delete managed state files
  state clean --older-than <days> Delete older managed state files

Recording:
  record start <path> [--fps N]  Record the current page to WebM/MP4 (default 30 fps)
  record restart <path> [--fps N] Replace the active take, keeping the old file
  record stop                    Finalize the recording
  trace start|stop <path>        Playwright trace recording
  network har start              Record network traffic (--content all|text|none)
  network har stop [path]        Export the HAR

WebMCP:
  webmcp list [--frame <selector>] List tools in the active or selected secure frame
  webmcp call <name> [json]      Invoke a tool (--timeout <ms>, --frame <selector>)

Recording requires ffmpeg on PATH. The file extension selects the container:
.webm uses libvpx, anything else uses libx264.

Tailgate routing:
  tailgate setup <host> [options]  Create a private SSH/Tailscale route
    --key <path> --known-hosts <path> --user <name> --port <n>
    --agent (use the user's loaded ssh-agent key)
    --ssh-config <path> --route <name>
  tailgate import [--route name]   Import an existing Browser Harness target
  tailgate status [route]        Inspect the session's local SOCKS tunnel
  tailgate stop [route]          Stop the session's local SOCKS tunnel
  tailgate doctor [route]        Validate SSH/config prerequisites

Stealth (cloak-agent exclusive):
  stealth status                 Run bot detection tests
  fingerprint rotate [--seed N]  New browser fingerprint
  profile create <name>          Create persistent profile (--backend <name>)
  profile list                   List profiles and active writers

Schema (for AI agents):
  schema                         List all available commands
  schema <command>               Show command parameters

Updates:
  install [--from <directory>]   Install a complete executable/daemon bundle
  auto-update enable|disable|status|check   Manage six-hour background upgrades
  upgrade [--repair]              Verify and install the full latest release
  rollback                       Select the previous managed release
  version                        Print version

Global Flags:
  --session <name>               Use named session (default: "default")
  --namespace <name>             Isolate daemon endpoints and saved sessions
  --allowed-domains <list>       Restrict a local browser to listed hosts
  --action-policy <path>         Load JSON action allow, deny, and confirm rules
  --confirm-actions <list>       Require approval for listed actions
  --confirm-interactive          Prompt on the terminal and deny in pipelines
  --content-boundaries           Mark page-derived output with a nonce
  --max-output <chars>           Limit human page output
  --output json                  Stable machine-readable output
  --output human                 Force human output even when stdout is piped
  --json                         Alias for --output json
  --quiet, -q                    Suppress update notices and status noise
  --input json                   Read command JSON from stdin
  --input-file <path>            Read command JSON from file
  --timeout <ms>                 Command timeout
  --headed                       Show browser window
  --dry-run                      Validate without executing
  --yes, -y, --force             Non-interactive confirmation flag
  --tailgate                     Route this browser through the default tailgate
  --tailgate-route <name>        Route through a named configured tailgate
  --direct                       Explicitly select direct browser egress
  --fields <list>                Limit response fields (human mode)
  --limit <n>                    Limit collection output
  --id-only                      Return only identifiers where possible
  --count                        Return counts for collections where possible

Exit codes:
  0 success, 64 validation/input, 69 daemon/browser/network, 70 timeout, 1 internal/command failure

Launch flags:
  --backend <name>               aliasmode (default when installed), apostate, cloakbrowser, or auto
  --profile <name|path>          Named profile or dedicated profile directory
  --proxy <url>                  HTTP, HTTPS, or SOCKS proxy server
  --proxy-bypass <hosts>         Comma-separated proxy exclusions
  --wait-lock <ms|duration>      Wait for a persistent profile writer (e.g. 30s)
  --readonly                     Use a disposable copy of a named profile
  --user-data-dir <path>         Explicit persistent Chromium profile directory
  --browser-version <version>   Require a matching locally installed build
  --release-channel <name>       stable or preview (preview needs a local executable)
  --license-file <path>          Read a CloakBrowser license from a private file
  --color-scheme <name>          light, dark, or no-preference
  --no-stealth-args              Skip automatic fingerprint seed and platform flags
  --timezone <tz>                Context timezone, e.g. America/New_York
  --locale <tag>                 Locale, e.g. en-US
  --viewport <WxH>               Viewport, e.g. 1440x900
  --geoip                        Align geolocation with proxy/IP
  --extension <path>             Load an extension (repeatable)
  --humanize                     Enable human-like mouse/keyboard/scroll behavior
  --human-preset <name>          Human behavior preset: default or careful
  --human-config <json>          Human behavior config JSON object
  --fingerprint-seed <n>         Deterministic fingerprint seed
  --platform <name>              Override platform hint
  --gpu-vendor <name>            Override GPU vendor
  --gpu-renderer <name>          Override GPU renderer
  --user-agent <ua>              Override user agent
  --executable-path <path>       Use a specific browser executable
  --state <path>                 Apply storage state on launch (alias --storage-state)
  --init-script <path>           Add a script before page code runs (repeatable)
  --ignore-https-errors          Ignore TLS certificate errors
  --ca-cert <path>               Trust a CA certificate or PEM bundle (Linux; requires certutil)
  --no-ca-cert                   Clear CA trust for the new launch
  --context-options <json>       Extra Playwright context options JSON object
  --launch-options <json>        Playwright timeout, slowMo, and signal handling
  --arg <flag>                   Extra Chromium/CloakBrowser arg (repeatable)
  --args <flags>                 Newline-separated switches, or commas before a switch
  --webmcp                       Enable experimental WebMCP capability detection
  --no-webmcp                    Do not add WebMCP feature flags

Made by Ashraf (https://ashrafali.net)`)
}
