package cmd

import (
	"fmt"
	"strconv"
	"strings"
)

func addEnabledFeatures(command map[string]interface{}, value string) error {
	features, _ := command["enable"].([]string)
	for _, feature := range strings.Split(value, ",") {
		switch strings.TrimSpace(feature) {
		case "react", "react-devtools":
			features = append(features, "react-devtools")
		default:
			return fmt.Errorf("unknown browser feature: %s", feature)
		}
	}
	command["enable"] = features
	return nil
}

func parseAuditCommand(action string, args []string) (map[string]interface{}, error) {
	command := map[string]interface{}{"action": action}
	for i := 0; i < len(args); i++ {
		switch arg := args[i]; arg {
		case "--json":
			command["json"] = true
		case "--tags", "--selector", "-s":
			if action != "a11y" || i+1 == len(args) || strings.HasPrefix(args[i+1], "-") {
				return nil, fmt.Errorf("invalid or incomplete %s option %s", action, arg)
			}
			key := "selector"
			if arg == "--tags" {
				key = "tags"
			}
			command[key] = args[i+1]
			i++
		default:
			if strings.HasPrefix(arg, "-") || command["url"] != nil {
				return nil, fmt.Errorf("unexpected %s argument: %s", action, arg)
			}
			if !strings.Contains(arg, ":") {
				arg = "https://" + arg
			}
			command["url"] = arg
		}
	}
	return command, nil
}

func parseReactCommand(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("react requires tree, inspect, renders or suspense")
	}
	command := map[string]interface{}{"action": "react_" + args[0]}
	switch args[0] {
	case "tree", "suspense":
	case "inspect":
		if len(args) != 2 {
			return nil, fmt.Errorf("react inspect requires a numeric component ID")
		}
		id, err := strconv.ParseInt(args[1], 10, 53)
		if err != nil || id <= 0 {
			return nil, fmt.Errorf("react inspect requires a positive component ID")
		}
		command["fiberId"] = id
		return command, nil
	case "renders":
		if len(args) < 2 || (args[1] != "start" && args[1] != "stop") {
			return nil, fmt.Errorf("react renders requires start or stop")
		}
		command["action"] = "react_renders_" + args[1]
		args = args[1:]
	default:
		return nil, fmt.Errorf("unknown react subcommand: %s", args[0])
	}
	for _, arg := range args[1:] {
		switch {
		case arg == "--json" || arg == "--raw-json":
			command["json"] = true
		case arg == "--only-dynamic" && command["action"] == "react_suspense":
			command["onlyDynamic"] = true
		default:
			return nil, fmt.Errorf("unknown react argument: %s", arg)
		}
	}
	return command, nil
}

func parseNetworkRoute(args []string) (map[string]interface{}, error) {
	command := map[string]interface{}{"action": "route", "handler": "continue"}
	for i := 0; i < len(args); i++ {
		switch arg := args[i]; arg {
		case "--abort", "--continue":
			command["handler"] = strings.TrimPrefix(arg, "--")
		case "--body", "--status", "--allow-origin", "--resource-type", "--resource-types":
			if i+1 == len(args) {
				return nil, fmt.Errorf("network route %s requires a value", arg)
			}
			i++
			value := args[i]
			switch arg {
			case "--body":
				command["body"] = value
			case "--status":
				status, err := strconv.Atoi(value)
				if err != nil || status < 100 || status > 599 {
					return nil, fmt.Errorf("network route status must be between 100 and 599")
				}
				command["status"] = status
			case "--allow-origin":
				command["allowOrigin"] = value
			default:
				command["resourceTypes"] = strings.Split(value, ",")
			}
		default:
			if strings.HasPrefix(arg, "-") || command["url"] != nil {
				return nil, fmt.Errorf("unexpected network route argument: %s", arg)
			}
			command["url"] = arg
		}
	}
	if command["url"] == nil {
		return nil, fmt.Errorf("network route requires a URL pattern")
	}
	if command["allowOrigin"] != nil && command["body"] == nil {
		return nil, fmt.Errorf("network route --allow-origin requires --body")
	}
	if command["body"] != nil && command["handler"] != "abort" {
		command["handler"] = "fulfill"
	}
	return command, nil
}
