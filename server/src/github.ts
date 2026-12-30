/** Public GitHub repositories: reading links, and finding the latest commit. */

export interface Repo {
  owner: string;
  name: string;
}

/** Why something can't be done, in words for the person who asked. */
export class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Accepts `https://github.com/owner/name`, with or without the scheme, `.git` or a page inside the
 * repository. Only the two names are kept, and every URL is built again from them.
 */
export function parseRepo(input: string): Repo {
  const bad = new Refusal(400, 'Paste a link like https://github.com/owner/name.');
  if (input.length > 500) throw bad;
  const text = input.trim();
  let url: URL;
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

const line = (text: string) => (text.length + 4).toString(16).padStart(4, '0') + text;

/** Git's own protocol, asking only for HEAD. It needs no token and has no hourly quota. */
const ASK_HEAD = `${line('command=ls-refs\n')}0001${line('ref-prefix HEAD\n')}0000`;

/** The latest commit on the default branch. Sends no credentials, so private repositories look missing. */
export async function latestCommit({ owner, name }: Repo, ask: typeof fetch = fetch): Promise<string> {
  let answer: Response;
  try {
    answer = await ask(`https://github.com/${owner}/${name}.git/git-upload-pack`, {
      method: 'POST',
      headers: { 'Git-Protocol': 'version=2', 'Content-Type': 'application/x-git-upload-pack-request', 'User-Agent': 'git/2.47 (commitlapse)' },
      body: ASK_HEAD,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Refusal(502, 'GitHub did not answer. Try again in a moment.');
  }
  if (answer.status === 401 || answer.status === 403 || answer.status === 404) {
    throw new Refusal(404, `There is no public repository at github.com/${owner}/${name}. For a private one, export it on your computer and open the file here.`);
  }
  if (!answer.ok) throw new Refusal(502, 'GitHub did not answer. Try again in a moment.');
  const found = /^[0-9a-f]{4}([0-9a-f]{40}(?:[0-9a-f]{24})?) HEAD\b/.exec((await answer.text()).slice(0, 1000));
  if (!found) throw new Refusal(422, 'This repository has no commits yet.');
  return found[1]!;
}
