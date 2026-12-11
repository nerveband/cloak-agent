package cmd

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
)

func parseWebMCPArgs(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("webmcp requires list, call, invoke, result or cancel")
	}
	switch args[0] {
	case "list", "call", "invoke", "result", "cancel":
	default:
		return nil, fmt.Errorf("unknown WebMCP subcommand: %s", args[0])
	}
	command := map[string]interface{}{"action": "webmcp_" + args[0]}
	positional := []string{}
	for i := 1; i < len(args); i++ {
		switch args[i] {
		case "--frame", "--timeout", "--params":
			flag := args[i]
			if i+1 >= len(args) {
				return nil, fmt.Errorf("%s requires a value", flag)
			}
			i++
			switch flag {
			case "--frame":
				command["frame"] = args[i]
			case "--params":
				if args[0] != "invoke" {
					return nil, fmt.Errorf("--params requires webmcp invoke")
				}
				if err := setWebMCPInput(command, args[i]); err != nil {
					return nil, err
				}
			default:
				value, err := strconv.Atoi(args[i])
				if err != nil || value < 1 || value > 60000 {
					return nil, fmt.Errorf("WebMCP timeout must be 1-60000 milliseconds")
				}
				command["timeout"] = value
			}
		case "--detach":
			if args[0] != "invoke" {
				return nil, fmt.Errorf("--detach requires webmcp invoke")
			}
			command["detach"] = true
		default:
			if strings.HasPrefix(args[i], "--") {
				return nil, fmt.Errorf("unknown WebMCP option: %s", args[i])
			}
			positional = append(positional, args[i])
		}
	}
	switch args[0] {
	case "list":
		if len(positional) > 1 {
			return nil, fmt.Errorf("webmcp list accepts one optional tool name")
		}
		if len(positional) == 1 {
			command["tool"] = positional[0]
		}
	case "result", "cancel":
		if len(positional) != 1 {
			return nil, fmt.Errorf("webmcp %s requires an invocation ID", args[0])
		}
		command["invocationId"] = positional[0]
	case "call", "invoke":
		if len(positional) < 1 || len(positional) > 2 {
			return nil, fmt.Errorf("webmcp %s requires a tool name and optional JSON object", args[0])
		}
		command["name"] = positional[0]
		if len(positional) == 2 {
			if err := setWebMCPInput(command, positional[1]); err != nil {
				return nil, err
			}
		}
	}
	return command, nil
}

func setWebMCPInput(command map[string]interface{}, raw string) error {
	if command["arguments"] != nil {
		return fmt.Errorf("specify WebMCP arguments once")
	}
	if strings.HasPrefix(raw, "@") {
		data, err := os.ReadFile(raw[1:])
		if err != nil {
			return fmt.Errorf("read WebMCP arguments: %w", err)
		}
		raw = string(data)
	}
	var input map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &input); err != nil || input == nil {
		return fmt.Errorf("WebMCP arguments must be a JSON object")
	}
	command["arguments"] = input
	return nil
}
