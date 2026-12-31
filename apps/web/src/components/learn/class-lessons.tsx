import type { MyLessonSummary } from '@remix/types/api';
import { cn, StatusBadge } from '@remix/ui';
import { Check, FileText, Lock, Play } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { lessonHref, lessonState, minutes, watchedPercent, type TuteRow } from '@/lib/learn';
import { fileSize } from '@/lib/lessons';
import { ProgressBar } from './progress-bar';
import { TuteDownload } from './tute-download';

/** Student Classes 3b–3d: the lessons and tutes of one month (LES-08). */

const DAY = { weekday: 'short', day: 'numeric', month: 'short' } as const;

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1">
      <h2 id={id} className="m-0 flex min-h-11 items-center text-base font-semibold">
        {title}
      </h2>
      <ul className="bg-surface border-line m-0 list-none overflow-hidden rounded-lg border p-0">
        {children}
      </ul>
    </section>
  );
}
const ROW = 'border-line-soft border-b last:border-b-0';

export async function VideoList({ items }: { items: readonly MyLessonSummary[] }) {
  const t = await getTranslations('learn.class');
  return (
    <Card id="videos-heading" title={t('videos', { count: items.length })}>
      {items.map((item) => (
        <li key={item.id} className={ROW}>
          <VideoRow item={item} />
        </li>
      ))}
    </Card>
  );
}

async function VideoRow({ item }: { item: MyLessonSummary }) {
  const [t, format] = await Promise.all([getTranslations('learn.row'), getFormatter()]);
  const state = lessonState(item);
  const total = item.durationSec ? minutes(item.durationSec) : null;
  const at = minutes(item.progress?.positionSec ?? 0);
  const percent = watchedPercent(item.progress?.positionSec ?? 0, item.durationSec);
  const showBar = state === 'started' && total !== null && percent !== null;
  const words = {
    locked: t('locked'),
    new: t('new'),
    started: t('started'),
    done: t('watched'),
  }[state];
  const meta =
    state === 'locked'
      ? [format.dateTime(new Date(item.releaseAt), DAY), words]
      : [...(total === null ? [] : [t('minutes', { minutes: total })]), words];

  const Icon = state === 'locked' ? Lock : state === 'done' ? Check : Play;
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          'flex size-9 flex-none items-center justify-center rounded-full',
          state === 'locked' && 'bg-canvas text-muted',
          state === 'done' && 'bg-success-soft text-success-ink',
          state === 'started' && 'bg-brand text-white',
          state === 'new' && 'border-line-strong text-ink-2 border',
        )}
      >
        <Icon size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('break-words font-medium', state === 'locked' && 'text-ink-2')}>
          {item.title}
        </span>
        {showBar ? (
          <span className="flex items-center gap-2">
            <ProgressBar
              percent={percent}
              label={t('progressLabel', { at, total })}
              className="max-w-64 flex-1"
            />
            <span className="text-muted tabular text-[13px]">{t('progress', { at, total })}</span>
          </span>
        ) : (
          <span className="text-muted text-[13px]">{meta.join(' · ')}</span>
        )}
      </span>
      {item.access === 'free' ? <StatusBadge tone="info">{t('free')}</StatusBadge> : null}
    </>
  );
  const box = 'flex min-h-16 items-center gap-3 px-3.5 py-2.5';
  return state === 'locked' ? (
    <div className={box}>{body}</div>
  ) : (
    // A plain link: a lesson needs a full page load (lib/learn.ts).
    <a
      href={lessonHref(item.id)}
      className={cn(
        box,
        'text-ink hover:bg-canvas hover:text-ink hover:no-underline focus-visible:-outline-offset-2',
        state === 'started' && 'bg-brand-soft',
      )}
    >
      {body}
    </a>
  );
}

export async function TuteList({ rows }: { rows: readonly TuteRow[] }) {
  const [t, row] = await Promise.all([
    getTranslations('learn.class'),
    getTranslations('learn.row'),
  ]);
  return (
    <Card id="tutes-heading" title={t('tutes', { count: rows.length })}>
      {rows.map((tute) => (
        <li key={tute.lessonId} className={cn(ROW, 'flex items-center gap-1 pl-3.5')}>
          {tute.file ? (
            <>
              <FileText aria-hidden size={20} className="text-warning-ink flex-none" />
              <TuteDownload
                lessonId={tute.lessonId}
                name={tute.file.name}
                title={tute.own ? tute.title : undefined}
                size={[
                  row('pdfSize', sizeOf(tute.file.sizeBytes)),
                  ...(tute.own ? [] : [row('withLesson', { title: tute.title })]),
                ].join(' · ')}
              />
              {tute.own ? (
                <a
                  href={lessonHref(tute.lessonId)}
                  aria-label={row('notesNamed', { title: tute.title })}
                  className="flex min-h-11 flex-none items-center px-3.5 text-sm font-medium"
                >
                  {row('notes')}
                </a>
              ) : null}
            </>
          ) : (
            <div className="flex min-h-14 w-full items-center gap-3 pr-3.5">
              <Lock aria-hidden size={18} className="text-muted flex-none" />
              <span className="text-ink-2 min-w-0 flex-1 break-words font-medium">{tute.title}</span>
              <span className="text-muted text-[13px]">
                {row('pdf')} · {row('locked')}
              </span>
            </div>
          )}
        </li>
      ))}
    </Card>
  );
}

/** `pdfSize` arguments, for the class page and the lesson page. */
export const sizeOf = (bytes: number) => {
  const { value, unit } = fileSize(bytes);
  return { size: value, unit };
};
