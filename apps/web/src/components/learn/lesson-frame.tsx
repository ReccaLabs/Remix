import type { MyLesson, TenantPublic } from '@remix/types/api';
import { ArrowLeft } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { TenantTile } from '@/components/tenant/tenant-tile';
import { initials } from '@/lib/initials';
import { classHref } from '@/lib/learn';
import { PORTAL_PATHS } from '@/lib/paths';
import { monthDate } from '@/lib/people';

/** The bar above a lesson: the institute, the way back, the student (Lesson Player 4a). */
export async function LessonFrame({
  tenant,
  studentName,
  lesson,
  classOpen = false,
  children,
}: {
  tenant: TenantPublic;
  studentName: string;
  lesson?: MyLesson;
  /** False for a free preview of a class the student is not in: it has no page to go back to. */
  classOpen?: boolean;
  children: ReactNode;
}) {
  const [t, shell, format] = await Promise.all([
    getTranslations('learn.lesson'),
    getTranslations('portal.shell'),
    getFormatter(),
  ]);
  const back = lesson && classOpen ? classHref(lesson.classId, lesson.month) : PORTAL_PATHS.classes;
  const month = lesson
    ? format.dateTime(monthDate(lesson.month), { month: 'long', year: 'numeric' })
    : null;
  const link = 'inline-flex min-h-11 items-center';
  return (
    <div className="bg-canvas text-ink flex min-h-dvh flex-col text-[15px] leading-[22px] lg:text-sm lg:leading-5">
      <a
        href="#main"
        className="bg-surface text-brand shadow-card sr-only z-[60] rounded-md px-4 py-3 font-semibold focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        {shell('skipToContent')}
      </a>
      <header className="bg-surface border-line lg:min-h-15 flex min-h-14 items-center gap-3 border-b px-4 lg:px-6">
        <a
          href={back}
          className="text-ink hover:text-ink flex min-h-11 min-w-0 items-center gap-2 font-medium lg:hidden"
        >
          <ArrowLeft aria-hidden size={20} className="flex-none" />
          <span className="truncate">
            {lesson && classOpen ? t('backTo', { name: lesson.className }) : t('backTo', { name: t('classes') })}
          </span>
        </a>
        <span className="hidden lg:flex">
          <TenantTile tenant={tenant} size="sm" />
        </span>
        <nav aria-label={t('crumbs')} className="hidden min-w-0 lg:block">
          <ol className="text-muted m-0 flex list-none items-center gap-2 p-0">
            <li>
              <a href={PORTAL_PATHS.classes} className={link}>
                {t('classes')}
              </a>
            </li>
            {lesson ? (
              <>
                <li aria-hidden>/</li>
                <li className="min-w-0 truncate">
                  {classOpen ? (
                    <a href={classHref(lesson.classId)} className={link}>
                      {lesson.className}
                    </a>
                  ) : (
                    lesson.className
                  )}
                </li>
                <li aria-hidden>/</li>
                <li>
                  {classOpen ? (
                    <a href={back} className={link}>
                      {month}
                    </a>
                  ) : (
                    month
                  )}
                </li>
              </>
            ) : null}
          </ol>
        </nav>
        <span className="flex-1" />
        <span
          role="img"
          aria-label={studentName}
          className="bg-line text-ink hidden size-8 flex-none items-center justify-center rounded-full text-xs font-semibold lg:flex"
        >
          {initials(studentName)}
        </span>
      </header>
      <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
        {children}
      </main>
    </div>
  );
}
