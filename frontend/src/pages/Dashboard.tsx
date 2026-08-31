import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import type { Investigation } from '../types';

interface Server {
  id: string;
  name: string;
  hostname?: string;
  status?: string;
}

const statusColor: Record<string, string> = {
  completed: 'text-emerald-400',
  running: 'text-cyan-300',
  failed: 'text-red-400',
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

      <div className="grid grid-cols-3 gap-4">
        <Stat label="Servers" value={servers.data?.length ?? '—'} />
        <Stat label="Investigations" value={investigations.data?.length ?? '—'} />
        <Stat
          label="Open incidents"
          value="0"
          hint="incidents module not built yet"
        />
      </div>

      <section>
        <h2 className="text-sm font-medium text-white/60 mb-2">Recent investigations</h2>
        <div className="rounded-lg border border-white/10 divide-y divide-white/5">
          {investigations.isLoading && <Row muted>Loading…</Row>}
          {investigations.data?.length === 0 && <Row muted>No investigations yet.</Row>}
          {investigations.data?.map((inv: Investigation) => (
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

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-[#0d1117] p-4">
      <div className="text-2xl font-semibold">{value}</div>
      <div className="text-xs text-white/50">{label}</div>
      {hint && <div className="text-[10px] text-white/30 mt-1">{hint}</div>}
    </div>
  );
}

function Row({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return <div className={`px-4 py-3 text-sm ${muted ? 'text-white/40' : ''}`}>{children}</div>;
}
