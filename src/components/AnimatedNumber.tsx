import { useEffect, useRef, useState } from 'react';

interface AnimatedNumberProps {
  value: number;
  className?: string;
}

export function AnimatedNumber({ value, className }: AnimatedNumberProps) {
  const [display, setDisplay] = useState(value);
  const currentRef = useRef(value);
  const hasSnappedInitialRef = useRef(value > 0);

  useEffect(() => {
    // Snap immediately on first non-zero server hydration instead of animating from 0
    if (!hasSnappedInitialRef.current && value > 0) {
      hasSnappedInitialRef.current = true;
      currentRef.current = value;
      setDisplay(value);
      return;
    }

    const start = currentRef.current;
    const end = value;
    if (start === end) {
      setDisplay(end);
      return;
    }

    let rafId = 0;
    let startTime: number | null = null;
    const duration = 700;

    const tick = (timestamp: number) => {
      if (startTime === null) startTime = timestamp;
      const elapsed = timestamp - startTime;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = Math.round(start + (end - start) * eased);
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [value]);

  return <span className={className}>{display.toLocaleString()}</span>;
}
