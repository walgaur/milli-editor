package language

import (
	"slices"
	"testing"
)

func TestJavaMemory(t *testing.T) {
	for _, tt := range []struct {
		limit      int
		flags, env []string
		want       []string
	}{
		{1024, nil, nil, []string{"-Xmx768m"}},
		{1024, []string{"-Xss512m", "-ea", "-Xmn64m"}, []string{"JAVA_TOOL_OPTIONS=-ea", "OTHER=-Xmx1g"}, []string{"-Xmx768m"}},
		{512, nil, nil, []string{"-Xmx384m"}},
		{400, nil, nil, []string{"-Xmx272m"}},
		{256, nil, nil, []string{"-Xmx128m"}},
		{16, nil, nil, []string{"-Xmx8m"}},
		{1024, []string{"-Xmx200m"}, nil, nil},
		{1024, []string{"-Xms900m"}, nil, nil},
		{1024, []string{"-XX:MaxRAMPercentage=50"}, nil, nil},
		{1024, []string{"-XX:MaxHeapSize=1g"}, nil, nil},
		{1024, nil, []string{"JAVA_TOOL_OPTIONS=-ea -Xmx200m"}, nil},
		{1024, nil, []string{"JDK_JAVA_OPTIONS=-Xmx200m"}, nil},
	} {
		if got := javaMemory(tt.limit, tt.flags, tt.env); !slices.Equal(got, tt.want) {
			t.Errorf("limit %d, flags %q, env %q: %q, want %q", tt.limit, tt.flags, tt.env, got, tt.want)
		}
	}
}
