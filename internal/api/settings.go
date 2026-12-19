package api

// Settings is the settings document: GET and PUT /settings, and the file settings.toml.
type Settings struct {
	Editor    EditorSettings              `json:"editor" toml:"editor"`
	Languages map[string]LanguageSettings `json:"languages" toml:"languages" comment:"Per language: flags; paths (programs you added); program (the version picked, \"\" = the latest);\nskip (folders or patterns, like */uv/*, whose versions aren't listed)."`
	Limits    LimitSettings               `json:"limits" toml:"limits"`
	Terminal  TerminalSettings            `json:"terminal" toml:"terminal"`
	Access    AccessSettings              `json:"access" toml:"access"`
	// Keybindings overrides default shortcuts: action id → key combo such as "Mod+Shift+K".
	// "Mod" is Ctrl (Cmd in a browser on a Mac); an empty combo unbinds the action. Defaults live with
	// the action list in the frontend.
	Keybindings map[string]string `json:"keybindings" toml:"keybindings" comment:"Shortcuts you changed: action = \"Mod+Shift+K\" (Mod is Ctrl, ⌘ on a Mac; \"\" removes the shortcut)."`
	// Version names the content of settings.toml these settings were read from ("none":
	// there is no file). A page sends it back when saving; if the file changed meanwhile
	// (edited by hand, or saved from another page) the save is refused with a conflict, so
	// the page can re-apply its change on top instead of overwriting the other one. Not
	// part of the file.
	Version string `json:"version,omitempty" toml:"-"`
}

// EditorSettings configure the editor (whichever engine) and the app's look.
type EditorSettings struct {
	FontSize int    `json:"fontSize" toml:"font_size" comment:"8 to 32"`        // 8–32
	Theme    string `json:"theme" toml:"theme" comment:"\"dark\" or \"light\""` // "light" | "dark"
	// ColorThemes holds each engine's two colour themes: engine id → the one used while Theme
	// is dark and the one used while it's light. The whole app follows the one in use. Each
	// engine has its own themes (the frontend owns the catalogs); a missing one or "default"
	// is the engine's own for that mode.
	ColorThemes map[string]ThemePair `json:"colorThemes" toml:"themes" comment:"Colour themes of each editor engine: dark (used while Milli is dark) and light; \"default\" or none = the engine's own."`
	// OldColorThemes is the one theme per engine of settings.toml before theme pairs (Milli
	// 0.0.7-rc.6 and older): read, made into ColorThemes, and never written again.
	OldColorThemes map[string]string `json:"-" toml:"color_themes,omitempty"`
	WordWrap       bool              `json:"wordWrap" toml:"word_wrap"`
	TabSize        int               `json:"tabSize" toml:"tab_size" comment:"2, 4 or 8"`                          // 2 | 4 | 8
	Engine         string            `json:"engine" toml:"engine" comment:"\"monaco\", \"codemirror\" or \"ace\""` // "monaco" | "codemirror" | "ace"
	// SmoothCaret animates cursor movement (engines with a custom-drawn caret only).
	SmoothCaret bool `json:"smoothCaret" toml:"smooth_caret"`
	Minimap     bool `json:"minimap" toml:"minimap"`
	// FontFamily is an installed font family (from GET /fonts); "" = the system monospace font.
	FontFamily string `json:"fontFamily" toml:"font_family" comment:"An installed font; \"\" = the system's monospace font"`
	// ShowSystemUsage shows the machine's CPU and memory use, the open folder's size and
	// the running program's usage in the status bar.
	ShowSystemUsage bool `json:"showSystemUsage" toml:"show_system_usage"`
	// GitChanges marks files changed since the last commit in the explorer (in a git
	// repository) and offers Show Changes.
	GitChanges bool `json:"gitChanges" toml:"git_changes"`
	// Accent colours Run, the active tab, selection and focus; lighter and darker shades
	// are worked out from it for each theme.
	Accent string `json:"accent" toml:"accent" comment:"Accent colour, as #rrggbb"`
	// StatusBarHidden lists the status bar items turned off (right-click the status bar).
	// Items not listed show, so new ones appear by default. System usage has its own switch.
	StatusBarHidden []string `json:"statusBarHidden" toml:"status_bar_hidden" comment:"Status bar items to hide: save, cursor, indent, runs, engine, colors, theme, font-size"`
	// UIFont is the font of the app itself (menus, panels, buttons); "" = Inter, built in.
	UIFont string `json:"uiFont" toml:"ui_font" comment:"Font for the app itself; \"\" = Inter (built in)"`
	// UIFontSize is the app's text size in px (9–28): menus, panels, buttons, tabs. The
	// editor and the terminal have their own.
	UIFontSize int `json:"uiFontSize" toml:"ui_font_size" comment:"Text size of the app itself (not the editor or terminal), 9 to 28"`
	// AutoSave saves edited files by themselves: "off", "delay" (AutoSaveDelay after the
	// last change) or "focus" (when another file, tab or window is chosen).
	AutoSave string `json:"autoSave" toml:"auto_save" comment:"\"off\", \"delay\" (a moment after you stop typing) or \"focus\" (when you switch to another file or window)"`
	// AutoSaveDelay is how long after the last change "delay" saves, in milliseconds.
	AutoSaveDelay int `json:"autoSaveDelay" toml:"auto_save_delay" comment:"With \"delay\": milliseconds after the last change, 100 to 10000"`
}

