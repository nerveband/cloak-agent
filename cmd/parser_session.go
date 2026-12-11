package cmd

import (
	"fmt"
	"strings"
)

func parseCookieImport(args []string) (map[string]interface{}, error) {
	command := map[string]interface{}{"action": "cookies_import"}
	for i := 0; i < len(args); i += 2 {
		if i+1 == len(args) {
			return nil, fmt.Errorf("cookie import requires a value for %s", args[i])
		}
		switch args[i] {
		case "--curl":
			path, err := absoluteArtifactPath(args[i+1])
			if err != nil {
				return nil, err
			}
			command["path"] = path
		case "--domain":
			command["domain"] = args[i+1]
		case "--url":
			command["url"] = args[i+1]
		default:
			return nil, fmt.Errorf("unknown cookie import option: %s", args[i])
		}
	}
	if command["path"] == nil || (command["url"] != nil && command["domain"] != nil) {
		return nil, fmt.Errorf("cookie import expects a file and at most one of --url or --domain")
	}
	return command, nil
}

func parseAuthCommand(group string, args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("%s requires a subcommand", group)
	}
	operation := args[0]
	if group == "auth" {
		switch operation {
		case "save", "login", "show", "list", "delete":
		default:
			return nil, fmt.Errorf("unknown auth subcommand: %s", operation)
		}
	} else {
		switch operation {
		case "get", "set", "list", "delete":
		default:
			return nil, fmt.Errorf("unknown credentials subcommand: %s", operation)
		}
	}
	command := map[string]interface{}{"action": group + "_" + operation}
	if operation == "list" && len(args) == 1 {
		return command, nil
	}
	if len(args) < 2 {
		return nil, fmt.Errorf("%s %s requires a name", group, operation)
	}
	command["name"] = args[1]
	if operation == "show" || operation == "delete" || operation == "get" {
		if len(args) != 2 {
			return nil, fmt.Errorf("%s %s accepts only a name", group, operation)
		}
		return command, nil
	}
	if operation == "list" {
		return nil, fmt.Errorf("%s list takes no arguments", group)
	}
	values := map[string]string{
		"--url": "url", "--username": "username", "--username-selector": "usernameSelector",
		"--password-selector": "passwordSelector", "--submit-selector": "submitSelector",
	}
	for i := 2; i < len(args); i++ {
		flag := args[i]
		switch {
		case flag == "--password-stdin" && operation != "login":
			command["_passwordStdin"] = true
		case flag == "--no-navigate" && operation == "login":
			command["noNavigate"] = true
		default:
			key := values[flag]
			if key == "" || i+1 == len(args) || strings.HasPrefix(args[i+1], "--") {
				return nil, fmt.Errorf("invalid or incomplete %s %s option %s", group, operation, flag)
			}
			command[key] = args[i+1]
			i++
		}
	}
	if operation != "login" && (command["username"] == nil || command["_passwordStdin"] == nil) {
		return nil, fmt.Errorf("%s %s requires --username and --password-stdin", group, operation)
	}
	if operation == "save" && command["url"] == nil {
		return nil, fmt.Errorf("auth save requires --url")
	}
	return command, nil
}
