package cmd

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

func navigationURL(value string) string {
	lower := strings.ToLower(value)
	for _, prefix := range []string{"http://", "https://", "about:", "data:", "file:", "chrome-extension://", "chrome:", "blob:"} {
		if strings.HasPrefix(lower, prefix) {
			return value
		}
	}
	return "https://" + value
}

func parseCompatCommand(action string, args []string) (map[string]interface{}, error) {
	command := map[string]interface{}{"action": action}
	var fields []string
	switch action {
	case "clear", "selectall", "innertext":
		fields = []string{"selector"}
	case "setvalue":
		fields = []string{"selector", "value"}
	case "dispatch":
		if len(args) < 2 || len(args) > 3 {
			return nil, fmt.Errorf("dispatch requires selector, event, and optional JSON event properties")
		}
		if len(args) == 3 {
			var init map[string]interface{}
			if err := json.Unmarshal([]byte(args[2]), &init); err != nil || init == nil {
				return nil, fmt.Errorf("dispatch event properties must be a JSON object")
			}
			command["eventInit"] = init
			args = args[:2]
		}
		fields = []string{"selector", "event"}
	case "setcontent":
		fields = []string{"html"}
	case "addinitscript", "evalhandle":
		fields = []string{"script"}
	case "confirm", "deny":
		fields = []string{"confirmationId"}
	case "removeinitscript":
		fields = []string{"identifier"}
	case "addscript", "addstyle":
		fields = []string{"content"}
		if len(args) == 2 && args[0] == "--url" {
			fields, args = []string{"url"}, args[1:]
		}
	case "expose":
		fields = []string{"name"}
	case "timezone":
		fields = []string{"timezoneId"}
	case "locale":
		fields = []string{"locale"}
	case "user_agent":
		fields = []string{"userAgent"}
	case "inserttext":
		fields = []string{"text"}
	case "inspect":
		if len(args) == 1 && args[0] == "--no-open" {
			command["noOpen"] = true
			return command, nil
		}
	}
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	if len(args) != len(fields) {
		return nil, fmt.Errorf("%s expects %d arguments", action, len(fields))
	}
	for i, field := range fields {
		command[field] = args[i]
	}
	return command, nil
}

func parseEval(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("eval requires a script")
	}
	command := map[string]interface{}{"action": "evaluate"}
	switch args[0] {
	case "--stdin":
		if len(args) != 1 {
			return nil, fmt.Errorf("eval --stdin accepts no script argument")
		}
		command["_scriptStdin"] = true
	case "-b", "--base64":
		if len(args) != 2 {
			return nil, fmt.Errorf("eval --base64 requires one encoded script")
		}
		decoded, err := base64.StdEncoding.DecodeString(args[1])
		if err != nil || !utf8.Valid(decoded) {
			return nil, fmt.Errorf("eval --base64 requires base64-encoded UTF-8")
		}
		command["expression"] = string(decoded)
	default:
		if args[0] == "--" {
			args = args[1:]
		}
		command["expression"] = strings.Join(args, " ")
	}
	return command, nil
}

func parseStream(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("stream requires enable, disable or status")
	}
	command := map[string]interface{}{"action": "stream_" + args[0]}
	switch args[0] {
	case "enable":
		if len(args) == 3 && args[1] == "--port" {
			port, err := strconv.Atoi(args[2])
			if err != nil || port < 0 || port > 65535 {
				return nil, fmt.Errorf("stream port must be between 0 and 65535")
			}
			command["port"] = port
			return command, nil
		}
	case "disable", "status":
	default:
		return nil, fmt.Errorf("unknown stream subcommand: %s", args[0])
	}
	if len(args) != 1 {
		return nil, fmt.Errorf("unexpected stream %s arguments", args[0])
	}
	return command, nil
}
