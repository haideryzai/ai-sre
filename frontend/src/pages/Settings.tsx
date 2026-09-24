import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Badge, Button, Card, Empty, ErrorNote, Field, List, Page, inputClass } from '../components/ui';
import type { DbConnection, Member, Policy, Role, Server } from '../types';

const TABS = ['Servers', 'Members', 'Action policy', 'Databases', 'Engine'] as const;
type Tab = (typeof TABS)[number];

export default function Settings() {
  const [tab, setTab] = useState<Tab>('Servers');
  return (
    <Page
      title="Settings"
      actions={
        <div className="flex gap-1">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-md px-2.5 py-1 text-xs ${
                tab === t ? 'bg-cyan-500/15 text-cyan-300' : 'text-white/50 hover:bg-white/5'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      }
    >
      {tab === 'Servers' && <ServersTab />}
      {tab === 'Members' && <MembersTab />}
      {tab === 'Action policy' && <PolicyTab />}
      {tab === 'Databases' && <DatabasesTab />}
      {tab === 'Engine' && <EngineTab />}
    </Page>
  );
}

// ---------------------------------------------------------------------------

interface CreatedServer {
  server: Server;
  enrollment_token: string;
}

function ServersTab() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [created, setCreated] = useState<CreatedServer | null>(null);

  const servers = useQuery({ queryKey: ['servers'], queryFn: () => api<Server[]>('/servers') });
  const create = useMutation({
    mutationFn: () => api<CreatedServer>('/servers', { method: 'POST', body: { name } }),
    onSuccess: (res) => {
      setCreated(res);
      setName('');
      qc.invalidateQueries({ queryKey: ['servers'] });
    },
  });

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
        className="flex items-end gap-2"
      >
        <div className="flex-1">
          <Field label="Add a server">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="web-2"
              className={inputClass}
            />
          </Field>
        </div>
        <Button type="submit" variant="primary" disabled={create.isPending || !name.trim()}>
          Create
        </Button>
      </form>
      <ErrorNote error={create.error} />

      {created && (
        <Card className="p-4 space-y-2 border-cyan-500/30">
          <div className="text-sm">
            Enrollment token for <span className="mono">{created.server.name}</span> — shown once.
          </div>
          <pre className="overflow-x-auto rounded bg-black/40 p-2 text-[11px] mono text-cyan-300">
            {created.enrollment_token}
          </pre>
          <div className="text-xs text-white/50">Run this on that machine:</div>
          <pre className="overflow-x-auto rounded bg-black/40 p-2 text-[11px] mono text-white/60">
{`docker run -d --pid=host \\
  -v /var/log:/var/log:ro \\
  -v /var/run/docker.sock:/var/run/docker.sock \\
  aiops/remote-agent:dev \\
  --backend-url=${window.location.origin.replace(/:\d+$/, ':4000')} \\
  --enroll-token=${created.enrollment_token}`}
          </pre>
          <div className="text-[11px] text-white/30">
            Mounting the Docker socket is what enables container remediation; leave it out for a
            metrics-and-logs-only agent, or pass <span className="mono">--read-only</span> to refuse
            every mutating action on that host.
          </div>
        </Card>
      )}

      <List>
        {servers.isLoading && <Empty>Loading…</Empty>}
        {servers.data?.map((s) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <span className="flex-1 truncate">
              {s.name}
              {s.hostname && <span className="ml-2 text-xs text-white/30 mono">{s.hostname}</span>}
            </span>
            <Badge value={s.status ?? 'unknown'} />
          </div>
        ))}
      </List>
    </div>
  );
}

// ---------------------------------------------------------------------------

const ROLES: Role[] = ['admin', 'engineer', 'viewer'];

