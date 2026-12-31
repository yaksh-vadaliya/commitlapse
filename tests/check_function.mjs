/**
 * Checks that the website's function reads a repository exactly as the commitlapse program does.
 *   node tests/check_function.mjs path/to/commitlapse OWNER/NAME...
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../web/vercel/replay.mjs';
import { encode, parseRepo, readRepository } from '../web/vercel/read.mjs';

const [program, ...names] = process.argv.slice(2);
const parse = (text) => text.trimEnd().split('\n').map((l) => JSON.parse(l));
for (const full of names) {
  const repo = parseRepo(`https://github.com/${full}`);
  const folder = mkdtempSync(join(tmpdir(), 'check-'));
  try {
    execFileSync('git', ['clone', '-q', '--bare', '--single-branch', '--no-tags', `https://github.com/${full}`, join(folder, 'r.git')]);
    for (const lines of [true, false]) {
      const start = performance.now();
      const ours = parse([...encode(full, lines, await readRepository({ git, repo, lines }))].join(''));
      const took = ((performance.now() - start) / 1000).toFixed(1);
      const args = ['export', join(folder, 'r.git'), '--reader', 'git', '--name', full, '-o', '-', ...(lines ? [] : ['--fast'])];
      const theirs = parse(execFileSync(program, args, { maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'ignore'] }).toString());
      assert.deepEqual(ours, theirs);
      console.log(`${full} ${lines ? 'lines' : 'fast'}: ${ours.length - 1} commits, identical, ${took} s`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
