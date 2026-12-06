package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"milli/internal/api"
)

// migrateJSON moves files written by Milli 0.0.1 and 0.0.2, which kept config, settings
// and state as JSON (config.json, ...), to their TOML names. It runs once, when the store
// opens: a .json file is read, written as .toml and removed, unless the .toml file
// already exists.
func (s *Store) migrateJSON() error {
	files := map[string]any{
		configFile:   &Config{Port: DefaultPort},
		settingsFile: new(Defaults(s.langDefaults)),
		stateFile:    &api.State{},
	}
	for name, v := range files {
		if err := s.migrateFile(name, v); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) migrateFile(name string, v any) error {
	if _, err := os.Stat(s.path(name)); err == nil {
		return nil // already TOML
	}
	old := strings.TrimSuffix(name, ".toml") + ".json"
	data, err := os.ReadFile(s.path(old))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", old, err)
	}
	if strings.TrimSpace(string(data)) != "" {
		if err := json.Unmarshal(data, v); err != nil {
			return fmt.Errorf("move %s to %s: %w", s.shownPath(old), name, err)
		}
	}
	if _, _, err := s.write(name, v); err != nil {
		return err
	}
	_ = os.Remove(s.path(old))
	return nil
}
