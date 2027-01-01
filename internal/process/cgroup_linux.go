package process

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/godbus/dbus/v5"
)

// The cgroup tree. Milli gets a cgroup of its own from systemd's user manager, moves
// itself into a "server" leaf inside it (cgroup v2 allows controllers only for cgroups
// whose own processes live in leaves), and gives each run a sibling "run-N" cgroup:
//
//	milli-<pid>.scope/        (or milli.service/ when it runs as the service)
//	├── server/               Milli itself, and the terminals' shells
//	├── run-1/                a run: the program and everything it starts
//	└── run-2/
//
// A run's top process starts inside its cgroup (clone3 with CLONE_INTO_CGROUP), and so does
// everything it starts. That holds ordinary programs, not one that tries to get out: it runs
// as the user, who may change the cgroup. memory.max is the run's memory limit; when it's reached the
// kernel kills the whole run (memory.oom.group), and memory.events tells that it did.
// cgroup.kill ends every process of a run at once. pids.max keeps a run that starts
// processes or threads without end from using up what it shares with Milli: a server that
// can't make a thread any more crashes.

const cgroupFS = "/sys/fs/cgroup"

// maxRunPids is the most processes and threads a run may have where Milli itself has no limit.
const maxRunPids = 8192

// oPath is O_PATH: a handle to a folder that can name it but not read it (all a
// CgroupFD needs). The syscall package doesn't define it.
const oPath = 0x200000

// cgroupRoot is the cgroup Milli puts runs in.
type cgroupRoot struct {
	dir  string // e.g. /sys/fs/cgroup/user.slice/.../milli-1234.scope
	pids string // each run's pids.max
	runs atomic.Int64
}

// setupCgroups gets Milli a cgroup of its own and gets it ready for runs, or says why
// that can't be done.
func setupCgroups() (*cgroupRoot, error) {
	own, err := ownCgroup()
	if err != nil {
		return nil, err
	}
	// Restarted in place as a new version (internal/update): still in the "server" leaf of
	// the cgroup it had; that cgroup is Milli's own.
	if filepath.Base(own) == "server" {
		own = filepath.Dir(own)
	}
	if _, err := os.Stat(filepath.Join(own, "cgroup.kill")); err != nil {
		return nil, errors.New("the kernel is older than Linux 5.14")
	}
	conn, err := dbus.ConnectSessionBus()
	if err != nil {
		return nil, fmt.Errorf("no user session bus to ask systemd: %w", err)
	}
	defer conn.Close()
	systemd := conn.Object("org.freedesktop.systemd1", "/org/freedesktop/systemd1")

	var unit dbus.ObjectPath
	if err := systemd.Call("org.freedesktop.systemd1.Manager.GetUnitByPID", 0, uint32(os.Getpid())).Store(&unit); err != nil {
		return nil, fmt.Errorf("systemd's user manager doesn't know Milli: %w", err)
	}
	id, _ := conn.Object("org.freedesktop.systemd1", unit).GetProperty("org.freedesktop.systemd1.Unit.Id")
	name, _ := id.Value().(string)
	switch {
	case strings.HasSuffix(name, ".service"):
		// Running as a service: moving out of it would look to systemd like the service
		// ended. Its own cgroup can be used if the unit delegates it to Milli.
		delegate, _ := conn.Object("org.freedesktop.systemd1", unit).GetProperty("org.freedesktop.systemd1.Service.Delegate")
		if on, _ := delegate.Value().(bool); !on {
			return nil, fmt.Errorf("the %s unit doesn't delegate its cgroup; run `milli service install` again to update it", name)
		}
	case name == scopeName():
		// Restarted in place: the scope made before (same process id) is still Milli's.
	default:
		if own, err = startScope(conn); err != nil {
			return nil, err
		}
	}

	root := &cgroupRoot{dir: own}
	if err := root.prepare(); err != nil {
		return nil, err
	}
	return root, nil
}

