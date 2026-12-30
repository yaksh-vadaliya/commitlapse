/** Settings from the environment. Every limit from the plan can be changed here. */

function text(name: string, fallback?: string): string {
  const value = process.env[name] || fallback;
  if (value === undefined) throw new Error(`Set ${name}. server/setup.sh writes a .env file with everything that is needed.`);
  return value;
}

function count(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a whole number above 0.`);
  return value;
}

export type Detail = 'fast' | 'lines';

export const databaseUrl = () => text('DATABASE_URL');

export const storage = () => ({
  endpoint: text('S3_ENDPOINT'),
  region: text('S3_REGION', 'us-east-1'),
  bucket: text('S3_BUCKET', 'gittime'),
  key: text('S3_KEY'),
  secret: text('S3_SECRET'),
});

/** Turns an address into an ID that can't be turned back without this secret. */
export const visitorSecret = () => text('VISITOR_SECRET');

/** Megabytes a job may download, by detail. */
export const maxDownload: Record<Detail, number> = { fast: count('MAX_MB_FAST', 3072), lines: count('MAX_MB_LINES', 500) };

/** The egress proxy listens on one port per detail, and each port has its own download limit. */
export const proxyPorts: Record<Detail, number> = { fast: 8081, lines: 8082 };

export const jobSeconds = count('JOB_SECONDS', 600);
export const jobsAtOnce = count('JOBS_AT_ONCE', 2);
export const jobMemory = text('JOB_MEMORY', '1500m');
export const maxTimeline = count('MAX_TIMELINE_KB', 200_000) * 1000;
/** Waiting jobs before new ones are turned away. */
export const maxWaiting = count('MAX_WAITING', 50);
/** Days without a visit before a saved replay is deleted. */
export const keepDays = count('KEEP_DAYS', 30);
export const asksPerMinute = count('ASKS_PER_MINUTE', 20);
