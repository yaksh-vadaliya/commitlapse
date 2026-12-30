import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { History } from '../lib/format';
import { dateText } from '../lib/timeline';

const COLUMN = 6;
const GAP = 3;
const PIXEL = 3;
const HEIGHT = 48;

interface Props {
  history: History | undefined;
  steps: number[];
  step: number;
  text: string;
  onGo: (step: number) => void;
}

/** The slider, drawn over a skyline of how many files changed along the way. */
export default function Activity({ history, steps, step, text, onGo }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [over, setOver] = useState<{ x: number; date: string }>();
  const last = Math.max(steps.length - 1, 0);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(canvas.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current!;
    const ratio = devicePixelRatio || 1;
    element.width = width * ratio;
    element.height = HEIGHT * ratio;
    const c = element.getContext('2d')!;
    c.scale(ratio, ratio);
    const columns = Math.floor((width + GAP) / (COLUMN + GAP));
    if (!history || columns < 1) return;
    const sums = new Float64Array(columns);
    let start = 0;
    steps.forEach((end, i) => {
      const column = Math.min(columns - 1, Math.floor((i / steps.length) * columns));
      sums[column]! += history.frames[end]!.to - history.frames[start]!.from;
      start = end + 1;
    });
    // Square roots keep one huge commit from flattening everything else.
    const most = Math.sqrt(Math.max(...sums, 1));
    const here = last > 0 ? (step / last) * width : 0;
    const styles = getComputedStyle(element);
    const past = styles.getPropertyValue('--mark');
    const next = styles.getPropertyValue('--line');
    sums.forEach((sum, i) => {
      const x = i * (COLUMN + GAP);
      const tall = Math.max(1, Math.round((Math.sqrt(sum) / most) * (HEIGHT / PIXEL))) * PIXEL;
      c.fillStyle = x <= here ? past : next;
      c.fillRect(x, HEIGHT - tall, COLUMN, tall);
    });
  }, [history, steps, step, last, width]);

  return (
    <div
      className="activity"
      onPointerMove={(e) => {
        if (!history) return;
        const box = e.currentTarget.getBoundingClientRect();
        const x = Math.min(Math.max(e.clientX - box.left, 0), box.width);
        setOver({ x, date: dateText(history.frames[steps[Math.round((x / box.width) * last)] ?? 0]!) });
      }}
      onPointerLeave={() => setOver(undefined)}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <input id="position" type="range" min={0} max={last} value={step} aria-label="Position" aria-valuetext={text} onChange={(e) => onGo(Number(e.target.value))} disabled={!history} />
      {over && <output aria-hidden="true" ref={(e) => { if (e) e.style.left = `${Math.min(Math.max(over.x, 50), width - 50)}px`; }}>{over.date}</output>}
    </div>
  );
}
