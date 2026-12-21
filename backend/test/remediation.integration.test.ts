/**
 * Authorization + remediation integration tests against a real Postgres.
 * Run with `npm -w backend run test:integration` (starts a throwaway container).
 * Skipped unless TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

const dispatch = vi.fn();
vi.mock('../src/agents/gateway.js', () => ({ agentGateway: { dispatch: (...a: unknown[]) => dispatch(...a) } }));

type Mods = {
  db: typeof import('../src/config/db.js')['db'];
  closeDb: typeof import('../src/config/db.js')['closeDb'];
  actions: typeof import('../src/actions/service.js');
  inv: typeof import('../src/investigations/service.js');
  servers: typeof import('../src/servers/service.js');
};
let m: Mods;

interface Tenant { orgId: string; userId: string; serverId: string; invId: string }

async function tenant(name: string): Promise<Tenant> {
  const org = await m.db.insertInto('organizations').values({ name }).returning('id').executeTakeFirstOrThrow();
  const user = await m.db
    .insertInto('users')
    .values({ email: `${name}-${Math.random()}@t.test`, password_hash: 'x' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const server = await m.db
    .insertInto('servers')
    .values({ org_id: org.id, name: `${name}-srv` })
    .returning('id')
    .executeTakeFirstOrThrow();
  const inv = await m.db
    .insertInto('investigations')
    .values({ org_id: org.id, user_id: user.id, question: 'q' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { orgId: org.id, userId: user.id, serverId: server.id, invId: inv.id };
}

const auth = (t: Tenant, role: 'owner' | 'engineer' | 'viewer' = 'owner') => ({ userId: t.userId, orgId: t.orgId, role });

if (url) beforeAll(async () => {
  process.env.DATABASE_URL = url!;
  process.env.JWT_ACCESS_SECRET ??= 'test-access-secret';
  process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret';
  process.env.JWT_AGENT_SECRET ??= 'test-agent-secret';
  process.env.INTERNAL_API_SECRET ??= 'test-internal-secret';
  process.env.LOG_LEVEL = 'silent';
  const dbMod = await import('../src/config/db.js');
  m = {
    db: dbMod.db,
    closeDb: dbMod.closeDb,
    actions: await import('../src/actions/service.js'),
    inv: await import('../src/investigations/service.js'),
    servers: await import('../src/servers/service.js'),
  };
});
if (url) afterAll(async () => {
  await m?.closeDb();
});
d('remediation authorization', () => {

  let a: Tenant;
  let b: Tenant;

  beforeEach(async () => {
    dispatch.mockReset();
    a = await tenant('a');
    b = await tenant('b');
  });

  const propose = (t: Tenant, target: Record<string, unknown>, action = 'restart_container') =>
    m.inv.persistProposal(t.orgId, t.invId, { action, target, confidence: 0.9, rationale: 'r' });

  it('rejects proposals targeting another org\'s server', async () => {
    const id = await propose(a, { server_id: b.serverId, container: 'api' });
    expect(id).toBeNull();
    const audit = await m.db.selectFrom('audit_logs').selectAll().where('org_id', '=', a.orgId).where('action', '=', 'proposal.invalid').execute();
    expect(audit).toHaveLength(1);
    const stored = await m.db.selectFrom('remediation_proposals').selectAll().where('org_id', '=', a.orgId).execute();
    expect(stored).toHaveLength(0);
  });

  it.each([
    ['a read-only action', 'get_processes'],
    ['an unknown action', 'shell'],
    ['an injected command name', 'rm -rf /'],
  ])('rejects %s as a proposal', async (_n, action) => {
    expect(await propose(a, { server_id: a.serverId }, action)).toBeNull();
  });

  it('rejects malformed or missing server ids', async () => {
    expect(await propose(a, {})).toBeNull();
    expect(await propose(a, { server_id: "x'; DROP TABLE servers;--" })).toBeNull();
  });

  it('accepts a valid proposal and does not execute it without approval', async () => {
    const id = await propose(a, { server_id: a.serverId, container: 'api' });
    expect(id).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('getServer does not cross org boundaries', async () => {
    await expect(m.servers.getServer(a.orgId, b.serverId)).rejects.toMatchObject({ status: 404 });
  });

  it('another org cannot approve or reject a proposal', async () => {
    const id = (await propose(a, { server_id: a.serverId }))!;
    await expect(m.actions.approve(auth(b), id)).rejects.toMatchObject({ status: 404 });
    await expect(m.actions.reject(auth(b), id)).rejects.toMatchObject({ status: 404 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('denies a role with no policy row (default deny)', async () => {
    const id = (await propose(a, { server_id: a.serverId }))!;
    await expect(m.actions.approve(auth(a, 'engineer'), id)).rejects.toMatchObject({ status: 403 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('refuses at execution time if a stored target belongs to another org', async () => {
    // Simulates a row that bypassed creation-time validation.
    const row = await m.db
      .insertInto('remediation_proposals')
      .values({ org_id: a.orgId, investigation_id: a.invId, action: 'restart_container', target: JSON.stringify({ server_id: b.serverId }) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(m.actions.approve(auth(a), row.id)).rejects.toMatchObject({ status: 403 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('executes an approved action once and records audit + execution', async () => {
    dispatch.mockResolvedValue({ ok: true, output: 'restarted' });
    const id = (await propose(a, { server_id: a.serverId, container: 'api' }))!;
    const res = await m.actions.approve(auth(a), id);
    expect(res.status).toBe('executed');
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]![1]).toBe('restart_container');
    await expect(m.actions.approve(auth(a), id)).rejects.toMatchObject({ status: 400 }); // no replay
    const audits = await m.db.selectFrom('audit_logs').select('action').where('org_id', '=', a.orgId).execute();
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(['proposal.approved', 'action.executed']));
  });

  it('marks the proposal failed when the agent reports failure', async () => {
    dispatch.mockResolvedValue({ ok: false, error: 'no such container' });
    const id = (await propose(a, { server_id: a.serverId }))!;
    const res = await m.actions.approve(auth(a), id);
    expect(res.status).toBe('failed');
    const p = await m.db.selectFrom('remediation_proposals').select('status').where('id', '=', id).executeTakeFirstOrThrow();
    expect(p.status).toBe('failed');
  });

  it('marks proposal and execution failed when dispatch throws (agent offline)', async () => {
    dispatch.mockRejectedValue(new Error('agent offline'));
    const id = (await propose(a, { server_id: a.serverId }))!;
    await expect(m.actions.approve(auth(a), id)).rejects.toThrow('agent offline');
    const ex = await m.db.selectFrom('action_executions').select('status').where('proposal_id', '=', id).executeTakeFirstOrThrow();
    expect(ex.status).toBe('failed');
  });
});

d('credential lifecycle', () => {
  let a: Tenant;
  let b: Tenant;
  let svc: typeof import('../src/servers/service.js');

  beforeAll(async () => {
    svc = await import('../src/servers/service.js');
  });
  beforeEach(async () => {
    a = await tenant('ca');
    b = await tenant('cb');
  });

  async function enrolled(t: Tenant) {
    const { enrollment_token } = await svc.rotateCredentials(t.orgId, t.userId, t.serverId);
    return { token: enrollment_token, creds: await svc.enroll(enrollment_token) };
  }

  it('rotation revokes old credentials and the old secret stops working', async () => {
    const first = await enrolled(a);
    expect(await svc.isCredentialActive(first.creds.client_id, a.serverId)).toBe(true);
    await svc.verifyClient(first.creds.client_id, first.creds.client_secret);

    const second = await svc.rotateCredentials(a.orgId, a.userId, a.serverId);
    expect(await svc.isCredentialActive(first.creds.client_id, a.serverId)).toBe(false);
    await expect(svc.verifyClient(first.creds.client_id, first.creds.client_secret)).rejects.toMatchObject({ status: 401 });
    // The fresh token enrolls once, and only once.
    await svc.enroll(second.enrollment_token);
    await expect(svc.enroll(second.enrollment_token)).rejects.toMatchObject({ status: 401 });
  });

  it('revocation blocks token refresh and reconnect', async () => {
    const e = await enrolled(a);
    const out = await svc.revokeCredentials(a.orgId, a.userId, a.serverId);
    expect(out.revoked).toBeGreaterThan(0);
    expect(await svc.isCredentialActive(e.creds.client_id, a.serverId)).toBe(false);
    await expect(svc.verifyClient(e.creds.client_id, e.creds.client_secret)).rejects.toMatchObject({ status: 401 });
  });

  it('an unused enrollment token cannot be used after revocation', async () => {
    const { enrollment_token } = await svc.rotateCredentials(a.orgId, a.userId, a.serverId);
    await svc.revokeCredentials(a.orgId, a.userId, a.serverId);
    await expect(svc.enroll(enrollment_token)).rejects.toMatchObject({ status: 401 });
  });

  it('another org cannot rotate or revoke this server\'s credentials', async () => {
    await expect(svc.rotateCredentials(b.orgId, b.userId, a.serverId)).rejects.toMatchObject({ status: 404 });
    await expect(svc.revokeCredentials(b.orgId, b.userId, a.serverId)).rejects.toMatchObject({ status: 404 });
  });

  it('a credential is only active for its own server', async () => {
    const e = await enrolled(a);
    expect(await svc.isCredentialActive(e.creds.client_id, b.serverId)).toBe(false);
  });

  it('writes audit entries for rotate and revoke', async () => {
    await svc.rotateCredentials(a.orgId, a.userId, a.serverId);
    await svc.revokeCredentials(a.orgId, a.userId, a.serverId);
    const rows = await m.db.selectFrom('audit_logs').select('action').where('org_id', '=', a.orgId).execute();
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['server.credentials_rotated', 'server.credentials_revoked']));
  });
});


/** A controllable Prometheus: the test sets what the "server" currently reports. */
const prom: { cpu: number | null; memory: number | null; disk: number | null; up: number | null; down: boolean } = {
  cpu: null, memory: null, disk: null, up: 1, down: false,
};
function fakePrometheus(input: RequestInfo | URL): Promise<Response> {
  if (prom.down) return Promise.reject(new Error('connect ECONNREFUSED'));
  const q = new URL(String(input)).searchParams.get('query') ?? '';
  const v = q.includes('node_cpu') ? prom.cpu : q.includes('node_memory') ? prom.memory
    : q.includes('node_filesystem') ? prom.disk : q.includes('aiops_agent_up') ? prom.up : null;
  const result = v === null ? [] : [{ value: [0, String(v)] }];
  return Promise.resolve(new Response(JSON.stringify({ data: { result } }), { status: 200 }));
}

