import { download, watch } from '../lib/download';
import Meter from './Meter';
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from 'react';

interface Replay {
  id: string;
  name: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  stage: string;
  progress: number | null;
  error: string | null;
  ahead: number;
}

const STAGES: Record<string, string> = { download: 'Downloading the history from GitHub', read: 'Reading the commits', save: 'Saving the replay' };
const LOST = 'The connection was lost. Try again in a moment.';

/** What to tell someone who is waiting. */
export function describe(r: Pick<Replay, 'name' | 'status' | 'stage' | 'progress' | 'ahead'>): string {
  if (r.status === 'queued') return r.ahead > 0 ? `${r.name}: waiting, ${r.ahead} ahead of you.` : `${r.name}: starting`;
  return `${r.name}: ${STAGES[r.stage] ?? 'Starting'}`;
}

async function call(path: string, body?: object): Promise<Replay> {
  const answer = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const reply = (await answer.json()) as Replay & { error: string };
  if (!answer.ok) throw new Error(reply.error || LOST);
  return reply;
}

const said = (error: unknown) => (error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError) ? error.message : LOST);

type Open = () => Promise<ReadableStream<Uint8Array>>;

/**
 * Plays a public repository from its link. Two kinds of site can do that: the Docker server, which
 * keeps a queue, and Vercel, whose functions answer directly. Elsewhere the form stays hidden.
 */
export default function LinkForm({ onReady }: { onReady: (name: string, open: Open) => void }) {
  const [available, setAvailable] = useState<'queue' | 'direct'>();
  const [url, setUrl] = useState('');
  const [lines, setLines] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean; part?: number | null }>({ text: '', bad: false });
  const ticket = useRef(0);

  /** Follows a replay until it is ready or has failed. A few lost answers in a row are forgiven. */
  const follow = useCallback(async (start: () => Promise<Replay>) => {
    const mine = ++ticket.current;
    setWaiting(true);
    let misses = 0;
    try {
      let replay = await start();
      while (mine === ticket.current && (replay.status === 'queued' || replay.status === 'running')) {
        setNote({ text: describe(replay), bad: false, part: replay.progress === null ? null : replay.progress / 100 });
        await new Promise((resume) => setTimeout(resume, 1000));
        try {
          replay = await call(`/api/replays/${replay.id}`);
          misses = 0;
        } catch (error) {
          if (++misses > 5) throw error;
        }
      }
      if (mine !== ticket.current) return;
      if (replay.status === 'failed') throw new Error(replay.error ?? LOST);
      setNote({ text: '', bad: false });
      window.history.replaceState(null, '', `?replay=${replay.id}`);
      onReady(replay.name, () => download(`/api/replays/${replay.id}/file`));
    } catch (error) {
      if (mine === ticket.current) setNote({ text: said(error), bad: true });
    } finally {
      if (mine === ticket.current) setWaiting(false);
    }
  }, [onReady]);

  /** Asks the functions. The answer arrives whole, so there is no percentage to show. */
  const ask = useCallback(async (link: string, counts: boolean) => {
    const mine = ++ticket.current;
    const started = Date.now();
    let name = '';
    const show = () => {
      const long = Date.now() - started > 15_000;
      setNote({ text: `${name ? `${name}: ` : ''}${long ? 'Still reading, this is a large project' : 'Reading the history from GitHub'}`, bad: false, part: null });
    };
    setWaiting(true);
    show();
    const timer = setInterval(() => mine === ticket.current && show(), 1000);
    try {
      const repo = (await call(`/api/latest?repo=${encodeURIComponent(link)}`)) as unknown as { owner: string; name: string; head: string };
      name = `${repo.owner}/${repo.name}`;
      const address = `/api/replay?repo=${name}&head=${repo.head}${counts ? '&lines=1' : ''}`;
      const get = async () => {
        const answer = await fetch(address);
        if (!answer.ok || !answer.body) throw new Error(((await answer.json().catch(() => ({}))) as { error?: string }).error ?? LOST);
        return answer;
      };
      let first: Response | undefined = await get();
      if (mine !== ticket.current) return;
      setNote({ text: '', bad: false });
      window.history.replaceState(null, '', `?repo=${name}${counts ? '&lines=1' : ''}`);
      onReady(name, async () => {
        const answer = first ?? (await get());
        first = undefined;
        return watch(answer.body!, 8000);
      });
    } catch (error) {
      if (mine === ticket.current) setNote({ text: said(error), bad: true });
    } finally {
      clearInterval(timer);
      if (mine === ticket.current) setWaiting(false);
    }
  }, [onReady]);

  useEffect(() => {
    let stale = false;
    fetch('/api/health').then(async (answer) => {
      const health = answer.ok ? ((await answer.json()) as { ok?: boolean; direct?: boolean }) : {};
      if (stale || !health.ok) return;
      setAvailable(health.direct ? 'direct' : 'queue');
      const query = new URLSearchParams(location.search);
      const repo = query.get('repo');
      if (repo) {
        const link = repo.includes('github.com') ? repo : `https://github.com/${repo}`;
        const counts = query.get('lines') === '1';
        setUrl(link);
        setLines(counts);
        if (health.direct) void ask(link, counts);
        else void follow(() => call('/api/replays', { url: link, lines: counts }));
        return;
      }
      const id = query.get('replay');
      if (id && /^[0-9a-f-]{36}$/.test(id)) void follow(() => call(`/api/replays/${id}`));
    }).catch(() => {});
    return () => {
      stale = true;
    };
  }, [follow, ask]);

  if (!available) return null;
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    if (waiting) return;
    if (available === 'direct') void ask(url, lines);
    else void follow(() => call('/api/replays', { url, lines }));
  };
  return (
    <form onSubmit={submit}>
      <div className={note.bad ? 'prompt wrong' : 'prompt'} key={note.bad ? note.text : 'prompt'}>
        <span aria-hidden="true">$ play</span>
        <input id="link" type="text" inputMode="url" autoComplete="off" spellCheck={false} required maxLength={500} aria-label="GitHub link" placeholder="https://github.com/owner/name" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button type="submit" disabled={waiting}>{waiting ? 'Running' : 'Run'}</button>
      </div>
      <label className="check"><input id="lines" type="checkbox" checked={lines} onChange={(e) => setLines(e.target.checked)} />Exact line counts (slower)</label>
      <p className="hint">Public repositories only. A server reads these.</p>
      <div role="status">
        {note.text && (note.part === undefined ? <p className={note.bad ? 'bad' : ''}>{note.text}</p> : <Meter label={note.text} part={note.part} />)}
      </div>
    </form>
  );
}
