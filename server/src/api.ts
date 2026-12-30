import { buildApp } from './app.ts';
import * as db from './db.ts';
import * as storage from './storage.ts';

const boss = await db.prepare();
await storage.prepareBucket();
// Behind a load balancer, set TRUST_PROXY=true so that visitors are told apart. Never set it when
// people can reach this server directly, or anyone can pretend to be someone else.
const app = await buildApp(boss, { trustProxy: process.env.TRUST_PROXY === 'true', ...(process.env.SITE_DIR ? { site: process.env.SITE_DIR } : {}) });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT || 8080) });
console.log('api ready');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    await app.close();
    await boss.stop({ graceful: true, timeout: 5000 });
    process.exit(0);
  });
}