d('closed-loop verification', () => {
  let a: Tenant;
  let b: Tenant;
  let ver: typeof import('../src/actions/verification.js');
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    ver = await import('../src/actions/verification.js');
  });
  beforeEach(async () => {
    dispatch.mockReset();
    Object.assign(prom, { cpu: 95, memory: 20, disk: 30, up: 1, down: false });
    globalThis.fetch = ((i: RequestInfo | URL) => fakePrometheus(i)) as typeof fetch;
    a = await tenant('va');
    b = await tenant('vb');
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const execute = async (t: Tenant) => {
    const id = (await m.inv.persistProposal(t.orgId, t.invId, {
      action: 'restart_container', target: { server_id: t.serverId, container: 'api' }, confidence: 0.8, rationale: 'r',
    }))!;
    const res = (await m.actions.approve(auth(t), id)) as { status: string; verification_id: string | null };
    return { id, res };
  };
  const row = (vid: string) => m.db.selectFrom('action_verifications').selectAll().where('id', '=', vid).executeTakeFirstOrThrow();
  const openIncident = (t: Tenant) =>
    m.db.insertInto('incidents').values({
      org_id: t.orgId, title: 'high cpu', severity: 'major', root_cause: null, summary: null,
      server_id: t.serverId, investigation_id: t.invId, resolved_at: null,
    }).returning('id').executeTakeFirstOrThrow();

  it('records a before-snapshot, then a verified recovery moves the incident to mitigated (not resolved)', async () => {
    dispatch.mockResolvedValue({ ok: true });
    const inc = await openIncident(a);
    const { res } = await execute(a);
    expect(res.status).toBe('executed');
    const pending = await row(res.verification_id!);
    expect(pending.status).toBe('pending');
    expect((pending.before as { metrics: { cpu: number } }).metrics.cpu).toBe(95);

    prom.cpu = 12; // the fix worked
    expect(await ver.completeVerification(res.verification_id!)).toBe('resolved');
    const done = await row(res.verification_id!);
    expect(done.status).toBe('complete');
    expect(done.verdict).toBe('resolved');
    expect((done.after as { metrics: { cpu: number } }).metrics.cpu).toBe(12);

    const incident = await m.db.selectFrom('incidents').select('status').where('id', '=', inc.id).executeTakeFirstOrThrow();
    expect(incident.status).toBe('mitigated');
    const audits = await m.db.selectFrom('audit_logs').select('action').where('org_id', '=', a.orgId).execute();
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(['action.verified', 'incident.mitigated']));
  });

  it('exit code zero is NOT recovery: unchanged telemetry leaves the incident open', async () => {
    dispatch.mockResolvedValue({ ok: true });
    const inc = await openIncident(a);
    const { res } = await execute(a);
    prom.cpu = 94; // action "succeeded" but nothing changed
    expect(await ver.completeVerification(res.verification_id!)).toBe('unchanged');
    const incident = await m.db.selectFrom('incidents').select('status').where('id', '=', inc.id).executeTakeFirstOrThrow();
    expect(incident.status).toBe('open');
    const p = await m.db.selectFrom('remediation_proposals').select('status').where('id', '=', res.verification_id ? (await row(res.verification_id)).proposal_id : '').executeTakeFirstOrThrow();
    expect(p.status).toBe('executed'); // agent-reported fact is kept separate from the verdict
  });

  it('a server that stops reporting is "unavailable", never resolved', async () => {
    dispatch.mockResolvedValue({ ok: true });
    const inc = await openIncident(a);
    const { res } = await execute(a);
    Object.assign(prom, { cpu: null, memory: null, disk: null, up: 0 });
    expect(await ver.completeVerification(res.verification_id!)).toBe('unavailable');
    const incident = await m.db.selectFrom('incidents').select('status').where('id', '=', inc.id).executeTakeFirstOrThrow();
    expect(incident.status).toBe('open');
  });

  it('when the agent reports failure: evidence preserved, nothing verified, no alternative action', async () => {
    dispatch.mockResolvedValue({ ok: false, error: 'no such container' });
    const { id, res } = await execute(a);
    expect(res.status).toBe('failed');
    const v = await row(res.verification_id!);
    expect(v.status).toBe('complete');
    expect(v.verdict).toBe('not_run');
    expect(v.summary).toMatch(/no alternative action/);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const p = await m.db.selectFrom('remediation_proposals').select(['status', 'investigation_id']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(p.status).toBe('failed');
  });

  it('when dispatch throws: verification is closed as not_run', async () => {
    dispatch.mockRejectedValue(new Error('agent offline'));
    const id = (await m.inv.persistProposal(a.orgId, a.invId, { action: 'restart_container', target: { server_id: a.serverId }, confidence: 1, rationale: 'r' }))!;
    await expect(m.actions.approve(auth(a), id)).rejects.toThrow('agent offline');
    const v = await m.db.selectFrom('action_verifications').selectAll().where('proposal_id', '=', id).executeTakeFirstOrThrow();
    expect(v.verdict).toBe('not_run');
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('Prometheus being down never blocks the action, and the verdict is unavailable', async () => {
    dispatch.mockResolvedValue({ ok: true });
    prom.down = true;
    const { res } = await execute(a);
    expect(res.status).toBe('executed');
    const before = (await row(res.verification_id!)).before as { errors: string[] };
    expect(before.errors.length).toBeGreaterThan(0);
    expect(await ver.completeVerification(res.verification_id!)).toBe('unavailable');
  });

  it('completing twice does nothing the second time', async () => {
    dispatch.mockResolvedValue({ ok: true });
    const { res } = await execute(a);
    prom.cpu = 10;
    expect(await ver.completeVerification(res.verification_id!)).toBe('resolved');
    expect(await ver.completeVerification(res.verification_id!)).toBeNull();
  });

  it('verdicts are tenant-scoped in the execution history', async () => {
    dispatch.mockResolvedValue({ ok: true });
    await execute(a);
    const mine = await m.actions.listExecutions(a.orgId);
    const theirs = await m.actions.listExecutions(b.orgId);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine[0]!.verification_status).toBe('pending');
    expect(theirs).toHaveLength(0);
  });

  it('pending verifications are picked up after a restart', async () => {
    dispatch.mockResolvedValue({ ok: true });
    await execute(a);
    expect(await ver.resumePendingVerifications()).toBeGreaterThan(0);
  });
});
