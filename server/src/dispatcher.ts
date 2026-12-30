/** Takes jobs from the queue and runs each in a fresh container. The only part that can use Docker. */
import * as config from './config.ts';
import * as db from './db.ts';
import { JobFailure, containerName, removeContainer, removeLeftovers, runJob, type Report } from './job.ts';
import * as storage from './storage.ts';

const MOST_ATTEMPTS = 2;
const SORRY = 'Something went wrong on our side. Try again in a moment.';

const boss = await db.prepare();
await storage.prepareBucket();

async function handle(id: string): Promise<void> {
  const replay = await db.begin(id);
  if (!replay) return;
  const started = Date.now();
  let latest: Report = { stage: 'start', progress: null };
  let shown = '';
  let beats = 0;
  // Also proves that the job is alive, since `failAbandoned` looks for rows nobody touches.
  const pulse = setInterval(() => {
    const now = JSON.stringify(latest);
    if (now === shown && ++beats % 10 !== 0) return;
    shown = now;
    db.report(id, latest.stage, latest.progress).catch((error: Error) => console.error('report:', error.message));
  }, 1000);
  try {
    const { head, size } = await runJob(replay, (body) => storage.save(id, body), (report) => (latest = report));
    clearInterval(pulse);
    await db.finish(id, head, size);
    console.log(`${replay.owner}/${replay.name} ${replay.detail}: ${size} bytes in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (error) {
    clearInterval(pulse);
    console.error(`${replay.owner}/${replay.name} ${replay.detail}:`, (error as Error).message);
    if (error instanceof JobFailure) await db.fail(id, error.message);
    else if (replay.attempts >= MOST_ATTEMPTS) await db.fail(id, SORRY);
    else {
      // Hand it back to the queue, which tries once more.
      await db.release(id);
      throw error;
    }
  }
}

async function tidy(): Promise<void> {
  try {
    await removeLeftovers();
    await db.failAbandoned(config.jobSeconds + 300, SORRY);
    for (const id of await db.forgetOld(config.keepDays)) await storage.remove(id);
  } catch (error) {
    console.error('tidy:', (error as Error).message);
  }
}

/**
 * A replay that is running before this program has started one was cut off by a crash. Only one
 * dispatcher may run at a time, or it would take the other's jobs.
 */
async function recover(): Promise<void> {
  for (const replay of await db.running()) {
    await removeContainer(containerName(replay.id));
    if (replay.attempts >= MOST_ATTEMPTS) {
      await db.fail(replay.id, SORRY);
      continue;
    }
    await db.release(replay.id);
    await boss.send(db.QUEUE, { id: replay.id });
  }
}

await recover();
await tidy();
const tidying = setInterval(tidy, 5 * 60_000);
await boss.work<{ id: string }>(db.QUEUE, { localConcurrency: config.jobsAtOnce, pollingIntervalSeconds: 1 }, async ([job]) => {
  if (job) await handle(job.data.id);
});
console.log('dispatcher ready');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    clearInterval(tidying);
    await boss.stop({ graceful: true, timeout: 20_000 });
    process.exit(0);
  });
}
