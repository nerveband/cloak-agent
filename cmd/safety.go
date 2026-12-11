package cmd

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

func normalizeNamespace(name string) string {
	var result strings.Builder
	separator := true
	for _, r := range name {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			result.WriteRune(unicode.ToLower(r))
			separator = false
		} else if !separator {
			if r != '_' {
				r = '-'
			}
			result.WriteRune(r)
			separator = true
		}
	}
	return strings.TrimRight(result.String(), "-_")
}

func loadSafetyFlags(flags *GlobalFlags) error {
	if flags.FlagError != nil {
		return flags.FlagError
	}
	if flags.Namespace == "" {
		flags.Namespace = os.Getenv("CLOAK_AGENT_NAMESPACE")
	}
	flags.Namespace = normalizeNamespace(flags.Namespace)
	if flags.ActionPolicy == "" {
		flags.ActionPolicy = os.Getenv("CLOAK_AGENT_ACTION_POLICY")
	}
	if flags.ConfirmActions == "" {
		flags.ConfirmActions = os.Getenv("CLOAK_AGENT_CONFIRM_ACTIONS")
	}
	if flags.AllowedDomains == "" {
		if domains, set := os.LookupEnv("CLOAK_AGENT_ALLOWED_DOMAINS"); set {
			if strings.Trim(domains, ", \t\r\n") == "" {
				return fmt.Errorf("CLOAK_AGENT_ALLOWED_DOMAINS must list at least one domain")
			}
			flags.AllowedDomains = domains
		}
	}
	flags.ContentBoundaries = flags.ContentBoundaries || envBool("CLOAK_AGENT_CONTENT_BOUNDARIES")
	flags.ConfirmInteractive = flags.ConfirmInteractive || envBool("CLOAK_AGENT_CONFIRM_INTERACTIVE")
	if flags.MaxOutput == nil {
		if n, err := strconv.Atoi(os.Getenv("CLOAK_AGENT_MAX_OUTPUT")); err == nil && n >= 0 {
			flags.MaxOutput = &n
		}
	}
	return nil
}

func applySafetyFlags(command map[string]interface{}, flags GlobalFlags) error {
	settings, _ := command["settings"].(map[string]interface{})
	if settings == nil {
		settings = make(map[string]interface{})
	}
	if flags.ActionPolicy != "" {
		path, err := filepath.Abs(flags.ActionPolicy)
		if err != nil {
			return err
		}
		settings["actionPolicy"] = path
	}
	if flags.ConfirmActions != "" {
		settings["confirmActions"] = flags.ConfirmActions
	}
	if flags.AllowedDomains != "" {
		settings["allowedDomains"] = strings.Split(flags.AllowedDomains, ",")
	}
	if len(settings) > 0 {
		command["settings"] = settings
		if _, enabled := selectedTailgate(flags); enabled {
			return fmt.Errorf("launch safety settings in a direct session")
		}
	}
	return nil
}

func pendingConfirmation(data interface{}) map[string]interface{} {
	values, _ := data.(map[string]interface{})
	if values["confirmation_required"] == true {
		return values
	}
	if result, ok := values["result"].(map[string]interface{}); ok {
		return pendingConfirmation(result["data"])
	}
	return nil
}

func confirmInteractively(response Response, session string, timeout time.Duration) (Response, error) {
	reader := bufio.NewReader(os.Stdin)
	info, _ := os.Stdin.Stat()
	for pending := pendingConfirmation(response.Data); pending != nil; pending = pendingConfirmation(response.Data) {
		action := "deny"
		if info != nil && info.Mode()&os.ModeCharDevice != 0 {
			fmt.Fprintf(os.Stderr, "Action %v requires confirmation. Allow? [y/N]: ", pending["action"])
			if answer, err := reader.ReadString('\n'); err == nil {
				answer = strings.ToLower(strings.TrimSpace(answer))
				if answer == "y" || answer == "yes" {
					action = "confirm"
				}
			}
		}
		raw, err := json.Marshal(map[string]interface{}{"id": generateID(), "action": action, "confirmationId": pending["confirmation_id"]})
		if err != nil {
			return response, err
		}
		reply, err := SendCommand(session, raw, timeout)
		if err != nil {
			return response, err
		}
		if err := json.Unmarshal(reply, &response); err != nil {
			return response, err
		}
		if action == "deny" {
			return response, fmt.Errorf("action denied")
		}
	}
	return response, nil
}
