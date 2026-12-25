//go:build !linux

package fonts

// systemFontDirs: where fonts are installed is only known for Linux (fontconfig's folders,
// dirs_linux.go); elsewhere the pickers list only the fonts Milli brings.
func systemFontDirs() []string { return nil }
