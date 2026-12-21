import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, streamSse } from '../lib/api';
import type { Evidence, HypothesesPayload, Investigation, Server, StreamEvent } from '../types';
import Markdown from '../components/Markdown';

type TimelineItem =
  | { kind: 'step'; node: string; status: 'running' | 'done' }
  | { kind: 'tool'; tool: string; args?: Record<string, unknown>; ms?: number; ok?: boolean }
  | { kind: 'evidence'; item: Evidence }
  | { kind: 'hypotheses'; payload: HypothesesPayload }
  | { kind: 'proposal'; action: string; confidence: number; rationale: string }
  | { kind: 'incident'; title: string; severity: string }
  | { kind: 'error'; message: string };

export default function InvestigationPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [question, setQuestion] = useState('');
  const [serverId, setServerId] = useState('');
  const [running, setRunning] = useState(false);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [answer, setAnswer] = useState('');
  const [summary, setSummary] = useState<string | null>(null);
  const [meta, setMeta] = useState<Investigation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const servers = useQuery({
    queryKey: ['servers'],
    queryFn: () => api<Server[]>('/servers'),
  });

  // Default the scope to this host's agent (labelled local by the self-hosted
  // bootstrap), falling back to whatever server was connected first.
  useEffect(() => {
    if (serverId || !servers.data?.length) return;
    const local = servers.data.find((s) => s.labels?.local);
    setServerId((local ?? servers.data[0]).id);
  }, [servers.data, serverId]);

  // Load existing investigation meta when opened by id.
  useEffect(() => {
    if (!id) {
      setMeta(null);
      setTimeline([]);
      setAnswer('');
      setSummary(null);
      return;
    }
    api<Investigation>(`/investigations/${id}`)
      .then((inv) => {
        setMeta(inv);
        setSummary(inv.summary ?? null);
      })
      .catch(() => setMeta(null));
    return () => abortRef.current?.abort();
  }, [id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [timeline, answer]);

  async function streamRun(runId: string) {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setTimeline([]);
    setAnswer('');
    setSummary(null);
    try {
      for await (const evt of streamSse(`/investigations/${runId}/stream`, ac.signal)) {
        apply(evt);
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        setTimeline((t) => [...t, { kind: 'error', message: (err as Error).message }]);
      }
    } finally {
      setRunning(false);
      qc.invalidateQueries({ queryKey: ['investigations'] });
    }
  }

  function apply(evt: StreamEvent) {
    switch (evt.event) {
      case 'step':
        setTimeline((t) => [...t, { kind: 'step', node: evt.data.node, status: evt.data.status }]);
        break;
      case 'tool_call':
        setTimeline((t) => [...t, { kind: 'tool', tool: evt.data.tool, args: evt.data.args }]);
        break;
      case 'tool_result':
        setTimeline((t) => {
          // attach result to the most recent matching pending tool
          const copy = [...t];
          for (let i = copy.length - 1; i >= 0; i--) {
            const it = copy[i];
            if (it.kind === 'tool' && it.tool === evt.data.tool && it.ms === undefined) {
              copy[i] = { ...it, ms: evt.data.ms, ok: evt.data.ok };
              break;
            }
          }
          return copy;
        });
        break;
      case 'token':
        setAnswer((a) => a + evt.data.text);
        break;
      case 'evidence':
        setTimeline((t) => [...t, { kind: 'evidence', item: evt.data }]);
        break;
      case 'hypotheses':
        setTimeline((t) => [...t, { kind: 'hypotheses', payload: evt.data }]);
        break;
      case 'proposal':
        setTimeline((t) => [
          ...t,
          {
            kind: 'proposal',
            action: evt.data.action,
            confidence: evt.data.confidence,
            rationale: evt.data.rationale,
          },
        ]);
        break;
      case 'incident':
        setTimeline((t) => [
          ...t,
          { kind: 'incident', title: evt.data.title, severity: evt.data.severity },
        ]);
        break;
      case 'done':
        setSummary(evt.data.summary);
        break;
      case 'error':
        setTimeline((t) => [...t, { kind: 'error', message: evt.data.message }]);
        break;
    }
  }

  async function onAsk(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || running) return;
    const inv = await api<Investigation>('/investigations', {
      method: 'POST',
      body: { question: question.trim(), scope: serverId ? { server_id: serverId } : {} },
    });
    setQuestion('');
    navigate(`/chat/${inv.id}`, { replace: false });
    streamRun(inv.id);
  }

  const busy = running && !summary && !answer;

  return (
    <div className="flex flex-col h-full">
      <header className="sticky top-0 z-10 border-b border-ink/5 bg-canvas/80 backdrop-blur-xl px-6 py-3 text-center">
        <h1 className="truncate text-[15px] font-semibold">
          {meta ? meta.question : 'New investigation'}
        </h1>
        <p className="text-xs text-ink/40">
          {meta
            ? `${meta.status} · ${new Date(meta.created_at).toLocaleString()}`
            : 'AI Chat'}
        </p>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-4 py-6 space-y-4">
          {!meta && timeline.length === 0 && !answer && !summary && (
            <div className="pt-16 text-center">
              <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-[#5ac8fa] to-accent text-xl text-white shadow-md">
                ✦
              </div>
              <div className="text-lg font-semibold">Ask your infrastructure anything</div>
              <div className="mt-1 text-sm text-ink/50">
                The agent investigates live and explains what it finds.
              </div>
            </div>
          )}

          {meta && (
            <div className="flex justify-end">
              <div className="max-w-[80%] rounded-[20px] rounded-br-md bg-accent px-4 py-2 text-[15px] text-white shadow-sm">
                {meta.question}
              </div>
            </div>
          )}

          {meta && timeline.length === 0 && !answer && !summary && !running && (
            <div className="text-center text-xs text-ink/40">
              Press Re-run to stream the investigation.
            </div>
          )}

          {timeline.length > 0 && (
            <div className="rounded-2xl bg-surface/70 px-4 py-3 ring-1 ring-ink/5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">
                Activity
              </div>
              {timeline.map((it, i) => (
                <TimelineRow key={i} item={it} />
              ))}
            </div>
          )}

          {busy && (
            <div className="flex">
              <div className="flex gap-1 rounded-[20px] rounded-bl-md bg-surface px-4 py-3 shadow-sm ring-1 ring-ink/5">
                {[0, 150, 300].map((d) => (
                  <span
                    key={d}
                    className="h-2 w-2 animate-bounce rounded-full bg-ink/30"
                    style={{ animationDelay: `${d}ms` }}
                  />
                ))}
              </div>
            </div>
          )}

          {(answer || summary) && (
            <div className="flex">
              <div className="max-w-[90%] rounded-[20px] rounded-bl-md bg-surface px-4 py-3 shadow-sm ring-1 ring-ink/5">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-accent">
                  Diagnosis
                </div>
                <Markdown>{summary ?? answer}</Markdown>
                {running && !summary && (
                  <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-accent" />
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <form onSubmit={onAsk} className="border-t border-ink/5 bg-canvas/80 backdrop-blur-xl px-4 py-3">
        <div className="mx-auto max-w-3xl space-y-2">
          <div className="flex items-center gap-2">
            <select
              value={serverId}
              onChange={(e) => setServerId(e.target.value)}
              disabled={!servers.data?.length}
              className="max-w-48 rounded-full bg-surface ring-1 ring-ink/10 px-3 py-1 text-xs font-medium text-ink/70 outline-none focus:ring-accent/50 disabled:opacity-50"
            >
              {!servers.data?.length && <option value="">No servers yet</option>}
              {servers.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.status && s.status !== 'healthy' ? ` (${s.status})` : ''}
                </option>
              ))}
            </select>
            {meta && (
              <button
                type="button"
                onClick={() => id && streamRun(id)}
                disabled={running}
                className="rounded-full bg-surface ring-1 ring-ink/10 px-3 py-1 text-xs font-medium text-accent transition hover:bg-accent/5 active:scale-[0.97] disabled:opacity-50"
              >
                {running ? 'Streaming…' : '↻ Re-run'}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 rounded-full bg-surface py-1 pl-4 pr-1 ring-1 ring-ink/10 transition focus-within:ring-accent/40 focus-within:ring-4">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Why is CPU high on web-1?"
              className="flex-1 bg-transparent py-1.5 text-[15px] outline-none placeholder:text-ink/30"
            />
            <button
              type="submit"
              aria-label="Ask"
              disabled={running || !question.trim()}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-white transition hover:bg-accent/90 active:scale-95 disabled:bg-ink/15"
            >
              <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
              </svg>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function TimelineRow({ item }: { item: TimelineItem }) {
  if (item.kind === 'step') {
    return (
      <div className="flex items-center gap-2 text-sm">
        <span
          className={`h-2 w-2 rounded-full ${
            item.status === 'done' ? 'bg-emerald-500' : 'bg-accent animate-pulse'
          }`}
        />
        <span className="text-ink/80">{item.node}</span>
        <span className="text-xs text-ink/40">{item.status}</span>
      </div>
    );
  }
  if (item.kind === 'tool') {
    return (
      <div className="ml-4 flex items-center gap-2 text-xs mono text-ink/50 min-w-0">
        <span className="shrink-0 text-amber-600">⛭ {item.tool}</span>
        {item.args && <span className="truncate text-ink/30">{JSON.stringify(item.args)}</span>}
        {item.ms !== undefined && (
          <span className={`shrink-0 ${item.ok ? 'text-emerald-600' : 'text-red-600'}`}>
            {item.ms}ms {item.ok ? 'ok' : 'err'}
          </span>
        )}
      </div>
    );
  }
  if (item.kind === 'evidence') return <EvidenceRow e={item.item} />;
  if (item.kind === 'hypotheses') return <HypothesesPanel payload={item.payload} />;
  if (item.kind === 'incident') {
    return (
      <div className="rounded-xl bg-red-500/8 p-3 text-sm">
        <div className="font-medium text-red-600">Incident opened · {item.severity}</div>
        <div className="text-xs text-ink/60 mt-1">{item.title}</div>
        <Link to="/incidents" className="mt-1 inline-block text-xs font-medium text-accent hover:underline">
          Open the incident center →
        </Link>
      </div>
    );
  }
  if (item.kind === 'proposal') {
    return (
      <div className="rounded-xl bg-amber-500/10 p-3 text-sm">
        <div className="font-medium text-amber-700">Proposed: {item.action}</div>
        <Markdown className="mt-1 text-ink/70 !text-xs">{item.rationale}</Markdown>
        <div className="text-xs text-ink/40 mt-1">
          confidence {(item.confidence * 100).toFixed(0)}%
        </div>
        <Link to="/approvals" className="mt-1 inline-block text-xs font-medium text-accent hover:underline">
          Approve or reject it →
        </Link>
      </div>
    );
  }
  return <div className="text-sm text-red-600">Error: {item.message}</div>;
}

const SIGNAL_STYLE: Record<string, string> = {
  elevated: 'bg-amber-500',
  normal: 'bg-emerald-500',
  info: 'bg-sky-500',
  unavailable: 'bg-ink/30',
};

function whenLabel(t: Evidence['time_range']): string {
  if (t.window) return `last ${t.window}`;
  return t.at ? new Date(t.at).toLocaleTimeString() : '';
}

function EvidenceRow({ e }: { e: Evidence }) {
  return (
    <div className="ml-4 rounded-xl bg-canvas/60 px-3 py-2 ring-1 ring-ink/5 text-sm">
      <div className="flex items-center gap-2 text-xs">
        <span className="mono font-semibold text-accent">{e.id}</span>
        <span className={`h-2 w-2 rounded-full ${SIGNAL_STYLE[e.signal] ?? 'bg-ink/30'}`} title={e.signal} />
        <span className="text-ink/60">{e.source}{e.metric ? ` · ${e.metric}` : ''}</span>
        <span className="text-ink/30">{whenLabel(e.time_range)}</span>
        {e.status === 'unavailable' && <span className="text-red-600">unavailable</span>}
      </div>
      <div className="mt-1 text-ink/80">{e.observation}</div>
      {e.query && (
        <div className="mt-1 truncate mono text-[11px] text-ink/35" title={e.query}>
          {e.query}
        </div>
      )}
    </div>
  );
}

const CONF_STYLE: Record<string, string> = {
  high: 'bg-emerald-500/15 text-emerald-700',
  medium: 'bg-amber-500/15 text-amber-700',
  low: 'bg-sky-500/15 text-sky-700',
  unsupported: 'bg-ink/10 text-ink/50',
};

function HypothesesPanel({ payload }: { payload: HypothesesPayload }) {
  return (
    <div className="rounded-xl bg-surface p-3 ring-1 ring-ink/10 text-sm space-y-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">
        Hypotheses — ranked by evidence
      </div>
      {payload.hypotheses.length === 0 && (
        <div className="text-ink/60">No hypothesis could be supported by the gathered evidence.</div>
      )}
      {payload.hypotheses.map((h) => (
        <div key={h.id} className="space-y-1">
          <div className="flex items-start gap-2">
            <span className="mono text-xs font-semibold text-accent">{h.id}</span>
            <span className="flex-1 text-ink/90">{h.statement}</span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${CONF_STYLE[h.confidence.label]}`}
              title={h.confidence.basis}
            >
              {h.confidence.label}
              {h.confidence.label !== 'unsupported' ? ` · est. ${(h.confidence.estimate * 100).toFixed(0)}%` : ''}
            </span>
          </div>
          <div className="ml-6 text-xs text-ink/50">
            {h.supporting.length > 0 ? `Supported by ${h.supporting.join(', ')}` : 'No supporting evidence'}
            {h.contradicting.length > 0 && ` · contradicted by ${h.contradicting.join(', ')}`}
          </div>
          {h.to_confirm && <div className="ml-6 text-xs text-ink/50">To confirm: {h.to_confirm}</div>}
          {h.notes.map((n) => (
            <div key={n} className="ml-6 text-xs text-amber-700">⚠ {n}</div>
          ))}
        </div>
      ))}
      <div className="text-[11px] text-ink/40">Confidence is a heuristic estimate from the cited evidence, not a calibrated probability.</div>
      {payload.limitations.length > 0 && (
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-ink/40">Not measured</div>
          <ul className="mt-1 list-disc pl-5 text-xs text-ink/60 space-y-0.5">
            {payload.limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
