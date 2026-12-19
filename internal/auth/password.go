// Package auth is Milli's sign-in: the password (password.go) and the one signed-in
// session (sessions.go). The CLI sets the password; the server checks it.
package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"unicode"

	"milli/internal/settings"
)

const (
	// MinPasswordLength is the shortest password accepted (in characters).
	MinPasswordLength = 8
	// maxPasswordLength bounds what's hashed.
	maxPasswordLength = 1024

	passwordAlgorithm = "pbkdf2-sha256"
	passwordSaltBytes = 16
	passwordKeyBytes  = 32
)

// PasswordIterations is how many rounds a new password's hash takes: OWASP's figure for
// PBKDF2-SHA256, which makes each guess slow. Tests lower it (at full cost, hashing takes
// most of their time); a stored hash keeps its own count, so checking one is unaffected.
var PasswordIterations = 600_000

// CheckPassword says what a new password lacks: at least MinPasswordLength characters,
// an uppercase and a lowercase letter, a number and a symbol. nil when it has everything.
func CheckPassword(pw string) error {
	var upper, lower, digit, symbol bool
	n := 0
	for _, r := range pw {
		n++
		switch {
		case unicode.IsControl(r):
			return errors.New("the password can't contain control characters")
		case unicode.IsUpper(r):
			upper = true
		case unicode.IsLower(r):
			lower = true
		case unicode.IsDigit(r):
			digit = true
		case !unicode.IsLetter(r) && !unicode.IsSpace(r):
			symbol = true
		}
	}
	if len(pw) > maxPasswordLength {
		return fmt.Errorf("the password can be at most %d characters", maxPasswordLength)
	}
	var missing []string
	if n < MinPasswordLength {
		missing = append(missing, fmt.Sprintf("at least %d characters", MinPasswordLength))
	}
	if !upper {
		missing = append(missing, "an uppercase letter")
	}
	if !lower {
		missing = append(missing, "a lowercase letter")
	}
	if !digit {
		missing = append(missing, "a number")
	}
	if !symbol {
		missing = append(missing, "a symbol")
	}
	if len(missing) == 0 {
		return nil
	}
	return fmt.Errorf("the password needs %s", list(missing))
}

// list joins items as "a, b and c".
func list(items []string) string {
	if len(items) == 1 {
		return items[0]
	}
	return strings.Join(items[:len(items)-1], ", ") + " and " + items[len(items)-1]
}

// HashPassword returns how a password is stored: a salted PBKDF2-SHA256 hash.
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
	if h == nil || h.Algorithm != passwordAlgorithm || h.Iterations < 1 || h.Iterations > 100_000_000 || len(pw) > maxPasswordLength {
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