function MembersTab() {
  const { org } = useAuth();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('engineer');

  const members = useQuery({
    queryKey: ['members', org?.id],
    queryFn: () => api<Member[]>(`/orgs/${org!.id}/members`),
    enabled: !!org?.id,
  });
  const invite = useMutation({
    mutationFn: () =>
      api<{ status: string }>(`/orgs/${org!.id}/invites`, { method: 'POST', body: { email, role } }),
    onSuccess: () => {
      setEmail('');
      qc.invalidateQueries({ queryKey: ['members'] });
    },
  });

  return (
    <div className="space-y-4">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (email.trim()) invite.mutate();
        }}
        className="flex items-end gap-2"
      >
        <div className="flex-1">
          <Field label="Add a member by email">
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="engineer@example.com"
              className={inputClass}
            />
          </Field>
        </div>
        <select value={role} onChange={(e) => setRole(e.target.value as Role)} className={`${inputClass} w-32`}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <Button type="submit" variant="primary" disabled={invite.isPending || !email.trim()}>
          Add
        </Button>
      </form>
      <ErrorNote error={invite.error} />
      {invite.data?.status === 'pending' && (
        <div className="text-xs text-amber-300">
          That person has no account yet. They must register first, then add them again.
        </div>
      )}

      <List>
        {members.isLoading && <Empty>Loading…</Empty>}
        {members.data?.map((m) => (
          <div key={m.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <span className="flex-1 truncate">{m.email}</span>
            <Badge value={m.role} />
          </div>
        ))}
      </List>
    </div>
  );
}

// ---------------------------------------------------------------------------

const MUTATING_ACTIONS = [
  'restart_container',
  'restart_nginx',
  'clear_temp_files',
  'scale_service',
  'kill_process',
  'k8s_rollout_restart',
  'k8s_scale_deployment',
];
const POLICY_ROLES: Role[] = ['admin', 'engineer', 'viewer'];

/**
 * The action policy matrix (README §7.2), plus the pre-approval column that
 * turns an allowed action into auto-remediation (§7.4). Owner is omitted on
 * purpose: it is unrestricted within its own org, so a row for it would be a
 * control that does nothing.
 */
