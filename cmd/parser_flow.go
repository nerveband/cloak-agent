package cmd

import (
	"fmt"
	"strconv"
	"strings"
)

func parseFlow(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("flow requires steps, save, run or list")
	}
	sub := args[0]
	cmd := map[string]interface{}{"action": "flow_" + sub}
	args = args[1:]
	var fields map[string]string
	switch sub {
	case "steps":
	case "list":
		fields = map[string]string{"--origin": "origin"}
	case "save", "run":
		if len(args) == 0 || args[0] == "" || strings.HasPrefix(args[0], "-") {
			return nil, fmt.Errorf("flow %s requires a name", sub)
		}
		cmd["name"], args = args[0], args[1:]
		fields = map[string]string{"--param": "params", "--timeout": "timeout"}
		if sub == "save" {
			for flag, field := range map[string]string{"--from": "from", "--to": "to", "--output": "output", "--description": "description"} {
				fields[flag] = field
			}
		} else {
			for flag, field := range map[string]string{"--allow-write": "allowWrite", "--origin": "origin", "--where": "where", "--fields": "fields", "--limit": "limit"} {
				fields[flag] = field
			}
		}
	default:
		return nil, fmt.Errorf("unknown flow subcommand: %s", sub)
	}
	for i := 0; i < len(args); i++ {
		if args[i] == "--json" {
			continue
		}
		field := fields[args[i]]
		if field == "" || i+1 >= len(args) {
			return nil, fmt.Errorf("invalid or incomplete flow %s option %s", sub, args[i])
		}
		i++
		switch field {
		case "from", "to", "timeout", "limit":
			value, err := strconv.ParseUint(args[i], 10, 31)
			if err != nil {
				return nil, fmt.Errorf("flow %s requires a nonnegative integer", field)
			}
			cmd[field] = value
		case "params", "where":
			key, value, ok := strings.Cut(args[i], "=")
			if !ok || key == "" {
				return nil, fmt.Errorf("flow %s requires name=value", field)
			}
			pairs, _ := cmd[field].(map[string]string)
			if pairs == nil {
				pairs = make(map[string]string)
			}
			pairs[key] = value
			cmd[field] = pairs
		default:
			cmd[field] = args[i]
		}
	}
	return cmd, nil
}