// ownCgroup is the folder of the cgroup Milli is in, if the system uses cgroup v2.
func ownCgroup() (string, error) {
	f, err := os.Open("/proc/self/cgroup")
	if err != nil {
		return "", fmt.Errorf("read /proc/self/cgroup: %w", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	var path string
	lines := 0
	for sc.Scan() {
		lines++
		if p, ok := strings.CutPrefix(sc.Text(), "0::"); ok {
			path = p
		}
	}
	if path == "" || lines != 1 {
		return "", errors.New("the system doesn't use cgroup v2 alone")
	}
	return filepath.Join(cgroupFS, path), nil
}

// scopeName is the name of Milli's scope: milli-<pid>.scope.
func scopeName() string { return fmt.Sprintf("milli-%d.scope", os.Getpid()) }

// startScope asks systemd's user manager for a scope of Milli's own, delegated to it,
// and moves Milli into it. It returns the scope's cgroup.
func startScope(conn *dbus.Conn) (string, error) {
	name := scopeName()
	type property struct {
		Name  string
		Value dbus.Variant
	}
	props := []property{
		{"Description", dbus.MakeVariant("Milli")},
		{"PIDs", dbus.MakeVariant([]uint32{uint32(os.Getpid())})},
		{"Delegate", dbus.MakeVariant(true)},
	}
	var job dbus.ObjectPath
	systemd := conn.Object("org.freedesktop.systemd1", "/org/freedesktop/systemd1")
	err := systemd.Call("org.freedesktop.systemd1.Manager.StartTransientUnit", 0, name, "fail", props,
		[]struct {
			Name  string
			Props []property
		}{}).Store(&job)
	if err != nil {
		return "", fmt.Errorf("systemd couldn't make a scope for Milli: %w", err)
	}
	// systemd moves Milli as the job runs; wait until it has.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if own, err := ownCgroup(); err == nil && filepath.Base(own) == name {
			return own, nil
		}
		time.Sleep(5 * time.Millisecond)
	}
	return "", errors.New("systemd didn't move Milli into its scope")
}

// prepare moves Milli into the "server" leaf, turns on the memory controller (and the
// pids and cpu ones, if there) for runs, and checks that a program can be started in a
// run's cgroup.
func (c *cgroupRoot) prepare() error {
	leaf := filepath.Join(c.dir, "server")
	if err := os.Mkdir(leaf, 0o755); err != nil && !errors.Is(err, os.ErrExist) {
		return fmt.Errorf("make the server's cgroup: %w", err)
	}
	if err := os.WriteFile(filepath.Join(leaf, "cgroup.procs"), []byte(strconv.Itoa(os.Getpid())), 0); err != nil {
		return fmt.Errorf("move into the server's cgroup: %w", err)
	}
	available, err := os.ReadFile(filepath.Join(c.dir, "cgroup.controllers"))
	if err != nil {
		return fmt.Errorf("read the cgroup's controllers: %w", err)
	}
	var enable []string
	for _, ctl := range []string{"memory", "pids", "cpu"} {
		if strings.Contains(" "+strings.TrimSpace(string(available))+" ", " "+ctl+" ") {
			enable = append(enable, "+"+ctl)
		}
	}
	if len(enable) == 0 || enable[0] != "+memory" {
		return errors.New("the memory controller isn't delegated to the user")
	}
	if err := os.WriteFile(filepath.Join(c.dir, "cgroup.subtree_control"), []byte(strings.Join(enable, " ")), 0); err != nil {
		return fmt.Errorf("turn on the memory controller: %w", err)
	}
	shared, _ := os.ReadFile(filepath.Join(c.dir, "pids.max"))
	c.pids = runPids(string(shared))
	// Leftovers of runs from before a crash (a service restarted in the same cgroup).
	stale, _ := filepath.Glob(filepath.Join(c.dir, "run-*"))
	for _, dir := range stale {
		removeCgroup(dir)
	}
	// Starting a process inside a cgroup needs clone3 (Linux 5.7); try it once.
	if t, err := c.newTree(0); err == nil {
		defer t.close()
		cmd := exec.Command("/proc/self/exe", probeArg) // exits at once (see measure.go)
		t.prepare(cmd)
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("start a program in a cgroup: %w", err)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}
	return nil
}

// runPids is a run's pids.max: half of what Milli and everything it starts may have
// together (shared, its cgroup's own pids.max), so the other half is always left.
func runPids(shared string) string {
	n, err := strconv.Atoi(strings.TrimSpace(shared))
	if err != nil { // "max", or the pids controller isn't there (writing it then just fails)
		return strconv.Itoa(maxRunPids)
	}
	return strconv.Itoa(max(n/2, 1))
}

