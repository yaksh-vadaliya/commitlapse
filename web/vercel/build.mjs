/**
 * Packs the built website and its two functions for Vercel (Build Output API, version 3).
 *   node vercel/build.mjs [output folder]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const out = resolve(process.argv[2] ?? join(here, '../.vercel/output'));

// Functions come without git. This is the portable build that GitHub Desktop ships.
const GIT = 'https://github.com/desktop/dugite-native/releases/download/v2.56.1-1/dugite-native-v2.56.1-43cd244-ubuntu-x64.tar.gz';
const SHA256 = 'ec5d29407d0cf0a0cbd00bbd89b79a91a8213c03581893fcc5e3709387c9ca19';

const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, '../dist'), join(out, 'static'), { recursive: true });
mkdirSync(join(out, 'static/api'));
// Tells the page that links work here, and that it should ask the functions directly.
json(join(out, 'static/api/health'), { ok: true, direct: true });

const guard = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
json(join(out, 'config.json'), {
  version: 3,
  routes: [
    { src: '/(.*)', headers: guard, continue: true },
    { src: '/demos/(.*)', headers: { 'Cache-Control': 'public, max-age=3600' }, continue: true },
    { src: '/_astro/(.*)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api/health', headers: { 'Content-Type': 'application/json' }, continue: true },
    { src: '/play', status: 308, headers: { Location: '/play/' } },
    { handle: 'filesystem' },
  ],
});

for (const name of ['latest', 'replay']) {
  const folder = join(out, `functions/api/${name}.func`);
  mkdirSync(folder, { recursive: true });
  for (const file of [`${name}.mjs`, 'read.mjs', 'shared.mjs']) copyFileSync(join(here, file), join(folder, file));
  json(join(folder, '.vc-config.json'), {
    runtime: 'nodejs24.x', handler: `${name}.mjs`, launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true,
    architecture: 'x86_64', maxDuration: name === 'replay' ? 300 : 20, ...(name === 'replay' ? { memory: 2048 } : {}),
  });
}

const answer = await fetch(GIT);
if (!answer.ok) throw new Error(`git download: ${answer.status}`);
const archive = Buffer.from(await answer.arrayBuffer());
if (createHash('sha256').update(archive).digest('hex') !== SHA256) throw new Error('git download: wrong checksum');
const work = mkdtempSync(join(tmpdir(), 'git-'));
writeFileSync(join(work, 'git.tgz'), archive);
execFileSync('tar', ['xzf', 'git.tgz', './libexec/git-core/git', './libexec/git-core/git-remote-http', './ssl/cacert.pem'], { cwd: work });
const core = join(out, 'functions/api/replay.func/git/git-core');
mkdirSync(core, { recursive: true });
copyFileSync(join(work, 'libexec/git-core/git'), join(core, 'git'));
copyFileSync(join(work, 'libexec/git-core/git-remote-http'), join(core, 'git-remote-https'));
copyFileSync(join(work, 'ssl/cacert.pem'), join(core, '../cacert.pem'));
for (const file of ['git', 'git-remote-https']) chmodSync(join(core, file), 0o755);
rmSync(work, { recursive: true });
console.log(`Packed for Vercel in ${out}`);
