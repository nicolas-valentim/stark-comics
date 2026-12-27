import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { MIGRATIONS } from './migrations.js';
import type { Env } from './providers.js';

export interface Q {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
}

export interface DB extends Q {
  kind: 'postgres' | 'embutido';
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

async function postgres(url: string): Promise<DB> {
  const pg = (await import('pg')).default;
  pg.types.setTypeParser(20, Number);
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (e) => console.error('PostgreSQL:', e.message));
  const wrap = (c: { query(s: string, p?: unknown[]): Promise<{ rows: unknown[] }> }): Q => ({
    query: async (s, p) => (await c.query(s, p)).rows as never,
    exec: async (s) => void (await c.query(s)),
  });
  return {
    kind: 'postgres',
    ...wrap(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const r = await fn(wrap(c));
        await c.query('commit');
        return r;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

/** PostgreSQL embutido (PGlite), gravado em uma pasta: dispensa instalar um banco. */
async function embedded(dir: string): Promise<DB> {
  const { PGlite } = await import('@electric-sql/pglite');
  await mkdir(dir, { recursive: true });
  const lite = await PGlite.create(dir);
  type Runner = { query(s: string, p?: unknown[]): Promise<{ rows: unknown[] }>; exec(s: string): Promise<unknown> };
  const wrap = (c: Runner): Q => ({
    query: async (s, p) => (await c.query(s, p)).rows as never,
    exec: async (s) => void (await c.exec(s)),
  });
  return {
    kind: 'embutido',
    ...wrap(lite as unknown as Runner),
    tx: (fn) => lite.transaction((t) => fn(wrap(t as unknown as Runner))) as never,
    close: () => lite.close(),
  };
}

export async function migrate(db: DB) {
  await db.exec('create table if not exists schema_migrations (id text primary key, applied_at bigint not null)');
  for (const m of MIGRATIONS)
    await db.tx(async (q) => {
      // Duas instâncias subindo juntas não aplicam a mesma migração.
      if (db.kind === 'postgres') await q.query('select pg_advisory_xact_lock(727001)');
      if ((await q.query('select 1 from schema_migrations where id = $1', [m.id])).length) return;
      await q.exec(m.sql);
      await q.query('insert into schema_migrations values ($1, $2)', [m.id, Date.now()]);
      console.log(`Migração aplicada: ${m.id}`);
    });
}

export const dataDir = (env: Env) => env.DATA_DIR || join(process.cwd(), 'data');

export async function openDB(env: Env): Promise<DB> {
  const db = env.DATABASE_URL ? await postgres(env.DATABASE_URL) : await embedded(join(dataDir(env), 'banco'));
  await migrate(db);
  return db;
}