// newTree makes the cgroup of a new run. A name still taken (a leftover from before a crash
// that couldn't be removed yet) is skipped for the next.
func (c *cgroupRoot) newTree(limit int64) (tree, error) {
	var dir string
	for tries := 0; ; tries++ {
		dir = filepath.Join(c.dir, "run-"+strconv.FormatInt(c.runs.Add(1), 10))
		err := os.Mkdir(dir, 0o755)
		if err == nil {
			break
		}
		if !errors.Is(err, os.ErrExist) || tries == 100 {
			return nil, fmt.Errorf("make the run's cgroup: %w", err)
		}
	}
	t := &cgroupTree{dir: dir, fd: -1}
	_ = os.WriteFile(filepath.Join(dir, "pids.max"), []byte(c.pids), 0) // a safety net: a run goes on without
	if limit > 0 {
		for _, set := range []struct {
			file, value string
			required    bool
		}{
			{"memory.max", strconv.FormatInt(limit, 10), true},
			{"memory.swap.max", "0", false},  // over the limit means killed, not swapped out
			{"memory.oom.group", "1", false}, // the whole run is killed, not one process of it
		} {
			if err := os.WriteFile(filepath.Join(dir, set.file), []byte(set.value), 0); err != nil && set.required {
				_ = os.Remove(dir)
				return nil, fmt.Errorf("set the run's memory limit: %w", err)
			}
		}
	}
	fd, err := syscall.Open(dir, oPath|syscall.O_DIRECTORY|syscall.O_CLOEXEC, 0)
	if err != nil {
		_ = os.Remove(dir)
		return nil, fmt.Errorf("open the run's cgroup: %w", err)
	}
	t.fd = fd
	return t, nil
}

// cgroupTree is one run's cgroup.
type cgroupTree struct {
	dir string
	fd  int // open until the run has started in it
}

func (t *cgroupTree) prepare(cmd *exec.Cmd) {
	attr := sysProcAttr()
	attr.UseCgroupFD, attr.CgroupFD = true, t.fd
	cmd.SysProcAttr = attr
}

func (t *cgroupTree) started(*exec.Cmd, int) { t.closeFD() }

func (t *cgroupTree) closeFD() {
	if t.fd >= 0 {
		_ = syscall.Close(t.fd)
		t.fd = -1
	}
}

// usage is the run's memory (what its processes hold: anonymous memory and mapped files,
// not the page cache) and CPU time. The peak-measuring helper's few MB are included.
func (t *cgroupTree) usage() (Usage, error) {
	stat, err := readKeyed(filepath.Join(t.dir, "memory.stat"))
	if err != nil {
		return Usage{}, err
	}
	cpu, err := readKeyed(filepath.Join(t.dir, "cpu.stat"))
	if err != nil {
		return Usage{}, err
	}
	return Usage{
		MemoryBytes: stat["anon"] + stat["file_mapped"],
		CPUTime:     time.Duration(cpu["usage_usec"]) * time.Microsecond,
	}, nil
}

func (t *cgroupTree) exceeded() <-chan struct{} { return nil } // the kernel enforces it

func (t *cgroupTree) overLimit() bool {
	events, err := readKeyed(filepath.Join(t.dir, "memory.events"))
	return err == nil && (events["oom_kill"] > 0 || events["oom_group_kill"] > 0)
}

func (t *cgroupTree) leaderExited() {}

func (t *cgroupTree) kill() { killCgroup(t.dir) }

// close kills what's left, waits for the run's processes to be gone and removes its
// cgroup.
func (t *cgroupTree) close() {
	t.closeFD()
	removeCgroup(t.dir)
}

// removeCgroup kills a cgroup's processes, waits (a little) for them to be gone, and
// removes it. Killing takes a moment: removed at once, it's still busy and stays.
func removeCgroup(dir string) {
	killCgroup(dir)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if events, err := readKeyed(filepath.Join(dir, "cgroup.events")); err != nil || events["populated"] == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	_ = os.Remove(dir)
}

// killCgroup ends every process in a cgroup (and the cgroups below it).
func killCgroup(dir string) {
	_ = os.WriteFile(filepath.Join(dir, "cgroup.kill"), []byte("1"), 0)
}

// readKeyed reads a cgroup file of "key value" lines.
func readKeyed(path string) (map[string]int64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	out := map[string]int64{}
	for line := range strings.Lines(string(data)) {
		if key, value, ok := strings.Cut(strings.TrimSpace(line), " "); ok {
			if n, err := strconv.ParseInt(value, 10, 64); err == nil {
				out[key] = n
			}
		}
	}
	return out, nil
}
