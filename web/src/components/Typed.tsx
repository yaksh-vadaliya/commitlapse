import { useEffect, useState } from 'react';

/** Types its text out, like a terminal. Screen readers get it whole. */
export default function Typed({ text }: { text: string }) {
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setShown(text.length);
    setShown(0);
    const timer = setInterval(() => setShown((n) => (n >= text.length ? (clearInterval(timer), n) : n + 2)), 24);
    return () => clearInterval(timer);
  }, [text]);
  return (
    <>
      <span className="unseen">{text}</span>
      <span aria-hidden="true">{text.slice(0, shown)}<i className="caret" /></span>
    </>
  );
}
