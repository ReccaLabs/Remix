'use client';

import { Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { youtubeEmbedUrl } from '@/lib/learn';
import { useLessonProgress } from './lesson-progress';

/**
 * LES-07 — a free YouTube lesson. Nothing is loaded from YouTube before the student presses play,
 * so opening the page tells Google nothing and costs no data.
 */
export function YoutubePlayer({ videoId, title }: { videoId: string; title: string }) {
  const t = useTranslations('learn.player');
  const { report } = useLessonProgress();
  const [playing, setPlaying] = useState(false);
  return (
    <div className="bg-night relative aspect-video w-full overflow-hidden lg:rounded-xl">
      {playing ? (
        <iframe
          src={youtubeEmbedUrl(videoId)}
          title={title}
          className="absolute inset-0 size-full border-0"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setPlaying(true);
            report(0);
          }}
          className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-white"
        >
          <span aria-hidden className="bg-brand flex size-14 items-center justify-center rounded-full">
            <Play size={24} fill="currentColor" />
          </span>
          <span className="font-semibold">{t('playYoutube')}</span>
          <span className="text-night-muted text-[13px]">{t('youtubeNote')}</span>
        </button>
      )}
    </div>
  );
}
