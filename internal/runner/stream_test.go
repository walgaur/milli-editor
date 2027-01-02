package runner

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"milli/internal/api"
)

func TestSplitIncompleteUTF8(t *testing.T) {
	e := "é" // 2 bytes
	euro := "€"
	tests := []struct {
		name           string
		in             []byte
		complete, rest string
	}{
		{"ascii", []byte("abc"), "abc", ""},
		{"empty", nil, "", ""},
		{"complete multibyte", []byte("a" + e), "a" + e, ""},
		{"split 2-byte", []byte("a" + e[:1]), "a", e[:1]},
		{"split 3-byte after 1", []byte("x" + euro[:1]), "x", euro[:1]},
		{"split 3-byte after 2", []byte("x" + euro[:2]), "x", euro[:2]},
		{"invalid byte passes through", []byte{'a', 0xff}, "a\xff", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, r := splitIncompleteUTF8(tt.in)
			if string(c) != tt.complete || string(r) != tt.rest {
				t.Fatalf("split(%q) = %q, %q; want %q, %q", tt.in, c, r, tt.complete, tt.rest)
			}
		})
	}
}

func TestEventObserverKeepsCharactersWholeAndOrdered(t *testing.T) {
	var mu sync.Mutex
	var events []api.RunEvent
	s := newEventObserver(func(evs []api.RunEvent) {
		mu.Lock()
		events = append(events, evs...)
		mu.Unlock()
	})
	e := []byte("é")
	s.Phase(api.PhaseRunning)
	s.Output(StreamStdout, []byte("h"))
	s.Output(StreamStdout, e[:1])
	time.Sleep(40 * time.Millisecond) // force a flush between the two halves
	s.Output(StreamStdout, e[1:])
	s.Output(StreamStderr, []byte("err"))
	s.close()

	var stdout, stderr strings.Builder
	for i, ev := range events {
		if ev.Type == api.RunEventOutput && !strings.ContainsRune(ev.Data, '\uFFFD') {
			if ev.Stream == api.StreamStdout {
				stdout.WriteString(ev.Data)
			} else {
				stderr.WriteString(ev.Data)
			}
		} else if ev.Type == api.RunEventOutput {
			t.Fatalf("event %d has a broken character: %q", i, ev.Data)
		}
	}
	if events[0].Type != api.RunEventPhase || stdout.String() != "hé" || stderr.String() != "err" {
		t.Fatalf("events = %+v", events)
	}
}

// streamRecorder collects events from a run started with Start and lets tests wait for conditions.
type streamRecorder struct {
	mu     sync.Mutex
	events []api.RunEvent
	times  []time.Time
	notify chan struct{}
}

func newRecorder() *streamRecorder { return &streamRecorder{notify: make(chan struct{}, 1)} }

func (r *streamRecorder) emit(e api.RunEvent) {
	r.mu.Lock()
	r.events = append(r.events, e)
	r.times = append(r.times, time.Now())
	r.mu.Unlock()
	select {
	case r.notify <- struct{}{}:
	default:
	}
}

func (r *streamRecorder) output(stream api.OutputStream) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var b strings.Builder
	for _, e := range r.events {
		if e.Type == api.RunEventOutput && e.Stream == stream {
			b.WriteString(e.Data)
		}
	}
	return b.String()
}

func (r *streamRecorder) id() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.events {
		if e.Type == api.RunEventStarted {
			return e.ID
		}
	}
	return ""
}

func (r *streamRecorder) result() *api.RunResult {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.events {
		if e.Type == api.RunEventResult {
			return e.Result
		}
	}
	return nil
}

// waitFor polls cond until it holds or the timeout passes.
func (r *streamRecorder) waitFor(t *testing.T, what string, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.After(timeout)
	for !cond() {
		select {
		case <-r.notify:
		case <-time.After(20 * time.Millisecond):
		case <-deadline:
			t.Fatalf("timed out waiting for %s; events: %+v", what, r.events)
		}
	}
}

