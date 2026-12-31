'use client';

import { Button, Field, Input, cn, useToast } from '@remix/ui';
import { ApiError, LESSON_SOURCES, type Lesson } from '@remix/types/api';
import { TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { FormAlert } from '@/components/form-alert';
import { Select } from '@/components/people/select';
import { UploadRow } from '@/components/uploads/upload-row';
import { useUploads } from '@/components/uploads/uploads-provider';
import { createBrowserApi } from '@/lib/browser-api';
import {
  lessonPayload,
  newLessonIssues,
  TUTE_ACCEPT,
  tuteFile,
  VIDEO_ACCEPT,
  youtubePayload,
  type LessonField,
  type LessonFormValues,
  type LessonIssues,
} from '@/lib/lessons';
import { actionError, fieldErrors, type ActionError } from '@/lib/people';
import { FileField } from './file-field';
import { MonthField, NotesField, PublishFields, TitleField, useProblemText } from './lesson-fields';

export type ClassChoice = { id: string; name: string };
export type LessonFailure = ActionError | 'video';

export function lessonFailure(error: unknown): LessonFailure {
  return error instanceof ApiError && error.problem.code === 'VIDEO_PROVIDER_UNAVAILABLE'
    ? 'video'
    : actionError(error);
}

/** What the API objected to, on the field it belongs to. */
export function serverIssues(error: unknown): LessonIssues {
  const issues: LessonIssues = {};
  for (const path of Object.keys(fieldErrors(error))) {
    const field = path.split('.')[0];
    if (field === 'classId') issues.classId = 'archived';
    else if (field === 'url') issues.youtubeUrl = 'youtube';
    else if (field === 'file') issues.tute = 'pdfType';
    else if (['title', 'notes', 'month', 'access', 'releaseAt'].includes(field ?? ''))
      issues[field as LessonField] = 'invalid';
  }
  return issues;
}

/**
 * Add a lesson (LES-01…04; 9b, 9c, 9e). Saving creates the lesson first, then the files go
 * straight from the browser to the video service and to storage, while this panel may be closed.
 */
export function LessonCreate({
  classes,
  classId,
  month,
  onBusy,
  onClose,
}: {
  classes: readonly ClassChoice[];
  classId?: string;
  month: string;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const t = useTranslations('lessons.form');
  const tErrors = useTranslations('lessons.errors');
  const router = useRouter();
  const { toast } = useToast();
  const { manager } = useUploads();
  const [video, setVideo] = useState<File | null>(null);
  const [tute, setTute] = useState<File | null>(null);
  const [issues, setIssues] = useState<LessonIssues>({});
  const [failure, setFailure] = useState<LessonFailure | null>(null);
  const [saved, setSaved] = useState<Lesson | null>(null);
  const only = classes.length === 1 ? classes[0]?.id : undefined;
  const preset = classes.some((c) => c.id === classId) ? classId : only;
  const {
    register,
    control,
    handleSubmit,
    formState: { isSubmitting: busy },
  } = useForm<LessonFormValues>({
    defaultValues: {
      source: 'video',
      classId: preset ?? '',
      month,
      title: '',
      notes: '',
      access: 'paid',
      releaseAt: '',
      youtubeUrl: '',
    },
  });
  const source = useWatch({ control, name: 'source' });
  const problem = useProblemText(issues);
  const fields = { register, issues, disabled: busy };

  async function save(values: LessonFormValues) {
    setFailure(null);
    const files = { video: values.source === 'video' ? video : null, tute };
    const found = newLessonIssues(values, files);
    setIssues(found);
    if (Object.keys(found).length > 0) return;
    const { api } = createBrowserApi();
    onBusy(true);
    try {
      let lesson: Lesson;
      if (values.source === 'youtube') {
        lesson = await api.call('createYoutubeLesson', youtubePayload(values));
      } else if (values.source === 'pdf' && tute) {
        const created = await api.call('createPdfLesson', {
          ...lessonPayload(values),
          file: tuteFile(tute),
        });
        lesson = created.lesson;
        manager.startTute(lesson, tute, created.upload);
      } else if (video) {
        const created = await api.call('createVideoLesson', lessonPayload(values));
        lesson = created.lesson;
        manager.startVideo(lesson, video, created.upload);
      } else return;
      if (tute && values.source !== 'pdf') manager.startTute(lesson, tute);
      router.refresh();
      if (values.source === 'youtube' && !tute) {
        toast({ tone: 'success', title: t('saved') });
        onClose();
      } else setSaved(lesson);
    } catch (error) {
      const onFields = serverIssues(error);
      setIssues(onFields);
      if (Object.keys(onFields).length === 0) setFailure(lessonFailure(error));
    } finally {
      onBusy(false);
    }
  }

  if (saved) return <Started lesson={saved} onClose={onClose} />;

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(save)(event)}
      className="flex flex-col gap-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('class')} error={problem('classId')}>
          <Select disabled={busy} {...register('classId')}>
            <option value="">{t('chooseClass')}</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <MonthField {...fields} current={month} />
      </div>

      <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1.5 p-0 text-sm font-medium">{t('kind')}</legend>
        <div className="border-line-strong grid grid-cols-3 gap-1 rounded-md border p-1">
          {LESSON_SOURCES.map((kind) => (
            <label
              key={kind}
              className={cn(
                'focus-within:outline-brand flex min-h-11 cursor-pointer items-center justify-center rounded-md px-2 text-center text-sm font-medium focus-within:outline-2',
                source === kind ? 'bg-brand-soft text-brand font-semibold' : 'text-muted',
              )}
            >
              <input type="radio" value={kind} className="sr-only" {...register('source')} />
              {t(`kinds.${kind}`)}
            </label>
          ))}
        </div>
      </fieldset>

      {source === 'video' ? (
        <FileField
          label={t('video')}
          hint={t('videoHint')}
          error={problem('video')}
          accept={VIDEO_ACCEPT}
          disabled={busy}
          onFile={setVideo}
        />
      ) : null}
      {source === 'youtube' ? (
        <>
          <Field label={t('youtube')} error={problem('youtubeUrl')}>
            <Input type="url" autoComplete="off" disabled={busy} {...register('youtubeUrl')} />
          </Field>
          <p className="bg-warning-soft text-warning-ink m-0 flex items-start gap-2.5 rounded-md px-3.5 py-3 text-sm">
            <TriangleAlert aria-hidden size={18} className="mt-px flex-none" />
            {t('youtubeWarning')}
          </p>
        </>
      ) : null}

      <TitleField {...fields} />
      <NotesField {...fields} />
      {/* One input for both meanings, so the chosen file stays when the kind changes. */}
      <FileField
        label={t(source === 'pdf' ? 'pdf' : 'tute')}
        optional={source === 'pdf' ? undefined : t('optional')}
        hint={t(source === 'pdf' ? 'pdfHint' : 'tuteHint')}
        error={problem('tute')}
        accept={TUTE_ACCEPT}
        disabled={busy}
        onFile={setTute}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <PublishFields {...fields} control={control} releaseHint={t('releaseHint')} />
      </div>

      {failure ? <FormAlert>{tErrors(failure)}</FormAlert> : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button type="submit" loading={busy}>
          {busy ? t('saving') : t(`submit.${source}`)}
        </Button>
      </div>
    </form>
  );
}

/** Saved; the files are on their way. */
function Started({ lesson, onClose }: { lesson: Lesson; onClose: () => void }) {
  const t = useTranslations('lessons.started');
  const { manager, items } = useUploads();
  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="m-0 font-medium">
        {t('saved', { title: lesson.title })}
      </p>
      {items
        .filter((i) => i.lessonId === lesson.id)
        .map((item) => (
          <div key={item.id} className="border-line rounded-lg border p-4">
            <UploadRow item={item} manager={manager} />
          </div>
        ))}
      <p className="m-0">{t('closePanel')}</p>
      <p className="text-muted m-0 text-sm">{t(lesson.source === 'video' ? 'video' : 'pdf')}</p>
      <div className="flex justify-end">
        <Button onClick={onClose}>{t('close')}</Button>
      </div>
    </div>
  );
}
