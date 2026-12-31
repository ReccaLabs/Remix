'use client';

import { useEffect, useState } from 'react';

const MOVE_MS = 5000;
/** Left and top in percent, all over the picture so that no crop leaves it out. */
const PLACES = [
  [4, 10],
  [52, 24],
  [20, 62],
  [48, 78],
  [6, 40],
  [40, 8],
  [54, 52],
  [12, 84],
] as const;

/**
 * LES-06 — the student's number and masked phone, moving over the video. It deters sharing and helps
 * trace a leak; it does not stop a screen recorder (ADR 0010 §4). Clicks go through to the player.
 * With reduced motion it jumps instead of gliding (theme.css), but it still moves.
 */
export function Watermark({ text }: { text: string }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setStep((s) => s + 1), MOVE_MS);
    return () => clearInterval(timer);
  }, []);
  const [left, top] = PLACES[step % PLACES.length] ?? PLACES[0];
  return (
    <span
      aria-hidden
      data-testid="watermark"
      className="video-watermark pointer-events-none absolute z-10 select-none whitespace-nowrap font-mono text-[11px] transition-[left,top] duration-[5000ms] ease-linear sm:text-[15px]"
      style={{ left: `${left}%`, top: `${top}%` }}
    >
      {text}
    </span>
  );
}
