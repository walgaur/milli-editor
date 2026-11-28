# milli

> nano → micro → **milli**

A local, browser-based code runner. One Go binary serves a fast web editor on `localhost` and runs code with the compilers and interpreters installed on your machine.

- **Runs exactly one file**: the active tab. It is copied alone into a fresh temp directory, so nothing else in your folder is visible to the compiler or the program.
- **Real files on disk**: open any folder, the way VS Code's "Open Folder" works.
- **No AI, no autocomplete, no linting.** Syntax highlighting only.
- Languages: C, C++, Python. Adding one is a single definition (see below).
- Choose your editor in Settings → Editor engine: **Monaco** (VS Code's editor, the default), **CodeMirror 6**, **Ace**, or **Lightweight** (CodeJar + Prism). Only the selected engine is downloaded. Switching keeps open files and unsaved edits; undo history restarts.

## Quick start

```sh
make build          # needs Go 1.25+ and Node 20+
./bin/milli         # same as `milli serve`
# milli running at http://localhost:7070/?token=…
```

Open the printed link. It sets a cookie and redirects to `http://localhost:7070/`, which you can bookmark.

## CLI

| Command | What it does |
|---|---|
| `milli` / `milli serve [--port N] [--web-dir DIR]` | Start the server and print the link |
| `milli url` | Print the link with the token |
| `milli token regenerate` | Create a new token. Old links stop working, even on a running server |
| `milli lang list` | Show each language with installed/missing status and version |
| `milli lang install <id> [-y]` | Install a toolchain with `dnf`/`apt`/`pacman`/`zypper` (via `sudo`), Homebrew or `xcode-select` (macOS), or `winget` (Windows). Prints the command and asks first |
| `milli service install\|uninstall\|start\|stop\|restart\|status` | Run milli in the background as a per-user service (systemd user unit, launchd agent, Windows service) |
| `milli version` | Print the version |

## Where things live

Everything milli stores is in the OS config dir: `~/.config/milli/` on Linux, `~/Library/Application Support/milli/` on macOS, and `%AppData%\milli\` on Windows.

| File | Contents |
|---|---|
| `config.json` | `{ "port": 7070 }` |
| `token` | Access token (mode `0600`) |
| `settings.json` | Editor, per-language flags, limits |
| `state.json` | Last folder, per-file language overrides, panel sizes |

milli never writes into your project folders. Runs use `<os temp>/milli-runs/`, which is cleaned after each run and on startup. On first launch milli opens `~/milli` and creates it if needed.

## Limits

- **No timeout.** A program runs until it ends or you press **Stop**. Stop kills the whole process tree, including during compilation.
- **Memory limit** (default 1024 MB) applies to the program, not the compiler.
  - Linux: polls the summed RSS of the process group via `/proc` every 50 ms.
  - macOS: polls `ps` every 100 ms.
  - Windows: Job Object memory limit.
- **Output cap** (default 2 MB, stdout and stderr combined). Hitting it stops the program; the output so far is returned and marked truncated.

Both limits are set in Settings → Limits.

## Security model

- Listens on `127.0.0.1` only.
- Every `/api/*` call needs the token cookie, which is `HttpOnly` and `SameSite=Strict`.
- The `Host` header must be `localhost:<port>` or `127.0.0.1:<port>`. This blocks DNS rebinding.
- A request that has an `Origin` header must come from milli's own origin.
- File paths are relative to the open folder. Absolute paths, `..` segments and symlinks that resolve outside the folder are rejected.
- The server never runs as root and never handles passwords. Toolchain installs happen only in the CLI.

## Development

```sh
make dev     # Go API on :7070 + Vite on :5173 (proxying /api)
```

To start a dev session:

1. Open the link the Go server prints once. This sets the cookie; cookies are shared across ports.
2. Use `http://localhost:5173` for hot reload.

Other targets:

| Command | What it does |
|---|---|
| `make test` | `go test -race ./...` and the frontend typecheck. Runner integration tests skip any language whose toolchain is missing |
| `make lint` | `gofmt`, `go vet`, and `golangci-lint` if it is installed |
| `make release` | Cross-compile linux/darwin (amd64, arm64) and windows/amd64 with `CGO_ENABLED=0`. Run `make web` first |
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
internal/service/     background service (kardianos/service)
internal/webui/       serves web/dist (embedded or from a folder)
web/                  TypeScript + Vite frontend (no framework)
web/src/engines/      editor engines behind one interface: monaco, codemirror, ace, codejar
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
   - Monaco: import `monaco-editor/languages/definitions/<lang>/register` in [`web/src/engines/monaco.ts`](web/src/engines/monaco.ts).
   - CodeMirror: map the id to a `@codemirror/lang-*` language in `languageExtension` in [`web/src/engines/codemirror.ts`](web/src/engines/codemirror.ts).
   - Ace: import `ace-builds/src-noconflict/mode-<lang>` and map it in `modeFor` in [`web/src/engines/ace.ts`](web/src/engines/ace.ts).
   - Lightweight: import `prismjs/components/prism-<lang>` and allow it in `grammarFor` in [`web/src/engines/codejar.ts`](web/src/engines/codejar.ts).

   A language an engine doesn't know is shown as plain text in that engine.
3. **Icon.** Add an icon badge for it in [`web/src/util/icons.ts`](web/src/util/icons.ts).
4. **Install recipes.** Add an `Install` recipe for each package manager (`dnf`, `apt`, `pacman`, `zypper`, `brew`, `xcode`, `winget`).
5. **Tests.** Run `make test`. The registry tests catch duplicate ids or extensions and missing templates. Add a case to `internal/runner/runner_test.go`.

The Settings modal and the language dropdown pick up new languages automatically.

## Known limitations

These are marked `TODO(spec)` in the code.

- **Windows job assignment:** the process is assigned to its Job Object just after it starts. A program that spawns children in its very first instructions could escape.
- **Windows service account:** Windows services run as LocalSystem (kardianos ignores `UserService` there).
- **Open Folder on Windows:** the dialog does not list drive letters.
- **C/C++ output on Stop:** C stdio is fully buffered when writing to a pipe. Output a C or C++ program printed just before you press Stop may not appear. Python runs unbuffered.
