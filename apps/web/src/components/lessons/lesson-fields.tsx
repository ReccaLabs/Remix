'use client';

import { Field, Input, cn } from '@remix/ui';
import { LESSON_ACCESS } from '@remix/types/api';
import { useFormatter, useTranslations } from 'next-intl';
import type { ComponentPropsWithRef } from 'react';
import { useWatch, type Control, type UseFormRegister } from 'react-hook-form';
import { Select } from '@/components/people/select';
import { lessonMonths, type LessonFormValues, type LessonIssues } from '@/lib/lessons';
import { monthDate } from '@/lib/people';

type Form = {
  register: UseFormRegister<LessonFormValues>;
  control: Control<LessonFormValues>;
  issues: LessonIssues;
  disabled: boolean;
};

export function useProblemText(issues: LessonIssues) {
  const t = useTranslations('lessons.form.errors');
  return (field: keyof LessonIssues) => {
    const problem = issues[field];
    return problem ? t(problem) : undefined;
  };
}

export function MonthField({
  register,
  issues,
  disabled,
  current,
  keep,
}: Omit<Form, 'control'> & { current: string; keep?: string }) {
  const t = useTranslations('lessons.form');
  const format = useFormatter();
  const problem = useProblemText(issues);
  return (
    <Field label={t('month')} hint={t('monthHint')} error={problem('month')}>
      <Select disabled={disabled} {...register('month')}>
        {lessonMonths(current, keep).map((m) => (
          <option key={m} value={m}>
            {format.dateTime(monthDate(m), {
              month: 'long',
              year: 'numeric',
              timeZone: 'Asia/Colombo',
            })}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function TitleField({ register, issues, disabled }: Omit<Form, 'control'>) {
  const t = useTranslations('lessons.form');
  const problem = useProblemText(issues);
  return (
    <Field label={t('lessonTitle')} error={problem('title')}>
      <Input
        maxLength={120}
        autoComplete="off"
        placeholder={t('titlePlaceholder')}
        disabled={disabled}
        {...register('title')}
      />
    </Field>
  );
}

export function NotesField({ register, issues, disabled }: Omit<Form, 'control'>) {
  const t = useTranslations('lessons.form');
  const problem = useProblemText(issues);
  return (
    <Field label={t('notes')} optional={t('optional')} error={problem('notes')}>
      <NotesArea maxLength={4000} rows={3} disabled={disabled} {...register('notes')} />
    </Field>
  );
}

/** Release time and who can watch. A YouTube video cannot be protected, so there is no choice. */
export function PublishFields({
  register,
  control,
  issues,
  disabled,
  releaseHint,
}: Form & { releaseHint: string }) {
  const t = useTranslations('lessons.form');
  const tAccess = useTranslations('lessons.access');
  const format = useFormatter();
  const problem = useProblemText(issues);
  const [source, month] = useWatch({ control, name: ['source', 'month'] });
  return (
    <>
      <Field label={t('release')} hint={releaseHint} error={problem('releaseAt')}>
        <Input type="datetime-local" disabled={disabled} {...register('releaseAt')} />
      </Field>
      {source === 'youtube' ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t('access')}</span>
          <span>{tAccess('free')}</span>
        </div>
      ) : (
        <Field label={t('access')} error={problem('access')}>
          <Select disabled={disabled} {...register('access')}>
            {LESSON_ACCESS.map((access) => (
              <option key={access} value={access}>
                {access === 'paid'
                  ? tAccess('paidMonth', {
                      month: format.dateTime(monthDate(month), {
                        month: 'long',
                        timeZone: 'Asia/Colombo',
                      }),
                    })
                  : tAccess('free')}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </>
  );
}

function NotesArea({ className, ...props }: ComponentPropsWithRef<'textarea'>) {
  return (
    <textarea
      className={cn(
        'bg-surface text-ink border-line-strong hover:border-ink-2 focus:border-brand disabled:bg-canvas block w-full rounded-md border px-3 py-2.5 text-base disabled:cursor-not-allowed disabled:opacity-70',
        className,
      )}
      {...props}
    />
  );
}
