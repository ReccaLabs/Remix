'use client';

import { cn } from '@remix/ui';
import { Lock } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef } from 'react';

export interface MonthTab {
  href: string;
  label: string;
  /** Spoken instead of the label when the month is not paid. The lock says it to the eye. */
  lockedLabel: string | null;
  current: boolean;
}

/**
 * LES-08 — the months of a class, oldest first (3b, 3d). They are links: each month has its own
 * address. The row scrolls sideways, so the chosen month is brought into view.
 */
export function MonthTabs({ label, tabs }: { label: string; tabs: readonly MonthTab[] }) {
  const row = useRef<HTMLUListElement>(null);
  const chosen = tabs.find((tab) => tab.current)?.href;
  useEffect(() => {
    const tab = row.current?.querySelector<HTMLElement>('[aria-current]')?.parentElement;
    if (!row.current || !tab) return;
    // Not scrollIntoView: that could also move the page.
    row.current.scrollLeft = tab.offsetLeft - (row.current.clientWidth - tab.offsetWidth) / 2;
  }, [chosen]);
  return (
    <nav aria-label={label}>
      <ul ref={row} className="relative m-0 flex list-none overflow-x-auto p-0">
        {tabs.map((tab) => (
          <li key={tab.href} className="flex-none">
            <Link
              href={tab.href}
              aria-current={tab.current ? 'page' : undefined}
              aria-label={tab.lockedLabel ?? undefined}
              className={cn(
                'flex min-h-12 items-center gap-1.5 border-b-2 px-4 font-medium text-white hover:text-white hover:no-underline focus-visible:-outline-offset-4 focus-visible:outline-current',
                tab.current
                  ? 'lg:border-brand lg:text-ink lg:hover:text-ink border-white font-semibold'
                  : 'lg:text-muted lg:hover:text-ink border-transparent',
              )}
            >
              {tab.label}
              {tab.lockedLabel ? <Lock aria-hidden size={14} /> : null}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
