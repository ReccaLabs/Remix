'use client';

import { ApiError } from '@remix/types/api';
import { cn } from '@remix/ui';
import { Download, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { createBrowserApi } from '@/lib/browser-api';
import { PORTAL_PATHS } from '@/lib/paths';

/** Making the student's own copy takes seconds; after this many questions something is wrong. */
const MAX_TRIES = 30;

type State = 'idle' | 'preparing' | 'network' | 'locked' | 'gone';

/**
 * LES-04/10 — the student's own watermarked copy. The first request makes it, so the answer may be
 * "ask again". The link is used at once and never kept: it works for 10 minutes.
 */
export function TuteDownload({
  lessonId,
  name,
  size,
  title,
}: {
  lessonId: string;
  name: string;
  /** "PDF · 2.4 MB", formatted by the server. */
  size: string;
  /** Shown instead of the file name, for example the title of a PDF lesson. */
  title?: string;
}) {
  const t = useTranslations('learn.tute');
  const [state, setState] = useState<State>('idle');
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  async function download() {
    if (state === 'preparing') return;
    setState('preparing');
    const { api } = createBrowserApi();
    try {
      for (let i = 0; i < MAX_TRIES; i++) {
        const answer = await api.call('myTute', { params: { id: lessonId } });
        if (gone.current) return;
        if (answer.state === 'ready') {
          setState('idle');
          // Same tab: phones block a new tab that opens after a request. The file is an attachment,
          // so the page stays.
          window.location.assign(answer.url);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, answer.retryAfterSec * 1000));
        if (gone.current) return;
      }
      setState('network');
    } catch (error) {
      if (gone.current) return;
      const problem = error instanceof ApiError ? error.problem : null;
      setState(
        problem?.code === 'PAYMENT_REQUIRED' ? 'locked' : problem?.status === 404 ? 'gone' : 'network',
      );
    }
  }
  const preparing = state === 'preparing';
  const Icon = preparing ? LoaderCircle : Download;
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <button
        type="button"
        onClick={() => void download()}
        aria-busy={preparing}
        className="hover:bg-canvas flex min-h-14 w-full items-center gap-3 rounded-md py-1.5 pl-3.5 pr-3 text-left"
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="break-words font-medium">{title ?? name}</span>
          <span className="text-muted text-[13px]">{preparing ? t('preparing') : size}</span>
        </span>
        <span className="sr-only">{t('download')}</span>
        <Icon aria-hidden size={20} className={cn('text-brand flex-none', preparing && 'animate-spin')} />
      </button>
      <p role="status" className="sr-only">
        {preparing ? t('preparing') : ''}
      </p>
      {state === 'network' || state === 'locked' || state === 'gone' ? (
        <p role="alert" className="text-danger-ink m-0 px-3.5 pb-2 text-sm">
          {t(`problem.${state}`)}{' '}
          {state === 'locked' ? <a href={PORTAL_PATHS.pay}>{t('pay')}</a> : null}
        </p>
      ) : null}
    </div>
  );
}
