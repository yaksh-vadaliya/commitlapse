/**
 * The only way out of a job container. It opens tunnels to github.com:443 and nowhere else, and
 * closes one that carries more than its port allows. TLS stays between git and GitHub.
 */
import { createServer } from 'node:http';
import { connect } from 'node:net';
import * as config from './config.ts';

const ALLOWED = 'github.com:443';
const MOST_TUNNELS = 32;

export function startProxy(port: number, maxBytes: number, target = { host: 'github.com', port: 443 }) {
  let open = 0;
  const server = createServer((_, answer) => {
    answer.writeHead(403).end();
  });
  server.on('connect', (request, client, head) => {
    client.on('error', () => client.destroy());
    if (request.url?.toLowerCase() !== ALLOWED || open >= MOST_TUNNELS) {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    open++;
    const remote = connect(target);
    let carried = 0;
    const close = () => {
      client.destroy();
      remote.destroy();
    };
    remote.once('close', () => {
      open--;
      client.destroy();
    });
    client.once('close', close);
    remote.on('error', close);
    remote.setTimeout(120_000, close);
    remote.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) remote.write(head);
      remote.on('data', (chunk) => {
        carried += chunk.length;
        if (carried > maxBytes) close();
      });
      remote.pipe(client);
      client.pipe(remote);
    });
  });
  return server.listen(port);
}

if (import.meta.main) {
  for (const detail of ['fast', 'lines'] as const) {
    // The job checks its own limit five times a second and can say what went wrong. This is the
    // backstop, far enough above it to let the job speak first, even on a very fast line.
    startProxy(config.proxyPorts[detail], (config.maxDownload[detail] + 200) * 1_048_576);
  }
  console.log('proxy ready');
}
