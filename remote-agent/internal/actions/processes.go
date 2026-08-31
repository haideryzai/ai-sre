package actions

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

// sampleWindow is the gap between the two /proc samples used to derive CPU
// percentages. Short enough to keep the action snappy, long enough to be
// meaningful on a busy box.
const sampleWindow = 300 * time.Millisecond

type procSample struct {
	pid     int
	ppid    int
	name    string
	cmd     string
	state   string
	jiffies uint64 // utime + stime
	rssKB   uint64
}

type processInfo struct {
	PID    int     `json:"pid"`
	PPID   int     `json:"ppid"`
	Name   string  `json:"name"`
	Cmd    string  `json:"cmd"`
	State  string  `json:"state"`
	CPUPct float64 `json:"cpu_pct"`
	RSSKB  uint64  `json:"rss_kb"`
}

// getProcesses returns the top processes by CPU or memory. Args:
//
//	limit int    (default 20, max 200)
//	sort  string ("cpu" | "mem", default "cpu")
func getProcesses(ctx context.Context, args map[string]any, emit Emit) (any, error) {
	limit := argInt(args, "limit", 20, 200)
	sortBy := argString(args, "sort", "cpu")

	first, firstTotal, err := sampleProcs()
	if err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(sampleWindow):
	}
	second, secondTotal, err := sampleProcs()
	if err != nil {
		return nil, err
	}

	cpuCount := float64(runtime.NumCPU())
	totalDelta := float64(secondTotal - firstTotal)
	out := make([]processInfo, 0, len(second))
	for pid, p := range second {
		pct := 0.0
		if prev, ok := first[pid]; ok && totalDelta > 0 && p.jiffies >= prev.jiffies {
			pct = float64(p.jiffies-prev.jiffies) / totalDelta * 100 * cpuCount
		}
		out = append(out, processInfo{
			PID: p.pid, PPID: p.ppid, Name: p.name, Cmd: p.cmd, State: p.state,
			CPUPct: round2(pct), RSSKB: p.rssKB,
		})
	}

	if sortBy == "mem" {
		sort.Slice(out, func(i, j int) bool { return out[i].RSSKB > out[j].RSSKB })
	} else {
		sort.Slice(out, func(i, j int) bool { return out[i].CPUPct > out[j].CPUPct })
	}
	total := len(out)
	if len(out) > limit {
		out = out[:limit]
	}

	if emit != nil {
		var b strings.Builder
		fmt.Fprintf(&b, "%-8s %-6s %-8s %s\n", "PID", "CPU%", "RSS_MB", "NAME")
		for _, p := range out {
			fmt.Fprintf(&b, "%-8d %-6.1f %-8.1f %s\n", p.PID, p.CPUPct, float64(p.RSSKB)/1024, p.name())
		}
		emit(b.String())
	}
	return map[string]any{"total": total, "sort": sortBy, "processes": out}, nil
}

func (p processInfo) name() string {
	if p.Cmd != "" {
		return truncate(p.Cmd, 80)
	}
	return p.Name
}

// sampleProcs reads every readable /proc/<pid>/stat plus the system-wide CPU
// total, both in jiffies.
func sampleProcs() (map[int]procSample, uint64, error) {
	total, err := totalCPUJiffies()
	if err != nil {
		return nil, 0, err
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil, 0, err
	}
	procs := make(map[int]procSample, len(entries))
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue // not a pid directory
		}
		p, err := readProcStat(pid)
		if err != nil {
			continue // process exited mid-scan, or unreadable
		}
		procs[pid] = p
	}
	return procs, total, nil
}

// readProcStat parses /proc/<pid>/stat. The comm field is parenthesised and may
// contain spaces, so everything is indexed relative to the final ')'.
func readProcStat(pid int) (procSample, error) {
	raw, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return procSample{}, err
	}
	line := string(raw)
	open := strings.IndexByte(line, '(')
	closeIdx := strings.LastIndexByte(line, ')')
	if open < 0 || closeIdx < 0 || closeIdx < open {
		return procSample{}, fmt.Errorf("malformed stat for pid %d", pid)
	}
	name := line[open+1 : closeIdx]
	fields := strings.Fields(line[closeIdx+1:]) // fields[0] is field 3 (state)
	if len(fields) < 22 {
		return procSample{}, fmt.Errorf("short stat for pid %d", pid)
	}
	utime, _ := strconv.ParseUint(fields[11], 10, 64)    // field 14
	stime, _ := strconv.ParseUint(fields[12], 10, 64)    // field 15
	rssPages, _ := strconv.ParseUint(fields[21], 10, 64) // field 24
	ppid, _ := strconv.Atoi(fields[1])                   // field 4

	return procSample{
		pid:     pid,
		ppid:    ppid,
		name:    name,
		cmd:     readCmdline(pid),
		state:   fields[0],
		jiffies: utime + stime,
		rssKB:   rssPages * uint64(os.Getpagesize()) / 1024,
	}, nil
}

func readCmdline(pid int) string {
	raw, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline"))
	if err != nil || len(raw) == 0 {
		return ""
	}
	return strings.TrimSpace(strings.ReplaceAll(strings.TrimRight(string(raw), "\x00"), "\x00", " "))
}

// totalCPUJiffies sums the aggregate "cpu" line of /proc/stat.
func totalCPUJiffies() (uint64, error) {
	raw, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(line, "cpu ") {
			continue
		}
		var total uint64
		for _, f := range strings.Fields(line)[1:] {
			v, err := strconv.ParseUint(f, 10, 64)
			if err != nil {
				continue
			}
			total += v
		}
		return total, nil
	}
	return 0, fmt.Errorf("no aggregate cpu line in /proc/stat")
}

func round2(f float64) float64 {
	return float64(int(f*100+0.5)) / 100
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n-1] + "…"
}
