'use client';

import { Button, buttonClass, cn } from '@remix/ui';
import { ExternalLink, Lock, Video } from 'lucide-react';
import { ApiError } from '@remix/types/api';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { FormAlert } from '@/components/form-alert';
import { Dialog } from '@/components/people/dialog';
import { createBrowserApi } from '@/lib/browser-api';
import { initials } from '@/lib/initials';
import { isStale, joinError, type JoinError } from '@/lib/my-live';
import { hardNavigate } from '@/lib/navigate';
import { PORTAL_PATHS, TENANT_PATHS } from '@/lib/paths';

/** One click asks this many times while the link is being made, then leaves it to the student. */
export const JOIN_TRIES = 6;

type Phase =
  { name: 'idle' | 'asking' | 'preparing' | 'opening' } | { name: 'error'; error: JoinError };

/**
 * LIV-05 (5b) — "Join class", the confirm sheet, and the only request for a join link. The link is
 * asked for after a press, handed straight to the browser and kept nowhere: not in state, not in
 * the page, not in storage, not in a log.
 */
export function JoinClass({
  sessionId,
  className,
  joinName,
}: {
  sessionId: string;
  className: string;
  joinName: string;
}) {
  const t = useTranslations('studentLive.join');
  const errors = useTranslations('studentLive.errors');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  /** Goes up when a request must no longer have any effect: closed, or asked anew. */
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const stop = () => {
    attempt.current += 1;
    clearTimeout(timer.current);
  };
  useEffect(
    () => () => {
      attempt.current += 1;
      clearTimeout(timer.current);
    },
    [],
  );

  async function ask(mine: number, triesLeft: number) {
    try {
      const answer = await createBrowserApi().api.call('joinLive', { params: { id: sessionId } });
      if (attempt.current !== mine) return;
      if (answer.state === 'ready') {
        setPhase({ name: 'opening' });
        hardNavigate(answer.joinUrl);
      } else if (triesLeft > 1) {
        setPhase({ name: 'preparing' });
        timer.current = setTimeout(
          () => void ask(mine, triesLeft - 1),
          answer.retryAfterSec * 1000,
        );
      } else {
        setPhase({ name: 'error', error: 'stillPreparing' });
      }
    } catch (err) {
      // Never log what was caught: it may carry the answer.
      if (attempt.current !== mine) return;
      if (err instanceof ApiError && err.status === 401) {
        hardNavigate(TENANT_PATHS.studentLogin);
        return;
      }
      setPhase({ name: 'error', error: joinError(err) });
    }
  }

  function join() {
    stop();
    setPhase({ name: 'asking' });
    void ask(attempt.current, JOIN_TRIES);
  }

  function show() {
    stop();
    setPhase({ name: 'idle' });
    setOpen(true);
  }

  function close() {
    stop();
    setOpen(false);
    if (phase.name === 'error' && isStale(phase.error)) router.refresh();
  }

  const busy = phase.name === 'asking' || phase.name === 'preparing';
  const status =
    phase.name === 'asking' || phase.name === 'preparing' || phase.name === 'opening'
      ? t(phase.name)
      : '';
  const [person = '', number] = joinName.split(' · ');

  return (
    <>
      <button
        type="button"
        onClick={show}
        aria-label={t('buttonNamed', { name: className })}
        className="flex min-h-14 w-full flex-none cursor-pointer items-center justify-center gap-2.5 rounded-lg border-0 bg-white px-6 text-[17px] font-semibold text-night focus-visible:outline-white lg:w-auto"
      >
        <Video aria-hidden size={20} />
        {t('button')}
      </button>
      <Dialog
        open={open}
        variant="sheet"
        title={t('title', { name: className })}
        description={t('body')}
        onClose={close}
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3 rounded-lg bg-canvas p-3.5">
            <span
              aria-hidden
              className="flex size-10 flex-none items-center justify-center rounded-full bg-line-soft text-sm font-semibold"
            >
              {initials(person)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-semibold break-words">
                {person}
                {number ? <span className="whitespace-nowrap"> · {number}</span> : null}
              </span>
              <span className="text-[13px] text-muted">{t('nameNote')}</span>
            </span>
            <Lock aria-hidden size={18} className="flex-none text-muted" />
          </div>

          {phase.name === 'error' ? <FormAlert>{errors(phase.error)}</FormAlert> : null}
          {phase.name === 'error' && phase.error === 'notPaid' ? (
            // A full load: the Pay page has its own security policy.
            <a href={PORTAL_PATHS.pay} className={buttonClass({ size: 'lg' })}>
              {t('pay')}
            </a>
          ) : null}
          <p role="status" className={cn('m-0 text-sm text-ink-2', !status && 'sr-only')}>
            {status}
          </p>

          <Button type="button" size="lg" onClick={join} disabled={busy}>
            {t('openZoom')}
            <ExternalLink aria-hidden size={16} />
          </Button>
          <div className="flex flex-wrap items-center justify-center gap-x-1 text-[13px] text-muted">
            <span>{t('noApp')}</span>
            {/* ADR 0011 §7: the same link; Zoom's own page offers the browser. */}
            <button
              type="button"
              onClick={join}
              disabled={busy}
              className="min-h-11 cursor-pointer border-0 bg-transparent px-1 font-medium text-brand disabled:cursor-default disabled:opacity-60"
            >
              {t('browser')}
            </button>
          </div>
          <Button type="button" variant="secondary" size="lg" onClick={close}>
            {t('close')}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
