import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { Badge, Card, ErrorNote, Page, timeAgo } from '../components/ui';
import type { IncidentDetail as Detail, IncidentSeverity, IncidentStatus } from '../types';

const STATUSES: IncidentStatus[] = ['open', 'investigating', 'mitigated', 'resolved'];
const SEVERITIES: IncidentSeverity[] = ['info', 'minor', 'major', 'critical'];

export default function IncidentDetail() {
  const { id } = useParams();
  const qc = useQueryClient();

  const incident = useQuery({
    queryKey: ['incident', id],
    queryFn: () => api<Detail>(`/incidents/${id}`),
    enabled: !!id,
  });

  const patch = useMutation({
    mutationFn: (body: Partial<Pick<Detail, 'status' | 'severity'>>) =>
      api<Detail>(`/incidents/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['incident', id] });
      qc.invalidateQueries({ queryKey: ['incidents'] });
    },
  });

  if (incident.isLoading) return <Page title="Incident">Loading…</Page>;
  if (incident.error) return <Page title="Incident"><ErrorNote error={incident.error} /></Page>;
  const data = incident.data!;

  return (
    <Page
      title={data.title}
      actions={
        <Link to="/incidents" className="text-xs text-white/50 hover:text-white/80">
          ← All incidents
        </Link>
      }
    >
      <div className="flex flex-wrap items-center gap-3 text-xs text-white/40">
        <Badge value={data.severity} />
        <Badge value={data.status} />
        <span>opened {timeAgo(data.created_at)}</span>
        {data.resolved_at && <span>resolved {timeAgo(data.resolved_at)}</span>}
        {data.server_name && <span className="mono">{data.server_name}</span>}
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          value={data.status}
          onChange={(e) => patch.mutate({ status: e.target.value as IncidentStatus })}
          className="rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={data.severity}
          onChange={(e) => patch.mutate({ severity: e.target.value as IncidentSeverity })}
          className="rounded-md bg-black/30 border border-white/10 px-2 py-1 text-xs"
        >
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <ErrorNote error={patch.error} />
      </div>

      {data.root_cause && (
        <Card className="p-4">
          <div className="text-xs uppercase tracking-wide text-cyan-300/70 mb-1">Root cause</div>
          <div className="whitespace-pre-wrap text-sm leading-relaxed">{data.root_cause}</div>
        </Card>
      )}

      {data.investigation && (
        <Card className="p-4">
          <div className="text-xs uppercase tracking-wide text-white/40 mb-1">
            Produced by investigation
          </div>
          <Link to={`/chat/${data.investigation.id}`} className="text-sm text-cyan-300 hover:underline">
            {data.investigation.question}
          </Link>
          <div className="text-xs text-white/30 mono mt-1">
            {data.investigation.status} · {new Date(data.investigation.created_at).toLocaleString()}
          </div>
        </Card>
      )}

      {data.proposals.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium text-white/60">Recommendations</h2>
          {data.proposals.map((p) => (
            <Card key={p.id} className="p-3">
              <div className="flex items-center gap-2">
                <span className="mono text-sm text-amber-300">{p.action}</span>
                <Badge value={p.status} />
                {p.confidence !== null && (
                  <span className="text-xs text-white/40 mono">
                    confidence {(p.confidence * 100).toFixed(0)}%
                  </span>
                )}
              </div>
              {p.rationale && <div className="mt-1 text-xs text-white/60">{p.rationale}</div>}
              {p.status === 'pending' && (
                <Link to="/approvals" className="mt-2 inline-block text-xs text-cyan-300 hover:underline">
                  Review in the approval panel →
                </Link>
              )}
            </Card>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-white/60">What changed before this</h2>
        {data.events.length === 0 ? (
          <Card className="p-4 text-sm text-white/40">
            No deploys or config changes recorded. Post them to <code className="mono">/events</code>{' '}
            from CI and they show up here — and in the agent's correlation.
          </Card>
        ) : (
          <div className="rounded-lg border border-white/10 divide-y divide-white/5">
            {data.events.map((e) => (
              <div key={e.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                <Badge value={e.kind} />
                <span className="flex-1 truncate">{e.title}</span>
                <span className="text-xs text-white/30 mono">{timeAgo(e.occurred_at)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </Page>
  );
}
