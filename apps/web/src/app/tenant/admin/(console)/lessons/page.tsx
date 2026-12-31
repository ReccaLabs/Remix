import { can } from '@remix/types';
import { buttonClass, EmptyState } from '@remix/ui';
import { CircleAlert } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LessonsPanel } from '@/components/lessons/lessons-panel';
import { LessonsToolbar } from '@/components/lessons/lessons-toolbar';
import { PeopleIsland } from '@/components/people/people-island';
import { PageBody, PageTitle } from '@/components/shell/page-body';
import { parseClassesQuery } from '@/lib/classes';
import { hasLessonFilters, lessonMonths, parseLessonsQuery } from '@/lib/lessons';
import { ADMIN_PATHS } from '@/lib/paths';
import { currentMonth } from '@/lib/people';
import { requireStaff } from '@/server/api';
import { loadClasses } from '@/server/classes';
import { loadLessons } from '@/server/lessons';
import { adminMetadata } from '@/server/metadata';

/**
 * Admin Lessons (9a desktop, 9d phone; LES-01…05). Filters are in the URL. A teacher only ever
 * gets the lessons of their own classes (enforced by the API).
 */

export const generateMetadata = () => adminMetadata('lessons');

export default async function LessonsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, session] = await Promise.all([searchParams, requireStaff()]);
  if (!can(session.user.roles, 'lessons.read')) notFound();
  const query = parseLessonsQuery(params);
  const [lessons, classList, t] = await Promise.all([
    loadLessons(query),
    loadClasses(parseClassesQuery({})),
    getTranslations('lessons'),
  ]);
  const month = currentMonth();
  const classes = classList.ok ? classList.data.items.map(({ id, name }) => ({ id, name })) : [];
  const count = lessons.ok ? lessons.data.items.length : 0;

  const heading = (
    <PageTitle
      title={t('title')}
      subtitle={
        lessons.ok ? t(lessons.data.truncated ? 'countMore' : 'count', { count }) : undefined
      }
    />
  );
  const toolbar = (
    <LessonsToolbar
      key={JSON.stringify(query)}
      query={query}
      classes={classes}
      months={lessonMonths(month, query.month)}
    />
  );

  return (
    <PageBody width="admin">
      <PeopleIsland namespaces={['lessons', 'uploads']}>
        {lessons.ok && classList.ok ? (
          <LessonsPanel
            heading={heading}
            toolbar={toolbar}
            items={lessons.data.items}
            filtered={hasLessonFilters(query)}
            classes={classes}
            classId={query.classId}
            month={month}
            canWrite={can(session.user.roles, 'lessons.write')}
          />
        ) : (
          <>
            {heading}
            {toolbar}
            <EmptyState
              className="bg-surface border-line rounded-lg border"
              icon={<CircleAlert />}
              title={t('loadError.title')}
              description={t('loadError.body')}
              action={
                <a href={ADMIN_PATHS.lessons} className={buttonClass({ variant: 'secondary' })}>
                  {t('loadError.retry')}
                </a>
              }
            />
          </>
        )}
      </PeopleIsland>
    </PageBody>
  );
}
