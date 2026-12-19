package server

import (
	"os"
	"testing"

	"milli/internal/auth"
)

// Tests hash passwords cheaply: at the full cost, hashing takes most of their time.
func TestMain(m *testing.M) {
	auth.PasswordIterations = 1_000
	os.Exit(m.Run())
}
