'use client';

import { Button, ConfirmDialog, useToast } from '@remix/ui';
import type { Lesson } from '@remix/types/api';
import { ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { FormAlert } from '@/components/form-alert';
import { UploadRow } from '@/components/uploads/upload-row';
import { useUploads } from '@/components/uploads/uploads-provider';
import { createBrowserApi } from '@/lib/browser-api';
import {
  changeIssues,
  lessonChanges,
  valuesFromLesson,
  VIDEO_ACCEPT,
  videoProblem,
  type LessonFormValues,
  type LessonIssues,
} from '@/lib/lessons';
import { FileField } from './file-field';
import { lessonFailure, serverIssues, type LessonFailure } from './lesson-create';
import { MonthField, NotesField, PublishFields, TitleField } from './lesson-fields';
import { LessonStatusBadge } from './lesson-status';
import { TuteSection } from './tute-section';

/** One lesson: where it stands, its files, its details, and delete. */
export function LessonEditor({
  lesson,
  month,
  onBusy,
  onClose,
}: {
  /** Kept fresh by the list behind the panel. */
  lesson: Lesson;
  month: string;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const t = useTranslations('lessons');
  return (
    <div className="flex flex-col gap-5">
      <dl className="m-0 grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted">{t('edit.class')}</dt>
        <dd className="m-0 min-w-0 break-words">{lesson.className}</dd>
        <dt className="text-muted">{t('edit.source')}</dt>
        <dd className="m-0">
          {t(`source.${lesson.source}`)}
          {lesson.youtubeId ? (
            <>
              {' · '}
              <a
                href={`https://www.youtube.com/watch?v=${encodeURIComponent(lesson.youtubeId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand pointer-coarse:min-h-11 inline-flex items-center gap-1 underline"
              >
                {t('edit.openYoutube')}
                <ExternalLink aria-hidden size={14} />
                <span className="sr-only">{t('edit.newTab')}</span>
              </a>
            </>
          ) : null}
        </dd>
        {lesson.durationSec !== null ? (
          <>
            <dt className="text-muted">{t('edit.length')}</dt>
            <dd className="m-0">
              {t('edit.minutes', { count: Math.round(lesson.durationSec / 60) })}
            </dd>
          </>
        ) : null}
      </dl>
      <LessonState lesson={lesson} />
      <TuteSection lesson={lesson} />
      <DetailsForm lesson={lesson} month={month} onBusy={onBusy} onClose={onClose} />
      <DeleteLesson lesson={lesson} onClose={onClose} />
    </div>
  );
}

function LessonState({ lesson }: { lesson: Lesson }) {
  const t = useTranslations('lessons');
  const tErrors = useTranslations('lessons.errors');
  const tProblem = useTranslations('lessons.form.errors');
  const format = useFormatter();
  const router = useRouter();
  const { manager, items } = useUploads();
  const [problem, setProblem] = useState<'videoType' | 'videoEmpty' | null>(null);
  // In the panel, not as a toast: a toast would be hidden behind the open panel.
  const [answer, setAnswer] = useState<'same' | LessonFailure | null>(null);
  const [checking, setChecking] = useState(false);
  const upload = items.find((i) => i.lessonId === lesson.id && i.kind === 'video');
  const video = lesson.source === 'video';

  function resume(file: File | null) {
    if (!file) return;
    const found = videoProblem(file);
    setProblem(found);
    if (!found) manager.startVideo(lesson, file);
  }

  async function check() {
    setChecking(true);
    setAnswer(null);
    try {
      const { status } = await createBrowserApi().api.call('refreshVideo', {
        params: { id: lesson.id },
      });
      if (status === lesson.status) setAnswer('same');
      router.refresh();
    } catch (error) {
      setAnswer(lessonFailure(error));
    } finally {
      setChecking(false);
    }
  }

  // The state of a PDF lesson is the state of its PDF, which has its own section.
  if (lesson.source === 'pdf' && lesson.status !== 'ready' && lesson.status !== 'scheduled')
    return null;
  return (
    <section className="border-line flex flex-col items-start gap-3 rounded-lg border p-4">
      <LessonStatusBadge status={lesson.status} />
      {upload && upload.state !== 'done' ? (
        <div className="w-full">
          <UploadRow item={upload} manager={manager} />
        </div>
      ) : (
        <>
          <p className="m-0 text-sm">
            {t(`edit.state.${lesson.status}`, {
              date: format.dateTime(new Date(lesson.releaseAt), {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                hour: 'numeric',
                minute: '2-digit',
                timeZone: 'Asia/Colombo',
              }),
            })}
          </p>
          {video && lesson.status === 'uploading' ? (
            <FileField
              label={t('edit.resume')}
              error={problem ? tProblem(problem) : undefined}
              className="w-full"
              accept={VIDEO_ACCEPT}
              onFile={resume}
            />
          ) : null}
          {video && (lesson.status === 'uploading' || lesson.status === 'processing') ? (
            <Button variant="secondary" loading={checking} onClick={() => void check()}>
              <RefreshCw aria-hidden size={16} />
              {t('edit.check')}
            </Button>
          ) : null}
          {answer === 'same' ? (
            <p role="status" className="text-muted m-0 text-sm">
              {t(lesson.status === 'uploading' ? 'edit.notArrived' : 'edit.checked')}
            </p>
          ) : answer ? (
            <FormAlert className="w-full">{tErrors(answer)}</FormAlert>
          ) : null}
        </>
      )}
    </section>
  );
}

function DetailsForm({
  lesson,
  month,
  onBusy,
  onClose,
}: {
  lesson: Lesson;
  month: string;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const t = useTranslations('lessons');
  const tErrors = useTranslations('lessons.errors');
  const router = useRouter();
  const { toast } = useToast();
  // What the person started from. The list refreshes behind the panel; comparing with the newest
  // copy would send back fields somebody else has just changed.
  const [base] = useState(lesson);
  const [issues, setIssues] = useState<LessonIssues>({});
  const [failure, setFailure] = useState<LessonFailure | null>(null);
  const {
    register,
    control,
    handleSubmit,
    formState: { isSubmitting: busy },
  } = useForm<LessonFormValues>({ defaultValues: valuesFromLesson(base) });
  const fields = { register, issues, disabled: busy };

  async function save(values: LessonFormValues) {
    setFailure(null);
    const changes = lessonChanges(base, values);
    const found = changeIssues(changes);
    setIssues(found);
    if (Object.keys(found).length > 0) return;
    if (Object.keys(changes).length === 0) return onClose();
    onBusy(true);
    try {
      await createBrowserApi().api.call('updateLesson', changes, { params: { id: lesson.id } });
      toast({ tone: 'success', title: t('edit.saved') });
      router.refresh();
      onClose();
    } catch (error) {
      const onFields = serverIssues(error);
      setIssues(onFields);
      if (Object.keys(onFields).length === 0) setFailure(lessonFailure(error));
    } finally {
      onBusy(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(save)(event)}
      className="flex flex-col gap-4"
    >
      <TitleField {...fields} />
      <NotesField {...fields} />
      <MonthField {...fields} current={month} keep={base.month} />
      <div className="grid gap-4 sm:grid-cols-2">
        <PublishFields {...fields} control={control} releaseHint={t('edit.releaseHint')} />
      </div>
      {failure ? <FormAlert>{tErrors(failure)}</FormAlert> : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('form.cancel')}
        </Button>
        <Button type="submit" loading={busy}>
          {busy ? t('form.saving') : t('edit.save')}
        </Button>
      </div>
    </form>
  );
}

function DeleteLesson({ lesson, onClose }: { lesson: Lesson; onClose: () => void }) {
  const t = useTranslations('lessons.edit.delete');
  const tErrors = useTranslations('lessons.errors');
  const router = useRouter();
  const { toast } = useToast();
  const { manager } = useUploads();
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<LessonFailure | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove() {
    setBusy(true);
    setFailure(null);
    try {
      await createBrowserApi().api.call('deleteLesson', { params: { id: lesson.id } });
      manager.cancelLesson(lesson.id);
      toast({ tone: 'success', title: t('done') });
      router.refresh();
      onClose();
    } catch (error) {
      setFailure(lessonFailure(error));
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-line flex flex-col items-start gap-3 border-t pt-4">
      {failure ? <FormAlert className="w-full">{tErrors(failure)}</FormAlert> : null}
      <Button variant="ghost" onClick={() => setOpen(true)}>
        <Trash2 aria-hidden size={16} />
        {t('button')}
      </Button>
      <ConfirmDialog
        open={open}
        variant="destructive"
        title={t('title', { title: lesson.title })}
        description={t('body')}
        confirmLabel={t('confirm')}
        cancelLabel={t('cancel')}
        confirming={busy}
        onCancel={() => setOpen(false)}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
