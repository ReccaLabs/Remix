import { Video } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

const STEPS = ['signIn', 'schedule', 'join', 'attendance'] as const;

/** 10a — what Live classes do and how to start. `action` is what this person can do about it. */
export async function ZoomExplainer({ action }: { action: ReactNode }) {
  const t = await getTranslations('live.explainer');
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <section
        aria-labelledby="explainer-title"
        className="flex flex-col items-start gap-3 rounded-lg border border-line bg-surface p-4 lg:p-6"
      >
        <Video aria-hidden="true" size={28} className="text-brand" />
        <h2 id="explainer-title" className="m-0 text-lg font-semibold">
          {t('title')}
        </h2>
        <p className="m-0 text-pretty">{t('body')}</p>
        <p className="m-0 text-sm text-muted">{t('plan')}</p>
        {action}
      </section>
      <section
        aria-labelledby="how-title"
        className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 lg:p-6"
      >
        <h2 id="how-title" className="m-0 text-base font-semibold">
          {t('howTitle')}
        </h2>
        <ol className="m-0 flex list-none flex-col gap-3 p-0">
          {STEPS.map((step, index) => (
            <li key={step} className="flex items-center gap-3 text-sm">
              <span
                aria-hidden="true"
                className="inline-flex size-7 flex-none items-center justify-center rounded-full border border-line font-semibold"
              >
                {index + 1}
              </span>
              {t(`steps.${step}`)}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
