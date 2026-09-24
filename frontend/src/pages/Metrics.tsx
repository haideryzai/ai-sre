import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import TimeSeriesChart, { type Series } from '../components/TimeSeriesChart';
import { Card, ErrorNote, Page, inputClass } from '../components/ui';
import type { LokiResponse, PromResponse, Server } from '../types';

/**
 * Metrics explorer (README §4.1). Charts come from the backend's scoped PromQL
 * proxy, which injects the server label — the query box cannot read another
 * tenant's series even if someone writes a selector that tries to.
 */

const PRESETS: Array<{ label: string; query: string; unit: string; max?: number }> = [
  {
    label: 'CPU used',
    query: '100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)',
    unit: '%',
    max: 100,
  },
  {
    label: 'Memory used',
    query: '100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)',
    unit: '%',
    max: 100,
  },
  {
    label: 'Disk used',
    query: '100 * (1 - node_filesystem_avail_bytes / node_filesystem_size_bytes)',
    unit: '%',
    max: 100,
  },
  {
    label: 'Load (1m)',
    query: 'node_load1',
    unit: '',
  },
];

const WINDOWS: Array<{ label: string; seconds: number; step: string }> = [
  { label: '1h', seconds: 3600, step: '30s' },
  { label: '6h', seconds: 21_600, step: '2m' },
  { label: '24h', seconds: 86_400, step: '5m' },
  { label: '7d', seconds: 604_800, step: '30m' },
];

export default function Metrics() {
  const [serverId, setServerId] = useState('');
  const [preset, setPreset] = useState(PRESETS[0]);
  const [query, setQuery] = useState(PRESETS[0].query);
  const [windowIdx, setWindowIdx] = useState(1);
  const [logql, setLogql] = useState('{job="varlogs"}');

  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api<Server[]>('/servers') });

  useEffect(() => {
    if (serverId || !servers.data?.length) return;
    const local = servers.data.find((s) => s.labels?.local);
    setServerId((local ?? servers.data[0]).id);
  }, [servers.data, serverId]);

  const win = WINDOWS[windowIdx];
  // Rounded to the step so the query key is stable between renders and React
  // Query is not refetching a new range every second.
  const range = useMemo(() => {
    const now = Math.floor(Date.now() / 1000);
    const end = now - (now % 30);
    return { start: end - win.seconds, end };
  }, [win.seconds]);

  const metrics = useQuery({
    queryKey: ['metrics', serverId, query, range.start, range.end],
    enabled: !!serverId && !!query,
    queryFn: () =>
      api<PromResponse>(
        `/servers/${serverId}/metrics?query=${encodeURIComponent(query)}` +
          `&start=${range.start}&end=${range.end}&step=${win.step}`,
      ),
  });

  const logs = useQuery({
    queryKey: ['logs', serverId, logql, range.start],
    enabled: !!serverId && !!logql,
    queryFn: () =>
      api<LokiResponse>(
        `/servers/${serverId}/logs?query=${encodeURIComponent(logql)}` +
          `&start=${range.start}000000000&end=${range.end}000000000`,
      ),
  });

  const series: Series[] = useMemo(() => {
    const result = metrics.data?.data?.result ?? [];
    return result.slice(0, 6).map((r) => ({
      label:
        r.metric.instance ??
        r.metric.mountpoint ??
        r.metric.__name__ ??
        Object.values(r.metric)[0] ??
        'series',
      points: (r.values ?? []).map(([t, v]) => [Number(t), Number(v)] as [number, number]),
    }));
  }, [metrics.data]);

  const lines = useMemo(() => {
    const result = logs.data?.data?.result ?? [];
    return result
      .flatMap((stream) => stream.values.map(([ts, line]) => ({ ts: Number(ts) / 1e6, line })))
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 200);
  }, [logs.data]);

  return (
    <Page title="Metrics explorer">
      <div className="flex flex-wrap items-end gap-2">
        <select
          value={serverId}
          onChange={(e) => setServerId(e.target.value)}
          className={`${inputClass} w-52`}
        >
          {!servers.data?.length && <option value="">No servers yet</option>}
          {servers.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <div className="flex gap-1">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              onClick={() => {
                setPreset(p);
                setQuery(p.query);
              }}
              className={`rounded-md px-2.5 py-1 text-xs ${
                preset.label === p.label ? 'bg-cyan-500/15 text-cyan-300' : 'text-white/50 hover:bg-white/5'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {WINDOWS.map((w, i) => (
            <button
              key={w.label}
              onClick={() => setWindowIdx(i)}
              className={`rounded-md px-2.5 py-1 text-xs ${
                windowIdx === i ? 'bg-cyan-500/15 text-cyan-300' : 'text-white/50 hover:bg-white/5'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        spellCheck={false}
        className={`${inputClass} mono text-xs`}
        placeholder="PromQL"
      />

      <ErrorNote error={metrics.error} />
      <TimeSeriesChart series={series} unit={preset.unit} max={preset.max} />

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-white/60">Logs</h2>
        <input
          value={logql}
          onChange={(e) => setLogql(e.target.value)}
          spellCheck={false}
          className={`${inputClass} mono text-xs`}
          placeholder="LogQL"
        />
        <ErrorNote error={logs.error} />
        <Card className="max-h-80 overflow-auto p-3">
          {lines.length === 0 ? (
            <div className="text-xs text-white/30">No lines in this window.</div>
          ) : (
            <pre className="whitespace-pre-wrap text-[11px] mono leading-relaxed text-white/60">
              {lines.map((l) => `${new Date(l.ts).toLocaleTimeString()}  ${l.line}`).join('\n')}
            </pre>
          )}
        </Card>
      </section>

      <p className="text-xs text-white/30">
        Grafana is running alongside this stack on port 3001 with the same Prometheus and Loki
        sources, for anything this view does not cover yet.
      </p>
    </Page>
  );
}
