/** File sizes over time, the biggest rows, and grouping commits into steps. */
import { ADDED, DELETED, MODIFIED, UNCOUNTED, type Frame, type History, type Kind } from './format';

export type Unit = 'commit' | 'day' | 'week' | 'month';
export type View = 'largest' | 'hotspots' | 'folders';

export const UNITS: Unit[] = ['commit', 'day', 'week', 'month'];

/** Any project should play in about this long. */
export const PLAY_SECONDS = 90;

/** Faster than this and steps blur together, so commits are grouped instead. */
const MOST_STEPS_A_SECOND = 12;

/** A small project plays no slower than this. */
const FEWEST_STEPS_A_SECOND = 3;

const DAY = 86_400;

/** Days since 1970 on the committer's calendar. */
export const dayOf = (f: Frame): number => Math.floor((f.time + f.zone * 60) / DAY);

export function dateText(f: Frame): string {
  const date = new Date(dayOf(f) * DAY * 1000);
  return Number.isNaN(date.getTime()) ? 'unknown date' : date.toISOString().slice(0, 10);
}

function unitKey(f: Frame, unit: Unit): number {
  const day = dayOf(f);
  if (unit === 'day') return day;
  // Day 0 was a Thursday, so this starts weeks on Monday.
  if (unit === 'week') return Math.floor((day + 3) / 7);
  const date = new Date(day * DAY * 1000);
  return Number.isNaN(date.getTime()) ? 0 : date.getUTCFullYear() * 12 + date.getUTCMonth();
}

/**
 * The last frame of every step. Clocks can disagree, so a commit dated before the step it follows
 * joins that step.
 */
export function stepsBy(frames: Frame[], unit: Unit): number[] {
  if (unit === 'commit') return frames.map((_, i) => i);
  const ends: number[] = [];
  let current = -Infinity;
  frames.forEach((f, i) => {
    const key = unitKey(f, unit);
    if (key > current) {
      current = key;
      ends.push(i);
    } else ends[ends.length - 1] = i;
  });
  return ends;
}

/** The finest unit that plays in about 90 seconds without blurring. */
export function pickUnit(frames: Frame[]): Unit {
  return UNITS.find((unit) => stepsBy(frames, unit).length <= PLAY_SECONDS * MOST_STEPS_A_SECOND) ?? 'month';
}

/** Steps a second at normal speed. */
export const paceOf = (steps: number): number => Math.max(steps / PLAY_SECONDS, FEWEST_STEPS_A_SECOND);

export interface Row {
  /** Stays the same while the row is on screen. */
  key: number;
  label: string;
  value: number;
  kind: Kind | undefined;
}

export interface Totals {
  added: number;
  modified: number;
  deleted: number;
  linesAdded: number;
  linesRemoved: number;
}

interface Saved {
  lines: Float64Array;
  touches: Uint32Array;
  alive: Uint8Array;
}

/** Copies of the state are saved at most this many times across a history. */
const MOST_SAVES = 60;

export function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1) || './';
}

/** The state of every file at frame `at`. */
export class Cursor {
  at = -1;
  private lines: Float64Array;
  private touches: Uint32Array;
  private alive: Uint8Array;
  private saves = new Map<number, Saved>();
  private spacing: number;
  private folders: string[] = [];
  private folderIndex: Uint32Array;

  constructor(private h: History) {
    const n = h.paths.length;
    this.lines = new Float64Array(n);
    this.touches = new Uint32Array(n);
    this.alive = new Uint8Array(n);
    this.spacing = Math.max(100, Math.ceil(h.frames.length / MOST_SAVES));
    this.folderIndex = new Uint32Array(n);
    const ids = new Map<string, number>();
    h.paths.forEach((path, i) => {
      const folder = folderOf(path);
      let id = ids.get(folder);
      if (id === undefined) {
        id = this.folders.push(folder) - 1;
        ids.set(folder, id);
      }
      this.folderIndex[i] = id;
    });
    this.seek(0);
  }

