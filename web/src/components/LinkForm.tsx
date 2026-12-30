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

/** Plays a public repository from its link. Hidden when the site runs without the server. */
export default function LinkForm({ onReady }: { onReady: (name: string, address: string) => void }) {
  const [available, setAvailable] = useState(false);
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
      onReady(replay.name, `/api/replays/${replay.id}/file`);
    } catch (error) {
      if (mine === ticket.current) setNote({ text: said(error), bad: true });
    } finally {
      if (mine === ticket.current) setWaiting(false);
    }
  }, [onReady]);

  useEffect(() => {
    let stale = false;
    fetch('/api/health').then(async (answer) => {
      if (stale || !answer.ok || !((await answer.json()) as { ok?: boolean }).ok) return;
      setAvailable(true);
      const id = new URLSearchParams(location.search).get('replay');
      if (id && /^[0-9a-f-]{36}$/.test(id)) void follow(() => call(`/api/replays/${id}`));
    }).catch(() => {});
    return () => {
      stale = true;
    };
  }, [follow]);

  if (!available) return null;
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    if (!waiting) void follow(() => call('/api/replays', { url, lines }));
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
