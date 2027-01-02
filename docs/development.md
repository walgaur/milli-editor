# Developing Milli

How Milli fits together (packages, the page, the life of a run, the event stream, files on disk, the security model) is in [architecture.md](architecture.md).

## Build from source

Needs Go 1.26+ and Node.js 22.12+ (what Vitest needs; Vite alone would take 20.19).

```sh
make build          # frontend + a self-contained binary at bin/milli
./bin/milli
```

| Command | What it does |
|---|---|
| `make dev` | Go API on :7071 (rebuilt on `.go` changes) + Vite on :5173 (hot reload, proxying to it). Open the link the Go server prints once (it sets the cookie), then use `http://localhost:5173`. Its config, state and data are its own, in `.dev/` (set up on the first run, no password), so your installed Milli on :7070 keeps running and your real `~/.config/milli` is never touched. `make dev PORT=…` picks another port; `rm -rf .dev` starts over |
| `make test` | `go test -race ./...`, the frontend typecheck and unit tests (needs gcc, for the race detector). A test whose compiler or tool is missing (a language, git, cgroups) skips; `MILLI_TEST_REQUIRE=all make test` fails it instead, as CI does (`all,-cgroups` takes one out; see `internal/testenv`) |
| `make test-short` | The quick check while working: `go test -short ./...` (no race detector; real programs aren't compiled and run) |
| `make e2e` | Builds, then drives the real `milli` in Chrome with Playwright (`web/e2e`), up to three at once, each with a Milli of its own. Leave the computer alone meanwhile: tests that time things can fail on a busy one. CI doesn't run it |
| `make e2e-quick` | Only the main parts, in well under a minute after the build: typing, saving, running and colours in each editor, test cases, the terminal, the board (the tests tagged `@quick`) |
| `scripts/speed.sh` | Compares how fast two builds load, change files and type, in turns, about a minute each (`web/e2e/speed.spec.ts`, which `make e2e` leaves out). Run it without arguments to see how |
| `make lint` | `gofmt`, `go vet`, staticcheck, `golangci-lint` if installed, and for the frontend Biome and knip (unused files, exports and dependencies) |
| `make rules` | After a change in `internal/api`, `internal/settings/rules.go` or `internal/language/definitions.go`: writes the page's copies of the API types (`web/src/api/types.gen.ts`), the settings rules (`web/src/state/settingsRules.gen.ts`) and the list of languages (`web/src/api/languages.gen.ts`); a test fails when they're stale |
| `make snapshot` | Full local dry run of a GitHub release (binaries, `.tar.gz`, `.rpm`, `.deb`) into `dist/`. Needs [goreleaser](https://goreleaser.com/install/) |

`milli serve --web-dir web/dist` (or `MILLI_WEB_DIR`) serves the frontend from a folder instead of the embedded copy.

`make web` also writes `web/dist/THIRD_PARTY_LICENSES.md`, the licence of every bundled package: Vite writes the npm packages' part, and `scripts/third-party-licenses.sh` adds the notices of npm packages that come without one (`web/NPM-NOTICES.md`), the libraries inside Monaco, the VS Code grammars and themes, the board's fonts (`web/src/board/FONTS-NOTICE.md`; a font Excalidraw adds without a notice there fails the build), Go and the Go modules. It's embedded in the binary and shipped in the archives and packages. A new dependency is listed by itself; the build stops at one without its licence's text, and says where to add its notice. A licence that's new to Milli goes in the `License` lines of `packaging/milli-editor.spec` and `.goreleaser.yaml`. Last, `scripts/compress-page.sh` stores the page's files gzipped (`name.gz`), which keeps the binary about 6 MB smaller; Milli sends them compressed (`internal/webui`).

## Releasing

First run `make e2e`: CI can't tell that typing or saving broke on the page. Then push a version tag; GitHub Actions lints, tests, checks for known vulnerabilities (a new one in Go or a module stops the release: update it), builds and creates a **draft** release with the `.rpm`, `.deb` and `.tar.gz` files (each with GitHub's build provenance, checked with `gh attestation verify <file> --repo walgaur/milli-editor`) and notes from the commit messages, which follow Conventional Commits (`feat(scope): …` → Features, `fix(scope): …` → Bug fixes, the rest → Other changes). Add highlights, then publish.

```sh
make e2e
git tag -s v0.1.0 -m "Milli v0.1.0: …"
git push origin v0.1.0
```

The workflows' actions are pinned to commits (a tag can be moved to other code), and GoReleaser, govulncheck and copr-cli to versions (raise those by hand). Dependabot opens a pull request a week for each of the actions, the Go modules and the npm packages, when there's something to update that's at least a week old (`.github/dependabot.yml`; security updates come at once); CI checks it, and merging it is the update. For the npm one, run `make e2e-quick` on its branch first (`gh pr checkout <number>`): a new Monaco, CodeMirror, Ace, xterm or Excalidraw can build fine and still not type or save.

## Linux only, kept apart

Milli runs on Linux only. Code that needs Linux (`/proc`, cgroups, `Pdeathsig`, the peer check) lives in `*_linux.go` files, each with a `*_other.go` stand-in that says "not known here" (or refuses, for the peer check); `cli`, which isn't built there, needs none. `make lint` checks that everything but the tray (whose library needs cgo on macOS) and what imports it still builds for macOS, so the split doesn't rot.

## Layout

```
cmd/milli/            main: calls cli.Execute
internal/cli/         cobra commands; serve.go starts Milli, build.go wires the parts
internal/about/       what Milli is and how it was built (version, commit, source), for About and `milli about`
internal/update/      restarting in place when the binary is replaced by an upgrade
internal/server/      HTTP API and the page: routes, middleware, thin handlers, the event stream
internal/api/         JSON request/response/event shapes (`make rules` writes the page's copy)
internal/runner/      a run from start to finish: work folder, compile, run, test cases, events
internal/process/     process trees with memory limits: a cgroup per run, or /proc polling
internal/toolchain/   finding compilers/interpreters and their versions; the language list
internal/language/    language definitions and command templates
internal/workspace/   the open folder: path checks, file operations, temporary files, watcher
internal/testcases/   per-file test cases (.milli/tests in the folder; data folder for temporary files)
internal/git/         changed files and committed versions (runs git, never changes the repo)
internal/terminal/    shells on pseudo-terminals and their WebSocket protocol
internal/settings/    ~/.config/milli (config, token, settings + rules, login) and ~/.local/state/milli (state, folders, session)
internal/auth/        signing in: the password's hash, the one session, taking it over
internal/tomldoc/     format numbers of the saved TOML files; reading them key by key
internal/testenv/     tests: skip what isn't installed, or fail where MILLI_TEST_REQUIRE requires it
internal/sysinfo/     CPU, memory and folder-size samples for the status bar
internal/fonts/       installed fonts, for the font pickers
internal/instance/    one Milli per user (lock file) and where it listens
internal/service/     background service (systemd user unit)
internal/tray/        top bar icon (StatusNotifierItem over D-Bus), `milli tray`
internal/webui/       serves web/dist (embedded or from a folder)
internal/address/     listening, local-address checks, printed links
internal/pubsub/      latest-value broadcaster (status bar, runs)
internal/fsutil/      atomic writes, copies, binary detection
web/                  TypeScript + Vite frontend (no framework)
web/src/state/        the store and all that changes it: files, runs, test cases, terminals, settings
web/src/dock/         panes and tabs: the rules of the layout, and drawing and dragging them
web/src/components/   what's on screen: panels, bars, menus, dialogs, Settings
web/src/styles/       one CSS file per component, over the values in web/src/theme/theme.css
web/src/engines/      editor engines behind one interface: monaco, codemirror, ace
web/src/board/        the drawing board: Excalidraw, the one React part, loaded when the board first shows
web/e2e/              Playwright tests against the real binary
site/                 project page (GitHub Pages)
assets/icons/         app icon (SVG, PNG sizes, symbolic), tray icon SVG: an M held by a text cursor
scripts/make-logo.py  draws the logo from Inter's letters: web/src/util/logoArt.ts, the favicon, the SVGs
scripts/make-icons.sh renders the PNG icons (app and tray) from SVG: `make icons`
```

## Adding a language

1. **Definition.** Add a `Definition` to [`internal/language/definitions.go`](../internal/language/definitions.go): `ID`, `Name`, `Extensions`, `DefaultFlags`, `Starter` (the code a new file starts with), how it's built and run, its `Toolchain`, and optional `Env` and `ToolNoun` (what to call it when missing, e.g. "JDK"). Milli doesn't install compilers, so there's nothing per distro.
   - **`Build`** is the commands that make the program, in order; a language without any runs its source (Python). They run once, however many test cases there are, and what they made is kept for the next run of the same code. **`Run`** starts the program.
   - **Placeholders**, each a whole argument: `{tool}` (the compiler or interpreter picked), `{tool:NAME}` (a program next to it, `javac` next to `java`; list it in `Toolchain.Needs`), `{flags}` (the user's), `{libs}` (their `-l` flags again, for after the source), `{src}`, `{out}` (what the build makes: a program or a folder), `{entry}` (what to start in it, a main class), `{helper}` and `{memory}` (the flags that tell a runtime the memory limit, from `Memory`: Java's `-Xmx`).
   - **`Prepare`** looks at the source first, when the file's name or `{entry}` depends on it (Java). **`Direct`** is a way to run the source without the build, for flags the build can't take.
   - **`Toolchain`** says which programs to look for, where, and how to read their version: `VersionPattern` if it isn't a word of its own (`go version go1.26.0`), `MinVersion` if older ones won't do (`"22.18"`).

   Go's definition is a small, complete example.
2. **The page.** Run `make rules`: it adds the language to the page's list, and the type check then fails until [`web/src/languages.ts`](../web/src/languages.ts) has an entry for it, with everything the page needs:
   - its **mark**: a flat drawing of our own on the icons' 15 px grid, in a colour for light and one for dark, and `tabs: true` if its code is indented with tabs;
   - **Monaco:** VS Code's grammar. Add its path to [`scripts/vscode-grammars.sh`](../scripts/vscode-grammars.sh), run it, and add a row to [`NOTICE.md`](../web/src/engines/vscode/NOTICE.md);
   - **CodeMirror:** its language package, and **Ace:** its mode.

   An engine without colours for the language gets `null`: plain text there.
3. **Tests.** They go through every language by themselves: ids, extensions, commands and placeholders, that the starter code runs without a warning, that the grammar files are there, and (`make e2e`) that each editor colours it. Add what's special about the language to `internal/runner/runner_test.go`.

Settings and the language picker pick up new languages automatically.

**A format** (JSON, YAML, TOML, Markdown: written, not run) is known only to the page: one entry in `FORMATS` in [`web/src/languages.ts`](../web/src/languages.ts) with its name, file extensions, mark and colours, and its grammar in `scripts/vscode-grammars.sh`. Add a sample to `web/e2e/formats.spec.ts`.

## Extension points

- **More editor engines:** implement `EditorEngine` in `web/src/engines/<name>.ts` (an open file is an `EditorSession`, where someone is in it an `EditorPlace`, an editor on the page an `EditorView`; `web/e2e/views.spec.ts` checks one file in two views), add it to `loadEngine` and `EDITOR_ENGINES`, and to `Engines` in `internal/settings/rules.go` (then `make rules`).

## How it works

See [architecture.md](architecture.md): the packages, the page, starting and stopping, a request's path, the page's event stream, the life of a run, memory limits, terminals, files on disk, settings and the security model.
