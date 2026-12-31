import { tenantAccess } from '@remix/types/api';
import type { Metadata } from 'next';
import { IntlIsland } from '@/components/intl-island';
import { LessonFrame } from '@/components/learn/lesson-frame';
import { LessonProblem } from '@/components/learn/lesson-problem';
import { LessonView } from '@/components/learn/lesson-view';
import { getTenant, requireStudent } from '@/server/api';
import { loadLesson, loadSiblings } from '@/server/learn';
import { portalMetadata } from '@/server/metadata';

/**
 * LES-06/07 — one lesson: protected video (4a, 4b), free YouTube preview (4c) or a PDF. Always
 * opened with a full page load (`lessonHref`). The pass that plays the video is not in this HTML.
 */

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const fallback = await portalMetadata('lesson');
  if (!tenantAccess((await getTenant()).status).studentPortal) return fallback;
  const [{ id }] = await Promise.all([params, requireStudent()]);
  const loaded = await loadLesson(id);
  return loaded.kind === 'open' ? { title: loaded.lesson.title } : fallback;
}

interface Props {
  params: Promise<{ id: string }>;
}

export default async function LessonPage({ params }: Props) {
  const [{ id }, session, tenant] = await Promise.all([params, requireStudent(), getTenant()]);
  const loaded = await loadLesson(id);
  const who = { tenant, studentName: session.user.displayName };
  if (loaded.kind !== 'open') {
    return (
      <LessonFrame {...who}>
        <LessonProblem kind={loaded.kind} lessonId={id} />
      </LessonFrame>
    );
  }
  const { lesson } = loaded;
  const month = await loadSiblings(lesson);
  return (
    <LessonFrame {...who} lesson={lesson} classOpen={month !== null}>
      <IntlIsland namespaces={['learn']}>
        <LessonView lesson={lesson} month={month} instituteName={tenant.name} />
      </IntlIsland>
    </LessonFrame>
  );
}
