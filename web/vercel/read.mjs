/**
 * Reads a public GitHub repository into an exported history, for the website on Vercel.
 *
 * It does what `commitlapse export --reader git` does, and tests/check_function.mjs holds the two
 * against each other. Nothing from a repository is ever run, and no text from outside reaches a
 * shell.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/** Why something can't be done, in words for the person who asked. */
export class Refusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const LOCALLY = 'You can still run "commitlapse export" on your computer and open the file here.';
const BUSY = 'GitHub did not answer. Try again in a moment.';
const MB = 1_048_576;

/** A function has 500 MB of disk, and `index` files need some of it beside the download. */
export const LIMITS = { fast: 440 * MB, lines: 200 * MB, milliseconds: 240_000 };

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Takes `owner/name` or a link to a repository. Every address is built again from the two names. */
export function parseRepo(input) {
  const bad = new Refusal(400, 'Paste a link like https://github.com/owner/name.');
  if (typeof input !== 'string' || input.length > 500) throw bad;
  const text = input.trim();
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw bad;
  }
  if (url.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(url.hostname) || url.port || url.username || url.password) throw bad;
  const [, owner = '', page = ''] = url.pathname.split('/');
  const name = page.replace(/\.git$/i, '');
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..') throw bad;
  return { owner, name };
}

const line = (text) => (text.length + 4).toString(16).padStart(4, '0') + text;
const ASK_HEAD = `${line('command=ls-refs\n')}0001${line('ref-prefix HEAD\n')}0000`;

