import { MAX_PLAYBACK_TTL_SEC } from '../../integrations/video/video.provider';

/** Time to pause, rewind and think on top of the lesson itself. */
const MARGIN_SEC = 30 * 60;

/** ADR 0010 §4: the lesson length plus a margin, never above two hours. */
export function playbackTtlSec(durationSec: number | null): number {
  if (durationSec === null) return MAX_PLAYBACK_TTL_SEC;
  return Math.min(durationSec + MARGIN_SEC, MAX_PLAYBACK_TTL_SEC);
}

/** `+94771234521` → `077 xxx 4521`; other countries show the last four digits only. */
export function watermarkPhone(phone: string): string {
  const local = /^\+94(\d{2})\d{3}(\d{4})$/.exec(phone);
  return local ? `0${local[1]} xxx ${local[2]}` : `xxx ${phone.slice(-4)}`;
}
