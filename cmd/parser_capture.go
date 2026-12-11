package cmd

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

func parseDiffCommand(args []string) (map[string]interface{}, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("diff requires snapshot, screenshot, or url")
	}
	kind, flags := args[0], args[1:]
	command := map[string]interface{}{"action": "diff_" + kind}
	switch kind {
	case "snapshot", "screenshot":
	case "url":
		if len(flags) < 2 {
			return nil, fmt.Errorf("diff url requires two URLs")
		}
		command["url1"], command["url2"] = flags[0], flags[1]
		flags = flags[2:]
	default:
		return nil, fmt.Errorf("unknown diff subcommand: %s", kind)
	}

	booleanFlags := map[string]string{}
	valueFlags := map[string]string{"-s": "selector", "--selector": "selector"}
	if kind != "screenshot" {
		booleanFlags["-c"], booleanFlags["--compact"] = "compact", "compact"
		valueFlags["-d"], valueFlags["--depth"] = "maxDepth", "maxDepth"
	}
	if kind != "url" {
		valueFlags["-b"], valueFlags["--baseline"] = "baseline", "baseline"
	}
	if kind != "snapshot" {
		booleanFlags["-f"], booleanFlags["--full"] = "fullPage", "fullPage"
	}
	switch kind {
	case "snapshot":
		booleanFlags["-i"], booleanFlags["--interactive"] = "interactive", "interactive"
		booleanFlags["-u"], booleanFlags["--urls"] = "urls", "urls"
	case "screenshot":
		valueFlags["-o"], valueFlags["--output"] = "output", "output"
		valueFlags["-t"], valueFlags["--threshold"] = "threshold", "threshold"
	case "url":
		booleanFlags["--screenshot"] = "screenshot"
		valueFlags["--wait-until"] = "waitUntil"
	}

	for i := 0; i < len(flags); i++ {
		flag := flags[i]
		if key := booleanFlags[flag]; key != "" {
			command[key] = true
			continue
		}
		key := valueFlags[flag]
		if key == "" || i+1 == len(flags) {
			return nil, fmt.Errorf("diff %s has invalid or incomplete option %s", kind, flag)
		}
		i++
		value := flags[i]
		switch key {
		case "baseline", "output":
			path, err := absoluteArtifactPath(value)
			if err != nil {
				return nil, err
			}
			command[key] = path
		case "threshold":
			number, err := strconv.ParseFloat(value, 64)
			if err != nil || math.IsNaN(number) || number < 0 || number > 1 {
				return nil, fmt.Errorf("diff screenshot threshold must be between 0 and 1")
			}
			command[key] = number
		case "maxDepth":
			depth, err := strconv.ParseUint(value, 10, 32)
			if err != nil {
				return nil, fmt.Errorf("diff depth requires a nonnegative integer")
			}
			command[key] = int(depth)
		case "waitUntil":
			switch value {
			case "load", "domcontentloaded", "networkidle":
				command[key] = value
			default:
				return nil, fmt.Errorf("invalid navigation wait condition: %s", value)
			}
		default:
			command[key] = value
		}
	}
	if kind == "screenshot" && command["baseline"] == nil {
		return nil, fmt.Errorf("diff screenshot requires --baseline")
	}
	if kind == "url" && command["fullPage"] == true && command["screenshot"] != true {
		return nil, fmt.Errorf("diff url --full requires --screenshot")
	}
	return command, nil
}

func screenshotLooksLikePath(value string) bool {
	if strings.HasPrefix(value, "./") || strings.HasPrefix(value, "../") {
		return true
	}
	if strings.HasPrefix(value, ".") || strings.HasPrefix(value, "#") || strings.HasPrefix(value, "@") {
		return false
	}
	lower := strings.ToLower(value)
	return strings.ContainsAny(value, `/\`) || strings.HasSuffix(lower, ".png") ||
		strings.HasSuffix(lower, ".jpg") || strings.HasSuffix(lower, ".jpeg") || strings.HasSuffix(lower, ".webp")
}
