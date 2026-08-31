package metrics

import (
	"strings"
	"testing"
)

func TestRenderCarriesServerIDLabel(t *testing.T) {
	out := NewCollector("srv-123", "box").Render()
	for _, want := range []string{
		`aiops_agent_up{server_id="srv-123",instance="box"} 1`,
		"node_cpu_seconds_total{",
		"node_memory_MemTotal_bytes{",
		"node_filesystem_size_bytes{",
		"# TYPE node_cpu_seconds_total counter",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("exposition missing %q", want)
		}
	}
	// The Agent Engine scopes PromQL by server_id; every series needs the label.
	for _, line := range strings.Split(out, "\n") {
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if !strings.Contains(line, `server_id="srv-123"`) {
			t.Fatalf("series without server_id label: %s", line)
		}
	}
}
