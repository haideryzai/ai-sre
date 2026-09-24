/**
 * Minimal forward-only SQL migration runner.
 *   tsx src/db/migrate.ts up    -> apply pending .sql files in migrations/
 *   tsx src/db/migrate.ts down  -> NOT supported (forward-only); prints notice
 *
 * Each file in migrations/ is applied once, inside a transaction, and recorded
 * in the schema_migrations table. Files are written idempotently (IF NOT EXISTS
 * etc.) so re-applying one against a schema that already has its objects is a
 * no-op rather than a failure, and `docker compose up` can always re-run this.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, closeDb } from '../config/db.js';
import { logger } from '../config/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');
// Arbitrary constant; serialises concurrent runners (e.g. two compose projects).
const LOCK_KEY = 7_345_001;

async function ensureTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
}

async function applied(): Promise<Set<string>> {
  const { rows } = await pool.query<{ name: string }>('SELECT name FROM schema_migrations');
  return new Set(rows.map((r) => r.name));
}

async function up(): Promise<void> {
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await applyPending();
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    lock.release();
  }
}

async function applyPending(): Promise<void> {
  await ensureTable();
  const done = await applied();
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

  let count = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations(name) VALUES ($1) ON CONFLICT (name) DO NOTHING',
        [file],
      );
      await client.query('COMMIT');
      logger.info({ file }, 'migration applied');
      count++;
    } catch (err) {
      await client.query('ROLLBACK');
      logger.error({ file, err }, 'migration failed');
      throw err;
    } finally {
      client.release();
    }
  }
  logger.info({ count }, count ? 'migrations complete' : 'no pending migrations');
}

const cmd = process.argv[2] ?? 'up';
try {
  if (cmd === 'up') {
    await up();
  } else {
    logger.warn('migrations are forward-only; "down" is not supported');
  }
} catch {
  process.exitCode = 1;
} finally {
  await closeDb();
}
