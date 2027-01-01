// Generated from the server's types (internal/api) by `make rules`. Don't edit it.
// It lists each type's JSON fields, so the TypeScript compiler checks the page's copy of
// it (types.ts): a type error here ("'false' does not satisfy the constraint 'true'") means
// that copy has a field too many or too few. Fix types.ts; after a change in internal/api,
// run `make rules` first.
import type * as T from './types';

/** Every key of an object type, and of each member of a union of them. */
type Keys<X> = X extends unknown ? keyof X : never;
/** The object type inside an optional, nullable or list type. */
type Inner<X> = NonNullable<X> extends readonly (infer E)[] ? NonNullable<E> : NonNullable<X>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Match<_ extends true> = true;

export type Shapes = [
  Match<Same<Keys<T.About>, 'author' | 'builtBy' | 'commit' | 'date' | 'description' | 'homepage' | 'issues' | 'license' | 'name' | 'version'>>, // api.About
  Match<Same<Keys<T.AddedPath>, 'path' | 'problem'>>, // api.AddedPath
  Match<Same<Keys<T.Board>, 'content' | 'folder' | 'version'>>, // api.Board
  Match<Same<Keys<T.BoardLayout>, 'open'>>, // api.BoardLayout
  Match<Same<Keys<T.BoardVersion>, 'version'>>, // api.BoardVersion
  Match<Same<Keys<T.BrowseEntry>, 'name' | 'path'>>, // api.BrowseEntry
  Match<Same<Keys<T.BrowseResult>, 'entries' | 'parent' | 'path'>>, // api.BrowseResult
  Match<Same<Keys<Inner<T.SystemStats['cpu']>>, 'cores' | 'load1' | 'percent'>>, // api.CPUStats
  Match<Same<Keys<T.CaseHeights>, 'expected' | 'input' | 'note'>>, // api.CaseHeights
  Match<Same<Keys<T.CasePanel>, 'cardFolded' | 'cardHeight' | 'resultFolded'>>, // api.CasePanel
  Match<Same<Keys<T.Diagnostics>, 'text'>>, // api.Diagnostics
  Match<Same<Keys<T.ErrorBody>, 'error'>>, // api.ErrorBody
  Match<Same<Keys<T.ErrorDetail>, 'code' | 'message' | 'paths'>>, // api.ErrorDetail
  Match<Same<Keys<T.FSEvent>, 'path' | 'type'>>, // api.FSEvent
  Match<Same<Keys<T.FileContent>, 'content' | 'path' | 'version'>>, // api.FileContent
  Match<Same<Keys<T.FileList>, 'files' | 'truncated'>>, // api.FileList
  Match<Same<Keys<T.FileVersion>, 'path' | 'version'>>, // api.FileVersion
  Match<Same<Keys<Inner<T.SystemStats['folder']>>, 'bytes' | 'files' | 'partial' | 'path'>>, // api.FolderStats
  Match<Same<Keys<T.Font>, 'family' | 'monospace'>>, // api.Font
  Match<Same<Keys<T.FontList>, 'fonts'>>, // api.FontList
  Match<Same<Keys<T.GitOriginal>, 'binary' | 'content' | 'exists' | 'tooLarge'>>, // api.GitOriginal
  Match<Same<Keys<T.GitStatus>, 'files' | 'repo'>>, // api.GitStatus
  Match<Same<Keys<T.Language>, 'addedPaths' | 'available' | 'defaultFlags' | 'defaultProgram' | 'extensions' | 'id' | 'kind' | 'name' | 'pinMissing' | 'program' | 'selected' | 'skipped' | 'starter' | 'version' | 'versions'>>, // api.Language
  Match<Same<Keys<T.LanguageVersion>, 'added' | 'addedAs' | 'id' | 'label' | 'line' | 'program'>>, // api.LanguageVersion
  Match<Same<Keys<Inner<T.SystemStats['memory']>>, 'available' | 'percent' | 'total' | 'used'>>, // api.MemoryStats
  Match<Same<Keys<T.MoveWorkspaceRequest>, 'overwrite' | 'path'>>, // api.MoveWorkspaceRequest
  Match<Same<Keys<T.OpenFile>, 'case' | 'path'>>, // api.OpenFile
  Match<Same<Keys<T.OpenFiles>, 'active' | 'files' | 'panes'>>, // api.OpenFiles
  Match<Same<Keys<T.OpenWorkspaceRequest>, 'path' | 'temporary'>>, // api.OpenWorkspaceRequest
  Match<Same<Keys<T.OrphanCases>, 'files'>>, // api.OrphanCases
  Match<Same<Keys<T.OrphanFile>, 'cases' | 'path' | 'unreadable'>>, // api.OrphanFile
  Match<Same<Keys<T.PageRunEvent>, 'case' | 'data' | 'id' | 'phase' | 'result' | 'run' | 'stream' | 'type'>>, // api.PageRunEvent
  Match<Same<Keys<T.PathRequest>, 'path'>>, // api.PathRequest
  Match<Same<Keys<T.RenameRequest>, 'from' | 'to'>>, // api.RenameRequest
  Match<Same<Keys<T.RunEvent>, 'case' | 'data' | 'id' | 'phase' | 'result' | 'stream' | 'type'>>, // api.RunEvent
  Match<Same<Keys<T.RunInfo>, 'cases' | 'client' | 'cpuPercent' | 'file' | 'folder' | 'id' | 'interactive' | 'memoryBytes' | 'memoryLimitBytes' | 'path' | 'phase' | 'startedAt'>>, // api.RunInfo
  Match<Same<Keys<T.RunList>, 'now' | 'runs'>>, // api.RunList
  Match<Same<Keys<T.RunRequest>, 'cases' | 'client' | 'content' | 'fileName' | 'interactive' | 'language' | 'path' | 'rebuild' | 'stdin'>>, // api.RunRequest
  Match<Same<Keys<T.RunResult>, 'buildReused' | 'compileOutput' | 'compileTimeMs' | 'exitCode' | 'message' | 'peakMemoryAtMost' | 'peakMemoryBytes' | 'runTimeMs' | 'status' | 'stderr' | 'stdout' | 'truncated'>>, // api.RunResult
  Match<Same<Keys<T.RunStarted>, 'id'>>, // api.RunStarted
  Match<Same<Keys<T.SaveBoard>, 'baseVersion' | 'content' | 'folder'>>, // api.SaveBoard
  Match<Same<Keys<T.SaveFileRequest>, 'baseVersion' | 'content' | 'path'>>, // api.SaveFileRequest
  Match<Same<Keys<T.SaveStdin>, 'folder' | 'path' | 'text'>>, // api.SaveStdin
  Match<Same<Keys<T.SavedTestCases>, 'version'>>, // api.SavedTestCases
  Match<Same<Keys<T.SessionEnded>, 'at' | 'ip' | 'reason'>>, // api.SessionEnded
  Match<Same<Keys<T.SessionStatus>, 'ended' | 'password' | 'signOutAfter' | 'signedIn'>>, // api.SessionStatus
  Match<Same<Keys<T.SignInResult>, 'signedIn' | 'takeOver'>>, // api.SignInResult
  Match<Same<Keys<T.SkippedFolder>, 'hidden' | 'path'>>, // api.SkippedFolder
  Match<Same<Keys<T.State>, 'board' | 'caseHeights' | 'casePanel' | 'casesAllShown' | 'expandedFolders' | 'explorerHidden' | 'explorerWidth' | 'ioMode' | 'ioPanelCollapsed' | 'ioPanelWidth' | 'languageOverrides' | 'lastFolder' | 'layout' | 'openFiles' | 'outputCollapsed' | 'recentFiles' | 'recentFolders' | 'stdinCollapsed' | 'stdinHeight' | 'terminal' | 'testCases' | 'timer'>>, // api.State
  Match<Same<Keys<T.StatePatch>, 'board' | 'caseHeights' | 'casePanel' | 'casesAllShown' | 'expandedFolders' | 'explorerHidden' | 'explorerWidth' | 'ioMode' | 'ioPanelCollapsed' | 'ioPanelWidth' | 'languageOverrides' | 'layout' | 'openFiles' | 'outputCollapsed' | 'recentFiles' | 'stdinCollapsed' | 'stdinHeight' | 'terminal' | 'testCases' | 'timer'>>, // api.StatePatch
  Match<Same<Keys<T.StdinRequest>, 'data' | 'eof'>>, // api.StdinRequest
  Match<Same<Keys<T.StdinTexts>, 'texts'>>, // api.StdinTexts
  Match<Same<Keys<T.SystemStats>, 'cpu' | 'folder' | 'memory' | 'time'>>, // api.SystemStats
  Match<Same<Keys<T.TakeOver>, 'ip' | 'since' | 'ticket'>>, // api.TakeOver
  Match<Same<Keys<T.TerminalInfo>, 'cwd' | 'id' | 'title'>>, // api.TerminalInfo
  Match<Same<Keys<T.TerminalLayout>, 'active' | 'dropdownHeight' | 'maximized' | 'open' | 'panelHeight' | 'tabs'>>, // api.TerminalLayout
  Match<Same<Keys<T.TerminalList>, 'disabled' | 'terminals'>>, // api.TerminalList
  Match<Same<Keys<T.TerminalPane>, 'children' | 'cwd' | 'session' | 'sizes' | 'split'>>, // api.TerminalPane
  Match<Same<Keys<T.TerminalTab>, 'focused' | 'name' | 'root'>>, // api.TerminalTab
  Match<Same<Keys<T.TestCase>, 'expected' | 'id' | 'input' | 'note'>>, // api.TestCase
  Match<Same<Keys<T.TestCases>, 'cases' | 'file' | 'path' | 'version'>>, // api.TestCases
  Match<Same<Keys<T.Timer>, 'length' | 'shown' | 'startedAt' | 'stopwatch' | 'timer'>>, // api.Timer
  Match<Same<Keys<T.TreeEntry>, 'name' | 'path' | 'type'>>, // api.TreeEntry
  Match<Same<Keys<T.TreeResult>, 'entries' | 'path'>>, // api.TreeResult
  Match<Same<Keys<T.Workspace>, 'home' | 'missing' | 'name' | 'prompt' | 'recent' | 'root' | 'sep' | 'temporary'>>, // api.Workspace
];
