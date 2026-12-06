package settings

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"strings"

	"milli/internal/fsutil"
)

// Token returns the access token, creating one the first time. Every link to Milli
// carries it, and every request must present it (as a cookie).
func (s *Store) Token() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.tokenLocked()
}

func (s *Store) tokenLocked() (string, error) {
	// The server and the tray can start at the same moment: only one creates the token,
	// the other reads it (createToken fails if the file appeared meanwhile).
	for range 3 {
		data, err := os.ReadFile(s.path(tokenFile))
		switch {
		case err == nil && strings.TrimSpace(string(data)) != "":
			return strings.TrimSpace(string(data)), nil
		case err == nil: // emptied by hand: a new one
			return s.replaceToken()
		case !errors.Is(err, fs.ErrNotExist):
			return "", fmt.Errorf("read token: %w", err)
		}
		tok, err := s.createToken()
		if !errors.Is(err, fs.ErrExist) {
			return tok, err
		}
	}
	return "", errors.New("read token: it keeps changing")
}

// CurrentToken returns the token for checking requests. It re-reads the file only when it
// changed on disk, so `milli token regenerate` applies to a running server at once. It
// returns "" (rejecting every request) if the token can't be read.
func (s *Store) CurrentToken() string {
	st, exists := s.statFile(tokenFile)
	if !exists {
		return ""
	}
	s.tokMu.Lock()
	defer s.tokMu.Unlock()
	if s.tokCache != "" && s.tokStamp == st {
		return s.tokCache
	}
	tok, err := s.Token()
	if err != nil {
		return ""
	}
	s.tokCache, s.tokStamp = tok, st
	return tok
}

// RegenerateToken replaces the token: links printed before stop working.
func (s *Store) RegenerateToken() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.replaceToken()
}

func newToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate token: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

// replaceToken writes a new token over the old one.
func (s *Store) replaceToken() (string, error) {
	tok, err := newToken()
	if err != nil {
		return "", err
	}
	if err := fsutil.WriteFile(s.path(tokenFile), []byte(tok+"\n"), 0o600); err != nil {
		return "", fmt.Errorf("save token: %w", err)
	}
	return tok, nil
}

// createToken writes a new token only if there is none yet (fs.ErrExist otherwise). The
// file appears complete or not at all: it is written aside and then hard-linked in place,
// which fails if the name already exists.
func (s *Store) createToken() (string, error) {
	tok, err := newToken()
	if err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(s.dir, fsutil.TempPrefix+"token-*")
	if err != nil {
		return "", fmt.Errorf("save token: %w", err)
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(tok + "\n")
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", fmt.Errorf("save token: %w", err)
	}
	if err := os.Link(tmp.Name(), s.path(tokenFile)); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return "", err
		}
		return "", fmt.Errorf("save token: %w", err)
	}
	return tok, nil
}
