# Milli editor

> nano → micro → **milli**

**A scratchpad for people who still write code.** Write a few lines, run them. Your file runs as itself, everything stays on your machine, and nothing writes the code for you.

![Milli running a C++ file](site/images/editor-dark.webp)

## Why

**Built with AI, to keep you irreplaceable by AI.** AI writes more of the world's code every day. Here, you write yours.

- **Every file is a program.** Name it anything, keep as many as you want. Hit Run and the file in front of you runs. No project, no setup, no main file.
- **Remember the joy.** Haven't written a loop by hand in months? Write one here. The syntax comes back, and so does the fun.
- **Nothing extra.** No AI, no autocomplete, no linting, no formatting. Just you, your code and a Run button.

A scratchpad, not an IDE. Local, not cloud. You write every line.

## Install

Linux (x86-64, ARM64). Download from [Releases](https://github.com/walgaur/milli-editor/releases/latest), then:

```sh
sudo dnf install ./milli-*.rpm     # Fedora, RHEL
sudo apt install ./milli_*.deb     # Ubuntu, Debian
tar -xzf milli_*.tar.gz            # any Linux: then run ./milli
```

Languages: C, C++, Python. More are planned. On Windows, use WSL2.

## Run it

**In a terminal:** run `milli` and open the link it prints. Ctrl+C stops it.

**In the background:** run Milli as a service. It starts by itself every time you log in.

```sh
milli service install   # once: start at every login
milli service start     # start it now
milli url               # print the link to open
milli service stop      # stop it
```

`milli service status` shows whether it's running; `milli service uninstall` removes the service.

## Features

- **Runs exactly one file**: the active tab. It is copied alone into a fresh temp directory, so nothing else in your folder is visible to the compiler or the program.
- **Real files on disk**: open any folder, the way VS Code's "Open Folder" works (a git repository is just a folder).
- **Where files are saved is always visible**: the explorer shows the folder's name and path (`~/code/dsa`; click the path to copy it), hovering a tab shows the file's full path, and the folder menu (click the folder name) has Open Folder, recent folders, Copy Path and Open in File Manager. Right-click a file for Copy Path / Open in File Manager.
- **Duplicate** (right-click a file or folder): makes `bfs_copy.cpp` (then `bfs_copy2.cpp`, …) or `graphs_copy/` next to the original, with the same file names inside a folder. The copy opens with its name ready to edit (Escape keeps `_copy`). Test cases and language choices are copied too, and an open file with unsaved edits is copied as shown in the editor. Nothing existing is ever overwritten.
- **Startup:** milli reopens the last folder. With none (first launch, or it was moved or deleted), it asks where to save: **choose a folder** (or create one), or **continue without a folder**.
- **Temporary files** (no folder): files live in a private folder in the OS temp directory. They survive page reloads but are **deleted when milli stops**; the explorer says so. **Save to a Folder…** moves them into a folder you pick (asking before replacing files there) and milli keeps saving there.
- **No AI, no autocomplete, no linting.** Syntax highlighting only.
- Languages: C, C++, Python. Adding one is a single definition (see below).
- Choose your editor in Settings → Editor → Editor engine: **Monaco** (VS Code's editor, the default), **CodeMirror 6**, **Ace**, or **Lightweight** ([prism-code-editor](https://github.com/FIameCaster/prism-code-editor): typing goes into a native textarea, the fastest feel for typical snippets; it re-highlights the whole file per keystroke, so it slows down past ~1,000 lines). Only the selected engine is downloaded. Switching keeps open files and unsaved edits; undo history restarts. Settings → Editor → **Smooth caret** animates the cursor in Monaco, CodeMirror and Ace.

## Editing

- **Font size:** Ctrl+scroll (or pinch) over the editor, or Ctrl+= / Ctrl+- / Ctrl+0.
- **Lines:** Alt+↑/↓ moves a line, Alt+Shift+↑/↓ copies it, Ctrl+Shift+K deletes it, Ctrl+/ toggles a comment.
- **Multiple cursors:** Ctrl+click, Ctrl+Alt+↑/↓ adds a cursor above or below, Ctrl+D adds the next occurrence, Ctrl+Shift+L selects all occurrences. Not available in the Lightweight engine (a native textarea has one cursor).
- **Shortcuts are configurable** in Settings → Keyboard and work the same in every engine (in a browser on a Mac, Ctrl is ⌘).
- **Go to file** (`Ctrl+P`): find a file in the open folder by name and open it. Type part of the name (`bfs`; letters in order also match: `bfsit` finds `bfs_iterative.cpp`). Put a folder first to search only inside it: `hello/test` looks for `test` under `hello/` and its subfolders, `hello/` lists it (folder names ignore case). With nothing typed, recently opened files come first. `.git`, `node_modules`, `__pycache__`, virtual environments and the like are skipped; very large folders list the first 20,000 files.
- **Quick settings** (`Ctrl+Shift+P`): a small search box at the top, like VS Code's command palette. Type to find a setting (loose matching: "wwr" finds Word wrap); Enter toggles a switch, opens the values of a choice (theme, color theme, font, editor engine, tab size) or takes a number (font size, limits). Escape goes back a step, then closes. **`Ctrl+,`** opens the full Settings with its search box ready. Both shortcuts can be changed in Settings → Keyboard.
- **Status bar** (bottom): save state, cursor position (click: go to line) and tab size on the left; editor engine, color theme, light/dark and font size on the right. Everything there is also in Settings.
- **Settings** has tabs across the top (Appearance, Editor, Running, Languages, Keyboard, General) and a search box at the top right that finds settings, including shortcuts, across all tabs. It reopens on the last tab; **Reset this tab** resets only that tab, and General → Reset All resets everything.
- **System usage** (status bar, on by default): live CPU (with a one-minute sparkline) and memory use of the machine milli runs on, and **DISK**: the size of the open folder (its files added up, symlinks not followed; measured in the background every 5 s, shown as “≥” when a huge folder can't be measured within 3 s). Click for details. Turn it off in Settings → General → System usage (or from the details panel). CPU and memory are sampled every 2 s, only while a milli tab is open and visible. API: `GET /api/v1/system` (one sample), `GET /api/v1/system/events` (SSE).
- **Running programs** (status bar, shown while anything runs): `▶ solve.py 0:12`, or `▶ 3 running`. Click for every program running on this milli, from every browser tab: file, folder, which tab started it, run time, CPU and memory against the limit, and a **Stop** button (it can stop runs started in other tabs).
- **Font:** Settings → Appearance → Font lists the fonts installed on your computer (milli's server reads the OS font folders), monospaced ones by default; search to narrow the list. The font is used for the editor, STDIN and the output.
- **Live preview:** moving through color themes, Light/Dark or fonts with the arrow keys (or hovering in the status bar menu) shows each one in the editor right away, in quick settings, the status bar's color theme menu and Settings → Font. Enter or click keeps it; Escape or closing puts the saved one back. Nothing is saved while previewing.
- **Color themes are per engine** (status bar or Settings → Appearance → Color theme lists only the current engine's themes; each engine remembers its own choice). **Default** follows the Light/Dark switch.
  - **Monaco** colors code exactly like VS Code: it runs VS Code's own TextMate grammars (C, C++, Python) with `vscode-textmate` + the oniguruma regex engine, and uses VS Code's built-in themes (Dark/Light 2026, Modern, +, Visual Studio, High Contrast), copied from VS Code 1.143 (see [`web/src/engines/vscode/NOTICE.md`](web/src/engines/vscode/NOTICE.md)). Bracket pairs are colored, as in VS Code. Default = Dark 2026 / Light 2026. Coloring from language-server extensions (semantic highlighting) isn't reproduced.
  - **Ace:** all 48 of its bundled themes (Default = One Dark / Chrome).
  - **CodeMirror:** One Dark plus the [@uiw theme pack](https://github.com/uiwjs/react-codemirror/tree/master/themes) (Default = milli's look).
  - **Lightweight:** prism-code-editor's 14 bundled themes (Default = VS Code Dark / Light).
  - Themes load on demand, so unused ones cost nothing.
- **Minimap:** Settings → Editor → Minimap. Monaco uses its built-in one; the other engines get milli's own (click or drag to scroll).

## Running

Run saves the file first (if it has unsaved changes), then compiles and runs it.

**Every file runs on its own.** Each open file has its own STDIN, output and Console, and switching files shows that file's. Several files can run at the same time: up to **7 per browser tab** (20 in all tabs together); a running file's tab shows a spinner, and Run/Stop is always about the file you are looking at. Closing a file's tab stops its program, and closing or reloading the browser tab stops all of its programs. STDIN and output last while the page is open; test cases are kept (see below).

The right panel has two tabs, like OneCompiler. The tab you're on when you press Run decides how the program gets its input:

- **I/O** (default): what you type in **STDIN** is the program's entire input; STDOUT is read-only. Empty STDIN means the program gets end-of-input at once (`input()` raises `EOFError`).
- **Console**: a simple terminal. Type into the line under the output while the program runs and press Enter; **EOF** (or Ctrl+D) ends input. Click anywhere in the console to type.

### Test cases

Turn on **Test cases** (the switch at the top of the I/O tab, or Settings → Running) to give a file several inputs, like LeetCode. Each case has an input and an optional **expected output**, side by side (stacked when the panel is narrow):

- **Run** (Ctrl+Enter) compiles once and runs every case in order; ▶ in the INPUT header runs only the shown case. A failing case doesn't stop the others; Stop does.
- Case tabs show the result: passed (green), wrong answer or error (red), ran without an expected output (green ring). The summary reads e.g. `2/3 passed · max 41 ms`.
- **Comparison** works like a judge: line by line, ignoring `\r`, spaces/tabs at the end of a line and empty lines at the very end. A wrong answer says where (`Line 3 differs: expected “5”, got “4”.`), marks the differing lines in both the output (red) and the expected output (green), and underlines the differing part of the first one. Editing the expected output re-checks without running again.
- Cases belong to the file and are kept in milli's data folder (`~/.local/share/milli/cases/`), never in your project. They survive closing the file, reloads and restarts, follow renames and moves, and are deleted with the file (temporary files' cases when milli stops).
- Limits: 50 cases per file, 500 KB per case (input and expected output together). Switching test cases off keeps them; the first time a file shows test cases, Case 1 starts with the STDIN text.
- Right-click a case tab (or ⋯) to run, duplicate or delete it.

In both tabs output **streams live** (stderr in red), and each tab keeps its own last output. C/C++ stdout is line-buffered in every run so output appears line by line; Console runs are fully unbuffered so prompts without a newline (`printf("n: ")`) appear before the program waits. milli does this by compiling in a tiny helper file, so your source is unchanged. C++ that calls `sync_with_stdio(false)` keeps its fast buffer in I/O runs; print `std::endl` or `std::flush` to see that output immediately.

API: `POST /api/v1/run/start` (with the page's `client` id) starts a run and returns its `id`; the run's events arrive on the page's one event stream, `GET /api/v1/events?client=…&system=0|1`, as `run` events (next to `fs`, `runs` and `system` events). One connection per page matters: browsers allow only 6 connections to an `http://` server, shared by all tabs. `POST /api/v1/run/{id}/stop` stops a run from any tab; `POST /api/v1/pages/{client}/close` stops a page's runs as it unloads (a page whose stream stays disconnected for 5 s is treated the same); `GET /api/v1/runs` lists the runs in progress. `POST /api/v1/run/stream` (one request per run) answers with newline-delimited JSON events (`started`, `phase`, `output`, `result`; with `"cases": [...]` also `caseStart` and `caseResult`, and output events carry `case`); `POST /api/v1/run/{id}/stdin` with `{"data": "...", "eof": false}` sends input to Console runs. `POST /api/v1/run` still returns everything at once.

## Build from source

```sh
make build          # needs Go 1.25+ and Node 20+
./bin/milli         # same as `milli serve`
```

## CLI

`milli` prints a link with an access token. Opening it sets a cookie and redirects to `http://localhost:7070/`, which you can bookmark.

**One milli per user.** Starting a second one (from any milli binary) prints the running one's link and stops; close the first one before starting another. milli never changes port by itself: if another program has the port, it says so and suggests a free one. Then start it with `milli serve --port N`, or set `"port"` in `config.json` to always use it.

| Command | What it does |
|---|---|
| `milli` / `milli serve [--port N] [--web-dir DIR]` | Start the server and print the link |
| `milli url` | Print the link with the token (the running milli's port, even if it was started with `--port`) |
| `milli token regenerate` | Create a new token. Old links stop working, even on a running server |
| `milli lang list` | Show each language with installed/missing status and version |
| `milli lang install <id> [-y]` | Install a toolchain with `dnf`/`apt`/`pacman`/`zypper` (via `sudo`). Prints the command and asks first |
| `milli service install\|uninstall\|start\|stop\|restart\|status` | Run milli in the background as a systemd user service (`~/.config/systemd/user/milli.service`, started with your session; it keeps the `PATH` it was installed from) |
| `milli version` | Print the version |

## Where things live

milli keeps its files in three places (it uses no cache folder). Each follows a standard environment variable, so you can move it:

| What | Where | Moved by |
|---|---|---|
| Settings, token, state | `~/.config/milli/` | `XDG_CONFIG_HOME` |
| Test cases | `~/.local/share/milli/cases/` | `XDG_DATA_HOME` |
| Runs and temporary files | `/tmp/milli-runs/`, `/tmp/milli-temp-*/` | `TMPDIR` |

For example, `mkdir -p ~/milli-tmp && TMPDIR=~/milli-tmp milli` puts runs and temporary files in `~/milli-tmp` (the folder must exist; useful if `/tmp` is small: on Fedora it lives in RAM). The XDG variables affect every program that uses them, so set them only for milli, the same way. For the background service, add the variable to `~/.config/systemd/user/milli.service` under `[Service]` (for example `Environment=TMPDIR=/home/you/milli-tmp`), then run `systemctl --user daemon-reload` and `milli service restart`. Running `milli service install` again rewrites that file, so add the line again afterwards.

In `~/.config/milli/`:

| File | Contents |
|---|---|
| `config.json` | `{ "port": 7070 }` |
| `token` | Access token (mode `0600`) |
| `milli.lock` | Held while milli runs; records its PID and port |
| `settings.json` | Editor, per-language flags, limits |
| `state.json` | Last folder (empty = temporary files), recent folders, per-file language overrides, panel sizes, test case mode |

milli writes into your folder only what you create or save in it. Runs use `<os temp>/milli-runs/`, which is cleaned after each run and on startup. Temporary files use `<os temp>/milli-temp-*/` (mode `0700`), deleted when milli stops; leftovers from a crash are removed at the next start.

## Limits

- **No timeout.** A program runs until it ends or you press **Stop**. Stop kills the whole process tree, including during compilation.
- **Memory limit** (default 1024 MB) applies to the program, not the compiler.
  It polls the summed RSS of the process group via `/proc` every 50 ms.
- **Output cap** (default 2 MB, stdout and stderr combined). Hitting it stops the program; the output so far is returned and marked truncated.

Both limits are set in Settings → Running.

## Security model

- Listens on `127.0.0.1` only.
- Every `/api/*` call needs the token cookie, which is `HttpOnly` and `SameSite=Strict`.
- The `Host` header must be `localhost:<port>` or `127.0.0.1:<port>`. This blocks DNS rebinding.
- A request that has an `Origin` header must come from milli's own origin.
- File paths are relative to the open folder. Absolute paths, `..` segments and symlinks that resolve outside the folder are rejected.
- The server never runs as root and never handles passwords. Toolchain installs happen only in the CLI.

## Development

```sh
make dev     # Go API on :7070 (auto-rebuilt on .go changes) + Vite on :5173 (hot reload, proxying /api)
```

To start a dev session:

1. Open the link the Go server prints once. This sets the cookie; cookies are shared across ports.
2. Use `http://localhost:5173` for hot reload.

Other targets:

| Command | What it does |
|---|---|
| `make test` | `go test -race ./...` and the frontend typecheck. Runner integration tests skip any language whose toolchain is missing |
| `make lint` | `gofmt`, `go vet`, and `golangci-lint` if it is installed |
| `make release` | Build linux/amd64 and linux/arm64 with `CGO_ENABLED=0`. Run `make web` first |
| `milli serve --web-dir web/dist` | Serve the frontend from a folder instead of the embedded copy. Also available as `MILLI_WEB_DIR`, e.g. for distro packaging in `/usr/share/milli` |

### Layout

```
cmd/milli/            main: wires everything, nothing else
internal/api/         JSON request/response shapes (mirrored in web/src/api/types.ts)
internal/cli/         cobra commands
internal/server/      HTTP server, routing, middleware, thin handlers
internal/language/    language definitions + registry + command templates
internal/toolchain/   toolchain detection, install recipes, language catalog
internal/runner/      run pipeline, RunMode (SingleFileMode), OutputSink, limits
internal/process/     OS-specific process trees + memory limiting (build tags)
internal/workspace/   open folder, file ops, path safety, browse, fsnotify watcher
internal/settings/    config dir, settings/state/token persistence
internal/service/     background service (systemd user unit)
internal/webui/       serves web/dist (embedded or from a folder)
web/                  TypeScript + Vite frontend (no framework)
web/src/engines/      editor engines behind one interface: monaco, codemirror, ace, prism
```

### Extension points

These are designed in but not built yet.

- **Project/multi-file runs:** implement `runner.RunMode`. `SingleFileMode` is the only mode today.
- **Live output:** implement `runner.OutputSink` and add an SSE or WebSocket endpoint. `Runner.Run` already writes output through the sink as it is produced.
- **More languages:** add definitions only (see the checklist below).
- **More editor engines:** implement `EditorEngine` in a new `web/src/engines/<name>.ts`, add a case to `loadEngine`, and add the id to `EDITOR_ENGINES` (frontend) and `engines` in `internal/settings/defaults.go`.

## Adding a language

1. **Definition.** Add one `Definition` to [`internal/language/definitions.go`](internal/language/definitions.go):
   - `id`, `name`, `extensions`, `monacoId`, `kind`, `defaultFlags`.
   - Command templates (argument arrays). The placeholders are:
     - `{tool}`: the detected toolchain command, e.g. `g++` or `py -3`.
     - `{flags}`: the user's flags.
     - `{src}`: the source file.
     - `{out}`: the compiled executable.
   - `Detect` candidates. Each candidate can be limited to certain OSes.
   - Optional `Env` variables.
2. **Highlighting.** `monacoId` is the highlight id every engine receives. If a grammar isn't bundled yet, register it in each engine:
   - Monaco: copy VS Code's grammar (`extensions/<lang>/syntaxes/*.tmLanguage.json`) into `web/src/engines/vscode/grammars/`, then add it to `GRAMMAR_FILES`, `LANGUAGE_SCOPES` and `LANGUAGES` in [`web/src/engines/vscode/textmate.ts`](web/src/engines/vscode/textmate.ts).
   - CodeMirror: map the id to a `@codemirror/lang-*` language in `languageExtension` in [`web/src/engines/codemirror.ts`](web/src/engines/codemirror.ts).
   - Ace: import `ace-builds/src-noconflict/mode-<lang>` and map it in `modeFor` in [`web/src/engines/ace.ts`](web/src/engines/ace.ts).
   - Lightweight: import `prism-code-editor/prism/languages/<lang>` (and `prism-code-editor/languages/<lang>` for comment/indent behavior) and allow it in `languageFor` in [`web/src/engines/prism.ts`](web/src/engines/prism.ts).

   A language an engine doesn't know is shown as plain text in that engine.
3. **Icon.** Add an icon badge for it in [`web/src/util/icons.ts`](web/src/util/icons.ts).
4. **Install recipes.** Add an `Install` recipe for each package manager (`dnf`, `apt`, `pacman`, `zypper`).
5. **Tests.** Run `make test`. The registry tests catch duplicate ids or extensions and missing templates. Add a case to `internal/runner/runner_test.go`.

The Settings modal and the language dropdown pick up new languages automatically.

## Known limitations

These are marked `TODO(spec)` in the code.

- **stdout/stderr order:** they are separate pipes, so a stdout line and a stderr line written within about a millisecond of each other may show in either order. Each stream's own order is always kept.

## License

MIT. See [LICENSE](LICENSE).
