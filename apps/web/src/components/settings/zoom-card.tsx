'use client';

import { Button, StatusBadge, useToast, type StatusTone } from '@remix/ui';
import type { ZoomConnection, ZoomConnectionState } from '@remix/types/api';
import { Check, LoaderCircle, Video } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { FormAlert } from '@/components/form-alert';
import { ConnectZoomButton } from '@/components/live/connect-zoom-button';
import { Dialog } from '@/components/people/dialog';
import { createBrowserApi } from '@/lib/browser-api';
import { actionError, type ActionError } from '@/lib/people';
import { readZoomReturn, zoomProblem, type ZoomReturn } from '@/lib/zoom';

const TONE: Record<ZoomConnectionState, StatusTone> = {
  not_connected: 'neutral',
  connected: 'success',
  needs_reconnect: 'warning',
};

const CAPABILITIES = ['meetings', 'register', 'attendance'] as const;

type Problem =
  | 'refused'
  | 'state'
  | 'code'
  | 'account'
  | 'elsewhere'
  | 'alreadyConnected'
  | 'unavailable'
  | 'changed';

/** SET-04, LIV-01, LIV-09 — the Zoom card of Integrations (13a). Owner only. */
export function ZoomCard({ initial }: { initial: ZoomConnection }) {
  const t = useTranslations('settings.integrations.zoom');
  const errors = useTranslations('settings.errors');
  const format = useFormatter();
  const router = useRouter();
  const { toast } = useToast();
  const [connection, setConnection] = useState(initial);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failure, setFailure] = useState<ActionError | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  async function finish(back: NonNullable<ZoomReturn>) {
    if (back.kind === 'refused') {
      setProblem('refused');
      return;
    }
    setWorking(true);
    const { api } = createBrowserApi();
    try {
      setConnection(
        await api.call('completeZoomConnect', { state: back.state, code: back.code }),
      );
      toast({ tone: 'success', title: t('connected') });
      router.refresh();
    } catch (err) {
      const known = zoomProblem(err);
      if (known) {
        setProblem(known);
      } else if (actionError(err) === 'conflict') {
        // Two causes: another institute has this Zoom user, or we are already connected.
        const now = await api.call('getZoomConnection').catch(() => null);
        if (now) setConnection(now);
        setProblem(now?.state === 'connected' ? 'alreadyConnected' : 'elsewhere');
      } else {
        setFailure(actionError(err));
      }
    } finally {
      setWorking(false);
    }
  }

  useEffect(() => {
    const back = readZoomReturn(window.location, window.history);
    if (!back) return;
    void Promise.resolve().then(() => {
      // Again, now that Next's router listens (its own effect runs after this one): without
      // this it keeps the old address and `router.refresh()` puts the fragment back.
      window.history.replaceState(null, '', window.location.pathname);
      return finish(back);
    });
    // Once per page load: the fragment is gone after the first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function disconnect() {
    if (connection.state === 'not_connected') return;
    setDisconnecting(true);
    setFailure(null);
    setProblem(null);
    const { api } = createBrowserApi();
    try {
      setConnection(
        await api.call('disconnectZoom', { upcomingClasses: connection.upcomingClasses }),
      );
      setConfirming(false);
      toast({ tone: 'success', title: t('disconnected') });
      router.refresh();
    } catch (err) {
      if (actionError(err) === 'conflict') {
        const now = await api.call('getZoomConnection').catch(() => null);
        if (now) setConnection(now);
        setProblem('changed');
      } else {
        setFailure(actionError(err));
      }
      setConfirming(false);
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <section
      aria-labelledby="zoom-title"
      className="flex max-w-2xl flex-col items-start gap-4 rounded-lg border border-line bg-surface p-4 lg:p-6"
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <h2 id="zoom-title" className="m-0 flex items-center gap-2 text-lg font-semibold text-ink">
          <Video aria-hidden="true" size={20} />
          {t('title')}
        </h2>
        <StatusBadge tone={TONE[connection.state]}>{t(`status.${connection.state}`)}</StatusBadge>
      </div>

      {problem ? <FormAlert>{t(`problems.${problem}`)}</FormAlert> : null}
      {failure ? <FormAlert>{errors(failure)}</FormAlert> : null}

      {working ? (
        <p role="status" className="m-0 flex items-center gap-2 text-sm">
          <LoaderCircle aria-hidden="true" size={18} className="animate-spin" />
          {t('working')}
        </p>
      ) : connection.state === 'not_connected' ? (
        <>
          <p className="m-0 text-sm">{t('intro')}</p>
          <p className="m-0 text-sm text-muted">{t('paidPlan')}</p>
          {connection.available ? (
            <ConnectZoomButton label={t('connect')} />
          ) : (
            <p className="m-0 text-sm">{t('unavailable')}</p>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <p className="m-0 font-medium break-all">{connection.email}</p>
            <p className="m-0 text-sm text-muted">
              {t('details', {
                date: format.dateTime(new Date(connection.connectedAt), {
                  dateStyle: 'medium',
                  timeZone: 'Asia/Colombo',
                }),
              })}
            </p>
            <p className="m-0 text-sm text-muted">
              {connection.capacity === null
                ? t('capacityUnknown')
                : t('capacity', { count: connection.capacity })}
            </p>
          </div>

          {connection.state === 'needs_reconnect' ? (
            <>
              <p className="m-0 text-sm">{t('reconnectBody')}</p>
              <ConnectZoomButton label={t('reconnect')} />
            </>
          ) : (
            <>
              <ul
                aria-label={t('capabilitiesLabel')}
                className="m-0 flex list-none flex-wrap gap-2 p-0"
              >
                {CAPABILITIES.map((capability) => (
                  <li
                    key={capability}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-sm"
                  >
                    <Check aria-hidden="true" size={14} />
                    {t(`capabilities.${capability}`)}
                  </li>
                ))}
              </ul>
              <div className="flex flex-col gap-1 rounded-lg border border-line p-3">
                <h3 className="m-0 text-sm font-semibold">{t('renameTitle')}</h3>
                <p className="m-0 text-sm">{t('renameBody')}</p>
              </div>
            </>
          )}

          <Button size="lg" type="button" variant="secondary" onClick={() => setConfirming(true)}>
            {t('disconnect')}
          </Button>

          <Dialog
            open={confirming}
            title={t('dialog.title')}
            description={t('dialog.body', { email: connection.email })}
            onClose={() => setConfirming(false)}
            busy={disconnecting}
          >
            <p className="m-0 text-sm">
              {t('dialog.classes', { count: connection.upcomingClasses })}
            </p>
            <div className="flex flex-wrap justify-end gap-3">
              <Button
                size="lg"
                type="button"
                variant="secondary"
                disabled={disconnecting}
                onClick={() => setConfirming(false)}
              >
                {t('dialog.cancel')}
              </Button>
              <Button
                size="lg"
                type="button"
                loading={disconnecting}
                disabled={disconnecting}
                onClick={() => void disconnect()}
              >
                {t('dialog.confirm')}
              </Button>
            </div>
          </Dialog>
        </>
      )}
    </section>
  );
}