func startStream(t *testing.T, r *Runner, ctx context.Context, req Request) (*streamRecorder, <-chan struct{}) {
	t.Helper()
	rec := newRecorder()
	done := make(chan struct{})
	_, err := r.Start(ctx, req, func(e api.RunEvent) {
		rec.emit(e)
		if e.Type == api.RunEventResult {
			close(done)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	return rec, done
}

// Output must stream in batch runs too (STDIN given up front), where stdout is a pipe and C
// stdio would otherwise hold everything until exit.
func TestRunStreamDeliversOutputLive(t *testing.T) {
	tests := []struct{ name, lang, file, content string }{
		{"python", "python", "live.py", "import time\nprint('first')\ntime.sleep(0.8)\nprint('second')\n"},
		{"c printf", "c", "live.c", "#define _DEFAULT_SOURCE\n#include <stdio.h>\n#include <unistd.h>\nint main(void){printf(\"first\\n\");usleep(800000);printf(\"second\\n\");return 0;}\n"},
		{"c++ cout", "cpp", "live.cpp", "#include <iostream>\n#include <unistd.h>\nint main(){std::cout<<\"first\\n\";usleep(800000);std::cout<<\"second\\n\";}\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			requireToolchain(t, tt.lang)
			r := newTestRunner(t, nil)
			rec, done := startStream(t, r, context.Background(), Request{FileName: tt.file, Content: tt.content, Stdin: "unused"})
			rec.waitFor(t, "first line", 30*time.Second, func() bool { return strings.Contains(rec.output(api.StreamStdout), "first") })
			if rec.result() != nil {
				t.Fatal("result arrived before the program finished")
			}
			firstAt := time.Now()
			<-done
			if res := rec.result(); res == nil || res.Status != api.StatusSuccess || res.Stdout != "" {
				t.Fatalf("result = %+v (output must not be repeated in the result)", res)
			}
			if got := rec.output(api.StreamStdout); got != "first\nsecond\n" {
				t.Fatalf("stdout = %q", got)
			}
			if elapsed := time.Since(firstAt); elapsed < 400*time.Millisecond {
				t.Fatalf("first line was not live: program ended only %v after it arrived", elapsed)
			}
			if rec.events[0].Type != api.RunEventStarted {
				t.Fatalf("first event = %+v", rec.events[0])
			}
		})
	}
}

func TestRunStreamInteractive(t *testing.T) {
	tests := []struct {
		name, lang, file, content, prompt, input, want string
	}{
		{
			name: "python", lang: "python", file: "ask.py",
			content: "name = input('name? ')\nprint('hi', name)\n",
			prompt:  "name? ", input: "bob\n", want: "name? hi bob\n",
		},
		{
			name: "c prompt without newline", lang: "c", file: "ask.c",
			content: "#include <stdio.h>\nint main(void){int n;printf(\"n: \");if(scanf(\"%d\",&n)!=1)return 1;printf(\"%d\\n\",n*2);return 0;}\n",
			prompt:  "n: ", input: "21\n", want: "n: 42\n",
		},
		{
			name: "c++ with sync_with_stdio(false)", lang: "cpp", file: "ask.cpp",
			content: "#include <iostream>\nint main(){std::ios::sync_with_stdio(false);int n;std::cout<<\"n: \";std::cin>>n;std::cout<<n+1<<'\\n';}\n",
			prompt:  "n: ", input: "41\n", want: "n: 42\n",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			requireToolchain(t, tt.lang)
			r := newTestRunner(t, nil)
			rec, done := startStream(t, r, context.Background(), Request{FileName: tt.file, Content: tt.content, Interactive: true})
			// The prompt must arrive while the program is still waiting for input.
			rec.waitFor(t, "prompt", 30*time.Second, func() bool { return rec.output(api.StreamStdout) == tt.prompt })
			if err := r.WriteStdin(rec.id(), tt.input, false); err != nil {
				t.Fatal(err)
			}
			<-done
			if res := rec.result(); res == nil || res.Status != api.StatusSuccess {
				t.Fatalf("result = %+v, compile/stderr: %q %q", res, rec.output(api.StreamCompile), rec.output(api.StreamStderr))
			}
			if got := rec.output(api.StreamStdout); got != tt.want {
				t.Fatalf("stdout = %q, want %q", got, tt.want)
			}
			if err := r.WriteStdin(rec.id(), "late", false); !errors.Is(err, ErrRunNotFound) {
				t.Fatalf("stdin after the run ended: %v", err)
			}
		})
	}
}

func TestRunStreamEOFAndInitialInput(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	rec, done := startStream(t, r, context.Background(), Request{
		FileName:    "count.py",
		Content:     "import sys\ndata = sys.stdin.read()\nprint(repr(data))\n",
		Stdin:       "pre\n",
		Interactive: true,
	})
	rec.waitFor(t, "run id", 10*time.Second, func() bool { return rec.id() != "" })
	if err := r.WriteStdin(rec.id(), "typed", true); err != nil {
		t.Fatal(err)
	}
	if err := r.WriteStdin(rec.id(), "more", false); !errors.Is(err, ErrStdinClosed) && !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("stdin after EOF: %v", err)
	}
	<-done
	if got := rec.output(api.StreamStdout); got != "'pre\\ntyped'\n" {
		t.Fatalf("stdout = %q", got)
	}
}

