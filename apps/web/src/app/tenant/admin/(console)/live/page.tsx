import { can } from '@remix/types';
import type { ListLiveResponse, LiveRange, ZoomConnection } from '@remix/types/api';
import { buttonClass, EmptyState, StatusBadge } from '@remix/ui';
import { CircleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ConnectZoomButton } from '@/components/live/connect-zoom-button';
import { LiveList, LiveTabs } from '@/components/live/live-list';
import { ScheduleDialog } from '@/components/live/schedule-dialog';
import { ZoomExplainer } from '@/components/live/zoom-explainer';
import { PeopleIsland } from '@/components/people/people-island';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { colomboDate, parseClassesQuery } from '@/lib/classes';
import { liveHref, parsePage, parseRange } from '@/lib/live';
import { ADMIN_PATHS } from '@/lib/paths';
import { requireStaff } from '@/server/api';
import { loadClasses } from '@/server/classes';
import { loadLive } from '@/server/live';
import { loadZoom } from '@/server/settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('live.meta');
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** LIV-02 — the institute's live classes (10a before Zoom is connected, 10b and 10e after). */
export default async function LivePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireStaff();
  if (!can(session.user.roles, 'live.read')) notFound();
  const params = await searchParams;
  const range = parseRange(params.range);
  const page = parsePage(params.page);
  const t = await getTranslations('live');
  const owner = can(session.user.roles, 'settings.manage');
  const [list, zoom] = await Promise.all([
    loadLive(range, page),
    // Only the owner may read the connection itself (its address, and whether it can be made).
    owner ? loadZoom() : null,
  ]);

  if (!list.ok)
    return (
      <PageBody width="admin">
        <PageTitle title={t('title')} subtitle={t('subtitle')} />
        <EmptyState
          icon={<CircleAlert />}
          title={t('loadError.title')}
          description={t('loadError.body')}
          action={
            <a href={liveHref(range)} className={buttonClass({ variant: 'secondary' })}>
              {t('loadError.retry')}
            </a>
          }
        />
      </PageBody>
    );

  const connection = zoom?.ok ? zoom.data : null;
  // Nothing planned and never connected: explain, as before.
  const explain =
    list.data.connection === 'not_connected' && range === 'this_week' && list.data.total === 0;
  return (
    <PageBody width="admin">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <PageTitle title={t('title')} subtitle={t('subtitle')} />
        {!explain ? (
          <Header
            list={list.data}
            connection={connection}
            canWrite={can(session.user.roles, 'live.write')}
          />
        ) : null}
      </div>
      {explain ? (
        <Explainer connection={connection} />
      ) : (
        <>
          {list.data.connection !== 'connected' ? (
            <Banner
              view={list.data.connection === 'needs_reconnect' ? 'reconnect' : 'notConnected'}
              owner={owner}
            />
          ) : null}
          <LiveTabs range={range} />
          <LiveList items={list.data.items} range={range} now={new Date()} />
          <Pages list={list.data} range={range} />
        </>
      )}
    </PageBody>
  );
}

async function Header({
  list,
  connection,
  canWrite,
}: {
  list: ListLiveResponse;
  connection: ZoomConnection | null;
  canWrite: boolean;
}) {
  const t = await getTranslations('live');
  if (list.connection !== 'connected') return null;
  const classes = canWrite ? await loadClasses(parseClassesQuery({})) : null;
  const options = classes?.ok
    ? classes.data.items.filter((c) => c.place !== 'hall').map((c) => ({ id: c.id, name: c.name }))
    : [];
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-sm text-muted">
        {connection && 'email' in connection
          ? t('account', { email: connection.email })
          : t('zoomConnected')}
      </span>
      {canWrite ? (
        <PeopleIsland namespaces={['live']}>
          <ScheduleDialog classes={options} today={colomboDate()} />
        </PeopleIsland>
      ) : null}
    </div>
  );
}

async function Explainer({ connection }: { connection: ZoomConnection | null }) {
  const t = await getTranslations('live.explainer');
  if (!connection) return <ZoomExplainer action={<p className="m-0 text-sm">{t('askOwner')}</p>} />;
  return (
    <ZoomExplainer
      action={
        connection.state === 'not_connected' && connection.available ? (
          <PeopleIsland namespaces={['settings']}>
            <ConnectZoomButton label={t('connect')} />
          </PeopleIsland>
        ) : (
          <p className="m-0 text-sm">{t('unavailable')}</p>
        )
      }
    />
  );
}

async function Banner({ view, owner }: { view: 'reconnect' | 'notConnected'; owner: boolean }) {
  const t = await getTranslations('live');
  return (
    <section
      aria-labelledby="zoom-state-title"
      className="flex max-w-2xl flex-col items-start gap-3 rounded-lg border border-line bg-surface p-4"
    >
      <StatusBadge tone="warning">{t(`${view}.badge`)}</StatusBadge>
      <h2 id="zoom-state-title" className="m-0 text-base font-semibold">
        {t(`${view}.title`)}
      </h2>
      <p className="m-0 text-sm">{t(`${view}.body`)}</p>
      {owner ? (
        <Link href={ADMIN_PATHS.integrations} className={buttonClass({ variant: 'secondary' })}>
          {t(`${view}.action`)}
        </Link>
      ) : null}
    </section>
  );
}

async function Pages({ list, range }: { list: ListLiveResponse; range: LiveRange }) {
  const pages = Math.ceil(list.total / list.pageSize);
  if (pages <= 1) return null;
  const t = await getTranslations('live.pages');
  return (
    <div className="flex items-center justify-between gap-3">
      {list.page > 1 ? (
        <Link
          href={liveHref(range, list.page - 1)}
          className={buttonClass({ variant: 'secondary' })}
        >
          {t('previous')}
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted">{t('position', { page: list.page, pages })}</span>
      {list.page < pages ? (
        <Link
          href={liveHref(range, list.page + 1)}
          className={buttonClass({ variant: 'secondary' })}
        >
          {t('next')}
        </Link>
      ) : (
        <span />
      )}
    </div>
  );
}
