/**
 * A project as a city at night. Every tower is one of its largest files. Towers rise and shrink
 * with their files, light up when a commit touches them, and fall when the file is deleted.
 *
 * Drawn on a small canvas that the page scales up, so one unit here is one fat pixel.
 */
import { ADDED, DELETED, MODIFIED, UNCOUNTED, type History, type Kind } from './format';
import { Cursor, dateText, stepsBy } from './timeline';

/** Page pixels for each drawn pixel. */
export const SCALE = 3;

const SKY = ['#0a1512', '#0d1c19', '#102521', '#14302a', '#1a3d35', '#234c41'];
const WALLS = ['#2b5a50', '#265049', '#33655a', '#2c5f62', '#3a6656'];
const FAR = '#173830';
const FARTHER = '#132c26';
const STREET = '#081210';
const MOON = '#e8f0d8';
const LIT = '#ffc145';
const DIM = '#1b3d37';
const GLOWS: Record<Kind, string> = { [ADDED]: '#7ee081', [MODIFIED]: LIT, [DELETED]: '#ff6b5e' };

const GROUND = 9;
const MOST_BITS = 260;
/** Seconds a whole history takes, and how long the finished city stands before it starts again. */
const RUN = 70;
const REST = 6;

interface Tower {
  file: number;
  lot: number;
  height: number;
  goal: number;
  lines: number;
  glow: number;
  kind: Kind;
  falling: boolean;
}
interface Lot {
  x: number;
  width: number;
  back: boolean;
}
interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  colour: string;
}

export interface Pointed {
  label: string;
  lines: number;
  /** Middle of the roof, in drawn pixels. */
  x: number;
  y: number;
}

