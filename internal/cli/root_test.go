package cli

import (
	"context"
	"errors"
	"io"
	"testing"

	"milli/internal/about"
	"milli/internal/language"
)

func TestRefusesRoot(t *testing.T) {
	defer func(old func() int) { euid = old }(euid)
	euid = func() int { return 0 }
	a := &app{about: about.Info(about.Build{}), langs: language.MustDefault()}
	run := func(args ...string) error {
		root := a.rootCmd()
		root.SetArgs(args)
		root.SetOut(io.Discard)
		return root.ExecuteContext(context.Background())
	}
	for _, args := range [][]string{{}, {"serve"}, {"setup", "--defaults"}, {"url"}, {"tray"}, {"service", "install"}} {
		if err := run(args...); !errors.Is(err, errRoot) {
			t.Errorf("milli %v as root: %v", args, err)
		}
	}
	if err := run("version"); err != nil {
		t.Errorf("milli version as root: %v", err)
	}
}
