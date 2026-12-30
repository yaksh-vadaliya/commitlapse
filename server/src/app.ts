/** The website and its API. It has no access to Docker. */
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { PgBoss } from 'pg-boss';
import * as config from './config.ts';
import * as db from './db.ts';
import { Refusal, latestCommit, parseRepo } from './github.ts';
import * as storage from './storage.ts';

const ID = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] } as const;

async function publicView(r: db.Replay) {
  return {
    id: r.id,
    name: `${r.owner}/${r.name}`,
    head: r.head,
    detail: r.detail,
    status: r.status,
    stage: r.stage,
    progress: r.progress,
    error: r.error,
    ahead: r.status === 'queued' ? await db.ahead(r.id) : 0,
  };
}

export async function buildApp(boss: PgBoss, options: { site?: string; trustProxy?: boolean; lookUp?: typeof latestCommit } = {}): Promise<FastifyInstance> {
  const lookUp = options.lookUp ?? latestCommit;
  const app = Fastify({ bodyLimit: 4096, trustProxy: options.trustProxy ?? false, logger: { level: 'warn' } });
  await app.register(fastifyRateLimit, { global: false });

  app.addHook('onSend', async (_, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
  });
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error instanceof Refusal ? error.status : (error.statusCode ?? 500);
    if (status >= 500 && !(error instanceof Refusal)) request.log.error(error);
    const message = error instanceof Refusal ? error.message
      : status === 429 ? 'That was a lot of requests. Wait a minute and try again.'
      : status < 500 ? 'That request makes no sense.' : 'Something went wrong on our side. Try again in a moment.';
    void reply.status(status).send({ error: message });
  });

  app.get('/api/health', async () => {
    await db.pool.query('select 1');
    return { ok: true };
  });

  app.post<{ Body: { url: string; lines?: boolean } }>('/api/replays', {
    config: { rateLimit: { max: config.asksPerMinute, timeWindow: 60_000 } },
    schema: { body: { type: 'object', additionalProperties: false, required: ['url'], properties: { url: { type: 'string', maxLength: 500 }, lines: { type: 'boolean' } } } },
  }, async (request, reply) => {
    const repo = parseRepo(request.body.url);
    const detail: config.Detail = request.body.lines ? 'lines' : 'fast';
    const head = await lookUp(repo);
    const visitor = db.visitorId(request.ip);
    // Whoever asks second gets the first one's result, finished or not.
    const saved = await db.findVersion(repo, head, detail);
    if (saved) return publicView(saved);
    if ((await db.waiting()) >= config.maxWaiting) throw new Refusal(503, 'Too many people are waiting right now. Try again in a few minutes.');
    const added = await db.add(boss, repo, head, detail, visitor);
    if (added) return reply.status(202).send(await publicView(added));
    // Someone else added the same version in the last instant, or this visitor has a job already.
    const twin = await db.findVersion(repo, head, detail);
    if (twin) return publicView(twin);
    const busy = await db.activeFor(visitor);
    throw new Refusal(409, busy ? `${busy.owner}/${busy.name} is still being prepared for you. Only one at a time, please.` : 'Try again in a moment.');
  });

  app.get<{ Params: { id: string } }>('/api/replays/:id', { schema: { params: ID } }, async (request) => {
    const replay = await db.find(request.params.id);
    if (!replay) throw new Refusal(404, 'There is no such replay.');
    return publicView(replay);
  });

  app.get<{ Params: { id: string } }>('/api/replays/:id/file', { schema: { params: ID } }, async (request, reply) => {
    const replay = await db.find(request.params.id);
    if (replay?.status !== 'done') throw new Refusal(404, 'There is no such replay.');
    const body = await storage.open(replay.id);
    if (!body) await db.lose(replay.id);
    if (!body) throw new Refusal(404, 'This replay is no longer saved. Ask for it again.');
    await db.seen(replay.id);
    // It never changes, since a new commit gets a new replay.
    return reply.header('Cache-Control', 'public, max-age=86400, immutable').header('Content-Length', replay.size ?? undefined).type('application/gzip').send(body);
  });

  if (options.site) await app.register(fastifyStatic, { root: options.site });
  return app;
}
