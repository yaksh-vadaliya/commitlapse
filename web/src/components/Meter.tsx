const BLOCKS = 20;

/** A bar of blocks. With no known amount, a few blocks run along it. */
export default function Meter({ label, part }: { label: string; part: number | null }) {
  const lit = part === null ? 0 : Math.round(part * BLOCKS);
  return (
    <div className={part === null ? 'meter searching' : 'meter'}>
      <span>{label}{part === null ? '' : ` ${Math.round(part * 100)}%`}</span>
      <div aria-hidden="true">{Array.from({ length: BLOCKS }, (_, i) => <i key={i} className={i < lit ? 'lit' : ''} />)}</div>
    </div>
  );
}
