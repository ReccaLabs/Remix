import { describe, expect, it } from 'vitest';
import type { MyLessonSummary } from '@remix/types/api';
import {
  classHref,
  lessonHref,
  lessonState,
  minutes,
  monthParam,
  passLifetimeMs,
  playerUrl,
  resumeFrom,
  splitLessons,
  watchedPercent,
  youtubeEmbedUrl,
} from './learn';

const progress = (positionSec: number, completedAt: string | null = null) => ({
  positionSec,
  furthestSec: positionSec,
  completedAt,
});
const DONE = '2026-10-01T00:00:00Z';

describe('addresses', () => {
  it('writes months the short way and reads them back', () => {
    expect(classHref('c1')).toBe('/app/classes/c1');
    expect(classHref('c1', '2026-10-01')).toBe('/app/classes/c1?month=2026-10');
    expect(lessonHref('l1')).toBe('/app/lessons/l1');
    expect(monthParam('2026-10')).toBe('2026-10-01');
    expect(monthParam(['2026-09', '2026-10'])).toBe('2026-09-01');
    for (const bad of [undefined, '', '2026-13', '2026-10-05', 'x', '../..'])
      expect(monthParam(bad)).toBeUndefined();
  });
  it('builds the YouTube address on the no-cookie host, whatever the id says', () => {
    const url = new URL(youtubeEmbedUrl('dQw4w9WgXcQ'));
    expect(url.origin + url.pathname).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(new URL(youtubeEmbedUrl('../x?y=1')).pathname).toBe('/embed/..%2Fx%3Fy%3D1');
  });
  it('keeps the signature of the player address and adds where to start', () => {
    const signed = 'https://player.test/embed/1/v?token=abc&expires=5';
    const url = new URL(playerUrl(signed, 90.7));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      token: 'abc', expires: '5', autoplay: 'false', playsinline: 'true', t: '90',
    });
    expect(new URL(playerUrl(signed, 0)).searchParams.has('t')).toBe(false);
  });
});

describe('pass lifetime', () => {
  const now = Date.parse('2026-10-01T08:00:00Z');
  const TWO_HOURS = 7_200_000;
  it('is what is left', () => {
    expect(passLifetimeMs('2026-10-01T08:30:00Z', now)).toBe(1_800_000);
  });
  it('is a full pass when the clock of the phone must be wrong, never zero', () => {
    expect(passLifetimeMs('2026-10-01T07:00:00Z', now)).toBe(TWO_HOURS);
    expect(passLifetimeMs('2026-10-02T08:00:00Z', now)).toBe(TWO_HOURS);
    expect(passLifetimeMs('nonsense', now)).toBe(TWO_HOURS);
  });
});

describe('progress', () => {
  it('goes on where the student stopped, except at the very start or end and after finishing', () => {
    expect(resumeFrom(progress(600), 3000)).toBe(600);
    expect(resumeFrom(progress(600), null)).toBe(600);
    expect(resumeFrom(null, 3000)).toBe(0);
    expect(resumeFrom(progress(4), 3000)).toBe(0);
    expect(resumeFrom(progress(2990), 3000)).toBe(0);
    expect(resumeFrom(progress(600, DONE), 3000)).toBe(0);
  });
  it('names the state, and locked wins', () => {
    expect(lessonState({ locked: true, progress: progress(5, DONE) })).toBe('locked');
    expect(lessonState({ locked: false, progress: null })).toBe('new');
    expect(lessonState({ locked: false, progress: progress(5) })).toBe('started');
    expect(lessonState({ locked: false, progress: progress(5, DONE) })).toBe('done');
  });
  it('counts minutes and percent', () => {
    expect([minutes(20), minutes(89), minutes(3130)]).toEqual([1, 1, 52]);
    expect(watchedPercent(1080, 3120)).toBe(35);
    expect(watchedPercent(9999, 3120)).toBe(100);
    expect(watchedPercent(10, null)).toBeNull();
    expect(watchedPercent(10, 0)).toBeNull();
  });
});

it('lists a PDF lesson under tutes only, and the PDF of a video under both', () => {
  const item = (id: string, source: MyLessonSummary['source'], tute: MyLessonSummary['tute']) =>
    ({ id, title: id, source, tute, access: 'paid', durationSec: null, releaseAt: DONE, locked: false, progress: null }) satisfies MyLessonSummary;
  const file = { name: 'a.pdf', sizeBytes: 10 };
  const { videos, tutes } = splitLessons([
    item('video', 'video', null),
    item('both', 'video', file),
    item('youtube', 'youtube', null),
    item('pdf', 'pdf', file),
    item('locked-pdf', 'pdf', null),
  ]);
  expect(videos.map((v) => v.id)).toEqual(['video', 'both', 'youtube']);
  expect(tutes).toEqual([
    { lessonId: 'both', title: 'both', file, own: false },
    { lessonId: 'pdf', title: 'pdf', file, own: true },
    { lessonId: 'locked-pdf', title: 'locked-pdf', file: null, own: true },
  ]);
});
