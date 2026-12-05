package toolchain

import (
	"regexp"
	"strconv"
	"strings"
)

// version is a parsed version number: 3.14.0, 3.15.0a2, 26-ea.
type version struct {
	parts []int
	// stage of a pre-release: 0 early access/dev, 1 alpha, 2 beta, 3 release candidate,
	// 4 a release. stageNum is its number (the 2 of a2).
	stage, stageNum int
}

func (v version) major() int {
	if len(v.parts) == 0 {
		return 0
	}
	return v.parts[0]
}

// versionPattern finds a version number in a version line: "Python 3.14.0", "v24.1.0",
// "gcc (GCC) 14.2.1 20250110", "openjdk 25 2025-09-16", "Python 3.15.0a2", "openjdk 26-ea".
var versionPattern = regexp.MustCompile(`(?:^|[^\w.])v?(\d+(?:\.\d+)*)((?:a|b|rc)\d+|-(?:ea|alpha|beta|rc)(?:\.?\d+)?)?(?:[^\w.]|$)`)

// parseVersion takes the version number from a version line. The first number with a dot
// wins ("gcc-13 (Ubuntu 13.2.0-23ubuntu4) 13.2.0" is 13.2.0), else the first number
// ("openjdk 25 2025-09-16" is 25).
func parseVersion(line string) (string, version, bool) {
	matches := versionPattern.FindAllStringSubmatch(line, -1)
	if len(matches) == 0 {
		return "", version{}, false
	}
	m := matches[0]
	for _, c := range matches {
		if strings.Contains(c[1], ".") {
			m = c
			break
		}
	}
	v := version{stage: 4}
	for p := range strings.SplitSeq(m[1], ".") {
		n, err := strconv.Atoi(p)
		if err != nil {
			return "", version{}, false
		}
		v.parts = append(v.parts, n)
	}
	if pre := strings.TrimLeft(m[2], "-."); pre != "" {
		name := strings.TrimRight(pre, "0123456789.")
		v.stageNum, _ = strconv.Atoi(strings.TrimLeft(pre[len(name):], "."))
		switch name {
		case "a", "alpha":
			v.stage = 1
		case "b", "beta":
			v.stage = 2
		case "rc":
			v.stage = 3
		default: // ea
			v.stage = 0
		}
	}
	return m[1] + m[2], v, true
}

// compareVersions orders versions: -1 if a is older than b, 1 if newer, 0 if the same.
// A pre-release comes before its release (3.15.0a2 < 3.15.0), after the previous one.
func compareVersions(a, b version) int {
	for i := range max(len(a.parts), len(b.parts)) {
		x, y := at(a.parts, i), at(b.parts, i)
		if x != y {
			return sign(x - y)
		}
	}
	if a.stage != b.stage {
		return sign(a.stage - b.stage)
	}
	return sign(a.stageNum - b.stageNum)
}

func at(parts []int, i int) int {
	if i < len(parts) {
		return parts[i]
	}
	return 0
}

func sign(n int) int {
	switch {
	case n < 0:
		return -1
	case n > 0:
		return 1
	}
	return 0
}
