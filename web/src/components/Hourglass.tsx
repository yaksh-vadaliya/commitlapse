const SHAPE = [
  '#############',
  '.###########.',
  '..#       #..',
  '..#       #..',
  '..#       #..',
  '..#       #..',
  '...#     #...',
  '....#   #....',
  '.....# #.....',
  '....#   #....',
  '...#     #...',
  '..#       #..',
  '..#       #..',
  '..#       #..',
  '..#       #..',
  '.###########.',
  '#############',
];
const NECK = 8;

type Cell = [x: number, y: number];
const cells = (mark: string): Cell[] => SHAPE.flatMap((row, y) => [...row].flatMap((c, x) => (c === mark ? [[x, y] as Cell] : [])));
const glass = cells('#');
/** Sand settles from the lowest row up, and from the middle out. */
const settle = (a: Cell, b: Cell) => b[1] - a[1] || Math.abs(a[0] - 6) - Math.abs(b[0] - 6);
const upper = cells(' ').filter(([, y]) => y <= NECK).sort(settle);
const lower = cells(' ').filter(([, y]) => y > NECK).sort(settle);

/** The sand shows how much of the replay has run. It turns over when a replay starts again. */
export default function Hourglass({ part, running, turns }: { part: number; running: boolean; turns: number }) {
  const sand = [...upper.slice(0, Math.ceil((1 - part) * upper.length)), ...lower.slice(0, Math.floor(part * lower.length))];
  return (
    <svg key={turns} className={turns > 0 ? 'hourglass turned' : 'hourglass'} viewBox="0 0 13 17" shapeRendering="crispEdges" aria-hidden="true">
      {glass.map(([x, y]) => <rect key={`${x} ${y}`} x={x} y={y} width="1.02" height="1.02" className={y < 2 || y > 14 ? 'wood' : 'glass'} />)}
      {sand.map(([x, y]) => <rect key={`${x} ${y}`} x={x} y={y} width="1.02" height="1.02" className="sand" />)}
      {running && part < 0.97 && <rect x="6" y="9" width="1" height="1" className="sand grain" />}
    </svg>
  );
}
