//go:build windows

package process

import (
	"fmt"
	"os"
	"os/exec"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// ExeSuffix is appended to compiled executables.
const ExeSuffix = ".exe"

// jobObjectMsgJobMemoryLimit is JOB_OBJECT_MSG_JOB_MEMORY_LIMIT.
const jobObjectMsgJobMemoryLimit = 10

// jobObjectAssociateCompletionPort mirrors JOBOBJECT_ASSOCIATE_COMPLETION_PORT.
type jobObjectAssociateCompletionPort struct {
	CompletionKey  uintptr
	CompletionPort windows.Handle
}

func configureCmd(*exec.Cmd) {}

// jobGroup places the process in a Job Object: killing the job kills the whole tree,
// closing it kills anything left (KILL_ON_JOB_CLOSE), and the job enforces the memory limit.
type jobGroup struct {
	job       windows.Handle
	port      windows.Handle
	exceeded  chan struct{}
	closeOnce sync.Once
	exOnce    sync.Once
}

// TODO(spec): the process runs briefly before it is assigned to the job; a program that
// spawns children in its first instructions could escape. Starting suspended would fix this.
func attachGroup(cmd *exec.Cmd, memLimit int64) (ProcessGroup, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, fmt.Errorf("create job object: %w", err)
	}
	g := &jobGroup{job: job, exceeded: make(chan struct{})}

	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if memLimit > 0 {
		info.BasicLimitInformation.LimitFlags |= windows.JOB_OBJECT_LIMIT_JOB_MEMORY
		info.JobMemoryLimit = uintptr(memLimit)
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(job)
		return nil, fmt.Errorf("set job limits: %w", err)
	}

	if memLimit > 0 {
		port, err := windows.CreateIoCompletionPort(windows.InvalidHandle, 0, 0, 1)
		if err != nil {
			windows.CloseHandle(job)
			return nil, fmt.Errorf("create completion port: %w", err)
		}
		assoc := jobObjectAssociateCompletionPort{CompletionKey: uintptr(job), CompletionPort: port}
		if _, err := windows.SetInformationJobObject(job, windows.JobObjectAssociateCompletionPortInformation,
			uintptr(unsafe.Pointer(&assoc)), uint32(unsafe.Sizeof(assoc))); err != nil {
			windows.CloseHandle(port)
			windows.CloseHandle(job)
			return nil, fmt.Errorf("associate completion port: %w", err)
		}
		g.port = port
		go g.watchMemory()
	}

	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err != nil {
		g.Close()
		return nil, fmt.Errorf("open process: %w", err)
	}
	defer windows.CloseHandle(h)
	if err := windows.AssignProcessToJobObject(job, h); err != nil {
		g.Close()
		return nil, fmt.Errorf("assign process to job: %w", err)
	}
	return g, nil
}

func (g *jobGroup) watchMemory() {
	for {
		var code uint32
		var key uintptr
		var ov *windows.Overlapped
		if err := windows.GetQueuedCompletionStatus(g.port, &code, &key, &ov, windows.INFINITE); err != nil {
			return // port closed
		}
		if code == jobObjectMsgJobMemoryLimit {
			g.exOnce.Do(func() { close(g.exceeded) })
			_ = windows.TerminateJobObject(g.job, 1)
		}
	}
}

func (g *jobGroup) Kill() { _ = windows.TerminateJobObject(g.job, 1) }

func (g *jobGroup) Limiter() MemoryLimiter { return g }

func (g *jobGroup) Exceeded() <-chan struct{} { return g.exceeded }

func (g *jobGroup) Close() {
	g.closeOnce.Do(func() {
		if g.port != 0 {
			windows.CloseHandle(g.port)
		}
		windows.CloseHandle(g.job) // KILL_ON_JOB_CLOSE terminates leftovers
	})
}

func exitStatus(ps *os.ProcessState) (code int, signal string) {
	if ps == nil {
		return -1, ""
	}
	return ps.ExitCode(), ""
}
