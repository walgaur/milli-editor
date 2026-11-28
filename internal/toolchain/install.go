package toolchain

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"slices"

	"milli/internal/language"
)

// managersByOS lists package managers in preference order, with the binary that proves
// each one is present. Install recipes are the one place outside internal/process that
// is allowed to know about the OS.
var managersByOS = map[string][]struct{ id, binary string }{
	"linux":   {{"dnf", "dnf"}, {"apt", "apt-get"}, {"pacman", "pacman"}, {"zypper", "zypper"}},
	"darwin":  {{"brew", "brew"}, {"xcode", "xcode-select"}},
	"windows": {{"winget", "winget"}},
}

// ErrNoRecipe means no install recipe matches the available package managers.
var ErrNoRecipe = errors.New("no install recipe for this system")

// InstallPlan is a command that installs a toolchain.
type InstallPlan struct {
	Manager string
	Command []string // includes sudo where needed
}

// Planner chooses install commands for the current system.
type Planner struct {
	goos     string
	lookPath func(string) (string, error)
	isRoot   func() bool
}

// NewPlanner returns a Planner for the running OS.
func NewPlanner() *Planner {
	return &Planner{goos: runtime.GOOS, lookPath: exec.LookPath, isRoot: func() bool { return os.Geteuid() == 0 }}
}

// Plan returns the install command for a language on this system.
func (p *Planner) Plan(def language.Definition) (InstallPlan, error) {
	for _, m := range managersByOS[p.goos] {
		if _, err := p.lookPath(m.binary); err != nil {
			continue
		}
		i := slices.IndexFunc(def.Install, func(r language.InstallRecipe) bool { return r.Manager == m.id })
		if i < 0 {
			continue
		}
		cmd := slices.Clone(def.Install[i].Command)
		if p.goos == "linux" && !p.isRoot() {
			cmd = append([]string{"sudo"}, cmd...)
		}
		return InstallPlan{Manager: m.id, Command: cmd}, nil
	}
	return InstallPlan{}, fmt.Errorf("%s on %s: %w", def.Name, p.goos, ErrNoRecipe)
}

// Execute runs a plan attached to the terminal, so sudo can prompt for a password.
func Execute(plan InstallPlan) error {
	cmd := exec.Command(plan.Command[0], plan.Command[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("run %s: %w", plan.Command[0], err)
	}
	return nil
}
