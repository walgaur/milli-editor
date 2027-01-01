// Package auth is Milli's sign-in: the password (password.go) and the one signed-in
// session (sessions.go). The CLI sets the password; the server checks it.
package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"

	"milli/internal/settings"
)

const (
	passwordAlgorithm = "pbkdf2-sha256"
	passwordSaltBytes = 16
	passwordKeyBytes  = 32
)

// PasswordIterations is how many rounds a new password's hash takes: OWASP's figure for
// PBKDF2-SHA256, which makes each guess slow. Tests lower it (at full cost, hashing takes
// most of their time); a stored hash keeps its own count, so checking one is unaffected.
var PasswordIterations = 600_000

// HashPassword returns how a password is stored: a salted PBKDF2-SHA256 hash. Any password
// is fine: how long or strong it is, is up to whoever sets it.
func HashPassword(pw string) (*settings.PasswordHash, error) {
	salt := make([]byte, passwordSaltBytes)
	if _, err := rand.Read(salt); err != nil {
		return nil, fmt.Errorf("hash the password: %w", err)
	}
	key, err := pbkdf2.Key(sha256.New, pw, salt, PasswordIterations, passwordKeyBytes)
	if err != nil {
		return nil, fmt.Errorf("hash the password: %w", err)
	}
	return &settings.PasswordHash{
		Algorithm:  passwordAlgorithm,
		Iterations: PasswordIterations,
		Salt:       base64.StdEncoding.EncodeToString(salt),
		Hash:       base64.StdEncoding.EncodeToString(key),
	}, nil
}

// VerifyPassword reports whether pw is the password h was made from. A hash it can't read
// matches nothing.
func VerifyPassword(h *settings.PasswordHash, pw string) bool {
	if h == nil || h.Algorithm != passwordAlgorithm || h.Iterations < 1 || h.Iterations > 100_000_000 {
		return false
	}
	salt, err1 := base64.StdEncoding.DecodeString(h.Salt)
	want, err2 := base64.StdEncoding.DecodeString(h.Hash)
	if err1 != nil || err2 != nil || len(want) == 0 {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, pw, salt, h.Iterations, len(want))
	return err == nil && subtle.ConstantTimeCompare(got, want) == 1
}
