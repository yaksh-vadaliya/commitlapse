import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Refusal, latestCommit, parseRepo } from '../src/github.ts';
import { Listener, dockerArguments } from '../src/job.ts';
import { startProxy } from '../src/proxy.ts';

test('reads links to repositories', () => {
  const react = { owner: 'facebook', name: 'react' };
  for (const link of [
    'https://github.com/facebook/react', ' https://github.com/facebook/react/ ', 'github.com/facebook/react', 'www.github.com/facebook/react',
    'https://github.com/facebook/react.git', 'https://github.com/facebook/react/tree/main/packages?tab=x#y', 'HTTPS://GitHub.com/facebook/react',
  ]) assert.deepEqual(parseRepo(link), react, link);
  assert.deepEqual(parseRepo('https://github.com/a/.github'), { owner: 'a', name: '.github' });
});

test('refuses every other link', () => {
  for (const link of [
    '', 'react', 'https://github.com', 'https://github.com/facebook', 'https://gitlab.com/a/b', 'http://github.com/a/b', 'ssh://git@github.com/a/b',
    'git@github.com:a/b', 'file:///etc/passwd', 'ext::sh -c id', 'https://github.com.evil.com/a/b', 'https://evil.com/github.com/a/b',
    'https://user:pw@github.com/a/b', 'https://github.com@evil.com/a/b', 'https://github.com:8443/a/b', 'https://github.com/--upload-pack=x/b',
    'https://github.com/a/..', 'https://github.com/a/%2e%2e%2fb', 'https://github.com/a/b;id', 'https://github.com/a/$(id)', 'https://github.com/a/b%0ac',
    'https://api.github.com/a/b', 'https://127.0.0.1/a/b', `https://github.com/a/${'b'.repeat(600)}`,
  ]) assert.throws(() => parseRepo(link), Refusal, link);
});

test('finds the latest commit without credentials', async () => {
  const oid = 'a'.repeat(40);
  let asked: [string, RequestInit] | undefined;
  const answer = (body: string, status = 200) => (async (url: string, init: RequestInit) => ((asked = [url, init]), new Response(body, { status }))) as unknown as typeof fetch;
  const repo = { owner: 'a', name: 'b' };
  assert.equal(await latestCommit(repo, answer(`0050${oid} HEAD symref-target:refs/heads/main\n0000`)), oid);
  assert.equal(asked![0], 'https://github.com/a/b.git/git-upload-pack');
  assert.equal(new Headers(asked![1].headers).has('authorization'), false);
  await assert.rejects(latestCommit(repo, answer('Repository not found.', 401)), /no public repository/);
  await assert.rejects(latestCommit(repo, answer('0000')), /no commits/);
  await assert.rejects(latestCommit(repo, answer('', 500)), /did not answer/);
  await assert.rejects(latestCommit(repo, (async () => { throw new Error('offline'); }) as unknown as typeof fetch), /did not answer/);
});

test('follows what a job says, in any size of piece', () => {
  const words = `@stage download\nCloning into bare repository\nremote: Counting objects: 5% (1/20)\nReceiving objects:  41% (9/20)\n@head ${'b'.repeat(40)}\n@stage read\n@done\n`;
  for (const size of [1, 7, 1000]) {
    const l = new Listener();
    const progress = new Set<number | null>();
    for (let i = 0; i < words.length; i += size) {
      l.hear(words.slice(i, i + size));
      progress.add(l.report.progress);
    }
    assert.equal(l.head, 'b'.repeat(40));
    assert.deepEqual(l.report, { stage: 'read', progress: null });
    assert.equal(l.finished, true);
    if (size < 1000) assert.ok(progress.has(41));
  }
});

test('hears a failure in the middle of git\'s progress', () => {
  const l = new Listener();
  l.hear('Receiving objects:  16% (3/2');
  l.hear('\n@fail too-big\n');
  assert.equal(l.failure, 'too-big');
});

test('job containers keep every restriction', () => {
  const args = dockerArguments({ id: '1', owner: 'o', name: 'n', detail: 'lines' } as never);
  for (const flag of ['--user=10001:10001', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--network=gittime-jobs', '--pids-limit=128', '--memory=1500m', '--pull=never']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(!args.some((a) => a.includes('docker.sock') || a.includes('privileged=') || /SECRET|S3|DATABASE/.test(a)));
  assert.deepEqual(args.slice(-5), ['gittime-job', 'o', 'n', 'lines', '500']);
});

/** Sends raw text to a port and collects everything until it closes. */
async function talk(port: number, text: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  let heard = '';
  socket.on('data', (d) => (heard += d));
  socket.on('error', () => {});
  socket.write(text);
  await once(socket, 'close');
  return heard;
}

test('the proxy reaches github.com only, and stops at its limit', async () => {
  const flood = createServer((s) => {
    s.on('error', () => {});
    const more = () => { while (!s.destroyed && s.write('x'.repeat(1000))); };
    s.on('drain', more);
    more();
  }).listen(0);
  await once(flood, 'listening');
  const proxy = startProxy(0, 50_000, { host: '127.0.0.1', port: (flood.address() as AddressInfo).port });
  await once(proxy, 'listening');
  const { port } = proxy.address() as AddressInfo;
  for (const to of ['example.com:443', 'github.com:22', 'github.com.evil.com:443', '169.254.169.254:80', 'database:5432']) {
    assert.match(await talk(port, `CONNECT ${to} HTTP/1.1\r\nHost: x\r\n\r\n`), /^HTTP\/1.1 403/, to);
  }
  assert.match(await talk(port, 'GET http://github.com/ HTTP/1.1\r\nHost: github.com\r\nConnection: close\r\n\r\n'), /^HTTP\/1.1 403/);
  const got = await talk(port, 'CONNECT github.com:443 HTTP/1.1\r\nHost: x\r\n\r\n');
  assert.match(got, /^HTTP\/1.1 200/);
  assert.ok(got.length < 200_000, `carried ${got.length}`);
  proxy.close();
  flood.close();
});
