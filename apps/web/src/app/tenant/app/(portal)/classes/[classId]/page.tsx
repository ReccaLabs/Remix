import type { ClassSummary, MyClassLessonsResponse } from '@remix/types/api';
import { formatLKR } from '@remix/types';
import { buttonClass, EmptyState } from '@remix/ui';
import { ArrowLeft, BookOpen, Lock, LockOpen } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { IntlIsland } from '@/components/intl-island';
import { TuteList, VideoList } from '@/components/learn/class-lessons';
import { MonthTabs } from '@/components/learn/month-tabs';
import { LoadError } from '@/components/portal/load-error';
import { PageBody } from '@/components/shell/page-body';
import { classHref, monthParam, splitLessons } from '@/lib/learn';
import { PORTAL_PATHS } from '@/lib/paths';
import { monthDate } from '@/lib/people';
import { formatSlot, sortedSchedule } from '@/lib/schedule';
import { requireStudent } from '@/server/api';
import { loadClassLessons } from '@/server/learn';
import { portalMetadata } from '@/server/metadata';
import { loadMyClasses } from '@/server/portal';

/**
 * LES-08 — Student Classes 3b (paid month), 3c (locked month) and 3d (desktop). A locked month
 * shows its titles and how to pay; the API sends nothing that plays. Live sessions join in Phase 5.
 */

export const generateMetadata = () => portalMetadata('classes');

export default async function ClassPage({
  params,
  searchParams,
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ classId }, query] = await Promise.all([params, searchParams, requireStudent()]);
  const month = monthParam(query.month);
  const [data, mine, t, format] = await Promise.all([
    loadClassLessons(classId, month),
    loadMyClasses(),
    getTranslations('learn.class'),
    getFormatter(),
  ]);
  if (!data) {
    return (
      <PageBody>
        <LoadError retryHref={classHref(classId, month)} />
      </PageBody>
    );
  }

  const cls = mine.ok ? mine.items.find((c) => c.id === data.classId) : undefined;
  const { videos, tutes } = splitLessons(data.items);
  const current = data.months.find((m) => m.month === data.month);
  const monthName = format.dateTime(monthDate(data.month), { month: 'long' });
  const tabs = [...data.months].reverse().map((m) => {
    const label = format.dateTime(monthDate(m.month), { month: 'short', year: 'numeric' });
    return {
      href: classHref(data.classId, m.month),
      label,
      lockedLabel: m.unlocked ? null : t('monthLocked', { month: label }),
      current: m.month === data.month,
    };
  });
  const locked = current ? !current.unlocked : false;

  return (
    <>
      <div className="bg-brand lg:bg-surface lg:text-ink lg:border-line text-white lg:border-b">
        <div className="mx-auto flex max-w-6xl flex-col px-4 pt-2 lg:px-10 lg:pt-6">
          <Link
            href={PORTAL_PATHS.classes}
            className="lg:text-muted lg:hover:text-ink inline-flex min-h-11 items-center gap-2 self-start text-sm text-white hover:text-white focus-visible:outline-current"
          >
            <ArrowLeft aria-hidden size={18} />
            {t('back')}
          </Link>
          <h1 className="m-0 break-words text-[22px] font-semibold leading-7 tracking-[-0.02em] lg:text-2xl">
            {data.className}
          </h1>
          <ClassLine data={data} cls={cls} />
          <div className="mt-3">
            <MonthTabs label={t('months')} tabs={tabs} />
          </div>
        </div>
      </div>

      <PageBody>
        {locked ? <LockedNotice month={monthName} openCents={current?.openCents ?? null} /> : null}
        {data.items.length === 0 ? (
          <EmptyState
            className="bg-surface border-line rounded-lg border"
            icon={<BookOpen />}
            title={t('emptyTitle', { month: monthName })}
            description={t('emptyBody')}
          />
        ) : (
          <IntlIsland namespaces={['learn']}>
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-5">
              {videos.length > 0 ? <VideoList items={videos} /> : null}
              {tutes.length > 0 ? <TuteList rows={tutes} /> : null}
            </div>
          </IntlIsland>
        )}
      </PageBody>
    </>
  );
}

/** "Kamal Jayasinghe · Sat 8:00 AM · Hall and online · Sinhala medium". */
async function ClassLine({
  data,
  cls,
}: {
  data: MyClassLessonsResponse;
  cls: ClassSummary | undefined;
}) {
  const [t, locale] = await Promise.all([getTranslations('portal'), getLocale()]);
  const parts = [
    data.teacherName ?? t('classes.noTeacher'),
    ...(cls ? sortedSchedule(cls.schedule).map((s) => t('classes.slot', formatSlot(s, locale))) : []),
    ...(cls ? [t(`place.${cls.place}`), t(`medium.${cls.medium}`)] : []),
  ];
  return <p className="lg:text-muted m-0 text-sm opacity-90 lg:opacity-100">{parts.join(' · ')}</p>;
}

/** What is wrong and the one thing to do. The Pay page is a full load: it has its own policy. */
async function LockedNotice({ month, openCents }: { month: string; openCents: number | null }) {
  const t = await getTranslations('learn.class');
  return (
    <div className="border-accent-line bg-accent-tint text-warning-ink flex flex-col gap-3 rounded-lg border p-4 lg:flex-row lg:items-center lg:justify-between">
      <p className="m-0 flex gap-2.5 text-sm">
        <Lock aria-hidden size={18} className="mt-px flex-none" />
        {t(openCents ? 'lockedNotice' : 'noInvoice', { month })}
      </p>
      {openCents ? (
        <a
          href={PORTAL_PATHS.pay}
          className={buttonClass({
            className: 'h-auto min-h-12 flex-none whitespace-normal py-2 text-center lg:whitespace-nowrap',
          })}
        >
          <LockOpen aria-hidden size={18} className="flex-none" />
          {t('pay', { amount: formatLKR(openCents, { exact: openCents % 100 !== 0 }), month })}
        </a>
      ) : null}
    </div>
  );
}
