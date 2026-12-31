'use client';

import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { UploadItem, UploadManager } from '@/lib/uploads/upload-manager';
import { UploadRow } from './upload-row';
import { useUploads } from './uploads-provider';

/** Running uploads, on every admin page: above the phone tab bar, bottom right on a computer. */
export function UploadTray() {
  const { manager, items } = useUploads();
  return items.length > 0 ? <Tray manager={manager} items={items} /> : null;
}

/** Starts closed on a phone, where it would cover half the page; its title says enough. */
function Tray({ manager, items }: { manager: UploadManager; items: readonly UploadItem[] }) {
  const t = useTranslations('uploads');
  const [open, setOpen] = useState(() => window.matchMedia?.('(min-width: 640px)').matches ?? true);
  const total = items.reduce((sum, i) => sum + i.sizeBytes, 0);
  const sent = items.reduce((sum, i) => sum + i.sentBytes, 0);
  const state = items.some((i) => i.state === 'failed')
    ? t('state.failed')
    : manager.active
      ? `${total ? Math.floor((sent / total) * 100) : 0}%`
      : t('state.done');
  return (
    <aside
      aria-label={t('region')}
      className="bg-surface border-line shadow-float fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 rounded-lg border sm:left-auto sm:w-96 lg:bottom-4"
    >
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 font-semibold">
          <span className="flex-1">{t('title', { count: items.length })}</span>
          <span className="text-muted text-sm font-medium tabular-nums">{state}</span>
          <ChevronDown aria-hidden size={18} className="flex-none group-open:rotate-180" />
        </summary>
        <ul className="border-line divide-line m-0 max-h-[40dvh] list-none divide-y overflow-y-auto border-t p-0">
          {items.map((item) => (
            <li key={item.id} className="px-4 py-3">
              <UploadRow item={item} manager={manager} />
            </li>
          ))}
        </ul>
        {manager.active ? (
          <p className="border-line text-muted m-0 border-t px-4 py-2.5 text-sm">{t('keepOpen')}</p>
        ) : null}
      </details>
    </aside>
  );
}
