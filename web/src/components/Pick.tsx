import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

interface Props<T extends string | number> {
  id: string;
  label: string;
  value: T;
  options: { value: T; text: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}

/**
 * A dropdown that can be animated, which a browser's own can't. It keeps the usual behaviour:
 * arrows, Home, End, Enter, Escape, and typing the first letter.
 */
export default function Pick<T extends string | number>({ id, label, value, options, onChange, disabled }: Props<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const name = useId();
  const chosen = Math.max(options.findIndex((o) => o.value === value), 0);

  const show = () => {
    setActive(chosen);
    setOpen(true);
  };
  const choose = (i: number) => {
    setOpen(false);
    if (options[i] && i !== chosen) onChange(options[i].value);
  };

  useLayoutEffect(() => {
    if (!open) return setUp(false);
    const box = root.current!.getBoundingClientRect();
    const tall = list.current!.offsetHeight + 12;
    setUp(box.bottom + tall > innerHeight && box.top > tall);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current!.contains(e.target as Node)) setOpen(false);
    };
    addEventListener('pointerdown', outside);
    return () => removeEventListener('pointerdown', outside);
  }, [open]);

  const press = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const { key } = e;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        e.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    const moves: Record<string, number> = { ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last };
    if (key in moves) setActive(moves[key]!);
    else if (key === 'Enter' || key === ' ') choose(active);
    else if (key === 'Escape') setOpen(false);
    else if (key === 'Tab') return setOpen(false);
    else if (key.length === 1) {
      const starts = (i: number) => options[i % options.length]!.text.toLowerCase().startsWith(key.toLowerCase());
      for (let i = 1; i <= options.length; i++) if (starts(active + i)) { setActive((active + i) % options.length); break; }
    } else return;
    e.preventDefault();
  };

  return (
    <div className="pick" ref={root}>
      <span id={`${name}label`}>{label}</span>
      <div className={open ? (up ? 'box open up' : 'box open') : 'box'}>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={`${name}list`}
          aria-labelledby={`${name}label ${id}`}
          aria-activedescendant={open ? `${name}${active}` : undefined}
          disabled={disabled}
          onClick={() => (open ? setOpen(false) : show())}
          onKeyDown={press}
          onBlur={() => setOpen(false)}
        >
          <span key={String(value)}>{options[chosen]!.text}</span>
        </button>
        {open && (
          <ul ref={list} id={`${name}list`} role="listbox" aria-labelledby={`${name}label`}>
            {options.map((o, i) => (
              <li
                key={o.value}
                id={`${name}${i}`}
                role="option"
                aria-selected={i === chosen}
                className={i === active ? 'active' : ''}
                onPointerMove={() => setActive(i)}
                // Keeps the focus on the button, whose loss would close the list first.
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                {o.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
