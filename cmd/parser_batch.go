package cmd

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"unicode"
)

func splitBatchLine(line string) ([]string, error) {
	var args []string
	var word strings.Builder
	var quote rune
	hasWord, escaped := false, false
	for _, char := range line {
		switch {
		case escaped:
			word.WriteRune(char)
			escaped = false
		case quote == '\'' && char != quote:
			word.WriteRune(char)
		case char == '\\':
			escaped, hasWord = true, true
		case quote != 0:
			if char == quote {
				quote = 0
			} else {
				word.WriteRune(char)
			}
		case char == '\'' || char == '"':
			quote, hasWord = char, true
		case unicode.IsSpace(char):
			if hasWord {
				args = append(args, word.String())
				word.Reset()
				hasWord = false
			}
		default:
			word.WriteRune(char)
			hasWord = true
		}
	}
	if escaped || quote != 0 {
		return nil, fmt.Errorf("batch command has an unclosed quote or escape")
	}
	if hasWord {
		args = append(args, word.String())
	}
	return args, nil
}

func parseBatch(args []string) (map[string]interface{}, error) {
	command := map[string]interface{}{"action": "batch"}
	lines := []string{}
	for _, arg := range args {
		switch arg {
		case "--bail":
			command["bail"] = true
		case "--omit-command":
			command["omitCommand"] = true
		default:
			lines = append(lines, arg)
		}
	}
	if len(lines) > 0 {
		if err := populateBatch(command, lines); err != nil {
			return nil, err
		}
	}
	return command, nil
}

func readBatch(command map[string]interface{}) error {
	if command["commands"] != nil {
		return nil
	}
	scanner := bufio.NewScanner(io.LimitReader(os.Stdin, 1024*1024))
	scanner.Buffer(make([]byte, 16*1024), 1024*1024)
	var lines []string
	for scanner.Scan() {
		lines = append(lines, scanner.Text())
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return populateBatch(command, lines)
}

func populateBatch(command map[string]interface{}, lines []string) error {
	type item struct {
		Args    []string               `json:"args"`
		Command map[string]interface{} `json:"command,omitempty"`
		Error   string                 `json:"error,omitempty"`
	}
	items := make([]item, 0, len(lines))
	for _, line := range lines {
		var args []string
		var err error
		if strings.HasPrefix(strings.TrimSpace(line), "[") {
			err = json.Unmarshal([]byte(line), &args)
		} else {
			args, err = splitBatchLine(line)
		}
		if err == nil && len(args) == 0 {
			continue
		}
		entry := item{Args: args}
		if err == nil {
			if args[0] == "batch" {
				err = fmt.Errorf("nested batch commands are unsupported")
			} else {
				entry.Command, err = ParseArgs(args)
			}
		}
		if err != nil {
			entry.Error = err.Error()
		}
		items = append(items, entry)
	}
	if len(items) == 0 || len(items) > 256 {
		return fmt.Errorf("batch requires between 1 and 256 commands")
	}
	command["commands"] = items
	return nil
}
