'use client';

import { StatusBadge } from '@remix/ui';
import type { Lesson } from '@remix/types/api';
import { useTranslations } from 'next-intl';
import { LESSON_TONE } from '@/lib/lessons';

export function LessonStatusBadge({ status }: { status: Lesson['status'] }) {
  const t = useTranslations('lessons.status');
  return (
    <StatusBadge
      tone={LESSON_TONE[status]}
      appearance={status === 'scheduled' ? 'outline' : undefined}
    >
      {t(status)}
    </StatusBadge>
  );
}
