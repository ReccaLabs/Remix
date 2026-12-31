import { ShellTenant, ShellUser } from '@remix/ui';
import { BookOpen, House, User, Video, Wallet } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { IntlIsland } from '@/components/intl-island';
import { StudentGate } from '@/components/portal/student-gate';
import { AppFrame, type FrameNavItem } from '@/components/shell/app-frame';
import { ShellHeader, shellTenantProps } from '@/components/shell/shell-header';
import { initials } from '@/lib/initials';
import { PORTAL_PATHS, TENANT_PATHS } from '@/lib/paths';
import { studentLayoutMetadata } from '@/server/metadata';

/**
 * Student portal (`/app`, DESIGN.md §4.2). Signed-in students of this institute only; while the
 * institute is suspended or cancelled the portal shows the neutral unavailable page (TEN-06).
 */

export const generateMetadata = studentLayoutMetadata;

export default async function PortalLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('portal');
  const nav: FrameNavItem[] = [
    { href: PORTAL_PATHS.home, label: t('nav.home'), icon: <House />, exact: true },
    { href: PORTAL_PATHS.classes, label: t('nav.classes'), icon: <BookOpen /> },
    { href: PORTAL_PATHS.pay, label: t('nav.pay'), icon: <Wallet /> },
    { href: PORTAL_PATHS.live, label: t('nav.live'), icon: <Video /> },
    { href: PORTAL_PATHS.me, label: t('nav.me'), icon: <User /> },
  ];

  return (
    <StudentGate>
      {({ tenant, session }) => (
        <IntlIsland namespaces={['common']}>
          <AppFrame
            kind="portal"
            nav={nav}
            navLabel={t('nav.label')}
            mobileNavLabel={t('nav.tabsLabel')}
            skipLinkLabel={t('shell.skipToContent')}
            tenant={<ShellTenant {...shellTenantProps(tenant)} />}
            user={
                <ShellUser
                  name={session.user.displayName}
                  meta={t('shell.student')}
                  initials={initials(session.user.displayName)}
                />
              }
            header={<ShellHeader tenant={tenant} logoutTo={TENANT_PATHS.studentLogin} />}
          >
            {children}
          </AppFrame>
        </IntlIsland>
      )}
    </StudentGate>
  );
}
