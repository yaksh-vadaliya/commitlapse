import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Activity from './Activity';
import Hourglass from './Hourglass';
import LinkForm from './LinkForm';
import Meter from './Meter';
import Pick from './Pick';
import Typed from './Typed';
import { Stalled, download } from '../lib/download';
import { DELETED, FormatError, readHistory, type History } from '../lib/format';
import { canRecord, record, type Recording } from '../lib/record';
import { Stage } from '../lib/stage';
import { Cursor, UNITS, dateText, paceOf, pickUnit, stepsBy, type Unit, type View } from '../lib/timeline';

export interface Demo {
  name: string;
  file: string;
  about: string;
}

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
const NORMAL = 2;

/** The strip of keys under the replay. Each can be pressed or clicked. */
const KEYS: { caps: [string, string][]; does: string }[] = [
  { caps: [['Space', ' ']], does: 'play' },
  { caps: [['←', 'ArrowLeft'], ['→', 'ArrowRight']], does: 'step' },
  { caps: [['-', '-'], ['+', '+']], does: 'speed' },
  { caps: [['Home', 'Home'], ['End', 'End']], does: 'ends' },
  { caps: [['H', 'h']], does: 'hotspots' },
  { caps: [['F', 'f']], does: 'folders' },
];

const TITLES: Record<View, string> = {
  largest: 'Largest files, by lines',
  hotspots: 'Hotspots: files changed by the most commits',
  folders: 'Folders, by number of files',
};

