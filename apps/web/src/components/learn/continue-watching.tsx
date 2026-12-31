import type { ContinueWatching } from '@remix/types/api';
import { Play } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { lessonHref, minutes, watchedPercent } from '@/lib/learn';
import { monthDate } from '@/lib/people';
import { ProgressBar } from './progress-bar';

/**
 * LES-09 — Student Home 2a/2b "Continue watching": the video they stopped in the middle of. A plain
 * link, because a lesson needs a full page load (`lessonHref`).
 */
export async function ContinueWatchingCard({
  item,
}: {
  item: NonNullable<ContinueWatching['item']>;
}) {
  const [t, format] = await Promise.all([getTranslations('learn.home'), getFormatter()]);
  const at = minutes(item.positionSec);
  const percent = watchedPercent(item.positionSec, item.durationSec);
  const line = {
    at,
    name: item.className,
    month: format.dateTime(monthDate(item.month), { month: 'short', year: 'numeric' }),
  };
  const total = item.durationSec ? minutes(item.durationSec) : null;
  return (
    <section aria-labelledby="continue-heading" className="flex flex-col gap-1 lg:max-w-2xl">
      <h2 id="continue-heading" className="m-0 flex min-h-11 items-center text-base font-semibold">
        {t('continue')}
      </h2>
      <a
        href={lessonHref(item.lessonId)}
        className="bg-surface border-line text-ink hover:text-ink hover:border-line-strong flex items-center gap-4 rounded-lg border p-4 hover:no-underline"
      >
        <span
          aria-hidden
          className="bg-night flex size-14 flex-none items-center justify-center rounded-md text-white"
        >
          <Play size={22} fill="currentColor" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="break-words font-semibold">{item.title}</span>
          <span className="text-muted text-[13px]">
            {total === null ? t('lineNoLength', line) : t('line', { ...line, total })}
          </span>
          {percent === null || total === null ? null : (
            <ProgressBar
              percent={percent}
              label={t('progressLabel', { at, total })}
              className="mt-1 w-full"
            />
          )}
        </span>
      </a>
    </section>
  );
}
