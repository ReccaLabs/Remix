import { formatLKR } from '@remix/types';
import type { MyClassLessonsResponse, MyLesson, MyLessonSummary } from '@remix/types/api';
import { cn } from '@remix/ui';
import { CircleCheck, CirclePlay, FileText, Gift, Lock, ShieldCheck } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import { lessonHref, lessonState, minutes } from '@/lib/learn';
import { monthDate } from '@/lib/people';
import { sizeOf } from './class-lessons';
import { DoneButton } from './done-button';
import { LessonProgressProvider } from './lesson-progress';
import { TuteDownload } from './tute-download';
import { VideoPlayer } from './video-player';
import { YoutubePlayer } from './youtube-player';

const DAY = { weekday: 'short', day: 'numeric', month: 'short' } as const;

/** Lesson Player 4a (desktop), 4b (phone), 4c (free preview); LES-06/07/09. */
export async function LessonView({
  lesson,
  month,
  instituteName,
}: {
  lesson: MyLesson;
  /** The other lessons of the month; null for a class the student is not in. */
  month: MyClassLessonsResponse | null;
  instituteName: string;
}) {
  const [t, row, format] = await Promise.all([
    getTranslations('learn.lesson'),
    getTranslations('learn.row'),
    getFormatter(),
  ]);
  const own = month?.items.find((item) => item.id === lesson.id);
  const line = [
    ...(own ? [format.dateTime(new Date(own.releaseAt), { ...DAY, year: 'numeric' })] : []),
    ...(lesson.teacherName ? [lesson.teacherName] : []),
    ...(lesson.durationSec ? [row('minutes', { minutes: minutes(lesson.durationSec) })] : []),
  ];
  const preview = lesson.access === 'free' && !lesson.enrolled;
  return (
    <LessonProgressProvider lessonId={lesson.id} progress={lesson.progress}>
      <div
        className={cn(
          'flex-1',
          month && 'lg:grid lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_380px]',
        )}
      >
        <div className={cn('flex min-w-0 flex-col lg:p-6', !month && 'mx-auto w-full max-w-5xl')}>
          {lesson.source === 'video' ? (
            <VideoPlayer
              lessonId={lesson.id}
              title={lesson.title}
              durationSec={lesson.durationSec}
              progress={lesson.progress}
            />
          ) : lesson.source === 'youtube' && lesson.youtubeId ? (
            <YoutubePlayer videoId={lesson.youtubeId} title={lesson.title} />
          ) : null}

          <div className="flex flex-col gap-4 px-4 py-4 lg:px-0 lg:pb-0 lg:pt-5">
            {preview ? (
              <p className="bg-info-soft text-info-ink m-0 flex items-center gap-2.5 rounded-md px-3.5 py-2.5 font-medium">
                <Gift aria-hidden size={18} className="flex-none" />
                {t('free')}
              </p>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 flex-col gap-0.5">
                <h1 className="m-0 break-words text-xl font-semibold leading-7 tracking-[-0.02em] lg:text-[22px]">
                  {lesson.title}
                </h1>
                <p className="text-muted m-0 text-sm">{line.join(' · ')}</p>
              </div>
              <DoneButton />
            </div>

            <div
              className={cn(
                'grid items-start gap-4',
                lesson.tute && lesson.notes && 'xl:grid-cols-[minmax(0,1fr)_300px]',
              )}
            >
              {lesson.notes ? (
                <section aria-labelledby="notes-heading" className="min-w-0">
                  <h2 id="notes-heading" className="m-0 mb-1 text-sm font-semibold">
                    {t('notes')}
                  </h2>
                  <p className="text-ink-2 m-0 whitespace-pre-line break-words">{lesson.notes}</p>
                </section>
              ) : null}
              {lesson.tute ? (
                <section aria-labelledby="tute-heading" className="min-w-0 xl:max-w-md">
                  <h2 id="tute-heading" className="sr-only">
                    {t('tute')}
                  </h2>
                  <div className="bg-surface border-line flex items-center rounded-md border pl-3.5">
                    <FileText aria-hidden size={20} className="text-warning-ink flex-none" />
                    <TuteDownload
                      lessonId={lesson.id}
                      name={lesson.tute.name}
                      size={row('pdfSize', sizeOf(lesson.tute.sizeBytes))}
                    />
                  </div>
                </section>
              ) : null}
            </div>
            {lesson.source === 'video' ? (
              <p className="text-muted m-0 flex items-center gap-2 text-[13px]">
                <ShieldCheck aria-hidden size={16} className="flex-none" />
                {t('protected')}
              </p>
            ) : null}
            {preview ? <JoinCard lesson={lesson} instituteName={instituteName} /> : null}
          </div>
        </div>
        {month ? <MonthList month={month} lesson={lesson} /> : null}
      </div>
    </LessonProgressProvider>
  );
}

/** 4c. Students cannot enrol themselves, so this says who can. */
async function JoinCard({ lesson, instituteName }: { lesson: MyLesson; instituteName: string }) {
  const t = await getTranslations('learn.lesson');
  const fee = formatLKR(lesson.feeCents, { exact: lesson.feeCents % 100 !== 0 });
  return (
    <section
      aria-labelledby="join-heading"
      className="bg-surface border-line flex flex-col gap-1.5 rounded-lg border p-4"
    >
      <h2 id="join-heading" className="m-0 text-base font-semibold">
        {t('joinTitle')}
      </h2>
      <p className="text-muted m-0 text-sm">{t('joinFee', { name: lesson.className, fee })}</p>
      <p className="m-0">{t('joinHow', { institute: instituteName })}</p>
    </section>
  );
}

async function MonthList({ month, lesson }: { month: MyClassLessonsResponse; lesson: MyLesson }) {
  const [t, format] = await Promise.all([getTranslations('learn.lesson'), getFormatter()]);
  return (
    <section
      aria-labelledby="month-heading"
      className="lg:bg-surface lg:border-line flex flex-col px-4 pb-6 lg:border-l lg:px-0"
    >
      <div className="lg:border-line-soft flex flex-col py-3 lg:border-b lg:p-5">
        <h2 id="month-heading" className="m-0 text-base font-semibold lg:text-sm">
          {t('month', {
            month: format.dateTime(monthDate(month.month), { month: 'long', year: 'numeric' }),
            count: month.items.length,
          })}
        </h2>
        <p className="text-muted m-0 text-[13px]">{month.className}</p>
      </div>
      <ul className="bg-surface border-line m-0 list-none overflow-hidden rounded-lg border p-0 lg:rounded-none lg:border-0">
        {month.items.map((item) => (
          <li key={item.id} className="border-line-soft border-b last:border-b-0 lg:last:border-b">
            <MonthRow item={item} current={item.id === lesson.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}

async function MonthRow({ item, current }: { item: MyLessonSummary; current: boolean }) {
  const [t, row, format] = await Promise.all([
    getTranslations('learn.lesson'),
    getTranslations('learn.row'),
    getFormatter(),
  ]);
  const state = lessonState(item);
  const total = item.durationSec ? minutes(item.durationSec) : null;
  const position = item.progress?.positionSec ?? 0;
  const meta = current
    ? total !== null && state === 'started' && position > 0
      ? t('nowPlayingAt', { at: minutes(position), total })
      : t('nowPlaying')
    : [
        item.source === 'pdf'
          ? row('pdf')
          : total === null
            ? null
            : row('minutes', { minutes: total }),
        format.dateTime(new Date(item.releaseAt), DAY),
        state === 'locked' ? row('locked') : state === 'done' ? row('watched') : null,
      ]
        .filter((part) => part !== null)
        .join(' · ');
  const Icon =
    state === 'locked'
      ? Lock
      : state === 'done'
        ? CircleCheck
        : item.source === 'pdf'
          ? FileText
          : CirclePlay;
  const body = (
    <>
      <Icon
        aria-hidden
        size={18}
        className={cn(
          'mt-0.5 flex-none',
          state === 'done' ? 'text-success-ink' : current ? 'text-brand' : 'text-muted',
        )}
      />
      <span className="flex min-w-0 flex-col">
        <span className={cn('break-words', current ? 'font-semibold' : 'font-medium')}>
          {item.title}
        </span>
        <span className="text-muted text-[13px]">{meta}</span>
      </span>
    </>
  );
  const box = 'flex min-h-14 items-start gap-3 border-l-[3px] px-3.5 py-3 lg:px-4';
  if (state === 'locked' && !current)
    return <div className={cn(box, 'border-transparent')}>{body}</div>;
  return (
    <a
      href={lessonHref(item.id)}
      aria-current={current ? 'page' : undefined}
      className={cn(
        box,
        'text-ink hover:text-ink hover:no-underline focus-visible:-outline-offset-2',
        current ? 'border-brand bg-brand-soft' : 'hover:bg-canvas border-transparent',
      )}
    >
      {body}
    </a>
  );
}
