import { getTranslations } from 'next-intl/server';
import { ContentSkeleton } from '@/components/shell/content-skeleton';

export default async function Loading() {
  const t = await getTranslations('learn.class');
  return <ContentSkeleton cards={2} label={t('loading')} />;
}
