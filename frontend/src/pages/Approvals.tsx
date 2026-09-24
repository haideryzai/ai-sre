import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Badge, Button, Card, Empty, ErrorNote, List, Page, timeAgo } from '../components/ui';
import type { Execution, Proposal } from '../types';

/**
 * The approval panel (README §4.1). Nothing on a monitored server changes
 * except through a click here or an explicit pre-approval policy — so the
 * screen leads with the rationale and the confidence, not with the buttons.
 */
export default function Approvals() {
  const qc = useQueryClient();
  const [acted, setActed] = useState<Record<string, string>>({});

  const pending = useQuery({
    queryKey: ['actions', 'pending'],
    queryFn: () => api<Proposal[]>('/actions/pending'),
    refetchInterval: 15_000,
  });
  const executions = useQuery({
    queryKey: ['actions', 'executions'],
    queryFn: () => api<Execution[]>('/actions/executions'),
  });

  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'approve' | 'reject' }) =>
      api<{ status: string }>(`/actions/${id}/${decision}`, { method: 'POST' }),
    onSuccess: (result, variables) => {
      setActed((prev) => ({ ...prev, [variables.id]: result.status }));
      qc.invalidateQueries({ queryKey: ['actions'] });
    },
  });

  return (
    <Page title="Action approvals">
      <ErrorNote error={decide.error} />

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-white/60">Pending proposals</h2>
        {pending.isLoading && <Empty>Loading…</Empty>}
        {pending.data?.length === 0 && (
          <Card className="p-4 text-sm text-white/40">
            Nothing waiting. Proposals appear here when an investigation recommends a
            mutating action.
          </Card>
        )}
        {pending.data?.map((p) => (
          <Card key={p.id} className="p-4 space-y-2 border-amber-500/20">
            <div className="flex items-center gap-2">
              <span className="mono text-sm text-amber-300">{p.action}</span>
              {p.confidence !== null && (
                <span className="text-xs text-white/40 mono">
                  confidence {(p.confidence * 100).toFixed(0)}%
                </span>
              )}
              <span className="ml-auto text-xs text-white/30 mono">{timeAgo(p.created_at)}</span>
            </div>
            {p.rationale && <p className="text-sm text-white/70">{p.rationale}</p>}
            <pre className="overflow-x-auto rounded bg-black/40 p-2 text-[11px] mono text-white/50">
              {JSON.stringify(p.target, null, 2)}
            </pre>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                disabled={decide.isPending || !!acted[p.id]}
                onClick={() => decide.mutate({ id: p.id, decision: 'approve' })}
              >
                Approve &amp; run
              </Button>
              <Button
                variant="danger"
                disabled={decide.isPending || !!acted[p.id]}
                onClick={() => decide.mutate({ id: p.id, decision: 'reject' })}
              >
                Reject
              </Button>
              {acted[p.id] && <Badge value={acted[p.id]} />}
              <Link
                to={`/chat/${p.investigation_id}`}
                className="ml-auto text-xs text-cyan-300 hover:underline"
              >
                See the investigation →
              </Link>
            </div>
          </Card>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-white/60">Execution history</h2>
        <List>
          {executions.isLoading && <Empty>Loading…</Empty>}
          {executions.data?.length === 0 && <Empty>No action has been executed yet.</Empty>}
          {executions.data?.map((e) => (
            <div key={e.id} className="flex items-center gap-3 px-4 py-3 text-sm">
              <Badge value={e.status} />
              <span className="mono">{e.action}</span>
              <span className="text-xs text-white/40">
                {e.executed_by_email ?? 'auto-approval policy'}
              </span>
              <span className="ml-auto text-xs text-white/30 mono">{timeAgo(e.started_at)}</span>
            </div>
          ))}
        </List>
      </section>
    </Page>
  );
}
