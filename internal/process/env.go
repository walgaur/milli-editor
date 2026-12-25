package process

import "strings"

// ServiceVar reports whether name is a variable systemd sets for a service (Milli run as
// one), or one of Milli's own: meaningless to programs and shells Milli starts, and
// misleading (JOURNAL_STREAM says stderr goes to the journal).
func ServiceVar(name string) bool {
	switch name {
	case "INVOCATION_ID", "JOURNAL_STREAM", "SYSTEMD_EXEC_PID", "NOTIFY_SOCKET", "MANAGERPID",
		"LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES", "WATCHDOG_PID", "WATCHDOG_USEC", "MEMORY_PRESSURE_WATCH", "MEMORY_PRESSURE_WRITE":
		return true
	}
	return strings.HasPrefix(name, "MILLI_")
}
