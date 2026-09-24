import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, streamSse } from '../lib/api';
import type { Investigation, Server, StreamEvent } from '../types';

type TimelineItem =
  | { kind: 'step'; node: string; status: 'running' | 'done' }
  | { kind: 'tool'; tool: string; args?: Record<string, unknown>; ms?: number; ok?: boolean }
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

  return (
    <div className="flex flex-col h-full">
      <div className="border-b border-white/10 px-6 py-3">
        <h1 className="text-sm font-medium">
          {meta ? meta.question : 'New investigation'}
        </h1>
        {meta && (
          <p className="text-xs text-white/40 mono">
            {meta.status} · {new Date(meta.created_at).toLocaleString()}
          </p>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 overflow-auto px-6 py-4 space-y-2">
        {timeline.length === 0 && !answer && !summary && (
          <div className="text-sm text-white/40">
            {meta
              ? 'Open — press Re-run to stream the investigation.'
              : 'Ask an operational question below. The agent will investigate live.'}
          </div>
        )}

        {timeline.map((it, i) => (
          <TimelineRow key={i} item={it} />
        ))}

        {(answer || summary) && (
          <div className="mt-3 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-4">
            <div className="text-xs uppercase tracking-wide text-cyan-300/70 mb-1">Diagnosis</div>
            <div className="text-sm whitespace-pre-wrap leading-relaxed">
              {summary ?? answer}
              {running && !summary && <span className="animate-pulse">▌</span>}
            </div>
          </div>
        )}
      </div>

      <form onSubmit={onAsk} className="border-t border-white/10 p-4 space-y-2">
        {meta && (
          <button
            type="button"
            onClick={() => id && streamRun(id)}
            disabled={running}
            className="text-xs rounded-md border border-white/10 px-3 py-1 text-white/70 hover:bg-white/5 disabled:opacity-50"
          >
            {running ? 'Streaming…' : 'Re-run investigation'}
          </button>
        )}
        <div className="flex gap-2">
          <select
            value={serverId}
            onChange={(e) => setServerId(e.target.value)}
            disabled={!servers.data?.length}
            className="w-44 rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50 disabled:opacity-50"
          >
            {!servers.data?.length && <option value="">No servers yet</option>}
            {servers.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.status && s.status !== 'healthy' ? ` (${s.status})` : ''}
              </option>
            ))}
          </select>
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Why is CPU high on web-1?"
            className="flex-1 rounded-md bg-black/30 border border-white/10 px-3 py-2 text-sm outline-none focus:border-cyan-500/50"
          />
          <button
            type="submit"
            disabled={running || !question.trim()}
            className="rounded-md bg-cyan-500 text-black font-medium px-4 text-sm hover:bg-cyan-400 disabled:opacity-50"
          >
            Ask
          </button>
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
            item.status === 'done' ? 'bg-emerald-400' : 'bg-cyan-400 animate-pulse'
          }`}
        />
        <span className="mono text-white/80">{item.node}</span>
        <span className="text-xs text-white/40">{item.status}</span>
      </div>
    );
  }
  if (item.kind === 'tool') {
    return (
      <div className="ml-4 flex items-center gap-2 text-xs mono text-white/50">
        <span className="text-amber-300/80">⛭ {item.tool}</span>
        {item.args && <span className="text-white/30">{JSON.stringify(item.args)}</span>}
        {item.ms !== undefined && (
          <span className={item.ok ? 'text-emerald-400/70' : 'text-red-400/70'}>
            {item.ms}ms {item.ok ? 'ok' : 'err'}
          </span>
        )}
      </div>
    );
  }
  if (item.kind === 'incident') {
    return (
      <div className="ml-2 rounded-md border border-red-500/25 bg-red-500/5 p-3 text-sm">
        <div className="font-medium text-red-300">Incident opened · {item.severity}</div>
        <div className="text-xs text-white/60 mt-1">{item.title}</div>
        <Link to="/incidents" className="mt-1 inline-block text-xs text-cyan-300 hover:underline">
          Open the incident center →
        </Link>
      </div>
    );
  }
  if (item.kind === 'proposal') {
    return (
      <div className="ml-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
        <div className="font-medium text-amber-300">Proposed: {item.action}</div>
        <div className="text-xs text-white/60 mt-1">{item.rationale}</div>
        <div className="text-xs text-white/40 mono mt-1">
          confidence {(item.confidence * 100).toFixed(0)}%
        </div>
        <Link to="/approvals" className="mt-1 inline-block text-xs text-cyan-300 hover:underline">
          Approve or reject it →
        </Link>
      </div>
    );
  }
  return <div className="text-sm text-red-400">Error: {item.message}</div>;
}