func TestRunStreamStopWhileWaitingForInput(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	ctx, cancel := context.WithCancel(context.Background())
	rec, done := startStream(t, r, ctx, Request{FileName: "wait.py", Content: "print('ready', flush=True)\ninput()\n", Interactive: true})
	rec.waitFor(t, "ready", 10*time.Second, func() bool { return strings.Contains(rec.output(api.StreamStdout), "ready") })
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("stop did not end a run that was waiting for input")
	}
	if res := rec.result(); res == nil || res.Status != api.StatusStopped {
		t.Fatalf("result = %+v", res)
	}
	assertTempEmpty(t, r)
}

func TestRunStreamBatchModeStillCloses(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	rec, done := startStream(t, r, context.Background(), Request{
		FileName: "batch.py",
		Content:  "import sys\nprint(len(sys.stdin.read()))\n",
		Stdin:    "abc",
	})
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("non-interactive run waited for more input")
	}
	if got := rec.output(api.StreamStdout); got != "3\n" {
		t.Fatalf("stdout = %q", got)
	}
}

// Test case runs compile once, run the program per input, tag output with its case, and keep
// going after a failing case.
func TestRunStreamCases(t *testing.T) {
	tests := []struct{ name, lang, file, content string }{
		{"python", "python", "cases.py", "import sys\nn = int(input())\nif n < 0:\n    print('neg', file=sys.stderr)\n    sys.exit(3)\nprint(n * 2)\n"},
		{"c++", "cpp", "cases.cpp", "#include <iostream>\nint main(){int n;std::cin>>n;if(n<0){std::cerr<<\"neg\\n\";return 3;}std::cout<<n*2<<\"\\n\";}\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			requireToolchain(t, tt.lang)
			r := newTestRunner(t, nil)
			rec, done := startStream(t, r, context.Background(), Request{FileName: tt.file, Content: tt.content, Cases: []string{"2\n", "-1\n", "21\n"}})
			<-done

			compiles := 0
			stdout := map[int]string{}
			stderr := map[int]string{}
			results := map[int]*api.RunResult{}
			started := []int{}
			for _, e := range rec.events {
				switch {
				case e.Type == api.RunEventPhase && e.Phase == api.PhaseCompiling:
					compiles++
				case e.Type == api.RunEventCaseStart:
					started = append(started, *e.Case)
				case e.Type == api.RunEventOutput && e.Case != nil && e.Stream == api.StreamStdout:
					stdout[*e.Case] += e.Data
				case e.Type == api.RunEventOutput && e.Case != nil && e.Stream == api.StreamStderr:
					stderr[*e.Case] += e.Data
				case e.Type == api.RunEventOutput && e.Stream != api.StreamCompile:
					t.Fatalf("program output without a case: %+v", e)
				case e.Type == api.RunEventCaseResult:
					if _, seen := results[*e.Case]; seen || e.Result == nil {
						t.Fatalf("bad case result %+v", e)
					}
					results[*e.Case] = e.Result
				}
			}
			if tt.lang == "cpp" && compiles != 1 {
				t.Fatalf("compiled %d times, want once", compiles)
			}
			if len(started) != 3 || started[0] != 0 || started[2] != 2 {
				t.Fatalf("cases started = %v", started)
			}
			if stdout[0] != "4\n" || stdout[1] != "" || stdout[2] != "42\n" || stderr[1] != "neg\n" {
				t.Fatalf("stdout = %v, stderr = %v", stdout, stderr)
			}
			if results[0].Status != api.StatusSuccess || results[1].Status != api.StatusRuntimeError || *results[1].ExitCode != 3 ||
				results[2].Status != api.StatusSuccess || results[0].RunTimeMs == nil {
				t.Fatalf("results = %+v %+v %+v", results[0], results[1], results[2])
			}
			if res := rec.result(); res == nil || res.Status != api.StatusSuccess {
				t.Fatalf("overall result = %+v", res)
			}
		})
	}
}

