package language

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// javaHeapFlag is a flag that sizes the heap (-Xmx, -Xms, -XX:MaxRAMPercentage=, …).
var javaHeapFlag = regexp.MustCompile(`-Xm[sx]|-XX:(Max|Min|Initial)(HeapSize|RAM)`)

// javaMemory is the biggest heap for a run's memory limit. Java picks a quarter of the
// memory it sees, which is the limit inside a cgroup and the whole machine's without one:
// far too little, or more than the run may have. What it needs beside the heap (classes,
// threads, and the compiler for `java File.java`) is about 100 MB whatever the heap, so
// that gets a quarter of the limit, but 128 MB where it can, and never more than half.
//
// A heap size of the user's own, in the flags or in the variables java reads flags from,
// is left alone: one flag of theirs beside ours could contradict it (-Xms above -Xmx).
func javaMemory(limitMB int, flags, env []string) []string {
	if slices.ContainsFunc(flags, javaHeapFlag.MatchString) {
		return nil
	}
	for _, kv := range env {
		name, value, _ := strings.Cut(kv, "=")
		switch name {
		case "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS":
			if javaHeapFlag.MatchString(value) {
				return nil
			}
		}
	}
	heap := max(min(limitMB*3/4, limitMB-128), limitMB/2)
	return []string{fmt.Sprintf("-Xmx%dm", heap)}
}
