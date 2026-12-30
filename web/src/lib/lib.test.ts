import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { Stalled, watch } from './download';
import { ADDED, DELETED, FormatError, MODIFIED, readHistory, type Frame } from './format';
import { Cursor, dateText, paceOf, pickUnit, stepsBy } from './timeline';

/** The same bytes as the "the file format" test in commitlapse/export_tests.blood. */
const DEMO = `{"gittime":1,"project":"demo","head":"ddddddd","counted":true,"partial":false,"commits":4}
{"id":"aaaaaaa","by":"Ana","t":1704110400,"z":0,"msg":"one","c":[["README.md","A",10,0],["src/app.ts","A",40,0]]}
{"id":"bbbbbbb","by":"Ben","t":1704196800,"z":0,"msg":"two","c":[[1,"M",25,5]]}
{"id":"ccccccc","by":0,"t":1707566400,"z":0,"msg":"three","c":[[0,"D",0,10]]}
{"id":"ddddddd","by":"Cy","t":1707652800,"z":0,"msg":"four","c":[["src/new.ts","A",7,0],[1,"M",1,0]]}
`;

const stream = (data: string | Uint8Array, chunk = 1 << 16) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= bytes.length) return c.close();
      c.enqueue(bytes.slice(at, (at += chunk)));
    },
  });
};
const edit = (from: string, to: string) => readHistory(stream(DEMO.replace(from, to)));

describe('reading a file', () => {
  test('plain, gzipped, and in tiny pieces', async () => {
    const plain = await readHistory(stream(DEMO));
    expect(plain.paths).toEqual(['README.md', 'src/app.ts', 'src/new.ts']);
    expect(plain.frames.map((f) => plain.people[f.by])).toEqual(['Ana', 'Ben', 'Ana', 'Cy']);
    expect(await readHistory(stream(gzipSync(DEMO)))).toEqual(plain);
    expect(await readHistory(stream(DEMO, 1))).toEqual(plain);
    expect(await readHistory(stream(gzipSync(DEMO), 1))).toEqual(plain);
  });

  test('emoji split between pieces survive', async () => {
    const h = await readHistory(stream(DEMO.replace('"one"', '"🎉 é"'), 3));
    expect(h.frames[0]!.message).toBe('🎉 é');
  });

  test.each([
    ['', 'empty'],
    ['hello', 'not an exported history'],
    ['[1]', 'not an exported history'],
    ['{"a":1}', 'not an exported history'],
    ['{"gittime":2}', 'version 2'],
    [DEMO.split('\n').slice(0, 3).join('\n'), 'cut short'],
    [DEMO.split('\n')[0]!.replace('4}', '0}'), 'no commits'],
  ])('refuses %j', async (text, why) => {
    await expect(readHistory(stream(text))).rejects.toThrow(why);
  });

  test('refuses changes that make no sense', async () => {
    await expect(edit('[1,"M",25,5]', '[9,"M",25,5]')).rejects.toThrow('unknown file');
    await expect(edit('[1,"M",25,5]', '[1,"X",25,5]')).rejects.toThrow('unknown kind');
    await expect(edit('[1,"M",25,5]', '[1,"M",-1,5]')).rejects.toThrow('line count');
    await expect(edit('[1,"M",25,5]', '[1,"A",25,5]')).rejects.toThrow('not there');
    await expect(edit('"by":0', '"by":7')).rejects.toThrow('nobody');
    await expect(edit('"c":[[1', '"c":[[1,')).rejects.toBeInstanceOf(FormatError);
    await expect(readHistory(stream(gzipSync(DEMO).subarray(0, 60)))).rejects.toBeInstanceOf(FormatError);
  });

  test('strips characters that disguise a name', async () => {
    const h = await edit('README.md', 'a\\u202egpj.exe');
    expect(h.paths[0]).toBe('a gpj.exe');
  });
});

describe('a download', () => {
  test('that goes silent fails instead of waiting for ever', async () => {
    const half = new TextEncoder().encode(DEMO.slice(0, 200));
    let cancelled = false;
    const silent = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(half), cancel: () => { cancelled = true; } });
    await expect(readHistory(watch(silent, 30))).rejects.toBeInstanceOf(Stalled);
    expect(cancelled).toBe(true);
  });

  test('that is slow but alive is left alone', async () => {
    const bytes = new TextEncoder().encode(DEMO);
    let at = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 10));
        if (at >= bytes.length) return c.close();
        c.enqueue(bytes.slice(at, (at += 60)));
      },
    });
    expect((await readHistory(watch(slow, 60))).frames).toHaveLength(4);
  });
});

