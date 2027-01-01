'use client';

import { Button, Field, Input, buttonClass, cn } from '@remix/ui';
import { LESSON_SOURCES } from '@remix/types/api';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useRef, type FormEvent } from 'react';
import { Select } from '@/components/people/select';
import { hasLessonFilters, lessonsHref, parseLessonsQuery, type LessonsQuery } from '@/lib/lessons';
import { ADMIN_PATHS } from '@/lib/paths';
import { monthDate } from '@/lib/people';

/** Search and filters of the lessons list (9a). The URL is the state, as on the classes list. */
export function LessonsToolbar({
  query,
  classes,
  months,
}: {
  query: LessonsQuery;
  classes: readonly { id: string; name: string }[];
  months: readonly string[];
}) {
  const t = useTranslations('lessons.filters');
  const format = useFormatter();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);

  function apply(event: FormEvent) {
    event.preventDefault();
    if (!form.current) return;
    const values = Object.fromEntries(
      [...new FormData(form.current).entries()].filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    router.push(lessonsHref(ADMIN_PATHS.lessons, parseLessonsQuery(values)));
  }
  const change = () => form.current?.requestSubmit();

  return (
    <div className="bg-surface border-line flex flex-col gap-3 rounded-lg border p-3 lg:p-4">
      <form
        ref={form}
        role="search"
        aria-label={t('label')}
        onSubmit={apply}
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]"
      >
        {query.source ? <input type="hidden" name="source" value={query.source} /> : null}
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-1">
          <Field label={t('search')} className="min-w-0 flex-1">
            <Input
              type="search"
              name="q"
              defaultValue={query.q ?? ''}
              autoComplete="off"
              maxLength={80}
            />
          </Field>
          <Button type="submit" variant="secondary" aria-label={t('searchButton')}>
            <Search aria-hidden size={18} />
          </Button>
        </div>
        <Field label={t('class')}>
          <Select name="classId" defaultValue={query.classId ?? ''} onChange={change}>
            <option value="">{t('allClasses')}</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('month')}>
          <Select name="month" defaultValue={query.month ?? ''} onChange={change}>
            <option value="">{t('allMonths')}</option>
            {months.map((m) => (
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
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label={t('source')} className="flex flex-wrap gap-1">
          {([undefined, ...LESSON_SOURCES] as const).map((source) => (
            <Link
              key={source ?? 'all'}
              href={lessonsHref(ADMIN_PATHS.lessons, { ...query, source })}
              aria-current={query.source === source ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-sm font-medium',
                query.source === source
                  ? 'bg-brand-soft text-brand font-semibold'
                  : 'text-muted hover:text-ink',
              )}
            >
              {t(source ?? 'all')}
            </Link>
          ))}
        </nav>
        {hasLessonFilters(query) ? (
          <Link
            href={ADMIN_PATHS.lessons}
            className={buttonClass({ variant: 'ghost', size: 'md', className: 'pointer-coarse:min-h-11' })}
          >
            {t('clear')}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
