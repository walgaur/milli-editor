# Milli editor

> nano → micro → **milli**

**A scratchpad for people who still write code.** Write a few lines, run them. Your file runs as itself, everything stays on your machine, and nothing writes the code for you.

![Milli running a C++ file](site/images/editor-dark.webp)

## Why

**Built with AI, to keep you irreplaceable by AI.** AI writes more of the world's code every day. Here, you write yours.

- **Every file is a program.** Name it anything, keep as many as you want. Hit Run and the file in front of you runs.
- **Remember the joy.** Haven't written a loop by hand in months? Write one here. The syntax comes back, and so does the fun.
- **Nothing extra.** No AI, no autocomplete, no linting, no formatting. Just you, your code and a Run button.

## Install

Linux (x86-64, ARM64). Get the file from [Releases](https://github.com/walgaur/milli-editor/releases/latest):

```sh
sudo dnf install ./milli-editor-*.rpm     # Fedora, RHEL
sudo apt install ./milli-editor_*.deb     # Ubuntu, Debian
tar -xzf milli-editor_*.tar.gz            # any Linux, then ./milli
```

To check a download was built by this repository's release workflow (with the [GitHub CLI](https://cli.github.com)): `gh attestation verify milli-editor_*.tar.gz --repo walgaur/milli-editor`.

Milli runs on Linux only.

## Run it

```sh
milli setup             # once: where it listens, the password (or none), and the rest
milli                   # start, then open the link it prints (Ctrl+C stops it)
```

`milli setup --defaults` skips the questions: this machine only, port 7070, no password (only your user can use it).

Or keep it running in the background, starting at every login:

```sh
milli service install   # once
milli service start     # start it now
milli url               # print the link
milli service stop      # stop it
```

On a desktop? `milli tray --autostart on` puts Milli in your top bar.

On your home network, or a server on the internet? In `milli setup`, choose where Milli listens and set a strong password; on a server, put a reverse proxy with HTTPS in front. See [Remote access](docs/guide.md#remote-access).

## Languages

**C, C++, Python, JavaScript** (Node.js)**, Java and Go**, using what's installed on your machine. More are planned. **JSON, YAML, TOML and Markdown** files have colours and comments too.

Install them the usual way for your system. Milli finds every version you have (on your PATH, and in pyenv, nvm, SDKMAN, `/usr/lib/jvm` and the like), runs the newest, and lets you pick another next to the language in the top bar. `milli lang list` shows what it found; add others (a virtualenv's Python, a JDK in `/opt`) in **Settings → Languages**.

## Features

- **Runs one file at a time,** copied alone into a fresh folder, so nothing else gets in the way
- **Test cases** with expected outputs, checked line by line like a judge
- **Live output and a console** to type input while your program runs
- **Panes you can arrange:** drag code, test cases, the terminal and the board where you want them
- **A terminal** that drops down over the editor (or sits in a pane), with tabs and splits
- **Git changes** marked in the file tree, with a side-by-side diff of any changed file
- **Real folders on disk,** or temporary files that clean up after themselves
- **Three editors:** Monaco (VS Code's), CodeMirror or Ace
- **Dozens of themes and any installed font,** previewed live as you arrow through them
- **Memory and output limits,** and a Stop button that kills the whole program
- **Private:** listens on this machine only by default, where only your own user can use it; a password if you open it to your network

## Shortcuts

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Enter</kbd> | Run |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd> | Compile and run, even if nothing changed |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | Save |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Command bar: files, actions and settings |
| <kbd>Ctrl</kbd>+<kbd>P</kbd> | Open a file by name |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> | Find any setting |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | Settings |
| <kbd>Ctrl</kbd>+<kbd>`</kbd> | Show or hide the terminal |

Every shortcut can be changed in Settings → Keyboard.

## Where files live

| What | Where |
|---|---|
| Settings | `~/.config/milli/` |
| What Milli remembers (open files, layout, STDIN) | `~/.local/state/milli/` |
| Test cases and the board | `.milli/` in the open folder, so they go into git |
| Runs and temporary files | `/tmp` (deleted automatically) |

Milli writes into your folders only what you create or save, and the test cases and board you make (in `.milli/`).

## More

- [User guide](docs/guide.md): every feature, commands, limits, file locations, uninstalling
- [Development](docs/development.md): build from source, project layout, adding a language

## License

[MIT](LICENSE)
