import crypto from 'node:crypto';
import { db } from '../config/db.js';
import { hashToken } from '../auth/jwt.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';

export async function listServers(orgId: string) {
  return db
    .selectFrom('servers')
    .select(['id', 'name', 'hostname', 'status', 'last_seen_at', 'labels', 'created_at'])
    .where('org_id', '=', orgId)
    .orderBy('created_at', 'desc')
    .execute();
}

export async function getServer(orgId: string, id: string) {
  const server = await db
    .selectFrom('servers')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!server) throw notFound('Server not found');
  return server;
}

/**
 * Register a server and mint a one-time enrollment token. The token is stored
 * hashed; the plaintext is returned exactly once for the operator to hand to
 * the Remote Agent at install time.
 */
export async function createServer(
  orgId: string,
  actorId: string,
  input: { name: string; hostname?: string; labels?: Record<string, unknown> },
) {
  const enrollmentToken = `enroll_${crypto.randomBytes(24).toString('base64url')}`;
  const result = await db.transaction().execute(async (tx) => {
    const server = await tx
      .insertInto('servers')
      .values({
        org_id: orgId,
        name: input.name,
        hostname: input.hostname ?? null,
        labels: JSON.stringify(input.labels ?? {}),
      })
      .returning(['id', 'name', 'hostname', 'status', 'created_at'])
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('agent_credentials')
      .values({
        server_id: server.id,
        client_id: `pending_${crypto.randomBytes(8).toString('hex')}`,
        secret_hash: '',
        enrollment_token_hash: hashToken(enrollmentToken),
      })
      .execute();
    return server;
  });
  await writeAudit({
    org_id: orgId,
    actor_type: 'user',
    actor_id: actorId,
    action: 'server.created',
    target: { server_id: result.id },
  });
  return { server: result, enrollment_token: enrollmentToken };
}

/**
 * Remote Agent exchanges a valid enrollment token for durable client
 * credentials. Returns client_id + client_secret (shown once).
 */
export async function enroll(enrollmentToken: string) {
  const cred = await db
    .selectFrom('agent_credentials')
    .innerJoin('servers', 'servers.id', 'agent_credentials.server_id')
    .select([
      'agent_credentials.id as cred_id',
      'agent_credentials.server_id',
      'agent_credentials.enrolled_at',
      'agent_credentials.revoked_at',
      'servers.org_id',
    ])
    .where('agent_credentials.enrollment_token_hash', '=', hashToken(enrollmentToken))
    .executeTakeFirst();
  if (!cred || cred.revoked_at) throw unauthorized('Invalid enrollment token');
  if (cred.enrolled_at) throw badRequest('Enrollment token already used');

  const clientId = `agt_${crypto.randomBytes(12).toString('hex')}`;
  const clientSecret = crypto.randomBytes(32).toString('base64url');
  await db
    .updateTable('agent_credentials')
    .set({
      client_id: clientId,
      secret_hash: await hashPassword(clientSecret),
      enrolled_at: new Date(),
      enrollment_token_hash: null,
    })
    .where('id', '=', cred.cred_id)
    .execute();
  await writeAudit({
    org_id: cred.org_id,
    actor_type: 'agent',
    actor_id: cred.server_id,
    action: 'agent.enrolled',
    target: { server_id: cred.server_id },
  });
  return { client_id: clientId, client_secret: clientSecret, server_id: cred.server_id, org_id: cred.org_id };
}

/** Verify durable client credentials (for token issuance / WS auth fallback). */
export async function verifyClient(clientId: string, clientSecret: string) {
  const cred = await db
    .selectFrom('agent_credentials')
    .innerJoin('servers', 'servers.id', 'agent_credentials.server_id')
    .select([
      'agent_credentials.secret_hash',
      'agent_credentials.revoked_at',
      'agent_credentials.server_id',
      'servers.org_id',
    ])
    .where('agent_credentials.client_id', '=', clientId)
    .executeTakeFirst();
  if (!cred || cred.revoked_at || !cred.secret_hash) throw unauthorized('Invalid client credentials');
  if (!(await verifyPassword(clientSecret, cred.secret_hash))) {
    throw unauthorized('Invalid client credentials');
  }
  return { server_id: cred.server_id, org_id: cred.org_id, client_id: clientId };
}

export async function markSeen(serverId: string, status: 'healthy' | 'offline' = 'healthy') {
  await db
    .updateTable('servers')
    .set({ last_seen_at: new Date(), status })
    .where('id', '=', serverId)
    .execute();
}
