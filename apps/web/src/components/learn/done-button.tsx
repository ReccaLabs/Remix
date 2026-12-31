'use client';

import { cn } from '@remix/ui';
import { CircleCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useLessonProgress } from './lesson-progress';

/** LES-06 — "Mark as done" and its undo. Finishing the video presses it too. */
export function DoneButton() {
  const t = useTranslations('learn.lesson');
  const { done, markDone } = useLessonProgress();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    await markDone(!done).catch(() => setFailed(true));
    setBusy(false);
  }
  return (
    <div className="flex flex-1 flex-col gap-1 sm:flex-none">
      <button
        type="button"
        aria-pressed={done}
        onClick={() => void toggle()}
        className={cn(
          'flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 font-semibold',
          done
            ? 'border-success bg-success-soft text-success-ink'
            : 'border-line-strong bg-surface text-ink hover:bg-canvas',
        )}
      >
        <CircleCheck aria-hidden size={18} />
        {done ? t('done') : t('markDone')}
      </button>
      {failed ? (
        <p role="alert" className="text-danger-ink m-0 text-sm">
          {t('doneFailed')}
        </p>
      ) : null}
    </div>
  );
}