/** The latest commit on the default branch. Sends no credentials, so private repositories look missing. */
export async function latestCommit({ owner, name }, ask = fetch) {
  let answer;
  let text;
  try {
    answer = await ask(`https://github.com/${owner}/${name}.git/git-upload-pack`, {
      method: 'POST',
      headers: { 'Git-Protocol': 'version=2', 'Content-Type': 'application/x-git-upload-pack-request', 'User-Agent': 'git/2.56 (commitlapse)' },
      body: ASK_HEAD,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    text = (await answer.text()).slice(0, 1000);
  } catch {
    throw new Refusal(502, BUSY);
  }
  if ([401, 403, 404].includes(answer.status)) {
    throw new Refusal(404, `There is no public repository at github.com/${owner}/${name}. For a private one, export it on your computer and open the file here.`);
  }
  if (!answer.ok) throw new Refusal(502, BUSY);
  const found = /^[0-9a-f]{4}([0-9a-f]{40}(?:[0-9a-f]{24})?) HEAD\b/.exec(text);
  if (!found) throw new Refusal(422, 'This repository has no commits yet.');
  return found[1];
}

/** Parses `git log -z --raw --numstat`. Every field ends in a NUL, which nothing in it can contain. */
export class LogParser {
  commits = [];
  #head;
  #kind;
  #expect = 0;

  field(text) {
    if (this.#head) {
      this.#head.push(text);
      if (this.#head.length < 5) return;
      const [id, by, time, zone, msg] = this.#head;
      const offset = Number(zone) || 0;
      this.commits.push({ id, by, time: Number(time) || 0, zone: Math.trunc(offset / 100) * 60 + (offset % 100), msg, changes: [] });
      this.#head = undefined;
      this.#expect = 0;
      return;
    }
    const changes = this.commits.at(-1)?.changes;
    if (this.#kind) {
      changes.push({ path: text, kind: this.#kind });
      this.#kind = undefined;
      return;
    }
    const start = text.replace(/^\n+/, '');
    if (start === '') return;
    if (start[0] === '\x01') {
      this.#head = [start.slice(1)];
      return;
    }
    if (!changes) throw new Error('unexpected output from git');
    if (start[0] === ':') {
      const letter = start.at(-1);
      this.#kind = letter === 'A' || letter === 'D' ? letter : 'M';
      return;
    }
    const row = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(start);
    if (!row) throw new Error('unexpected output from git');
    while (this.#expect < changes.length && changes[this.#expect].path !== row[3]) this.#expect++;
    const change = changes[this.#expect++];
    if (!change) throw new Error('unexpected output from git');
    if (row[1] !== '-') {
      change.added = Number(row[1]);
      change.removed = Number(row[2]);
    }
  }
}

/** Fills in the changes where a file turned from text to binary or back. See loader.blood. */
export async function mendBinaryFlips(commits, countLines) {
  const files = new Map();
  for (const commit of commits) {
    for (const c of commit.changes) {
      let known = c.kind === 'A' ? undefined : files.get(c.path);
      known ??= { lines: 0, unsure: undefined };
      if (c.added === undefined) {
        if (c.kind === 'D') {
          files.delete(c.path);
          continue;
        }
        if (known.lines > 0) Object.assign(c, { added: 0, removed: known.lines });
        files.set(c.path, { lines: 0, unsure: c });
        continue;
      }
      if (known.unsure) {
        const before = c.kind === 'D' ? c.removed : Math.max((await countLines(commit.id, c.path)) + c.removed - c.added, 0);
        if (before > 0) Object.assign(known.unsure, { added: before, removed: known.unsure.removed ?? 0 });
        known = { lines: before, unsure: undefined };
      }
      files.set(c.path, { lines: Math.max(known.lines + c.added - c.removed, 0), unsure: undefined });
    }
  }
}

const clamp = (n, low, high) => Math.min(Math.max(n, low), high);

/** The lines of an exported history. The format is described in commitlapse/export.blood. */
export function* encode(project, counted, commits) {
  yield `${JSON.stringify({ gittime: 1, project, head: commits.at(-1).id, counted, partial: false, commits: commits.length })}\n`;
  const people = new Map();
  const files = new Map();
  for (const f of commits) {
    const by = people.get(f.by) ?? f.by;
    if (by === f.by) people.set(f.by, people.size);
    const c = [];
    for (const change of f.changes) {
      let file = files.get(change.path);
      const alive = file?.alive ?? false;
      if (!alive && change.kind === 'D') continue;
      const ref = file ? file.id : change.path;
      if (!file) files.set(change.path, (file = { id: files.size, alive: false, lines: 0 }));
      let { added, removed } = change;
      const kind = !alive ? 'A' : change.kind === 'D' ? 'D' : 'M';
      if (kind === 'A') removed = added === undefined ? undefined : 0;
      else if (kind === 'D') [added, removed] = file.lines > 0 || added !== undefined ? [0, file.lines] : [];
      else if (added !== undefined) removed = Math.min(removed, file.lines);
      c.push(added === undefined ? [ref, kind] : [ref, kind, added, removed]);
      file.alive = kind !== 'D';
      file.lines = kind === 'D' ? 0 : (kind === 'A' ? 0 : file.lines) + (added ?? 0) - (removed ?? 0);
    }
    const t = clamp(f.time, -62_135_596_800, 253_402_214_400);
    yield `${JSON.stringify({ id: f.id.slice(0, 7), by, t, z: clamp(f.zone, -1440, 1440), msg: f.msg, c })}\n`;
  }
}

async function sizeOf(folder) {
  let total = 0;
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (entry.isFile()) total += (await stat(join(entry.parentPath, entry.name)).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

/** Runs git and answers its exit code. `onData` gets its output. */
function run(git, args, signal, onData = () => {}) {
  return new Promise((resolve, reject) => {
    const env = {
      PATH: '/usr/bin:/bin', HOME: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'https', ...git.env,
    };
    const child = spawn(git.path, args, { env, signal, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.on('data', (chunk) => {
      try {
        onData(chunk);
      } catch (error) {
        child.kill('SIGKILL');
        reject(error);
      }
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
}

/** Clones, reads and tidies up. `signal` stops it early. */
export async function readRepository({ git, repo, lines, signal, limits = LIMITS }) {
  const folder = await mkdtemp(join(tmpdir(), 'commitlapse-'));
  const stop = new AbortController();
  const refuse = (status, message) => stop.abort(new Refusal(status, message));
  const timer = setTimeout(() => refuse(504, `This took too long, so it was stopped. ${LOCALLY}`), limits.milliseconds);
  const most = lines ? limits.lines : limits.fast;
  const watch = setInterval(async () => {
    if ((await sizeOf(folder)) > most) {
      refuse(413, `This repository is larger than ${Math.round(most / MB)} MB${lines ? ', the limit for line counts. Try it without them.' : `. ${LOCALLY}`}`);
    }
  }, 250);
  const all = AbortSignal.any([stop.signal, ...(signal ? [signal] : [])]);
  const at = join(folder, 'repo.git');
  try {
    const cloned = await run(git, [
      '-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null', '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=30',
      'clone', '--bare', '--single-branch', '--no-tags', '--template=', '--quiet', ...(lines ? [] : ['--filter=blob:none']),
      '--', `https://github.com/${repo.owner}/${repo.name}.git`, at,
    ], all);
    if (cloned !== 0) throw new Refusal(502, 'GitHub stopped sending this repository. Try again in a moment.');
    const log = new LogParser();
    const text = new StringDecoder('utf8');
    let rest = '';
    const read = await run(git, [
      '--no-pager', '--no-replace-objects', '-C', at, 'log', '--first-parent', '-m', '--reverse', '-z', '--no-renames', '--no-color', '--no-ext-diff',
      '--no-textconv', '--no-show-signature', '--no-notes', '--abbrev=4', '--date=format:%z', '--format=%x01%H%x00%an%x00%ct%x00%cd%x00%s', '--raw',
      ...(lines ? ['--numstat'] : []), '--',
    ], all, (chunk) => {
      const fields = (rest + text.write(chunk)).split('\0');
      rest = fields.pop();
      for (const field of fields) log.field(field);
    });
    if (read !== 0 || log.commits.length === 0) throw new Refusal(422, `This repository's history could not be read. ${LOCALLY}`);
    if (lines) {
      await mendBinaryFlips(log.commits, async (id, path) => {
        let n = 0;
        let last = 10;
        await run(git, ['--no-replace-objects', '-C', at, 'cat-file', 'blob', `${id}:${path}`], all, (chunk) => {
          for (const byte of chunk) if (byte === 10) n++;
          last = chunk.at(-1) ?? last;
        });
        return last === 10 ? n : n + 1;
      });
    }
    return log.commits;
  } catch (error) {
    throw stop.signal.aborted ? stop.signal.reason : error;
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
