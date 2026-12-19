package auth

import (
	"os"
	"testing"
)

// productionIterations is the cost Milli hashes passwords at, before TestMain lowers it.
var productionIterations = PasswordIterations

// Tests hash passwords cheaply: at the full cost, hashing takes most of their time.
func TestMain(m *testing.M) {
	PasswordIterations = 1_000
	os.Exit(m.Run())
}

func TestPasswordCost(t *testing.T) {
	if productionIterations < 600_000 {
		t.Fatalf("passwords are hashed with %d PBKDF2-SHA256 rounds; OWASP asks for at least 600,000", productionIterations)
	}
}
