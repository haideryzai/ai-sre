import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  List,
  Page,
  timeAgo,
} from "../components/ui";
import type { Execution, Proposal } from "../types";

/**
 * The approval panel (docs/ARCHITECTURE.md §4.1). Nothing on a monitored server changes
 * except through a click here or an explicit pre-approval policy — so the
 * screen leads with the rationale and the confidence, not with the buttons.
 */
export default function Approvals() {
  const qc = useQueryClient();
  const [acted, setActed] = useState<Record<string, string>>({});

  const pending = useQuery({
    queryKey: ["actions", "pending"],
    queryFn: () => api<Proposal[]>("/actions/pending"),
    refetchInterval: 15_000,
  });
  const executions = useQuery({
    queryKey: ["actions", "executions"],
    queryFn: () => api<Execution[]>("/actions/executions"),
  });

  const decide = useMutation({
    mutationFn: ({
      id,
      decision,
    }: {
      id: string;
      decision: "approve" | "reject";
    }) =>
      api<{ status: string }>(`/actions/${id}/${decision}`, { method: "POST" }),
    onSuccess: (result, variables) => {
      setActed((prev) => ({ ...prev, [variables.id]: result.status }));
      qc.invalidateQueries({ queryKey: ["actions"] });
    },
  });

  return (
    <Page title="Action approvals">
      <ErrorNote error={decide.error} />

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-ink/60">Pending proposals</h2>
        {pending.isLoading && <Empty>Loading…</Empty>}
        {pending.data?.length === 0 && (
          <Card className="p-4 text-sm text-ink/40">
            Nothing waiting. Proposals appear here when an investigation
            recommends a mutating action.
          </Card>
        )}
        {pending.data?.map((p) => (
          <Card key={p.id} className="p-4 space-y-2 border-amber-500/20">
            <div className="flex items-center gap-2">
              <span className="mono text-sm text-amber-600">{p.action}</span>
              {p.confidence !== null && (
                <span className="text-xs text-ink/40 mono">
                  confidence {(p.confidence * 100).toFixed(0)}%
                </span>
              )}
              <span className="ml-auto text-xs text-ink/30 mono">
                {timeAgo(p.created_at)}
              </span>
            </div>
            {p.rationale && (
              <p className="text-sm text-ink/70">{p.rationale}</p>
            )}
            <pre className="overflow-x-auto rounded bg-ink/5 p-2 text-[11px] mono text-ink/50">
              {JSON.stringify(p.target, null, 2)}
            </pre>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                disabled={decide.isPending || !!acted[p.id]}
                onClick={() => decide.mutate({ id: p.id, decision: "approve" })}
              >
                Approve &amp; run
              </Button>
              <Button
                variant="danger"
                disabled={decide.isPending || !!acted[p.id]}
                onClick={() => decide.mutate({ id: p.id, decision: "reject" })}
              >
                Reject
              </Button>
              {acted[p.id] && <Badge value={acted[p.id]} />}
              <Link
                to={`/chat/${p.investigation_id}`}
                className="ml-auto text-xs text-accent hover:underline"
              >
                See the investigation →
              </Link>
            </div>
          </Card>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium text-ink/60">Execution history</h2>
        <List>
          {executions.isLoading && <Empty>Loading…</Empty>}
          {executions.data?.length === 0 && (
            <Empty>No action has been executed yet.</Empty>
          )}
          {executions.data?.map((e) => (
            <div key={e.id} className="px-4 py-3 text-sm space-y-1">
              <div className="flex items-center gap-3">
                <Badge value={e.status} />
                <span className="mono">{e.action}</span>
                <span className="text-xs text-ink/40">
                  {e.executed_by_email ?? "auto-approval policy"}
                </span>
                <span className="ml-auto text-xs text-ink/30 mono">
                  {timeAgo(e.started_at)}
                </span>
              </div>
              <Verification e={e} />
            </div>
          ))}
        </List>
      </section>
    </Page>
  );
}

const VERDICT_LABEL: Record<string, string> = {
  resolved: "Verified: recovered",
  improved: "Improved, still abnormal",
  unchanged: "No change in telemetry",
  worse: "Telemetry got worse",
  inconclusive: "Nothing to verify against",
  unavailable: "Could not re-measure",
  not_run: "Not verified",
};

/**
 * What fresh telemetry says after the action. "executed" only means the agent
 * ran it; this line says whether the problem actually went away.
 */
function Verification({ e }: { e: Execution }) {
  if (!e.verification_status) return null;
  if (e.verification_status === "pending") {
    return (
      <p className="text-xs text-ink/40">
        Verifying: re-measuring in about {e.verification_settle_seconds ?? 45}s…
      </p>
    );
  }
  const verdict = e.verification_verdict ?? "inconclusive";
  return (
    <p className="text-xs text-ink/60">
      <span className="font-medium">{VERDICT_LABEL[verdict] ?? verdict}.</span>{" "}
      {e.verification_summary}
    </p>
  );
}