/** A steady pseudo-random number from 0 to 1. */
function noise(a: number, b = 0): number {
  let n = Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export class Skyline {
  private context: CanvasRenderingContext2D;
  private backdrop = document.createElement('canvas');
  private width = 0;
  private height = 0;
  private lots: Lot[] = [];
  private towers: Tower[] = [];
  private bits: Bit[] = [];
  private cursor: Cursor;
  private steps: number[];
  private tallest: number;
  private step = -1;
  private clock = 0;
  private seconds = 0;
  private mouse: { x: number; y: number } | undefined;

  constructor(private canvas: HTMLCanvasElement, private history: History) {
    this.context = canvas.getContext('2d', { alpha: false })!;
    this.cursor = new Cursor(history);
    this.steps = stepsBy(history.frames, 'week');
    this.tallest = Skyline.longest(history);
  }

  /** Lines in the longest file there ever was, so that the city grows into its full size. */
  private static longest(h: History): number {
    const lines = new Float64Array(h.paths.length);
    let most = 1;
    for (let i = 0; i < h.frames.at(-1)!.to; i++) {
      const f = h.changes.file[i]!;
      if (h.changes.kind[i] === DELETED) lines[f] = 0;
      else if (h.changes.added[i] !== UNCOUNTED) lines[f] = lines[f]! + h.changes.added[i]! - h.changes.removed[i]!;
      if (lines[f]! > most) most = lines[f]!;
    }
    return most;
  }

  resize(pageWidth: number, pageHeight: number): void {
    this.width = Math.ceil(pageWidth / SCALE);
    this.height = Math.ceil(pageHeight / SCALE);
    this.canvas.width = this.backdrop.width = this.width;
    this.canvas.height = this.backdrop.height = this.height;
    this.lots = [];
    for (const back of [true, false]) {
      let x = back ? -5 : 2;
      for (let i = 0; x < this.width; i++) {
        const width = 9 + Math.floor(noise(i, back ? 3 : 4) * 4) * 2;
        this.lots.push({ x, width, back });
        x += width + (back ? 7 : 3) + Math.floor(noise(i, 5) * (back ? 9 : 6));
      }
    }
    this.towers = [];
    this.bits = [];
    this.paintBackdrop();
    if (this.step >= 0) this.build(true);
  }

  private paintBackdrop(): void {
    const c = this.backdrop.getContext('2d')!;
    const { width, height } = this;
    const band = height / SKY.length;
    for (let y = 0; y < height; y++) {
      const at = y / band;
      const i = Math.min(Math.floor(at), SKY.length - 1);
      c.fillStyle = SKY[i]!;
      c.fillRect(0, y, width, 1);
      // Bands meet in a checkered edge, thicker near the border.
      const near = at - i;
      const next = SKY[i + 1];
      if (!next || near < 0.55) continue;
      c.fillStyle = next;
      const gap = near > 0.8 ? 2 : 4;
      for (let x = (y % 2) * (gap / 2); x < width; x += gap) c.fillRect(x, y, 1, 1);
    }
    const line = height - GROUND;
    [[FARTHER, 0.34, 11], [FAR, 0.22, 17]].forEach(([colour, share, seed]) => {
      c.fillStyle = colour as string;
      for (let x = 0, i = 0; x < width; i++) {
        const w = 5 + Math.floor(noise(i, seed as number) * 12);
        const h = Math.floor(height * (share as number) * (0.35 + 0.65 * noise(i, (seed as number) + 1)));
        c.fillRect(x, line - h, w, h);
        if (noise(i, (seed as number) + 2) > 0.7) c.fillRect(x + (w >> 1), line - h - 5, 1, 5);
        x += w;
      }
    });
  }

  private heightOf(lines: number): number {
    const share = this.width < 200 ? 0.3 : 0.4;
    return Math.round(7 + Math.sqrt(lines / this.tallest) * (this.height * share - 7));
  }

  /** Makes the towers agree with the current step. */
  private build(instant: boolean): void {
    const end = this.steps[this.step]!;
    const first = this.step > 0 ? this.steps[this.step - 1]! + 1 : 0;
    this.cursor.seek(end);
    const rows = this.cursor.top('largest', Math.floor(this.lots.length * 0.85), first);
    const marks = this.cursor.marks(first);
    const wanted = new Map(rows.map((row) => [row.key, row]));
    for (const tower of this.towers) {
      if (tower.falling || wanted.has(tower.file)) continue;
      tower.falling = true;
      tower.goal = 0;
      if (marks.get(tower.file) === DELETED && !instant) {
        tower.kind = DELETED;
        tower.glow = 1;
        this.crumble(tower);
      }
    }
    if (instant) this.towers = this.towers.filter((t) => !t.falling);
    const taken = new Set(this.towers.map((t) => t.lot));
    for (const row of rows) {
      let tower = this.towers.find((t) => t.file === row.key && !t.falling);
      if (!tower) {
        const lot = this.freeLot(row.key, taken);
        if (lot < 0) continue;
        taken.add(lot);
        tower = { file: row.key, lot, height: 0, goal: 0, lines: 0, glow: 0, kind: ADDED, falling: false };
        this.towers.push(tower);
      }
      tower.lines = row.value;
      tower.goal = this.heightOf(row.value);
      if (instant) tower.height = tower.goal;
      else if (row.kind !== undefined) {
        tower.kind = row.kind;
        tower.glow = 1;
      }
    }
  }

  private freeLot(file: number, taken: Set<number>): number {
    const n = this.lots.length;
    const start = Math.floor(noise(file, 21) * n);
    for (let i = 0; i < n; i++) if (!taken.has((start + i) % n)) return (start + i) % n;
    return -1;
  }

  private crumble(tower: Tower): void {
    const lot = this.lots[tower.lot]!;
    const line = this.height - GROUND;
    for (let i = 0; i < tower.height && this.bits.length < MOST_BITS; i++) {
      this.bits.push({
        x: lot.x + Math.random() * lot.width, y: line - Math.random() * tower.height,
        vx: (Math.random() - 0.5) * 34, vy: -Math.random() * 30, life: 0.5 + Math.random() * 0.8,
        colour: Math.random() < 0.5 ? GLOWS[DELETED] : WALLS[tower.file % WALLS.length]!,
      });
    }
  }

  /** Shows the finished city at once, for people who asked for less motion. */
  finish(): void {
    this.step = this.steps.length - 1;
    this.clock = RUN;
    this.build(true);
  }

  point(x: number, y: number): void {
    this.mouse = { x: x / SCALE, y: y / SCALE };
  }
  unpoint(): void {
    this.mouse = undefined;
  }

  get caption(): string {
    const at = this.steps[Math.max(this.step, 0)]!;
    return `${dateText(this.history.frames[at]!)}  commit ${(at + 1).toLocaleString('en')} of ${this.history.frames.length.toLocaleString('en')}`;
  }
  get part(): number {
    return Math.min(this.clock / RUN, 1);
  }

  /** Moves on and draws. Answers the tower under the mouse. */
  draw(seconds: number, running: boolean): Pointed | undefined {
    this.seconds += seconds;
    if (running) {
      this.clock += seconds;
      if (this.clock > RUN + REST) this.clock = 0;
      const step = Math.min(Math.floor((this.clock / RUN) * this.steps.length), this.steps.length - 1);
      if (step !== this.step) {
        this.step = step;
        this.build(false);
      }
    }
    if (this.step < 0) {
      this.step = 0;
      this.build(false);
    }
    const ease = 1 - Math.exp(-seconds * 7);
    for (const t of this.towers) {
      t.height += (t.goal - t.height) * ease;
      t.glow = Math.max(0, t.glow - seconds / 0.9);
    }
    this.towers = this.towers.filter((t) => !t.falling || t.height > 1);
    for (const b of this.bits) {
      b.life -= seconds;
      b.vy += 90 * seconds;
      b.x += b.vx * seconds;
      b.y = Math.min(b.y + b.vy * seconds, this.height - GROUND);
    }
    this.bits = this.bits.filter((b) => b.life > 0);
    return this.paint();
  }

  private paint(): Pointed | undefined {
    const { context: c, width, height } = this;
    c.drawImage(this.backdrop, 0, 0);
    this.paintSky();
    const line = height - GROUND;
    let found: Tower | undefined;
    const order = this.towers.slice().sort((a, b) => Number(this.lots[b.lot]!.back) - Number(this.lots[a.lot]!.back));
    if (this.mouse) {
      for (const t of order) {
        const lot = this.lots[t.lot]!;
        if (!t.falling && this.mouse.x >= lot.x - 1 && this.mouse.x <= lot.x + lot.width && this.mouse.y >= line - t.height - 4 && this.mouse.y <= line) found = t;
      }
    }
    for (const t of order) this.paintTower(t, line, t === found);
    for (const b of this.bits) {
      c.fillStyle = b.colour;
      c.fillRect(Math.round(b.x), Math.round(b.y), 1, 1);
    }
    c.fillStyle = STREET;
    c.fillRect(0, line, width, GROUND);
    c.fillStyle = WALLS[1]!;
    c.fillRect(0, line, width, 1);
    c.fillStyle = LIT;
    for (let x = 4; x < width; x += 16) c.fillRect(x, line + 5, 7, 1);
    if (!found) return undefined;
    const lot = this.lots[found.lot]!;
    return { label: this.history.paths[found.file]!, lines: found.lines, x: lot.x + lot.width / 2, y: line - found.height };
  }

  /** The moon crosses the sky once while the history runs. */
  private paintSky(): void {
    const { context: c, width, height } = this;
    // The words sit in the upper left, or across the top of a phone, so the sky stays clear there.
    const phone = width < 200;
    for (let i = 0; i < width / 4; i++) {
      const sx = Math.floor(noise(i, 31) * width);
      const sy = Math.floor(noise(i, 32) * height * 0.58);
      if (phone ? sy < height * 0.55 && sy > 14 : sx < Math.min(width * 0.6, 270) && sy > 20 && sy < height * 0.54) continue;
      const blink = Math.sin(this.seconds * (0.6 + noise(i, 33)) + i * 9);
      if (blink < -0.55) continue;
      c.fillStyle = blink > 0.8 ? MOON : '#5d8a7c';
      c.fillRect(sx, sy, 1, 1);
    }
    const x = Math.round(width * (0.66 + 0.27 * this.part));
    const y = Math.round(height * ((phone ? 0.66 : 0.25) - (phone ? 0.05 : 0.1) * Math.sin(this.part * Math.PI)));
    const r = phone ? 7 : 12;
    c.fillStyle = MOON;
    for (let dy = -r; dy <= r; dy++) {
      const half = Math.round(Math.sqrt(r * r - dy * dy + r * 0.8));
      c.fillRect(x - half, y + dy, half * 2, 1);
    }
    c.fillStyle = '#b9cdb0';
    c.fillRect(x - 5, y - 4, 4, 3);
    c.fillRect(x + 2, y + 1, 3, 3);
    c.fillRect(x - 3, y + 4, 2, 2);
  }

  private paintTower(t: Tower, line: number, pointed: boolean): void {
    const { context: c } = this;
    const lot = this.lots[t.lot]!;
    const h = Math.round(t.height);
    if (h < 1) return;
    const { x, width: w } = lot;
    const top = line - h;
    const hot = t.glow > 0.05;
    const wall = WALLS[t.file % WALLS.length]!;
    c.fillStyle = lot.back ? '#204840' : wall;
    c.fillRect(x, top, w, h);
    c.fillStyle = 'rgb(0 0 0 / 0.28)';
    c.fillRect(x + w - 2, top, 2, h);
    c.fillStyle = pointed ? MOON : hot ? GLOWS[t.kind] : 'rgb(232 240 216 / 0.22)';
    c.fillRect(x, top, w, 1);
    if (pointed) {
      c.fillRect(x, top, 1, h);
      c.fillRect(x + w - 1, top, 1, h);
    }
    // Roofs
    const roof = Math.floor(noise(t.file, 41) * 4);
    c.fillStyle = lot.back ? '#204840' : wall;
    if (h > 14) {
      if (roof === 0) c.fillRect(x + 2, top - 2, w - 4, 2);
      if (roof === 1) c.fillRect(x + (w >> 1), top - 6, 1, 6);
      if (roof === 2) c.fillRect(x + 2, top - 3, 4, 3);
      if (roof === 1 && Math.sin(this.seconds * 3 + t.file) > 0) {
        c.fillStyle = GLOWS[DELETED];
        c.fillRect(x + (w >> 1), top - 7, 1, 1);
      }
    }
    // Windows. A commit that touches the file switches them all on.
    const columns = Math.floor((w - 3) / 3);
    for (let row = 0; row < Math.floor((h - 4) / 4); row++) {
      for (let col = 0; col < columns; col++) {
        const seed = noise(t.file * 31 + row, col);
        const on = seed < 0.3 || (hot && seed < 0.3 + t.glow * 0.7);
        c.fillStyle = on ? (hot && seed >= 0.3 ? GLOWS[t.kind] : lot.back ? '#a98636' : LIT) : DIM;
        c.fillRect(x + 2 + col * 3, line - 4 - row * 4, 1, 2);
      }
    }
  }
}
