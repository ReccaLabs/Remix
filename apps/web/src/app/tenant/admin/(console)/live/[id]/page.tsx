import { can } from '@remix/types';
import { buttonClass, EmptyState } from '@remix/ui';
import { ArrowLeft, CircleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { FormAlert } from '@/components/form-alert';
import { LiveStatusBadge } from '@/components/live/live-list';
import { CancelButton, ChangeButton, StartButton } from '@/components/live/session-actions';
import { PeopleIsland } from '@/components/people/people-island';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { ADMIN_PATHS } from '@/lib/paths';
import { requireStaff } from '@/server/api';
import { loadLive, loadLiveSession } from '@/server/live';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('live.meta');
  return { title: t('title'), robots: { index: false, follow: false } };
}

const CARD = 'border-line bg-surface flex flex-col items-start gap-3 rounded-lg border p-4 lg:p-6';

/** LIV-02/03 — one live class: start it, change its time, or cancel it. */
export default async function LiveSessionPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireStaff();
  if (!can(session.user.roles, 'live.read')) notFound();
  const { id } = await params;
  const t = await getTranslations('live');
  const format = await getFormatter();
  // The list carries the connection and the seats of the Zoom plan.
  const [result, list] = await Promise.all([loadLiveSession(id), loadLive('this_week')]);
  const back = (
    <Link href={ADMIN_PATHS.live} className={buttonClass({ variant: 'ghost' })}>
      <ArrowLeft aria-hidden="true" size={18} />
      {t('detail.back')}
    </Link>
  );
  if (!result.ok)
    return (
      <PageBody width="admin">
        <div>{back}</div>
        <EmptyState
          icon={<CircleAlert />}
          title={t('loadError.title')}
          description={t('loadError.body')}
        />
      </PageBody>
    );

  const item = result.data;
  const now = new Date();
  const write = can(session.user.roles, 'live.write');
  const over = item.state === 'ended' || item.state === 'cancelled';
  const capacity = list.ok ? list.data.capacity : null;
  const when = format.dateTime(new Date(item.startsAt), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  const duration = t('duration', {
    hours: Math.floor(item.durationMinutes / 60),
    minutes: item.durationMinutes % 60,
  });
  const meeting =
    item.meeting === 'pending' &&
    new Date(item.startsAt).getTime() - now.getTime() <= 14 * 86_400_000
      ? 'pendingSoon'
      : item.meeting;

  return (
    <PageBody width="admin">
      <div>{back}</div>
      <div className="flex flex-col items-start gap-2">
        <PageTitle
          title={item.className}
          subtitle={[when, duration, ...(item.repeats ? [t('weekly')] : [])].join(' · ')}
        />
        <LiveStatusBadge item={item} now={now} />
        {!over ? <p className="m-0 text-sm text-muted">{t(`meeting.${meeting}`)}</p> : null}
      </div>

      <div className="flex max-w-2xl flex-col gap-4">
        <section aria-labelledby="invited-title" className={CARD}>
          <h2 id="invited-title" className="m-0 text-base font-semibold">
            {t('detail.invitedTitle')}
          </h2>
          <p className="m-0 text-2xl font-semibold tabular-nums">{item.invited}</p>
          <p className="m-0 text-sm text-muted">{t('detail.invitedBody')}</p>
          {!over && capacity !== null && item.invited > capacity ? (
            <FormAlert>{t('detail.capacity', { invited: item.invited, capacity })}</FormAlert>
          ) : null}
        </section>

        {item.state === 'cancelled' ? <p className="m-0">{t('detail.cancelledBody')}</p> : null}
        {item.state === 'ended' ? <p className="m-0">{t('detail.endedBody')}</p> : null}

        {write && !over ? (
          <PeopleIsland namespaces={['live']}>
            <section aria-labelledby="start-title" className={CARD}>
              <h2 id="start-title" className="m-0 text-base font-semibold">
                {t('detail.startTitle')}
              </h2>
              <p className="m-0 text-sm text-muted">{t('detail.startBody')}</p>
              <StartButton id={item.id} />
            </section>
            <div className="flex flex-wrap gap-2">
              {item.state === 'scheduled' ? (
                <ChangeButton
                  id={item.id}
                  startsAt={item.startsAt}
                  durationMinutes={item.durationMinutes}
                />
              ) : null}
              <CancelButton id={item.id} repeats={item.repeats} />
            </div>
          </PeopleIsland>
        ) : null}
      </div>
    </PageBody>
  );
}
