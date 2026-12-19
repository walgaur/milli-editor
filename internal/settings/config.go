package settings

import "milli/internal/address"

// DefaultPort is the port Milli listens on when neither --port nor config.toml says.
const DefaultPort = 7070

// Config is the server's configuration, stored in config.toml.
type Config struct {
	Port int `json:"port" toml:"port"`
	// Host is where Milli listens: "" or 127.0.0.1 = this machine only; "0.0.0.0" = every
	// network interface (reachable from other machines).
	Host string `json:"host,omitempty" toml:"host,omitempty"`
	// PublicURL is the address users open when Milli is behind a domain or a reverse
	// proxy, e.g. "https://milli.example.com".
	PublicURL string `json:"publicURL,omitempty" toml:"public_url,omitempty"`
}

// Config returns config.toml with defaults for what it doesn't set (a port out of range
// is the default port). The tray asks every couple of seconds, so the parsed file is kept
// until it changes on disk.
func (s *Store) Config() (Config, error) {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	if st, exists := s.statFile(configFile); exists {
		if cfg, ok := s.config.get(st); ok {
			return cfg, nil
		}
	}
	return s.configLocked()
}

func (s *Store) configLocked() (Config, error) {
	cfg := Config{Port: DefaultPort}
	st, err := s.read(configFile, &cfg)
	if err != nil {
		return Config{}, err
	}
	if !address.ValidPort(cfg.Port) {
		cfg.Port = DefaultPort
	}
	if st != (stamp{}) {
		s.config.set(st, cfg)
	}
	return cfg, nil
}

// ConfigPath is the full path of config.toml.
func (s *Store) ConfigPath() string { return s.path(configFile) }

// UpdateConfig changes config.toml through fn (which sees it with defaults filled in) and
// saves it. An error from fn leaves the file as it was.
func (s *Store) UpdateConfig(fn func(*Config) error) error {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	cfg, err := s.configLocked()
	if err != nil {
		return err
	}
	if err := fn(&cfg); err != nil {
		return err
	}
	_, st, err := s.write(configFile, cfg)
	if err == nil {
		s.config.set(st, cfg)
	}
	return err
}
