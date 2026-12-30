/** Replays in PostgreSQL. pg-boss keeps the queue in the same database, in its own schema. */
import { createHmac } from 'node:crypto';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import * as config from './config.ts';
import type { Repo } from './github.ts';

export const QUEUE = 'replay';

export type Status = 'queued' | 'running' | 'done' | 'failed';

export interface Replay {
  id: string;
  owner: string;
  name: string;
  head: string;
  detail: config.Detail;
  status: Status;
  /** What a running job is doing. */
  stage: string;
  /** Percent of the current stage, when known. */
  progress: number | null;
  error: string | null;
  size: string | null;
  attempts: number;
}

/**
 * The two partial indexes carry rules that must hold even when requests race: one replay for each
 * version of a repository, and one job at a time for each visitor.
 */
const SCHEMA = `
  create table if not exists replays (
    id uuid primary key default gen_random_uuid(),
    owner text not null,
    name text not null,
    head text not null,
    detail text not null check (detail in ('fast', 'lines')),
    status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
    stage text not null default '',
    progress int,
    error text,
    size bigint,
    attempts int not null default 0,
    visitor text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    seen_at timestamptz not null default now()
  );
  create unique index if not exists replays_one_per_version on replays (lower(owner), lower(name), head, detail) where status <> 'failed';
  create unique index if not exists replays_one_per_visitor on replays (visitor) where status in ('queued', 'running');
  create index if not exists replays_waiting on replays (created_at) where status = 'queued';
`;

export const pool = new pg.Pool({ connectionString: config.databaseUrl(), max: 10 });
pool.on('error', (error) => console.error('database:', error.message));

/** Creates what is missing. The lock lets the API and the dispatcher start together. */
export async function prepare(): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString: config.databaseUrl(), max: 4 });
  boss.on('error', (error) => console.error('queue:', error.message));
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock(7203)');
    await client.query(SCHEMA);
    await boss.start();
    await boss.createQueue(QUEUE, { retryLimit: 1, retryDelay: 5, expireInSeconds: config.jobSeconds + 120, deleteAfterSeconds: 86_400 });
  } finally {
    await client.query('select pg_advisory_unlock(7203)').catch(() => {});
    client.release();
  }
  return boss;
}

export const visitorId = (address: string): string => createHmac('sha256', config.visitorSecret()).update(address).digest('hex').slice(0, 32);

const FIELDS = 'id, owner, name, head, detail, status, stage, progress, error, size, attempts';

export async function find(id: string): Promise<Replay | undefined> {
  const { rows } = await pool.query<Replay>(`select ${FIELDS} from replays where id = $1`, [id]);
  return rows[0];
}

export async function findVersion(repo: Repo, head: string, detail: config.Detail): Promise<Replay | undefined> {
  const { rows } = await pool.query<Replay>(
    `update replays set seen_at = now()
     where lower(owner) = lower($1) and lower(name) = lower($2) and head = $3 and detail = $4 and status <> 'failed' returning ${FIELDS}`,
    [repo.owner, repo.name, head, detail],
  );
  return rows[0];
}

export async function activeFor(visitor: string): Promise<Replay | undefined> {
  const { rows } = await pool.query<Replay>(`select ${FIELDS} from replays where visitor = $1 and status in ('queued', 'running')`, [visitor]);
  return rows[0];
}

/** Adds a replay and its job together, or answers `undefined` when one of the rules above says no. */
export async function add(boss: PgBoss, repo: Repo, head: string, detail: config.Detail, visitor: string): Promise<Replay | undefined> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<Replay>(
      `insert into replays (owner, name, head, detail, visitor) values ($1, $2, $3, $4, $5) on conflict do nothing returning ${FIELDS}`,
      [repo.owner, repo.name, head, detail, visitor],
    );
    const replay = rows[0];
    if (replay) await boss.send(QUEUE, { id: replay.id }, { db: { executeSql: (sql, values) => client.query(sql, values) } });
    await client.query('commit');
    return replay;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function waiting(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(`select count(*)::int as n from replays where status = 'queued'`);
  return rows[0]!.n;
}

/** How many jobs are ahead of a queued one. */
export async function ahead(id: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from replays where status = 'queued' and created_at < (select created_at from replays where id = $1)`,
    [id],
  );
  return rows[0]!.n;
}

/** Takes a replay for work. Answers `undefined` when it is finished, gone, or taken already. */
export async function begin(id: string): Promise<Replay | undefined> {
  const { rows } = await pool.query<Replay>(
    `update replays set status = 'running', stage = 'start', progress = null, attempts = attempts + 1, updated_at = now()
     where id = $1 and status = 'queued' returning ${FIELDS}`,
    [id],
  );
  return rows[0];
}

/** Puts a running replay back in line. */
export async function release(id: string): Promise<void> {
  await pool.query(`update replays set status = 'queued', stage = '', progress = null, updated_at = now() where id = $1 and status = 'running'`, [id]);
}

export async function running(): Promise<Replay[]> {
  return (await pool.query<Replay>(`select ${FIELDS} from replays where status = 'running'`)).rows;
}

export async function report(id: string, stage: string, progress: number | null): Promise<void> {
  await pool.query(`update replays set stage = $2, progress = $3, updated_at = now() where id = $1 and status = 'running'`, [id, stage, progress]);
}

/** `head` is the commit that was really read, which is newer when someone pushed meanwhile. */
export async function finish(id: string, head: string, size: number): Promise<void> {
  const done = (extra: string, values: unknown[]) =>
    pool.query(`update replays set status = 'done', stage = '', progress = null, size = $2, updated_at = now()${extra} where id = $1 and status = 'running'`, values);
  try {
    await done(', head = $3', [id, size, head]);
  } catch (error) {
    // Another replay of that newer commit exists. Both files are good, so keep the commit asked for.
    if ((error as { code?: string }).code !== '23505') throw error;
    await done('', [id, size]);
  }
}

export async function fail(id: string, message: string): Promise<void> {
  await pool.query(`update replays set status = 'failed', stage = '', progress = null, error = $2, updated_at = now() where id = $1 and status in ('queued', 'running')`, [id, message]);
}

/** The saved file is missing, so let the next person start over. */
export async function lose(id: string): Promise<void> {
  await pool.query(`update replays set status = 'failed', error = 'This replay is no longer saved. Ask for it again.', updated_at = now() where id = $1`, [id]);
}

/** Running replays that nothing has touched for longer than a job may last. */
export async function failAbandoned(seconds: number, message: string): Promise<void> {
  await pool.query(
    `update replays set status = 'failed', stage = '', progress = null, error = $2, updated_at = now()
     where status = 'running' and updated_at < now() - make_interval(secs => $1)`,
    [seconds, message],
  );
}

/** Removes replays nobody has opened lately, and old failures. Answers which files to delete. */
export async function forgetOld(days: number): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `delete from replays where (status = 'done' and seen_at < now() - make_interval(days => $1))
       or (status = 'failed' and updated_at < now() - interval '1 day') returning id`,
    [days],
  );
  return rows.map((r) => r.id);
}

export async function seen(id: string): Promise<void> {
  await pool.query('update replays set seen_at = now() where id = $1', [id]);
}
