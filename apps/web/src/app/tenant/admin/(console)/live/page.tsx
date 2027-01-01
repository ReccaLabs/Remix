import { can } from '@remix/types';
import type { ZoomConnection } from '@remix/types/api';
import { buttonClass, EmptyState, StatusBadge } from '@remix/ui';
import { CircleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ConnectZoomButton } from '@/components/live/connect-zoom-button';
import { ZoomExplainer } from '@/components/live/zoom-explainer';
import { PeopleIsland } from '@/components/people/people-island';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { ADMIN_PATHS } from '@/lib/paths';
import { requireStaff } from '@/server/api';
import { loadZoom } from '@/server/settings';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('live.meta');
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * LIV-01 — Live classes before scheduling exists (10a). Only the owner may read the Zoom
 * connection, so everybody else gets the explanation without a connection state.
 */
export default async function LivePage() {
  const session = await requireStaff();
  if (!can(session.user.roles, 'live.read')) notFound();
  const t = await getTranslations('live');
  const owner = can(session.user.roles, 'settings.manage');
  const result = owner ? await loadZoom() : null;

  return (
    <PageBody width="admin">
      <PageTitle title={t('title')} subtitle={t('subtitle')} />
      {result === null ? (
        <ZoomExplainer action={<p className="m-0 text-sm">{t('explainer.askOwner')}</p>} />
      ) : result.ok ? (
        <OwnerView connection={result.data} />
      ) : (
        <EmptyState
          icon={<CircleAlert />}
          title={t('loadError.title')}
          description={t('loadError.body')}
          action={
            <a href={ADMIN_PATHS.live} className={buttonClass({ variant: 'secondary' })}>
              {t('loadError.retry')}
            </a>
          }
        />
      )}
    </PageBody>
  );
}

async function OwnerView({ connection }: { connection: ZoomConnection }) {
  const t = await getTranslations('live');
  if (connection.state === 'not_connected')
    return (
      <ZoomExplainer
        action={
          connection.available ? (
            <PeopleIsland namespaces={['settings']}>
              <ConnectZoomButton label={t('explainer.connect')} />
            </PeopleIsland>
          ) : (
            <p className="m-0 text-sm">{t('explainer.unavailable')}</p>
          )
        }
      />
    );

  const view = connection.state === 'connected' ? 'connected' : 'reconnect';
  return (
    <section
      aria-labelledby="zoom-state-title"
      className="flex max-w-2xl flex-col items-start gap-3 rounded-lg border border-line bg-surface p-4 lg:p-6"
    >
      <StatusBadge tone={view === 'connected' ? 'success' : 'warning'}>
        {t(`${view}.badge`)}
      </StatusBadge>
      <h2 id="zoom-state-title" className="m-0 text-lg font-semibold">
        {t(`${view}.title`)}
      </h2>
      <p className="m-0">{t(`${view}.body`)}</p>
      <Link href={ADMIN_PATHS.integrations} className={buttonClass({ variant: 'secondary' })}>
        {t(`${view}.action`)}
      </Link>
    </section>
  );
}
