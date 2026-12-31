/**
 * GET /api/replay?repo=OWNER/NAME&head=COMMIT&lines=1 answers the exported history, gzipped.
 *
 * The commit is part of the address, so Vercel keeps each version and reads it only once.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { answerError, visitorMayAsk } from './shared.mjs';
import { Refusal, encode, latestCommit, parseRepo, readRepository } from './read.mjs';

const bundled = join(import.meta.dirname, 'git');
export const git = existsSync(bundled)
  ? { path: join(bundled, 'git-core/git'), env: { GIT_EXEC_PATH: join(bundled, 'git-core'), GIT_SSL_CAINFO: join(bundled, 'cacert.pem') } }
  : { path: 'git', env: {} };

const MOST_WAITING = 3;
let waiting = 0;
let last = Promise.resolve();

/** One at a time, since requests that share a copy of the function also share its small disk. */
async function inTurn(job) {
  if (waiting >= MOST_WAITING) throw new Refusal(503, 'Too many people are waiting right now. Try again in a minute.');
  waiting++;
  const before = last;
  let done;
  last = new Promise((resolve) => (done = resolve));
  try {
    await before;
    return await job();
  } finally {
    waiting--;
    done();
  }
}

export default async function replay(request, response) {
  const gone = new AbortController();
  response.on('close', () => gone.abort());
  try {
    visitorMayAsk(request);
    const asked = new URL(request.url, 'http://x').searchParams;
    const repo = parseRepo(`https://github.com/${asked.get('repo')}`);
    const lines = asked.get('lines') === '1';
    // Only the current commit is read, so made-up ones can't be used to start work over and over.
    if ((await latestCommit(repo)) !== asked.get('head')) throw new Refusal(409, 'This project has changed since. Open its link again.');
    const commits = await inTurn(() => readRepository({ git, repo, lines, signal: gone.signal }));
    const same = commits.at(-1).id === asked.get('head');
    response.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Cache-Control': same ? 'public, max-age=3600, s-maxage=2592000' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    await pipeline(Readable.from(encode(`${repo.owner}/${repo.name}`, lines, commits)), createGzip(), response);
  } catch (error) {
    if (!gone.signal.aborted) answerError(response, error);
  }
}
