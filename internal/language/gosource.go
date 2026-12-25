package language

import (
	"path/filepath"
	"strings"
)

// goSource gives a file a name `go build` takes: it leaves out tests (x_test.go) and files
// starting with "_" or ".".
func goSource(fileName, _ string) Source {
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	if strings.HasSuffix(stem, "_test") || strings.HasPrefix(stem, "_") || strings.HasPrefix(stem, ".") {
		stem = "main"
	}
	return Source{FileName: stem + ".go"}
}
