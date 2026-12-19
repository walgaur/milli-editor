package process

import (
	"os"
	"testing"
)

func TestParseStat(t *testing.T) {
	// The command name may hold spaces and parentheses.
	line := "4242 (a (b) c) S 100 200 300 0 -1 4194304 1 0 0 0 7 5 0 0 20 0 1 0 1234 10000 33 18446744073709551615\n"
	st, ok := parseStat([]byte(line))
	want := Stat{PPID: 100, Pgrp: 200, Session: 300, CPUTicks: 12, RSSPages: 33}
	if !ok || st != want {
		t.Fatalf("parseStat = %+v, %v; want %+v", st, ok, want)
	}
	if _, ok := parseStat([]byte("4242 (x) S 1 2")); ok {
		t.Error("a short line is refused")
	}
	if _, ok := parseStat([]byte("4242 (x) S 1 x 3 0 -1 0 1 0 0 0 7 5 0 0 20 0 1 0 1234 10000 33")); ok {
		t.Error("a field that isn't a number is refused")
	}
	if st, ok := ReadStat(os.Getpid()); !ok || st.PPID != os.Getppid() || st.RSSPages <= 0 {
		t.Errorf("ReadStat(self) = %+v, %v", st, ok)
	}
}