describe('the cursor', () => {
  test('agrees with the terminal player', async () => {
    const c = new Cursor(await readHistory(stream(DEMO)));
    c.seek(3);
    expect(c.size()).toEqual({ files: 2, lines: 68 });
    expect(c.top('largest', 10, 3)).toEqual([
      { key: 1, label: 'src/app.ts', value: 61, kind: MODIFIED },
      { key: 2, label: 'src/new.ts', value: 7, kind: ADDED },
    ]);
    expect(c.top('hotspots', 1, 3)[0]).toMatchObject({ label: 'src/app.ts', value: 3 });
    expect(c.top('folders', 5, 3)).toEqual([{ key: 1, label: 'src/', value: 2, kind: MODIFIED }]);
    c.seek(2);
    expect(c.totals(2)).toEqual({ added: 0, modified: 0, deleted: 1, linesAdded: 0, linesRemoved: 10 });
  });

  test('a step covers all its commits', async () => {
    const c = new Cursor(await readHistory(stream(DEMO)));
    c.seek(3);
    expect(c.marks(0)).toEqual(new Map([[0, DELETED], [1, ADDED], [2, ADDED]]));
  });

  test('any jump lands where walking does', async () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const alive = new Map<number, number>();
    const names = 12;
    const seen = new Map<number, number>();
    const lines: string[] = [];
    const commits = 7000;
    for (let i = 0; i < commits; i++) {
      const c: unknown[] = [];
      const f = random(names);
      const size = alive.get(f);
      let ref: number | string = seen.get(f) ?? `f${f}`;
      if (!seen.has(f)) seen.set(f, seen.size);
      if (size === undefined) {
        const n = random(90);
        c.push([ref, 'A', n, 0]);
        alive.set(f, n);
      } else if (random(3) === 0) {
        c.push([ref, 'D', 0, size]);
        alive.delete(f);
      } else {
        const gone = random(size + 1);
        c.push([ref, 'M', 5, gone]);
        alive.set(f, size + 5 - gone);
      }
      lines.push(JSON.stringify({ id: 'x', by: i ? 0 : 'A', t: i * 9000, z: 0, msg: '', c }));
    }
    const h = await readHistory(stream(`{"gittime":1,"project":"r","head":"x","counted":true,"commits":${commits}}\n${lines.join('\n')}`));
    const walker = new Cursor(h);
    const jumper = new Cursor(h);
    const targets = Array.from({ length: 200 }, () => random(commits));
    const want = new Map<number, unknown>();
    for (let i = 0; i < commits; i++) {
      walker.seek(i);
      if (targets.includes(i)) want.set(i, [walker.size(), walker.top('largest', 99, i), walker.top('hotspots', 99, i)]);
    }
    for (const t of targets) {
      jumper.seek(t);
      expect([jumper.size(), jumper.top('largest', 99, t), jumper.top('hotspots', 99, t)]).toEqual(want.get(t));
    }
  });
});

describe('steps', () => {
  const at = (time: number, zone = 0) => ({ time, zone }) as Frame;
  const day = 86_400;

  test('group commits by calendar unit, and never go back in time', () => {
    const frames = [at(0), at(100), at(day), at(50), at(5 * day), at(40 * day)];
    expect(stepsBy(frames, 'commit')).toEqual([0, 1, 2, 3, 4, 5]);
    expect(stepsBy(frames, 'day')).toEqual([1, 3, 4, 5]);
    expect(stepsBy(frames, 'week')).toEqual([3, 4, 5]);
    expect(stepsBy(frames, 'month')).toEqual([4, 5]);
  });

  test('any size of project plays in about 90 seconds', () => {
    for (const n of [1, 200, 1081, 4000, 90_000, 1_500_000]) {
      const frames = Array.from({ length: n }, (_, i) => at((i * 11 * 365 * day) / n));
      const steps = stepsBy(frames, pickUnit(frames)).length;
      expect(steps / paceOf(steps)).toBeLessThanOrEqual(90.001);
      expect(paceOf(steps)).toBeLessThanOrEqual(12.1);
    }
  });

  test('dates are on the committer’s calendar, and wild ones don’t crash', () => {
    expect(dateText(at(1_704_153_000, 60))).toBe('2024-01-02');
    expect(dateText(at(Number.MAX_SAFE_INTEGER))).toBe('unknown date');
  });
});
