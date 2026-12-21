// Package metrics exposes node metrics in Prometheus text format for scraping
// (docs/ARCHITECTURE.md §5.1). Metric names follow node_exporter conventions so existing
// PromQL and Grafana panels work unchanged.
//
// Every series carries a server_id label: the Agent Engine scopes its queries
// with server_id="<id>" (agent-engine/app/tools/prometheus.py), so metrics
// without that label would be invisible to an investigation.
package metrics

import (
	"bufio"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Collector renders the agent's metric exposition.
type Collector struct {
	ServerID string
	Hostname string
	started  time.Time
}

func NewCollector(serverID, hostname string) *Collector {
	return &Collector{ServerID: serverID, Hostname: hostname, started: time.Now()}
}

// Handler serves /metrics and /healthz.
func (c *Collector) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		_, _ = w.Write([]byte(c.Render()))
	})
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"ok":true,"server_id":%q,"uptime_s":%d}`+"\n",
			c.ServerID, int(time.Since(c.started).Seconds()))
	})
	return mux
}

// Render builds the full exposition text for one scrape.
func (c *Collector) Render() string {
	var b strings.Builder
	labels := fmt.Sprintf(`server_id=%q,instance=%q`, c.ServerID, c.Hostname)

	write := func(name, help, typ string, samples map[string]float64) {
		if len(samples) == 0 {
			return
		}
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s %s\n", name, help, name, typ)
		keys := make([]string, 0, len(samples))
		for k := range samples {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			all := labels
			if k != "" {
				all += "," + k
			}
			fmt.Fprintf(&b, "%s{%s} %g\n", name, all, samples[k])
		}
	}

	write("aiops_agent_up", "1 when the agent is running.", "gauge",
		map[string]float64{"": 1})
	write("aiops_agent_uptime_seconds", "Seconds since the agent started.", "gauge",
		map[string]float64{"": time.Since(c.started).Seconds()})

	if cpu, err := cpuSeconds(); err == nil {
		write("node_cpu_seconds_total", "Seconds the CPUs spent in each mode.", "counter", cpu)
	}
	if mem, err := memory(); err == nil {
		for name, v := range mem {
			write("node_memory_"+name+"_bytes", "Memory information field "+name+".", "gauge",
				map[string]float64{"": v})
		}
	}
	if load, err := loadavg(); err == nil {
		write("node_load1", "1m load average.", "gauge", map[string]float64{"": load[0]})
		write("node_load5", "5m load average.", "gauge", map[string]float64{"": load[1]})
		write("node_load15", "15m load average.", "gauge", map[string]float64{"": load[2]})
	}
	size, avail := filesystems()
	write("node_filesystem_size_bytes", "Filesystem size in bytes.", "gauge", size)
	write("node_filesystem_avail_bytes", "Filesystem space available to non-root users.", "gauge", avail)
	rx, tx := network()
	write("node_network_receive_bytes_total", "Bytes received on each device.", "counter", rx)
	write("node_network_transmit_bytes_total", "Bytes transmitted on each device.", "counter", tx)

	return b.String()
}

// clockTicks is USER_HZ on Linux; the kernel reports /proc/stat in these units.
const clockTicks = 100.0

func cpuSeconds() (map[string]float64, error) {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	modes := []string{"user", "nice", "system", "idle", "iowait", "irq", "softirq", "steal"}
	out := map[string]float64{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 || !strings.HasPrefix(fields[0], "cpu") {
			continue
		}
		cpu := strings.TrimPrefix(fields[0], "cpu")
		if cpu == "" {
			continue // skip the aggregate line; Prometheus sums the per-core ones
		}
		for i, mode := range modes {
			if i+1 >= len(fields) {
				break
			}
			v, err := strconv.ParseFloat(fields[i+1], 64)
			if err != nil {
				continue
			}
			out[fmt.Sprintf("cpu=%q,mode=%q", cpu, mode)] = v / clockTicks
		}
	}
	return out, sc.Err()
}

func memory() (map[string]float64, error) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return nil, err
	}
	defer f.Close()
	want := map[string]string{
		"MemTotal:":     "MemTotal",
		"MemFree:":      "MemFree",
		"MemAvailable:": "MemAvailable",
		"Buffers:":      "Buffers",
		"Cached:":       "Cached",
		"SwapTotal:":    "SwapTotal",
		"SwapFree:":     "SwapFree",
	}
	out := map[string]float64{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			continue
		}
		name, ok := want[fields[0]]
		if !ok {
			continue
		}
		v, err := strconv.ParseFloat(fields[1], 64)
		if err != nil {
			continue
		}
		out[name] = v * 1024 // /proc/meminfo reports kB
	}
	return out, sc.Err()
}

func loadavg() ([3]float64, error) {
	var out [3]float64
	raw, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return out, err
	}
	fields := strings.Fields(string(raw))
	if len(fields) < 3 {
		return out, fmt.Errorf("unexpected /proc/loadavg format")
	}
	for i := 0; i < 3; i++ {
		out[i], _ = strconv.ParseFloat(fields[i], 64)
	}
	return out, nil
}

// filesystems reports real local mounts only; pseudo filesystems (proc, sysfs,
// cgroup, overlay layers) would be noise on a capacity dashboard.
func filesystems() (size, avail map[string]float64) {
	size, avail = map[string]float64{}, map[string]float64{}
	f, err := os.Open("/proc/mounts")
	if err != nil {
		return
	}
	defer f.Close()
	skipTypes := map[string]bool{
		"proc": true, "sysfs": true, "devtmpfs": true, "devpts": true, "tmpfs": true,
		"cgroup": true, "cgroup2": true, "securityfs": true, "pstore": true, "debugfs": true,
		"tracefs": true, "configfs": true, "fusectl": true, "mqueue": true, "hugetlbfs": true,
		"bpf": true, "autofs": true, "binfmt_misc": true, "squashfs": true, "overlay": true,
		"nsfs": true, "ramfs": true, "efivarfs": true,
	}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 3 || skipTypes[fields[2]] {
			continue
		}
		mount := fields[1]
		var st syscall.Statfs_t
		if err := syscall.Statfs(mount, &st); err != nil {
			continue
		}
		key := fmt.Sprintf("mountpoint=%q,fstype=%q", mount, fields[2])
		size[key] = float64(st.Blocks) * float64(st.Bsize)
		avail[key] = float64(st.Bavail) * float64(st.Bsize)
	}
	return
}

func network() (rx, tx map[string]float64) {
	rx, tx = map[string]float64{}, map[string]float64{}
	f, err := os.Open("/proc/net/dev")
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		idx := strings.IndexByte(line, ':')
		if idx < 0 {
			continue // the two header lines
		}
		dev := strings.TrimSpace(line[:idx])
		fields := strings.Fields(line[idx+1:])
		if dev == "lo" || len(fields) < 9 {
			continue
		}
		key := fmt.Sprintf("device=%q", dev)
		if v, err := strconv.ParseFloat(fields[0], 64); err == nil {
			rx[key] = v
		}
		if v, err := strconv.ParseFloat(fields[8], 64); err == nil {
			tx[key] = v
		}
	}
	return
}
