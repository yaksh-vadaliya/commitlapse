/** Draws the replay on a canvas as a pixel-art terminal, and eases the bars from step to step. */
import { ADDED, DELETED, MODIFIED, type Kind } from './format';
import type { Row, Totals } from './timeline';

/** Never show more rows than this. */
export const MOST_ROWS = 30;

/** The size of one drawn pixel. Bars and flying bits sit on this grid. */
const P = 3;
const ROW = 27;
const TOP = 135;
const PAD = 18;
const FONT = '"Departure Mono", ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';

/** Most bits in the air at once, and most that one step may add. */
const MOST_BITS = 320;
const MOST_NEW_BITS = 70;

const GROUND = '#0a1512';
const INK = '#e8f0d8';
const MUTED = '#9dba9f';
const LIFT = '#16302a';
const REST: Rgb = [63, 134, 126];
const COLOURS: Record<Kind, Rgb> = { [ADDED]: [126, 224, 129], [MODIFIED]: [255, 193, 69], [DELETED]: [255, 107, 94] };
const SIGNS: Record<Kind, string> = { [ADDED]: '+', [MODIFIED]: '~', [DELETED]: '-' };

type Rgb = [number, number, number];

export interface Scene {
  project: string;
  date: string;
  position: string;
  id: string;
  message: string;
  author: string;
  totals: Totals;
  title: string;
  /** The title for a narrow screen. */
  short: string;
  size: string;
  rows: Row[];
  /** Rows that left the list because their file was deleted. */
  gone: (key: number) => boolean;
}

interface Bar {
  row: Row;
  /** Place in the list, eased. */
  slot: number;
  width: number;
  opacity: number;
  goal: { slot: number; width: number; opacity: number };
  kind: Kind | undefined;
  /** 1 when just changed, fading to 0. */
  glow: number;
}

/** A square chip knocked off a bar. */
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
  colour: string;
}

