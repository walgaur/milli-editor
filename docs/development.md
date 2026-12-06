# Developing Milli

## Build from source

Needs Go 1.27+ and Node 20+.

```sh
make build          # frontend + a self-contained binary at bin/milli
./bin/milli
```

| Command | What it does |
|---|---|
| `make dev` | Go API on :7070 (rebuilt on `.go` changes) + Vite on :5173 (hot reload). Open the link the Go server prints once (it sets the cookie), then use `http://localhost:5173` |
| `make test` | `go test -race ./...` and the frontend typecheck. Runner tests skip languages whose compiler is missing |
| `make lint` | `gofmt`, `go vet`, and `golangci-lint` if installed |
| `make release` | Static linux/amd64 and linux/arm64 binaries (run `make web` first) |
| `make snapshot` | Full local dry run of a GitHub release (binaries, `.tar.gz`, `.rpm`, `.deb`) into `dist/`. Needs [goreleaser](https://goreleaser.com/install/) |

`milli serve --web-dir web/dist` (or `MILLI_WEB_DIR`) serves the frontend from a folder instead of the embedded copy.

## Releasing

Push a version tag; GitHub Actions tests, builds and creates a **draft** release with the `.rpm`, `.deb` and `.tar.gz` files and notes from the commit messages (`add …` → Features, `fix …` → Bug fixes). Add highlights, then publish.

```sh
git tag -s v0.1.0 -m "Milli v0.1.0: …"
git push origin v0.1.0
```

## Layout

```
cmd/milli/            main: wires everything, nothing else
internal/api/         JSON request/response shapes (mirrored in web/src/api/types.ts)
internal/cli/         cobra commands
internal/server/      HTTP server, routing, middleware, thin handlers
internal/language/    language definitions, registry, command templates
internal/toolchain/   compiler/interpreter detection (usual program or the user's path), language catalog
internal/runner/      run pipeline, run modes, output sink, limits
internal/process/     process trees and memory limiting (Linux)
internal/workspace/   open folder, file operations, path safety, file watcher
internal/settings/    config folder, settings/state/token
internal/testcases/   per-file test cases (data folder)
internal/instance/    one Milli per user (lock file)
internal/service/     background service (systemd user unit)
internal/tray/        top bar icon (StatusNotifierItem over D-Bus), `milli tray`
internal/webui/       serves web/dist (embedded or from a folder)
web/                  TypeScript + Vite frontend (no framework)
web/src/engines/      editor engines behind one interface: monaco, codemirror, ace, prism
site/                 project page (GitHub Pages)
assets/icons/         app icon (SVG, PNG sizes, symbolic), tray icon SVG: an M held by a text cursor
scripts/make-logo.py  draws the logo from Inter's letters: web/src/util/logoArt.ts, the favicon, the SVGs
scripts/make-icons.sh renders the PNG icons (app and tray) from SVG: `make icons`
```

## Adding a language

1. **Definition.** Add a `Definition` to [`internal/language/definitions.go`](../internal/language/definitions.go): `id`, `name`, `extensions`, `monacoId`, `kind`, `defaultFlags`, the compile/run command templates, `Detect` candidates and optional `Env` and `ToolNoun` (what to call it when missing, e.g. "JDK"). Milli doesn't install compilers, so there's nothing per distro. Placeholders: `{tool}` (the detected command, e.g. `g++`), `{flags}`, `{src}`, `{out}`.
2. **Highlighting.** `monacoId` is passed to every engine. If an engine doesn't know the language yet, it shows plain text until you register it:
   - Monaco: copy VS Code's grammar into `web/src/engines/vscode/grammars/`, then add it in [`textmate.ts`](../web/src/engines/vscode/textmate.ts).
   - CodeMirror: map it in `languageExtension` in [`codemirror.ts`](../web/src/engines/codemirror.ts).
   - Ace: import its mode and map it in `modeFor` in [`ace.ts`](../web/src/engines/ace.ts).
   - Lightweight: import its prism grammar and allow it in `languageFor` in [`prism.ts`](../web/src/engines/prism.ts).
3. **Icon** in [`web/src/util/icons.ts`](../web/src/util/icons.ts).
4. **Tests.** `make test` catches duplicate ids, extensions and missing templates. Add a case to `internal/runner/runner_test.go`.

Settings and the language picker pick up new languages automatically.

## Extension points

Designed in, not built yet:

- **Project / multi-file runs:** implement `runner.RunMode` (`SingleFileMode` is the only one today).
- **More editor engines:** implement `EditorEngine` in `web/src/engines/<name>.ts`, add it to `loadEngine`, `EDITOR_ENGINES` and `engines` in `internal/settings/defaults.go`.

## Security model

- Listens on `127.0.0.1` unless `--host` says otherwise ([remote access](guide.md#remote-access)); then it warns at startup when reachable over plain HTTP.
- Every `/api/*` call needs the token cookie (`HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS). The token is 192 random bits.
- On localhost, the `Host` header must be `localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>` or the `--public-url` host (blocks DNS rebinding). Listening beyond localhost accepts any Host, since users reach it by IP or domain.
- A request with an `Origin` must come from the page's own address (its `Host`, or the public URL).
- File paths are relative to the open folder; absolute paths, `..` and symlinks that lead outside it are rejected.
- The server never runs as root and never handles passwords; compiler installs happen only in the CLI.

## How runs work

- Each run copies the file alone into a fresh folder under `$TMPDIR/milli-runs/`, cleaned afterwards and at startup.
- C/C++ are compiled with a tiny helper file that makes stdout line-buffered (unbuffered in the console), so your source is unchanged.
- The memory limit is enforced by polling the process group's total RSS via `/proc` every 50 ms.

## API notes

- `POST /api/v1/run/start` (with the page's `client` id) starts a run and returns its `id`. Its events arrive on the page's single event stream, `GET /api/v1/events?client=…&system=0|1`, as `run` events next to `fs`, `runs` and `system`. One connection per page matters: browsers allow only 6 connections to an `http://` server, shared by all tabs.
- `POST /api/v1/run/{id}/stop` stops a run from any tab; `POST /api/v1/pages/{client}/close` stops a page's runs as it unloads (a page whose stream stays disconnected for 5 s is treated the same). `GET /api/v1/runs` lists runs in progress.
- `POST /api/v1/run/stream` answers with newline-delimited JSON events (`started`, `phase`, `output`, `result`; with `"cases"` also `caseStart` and `caseResult`). `POST /api/v1/run/{id}/stdin` with `{"data": "...", "eof": false}` sends console input. `POST /api/v1/run` returns everything at once.
- `GET /api/v1/system` returns one system-usage sample; `GET /api/v1/system/events` streams them.
