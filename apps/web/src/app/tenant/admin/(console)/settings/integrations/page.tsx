import { buttonClass, EmptyState } from '@remix/ui';
import { CircleAlert } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { PeopleIsland } from '@/components/people/people-island';
import { SettingsNav } from '@/components/settings/settings-nav';
import { ZoomCard } from '@/components/settings/zoom-card';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { ADMIN_PATHS } from '@/lib/paths';
import { requireStaff } from '@/server/api';
import { loadZoom, settingsMetadata } from '@/server/settings';

export const generateMetadata = () => settingsMetadata('integrations');

export default async function IntegrationsSettingsPage() {
  const session = await requireStaff(['owner']);
  const [result, t] = await Promise.all([loadZoom(), getTranslations('settings')]);
  return (
    <PageBody width="admin">
      <PageTitle title={t('title')} subtitle={t('integrations.subtitle')} />
      <SettingsNav roles={session.user.roles} current="integrations" />
      {result.ok ? (
        <PeopleIsland namespaces={['settings']}>
          <ZoomCard initial={result.data} />
        </PeopleIsland>
      ) : (
        <EmptyState
          icon={<CircleAlert />}
          title={t('loadError.title')}
          description={t('loadError.body')}
          action={
            <a href={ADMIN_PATHS.integrations} className={buttonClass({ variant: 'secondary' })}>
              {t('loadError.retry')}
            </a>
          }
        />
      )}
    </PageBody>
  );
}
