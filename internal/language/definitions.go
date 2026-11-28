package language

var versionFlag = []string{"--version"}

// Definitions returns every built-in language definition.
// This is the single place where languages are described.
func Definitions() []Definition {
	return []Definition{
		{
			ID:           "c",
			Name:         "C",
			Extensions:   []string{".c", ".h"},
			MonacoID:     "c",
			Kind:         Compiled,
			DefaultFlags: "-std=c17 -O2 -Wall",
			Compile:      []string{PlaceholderTool, PlaceholderFlags, "-x", "c", PlaceholderSrc, "-o", PlaceholderOut},
			Run:          []string{PlaceholderOut},
			Detect: []Candidate{
				{Command: []string{"gcc"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "gcc"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "gcc"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "gcc"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "gcc"}},
				{Manager: "xcode", Command: []string{"xcode-select", "--install"}},
				{Manager: "winget", Command: []string{"winget", "install", "-e", "--id", "BrechtSanders.WinLibs.POSIX.UCRT"}},
			},
		},
		{
			ID:           "cpp",
			Name:         "C++",
			Extensions:   []string{".cpp", ".cc", ".cxx", ".c++", ".hpp", ".hh", ".hxx"},
			MonacoID:     "cpp",
			Kind:         Compiled,
			DefaultFlags: "-std=c++17 -O2 -Wall",
			Compile:      []string{PlaceholderTool, PlaceholderFlags, "-x", "c++", PlaceholderSrc, "-o", PlaceholderOut},
			Run:          []string{PlaceholderOut},
			Detect: []Candidate{
				{Command: []string{"g++"}, VersionArgs: versionFlag},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "gcc-c++"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "g++"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "gcc"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "gcc-c++"}},
				{Manager: "xcode", Command: []string{"xcode-select", "--install"}},
				{Manager: "winget", Command: []string{"winget", "install", "-e", "--id", "BrechtSanders.WinLibs.POSIX.UCRT"}},
			},
		},
		{
			ID:           "python",
			Name:         "Python",
			Extensions:   []string{".py", ".pyw"},
			MonacoID:     "python",
			Kind:         Interpreted,
			DefaultFlags: "",
			Run:          []string{PlaceholderTool, PlaceholderFlags, PlaceholderSrc},
			// Unbuffered output so a stopped or killed program still shows what it printed.
			Env: []string{"PYTHONUNBUFFERED=1", "PYTHONDONTWRITEBYTECODE=1"},
			Detect: []Candidate{
				{Command: []string{"python3"}, VersionArgs: versionFlag, OS: []string{"linux", "darwin", "freebsd"}},
				{Command: []string{"py", "-3"}, VersionArgs: versionFlag, OS: []string{"windows"}},
				{Command: []string{"python"}, VersionArgs: versionFlag},
				{Command: []string{"python3"}, VersionArgs: versionFlag, OS: []string{"windows"}},
			},
			Install: []InstallRecipe{
				{Manager: "dnf", Command: []string{"dnf", "install", "-y", "python3"}},
				{Manager: "apt", Command: []string{"apt-get", "install", "-y", "python3"}},
				{Manager: "pacman", Command: []string{"pacman", "-S", "--needed", "python"}},
				{Manager: "zypper", Command: []string{"zypper", "install", "-y", "python3"}},
				{Manager: "brew", Command: []string{"brew", "install", "python"}},
				{Manager: "winget", Command: []string{"winget", "install", "-e", "--id", "Python.Python.3.13"}},
			},
		},
	}
}
