import { buttonClass, EmptyState } from '@remix/ui';
import { CircleAlert, Lock } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { lessonHref } from '@/lib/learn';
import { PORTAL_PATHS } from '@/lib/paths';

/** The lesson is not paid for, or could not be loaded. The API's refusal names neither its title nor
 * its class, so this page cannot either. */
export async function LessonProblem({
  kind,
  lessonId,
}: {
  kind: 'locked' | 'error';
  lessonId: string;
}) {
  const t = await getTranslations('learn.lesson');
  const locked = kind === 'locked';
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8 lg:py-16">
      <h1 className="sr-only">{t(locked ? 'lockedTitle' : 'errorTitle')}</h1>
      <EmptyState
        className="bg-surface border-line rounded-lg border"
        icon={locked ? <Lock /> : <CircleAlert />}
        title={t(locked ? 'lockedTitle' : 'errorTitle')}
        description={t(locked ? 'lockedBody' : 'errorBody')}
        action={
          <a href={locked ? PORTAL_PATHS.pay : lessonHref(lessonId)} className={buttonClass()}>
            {t(locked ? 'pay' : 'retry')}
          </a>
        }
      />
    </div>
  );
}