const snap = (n: number) => Math.round(n / P) * P;
const rgb = (c: Rgb) => `rgb(${c.map(Math.round).join(' ')})`;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export class Stage {
  private bars = new Map<number, Bar>();
  private scene: Scene | undefined;
  private width = 0;
  private height = 0;
  private context: CanvasRenderingContext2D;
  private bits: Bit[] = [];
  private fontSize = 14;
  /** Where bars begin and end, as last drawn. */
  private lane = { start: 0, end: 0 };
  private pointed = -1;
  /** For people who asked for less motion: no flying bits. */
  calm = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d', { alpha: false })!;
  }

  /** How many rows fit. */
  get room(): number {
    return Math.max(1, Math.min(MOST_ROWS, Math.floor((this.height - TOP - PAD / 2) / ROW)));
  }

  resize(width: number, height: number, ratio: number): void {
    this.width = width;
    this.height = height;
    // The typeface is drawn on an 11 pixel grid, so it is sharpest at whole multiples of that.
    this.fontSize = ratio >= 2 ? (Math.round((14.5 * ratio) / 11) * 11) / ratio : 14;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  /** Forgets what is on screen, for a new project or a new kind of bar. */
  clear(): void {
    this.bars.clear();
    this.bits = [];
  }

  /** The row under a height on the canvas is lit, and its full name shown. `-1` lights none. */
  point(y: number): void {
    const slot = Math.floor((y - TOP) / ROW);
    this.pointed = y >= TOP && slot < (this.scene?.rows.length ?? 0) ? slot : -1;
  }

  private burst(x: number, y: number, count: number, colour: Rgb, spread = 0): void {
    if (this.calm) return;
    for (let i = 0; i < count && this.bits.length < MOST_BITS; i++) {
      this.bits.push({
        x: x + Math.random() * spread,
        y: y + (Math.random() - 0.5) * 12,
        vx: (Math.random() - (spread ? 0.5 : 0.25)) * 170,
        vy: -30 - Math.random() * 130,
        life: 0.45 + Math.random() * 0.5,
        size: Math.random() < 0.3 ? P * 2 : P,
        colour: rgb(colour),
      });
    }
  }

  show(scene: Scene): void {
    this.scene = scene;
    const most = scene.rows[0]?.value ?? 1;
    const listed = new Set<number>();
    const lane = this.lane.end - this.lane.start;
    const heightOf = (slot: number) => TOP + slot * ROW + ROW / 2;
    let spare = MOST_NEW_BITS;
    scene.rows.forEach((row, slot) => {
      listed.add(row.key);
      const goal = { slot, width: row.value / most, opacity: 1 };
      const bar = this.bars.get(row.key);
      if (bar) Object.assign(bar, { row, goal });
      else this.bars.set(row.key, { row, goal, slot, width: 0, opacity: 0, kind: undefined, glow: 0 });
      const drawn = this.bars.get(row.key)!;
      if (row.kind === undefined) return;
      drawn.kind = row.kind;
      drawn.glow = 1;
      if (lane > 0 && spare > 0 && row.kind !== DELETED) {
        const chips = row.kind === ADDED ? 9 : 2;
        this.burst(this.lane.start + lane * goal.width, heightOf(slot), chips, COLOURS[row.kind]);
        spare -= chips;
      }
    });
    for (const [key, bar] of this.bars) {
      if (listed.has(key)) continue;
      bar.goal = { slot: bar.goal.slot, width: scene.gone(key) ? 0 : bar.goal.width, opacity: 0 };
      if (scene.gone(key)) {
        // It breaks into pieces all along its length.
        if (bar.opacity > 0.5 && spare > 0) {
          const chips = Math.min(spare, 10 + Math.round(bar.width * 40));
          this.burst(this.lane.start, heightOf(bar.slot), chips, COLOURS[DELETED], lane * bar.width);
          spare -= chips;
        }
        bar.kind = DELETED;
        bar.glow = 1;
      }
    }
  }

  /**
   * Draws one frame, `seconds` after the last. `fade` lets highlights fade, which they do only
   * while playing. Answers whether anything is still moving.
   */
  draw(seconds: number, fade: boolean, instant: boolean): boolean {
    const ease = instant ? 1 : 1 - Math.exp(-seconds * 12);
    let moving = false;
    for (const [key, bar] of this.bars) {
      for (const part of ['slot', 'width', 'opacity'] as const) {
        const left = bar.goal[part] - bar[part];
        if (Math.abs(left) < 0.002) bar[part] = bar.goal[part];
        else {
          bar[part] += left * ease;
          moving = true;
        }
      }
      if (fade) bar.glow = Math.max(0, bar.glow - seconds / 0.8);
      if (bar.goal.opacity === 0 && bar.opacity === 0) this.bars.delete(key);
    }
    for (const bit of this.bits) {
      bit.life -= seconds;
      bit.vy += 420 * seconds;
      bit.x += bit.vx * seconds;
      bit.y += bit.vy * seconds;
    }
    this.bits = this.bits.filter((bit) => bit.life > 0);
    this.paint();
    return moving || this.bits.length > 0;
  }

  private text(text: string, x: number, y: number, colour: string, align: CanvasTextAlign = 'left', weight = 400): void {
    this.context.font = `${weight} ${this.fontSize}px ${FONT}`;
    this.context.fillStyle = colour;
    this.context.textAlign = align;
    this.context.fillText(text, x, y);
  }

  /** `text` cut to `room` pixels with an ellipsis, at its start or its end. */
  private fit(text: string, room: number, keep: 'start' | 'end'): string {
    // Every character of a monospace font is as wide as this one, apart from wide scripts.
    const cell = this.context.measureText('0').width;
    if (text.length * cell <= room && this.context.measureText(text).width <= room) return text;
    const all = [...text];
    let n = Math.min(all.length, Math.floor(room / cell));
    for (; n > 1; n--) {
      const cut = keep === 'end' ? `…${all.slice(1 - n).join('')}` : `${all.slice(0, n - 1).join('')}…`;
      if (this.context.measureText(cut).width <= room) return cut;
    }
    return '…';
  }

  /** A bar built from blocks, lit from above. */
  private block(x: number, y: number, width: number, colour: Rgb): void {
    const { context: c } = this;
    c.fillStyle = rgb(colour);
    c.fillRect(x, y, width, P * 5);
    c.fillStyle = rgb(mix(colour, [255, 255, 255], 0.3));
    c.fillRect(x, y, width, P);
    c.fillStyle = rgb(mix(colour, [0, 0, 0], 0.35));
    c.fillRect(x, y + P * 4, width, P);
    c.fillStyle = GROUND;
    for (let gap = x + P * 4; gap < x + width; gap += P * 5) c.fillRect(gap, y, P, P * 5);
  }

  private paint(): void {
    const { context: c, width, height, scene } = this;
    c.fillStyle = GROUND;
    c.fillRect(0, 0, width, height);
    if (!scene) return;
    c.textBaseline = 'middle';
    c.font = `400 ${this.fontSize}px ${FONT}`;
    const right = width - PAD;
    const narrow = width < 560;

    const stamp = narrow ? scene.date : `${scene.date}   ${scene.position}`;
    this.text(stamp, right, 28, INK, 'right');
    const stampWidth = c.measureText(stamp).width;
    this.text(this.fit(scene.project, right - PAD - stampWidth - 20, 'start'), PAD, 28, INK);
    this.text(scene.id, PAD, 54, rgb(COLOURS[MODIFIED]));
    const idWidth = c.measureText(`${scene.id} `).width;
    this.text(this.fit(scene.message, right - PAD - idWidth, 'start'), PAD + idWidth, 54, INK);

    let x = right;
    const t = scene.totals;
    const parts: [number, string, Kind][] = [[t.deleted, 'deleted', DELETED], [t.modified, 'changed', MODIFIED], [t.added, 'added', ADDED]];
    for (const [n, word, kind] of parts) {
      if (n === 0) continue;
      const label = narrow ? `${SIGNS[kind]}${n.toLocaleString('en')}` : `${SIGNS[kind]}${n.toLocaleString('en')} ${word}`;
      this.text(label, x, 80, rgb(COLOURS[kind]), 'right');
      x -= c.measureText(label).width + 16;
    }
    this.text(this.fit(scene.author, x - PAD, 'start'), PAD, 80, MUTED);

    this.text(scene.size, right, 115, MUTED, 'right');
    const hint = scene.rows[this.pointed]?.label;
    this.text(this.fit(hint ?? (narrow ? scene.short : scene.title), right - PAD - c.measureText(scene.size).width - 16, hint ? 'end' : 'start'), PAD, 115, hint ? INK : MUTED);

    const names = Math.min(width * (narrow ? 0.38 : 0.36), 460);
    const digits = Math.max(...[...this.bars.values()].map((b) => c.measureText(b.row.value.toLocaleString('en')).width), 0);
    const start = PAD + 16 + names + 12 + digits + 10;
    this.lane = { start, end: right };
    if (this.pointed >= 0) {
      c.fillStyle = LIFT;
      c.fillRect(PAD / 2, TOP + this.pointed * ROW, width - PAD, ROW);
    }
    c.save();
    c.beginPath();
    c.rect(0, TOP - 4, width, this.room * ROW + 4);
    c.clip();
    // Fading rows first, so that arriving ones cover them.
    for (const bar of [...this.bars.values()].sort((a, b) => a.goal.opacity - b.goal.opacity)) {
      const y = TOP + snap(bar.slot * ROW) + ROW / 2;
      const colour = bar.kind === undefined ? REST : mix(REST, COLOURS[bar.kind], bar.glow);
      c.globalAlpha = bar.opacity;
      if (bar.kind !== undefined && bar.glow > 0) this.text(SIGNS[bar.kind], PAD, y, rgb(colour), 'left');
      this.text(this.fit(bar.row.label, names, 'end'), PAD + 16, y, INK);
      this.text(bar.row.value.toLocaleString('en'), start - 10, y, MUTED, 'right');
      this.block(start, Math.floor(y) - 7, Math.max(P, snap((right - start) * bar.width)), colour);
      c.globalAlpha = 1;
    }
    c.restore();
    for (const bit of this.bits) {
      c.fillStyle = bit.colour;
      c.fillRect(snap(bit.x), snap(bit.y), bit.size, bit.size);
    }
    if (scene.rows.length === 0) this.text('Nothing to show at this point.', PAD, TOP + 12, MUTED);
  }
}
