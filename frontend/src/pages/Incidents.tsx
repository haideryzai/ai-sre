import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Badge, Empty, ErrorNote, List, Page, Row, timeAgo } from '../components/ui';
import type { Incident, IncidentStatus } from '../types';

const FILTERS: Array<{ label: string; value: IncidentStatus | 'all' }> = [
  { label: 'Open', value: 'open' },
  { label: 'Investigating', value: 'investigating' },
  { label: 'Mitigated', value: 'mitigated' },
  { label: 'Resolved', value: 'resolved' },
  { label: 'All', value: 'all' },
];

export default function Incidents() {
  const [filter, setFilter] = useState<IncidentStatus | 'all'>('open');

  const incidents = useQuery({
    queryKey: ['incidents', filter],
    queryFn: () =>
      api<Incident[]>(`/incidents${filter === 'all' ? '' : `?status=${filter}`}`),
  });

  return (
    <Page
      title="Incident center"
      actions={
        <div className="flex gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              className={`rounded-md px-2.5 py-1 text-xs ${
                filter === f.value ? 'bg-cyan-500/15 text-cyan-300' : 'text-white/50 hover:bg-white/5'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      }
    >
      <ErrorNote error={incidents.error} />
      <List>
        {incidents.isLoading && <Empty>Loading…</Empty>}
        {incidents.data?.length === 0 && (
          <Empty>
            No {filter === 'all' ? '' : filter} incidents. The root-cause agent opens one whenever an
            investigation finds something worth recording.
          </Empty>
        )}
        {incidents.data?.map((incident) => (
          <Link
            key={incident.id}
            to={`/incidents/${incident.id}`}
            className="block px-4 py-3 hover:bg-white/5"
          >
            <div className="flex items-center gap-3">
              <Badge value={incident.severity} />
              <span className="flex-1 truncate text-sm">{incident.title}</span>
              <Badge value={incident.status} />
              <span className="w-20 shrink-0 text-right text-xs text-white/30 mono">
                {timeAgo(incident.created_at)}
              </span>
            </div>
            {incident.root_cause && (
              <div className="mt-1 truncate text-xs text-white/40">{incident.root_cause}</div>
            )}
          </Link>
        ))}
        {incidents.data === undefined && !incidents.isLoading && <Row muted>—</Row>}
      </List>
    </Page>
  );
}
