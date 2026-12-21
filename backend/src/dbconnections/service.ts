import pg from 'pg';
import { db } from '../config/db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { writeAudit } from '../audit/service.js';
import { logger } from '../config/logger.js';

/**
 * Customer database access for the Database agent (docs/ARCHITECTURE.md §3.3, open question
 * §11.3). The credentials live here, in the backend, never in the Agent Engine:
 * the engine asks the backend to run a query the same way it asks it to run a
 * command. Three guardrails, all enforced in code:
 *
 *   1. one statement only, and it must be a SELECT or a WITH…SELECT;
 *   2. the transaction is opened READ ONLY, so even a cleverly-shaped
 *      statement cannot write;
 *   3. a statement timeout and a row cap bound what one question can cost.
 *
 * Point the DSN at a read-only role anyway — these are a second line, not the
 * first one.
 */

const STATEMENT_TIMEOUT_MS = 10_000;
const MAX_ROWS = 500;

/** Pools are reused per connection id; a customer DB is queried repeatedly. */
const pools = new Map<string, pg.Pool>();

export async function listConnections(orgId: string) {
  return db
    .selectFrom('db_connections')
    .select(['id', 'name', 'engine', 'created_at'])
    .where('org_id', '=', orgId)
    .where('revoked_at', 'is', null)
    .orderBy('name')
    .execute();
}

export async function createConnection(
  orgId: string,
  actorId: string,
  input: { name: string; dsn: string },
) {
  if (!/^postgres(ql)?:\/\//.test(input.dsn)) {
    throw badRequest('dsn must be a postgres:// connection string');
  }
  const row = await db
    .insertInto('db_connections')
    .values({ org_id: orgId, name: input.name, engine: 'postgres', dsn: input.dsn })
    .onConflict((oc) =>
      oc.columns(['org_id', 'name']).doUpdateSet({ dsn: input.dsn, revoked_at: null }),
    )
    .returning(['id', 'name', 'engine', 'created_at'])
    .executeTakeFirstOrThrow();
  pools.get(row.id)?.end().catch(() => undefined);
  pools.delete(row.id);
  await writeAudit({
    org_id: orgId,
    actor_type: 'user',
    actor_id: actorId,
    action: 'db_connection.created',
    target: { connection_id: row.id },
    metadata: { name: input.name },
  });
  return row;
}

export async function revokeConnection(orgId: string, actorId: string, id: string) {
  const row = await db
    .updateTable('db_connections')
    .set({ revoked_at: new Date() })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .returning(['id'])
    .executeTakeFirst();
  if (!row) throw notFound('Connection not found');
  await pools.get(id)?.end().catch(() => undefined);
  pools.delete(id);
  await writeAudit({
    org_id: orgId,
    actor_type: 'user',
    actor_id: actorId,
    action: 'db_connection.revoked',
    target: { connection_id: id },
  });
  return { status: 'revoked' };
}

/** Reject anything that is not a single read statement, before it reaches the DB. */
export function assertReadOnlySql(sql: string): string {
  const stripped = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '');
  if (stripped.includes(';')) throw badRequest('Only a single statement may be executed');
  if (!/^(select|with)\b/i.test(stripped)) throw badRequest('Only SELECT queries are allowed');
  if (/\b(insert|update|delete|drop|alter|truncate|create|grant|revoke|copy|call|do)\b/i.test(stripped)) {
    throw badRequest('Statement contains a write keyword');
  }
  return stripped;
}

async function poolFor(orgId: string, connectionId: string): Promise<pg.Pool> {
  const existing = pools.get(connectionId);
  if (existing) return existing;
  const conn = await db
    .selectFrom('db_connections')
    .select(['id', 'dsn'])
    .where('org_id', '=', orgId)
    .where('id', '=', connectionId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  if (!conn) throw notFound('Connection not found');
  const pool = new pg.Pool({
    connectionString: conn.dsn,
    max: 3,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
  });
  pool.on('error', (err) => logger.warn({ err, connectionId }, 'customer db pool error'));
  pools.set(connectionId, pool);
  return pool;
}

export interface QueryResult {
  ok: boolean;
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
  ms: number;
  error?: string;
}

export async function runQuery(
  orgId: string,
  connectionId: string,
  sql: string,
  investigationId?: string,
): Promise<QueryResult> {
  const statement = assertReadOnlySql(sql);
  const pool = await poolFor(orgId, connectionId);
  const started = Date.now();
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    // Wrapped rather than suffixed: the statement may carry its own LIMIT,
    // and one extra row tells us whether the cap actually bit.
    const result = await client.query(
      `SELECT * FROM (${statement}) AS agent_query LIMIT ${MAX_ROWS + 1}`,
    );
    await client.query('ROLLBACK');
    const truncated = result.rows.length > MAX_ROWS;
    const rows = truncated ? result.rows.slice(0, MAX_ROWS) : result.rows;
    await writeAudit({
      org_id: orgId,
      actor_type: 'agent',
      action: 'db_query.executed',
      target: { connection_id: connectionId, investigation_id: investigationId },
      metadata: { rows: rows.length, ms: Date.now() - started },
    });
    return { ok: true, rows, row_count: rows.length, truncated, ms: Date.now() - started };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    return {
      ok: false,
      rows: [],
      row_count: 0,
      truncated: false,
      ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    client.release();
  }
}
