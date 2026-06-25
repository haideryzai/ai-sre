/**
 * Minimal forward-only SQL migration runner.
 *   tsx src/db/migrate.ts up    -> apply pending .sql files in migrations/
 *   tsx src/db/migrate.ts down  -> NOT supported (forward-only); prints notice
 *
 * Each file in migrations/ is applied once, inside a transaction, and recorded
 * in the schema_migrations table.
 */
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, closeDb } from '../config/db.js';
import { logger } from '../config/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');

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
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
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
