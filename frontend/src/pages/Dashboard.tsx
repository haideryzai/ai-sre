import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Badge, timeAgo } from '../components/ui';
import type {
  CapacityReport,
  Incident,
  Investigation,
  PlatformEvent,
  Proposal,
  Server,
} from '../types';

const serverColor: Record<string, string> = {
  healthy: 'text-emerald-400',
  warning: 'text-amber-300',
  critical: 'text-red-400',
  offline: 'text-white/40',
  pending: 'text-white/40',
};

const statusColor: Record<string, string> = {
  completed: 'text-emerald-400',
  running: 'text-cyan-300',
  failed: 'text-red-400',
};

const verdictTone: Record<string, string> = {
  at_risk: 'text-red-300',
  over_provisioned: 'text-amber-300',
  healthy: 'text-emerald-400',
  unknown: 'text-white/40',
};

export default function Dashboard() {
  const investigations = useQuery({
    queryKey: ['investigations'],
    queryFn: () => api<Investigation[]>('/investigations'),
  });
  const servers = useQuery({
    queryKey: ['servers'],
    queryFn: () => api<Server[]>('/servers'),
  });
  const incidents = useQuery({
    queryKey: ['incidents', 'open'],
    queryFn: () => api<Incident[]>('/incidents?status=open'),
  });
  const pending = useQuery({
    queryKey: ['actions', 'pending'],
    queryFn: () => api<Proposal[]>('/actions/pending'),
  });
  const events = useQuery({
    queryKey: ['events'],
    queryFn: () => api<PlatformEvent[]>('/events?limit=8'),
  });
  const capacity = useQuery({
    queryKey: ['capacity'],
    queryFn: () => api<CapacityReport>('/insights/capacity'),
  });

  const attention = capacity.data?.servers.filter((s) => s.verdict !== 'healthy' && s.verdict !== 'unknown') ?? [];

  return (
    <div className="p-6 space-y-6 max-w-4xl">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Dashboard</h1>
        <Link
          to="/chat"
          className="rounded-md bg-cyan-500 text-black text-sm font-medium px-3 py-1.5 hover:bg-cyan-400"
        >
          New investigation
        </Link>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <Stat label="Servers" value={servers.data?.length ?? '—'} to="/settings" />
        <Stat label="Investigations" value={investigations.data?.length ?? '—'} to="/chat" />
        <Stat label="Open incidents" value={incidents.data?.length ?? '—'} to="/incidents" />
        <Stat
          label="Awaiting approval"
          value={pending.data?.length ?? '—'}
          to="/approvals"
          hint={pending.data?.length ? 'nothing runs until you click' : undefined}
        />
      </div>

      {(incidents.data?.length ?? 0) > 0 && (
        <section>
          <h2 className="text-sm font-medium text-white/60 mb-2">Open incidents</h2>
          <div className="rounded-lg border border-white/10 divide-y divide-white/5">
            {incidents.data?.slice(0, 5).map((incident) => (
              <Link
                key={incident.id}
                to={`/incidents/${incident.id}`}
                className="flex items-center gap-3 px-4 py-3 hover:bg-white/5"
              >
                <Badge value={incident.severity} />
                <span className="flex-1 truncate text-sm">{incident.title}</span>
                <span className="text-xs text-white/30 mono">{timeAgo(incident.created_at)}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="text-sm font-medium text-white/60 mb-2">Servers</h2>
        <div className="rounded-lg border border-white/10 divide-y divide-white/5">
          {servers.isLoading && <Row muted>Loading…</Row>}
          {servers.data?.length === 0 && (
            <Row muted>
              No servers connected. The bundled agent registers this host automatically —
              give it a few seconds, then refresh.
            </Row>
          )}
          {servers.data?.map((s: Server) => (
            <div key={s.id} className="flex items-center justify-between px-4 py-3">
              <span className="truncate text-sm">
                {s.name}
                {s.labels?.local && (
                  <span className="ml-2 text-[10px] uppercase tracking-wide text-white/30">
                    this host
                  </span>
                )}
                {s.hostname && <span className="ml-2 text-xs text-white/30 mono">{s.hostname}</span>}
              </span>
              <span className={`ml-4 shrink-0 text-xs mono ${serverColor[s.status ?? ''] ?? 'text-white/40'}`}>
                {s.status ?? 'unknown'}
              </span>
            </div>
          ))}
        </div>
      </section>

      {attention.length > 0 && (
        <section>
          <h2 className="text-sm font-medium text-white/60 mb-2">
            Capacity &amp; cost
            <span className="ml-2 text-xs font-normal text-white/30">
              last {capacity.data?.window}
              {capacity.data?.potential_saving
                ? ` · up to ${capacity.data.potential_saving}/mo recoverable`
                : ''}
            </span>
          </h2>
          <div className="rounded-lg border border-white/10 divide-y divide-white/5">
            {attention.map((s) => (
              <div key={s.server_id} className="px-4 py-3">
                <div className="flex items-center gap-3 text-sm">
                  <span className="flex-1 truncate">{s.name}</span>
                  <span className={`text-xs mono ${verdictTone[s.verdict]}`}>
                    {s.verdict.replace('_', ' ')}
                  </span>
                </div>
                <div className="mt-1 text-xs text-white/40">{s.recommendation}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="text-sm font-medium text-white/60 mb-2">Recent changes</h2>
        <div className="rounded-lg border border-white/10 divide-y divide-white/5">
          {events.data?.length === 0 && (
            <Row muted>
              No deploys recorded. POST them to <code className="mono">/events</code> from CI —
              the root-cause agent correlates them against the telemetry.
            </Row>
          )}
          {events.data?.map((e) => (
            <div key={e.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <Badge value={e.kind} />
              <span className="flex-1 truncate">{e.title}</span>
              <span className="text-xs text-white/30 mono">{timeAgo(e.occurred_at)}</span>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2 className="text-sm font-medium text-white/60 mb-2">Recent investigations</h2>
        <div className="rounded-lg border border-white/10 divide-y divide-white/5">
          {investigations.isLoading && <Row muted>Loading…</Row>}
          {investigations.data?.length === 0 && <Row muted>No investigations yet.</Row>}
          {investigations.data?.slice(0, 8).map((inv: Investigation) => (
            <Link
              key={inv.id}
              to={`/chat/${inv.id}`}
              className="flex items-center justify-between px-4 py-3 hover:bg-white/5"
            >
              <span className="truncate text-sm">{inv.question}</span>
              <span
                className={`ml-4 shrink-0 text-xs mono ${statusColor[inv.status] ?? 'text-white/40'}`}
              >
                {inv.status}
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  to,
}: {
  label: string;
  value: string | number;
  hint?: string;
  to?: string;
}) {
  const body = (
    <div className="rounded-lg border border-white/10 bg-[#0d1117] p-4 h-full">
      <div className="text-2xl font-semibold">{value}</div>
      <div className="text-xs text-white/50">{label}</div>
      {hint && <div className="text-[10px] text-white/30 mt-1">{hint}</div>}
    </div>
  );
  return to ? (
    <Link to={to} className="block hover:brightness-125">
      {body}
    </Link>
  ) : (
    body
  );
}

function Row({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return <div className={`px-4 py-3 text-sm ${muted ? 'text-white/40' : ''}`}>{children}</div>;
}
