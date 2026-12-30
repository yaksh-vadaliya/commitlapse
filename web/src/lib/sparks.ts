/** Every pressed button knocks a few pixels loose. */
const COLOURS = ['#ffc145', '#7ee081', '#e8f0d8'];

export function startSparks(): void {
  addEventListener('click', (e) => {
    const button = (e.target as Element).closest?.('button, .button, [role=option]');
    if (!button || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = button.getBoundingClientRect();
    // A key press has no position, so it sparks from the middle.
    const x = e.detail ? e.clientX : box.left + box.width / 2;
    const y = e.detail ? e.clientY : box.top + box.height / 2;
    for (let i = 0; i < 9; i++) {
      const bit = document.createElement('i');
      bit.className = 'spark';
      bit.setAttribute('aria-hidden', 'true');
      bit.style.left = `${x}px`;
      bit.style.top = `${y}px`;
      bit.style.background = COLOURS[i % COLOURS.length]!;
      document.body.append(bit);
      const angle = (i / 9) * Math.PI * 2 + Math.random() * 0.6;
      const far = 24 + Math.random() * 30;
      bit.animate(
        [{ transform: 'translate(0, 0)' }, { transform: `translate(${Math.cos(angle) * far}px, ${Math.sin(angle) * far + 12}px)`, opacity: 0.9 }],
        { duration: 340, easing: 'steps(7)' },
      ).finished.finally(() => bit.remove());
    }
  });
}
