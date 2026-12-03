// Monaco's language definition modules (no published typings): milli uses only their
// language configuration (comments, brackets, auto-closing, indentation); coloring comes from
// VS Code's TextMate grammars.
declare module 'monaco-editor/languages/definitions/cpp/cpp' {
  export const conf: import('monaco-editor/editor/editor.api').languages.LanguageConfiguration;
}
declare module 'monaco-editor/languages/definitions/python/python' {
  export const conf: import('monaco-editor/editor/editor.api').languages.LanguageConfiguration;
}
declare module 'monaco-editor/languages/definitions/java/java' {
  export const conf: import('monaco-editor/editor/editor.api').languages.LanguageConfiguration;
}
declare module 'monaco-editor/languages/definitions/javascript/javascript' {
  export const conf: import('monaco-editor/editor/editor.api').languages.LanguageConfiguration;
}