  /** Moves to a frame, held inside the history. */
  seek(to: number): void {
    const goal = Math.min(Math.max(to, 0), this.h.frames.length - 1);
    let base = Math.floor(goal / this.spacing) * this.spacing;
    while (base >= 0 && !this.saves.has(base)) base -= this.spacing;
    if (goal < this.at || base > this.at) {
      const saved = this.saves.get(base);
      this.at = saved ? base : -1;
      if (saved) {
        this.lines.set(saved.lines);
        this.touches.set(saved.touches);
        this.alive.set(saved.alive);
      } else {
        this.lines.fill(0);
        this.touches.fill(0);
        this.alive.fill(0);
      }
    }
    while (this.at < goal) this.forward();
  }

  private forward(): void {
    const { file, kind, added, removed } = this.h.changes;
    const frame = this.h.frames[++this.at]!;
    for (let i = frame.from; i < frame.to; i++) {
      const f = file[i]!;
      const counted = added[i] !== UNCOUNTED;
      this.touches[f]!++;
      if (kind[i] === DELETED) {
        this.alive[f] = 0;
        this.lines[f] = 0;
      } else {
        this.alive[f] = 1;
        if (kind[i] === ADDED) this.lines[f] = 0;
        if (counted) this.lines[f] = Math.max(0, this.lines[f]! + added[i]! - removed[i]!);
      }
    }
    if (this.at % this.spacing === 0 && !this.saves.has(this.at)) {
      this.saves.set(this.at, { lines: this.lines.slice(), touches: this.touches.slice(), alive: this.alive.slice() });
    }
  }

  /** What frames `[first, at]` did to each file, taken together. */
  marks(first: number): Map<number, Kind> {
    const { file, kind } = this.h.changes;
    const out = new Map<number, Kind>();
    const born = new Set<number>();
    const start = this.h.frames[Math.max(first, 0)]!.from;
    for (let i = start; i < this.h.frames[this.at]!.to; i++) {
      const f = file[i]!;
      if (!out.has(f) && kind[i] === ADDED) born.add(f);
      if (!this.alive[f]) out.set(f, DELETED);
      else out.set(f, born.has(f) ? ADDED : MODIFIED);
    }
    return out;
  }

  totals(first: number): Totals {
    const t: Totals = { added: 0, modified: 0, deleted: 0, linesAdded: 0, linesRemoved: 0 };
    for (const k of this.marks(first).values()) {
      if (k === ADDED) t.added++;
      else if (k === MODIFIED) t.modified++;
      else t.deleted++;
    }
    const { added, removed } = this.h.changes;
    for (let i = this.h.frames[Math.max(first, 0)]!.from; i < this.h.frames[this.at]!.to; i++) {
      if (added[i] === UNCOUNTED) continue;
      t.linesAdded += added[i]!;
      t.linesRemoved += removed[i]!;
    }
    return t;
  }

  size(): { files: number; lines: number } {
    let files = 0;
    let lines = 0;
    for (let i = 0; i < this.alive.length; i++) {
      if (!this.alive[i]) continue;
      files++;
      lines += this.lines[i]!;
    }
    return { files, lines };
  }

  /** The biggest `limit` rows, best first. `first` is where the current step began. */
  top(view: View, limit: number, first: number): Row[] {
    const marks = this.marks(first);
    let values: ArrayLike<number>;
    let kinds = marks;
    let label = (i: number) => this.h.paths[i]!;
    if (view === 'folders') {
      const counts = new Uint32Array(this.folders.length);
      for (let i = 0; i < this.alive.length; i++) if (this.alive[i]) counts[this.folderIndex[i]!]!++;
      values = counts;
      kinds = new Map();
      for (const [f, k] of marks) {
        const folder = this.folderIndex[f]!;
        kinds.set(folder, (kinds.get(folder) ?? k) === k ? k : MODIFIED);
      }
      label = (i) => this.folders[i]!;
    } else values = view === 'largest' ? this.lines : this.touches;

    const best: number[] = [];
    const before = (a: number, b: number) => values[a]! > values[b]! || (values[a] === values[b] && a < b);
    for (let i = 0; i < values.length; i++) {
      if (!values[i] || (view === 'hotspots' && !this.alive[i])) continue;
      if (best.length === limit) {
        if (!before(i, best[limit - 1]!)) continue;
        best.pop();
      }
      let at = best.length;
      while (at > 0 && before(i, best[at - 1]!)) at--;
      best.splice(at, 0, i);
    }
    return best.map((i) => ({ key: i, label: label(i), value: values[i]!, kind: kinds.get(i) }));
  }
}
