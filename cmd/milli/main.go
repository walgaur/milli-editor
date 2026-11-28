// Command milli is a local, browser-based code runner.
package main

import (
	"os"

	"milli/internal/cli"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	os.Exit(cli.Execute(version))
}