const count = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`;

type Status = { kind: 'idle' } | { kind: 'loading'; name: string; part: number } | { kind: 'failed'; message: string };

export default function Player({ demos }: { demos: Demo[] }) {
  const [history, setHistory] = useState<History>();
  const [source, setSource] = useState<string>();
  const [local, setLocal] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [dragging, setDragging] = useState(false);
  const [unit, setUnit] = useState<Unit>('commit');
  const [view, setView] = useState<View>('largest');
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [gear, setGear] = useState(NORMAL);
  const [narrow, setNarrow] = useState(false);
  const [room, setRoom] = useState(MOST_AT_FIRST);
  const [pressed, setPressed] = useState('');
  const [turns, setTurns] = useState(0);

  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage>(undefined);
  const wake = useRef<() => void>(() => {});
  const ticket = useRef(0);
  const recording = useRef<Recording>(undefined);
  const [recordingNow, setRecordingNow] = useState(false);
  const [recordable, setRecordable] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);

  const steps = useMemo(() => (history ? stepsBy(history.frames, unit) : []), [history, unit]);
  const cursor = useMemo(() => (history ? new Cursor(history) : undefined), [history]);
  const last = Math.max(steps.length - 1, 0);

  const stopRecording = useCallback((keep: boolean) => {
    if (keep) recording.current?.finish();
    else recording.current?.discard();
    recording.current = undefined;
    setRecordingNow(false);
  }, []);

  const load = useCallback(async (name: string, isLocal: boolean, open: () => Promise<ReadableStream<Uint8Array>>, autoplay: boolean) => {
    // Only the newest request may finish.
    const mine = ++ticket.current;
    stopRecording(false);
    setPlaying(false);
    setStatus({ kind: 'loading', name, part: 0 });
    try {
      const attempt = async () => readHistory(await open(), (part) => {
        if (mine === ticket.current) setStatus({ kind: 'loading', name, part });
      });
      // A connection can die without a word, so a silent one gets a second and a third chance.
      const again = (error: unknown) => {
        if (!(error instanceof Stalled) || mine !== ticket.current) throw error;
        return attempt();
      };
      const next = await attempt().catch(again).catch(again);
      if (mine !== ticket.current) return;
      stage.current?.clear();
      setHistory(next);
      setSource(name);
      setLocal(isLocal);
      setUnit(pickUnit(next.frames));
      setView(next.counted ? 'largest' : 'hotspots');
      setStep(0);
      setStatus({ kind: 'idle' });
      setPlaying(autoplay && !matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (error) {
      if (mine !== ticket.current) return;
      setStatus({ kind: 'failed', message: error instanceof FormatError ? `${name}: ${error.message}` : `${name} could not be loaded. Check your connection and try again.` });
    }
  }, [stopRecording]);

  const openFile = useCallback((file: File) => load(file.name, true, async () => file.stream(), true), [load]);
  const openDemo = useCallback(
    (demo: Demo, autoplay: boolean) =>
      load(demo.name, false, () => download(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/demos/${demo.file}`), autoplay),
    [load],
  );

  const openReplay = useCallback(
    (name: string, open: () => Promise<ReadableStream<Uint8Array>>) => load(name, false, open, true),
    [load],
  );

  // The stage, its size, and its drawing loop, which rests when nothing moves.
  const live = useRef({ playing });
  live.current = { playing };
  useLayoutEffect(() => {
    const element = canvas.current!;
    const made = (stage.current = new Stage(element));
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    let request = 0;
    let before = 0;
    const frame = (now: number) => {
      request = 0;
      const seconds = before ? Math.min((now - before) / 1000, 0.1) : 1 / 60;
      made.calm = still.matches;
      const more = made.draw(seconds, live.current.playing, still.matches);
      before = now;
      if (more || live.current.playing) request = requestAnimationFrame(frame);
      else before = 0;
    };
    wake.current = () => {
      if (!request) request = requestAnimationFrame(frame);
    };
    const observer = new ResizeObserver(() => {
      made.resize(element.clientWidth, element.clientHeight, devicePixelRatio || 1);
      setRoom(made.room);
      setNarrow(element.clientWidth < 560);
      wake.current();
    });
    observer.observe(element);
    // Draw again when the pixel typeface has arrived.
    void document.fonts.load('16px "Departure Mono"').then(() => wake.current());
    return () => {
      observer.disconnect();
      cancelAnimationFrame(request);
    };
  }, []);

  // Show the current step.
  const at = steps[Math.min(step, last)] ?? 0;
  const first = step > 0 ? (steps[Math.min(step, last) - 1] ?? -1) + 1 : 0;
  const summary = useMemo(() => {
    if (!history || !cursor) return undefined;
    cursor.seek(at);
    const frame = history.frames[at]!;
    const totals = cursor.totals(first);
    const size = cursor.size();
    const several = at - first + 1;
    return {
      scene: {
        project: history.project,
        date: dateText(frame),
        position: `commit ${(at + 1).toLocaleString('en')} of ${history.frames.length.toLocaleString('en')}`,
        id: frame.id,
        message: frame.message,
        author: `by ${history.people[frame.by]!}${several > 1 ? `, last of ${count(several, 'commit')} this ${unit}` : ''}`,
        totals,
        title: TITLES[view],
        short: { largest: 'By lines', hotspots: 'By commits', folders: 'By files' }[view],
        size: history.counted && !narrow ? `${count(size.files, 'file')}, ${count(size.lines, 'line')}` : count(size.files, 'file'),
      },
      marks: cursor.marks(first),
      rows: cursor.top(view, room, first),
    };
  }, [history, cursor, at, first, view, room, unit, narrow]);

  useEffect(() => {
    if (!summary) return;
    stage.current?.show({ ...summary.scene, rows: summary.rows, gone: (key) => view !== 'folders' && summary.marks.get(key) === DELETED });
    wake.current();
  }, [summary, view]);

  // Playback.
  useEffect(() => {
    if (!playing || steps.length === 0) return;
    wake.current();
    const pace = paceOf(steps.length) * SPEEDS[gear]!;
    let owed = 0;
    let before = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      // A hidden tab must not skip the rest of the history.
      owed += (Math.min(now - before, 500) / 1000) * pace;
      before = now;
      const whole = Math.floor(owed);
      if (whole === 0) return;
      owed -= whole;
      setStep((s) => Math.min(s + whole, steps.length - 1));
    }, 1000 / 60);
    return () => clearInterval(timer);
  }, [playing, steps, gear]);
  useEffect(() => {
    if (playing && steps.length > 0 && step >= last) setPlaying(false);
  }, [playing, step, last, steps]);

  // The server can't know what this browser supports, so the button appears afterwards.
  useEffect(() => setRecordable(canRecord()), []);
  const saveVideo = () => {
    if (recordingNow) return stopRecording(true);
    setStep(0);
    try {
      recording.current = record(canvas.current!, history!.project, () => {
        stopRecording(false);
        setStatus({ kind: 'failed', message: 'This browser could not record the video.' });
      });
    } catch {
      setStatus({ kind: 'failed', message: 'This browser could not record the video.' });
      return;
    }
    setRecordingNow(true);
    setPlaying(true);
  };
  useEffect(() => {
    // Hold the last frame for a moment before ending the video.
    if (!recordingNow || playing || step < last) return;
    const timer = setTimeout(() => stopRecording(true), 1500);
    return () => clearTimeout(timer);
  }, [recordingNow, playing, step, last, stopRecording]);

  const go = useCallback((to: number) => {
    setPlaying(false);
    setStep(Math.min(Math.max(to, 0), last));
  }, [last]);
  const toggle = useCallback(() => {
    if (!playing && step >= last) {
      setStep(0);
      setTurns((n) => n + 1);
    }
    setPlaying(!playing && last > 0);
  }, [playing, step, last]);
  const shift = (by: number) => setGear((g) => Math.min(Math.max(g + by, 0), SPEEDS.length - 1));
  const changeView = useCallback((next: View) => {
    stage.current?.clear();
    setView(next);
  }, []);
  const changeUnit = (next: Unit) => {
    const place = stepsBy(history!.frames, next).findIndex((end) => end >= at);
    setUnit(next);
    setStep(Math.max(place, 0));
  };

  const home: View = history?.counted ? 'largest' : 'hotspots';
  const actions: Record<string, () => void> = {
    ' ': toggle,
    ArrowLeft: () => go(step - 1),
    ArrowRight: () => go(step + 1),
    '+': () => shift(1),
    '-': () => shift(-1),
    Home: () => go(0),
    End: () => go(last),
    h: () => changeView(view === 'hotspots' ? home : 'hotspots'),
    f: () => changeView(view === 'folders' ? home : 'folders'),
  };
  const hit = (key: string) => {
    if (!history) return;
    setPressed(key);
    actions[key]!();
  };
  const latest = useRef(hit);
  latest.current = hit;
  useEffect(() => {
    const names: Record<string, string> = { '=': '+', _: '-', H: 'h', F: 'f' };
    const press = (e: KeyboardEvent) => {
      const on = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || on.closest('.pick, a, input:not([type=range])')) return;
      const key = names[e.key] ?? e.key;
      if (!(key in KEY_NAMES)) return;
      if (on.closest('button') && key === ' ') return;
      if (on.matches('input[type=range]') && /^(Arrow|Home|End)/.test(key)) return;
      e.preventDefault();
      latest.current(key);
    };
    addEventListener('keydown', press);
    return () => removeEventListener('keydown', press);
  }, []);
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => setPressed(''), 160);
    return () => clearTimeout(timer);
  }, [pressed]);

  useEffect(() => {
    let depth = 0;
    const holdsFile = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => holdsFile(e) && (depth++, setDragging(true));
    const leave = (e: DragEvent) => holdsFile(e) && --depth <= 0 && ((depth = 0), setDragging(false));
    const over = (e: DragEvent) => holdsFile(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!holdsFile(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const file = e.dataTransfer!.files[0];
      if (file) void openFile(file);
    };
    const events = { dragenter: enter, dragleave: leave, dragover: over, drop } as const;
    for (const [name, on] of Object.entries(events)) addEventListener(name, on as EventListener);
    return () => {
      for (const [name, on] of Object.entries(events)) removeEventListener(name, on as EventListener);
    };
  }, [openFile]);

  const views: View[] = !history || history.counted ? ['largest', 'hotspots', 'folders'] : ['hotspots', 'folders'];
  const s = summary?.scene;

  const message = status.kind === 'failed' ? status.message
    : local ? `${source} was opened on this computer. Nothing was uploaded.`
    : (demos.find((d) => d.name === source)?.about ?? source ?? 'Ready.');
  const point = (y: number) => {
    stage.current?.point(y);
    wake.current();
  };

  return (
    <>
      <header>
        <Hourglass part={last > 0 ? Math.min(step, last) / last : 0} running={playing} turns={turns} />
        <div>
          <h1><a href={import.meta.env.BASE_URL}>Commitlapse</a></h1>
          <p>Watch a Git project's files appear, grow, shrink and disappear.</p>
        </div>
      </header>
      <section className="player" aria-label="Replay">
        <LinkForm onReady={openReplay} />
        <div className="tabs">
          {demos.map((demo) => (
            <button key={demo.file} type="button" aria-pressed={!local && source === demo.name} onClick={() => void openDemo(demo, true)}>
              {demo.name}
            </button>
          ))}
          <button type="button" aria-pressed={local} onClick={() => chooser.current!.click()}>+ Open your file</button>
          <input
            ref={chooser}
            type="file"
            accept=".commitlapse,.gittime,.gz"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void openFile(file);
              e.target.value = '';
            }}
          />
        </div>

        <div className={dragging ? 'screen dragging' : 'screen'}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={s && summary ? `${s.project}, ${s.date}, ${s.position}. ${s.message}. ${s.size}. ${s.title}: ${summary.rows.slice(0, 5).map((r) => `${r.label} ${r.value}`).join(', ')}.` : 'No project is open'}
            onPointerMove={(e) => point(e.nativeEvent.offsetY)}
            onPointerLeave={() => point(-1)}
          />
          {status.kind === 'loading' && !dragging && (
            <div className="cover"><Meter label={`Reading ${status.name}`} part={status.part} /></div>
          )}
          {!history && status.kind !== 'loading' && !dragging && (
            <div className="cover start">
              <Hourglass part={0} running={false} turns={0} />
              <p>Pick a project to play</p>
              <div>
                {demos.map((demo) => <button key={demo.file} type="button" onClick={() => void openDemo(demo, true)}>{demo.name}</button>)}
                <button type="button" className="main" onClick={() => chooser.current!.click()}>Open your file</button>
              </div>
            </div>
          )}
          {dragging && <div className="cover">Drop the file to play it</div>}
        </div>

        <div className="transport">
          <button type="button" className="play" onClick={toggle} disabled={!history}>
            <i key={String(playing)} className={playing ? 'icon pause' : 'icon'} aria-hidden="true" />{playing ? 'Pause' : 'Play'}
          </button>
          <Activity history={history} steps={steps} step={Math.min(step, last)} text={s ? `${s.date}, ${s.position}` : ''} onGo={go} />
        </div>

        <div className="controls">
          <Pick id="view" label="Show" value={view} options={views.map((v) => ({ value: v, text: { largest: 'Largest files', hotspots: 'Hotspots', folders: 'Folders' }[v] }))} onChange={changeView} disabled={!history} />
          <Pick id="unit" label="Step by" value={unit} options={UNITS.map((u) => ({ value: u, text: u }))} onChange={changeUnit} disabled={!history} />
          <Pick id="speed" label="Speed" value={gear} options={SPEEDS.map((x, i) => ({ value: i, text: `${x}×` }))} onChange={setGear} disabled={!history} />
          {recordable && (
            <button type="button" className={recordingNow ? 'video recording' : 'video'} onClick={saveVideo} disabled={!history || last === 0}>
              {recordingNow ? 'Stop and save video' : 'Save as video'}
            </button>
          )}
        </div>

        <div className="keys" role="group" aria-label="Keyboard shortcuts">
          {KEYS.map(({ caps, does }) => (
            <span key={does}>
              {caps.map(([cap, key]) => (
                <button key={key} type="button" className={pressed === key ? 'key down' : 'key'} aria-label={`${cap}: ${does}`} onClick={() => hit(key)} disabled={!history}>{cap}</button>
              ))}
              {does}
            </span>
          ))}
        </div>
        <p className={status.kind === 'failed' ? 'state bad' : 'state'} role="status"><Typed text={status.kind === 'loading' ? '' : message} /></p>
      </section>
    </>
  );
}

const KEY_NAMES: Record<string, true> = Object.fromEntries(KEYS.flatMap((k) => k.caps.map(([, key]) => [key, true as const])));

/** Rows to ask for before the canvas has been measured. */
const MOST_AT_FIRST = 10;
