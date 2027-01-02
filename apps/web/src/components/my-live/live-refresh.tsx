'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Asks the server for the page again when something on it is due to change, and when the student
 * comes back to it (from Zoom, or after the phone slept).
 */
export function LiveRefresh({ afterMs, stamp }: { afterMs: number | null; stamp: number }) {
  const router = useRouter();

  useEffect(() => {
    if (afterMs === null) return;
    const timer = setTimeout(() => router.refresh(), Math.min(afterMs, 3_600_000));
    return () => clearTimeout(timer);
  }, [afterMs, stamp, router]);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') router.refresh();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [router]);

  return null;
}