// Every test case starts in a clean folder: what another wrote, changed or locked away isn't
// there, and nothing is left afterwards.
func TestCasesHaveTheirOwnFolder(t *testing.T) {
	tests := []struct{ name, lang, file, content, want string }{
		{"python", "python", "s.py", "import os\nprint(sorted(os.listdir()), len(open('s.py').read()) > 200)\n" +
			"os.makedirs('d/e'); open('d/e/x', 'w').close(); os.chmod('d/e', 0); os.chmod('d', 0)\n" +
			"open('out.txt', 'a').write('x')\nopen('s.py', 'w').close()\n", "['s.py'] True\n"},
		{"c++", "cpp", "s.cpp", "#include <cstdio>\n#include <filesystem>\nint main(){int n=0;for(auto&e:std::filesystem::directory_iterator(\".\")){(void)e;n++;}" +
			"std::printf(\"%d\\n\",n);std::fclose(std::fopen(\"out.txt\",\"a\"));std::remove(\"s\");}\n", "3\n"}, // the source, the program and Milli's helper
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			requireToolchain(t, tt.lang)
			r := newTestRunner(t, nil)
			rec, done := startStream(t, r, context.Background(), Request{FileName: tt.file, Content: tt.content, Cases: []string{"", "", ""}})
			<-done
			out := map[int]string{}
			for _, e := range rec.events {
				if e.Type == api.RunEventOutput && e.Case != nil {
					out[*e.Case] += e.Data
				}
			}
			for i := range 3 {
				if out[i] != tt.want {
					t.Errorf("case %d printed %q, want %q", i+1, out[i], tt.want)
				}
			}
			assertTempEmpty(t, r)
		})
	}
}

func TestRunStreamCasesCompileErrorAndStop(t *testing.T) {
	requireToolchain(t, "cpp")
	r := newTestRunner(t, nil)
	rec, done := startStream(t, r, context.Background(), Request{FileName: "bad.cpp", Content: "int main( {", Cases: []string{"1", "2"}})
	<-done
	for _, e := range rec.events {
		if e.Type == api.RunEventCaseStart {
			t.Fatal("a case ran despite the compile error")
		}
	}
	if res := rec.result(); res == nil || res.Status != api.StatusCompileError {
		t.Fatalf("result = %+v", res)
	}

	requireToolchain(t, "python")
	ctx, cancel := context.WithCancel(context.Background())
	rec, done = startStream(t, r, ctx, Request{FileName: "slow.py", Content: "import time\ntime.sleep(30)\n", Cases: []string{"", "", ""}})
	rec.waitFor(t, "first case", 30*time.Second, func() bool {
		rec.mu.Lock()
		defer rec.mu.Unlock()
		for _, e := range rec.events {
			if e.Type == api.RunEventCaseStart {
				return true
			}
		}
		return false
	})
	cancel()
	<-done
	starts := 0
	for _, e := range rec.events {
		if e.Type == api.RunEventCaseStart {
			starts++
		}
	}
	if res := rec.result(); res == nil || res.Status != api.StatusStopped || starts != 1 {
		t.Fatalf("result = %+v after %d cases", res, starts)
	}
}

