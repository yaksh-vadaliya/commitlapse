import { useEffect, useRef, useState } from 'react';
import { download } from '../lib/download';
import { readHistory } from '../lib/format';
import { SCALE, Skyline } from '../lib/skyline';

/** The city behind the hero. It stops when it is scrolled away or the page is hidden. */
export default function City({ file, name }: { file: string; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const caption = useRef<HTMLSpanElement>(null);
  const flag = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(false);
  const [sign, setSign] = useState<{ label: string; lines: number }>();
  const live = useRef(paused);
  live.current = paused;

  useEffect(() => {
    const element = canvas.current!;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let gone = false;
    let request = 0;
    let clean = () => {};
    void (async () => {
      const history = await readHistory(await download(file));
      if (gone) return;
      const city = new Skyline(element, history);
      let before = 0;
      let visible = true;
      let last = '';
      const frame = (now: number) => {
        request = visible ? requestAnimationFrame(frame) : 0;
        const seconds = before ? Math.min((now - before) / 1000, 0.1) : 0.016;
        before = now;
        const pointed = city.draw(seconds, !live.current);
        if (caption.current) caption.current.textContent = city.caption;
        const key = pointed ? `${pointed.label} ${pointed.lines}` : '';
        if (key !== last) {
          last = key;
          setSign(pointed && { label: pointed.label, lines: pointed.lines });
        }
        if (pointed && flag.current) {
          const half = flag.current.offsetWidth / 2 + 12;
          flag.current.style.left = `${Math.min(Math.max(pointed.x * SCALE, half), element.clientWidth - half)}px`;
          flag.current.style.top = `${pointed.y * SCALE - 14}px`;
        }
      };
      // Resizing wipes a canvas, so draw at once instead of showing a black frame.
      const fit = () => {
        city.resize(element.clientWidth, element.clientHeight);
        city.draw(0, false);
        if (caption.current) caption.current.textContent = city.caption;
      };
      fit();
      if (still) {
        // The finished city, standing still. Resume plays it for anyone who wants that.
        setPaused(true);
        live.current = true;
        city.finish();
        city.draw(0, false);
      }
      const size = new ResizeObserver(fit);
      size.observe(element);
      const seen = new IntersectionObserver(([entry]) => {
        visible = entry!.isIntersecting;
        before = 0;
        if (visible && !request) request = requestAnimationFrame(frame);
      });
      seen.observe(element);
      const move = (e: PointerEvent) => {
        const box = element.getBoundingClientRect();
        city.point(e.clientX - box.left, e.clientY - box.top);
      };
      const leave = () => city.unpoint();
      const hero = element.closest('section')!;
      hero.addEventListener('pointermove', move);
      hero.addEventListener('pointerleave', leave);
      clean = () => {
        size.disconnect();
        seen.disconnect();
        hero.removeEventListener('pointermove', move);
        hero.removeEventListener('pointerleave', leave);
      };
      setReady(true);
      // Without the file the hero still reads well, so a failure stays quiet.
    })().catch(() => {});
    return () => {
      gone = true;
      cancelAnimationFrame(request);
      clean();
    };
  }, [file]);

  return (
    <>
      <canvas ref={canvas} className={ready ? 'city up' : 'city'} role="img" aria-label={`The history of ${name} as a city at night. Each tower is a file, as tall as it has lines.`} />
      {sign && <div ref={flag} className="flag" aria-hidden="true">{sign.label}<b>{sign.lines.toLocaleString('en')} lines</b></div>}
      {ready && (
        <div className="plaque">
          <p><b>{name}</b> <span ref={caption} /></p>
          <button type="button" onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
        </div>
      )}
    </>
  );
}
