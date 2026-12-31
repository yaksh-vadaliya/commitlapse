import { Refusal } from './read.mjs';

export function sendJson(response, status, body, cache = 'no-store') {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(body));
}

export function answerError(response, error) {
  if (!(error instanceof Refusal)) console.error(error);
  if (response.headersSent) return response.destroy();
  if (error instanceof Refusal) sendJson(response, error.status, { error: error.message });
  else sendJson(response, 500, { error: 'Something went wrong on our side. Try again in a moment.' });
}

const MOST_A_MINUTE = 20;
let minute = 0;
let asked = new Map();

/** A brake for one busy visitor. It counts for each running copy of the function, not for all. */
export function visitorMayAsk(request) {
  if (request.method !== 'GET') throw new Refusal(405, 'That request makes no sense.');
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) {
    minute = now;
    asked = new Map();
  }
  const visitor = String(request.headers['x-real-ip'] ?? request.socket?.remoteAddress ?? '');
  const count = (asked.get(visitor) ?? 0) + 1;
  asked.set(visitor, count);
  if (count > MOST_A_MINUTE) throw new Refusal(429, 'That was a lot of requests. Wait a minute and try again.');
}
