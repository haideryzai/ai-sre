import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Empty, ErrorNote, List, Page, inputClass, timeAgo } from '../components/ui';
import type { AuditEntry } from '../types';

const actorTone: Record<string, string> = {
  user: 'text-accent',
  agent: 'text-amber-600',
  system: 'text-emerald-600',
};

/** Read-only by construction: the log is append-only (docs/ARCHITECTURE.md §7.3), so this
 *  screen filters and reads, and offers nothing that could edit a row. */
export default function Audit() {
  const [action, setAction] = useState('');

  const entries = useQuery({
    queryKey: ['audit', action],
    queryFn: () => api<AuditEntry[]>(`/audit${action ? `?action=${encodeURIComponent(action)}` : ''}`),
  });

  return (
    <Page
      title="Audit log"
      actions={
        <input
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="filter by action, e.g. proposal.approved"
          className={`${inputClass} w-72`}
        />
      }
    >
      <ErrorNote error={entries.error} />
      <List>
        {entries.isLoading && <Empty>Loading…</Empty>}
        {entries.data?.length === 0 && <Empty>No entries match.</Empty>}
        {entries.data?.map((entry) => (
          <div key={entry.id} className="px-4 py-2.5 text-sm">
            <div className="flex items-center gap-3">
              <span className={`text-[11px] mono ${actorTone[entry.actor_type] ?? 'text-ink/40'}`}>
                {entry.actor_type}
              </span>
              <span className="mono">{entry.action}</span>
              <span className="ml-auto text-xs text-ink/30 mono">
                {timeAgo(entry.created_at)}
              </span>
            </div>
            {(Object.keys(entry.target ?? {}).length > 0 ||
              Object.keys(entry.metadata ?? {}).length > 0) && (
              <div className="mt-1 truncate text-[11px] mono text-ink/30">
                {JSON.stringify({ ...entry.target, ...entry.metadata })}
              </div>
            )}
          </div>
        ))}
      </List>
    </Page>
  );
}
