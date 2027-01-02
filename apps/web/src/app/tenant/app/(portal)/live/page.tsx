import { getFormatter, getTranslations } from 'next-intl/server';
import { IntlIsland } from '@/components/intl-island';
import { LiveBoard } from '@/components/my-live/live-board';
import { LiveRefresh } from '@/components/my-live/live-refresh';
import { LoadError } from '@/components/portal/load-error';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { nextRefreshMs } from '@/lib/my-live';
import { PORTAL_PATHS } from '@/lib/paths';
import { requireStudent } from '@/server/api';
import { portalMetadata } from '@/server/metadata';
import { loadMyLive } from '@/server/my-live';

/** LIV-04/05 — Student Live 5a–5c. */

export const generateMetadata = () => portalMetadata('live');

export default async function LivePage() {
  await requireStudent();
  const [data, t, format] = await Promise.all([
    loadMyLive(),
    getTranslations('studentLive'),
    getFormatter(),
  ]);
  const now = new Date().getTime();

  return (
    <PageBody>
      <PageTitle
        title={t('title')}
        subtitle={format.dateTime(new Date(now), {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })}
      />
      {data ? (
        <IntlIsland namespaces={['studentLive']}>
          <LiveBoard {...data} now={now} />
          <LiveRefresh afterMs={nextRefreshMs(data.today, now)} stamp={now} />
        </IntlIsland>
      ) : (
        <LoadError retryHref={PORTAL_PATHS.live} />
      )}
    </PageBody>
  );
}
