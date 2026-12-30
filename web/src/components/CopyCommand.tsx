import { useEffect, useState } from 'react';

/** A command that copies itself when pressed. */
export default function CopyCommand({ command }: { command: string }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(''), 1600);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = () => navigator.clipboard.writeText(command).then(() => setSaid('Copied'), () => setSaid('Select it to copy'));
  return (
    <div className="command">
      <code><span aria-hidden="true">$ </span>{command}</code>
      <button type="button" className={said === 'Copied' ? 'done' : ''} onClick={copy}><span aria-live="polite">{said || 'Copy'}</span></button>
    </div>
  );
}