// ThemePair is an editor engine's two colour themes.
type ThemePair struct {
	Dark  string `json:"dark" toml:"dark,omitempty"`
	Light string `json:"light" toml:"light,omitempty"`
}

// LanguageSettings hold per-language user settings.
type LanguageSettings struct {
	Flags string `json:"flags" toml:"flags"`
	// Paths are compilers or interpreters the user added, listed with the ones milli finds:
	// each one program, a full path ("/opt/jdk-25/bin/java", "~/venvs/ml/bin/python") or a
	// name on PATH ("python3.12").
	Paths []string `json:"paths,omitempty" toml:"paths,omitempty"`
	// Program is the version picked in the top bar (a version's id); "" uses the latest.
	Program string `json:"program,omitempty" toml:"program,omitempty"`
	// Skip are folders not to look in: programs found inside them (or linking into them)
	// aren't listed ("~/.local/share/uv"). The user's own paths are always listed.
	Skip []string `json:"skip,omitempty" toml:"skip,omitempty"`
}

// TerminalSettings configure the built-in terminal.
type TerminalSettings struct {
	Enabled bool `json:"enabled" toml:"enabled"`
	// AllowRemote lets the terminal work in a browser on another machine (or through a
	// reverse proxy). Off by default: a terminal is a shell on this machine.
	AllowRemote bool `json:"allowRemote" toml:"allow_remote" comment:"Allow the terminal in browsers on other machines (or through a reverse proxy)"`
	// Mode is where it opens: "dropdown" slides down over the editor, "panel" sits below it.
	Mode string `json:"mode" toml:"mode" comment:"\"dropdown\" (slides down over the editor) or \"panel\" (below the editor)"`
	// Shell is the program (and arguments) to run; "" = the login shell ($SHELL).
	Shell string `json:"shell" toml:"shell" comment:"\"\" = your login shell ($SHELL)"`
	// FontFamily is the terminal's own font (an installed family); "" = the system monospace font.
	FontFamily string `json:"fontFamily" toml:"font_family" comment:"An installed font; \"\" = the system's monospace font"`
	// FontSize is 8–32, the terminal's own (zooming the editor doesn't change it).
	FontSize int `json:"fontSize" toml:"font_size" comment:"8 to 32"`
	// ColorTheme is "editor" (the editor's colours) or a terminal palette id.
	ColorTheme   string `json:"colorTheme" toml:"color_theme" comment:"\"editor\" matches the editor, or a palette: one-dark, dracula, solarized-dark, solarized-light, gruvbox-dark, nord, tokyo-night, github-light"`
	CursorStyle  string `json:"cursorStyle" toml:"cursor_style" comment:"\"block\", \"bar\" or \"underline\""`
	CursorBlink  bool   `json:"cursorBlink" toml:"cursor_blink"`
	CopyOnSelect bool   `json:"copyOnSelect" toml:"copy_on_select"`
	// Scrollback is how many lines each terminal keeps.
	Scrollback int `json:"scrollback" toml:"scrollback" comment:"lines kept per terminal, 500 to 100000"`
}

// AccessSettings configure signing in.
type AccessSettings struct {
	// SignOutAfter is how many minutes without typing, clicking or scrolling sign the
	// browser out, when Milli has a password.
	SignOutAfter int `json:"signOutAfter" toml:"sign_out_after" comment:"With a password: minutes without use before Milli signs you out, 5 to 1440"`
}

// LimitSettings hold run limits.
type LimitSettings struct {
	MemoryLimitMB int `json:"memoryLimitMB" toml:"memory_limit_mb" comment:"16 to 1048576"`
	OutputLimitMB int `json:"outputLimitMB" toml:"output_limit_mb" comment:"stdout and stderr together, 1 to 1024"`
}