function PolicyTab() {
  const qc = useQueryClient();
  const policies = useQuery({ queryKey: ['policies'], queryFn: () => api<Policy[]>('/policies') });

  const save = useMutation({
    mutationFn: (entries: Array<{ role: Role; action: string; allow: boolean; auto_approve: boolean }>) =>
      api<Policy[]>('/policies', { method: 'PUT', body: { policies: entries } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['policies'] }),
  });

  function current(role: Role, action: string) {
    const row = policies.data?.find((p) => p.role === role && p.action === action);
    return { allow: row?.allow ?? false, auto: row?.auto_approve ?? false };
  }

  function set(role: Role, action: string, next: { allow: boolean; auto_approve: boolean }) {
    save.mutate([{ role, action, ...next }]);
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-white/40">
        Default deny: an action with no allow row cannot be approved by that role. Pre-approve runs
        the action as soon as the agent proposes it — the proposal, the policy check and the audit
        record still happen, only the click does not.
      </p>
      <ErrorNote error={save.error} />
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-white/40">
              <th className="px-4 py-2 font-normal">Action</th>
              {POLICY_ROLES.map((r) => (
                <th key={r} className="px-4 py-2 font-normal">
                  {r}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MUTATING_ACTIONS.map((action) => (
              <tr key={action} className="border-t border-white/5">
                <td className="px-4 py-2 mono text-xs">{action}</td>
                {POLICY_ROLES.map((role) => {
                  const state = current(role, action);
                  return (
                    <td key={role} className="px-4 py-2">
                      <div className="flex items-center gap-3">
                        <label className="flex items-center gap-1 text-[11px] text-white/50">
                          <input
                            type="checkbox"
                            checked={state.allow}
                            onChange={(e) =>
                              set(role, action, {
                                allow: e.target.checked,
                                auto_approve: e.target.checked && state.auto,
                              })
                            }
                          />
                          allow
                        </label>
                        <label
                          className={`flex items-center gap-1 text-[11px] ${
                            state.allow ? 'text-amber-300/70' : 'text-white/20'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={!state.allow}
                            checked={state.auto}
                            onChange={(e) => set(role, action, { allow: true, auto_approve: e.target.checked })}
                          />
                          auto
                        </label>
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Customer databases the Database agent may read. DSNs are write-only. */
function DatabasesTab() {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [dsn, setDsn] = useState('');

  const connections = useQuery({
    queryKey: ['db-connections'],
    queryFn: () => api<DbConnection[]>('/db-connections'),
  });
  const create = useMutation({
    mutationFn: () => api<DbConnection>('/db-connections', { method: 'POST', body: { name, dsn } }),
    onSuccess: () => {
      setName('');
      setDsn('');
      qc.invalidateQueries({ queryKey: ['db-connections'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api<{ status: string }>(`/db-connections/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['db-connections'] }),
  });

  return (
    <div className="space-y-4">
      <p className="text-xs text-white/40">
        Use a role with SELECT and nothing else. The backend also opens every agent query in a READ
        ONLY transaction, rejects anything that is not a single SELECT, and caps the rows — but the
        grant is the lock that matters.
      </p>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (name.trim() && dsn.trim()) create.mutate();
        }}
        className="flex items-end gap-2"
      >
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="analytics" className={inputClass} />
        </Field>
        <div className="flex-1">
          <Field label="Connection string">
            <input
              value={dsn}
              onChange={(e) => setDsn(e.target.value)}
              placeholder="postgres://readonly:…@db.internal:5432/app"
              className={`${inputClass} mono text-xs`}
            />
          </Field>
        </div>
        <Button type="submit" variant="primary" disabled={create.isPending}>
          Save
        </Button>
      </form>
      <ErrorNote error={create.error} />

      <List>
        {connections.isLoading && <Empty>Loading…</Empty>}
        {connections.data?.length === 0 && <Empty>No database registered.</Empty>}
        {connections.data?.map((c) => (
          <div key={c.id} className="flex items-center gap-3 px-4 py-3 text-sm">
            <span className="flex-1 truncate">{c.name}</span>
            <span className="text-xs text-white/30 mono">{c.engine}</span>
            <Button variant="danger" onClick={() => revoke.mutate(c.id)}>
              Revoke
            </Button>
          </div>
        ))}
      </List>
    </div>
  );
}

// ---------------------------------------------------------------------------

interface LlmStatus {
  reachable: boolean;
  provider?: string;
  status?: string;
  error?: string;
}
interface PlatformStatus {
  multi_instance: boolean;
  mtls_required: boolean;
  prometheus_url: string;
  loki_url: string;
}

function EngineTab() {
  const llm = useQuery({ queryKey: ['settings', 'llm'], queryFn: () => api<LlmStatus>('/settings/llm') });
  const platform = useQuery({
    queryKey: ['settings', 'platform'],
    queryFn: () => api<PlatformStatus>('/settings/platform'),
  });

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-2">
        <div className="text-sm font-medium">LLM provider</div>
        {llm.isLoading && <div className="text-xs text-white/40">Checking…</div>}
        {llm.data && (
          <div className="text-sm">
            {llm.data.reachable ? (
              <>
                <span className="mono text-cyan-300">{llm.data.provider}</span>
                {llm.data.provider === 'mock' && (
                  <span className="ml-2 text-xs text-amber-300">
                    canned responses — set LLM_PROVIDER and an API key in .env for real reasoning
                  </span>
                )}
              </>
            ) : (
              <span className="text-red-400">Agent engine unreachable: {llm.data.error}</span>
            )}
          </div>
        )}
        <div className="text-[11px] text-white/30">
          Configured by environment, not here: the keys belong in .env, never in the database.
        </div>
      </Card>

      <Card className="p-4 space-y-1 text-sm">
        <div className="font-medium mb-1">Deployment</div>
        {platform.data && (
          <>
            <Line label="Command routing">
              {platform.data.multi_instance ? 'Redis (multi-instance)' : 'in-process (single instance)'}
            </Line>
            <Line label="Agent mTLS">{platform.data.mtls_required ? 'required' : 'not required'}</Line>
            <Line label="Prometheus">{platform.data.prometheus_url}</Line>
            <Line label="Loki">{platform.data.loki_url}</Line>
          </>
        )}
      </Card>
    </div>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-xs">
      <span className="w-40 shrink-0 text-white/40">{label}</span>
      <span className="mono text-white/70">{children}</span>
    </div>
  );
}
