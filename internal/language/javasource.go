package language

import (
	"path/filepath"
	"slices"
	"strings"
	"unicode"
)

// javaSource finds what javac and java need to know about a Java source: the name its file
// must have (javac wants a public class in a file named after it; Milli lets the file be
// called anything) and the class to start (the first one with a main method). It reads the
// source's outline only; whatever is wrong in it is javac's to say.
func javaSource(fileName, content string) Source {
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	o := javaOutline(content)
	src := Source{FileName: stem + ".java"}

	// Java 25's short form, `void main() { … }` with no class around it: the class is named
	// after the file, which must then be a possible class name.
	if o.bareMain {
		if !javaIdentifier(stem) {
			stem = "Main"
		}
		return Source{FileName: stem + ".java", Entry: stem}
	}

	public := 0
	for _, t := range o.types {
		if t.public {
			public++
			src.FileName = t.name + ".java"
		}
	}
	// Two public classes in one file: javac refuses, `java File.java` doesn't. No class at
	// all: java says so.
	if public > 1 || len(o.types) == 0 {
		return Source{FileName: fileName, Direct: true}
	}
	entry := o.types[0]
	if i := slices.IndexFunc(o.types, func(t javaType) bool { return t.main }); i >= 0 {
		entry = o.types[i]
	}
	src.Entry = o.pkg + entry.name
	return src
}

// javaType is a class (interface, enum, record) at the top level of a source.
type javaType struct {
	name         string
	public, main bool // main: it declares `void main(`
}

type outline struct {
	pkg      string // "a.b." or ""
	types    []javaType
	bareMain bool // a main method outside any class
}

func javaOutline(content string) outline {
	var o outline
	toks := javaTokens(content)
	at := func(i int) string {
		if i >= 0 && i < len(toks) {
			return toks[i]
		}
		return ""
	}
	braces, parens := 0, 0
	public := false // seen since the last declaration ended
	for i, tok := range toks {
		switch tok {
		case "(":
			if parens == 0 && at(i-1) == "main" && at(i-2) == "void" {
				if braces == 0 {
					o.bareMain = true
				} else if braces == 1 && len(o.types) > 0 {
					o.types[len(o.types)-1].main = true
				}
			}
			parens++
		case ")":
			parens = max(parens-1, 0)
		}
		if parens > 0 { // an annotation's or a call's arguments, braces and all
			continue
		}
		switch tok {
		case "{":
			braces++
			continue
		case "}":
			braces = max(braces-1, 0)
			public = false
			continue
		}
		if braces > 0 {
			continue
		}
		switch tok {
		case ";":
			public = false
		case "public":
			public = true
		case "package":
			o.pkg = ""
			for j := i + 1; at(j) != ";" && at(j) != ""; j++ {
				o.pkg += at(j)
			}
			o.pkg += "."
		case "class", "interface", "enum", "record":
			name := at(i + 1)
			if at(i-1) == "." || !javaIdentifier(name) {
				continue
			}
			if tok == "record" && at(i+2) != "(" && at(i+2) != "<" { // a name elsewhere
				continue
			}
			o.types = append(o.types, javaType{name: name, public: public})
		}
	}
	return o
}

// javaTokens splits a source into words and single signs, without comments, strings and
// character literals.
func javaTokens(s string) []string {
	var toks []string
	for i := 0; i < len(s); {
		switch rest := s[i:]; {
		case strings.HasPrefix(rest, "//"):
			i += until(rest, "\n", 2)
		case strings.HasPrefix(rest, "/*"):
			i += until(rest, "*/", 2)
		case strings.HasPrefix(rest, `"""`):
			i += literal(rest, `"""`)
		case rest[0] == '"' || rest[0] == '\'':
			i += literal(rest, rest[:1])
		default:
			n := strings.IndexFunc(rest, func(r rune) bool { return !javaWord(r) })
			if n < 0 {
				n = len(rest)
			}
			if n > 0 {
				toks = append(toks, rest[:n])
				i += n
				continue
			}
			if c := rest[0]; c > ' ' {
				toks = append(toks, rest[:1])
			}
			i++
		}
	}
	return toks
}

// until is the length of s up to and with end, looked for from byte from on.
func until(s, end string, from int) int {
	if i := strings.Index(s[from:], end); i >= 0 {
		return from + i + len(end)
	}
	return len(s)
}

// literal is the length of the string or character literal s starts with. One left open
// ends with its line (a text block, with the file).
func literal(s, quote string) int {
	for i := len(quote); i < len(s); i++ {
		switch {
		case s[i] == '\\':
			i++
		case strings.HasPrefix(s[i:], quote):
			return i + len(quote)
		case s[i] == '\n' && len(quote) == 1:
			return i
		}
	}
	return len(s)
}

func javaWord(r rune) bool {
	return r == '_' || r == '$' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

// javaIdentifier reports whether s can name a class (reserved words aside: they can't be
// the name of a file javac would take either).
func javaIdentifier(s string) bool {
	for i, r := range s {
		if !javaWord(r) || (i == 0 && unicode.IsDigit(r)) {
			return false
		}
	}
	return s != ""
}
