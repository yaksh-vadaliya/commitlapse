/** GET /api/latest?repo=LINK answers the repository's names and latest commit. */
import { answerError, sendJson, visitorMayAsk } from './shared.mjs';
import { latestCommit, parseRepo } from './read.mjs';

export default async function latest(request, response) {
  try {
    visitorMayAsk(request);
    const repo = parseRepo(new URL(request.url, 'http://x').searchParams.get('repo'));
    sendJson(response, 200, { ...repo, head: await latestCommit(repo) }, 'public, s-maxage=30');
  } catch (error) {
    answerError(response, error);
  }
}
