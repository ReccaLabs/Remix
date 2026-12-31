'use client';

import { Button, ConfirmDialog, StatusBadge } from '@remix/ui';
import type { Lesson } from '@remix/types/api';
import { Download, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormAlert } from '@/components/form-alert';
import { UploadRow } from '@/components/uploads/upload-row';
import { useUploads } from '@/components/uploads/uploads-provider';
import { createBrowserApi } from '@/lib/browser-api';
import {
  fileSize,
  TUTE_ACCEPT,
  TUTE_TONE,
  tuteProblem,
  type FileProblem,
} from '@/lib/lessons';
import { FileField } from './file-field';
import { lessonFailure, type LessonFailure } from './lesson-create';

/** LES-04 — the PDF of a lesson: attach, see why it was refused, download, remove. */
export function TuteSection({ lesson }: { lesson: Lesson }) {
  const t = useTranslations('lessons.tute');
  const tErrors = useTranslations('lessons.errors');
  const tProblem = useTranslations('lessons.form.errors');
  const tSize = useTranslations('uploads');
  const router = useRouter();
  const { manager, items } = useUploads();
  const [problem, setProblem] = useState<FileProblem | null>(null);
  // In the panel, not as a toast: a toast would be hidden behind the open panel.
  const [failure, setFailure] = useState<LessonFailure | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { tute } = lesson;
  const upload = items.find((i) => i.lessonId === lesson.id && i.kind === 'tute');
  const sending = upload && upload.state !== 'done';
  // The API takes a new file only when there is no working one.
  const canUpload = !tute || tute.status === 'uploading' || tute.status === 'failed';

  function choose(file: File | null) {
    if (!file) return;
    const found = tuteProblem(file);
    setProblem(found);
    if (!found) manager.startTute(lesson, file);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(lessonFailure(error));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }
  const params = { id: lesson.id };
  const download = () =>
    run(async () => {
      const { url } = await createBrowserApi().api.call('tuteFile', { params });
      // Same tab: phones block a new tab that opens after a request.
      window.location.assign(url);
    });
  const remove = () =>
    run(async () => {
      await createBrowserApi().api.call('removeTute', { params });
      manager.cancel(`${lesson.id}:tute`);
      router.refresh();
    });

  return (
    <section
      aria-labelledby="lesson-tute-title"
      className="border-line flex flex-col gap-3 rounded-lg border p-4"
    >
      <h3 id="lesson-tute-title" className="m-0 text-sm font-semibold">
        {t('title')}
      </h3>
      {sending ? (
        <UploadRow item={upload} manager={manager} />
      ) : (
        <>
          {tute ? (
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0">
                <span className="block break-words">{tute.name}</span>
                <span className="text-muted text-sm">{tSize('size', fileSize(tute.sizeBytes))}</span>
              </span>
              <StatusBadge tone={TUTE_TONE[tute.status]}>{t(`status.${tute.status}`)}</StatusBadge>
            </div>
          ) : (
            <p className="text-muted m-0 text-sm">{t('none')}</p>
          )}
          {tute?.failure ? <p className="m-0 text-sm">{t(`failure.${tute.failure}`)}</p> : null}
          {canUpload ? (
            <FileField
              label={t(tute ? 'replace' : 'add')}
              error={problem ? tProblem(problem) : undefined}
              accept={TUTE_ACCEPT}
              onFile={choose}
            />
          ) : null}
          {failure ? <FormAlert>{tErrors(failure)}</FormAlert> : null}
          <div className="flex flex-wrap gap-2 empty:hidden">
            {tute?.status === 'ready' ? (
              <Button variant="secondary" loading={busy && !asking} onClick={() => void download()}>
                <Download aria-hidden size={16} />
                {t('download')}
              </Button>
            ) : null}
            {tute && lesson.source !== 'pdf' ? (
              <Button variant="ghost" onClick={() => setAsking(true)}>
                <Trash2 aria-hidden size={16} />
                {t('remove')}
              </Button>
            ) : null}
          </div>
        </>
      )}
      {tute ? (
        <ConfirmDialog
          open={asking}
          variant="destructive"
          title={t('removeTitle', { name: tute.name })}
          description={t('removeBody')}
          confirmLabel={t('removeConfirm')}
          cancelLabel={t('keep')}
          confirming={busy}
          onCancel={() => setAsking(false)}
          onConfirm={() => void remove()}
        />
      ) : null}
    </section>
  );
}
