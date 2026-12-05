//go:build race

package process

// The race detector makes the test binary, and so the helper, much bigger.
const raceOn = true
