/** Runs one job container and turns what it says into progress, a result or a reason. */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { Transform, type Readable } from 'node:stream';
import { promisify } from 'node:util';
import * as config from './config.ts';
import type { Replay } from './db.ts';

const run = promisify(execFile);
const LOCALLY = 'You can still run "commitlapse export" on your computer and open the file here.';

/** A failure to show to the person who asked. Trying again would not help. */
export class JobFailure extends Error {}

const REASONS: Record<string, (detail: config.Detail) => string> = {
  'too-big': (detail) => `This repository is larger than the ${config.maxDownload[detail].toLocaleString('en')} MB limit${detail === 'lines' ? ' for line counts. Try it without them.' : `. ${LOCALLY}`}`,
  download: () => 'GitHub stopped sending this repository, or it is no longer public. Try again in a moment.',
  read: () => `This repository's history could not be read. ${LOCALLY}`,
  memory: () => `This repository needs more memory than a job may use. ${LOCALLY}`,
  'bad-name': () => 'That is not a repository name.',
};

export interface Report {
  stage: string;
  progress: number | null;
}

/** Follows the container's stderr. Lines starting with `@` are for us, and the rest is git's. */
export class Listener {
  head = '';
  failure = '';
  finished = false;
  report: Report = { stage: 'start', progress: null };
  private rest = '';

  hear(text: string): void {
    const lines = (this.rest + text).split('\n');
    // Nothing useful is this long, so a flood can't fill memory.
    this.rest = lines.pop()!.slice(-2000);
    for (const line of lines) {
      const [word, value = ''] = line.split(' ', 2);
      if (word === '@stage') this.report = { stage: value, progress: null };
      else if (word === '@head' && /^[0-9a-f]{40,64}$/.test(value)) this.head = value;
      else if (word === '@fail') this.failure = value;
      else if (word === '@done') this.finished = true;
      else {
        const percent = /^(?:remote: )?Receiving objects:\s+(\d{1,3})%/.exec(line);
        if (percent) this.report = { ...this.report, progress: Math.min(Number(percent[1]), 100) };
      }
    }
  }
}

export const containerName = (id: string) => `gittime-job-${id}`;

/** Removes a container and its disk. It is fine if it is already gone. */
export async function removeContainer(name: string): Promise<void> {
  await run('docker', ['rm', '--force', '--volumes', name]).catch(() => {});
}

/** Job containers older than a job may be, left behind by a crash. */
export async function removeLeftovers(): Promise<void> {
  const { stdout } = await run('docker', ['ps', '--all', '--filter', 'label=gittime=job', '--format', '{{.Names}}\t{{.CreatedAt}}']);
  for (const row of stdout.split('\n').filter(Boolean)) {
    const [name = '', created = ''] = row.split('\t');
    const age = Date.now() - Date.parse(created.replace(/ [A-Z]+$/, ''));
    if (!(age < (config.jobSeconds + 60) * 1000)) await removeContainer(name);
  }
}

export function dockerArguments(replay: Replay): string[] {
  const { id, owner, name, detail } = replay;
  return [
    'run', '--rm', '--pull=never', `--name=${containerName(id)}`, '--label=gittime=job',
    // Not root, no way to become root, and a read-only system.
    '--user=10001:10001', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only',
    // Its own disk, removed with it.
    '--mount=type=volume,destination=/work', '--tmpfs=/tmp:size=16m,noexec,nosuid',
    `--memory=${config.jobMemory}`, `--memory-swap=${config.jobMemory}`, '--cpus=2', '--pids-limit=128', '--log-driver=none',
    // A network with no way out but the proxy.
    '--network=gittime-jobs', `--env=JOB_PROXY=http://proxy:${config.proxyPorts[detail]}`,
    'gittime-job', owner, name, detail, String(config.maxDownload[detail]),
  ];
}

/** Runs a job. `save` must read the stream it is given to the end. */
export async function runJob(
  replay: Replay,
  save: (timeline: Readable) => Promise<void>,
  onReport: (report: Report) => void,
): Promise<{ head: string; size: number }> {
  const name = containerName(replay.id);
  await removeContainer(name);
  const child = spawn('docker', dockerArguments(replay), { stdio: ['ignore', 'pipe', 'pipe'] });
  const listener = new Listener();
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    listener.hear(text);
    onReport(listener.report);
  });
  let size = 0;
  const gate = new Transform({
    transform(chunk: Buffer, _, next) {
      size += chunk.length;
      next(size > config.maxTimeline ? new JobFailure(`This project's history is too large to show here. ${LOCALLY}`) : null, chunk);
    },
    // Runs before the upload completes, so a half-written timeline is never saved.
    flush(next) {
      void ended.then(() => next(listener.finished ? null : new Error('the job stopped early')), next);
    },
  });
  const ended = once(child, 'close') as Promise<[number | null]>;
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void removeContainer(name);
  }, config.jobSeconds * 1000);
  try {
    child.stdout.pipe(gate);
    const saved = save(gate).then(() => undefined, (error: unknown) => error ?? new Error('not saved'));
    // A storage error leaves nobody reading, so let the container finish or be removed.
    const problem = await saved;
    if (problem) await removeContainer(name);
    const [code] = await ended;
    if (late) throw new JobFailure(`This took longer than ${Math.round(config.jobSeconds / 60)} minutes, so it was stopped. ${LOCALLY}`);
    if (listener.failure) throw new JobFailure((REASONS[listener.failure] ?? REASONS.read!)(replay.detail));
    // Killed as a whole. The job itself reports it when only a part of it was killed.
    if (code === 137) throw new JobFailure(REASONS.memory!(replay.detail));
    if (problem instanceof JobFailure) throw problem;
    if (problem || !listener.finished || !listener.head) throw problem ?? new Error(`job ended with status ${code}`);
    return { head: listener.head, size };
  } finally {
    clearTimeout(timer);
    await removeContainer(name);
  }
}
