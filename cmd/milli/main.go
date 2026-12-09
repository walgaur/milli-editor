// Command milli is a local, browser-based code runner.
package main

import (
	"os"

	"milli/internal/about"
	"milli/internal/cli"
)

// How this copy was built, set at build time with -ldflags "-X main.version=… -X main.commit=…
// -X main.date=… -X main.builtBy=…" (the Makefile, .goreleaser.yaml, the COPR spec).
var (
	version = "dev"
	commit  string
	date    string
	builtBy string // "github", "copr"; "" = built from source
)

func main() {
	os.Exit(cli.Execute(about.Build{Version: version, Commit: commit, Date: date, BuiltBy: builtBy}))
}
