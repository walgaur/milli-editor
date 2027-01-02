# Milli user guide

Everything Milli does, in detail. For a quick start, see the [README](../README.md).

- [Files and folders](#files-and-folders)
- [Layout](#layout)
- [Editing](#editing)
- [Running](#running)
- [Test cases](#test-cases)
- [Terminal](#terminal)
- [Board](#board)
- [Appearance](#appearance)
- [Status bar](#status-bar)
- [Commands](#commands)
- [Remote access](#remote-access)
- [Top bar icon](#top-bar-icon)
- [Install as an app](#install-as-an-app)
- [Where files live](#where-files-live)
- [Limits](#limits)

## Files and folders

- **Real files on disk.** Open any folder, the way VS Code's "Open Folder" works (a git repository is just a folder).
- **Startup.** Milli reopens the last folder. With none (first launch, or it was moved or deleted), it asks where to save: **choose a folder** (or create one), or **continue without a folder**.
- **Temporary files** (no folder): files live in a private folder in the system's temp directory. They survive page reloads but are **deleted when Milli stops**, even if it crashes or you close its terminal window; the explorer says so. **Save to a Folder…** moves them into a folder you pick (asking before replacing files there), and Milli keeps saving there.
- **Where a file is saved is always visible.** The explorer shows the folder's name and path (click the path to copy it), hovering a file or a tab shows its full name and folder (a long name also scrolls to show the rest), and the folder menu (click the folder name) has Open Folder, recent folders, Copy Path and Open in File Manager. Right-click a file, or its tab, for Copy Path / Open in File Manager; a tab's menu also renames the file in place and closes it, the others, the ones to its right, or all.
- **A middle click doesn't paste into your code.** On Linux it pastes the text selected last, which is easy to do by accident, for example when closing a tab. In the terminal and in text boxes (STDIN, test cases) it still pastes.
- **Open in one place at a time.** One browser tab, in any browser or on any device. Anywhere else, Milli offers **Use here**, which brings over your open files, unsaved changes and STDIN text (programs running in the old tab stop).
- **Git changes.** In a git repository, files changed since the last commit are marked in the explorer: **M** modified, **U** new (not in git yet), **A** added, **R** renamed, **C** (red) for a conflict, and a dot on folders with changes inside. Right-click a changed file for **Show Changes**: the file next to what it was in the last commit, side by side (or **Inline**, and in one column on narrow windows). It includes unsaved edits and follows them as you type; click a line to go to it in the editor, Esc closes the changes. The markers follow commits and checkouts made in a terminal too. That's all on purpose: for history, branches and the rest, use git in the terminal. Settings → General → **Git changes** turns it off.
- **Duplicate** (right-click a file or folder) makes `bfs_copy.cpp` (then `bfs_copy2.cpp`, …) or `graphs_copy/` next to the original. The copy opens with its name ready to edit (Escape keeps `_copy`). Test cases and language choices are copied too, and a file with unsaved edits is copied as shown in the editor. Nothing existing is ever overwritten.

## Layout

The code, Files, Console, Input, Tests, the terminals and the board are tabs in panes, and every one of them can be moved.

- **Drag a tab** between other tabs, into the middle of a pane, to one side of it, or to an edge of the page. An outline shows where it will land; <kbd>Esc</kbd> leaves it where it was. The empty part of a row of tabs drags the whole pane. Files can be dragged out of the Files tree, and Output and a case's result by their headings: each is then a tab of its own.
- **Hold <kbd>Shift</kbd> while dragging** to make it a window that floats over the rest. Drag its edges to resize it; **Put back** in its row returns it.
- **Or right-click a tab:** the pictures on top send it to the left, the bottom, the right or into a window; a file is split off to that side.
- **<kbd>Ctrl</kbd>+<kbd>\</kbd>** shows the same file beside itself, each side with its own cursor and scroll. With two files on screen, the line under the name in the accent colour is the one Run runs, and the panels say which file they're about.
- **Resize** by dragging the gap between two panes; a double-click makes them even. Pushed far enough, a pane folds to its names, and a click on one opens it. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> makes a pane fill the window and brings the rest back.
- **Ready-made layouts** are in the **Layout** menu in the top bar (and in Settings → Layout): *Default*, *Below*, *Cases left*, *Two files*, *Board*, and *Everything* in a window at least 1900 px wide. **Save** keeps the one you have as *Mine*; click its name to rename it. Your files stay open whichever you pick, and terminals keep running.
- **The table below them** says where each panel is: press another place to put it there, or the same one to hide it.
- **More room:** <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> hides the top bar. It comes back over the panes while the pointer is at the top edge of the window; the small handle there shows it for good. A running stopwatch or timer moves to the status bar meanwhile.
- **Without a mouse:** <kbd>F6</kbd> and <kbd>Shift</kbd>+<kbd>F6</kbd> go from pane to pane, and the command bar (<kbd>Ctrl</kbd>+<kbd>K</kbd>) has every layout and place: type "tests: bottom" or "layout: two files".

Milli remembers all of it, for small and for big windows separately.

**In a narrow window** (below 760 px) there's one column instead: the code on top, and everything else as tabs of one pane below it. Nothing is dragged there, and the top bar always shows. On a phone (600 px and less), Files slides in from the left for as long as you need it. Your layout for wider windows is as you left it when you're back.

## Editing

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd>+scroll, <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | Font size bigger / smaller / reset |
| <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Move a line |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Copy a line |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> | Delete a line |
| <kbd>Ctrl</kbd>+<kbd>/</kbd> | Toggle a comment |
| <kbd>Ctrl</kbd>+click, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Add a cursor |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | Add the next occurrence / select all occurrences |

Moving, copying and deleting lines also work in the panels' boxes (STDIN, a test case's input and expected output), with the same shortcuts. Shortcuts can be changed in Settings → Keyboard and work the same in every engine (in a browser on a Mac, Ctrl is ⌘).

**Autosave** (Settings → Editor, on by default): **After a delay** saves a file a moment after you stop typing (1 second; **Autosave delay** changes it), **When focus leaves** saves it when you switch to another file, tab or window, and **Off** leaves saving to <kbd>Ctrl</kbd>+<kbd>S</kbd> (Run saves too). With either of the first two, hiding the tab or switching windows saves at once. A file that changed or was deleted on disk meanwhile isn't saved by itself: the notice above the editor asks what to keep.

**Closing several files, or switching folders,** asks about every unsaved file first. **Cancel** closes none of them, and a folder that can't be opened leaves everything as it was.

**When Milli can't be reached** (it was stopped, or the network dropped): test cases, STDIN texts, the drawing board, settings and files with autosave on are saved as soon as it answers again. Leaving or reloading the page before that asks first. A part of the page opened for the first time meanwhile, like the board, loads then too.

**Read-only files** (`chmod 444 notes.py`) aren't saved: a notice above the editor says so, and your changes stay there. Run still uses what the editor shows. To save them, make the file writable (`chmod u+w notes.py`).

**JSON, YAML, TOML and Markdown** files have colours, and <kbd>Ctrl</kbd>+<kbd>/</kbd> comments lines out in each one's way. They aren't run, so the top bar says what the file is where Run would be. (Standard JSON has no comments: many programs refuse a file with them.)

**Changed outside Milli** (git, a terminal, another editor): an open file shows what's on disk now, also after its folder was deleted and came back. With unsaved edits your text stays, and Milli asks before it saves over the other version. A file that's gone keeps its text here; **Save** makes it again, with its folder.

**Go to file** (<kbd>Ctrl</kbd>+<kbd>P</kbd>): type part of a name (`bfs`; letters in order also match, so `bfsit` finds `bfs_iterative.cpp`). Put a folder first to search only inside it: `hello/test` looks for `test` under `hello/`. With nothing typed, recently opened files come first. `.git`, `node_modules`, `__pycache__`, virtual environments and the like are skipped; huge folders list the first 20,000 files.

**Command bar** (<kbd>Ctrl</kbd>+<kbd>K</kbd>): one search for files, actions and every setting. Each action shows its shortcut. One without (Files, Show Changes, Log out) can get one in Settings → Keyboard.

**Quick settings** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>): a search box like VS Code's command palette. Type to find a setting (loose matching: "wwr" finds Word wrap). Enter toggles a switch, opens a choice (theme, colour theme, font, editor engine, tab size) or takes a number. Escape goes back a step, then closes. <kbd>Ctrl</kbd>+<kbd>,</kbd> opens the full Settings with its search box ready.

**Settings** has tabs (Appearance, Layout, Editor, Running, Languages, Terminal, Keyboard, General) and a search box that finds any setting, including shortcuts. **Reset this tab** resets only that tab; General → Reset All resets everything.

## Running

Run (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) saves the file if needed, then compiles and runs it.

**Compile and run** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Enter</kbd>, or the arrow on the Run button, for compiled languages) always compiles. Run starts the program built before when the file, the flags and the compiler are the same. Use Compile and run after changing something else the program is built from: a header or library of yours in another folder (`-I`, `-L`, an `#include` with a full path) or one the system updated.

- **The same environment every time.** A program gets Milli's environment, made steady whatever terminal or service Milli was started from: no colour forced on (Console shows plain text, not escape codes), `NO_COLOR=1`, `TERM=dumb`, a UTF-8 locale when none is set, and none of systemd's variables.
- **Every file has its own input, output and console,** and one program runs at a time. Running another file while one is still going (waiting for input, say) offers **Stop it and run**. A running file's tab shows a spinner. Closing a file's tab stops its program; closing or reloading the browser tab stops all of its programs. So does losing the connection to another computer (its lid is closed, Wi-Fi is gone): Milli notices within about a minute, or when your reverse proxy does. A drop of a few seconds stops nothing.
- **Run fills what you can see.** With Input and Tests both in view, one run does both: the program once with STDIN, then every case (an empty STDIN is left out while there are cases). Console is used when it's the only one in view, or while the keyboard is in it; the keyboard in Input or Tests runs that one alone.
- **Input tab** (in front at first): what you type in STDIN is the program's entire input, up to 16 KB (a longer one turns red, its size shows, and it isn't saved or run until it's shorter). Empty STDIN means end-of-input right away (`input()` raises `EOFError`). Each file's STDIN is kept: a reload or a restart brings it back.
- **Console tab:** a simple terminal. Type under the output while the program runs and press Enter; **EOF** (or <kbd>Ctrl</kbd>+<kbd>D</kbd>) ends input. Several lines pasted are sent line by line; a last line without a line break waits for Enter.
- **Which compiler or interpreter runs:** Milli finds every one installed: on your PATH (`python3.14`, `g++-14`, `clang++`, …) and in the usual install folders (pyenv, uv, mise, nvm, fnm, Volta, SDKMAN, `/usr/lib/jvm`). It runs the newest (for C/C++, the newest GCC; Clang is listed too). The version shows next to the language in the top bar: pick another there and it stays picked until you change it; **Latest** goes back to the newest. If a picked version is removed, Milli says so and uses the latest. **↻** looks again after you install one. Milli doesn't install them: install them the usual way for your system.
- **Settings → Languages:** each language's versions, its flags, and **Your paths**: add a program Milli didn't find (a virtualenv's Python, a JDK in `/opt`), one path each. It's listed with the rest, and replaces a found one with the same version. Several virtualenvs of the same Python are listed side by side, each with its own packages. **Skip folders** stops Milli listing what's in a folder (say `~/.local/share/uv`), including links into it; each shows how many versions it hides. Patterns work too: `*` matches part of a name and `**` any folders, and one without a leading `/` or `~/` matches anywhere (`uv` or `*/uv/*` skips every `uv` folder; `/usr/lib/jvm/java-1*` skips Java 11 to 19; `python3.9` skips that program). Your paths are always listed. Python 2 and Java before 11 aren't listed (Java also needs `javac` next to `java`: a runtime alone can't run `.java` files).
- **JavaScript** runs with Node.js. Read all of STDIN with `require('fs').readFileSync(0, 'utf8')`, or use `readline` in the console. `.js` files may use `import`; `.mjs` files are always modules.
- **Java** (11 or newer, with the JDK) is compiled once, then run, or run once per test case; the times shown are the program's own. The file name doesn't have to match the class, helper classes can come before the one with `main`, nothing is left behind, and Java 25's short `void main() { … }` works. The flags in Settings go to `java` (`-Xss512m`, `-ea`). Its heap may grow to three quarters of the memory limit (down to half, for limits under 512 MB); an `-Xmx` of your own in the flags counts instead. With flags the compiler needs too (`-cp`, `--enable-preview`, `--source`, …) or a `CLASSPATH`, Milli runs `java File.java` instead, which compiles again on every run and test case.
- **Go** compiles one file with `go build`: it needs `package main`, and the standard library only (there's no `go.mod`, so no other packages). The first run ever takes a few seconds, while Go compiles its own library; after that about a tenth of a second. A file named `x_test.go` runs as a program too. Go files are indented with tabs, as `gofmt` does. The flags in Settings go to `go build` (`-race`).
- **Output streams live,** with stderr in red. C/C++ output appears line by line; in the console, prompts without a newline (`printf("n: ")`) appear before the program waits. C++ that calls `sync_with_stdio(false)` keeps its fast buffer in runs from Input: print `std::endl` or `std::flush` to see output immediately.
- **When the program ends, so does everything it started.** A child process still running then is stopped, and what it would have printed is lost: `wait()` for your children.
- **Time and memory:** when a program ends, the output header shows how long it ran and its peak memory: the most it held at once, like a judge measures it (`ran 41 ms · memory 64 MB`). Python, Node and Java include their runtime (Python starts at about 10 MB). A program using only a few MB shows `≤ 3 MB`: that's as small as Milli can measure. A stopped program shows no memory.
- **Running programs** show in the status bar (`▶ solve.py 0:12`). Click for every program running on this Milli, with CPU, memory and a Stop button.
- **Stopwatch and timer** (the first icon on the right of the top bar): two tools with a time of their own; starting one pauses the other. Once started, the time stands beside the icon: press the icon to pause or go on, the time to open the panel, where you switch between the two. The timer counts down from 15, 30, 45 or 60 minutes, or your own: `25` is minutes, `1:30` hours and minutes, and `1h30`, `90s` and `0:05:30` work too. You can change it while it runs. It turns amber in the last minute; then it says **Time's up**, offers five more minutes, and counts on in red. In the panel, <kbd>Enter</kbd> or <kbd>Space</kbd> starts and pauses, <kbd>←</kbd> and <kbd>→</kbd> switch, and typing a number sets the timer's length. <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> starts and pauses from anywhere, and `timer 25` in the command bar starts a timer of 25 minutes. Both times stay across reloads and restarts.

## Test cases

Open the **Tests** tab to give a file several inputs, like LeetCode. Each case has an input and an optional **expected output**.

- **Run** (Ctrl+Enter) compiles once and runs every case in order; **▶ Run** on the case's card runs only that case, and only its result changes. A failing case doesn't stop the others.
- The cases are numbered pills in one row that scrolls sideways (the arrow keys move between them). A pill's dot is **green** when its case passed, **red** when it gave a wrong answer or failed, and hollow until it runs. When they don't fit, the count after them (`12 / 16 ▾`, the passed ones in green) shows them all, wrapped onto rows; Milli remembers. Hover a pill for its time, memory and note; hover the count for the slowest time and the most memory. A red dot on **Tests** itself says a case failed, also while another tab is in front.
- Each case is one card: on top its number, ⋯ and ▶ Run, then its input and expected output. A **note** (what it checks) is optional: **+ Note** at the end of the card adds one, and it shows only when there is one. The boxes grow with their text; drag a box's corner to make it taller, for every case (Milli remembers).
- **The card and its result share the panel:** drag the handle between them (or use the arrow keys on it; a double-click resets it), and the result fills the rest, scrolling inside. The arrow at the card's top left folds it to its top row (its number, note, ⋯ and Run); the one on the verdict folds the result to that line. Milli remembers all three.
- Its result sits under the card: the verdict (**Passed**, **Wrong answer**, **Runtime error** with the signal and exit code, **Time limit exceeded**, **Compilation error**, …) with the time and memory, then **stdout** and **stderr**, each in its own box with Copy. Nothing printed shows as an empty, hatched box.
- **Checked like a judge:** line by line, ignoring `\r`, trailing spaces and empty lines at the end. After a wrong answer, stdout shows the lines both share once and, where they differ, the expected line (−) and then yours (+), the first difference within them underlined. An empty expected output means the program should print nothing, so any output is a wrong answer.
- A result is the run's: editing a case afterwards (its input or expected output) doesn't change it; it's marked **Outdated** until the case runs again.
- Up to 50 cases per file; a case's input and its expected output can be 16 KB each (a longer one turns red and isn't run, and none of the file's cases are saved, until it's shorter). Right-click a pill (or ⋯) to run, duplicate or delete a case; **Undo**, in the note at the bottom right, puts a deleted one back.

### Where test cases are saved

A file's test cases are saved **in the open folder**, next to your code: `src/sum.cpp`'s are in `.milli/tests/src/sum.cpp.toml`. So they go into git with the code, and a clone on another machine has them too. Files doesn't show `.milli`, like `.git`; a case's ⋯ menu says where its file is, and opens it. If you don't want them in git, add `.milli/` to `.gitignore`.

```toml
format = 1

[[case]]
input = '''
3
bob 50
'''
expected = '''
bob 50
'''
```

- The file is plain TOML, saved exactly as typed, so it can be read in a diff or edited by hand. `.milli` appears only once a case is saved, and goes away when the last one is deleted.
- Renaming, moving, duplicating or deleting a file **in Milli** takes its test cases along.
- When the test cases change on disk (a `git pull`, a branch switch, an edit by hand), the panel shows the new ones. If you were editing them at that moment, Milli doesn't save over the change: it asks whether to keep yours or load the ones on disk.
- A test case file that can't be read (a typo, or a merge conflict left in it) is reported in the panel with **Open It**, and never overwritten. Fix it, then **Try Again**. One written by a newer Milli (a higher `format`) is left alone the same way: update Milli to use it, so a teammate's newer version doesn't lose what it added.
- If Milli can't be reached when a file's cases are loaded, the panel says so instead of showing the file without cases. They load by themselves once it answers, or with **Try Again**.
- A file renamed, moved or deleted **outside Milli** (in a terminal, with `git mv`) leaves its test cases behind, since Milli can't tell what happened. Settings → Running → *Test cases whose file is gone* (also in the command bar) lists them: give them to a file (added after its own cases) or delete them.
- The temporary files (no folder open) keep their test cases in Milli's data folder, and they're deleted with the temporary files.
- Test cases saved by an earlier Milli (in its data folder) move into the folder the first time their file is opened.

## Terminal

<kbd>Ctrl</kbd>+<kbd>`</kbd> opens a terminal in the open folder: your own shell (`$SHELL`), with colours, `vim`, `htop` and the rest.

- **A drop-down, or a tab like any other.** It slides down over the panes, and <kbd>Ctrl</kbd>+<kbd>`</kbd> hides it again (when the keyboard is in it; otherwise it goes there). Drag its lower edge to resize it. Right-click a terminal's tab to put it at the left, the right, the bottom or in a window of its own instead, or back into the drop-down.
- **Tabs and splits:** <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>`</kbd> opens another terminal, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>5</kbd> one beside the terminal you're in, in the same folder; up to 10 at a time. A tab is named after what runs in it (`bash`, `vim`, `python3`) until you give it a name of its own (double-click it).
- **It keeps running.** Hiding it, reloading the page or **Use here** in another tab don't stop anything: the same shells come back with what they showed. A shell that exits closes its tab. If Milli restarts, the terminals come back with new shells in the same folders.
- **Connected to the editor.** The folder the terminal is in is marked in the explorer, right-click a folder (or file) for **Open in Terminal**, and clicking a file path in the output (`main.cpp:12:5`, from a compiler or `grep -n`) opens it at that line.
- **Keys go to the shell:** <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd>, <kbd>Ctrl</kbd>+<kbd>P</kbd> and the rest do what they do in any terminal. Copy and paste are <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> / <kbd>V</kbd>, find is <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> change the terminal's font size. Milli's terminal shortcuts, Run, Settings and Quick settings still work.
- **Settings → Terminal:** colour theme (**Match editor**, or One Dark, Dracula, Tokyo Night, Nord, Gruvbox, Solarized, GitHub Light), font and size (the editor's by default), cursor, copy on select, scrollback and the shell to run. If that shell can't start (a wrong option, say), Milli shows what it said.
- **Fast with lots of output:** it draws with the graphics card, and a program that prints faster than the page can show is paused for a moment instead of freezing the page.
- **From other machines:** in a browser on another machine (or through a reverse proxy), the terminal is off until **Allow in browsers on other machines** is on: it's a shell on the computer Milli runs on. In a browser on that computer it always works. It can also be turned off altogether.

## Board

<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>B</kbd> (or the board button in the top bar) opens an [Excalidraw](https://excalidraw.com) board beside the code: draw with a mouse or a pen tablet, add shapes, arrows and text. The same key or button hides it again. In a smaller window the panels at the right go under the code meanwhile, and come back when the board goes. Like any panel it can be put elsewhere, or fill the window (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>).

- **One board per folder, kept in it:** `.milli/board.excalidraw`, a plain Excalidraw file that excalidraw.com opens too. It's saved a moment after each change, and made only once you draw something. Whether it goes into git is up to you. With the temporary files there's no folder to keep it in, so the board offers to open one.
- **Its own light or dark:** Excalidraw's menu (☰) or <kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>D</kbd>, kept in the board's file. It doesn't change Milli's Light/Dark or the editor's theme, and they don't change it; a new board starts in Milli's.
- **Keys go to Excalidraw** while the board has focus (<kbd>1</kbd>–<kbd>0</kbd> pick tools, <kbd>Ctrl</kbd>+<kbd>K</kbd> adds a link, <kbd>Ctrl</kbd>+<kbd>=</kbd> zooms). Milli's board key, Run, Save, Go to file, Settings, the timer and the terminal still work.
- **Changed outside Milli** (a `git pull`, say): the board shows the file as it is on disk the next time it opens. If you drew something meanwhile, your drawing stays and Milli asks whether to keep yours or load the one on disk.
- **Offline:** its fonts come with Milli; Chinese and Japanese text uses your system's fonts. There's no collaboration, shared links or library browsing: nothing leaves your computer.

## Appearance

- **Editor engine** (Settings → Editor): **Monaco** (VS Code's editor, the default), **CodeMirror 6** or **Ace**. Only the chosen engine is downloaded. Switching keeps open files and unsaved edits.
- **Colour themes are per engine,** and each engine remembers its own. **Light/Dark** changes Milli itself, not the editor: a dark colour theme stays dark in the light app. Everything on the editor (its tabs, the Start screen, Show Changes) takes the colour theme's colours, and the terminal its own theme's. **Default** follows Light/Dark.
  - Monaco colours code exactly like VS Code, using VS Code's own grammars and built-in themes (see [NOTICE](../web/src/engines/vscode/NOTICE.md)).
  - Ace: its 48 bundled themes. CodeMirror: One Dark plus the [@uiw theme pack](https://github.com/uiwjs/react-codemirror/tree/master/themes).
- **Font** (Settings → Editor): any font installed on your computer, monospaced ones first. Used for the editor, input and output.
- **App font and App font size** (Settings → Appearance): the font and text size of Milli itself (menus, panels, buttons, tabs), 9 to 28 px, 13 by default. Rows, tabs and buttons grow to fit bigger text; icons and spacing stay as they are, and the editor and the terminal keep their own sizes. Easier on the eyes than zooming the browser, which makes everything bigger.
- **Animations** (Settings → Appearance): panes, tabs, menus and results move a little, so you see where things went. It never holds anything up: the change is made at once, and then shown moving. Nothing moves when your system asks for less motion.
- **Live preview:** arrowing through themes, Light/Dark or fonts shows each one right away. Enter keeps it; Escape puts the saved one back.
- **Minimap** and **Smooth caret** are in Settings → Editor.

## Status bar

Left: a red **Disconnected** while [Milli can't be reached](#editing) (nothing when it can), save state, cursor position (click to go to a line), tab size and line endings (`LF` as on Linux and macOS, or `CRLF` as on Windows). Milli keeps the line endings a file has; click them to convert the file. The tab size is the file's own, found from its text (`Spaces: 2`, or `Tab size: 4` in a file indented with tabs); picking another is for what you type next in it, and for new files. Right: editor engine, colour theme, light/dark and font size.

**System usage** (on by default): the machine's CPU (with a one-minute sparkline) and memory, plus **DISK**, the size of the open folder. Click for details; turn it off in Settings → General.

## Commands

**Before the first start, run `milli setup`.** It asks where Milli listens, the port, the domain of a reverse proxy (if any), the password (or none; a domain needs one) and the terminal, with a default for each: press Enter to take it. Milli won't start until it has run; `milli setup --defaults` sets it up without questions (this machine only, port 7070, no password). Run `milli setup` again any time to change something: Enter keeps what's set.

`milli` prints the link, `http://localhost:7070/` by default. Opening it shows the sign-in screen: type the password, or, without one, just press **Sign in**.

| Command | What it does |
|---|---|
| `milli setup [--defaults]` | Set Milli up, or change how it's set up ([remote access](#remote-access)) |
| `milli` or `milli serve [--port N]` | Start and print the link |
| `milli serve --host 0.0.0.0` | Accept connections from other machines, for this run ([remote access](#remote-access)) |
| `milli serve --public-url https://…` | The address users open when behind a domain or reverse proxy, for this run |
| `milli url` | Print the link again |
| `milli config` | Show the settings (port, host, public URL) and what signing in asks for |
| `milli config set <setting> <value>` / `unset <setting>` | Change a setting, or put it back to its default; a running Milli restarts to use it |
| `milli password set`, `milli signout` | Change the sign-in ([remote access](#remote-access)) |
| `milli lang list` | Every compiler/interpreter found for each language; `*` marks the one Run uses |
| `milli service install` / `uninstall` | Set up / remove the background service (systemd, starts at login) |
| `milli service start` / `stop` / `restart` / `status` | Control the background service |
| `milli tray [--autostart on\|off]` | Show Milli in the desktop's top bar ([top bar icon](#top-bar-icon)) |
| `milli version` | Print the version |
| `milli about` | Who made Milli, its license, and how this copy was built (GitHub release, Fedora COPR or from source) |

**Upgrades.** After an upgrade (`dnf upgrade`, a new `.rpm` or `.deb`, a new download), a running Milli restarts as the new version by itself, once no program of yours is running: no run, and nothing in the foreground of a terminal (a build, a dev server, the `dnf upgrade` itself), so none of those is cut off. Jobs in a terminal's background (started with `&`) end with the restart. The top bar icon restarts too. Terminals come back with a new shell in the same folder, temporary files are kept, and the page reloads itself as the new version, with everything you had open. With an edit not saved yet it doesn't: it offers the reload instead.

**One Milli per user.** Starting a second one prints the running one's link and stops. Milli never changes port by itself: if another program has the port, it says so and suggests a free one. Use `milli serve --port N` once, or `milli config set port N` for good.

The service is a normal systemd user unit, so `systemctl --user status milli` and `journalctl --user -u milli -f` (logs) work too.

**Logs and reporting a problem.** Milli logs what goes wrong, every failed request included: to the terminal it runs in, the journal (as the service), or `~/.local/state/milli/serve.log` (started from the top bar icon; the run before is kept as `serve.log.1`). For more, start it with `MILLI_LOG=debug` (every request is logged); `warn` or `error` for less. To report a problem, Settings → General → About Milli → **Copy diagnostics** copies what's useful to paste into an issue: the version and build, the system, the languages Milli found, and its latest warnings and errors. It goes only to your clipboard.

## Remote access

Milli has no modes: where it listens and whether it has a password are your choices, made in `milli setup`.

- **Where it listens.** **This machine only** (`127.0.0.1`, the default, and its IPv6 twin `::1`): only this computer can connect, directly. From elsewhere you reach it through a reverse proxy or an SSH tunnel on this machine. **Every network** (`0.0.0.0`): other machines connect directly, on your home network for instance.
- **The password.** With one, every browser signs in with it. Without one, signing in is just pressing **Sign in**. Either way, on this machine only your own user can use Milli: other accounts on it (another login, a service, a container that runs as another user) are refused, unless Milli has a public URL (a reverse proxy in front runs as its own user). Sandboxed apps of your own (a Flatpak, say) count as you: if you run some you don't trust, set a password. Without a password, from other machines (**every network**) anyone who can reach it can use it, and run anything as you: fine on a network you trust, and `milli setup` warns about it. A domain (a reverse proxy in front) needs a password.
- **HTTPS** is up to you. Milli doesn't deal with certificates; put a reverse proxy in front for HTTPS. Over plain HTTP, the password and your code can be read by anyone on the network in between. On your home network, or through Tailscale or an SSH tunnel (both encrypt), plain HTTP is fine.

### Examples

**Your own computer.** `milli setup --defaults`, then `milli`: this machine only, no password.

**Your home network** (a Raspberry Pi, say): in `milli setup`, choose **every network** and set a password. Open `http://<its address>:7070/` on your other computers (`milli url` prints it).

**From anywhere through an SSH tunnel:** keep Milli on this machine only, and from your laptop run `ssh -L 7070:127.0.0.1:7070 you@server`, then open `http://localhost:7070/`.

**A server on the internet** (an AWS EC2 instance, a VPS):

1. In `milli setup` (over SSH): **this machine only**, your domain (`https://milli.example.com`) and a strong password.
2. Put a reverse proxy with HTTPS in front. It holds the certificate and passes requests to Milli on `127.0.0.1`. [Caddy](https://caddyserver.com) is the simplest: it gets the certificate by itself. Point the domain at the server, then:

   ```
   # /etc/caddy/Caddyfile
   milli.example.com {
       reverse_proxy 127.0.0.1:7070 {
           flush_interval -1
       }
   }
   ```

   With nginx (and a certificate from certbot), the important lines are:

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:7070;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-Proto $scheme;   # tells Milli the browser used HTTPS
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # shown when Milli is opened elsewhere
       proxy_set_header Upgrade $http_upgrade;       # the terminal
       proxy_set_header Connection "upgrade";
       proxy_buffering off;        # live output
       proxy_read_timeout 1h;      # long-running programs
   }
   ```

   `X-Forwarded-Proto` tells Milli the browser used HTTPS, which turns on the HTTPS-only protections below. Milli must be at the root of the domain (`milli.example.com/`, not `milli.example.com/milli/`). Keep port 7070 closed in the server's firewall (on AWS, the security group): only the proxy needs it. Run the proxy on the same machine, connecting to `127.0.0.1`: from a container or another machine, Milli sees every visitor at the proxy's address, so one stranger's wrong passwords make you wait too.
3. Start it as a service (it runs `milli serve` without flags, so it uses what `milli setup` saved):

   ```sh
   milli service install
   milli service start
   loginctl enable-linger $USER    # once: keep it running when you're not logged in
   ```

**Changing where it listens.** `milli setup` or `milli config set` saves the change and restarts a running Milli (the service too); programs running in it stop. If Milli couldn't listen there (another program has the port, or the address isn't this machine's), it says so and changes nothing. A Milli started with `--port`, `--host` or `--public-url` keeps to those until you start it without them. If you edit `config.toml` by hand, restart Milli yourself (`milli service restart`, or Ctrl+C and `milli`).

### Signing in

Open Milli's address: it asks for the password. A wrong one is refused without saying which part was wrong. Without a password, press **Sign in**.

- **One browser at a time.** Signing in from another browser while Milli is open in one asks first: **Open it here?** names the other browser's address and when it signed in. **Open here** closes Milli there (its unsaved changes are lost, and that page says where Milli was opened); **Cancel** leaves it be. If it wasn't you, change the password (below).
- **Log out** is the icon at the right end of the top bar (and in Ctrl+K). With unsaved changes it asks first.
- **Signed out by itself** about a minute after the last tab is closed (reopen it sooner and you're still in), and, with a password, after **30 minutes without typing, clicking or scrolling** in Milli (Settings → General → **Sign out after**, 5 to 1440 minutes). If only the connection drops, you stay signed in that long too (30 minutes without a password), and what you typed meanwhile is still there. Restarting Milli, or an upgrade, keeps you signed in.
- **Signed out while working?** The page is cleared, unsaved changes too, so nothing of your code stays in that browser, and the sign-in screen says why. With autosave on (the default), there's rarely anything unsaved to lose.
- **The terminal** is off in a browser on another machine until you turn on Settings → Terminal → **Allow in browsers on other machines** (also asked in `milli setup`).

Everything about signing in is changed in a terminal on the machine, never from the browser. None of these asks for the old password: running them there, as your user, is the proof. Each one signs out whoever is signed in.

| Command | What it does |
|---|---|
| `milli password set` | Set a new password (forgot it? this is how), or leave it empty for none |
| `milli signout` | Sign out whoever is signed in, at once |

### How it stays safe

- **Every request needs the signed-in session,** except the sign-in page itself and the page's own files. The session's cookie can't be read by scripts, is sent only to Milli's own address, and ends with the browser. Milli keeps only a hash of it. Over HTTPS, the cookie is also sent only over HTTPS, browsers are told to use only HTTPS for your domain from then on, and a page at your address over plain HTTP can't change anything.
- **Requests must come from Milli's own page,** so other sites can't make your browser use it. Without a password, Milli also answers only to `localhost` or an IP address, so a website can't point a name of its own at your Milli and sign in; and from this machine, only to your own user's programs (Linux says which user opened each connection), so other accounts on the machine can't get in either. That holds with a password too: browsers send Milli's cookie to every port of the same address, so another user's server on `localhost:8080` could get it, but it's useless from their account. Behind a reverse proxy (a public URL), use Milli by that address, not by `http://localhost`, on a machine other people use. The page runs only Milli's own code (a strict Content-Security-Policy), so a file name or program output that looks like HTML can't run as code in it.
- **Guessing the password is slow.** Milli checks two passwords at a time at most. After 5 wrong ones from an address, each further one makes that address wait longer before the next try (1 second, then 2, 4, … up to 5 minutes); the right password, or 15 minutes without a wrong one, starts it over. Sending many at once doesn't help, and neither does changing IPv6 address: the block of addresses one connection gets (a /64) counts as one.
- **What's yours to look after:** the machine around Milli, and who can reach it. If someone has your password, they have what your user has on that machine, so don't keep credentials there that reach further (on AWS: no IAM role on the instance, no `~/.aws` keys).

## Top bar icon

Show Milli in your desktop's top bar (GNOME, KDE, XFCE, Cinnamon…): whether it's running, and one click to open the editor. It's off until you turn it on:

```sh
milli tray --autostart on    # show it now and at every login
milli tray --autostart off   # stop showing it at login
milli tray                   # show it just for now (Ctrl+C removes it)
```

The menu shows whether Milli runs (a green dot) and **the programs it's running**, one line each with a stop icon: click **Stop solve.py · since 14:02** to stop it (and **Stop all programs** when there are several). Then **Open editor** (starts Milli first if it's stopped), **Copy link**, **Start / Stop Milli** (the background service if it's set up), **Show in top bar at login**, and **Quit tray icon**, which removes only the icon: Milli keeps running.

The icon is a separate small process; Milli itself doesn't need it, and on a server nothing changes. **On GNOME** (e.g. Fedora), tray icons need the AppIndicator extension. `milli tray` tells you if it's missing and how to install it:

```sh
sudo dnf install gnome-shell-extension-appindicator
gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com   # then log out and in
```

## Install as an app

In Chrome, Edge or another Chromium browser, the install button in the address bar (or the menu → **Install Milli**) makes Milli an app: its own window without the browser's tabs and bars, in your application launcher and taskbar, with Milli's icon. It's the same Milli, at the same address, so Milli must be running (the background service or the top bar icon keeps it so).

Browsers allow this only on this computer (`localhost`) or over HTTPS: on another machine through a plain `http://` address there's no install button (see [remote access](#remote-access) for HTTPS through a reverse proxy).

## Where files live

| What | Where | Moved by |
|---|---|---|
| Settings, token, sign-in | `~/.config/milli/` | `XDG_CONFIG_HOME` |
| What Milli remembers: open files, layout, STDIN, the signed-in browser | `~/.local/state/milli/` | `XDG_STATE_HOME` |
| Test cases | `.milli/tests/` in the open folder; the temporary files' in `~/.local/share/milli/cases/` | `XDG_DATA_HOME` (the data folder) |
| Board | `.milli/board.excalidraw` in the open folder | |
| Runs and temporary files | `/tmp/milli-runs-<your user id>/`, `/tmp/milli-temp-*/` | `TMPDIR` |
| The last 30 builds of compiled programs, up to 32 MB each (so unchanged code isn't compiled again) | `~/.cache/milli/builds/` (safe to delete) | `XDG_CACHE_HOME` |
| Log of a Milli started from the top bar icon | `~/.local/state/milli/serve.log` | `XDG_STATE_HOME` |

To move runs and temporary files (useful if `/tmp` is small; on Fedora it lives in RAM):

```sh
mkdir -p ~/milli-tmp && TMPDIR=~/milli-tmp milli
```

For the background service, run `systemctl --user edit milli`, add these two lines, save, and run `milli service restart`:

```ini
[Service]
Environment=TMPDIR=/home/you/milli-tmp
```

That keeps your settings in a file of their own (`~/.config/systemd/user/milli.service.d/`), which Milli never changes. Milli keeps `milli.service` itself up to date: when a newer version needs something new in it, the service rewrites it as it starts (and restarts once if it has to). Lines you added to `milli.service` directly are moved to `milli.service.d/50-kept-from-unit.conf` first, so they still apply.

In `~/.config/milli/`:

| File | Contents |
|---|---|
| `config.toml` | Port, host and public URL (change them with `milli setup` or `milli config`) |
| `token` | The top bar icon's access token, used only from this machine (mode `0600`) |
| `login.toml` | The password's hash, or that there is none (change it with `milli setup` or `milli password set`; mode `0600`) |
| `milli.lock` | Held while Milli runs; records its PID and port |
| `settings.toml` | Every setting: editor, languages (flags, your paths, skip folders), limits, terminal, shortcuts |

These are what you'd copy to another computer, or keep with your dotfiles. What Milli only remembers is in `~/.local/state/milli/` instead:

| File | Contents |
|---|---|
| `state.toml` | Last folder, the 30 recent folders, language overrides, where every panel is, your saved layouts, the timer |
| `folders/` | One file per recent folder: its recent files, the folders open in Files, the files open in tabs (with each one's picked test case) and their STDIN texts. A folder that falls off the recent list loses its file. |
| `session.toml` | The signed-in browser (Milli keeps only a hash of its cookie) |
| `serve.log` | The log of a Milli started from the top bar icon (`serve.log.1`: the run before) |

A Milli from before kept `state.toml` and `session.toml` in `~/.config/milli/`: they're moved here the first time a newer one starts.

The `.toml` files are plain text, easy to read and edit. Change settings in Settings or in `settings.toml` (reload the page to see the change; a mistake is reported with its line). A value Milli can't read (a word where a number goes) is left at its default and named at the top of Settings; Milli doesn't save over the file until it's fixed. `settings.toml` and `state.toml` start with a `format` number: one written by a newer Milli is read as far as it can be but never saved over, so going back to an older version loses nothing. Copy `settings.toml` to another computer to set Milli up the same way there. Milli rewrites these files when something changes, so keep your own notes elsewhere: comments you add are dropped.

## Uninstall

Before you remove the package, turn off what starts Milli at login (each only if you turned it on), and choose **Quit tray icon** in the top bar icon's menu:

```sh
milli service uninstall
milli tray --autostart off
sudo dnf remove milli-editor    # Debian, Ubuntu: sudo apt remove milli-editor
```

Removed the package first? Nothing fails at login: both are skipped when Milli isn't there. To delete them, remove `milli.service` and `default.target.wants/milli.service` in `~/.config/systemd/user/`, and `~/.config/autostart/milli-tray.desktop`.

Your settings and what Milli remembers stay, for when you install it again. To delete those too, remove `~/.config/milli`, `~/.local/state/milli`, `~/.local/share/milli`, `~/.cache/milli` and, if it's there, `~/.config/systemd/user/milli.service.d`. Your own folders keep their `.milli/` (test cases and the board).

## Limits

Set in Settings → Running, but for the size of files: Milli opens and saves files up to 5 MB.

- **Its own folder.** A program runs in a temporary folder with only its file in it, and each test case in a new one. Files it writes there are deleted when it ends; to keep one, write it to a full path, like `/home/you/out.txt`.
- **Unchanged code isn't compiled again.** Compiled languages keep their last builds: running the same code again (▶ on one case, Run after editing only an input) runs that build at once, and its warnings show again. Any change to the file, the flags or the compiler builds anew; a header or library from another folder isn't looked at (**Compile and run** always compiles). Hover the output's time to see which it was.
- **Time limit** (default 5 seconds, wall clock; 0 means none). A program that runs longer is stopped with **Time limit exceeded**, and the next test case still runs. It counts the program only, not compiling (a compiler gets 60 seconds), and never applies in **Console**, where the program may be waiting for you to type. **Stop** kills the whole process tree at any time, even during compilation.
- **Memory limit** (default 1024 MB) applies to the program (with every process it starts), not the compiler; a compiler is stopped at 2 GB.
- **Processes and threads:** a program may have half of what the system allows Milli, thousands on most machines. One that starts them without end gets an error, and Milli keeps running.
- **Stack:** 256 MB (or the memory limit, if lower), as judges allow, so deep recursion (a DFS on a million nodes) doesn't crash at the usual 8 MB.
- **Output limit** (default 2 MB, stdout and stderr together). Hitting it stops the program and keeps the output so far.
- stdout and stderr are separate streams, so two lines written within about a millisecond of each other may show in either order.
