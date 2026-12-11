package cmd

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
)

func parseFindCommand(args []string) (map[string]interface{}, error) {
	if len(args) < 2 {
		return nil, fmt.Errorf("find requires a locator type and value")
	}
	kind, target, tail := args[0], args[1], args[2:]
	command := map[string]interface{}{"subaction": "click"}
	switch kind {
	case "role":
		command["action"], command["role"] = "getbyrole", target
	case "text", "label", "title":
		command["action"], command["text"] = "getby"+kind, target
	case "alt":
		command["action"], command["text"] = "getbyalttext", target
	case "placeholder":
		command["action"], command["placeholder"] = "getbyplaceholder", target
	case "testid":
		command["action"], command["testId"] = "getbytestid", target
	case "first", "last", "nth":
		index := 0
		switch kind {
		case "last":
			index = -1
		case "nth":
			if len(tail) == 0 {
				return nil, fmt.Errorf("find nth requires an index and selector")
			}
			var err error
			index, err = strconv.Atoi(target)
			if err != nil {
				return nil, fmt.Errorf("find nth index must be an integer")
			}
			target, tail = tail[0], tail[1:]
		}
		command["action"], command["selector"], command["index"] = "nth", target, index
	default:
		return nil, fmt.Errorf("unknown find locator: %s", kind)
	}
	if len(tail) > 0 && !strings.HasPrefix(tail[0], "--") {
		command["subaction"], tail = tail[0], tail[1:]
	}
	var value []string
	for len(tail) > 0 {
		arg := tail[0]
		tail = tail[1:]
		switch {
		case arg == "--":
			value = append(value, tail...)
			tail = nil
		case arg == "--exact" && command["action"] != "nth" && kind != "testid":
			command["exact"] = true
		case arg == "--name" && kind == "role":
			if len(tail) == 0 {
				return nil, fmt.Errorf("find role --name requires a value")
			}
			command["name"], tail = tail[0], tail[1:]
		default:
			value = append(value, arg)
		}
	}
	if subaction := command["subaction"].(string); semanticLocatorNeedsValue(subaction) {
		if len(value) == 0 {
			return nil, fmt.Errorf("find %s %s requires a value", kind, subaction)
		}
		command["value"] = strings.Join(value, " ")
	}
	return command, nil
}

func parseStateCommand(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("state requires a subcommand")
	}
	command := map[string]interface{}{"action": "state_" + args[0]}
	switch args[0] {
	case "save", "load":
		if len(args) == 2 && args[1] != "--name" {
			path, err := absoluteArtifactPath(args[1])
			if err != nil {
				return nil, err
			}
			command["path"] = path
			break
		}
		if len(args) != 3 || args[1] != "--name" {
			return nil, fmt.Errorf("state %s requires a path or --name <name>", args[0])
		}
		command["sessionName"] = args[2]
	case "list":
		if len(args) != 1 {
			return nil, fmt.Errorf("state list takes no arguments")
		}
	case "show":
		if len(args) != 2 {
			return nil, fmt.Errorf("state show requires a filename")
		}
		name := args[1]
		if filepath.IsAbs(name) || strings.ContainsAny(name, `/\`) {
			path, err := absoluteArtifactPath(name)
			if err != nil {
				return nil, err
			}
			command["path"] = path
		} else {
			command["sessionName"] = name
		}
	case "rename":
		if len(args) != 3 {
			return nil, fmt.Errorf("state rename requires old and new names")
		}
		command["sessionName"], command["newName"] = args[1], args[2]
	case "clear":
		if len(args) != 2 {
			return nil, fmt.Errorf("state clear requires a name or --all")
		}
		if args[1] == "--all" || args[1] == "-a" {
			command["all"] = true
		} else {
			command["sessionName"] = args[1]
		}
	case "clean":
		if len(args) != 3 || args[1] != "--older-than" {
			return nil, fmt.Errorf("state clean requires --older-than <days>")
		}
		days, err := strconv.Atoi(args[2])
		if err != nil || days < 0 {
			return nil, fmt.Errorf("state clean age must be a nonnegative integer")
		}
		command["days"] = days
	default:
		return nil, fmt.Errorf("unknown state subcommand: %s", args[0])
	}
	return command, nil
}

func parseHARCommand(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("network har requires start or stop")
	}
	switch args[0] {
	case "start":
		command := map[string]interface{}{"action": "har_start"}
		if len(args) == 1 {
			return command, nil
		}
		if len(args) == 3 && args[1] == "--content" {
			switch args[2] {
			case "all", "text", "none":
				command["content"] = args[2]
				return command, nil
			}
		}
		return nil, fmt.Errorf("usage: network har start [--content all|text|none]")
	case "stop":
		if len(args) > 2 || (len(args) == 2 && strings.HasPrefix(args[1], "--")) {
			return nil, fmt.Errorf("usage: network har stop [path]")
		}
		command := map[string]interface{}{"action": "har_stop"}
		if len(args) == 2 {
			path, err := absoluteArtifactPath(args[1])
			if err != nil {
				return nil, err
			}
			command["path"] = path
		}
		return command, nil
	default:
		return nil, fmt.Errorf("unknown network har subcommand: %s", args[0])
	}
}

func absoluteArtifactPath(path string) (string, error) {
	if path == "" || strings.Contains(path, "..") {
		return "", fmt.Errorf("expected a nonempty artifact path without '..'")
	}
	return filepath.Abs(path)
}

func parseSelectCommand(args []string) (map[string]interface{}, error) {
	if len(args) < 2 {
		return nil, fmt.Errorf("select requires a selector and at least one value")
	}
	command := map[string]interface{}{"action": "select", "selector": args[0]}
	var values []string
	for i := 1; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			values = append(values, args[i+1:]...)
			break
		}
		switch {
		case arg == "--by":
			i++
			if i == len(args) {
				return nil, fmt.Errorf("select --by requires value or label")
			}
			arg = args[i]
		case strings.HasPrefix(arg, "--by="):
			arg = strings.TrimPrefix(arg, "--by=")
		default:
			values = append(values, arg)
			continue
		}
		if (arg != "value" && arg != "label") || command["by"] != nil {
			return nil, fmt.Errorf("select accepts --by value or --by label once")
		}
		command["by"] = arg
	}
	if len(values) == 0 {
		return nil, fmt.Errorf("select requires at least one value")
	}
	command["values"] = values
	return command, nil
}
