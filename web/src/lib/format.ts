/**
 * Reads an exported history as a stream. The format is described in commitlapse/export.blood.
 *
 * A file can come from anyone, so every field is checked. Changes go into flat arrays: a large
 * project has half a million of them.
 */

import { Stalled } from './download';

export const ADDED = 0;
export const MODIFIED = 1;
export const DELETED = 2;
export type Kind = typeof ADDED | typeof MODIFIED | typeof DELETED;

/** Marks a change whose lines were not counted. */
export const UNCOUNTED = 0xffffffff;

export interface Frame {
  id: string;
  /** Index into `History.people`. */
  by: number;
  /** Seconds since 1970. */
  time: number;
  /** Minutes east of UTC. */
  zone: number;
  message: string;
  /** This frame's changes are `[from, to)` in the arrays of `History.changes`. */
  from: number;
  to: number;
}

export interface Changes {
  file: Uint32Array;
  kind: Uint8Array;
  added: Uint32Array;
  removed: Uint32Array;
}

export interface History {
  project: string;
  head: string;
  counted: boolean;
  partial: boolean;
  paths: string[];
  people: string[];
  frames: Frame[];
  changes: Changes;
}

/** Something is wrong with the file, in words for the person who opened it. */
export class FormatError extends Error {}

const isCount = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) < UNCOUNTED;

/** Removes control and text-direction characters, which could make one name look like another. */
export function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ');
}

class Builder {
  history: History | undefined;
  private expected = 0;
  private line = 0;
  private used = 0;
  private lastTouch: number[] = [];
  private changes: Changes = Builder.room(1024);

  private static room(n: number): Changes {
    return { file: new Uint32Array(n), kind: new Uint8Array(n), added: new Uint32Array(n), removed: new Uint32Array(n) };
  }

  private fail(what: string): never {
    throw new FormatError(`Line ${this.line} ${what}.`);
  }

  private parse(text: string): Record<string, unknown> {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      if (this.line === 1) throw new FormatError('This is not an exported history.');
      this.fail('is damaged');
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new FormatError('This is not an exported history.');
    }
    return value as Record<string, unknown>;
  }

  /** How much of the file has been read, from 0 to 1. */
  get progress(): number {
    return this.history && this.expected > 0 ? this.history.frames.length / this.expected : 0;
  }

  push(text: string): void {
    this.line++;
    const row = this.parse(text);
    if (this.history) this.commit(row, this.history);
    else this.header(row);
  }

  private header(row: Record<string, unknown>): void {
    if (typeof row.gittime !== 'number') throw new FormatError('This is not an exported history.');
    if (row.gittime !== 1) {
      throw new FormatError(`This file uses version ${row.gittime} of the format, and this page reads version 1.`);
    }
    if (typeof row.project !== 'string' || typeof row.head !== 'string' || !isCount(row.commits)) this.fail('is incomplete');
    this.expected = row.commits;
    this.history = {
      project: clean(row.project),
      head: row.head,
      counted: row.counted === true,
      partial: row.partial === true,
      paths: [],
      people: [],
      frames: [],
      changes: this.changes,
    };
  }

  private commit(row: Record<string, unknown>, h: History): void {
    const { id, by, t, z, msg, c } = row;
    if (typeof id !== 'string' || typeof msg !== 'string' || !Number.isSafeInteger(t) || !Number.isSafeInteger(z) || !Array.isArray(c)) {
      this.fail('is incomplete');
    }
    let person: number;
    if (typeof by === 'string') person = h.people.push(clean(by)) - 1;
    else if (isCount(by) && by < h.people.length) person = by;
    else this.fail('names nobody');
    const from = this.used;
    for (const change of c as unknown[]) this.change(change, h);
    h.frames.push({ id: clean(id), by: person, time: t as number, zone: z as number, message: clean(msg), from, to: this.used });
  }

  private change(raw: unknown, h: History): void {
    if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 4)) this.fail('has a change that makes no sense');
    const [ref, letter, added, removed] = raw as unknown[];
    let file: number;
    if (typeof ref === 'string') file = h.paths.push(clean(ref)) - 1;
    else if (isCount(ref) && ref < h.paths.length) file = ref;
    else this.fail('changes an unknown file');
    const kind = letter === 'A' ? ADDED : letter === 'M' ? MODIFIED : letter === 'D' ? DELETED : this.fail('has an unknown kind of change');
    // A file is added when it is missing, and changed or deleted when it is there.
    const alive = this.lastTouch[file] !== undefined && this.lastTouch[file] !== DELETED;
    if (alive === (kind === ADDED)) this.fail('changes a file that is not there');
    this.lastTouch[file] = kind;
    if (raw.length === 4 && (!isCount(added) || !isCount(removed))) this.fail('has a line count that makes no sense');
    if (this.used === this.changes.file.length) this.grow(h);
    const i = this.used++;
    this.changes.file[i] = file;
    this.changes.kind[i] = kind;
    this.changes.added[i] = raw.length === 4 ? (added as number) : UNCOUNTED;
    this.changes.removed[i] = raw.length === 4 ? (removed as number) : UNCOUNTED;
  }

  private grow(h: History): void {
    const bigger = Builder.room(this.changes.file.length * 2);
    bigger.file.set(this.changes.file);
    bigger.kind.set(this.changes.kind);
    bigger.added.set(this.changes.added);
    bigger.removed.set(this.changes.removed);
    this.changes = h.changes = bigger;
  }

  finish(): History {
    if (!this.history) throw new FormatError('This file is empty.');
    if (this.history.frames.length === 0) throw new FormatError('This file has no commits.');
    if (this.history.frames.length !== this.expected) {
      throw new FormatError(`This file is cut short: it has ${this.history.frames.length} of ${this.expected} commits.`);
    }
    return this.history;
  }
}

/** Puts back the first bytes of a stream after looking at them. */
async function peek(source: ReadableStream<Uint8Array>): Promise<{ gzip: boolean; body: ReadableStream<Uint8Array> }> {
  const reader = source.getReader();
  let head = new Uint8Array(0);
  while (head.length < 2) {
    const { done, value } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(head.length + value.length);
    joined.set(head);
    joined.set(value, head.length);
    head = joined;
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (head.length > 0) controller.enqueue(head);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { gzip: head[0] === 0x1f && head[1] === 0x8b, body };
}

/** Reads a whole file, plain or gzipped. `onProgress` gets a number from 0 to 1. */
export async function readHistory(source: ReadableStream<Uint8Array>, onProgress: (part: number) => void = () => {}): Promise<History> {
  const { gzip, body } = await peek(source);
  const bytes = gzip ? body.pipeThrough(new DecompressionStream('gzip') as ReadableWritablePair<Uint8Array, Uint8Array>) : body;
  const reader = bytes.getReader();
  const decoder = new TextDecoder();
  const builder = new Builder();
  let rest = '';
  let lastPause = performance.now();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (rest + (done ? decoder.decode() : decoder.decode(value, { stream: true }))).split('\n');
      rest = done ? '' : lines.pop()!;
      for (const line of lines) if (line) builder.push(line);
      if (done) break;
      if (performance.now() - lastPause > 50) {
        // Let the page draw.
        onProgress(builder.progress);
        await new Promise((resume) => setTimeout(resume));
        lastPause = performance.now();
      }
    }
  } catch (error) {
    if (error instanceof FormatError || error instanceof Stalled) throw error;
    throw new FormatError('This file could not be read. It may be damaged.');
  }
  return builder.finish();
}
