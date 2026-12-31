'use client';

import { Button, StatusBadge, type StatusTone } from '@remix/ui';
import { useTranslations } from 'next-intl';
import { fileSize } from '@/lib/lessons';
import type { UploadItem, UploadManager, UploadState } from '@/lib/uploads/upload-manager';

const TONE: Record<UploadState, StatusTone> = {
  uploading: 'info',
  finishing: 'info',
  done: 'success',
  failed: 'danger',
};

/** One upload: name, how far, how long still, and what the person can do about it. */
export function UploadRow({ item, manager }: { item: UploadItem; manager: UploadManager }) {
  const t = useTranslations('uploads');
  const size = (bytes: number) => t('size', fileSize(bytes));
  const percent = item.sizeBytes ? Math.floor((item.sentBytes / item.sizeBytes) * 100) : 0;
  const running = item.state === 'uploading';
  const name = t('progress', { title: item.title, file: item.fileName });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block truncate font-medium">{item.title}</span>
          <span className="text-muted block truncate text-sm">{item.fileName}</span>
        </span>
        <StatusBadge tone={TONE[item.state]}>{t(`state.${item.state}`)}</StatusBadge>
      </div>
      {running || item.state === 'finishing' ? (
        <>
          <div
            role="progressbar"
            aria-label={name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="bg-line-soft h-2 overflow-hidden rounded-full"
          >
            <div className="bg-brand h-full rounded-full" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-muted m-0 flex flex-wrap justify-between gap-x-3 text-sm tabular-nums">
            <span>
              {percent}% · {t('sent', { sent: size(item.sentBytes), total: size(item.sizeBytes) })}
            </span>
            {item.secondsLeft !== null ? (
              <span>{t('left', { minutes: Math.floor(item.secondsLeft / 60) })}</span>
            ) : null}
          </p>
        </>
      ) : null}
      {item.failure ? (
        <p role="alert" className="text-danger-ink m-0 text-sm">
          {t(`failed.${item.failure}`)}
        </p>
      ) : null}
      {item.state !== 'finishing' ? (
        <div className="flex flex-wrap gap-2">
          {item.state === 'failed' && item.failure !== 'gone' ? (
            <Button size="sm" variant="secondary" onClick={() => manager.retry(item.id)}>
              {t('retry')}
              <span className="sr-only">{name}</span>
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => manager.cancel(item.id)}>
            {t(running ? 'cancel' : 'dismiss')}
            <span className="sr-only">{name}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
