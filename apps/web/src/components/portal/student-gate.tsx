import { tenantAccess, type SessionResponse, type TenantPublic } from '@remix/types/api';
import type { ReactNode } from 'react';
import { TenantUnavailable } from '@/components/tenant/tenant-unavailable';
import { getTenant, problemCode, requireStudent } from '@/server/api';

/**
 * The check every student layout makes: a signed-in student of this institute. While the institute
 * is suspended or cancelled, the neutral unavailable page is shown instead (TEN-06).
 */
export async function StudentGate({
  children,
}: {
  children: (who: { tenant: TenantPublic; session: SessionResponse }) => ReactNode;
}) {
  const tenant = await getTenant();
  // Checked before the session: the API refuses a suspended institute's sessions anyway.
  if (!tenantAccess(tenant.status).studentPortal) return <TenantUnavailable name={tenant.name} />;

  let session: SessionResponse;
  try {
    session = await requireStudent();
  } catch (err) {
    // The institute went unavailable between the two calls. Anything else (including the
    // guard's redirect) propagates.
    if (problemCode(err) === 'TENANT_UNAVAILABLE') return <TenantUnavailable name={tenant.name} />;
    throw err;
  }
  return children({ tenant, session });
}