func TestRunCasesValidation(t *testing.T) {
	r := newTestRunner(t, nil)
	for name, req := range map[string]Request{
		"interactive": {FileName: "a.py", Cases: []string{"1"}, Interactive: true},
		"too many":    {FileName: "a.py", Cases: make([]string, api.MaxRunInputs+1)},
		"too large":   {FileName: "a.py", Cases: []string{strings.Repeat("x", api.MaxTestBytes+1)}},
		"stdin large": {FileName: "a.py", Stdin: strings.Repeat("x", api.MaxTestBytes+1)},
	} {
		if res := runBuffered(r, context.Background(), req); res.Status != api.StatusInvalidRequest {
			t.Errorf("%s: status = %s", name, res.Status)
		}
	}
}

// A file's cases and its STDIN text fit in one run.
func TestRunFullSetOfInputs(t *testing.T) {
	requireToolchain(t, "python")
	r := newTestRunner(t, nil)
	inputs := make([]string, api.MaxRunInputs)
	rec, ended := startStream(t, r, t.Context(), Request{FileName: "a.py", Content: "print('ok')\n", Cases: inputs})
	<-ended
	done := 0
	for _, e := range rec.events {
		if e.Type == api.RunEventCaseResult && e.Result.Status == api.StatusSuccess {
			done++
		}
	}
	if res := rec.result(); res == nil || res.Status != api.StatusSuccess || done != len(inputs) {
		t.Fatalf("result = %+v after %d of %d inputs", res, done, len(inputs))
	}
}

// The time limit stops a program that runs too long (and the next case still runs); the
// console has none, as the program may be waiting for input there. Each part mostly waits, so
// they run side by side.
func TestTimeLimit(t *testing.T) {
	requireToolchain(t, "python")
	limited := func(t *testing.T, seconds int) *Runner {
		return newTestRunner(t, func(s *api.Settings) { s.Limits.TimeLimitSec = seconds })
	}
	const limit = 3 // room for a slow start on a busy machine
	loop := "import sys\nif sys.stdin.read().strip() == 'loop':\n    while True:\n        pass\nprint('ok')\n"
	slow := "import time\ntime.sleep(3.5)\nprint('done')\n"

	t.Run("plain run", func(t *testing.T) {
		t.Parallel()
		res := runBuffered(limited(t, limit), context.Background(), Request{FileName: "loop.py", Content: loop, Stdin: "loop"})
		if res.Status != api.StatusTimeLimitExceeded || res.RunTimeMs == nil || *res.RunTimeMs < 3000 || *res.RunTimeMs > 8000 {
			t.Fatalf("%s after %v ms (%s)", res.Status, res.RunTimeMs, res.Message)
		}
		if res.Message != "Time limit of 3 s exceeded; the program was stopped." {
			t.Errorf("message = %q", res.Message)
		}
	})
	t.Run("cases", func(t *testing.T) {
		t.Parallel()
		rec, done := startStream(t, limited(t, limit), context.Background(), Request{FileName: "loop.py", Content: loop, Cases: []string{"loop", "quick"}})
		<-done
		results := map[int]*api.RunResult{}
		for _, e := range rec.events {
			if e.Type == api.RunEventCaseResult {
				results[*e.Case] = e.Result
			}
		}
		if results[0] == nil || results[0].Status != api.StatusTimeLimitExceeded || results[1] == nil || results[1].Status != api.StatusSuccess {
			t.Fatalf("%+v, %+v", results[0], results[1])
		}
		if res := rec.result(); res == nil || res.Status != api.StatusSuccess {
			t.Fatalf("overall: %+v", res)
		}
	})
	t.Run("console", func(t *testing.T) {
		t.Parallel()
		rec, done := startStream(t, limited(t, limit), context.Background(), Request{FileName: "slow.py", Content: slow, Interactive: true})
		<-done
		if res := rec.result(); res == nil || res.Status != api.StatusSuccess {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("no limit set", func(t *testing.T) {
		t.Parallel()
		if res := runBuffered(limited(t, 0), context.Background(), Request{FileName: "slow.py", Content: slow}); res.Status != api.StatusSuccess {
			t.Fatal(res.Status)
		}
	})
}
