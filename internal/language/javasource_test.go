package language

import "testing"

func TestJavaSource(t *testing.T) {
	const main = "public static void main(String[] args) {}"
	tests := []struct {
		name, file, code string
		want             Source
	}{
		{"named as its class", "Main.java", "public class Main { " + main + " }", Source{FileName: "Main.java", Entry: "Main"}},
		{"another name", "two-sum.java", "public class Main { " + main + " }", Source{FileName: "Main.java", Entry: "Main"}},
		{"no public class: the name stays", "two-sum.java", "class Main { " + main + " }", Source{FileName: "two-sum.java", Entry: "Main"}},
		{"a class before the main one", "a.java", "class Node { int v; }\npublic class Main { " + main + " }", Source{FileName: "Main.java", Entry: "Main"}},
		{"the first with a main", "a.java", "class A { " + main + " } class B { " + main + " }", Source{FileName: "a.java", Entry: "A"}},
		{"in a package", "a.java", "package com . acme;\nimport java.util.*;\npublic final class App { " + main + " }", Source{FileName: "App.java", Entry: "com.acme.App"}},
		{"modifiers and annotations", "a.java", "@SuppressWarnings({\"a\", \"b\"}) @Foo(Bar.class)\npublic abstract sealed class Main permits X { " + main + " }", Source{FileName: "Main.java", Entry: "Main"}},
		{"nested public classes don't count", "a.java", "class Main { public static class Pair { void main() {} } " + main + " }", Source{FileName: "a.java", Entry: "Main"}},
		{"comments and strings don't count", "a.java", "// public class No {\n/* public class No2 { */\nclass Main { String s = \"} public class No3 {\"; char c = '\"', d = '{', e = '\\''; String t = \"\"\"\n } \"public\" class No4 { \\\"\"\" \"\"\"; " + main + " }", Source{FileName: "a.java", Entry: "Main"}},
		{"records, enums, interfaces", "a.java", "record Point(int x, int y) {} enum E { A { void main() {} } } interface I {} public class Main { " + main + " }", Source{FileName: "Main.java", Entry: "Main"}},
		{"a generic record", "a.java", "public record Box<T>(T v) { " + main + " }", Source{FileName: "Box.java", Entry: "Box"}},
		{"an anonymous class's main isn't the class's", "a.java", "class A { Object o = f(new B() { void main() {} }); } class Main { " + main + " }", Source{FileName: "a.java", Entry: "Main"}},
		{"no main at all: java says so", "a.java", "class A {} class B {}", Source{FileName: "a.java", Entry: "A"}},
		{"Java 25's short form", "Hello.java", "void main() { IO.println(\"hi\"); }", Source{FileName: "Hello.java", Entry: "Hello"}},
		{"the short form, a name no class can have", "two-sum.java", "record P(int x) {}\nvoid main() {}", Source{FileName: "Main.java", Entry: "Main"}},
		{"letters of other scripts", "a.java", "public class Lösung { " + main + " }", Source{FileName: "Lösung.java", Entry: "Lösung"}},
		{"two public classes", "a.java", "public class A { " + main + " } public class B {}", Source{FileName: "a.java", Direct: true}},
		{"nothing in it", "a.java", "// later\n", Source{FileName: "a.java", Direct: true}},
		{"unfinished", "a.java", "public class Main { String s = \"abc", Source{FileName: "Main.java", Entry: "Main"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := javaSource(tt.file, tt.code); got != tt.want {
				t.Fatalf("got %+v, want %+v", got, tt.want)
			}
		})
	}
}

// Flags the compiler needs too, or a class path in the environment, leave it to java.
func TestJavaPlan(t *testing.T) {
	java, _ := MustDefault().Get("java")
	code := "public class Main { public static void main(String[] a) {} }"
	for _, tt := range []struct {
		flags, env []string
		direct     bool
	}{
		{nil, []string{"PATH=/bin", "CLASSPATH="}, false},
		{[]string{"-Xss512m", "-ea", "-Dcp=x"}, nil, false},
		{[]string{"--enable-preview"}, nil, true},
		{[]string{"-cp", "lib.jar"}, nil, true},
		{[]string{"--source=21"}, nil, true},
		{nil, []string{"CLASSPATH=lib.jar"}, true},
	} {
		p := java.Plan("two-sum.java", code, tt.flags, tt.env)
		if p.Direct != tt.direct || (len(p.Build) == 0) != tt.direct || (p.FileName == "two-sum.java") != tt.direct {
			t.Errorf("flags %q, env %q: %+v", tt.flags, tt.env, p)
		}
	}
}

func FuzzJavaSource(f *testing.F) {
	f.Add("public class A { /* \" ' \"\"\" */ }")
	f.Fuzz(func(t *testing.T, code string) {
		if s := javaSource("a.java", code); s.FileName == "" || (s.Entry == "" && !s.Direct) {
			t.Fatalf("%q: %+v", code, s)
		}
	})
}
