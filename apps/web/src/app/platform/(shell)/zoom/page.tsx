import { Container, Logo } from '@remix/ui';
import { getTranslations } from 'next-intl/server';

/** The API sends a browser here when it does not know the Zoom state (ADR 0011 §1). */
export default async function PlatformZoomPage() {
  const [t, a11y] = await Promise.all([
    getTranslations('platform.zoom'),
    getTranslations('common.a11y'),
  ]);
  return (
    <main id="main" className="py-16 sm:py-24">
      <Container width="app" className="flex flex-col gap-4">
        <Logo size={28} label={a11y('remix')} />
        <h1 className="font-display m-0 text-3xl font-bold tracking-tight">{t('title')}</h1>
        <p className="text-muted m-0 max-w-xl">{t('body')}</p>
      </Container>
    </main>
  );
}
