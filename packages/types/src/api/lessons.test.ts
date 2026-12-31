import { describe, expect, it } from 'vitest';
import {
  createPdfLessonSchema,
  createVideoLessonSchema,
  createYoutubeLessonSchema,
  MAX_POSITION_SEC,
  saveProgressSchema,
  TUTE_MAX_BYTES,
  tuteFileSchema,
  updateLessonSchema,
  youtubeVideoId,
} from './lessons';

const ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const VIDEO = 'dQw4w9WgXcQ';

describe('youtubeVideoId', () => {
  it('reads the id from every common link form', () => {
    for (const link of [
      `https://www.youtube.com/watch?v=${VIDEO}`,
      `https://youtube.com/watch?list=PL123&v=${VIDEO}&t=42s`,
      `https://m.youtube.com/watch?v=${VIDEO}`,
      `https://youtu.be/${VIDEO}?si=abc`,
      `https://www.youtube.com/shorts/${VIDEO}`,
      `https://www.youtube.com/live/${VIDEO}?feature=share`,
      `https://www.youtube-nocookie.com/embed/${VIDEO}`,
      `  https://youtu.be/${VIDEO}  `,
    ])
      expect(youtubeVideoId(link), link).toBe(VIDEO);
  });

  it('refuses other hosts, schemes, channels and malformed ids', () => {
    for (const link of [
      `https://youtube.com.evil.example/watch?v=${VIDEO}`,
      `https://evil.example/youtube.com/watch?v=${VIDEO}`,
      `https://youtube.com@evil.example/watch?v=${VIDEO}`,
      `javascript:alert('${VIDEO}')`,
      `data:text/html,${VIDEO}`,
      'https://www.youtube.com/@channel',
      'https://www.youtube.com/watch?v=short',
      `https://www.youtube.com/watch?v=${VIDEO}%22onload`,
      `https://www.youtube.com/playlist?list=${VIDEO}`,
      VIDEO,
      '',
    ])
      expect(youtubeVideoId(link), link).toBeNull();
  });
});

describe('lesson requests', () => {
  const body = {
    classId: ID,
    month: '2026-10-01',
    title: 'Vectors',
    url: `https://youtu.be/${VIDEO}`,
  };

  it('has no way to ask for a paid YouTube lesson, a status or an unlocked flag', () => {
    expect(createYoutubeLessonSchema.safeParse(body).success).toBe(true);
    for (const extra of [
      { access: 'paid' },
      { status: 'ready' },
      { unlocked: true },
      { tenantId: ID },
    ])
      expect(createYoutubeLessonSchema.safeParse({ ...body, ...extra }).success).toBe(false);
  });

  it('bounds text and dates', () => {
    for (const bad of [
      { title: '   ' },
      { title: 'x'.repeat(121) },
      { notes: 'x'.repeat(4001) },
      { month: '2026-10-02' },
      { month: '0000-01-01' },
      { releaseAt: '0001-01-01T00:00:00Z' },
      { url: 'https://vimeo.com/1' },
    ])
      expect(createYoutubeLessonSchema.safeParse({ ...body, ...bad }).success).toBe(false);
  });

  it('refuses an empty update and moving a lesson to another class', () => {
    expect(updateLessonSchema.safeParse({}).success).toBe(false);
    expect(updateLessonSchema.safeParse({ classId: ID }).success).toBe(false);
    expect(updateLessonSchema.safeParse({ notes: null }).success).toBe(true);
  });
});

describe('video lessons (LES-02)', () => {
  const video = { classId: ID, month: '2026-10-01', title: 'Doppler' };

  it('is paid unless the teacher says free, and takes no provider or status field', () => {
    expect(createVideoLessonSchema.parse(video)).toEqual({ ...video, notes: null, access: 'paid' });
    expect(createVideoLessonSchema.parse({ ...video, access: 'free' }).access).toBe('free');
    for (const extra of [
      { videoId: ID },
      { status: 'ready' },
      { durationSec: 60 },
      { access: 'public' },
      { title: ' ' },
    ])
      expect(
        createVideoLessonSchema.safeParse({ ...video, ...extra }).success,
        JSON.stringify(extra),
      ).toBe(false);
  });
});

describe('watch progress (LES-09)', () => {
  it('takes a position, a done mark, or both, and nothing else', () => {
    for (const good of [{ positionSec: 0 }, { done: false }, { positionSec: MAX_POSITION_SEC, done: true }])
      expect(saveProgressSchema.parse(good)).toEqual(good);
    for (const bad of [
      {},
      { positionSec: -1 },
      { positionSec: 0.5 },
      { positionSec: MAX_POSITION_SEC + 1 },
      { done: 1 },
      { done: true, completedAt: '2026-10-01T00:00:00Z' },
    ])
      expect(saveProgressSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('tutes (LES-04)', () => {
  const file = { name: 'Tute 08 · Sound.pdf', sizeBytes: 2_100_000 };

  it('takes a PDF name in any script, up to 50 MB', () => {
    expect(tuteFileSchema.parse(file)).toEqual(file);
    expect(tuteFileSchema.safeParse({ ...file, name: 'නිබන්ධනය 07.PDF' }).success).toBe(true);
    expect(tuteFileSchema.safeParse({ ...file, sizeBytes: TUTE_MAX_BYTES }).success).toBe(true);
    for (const bad of [
      { sizeBytes: TUTE_MAX_BYTES + 1 },
      { sizeBytes: 0 },
      { name: 'notes.docx' },
      { name: '../notes.pdf' },
      { name: 'a\\b.pdf' },
      { name: 'a\nb.pdf' },
      { name: `${'x'.repeat(120)}.pdf` },
      { key: 'x' },
    ])
      expect(tuteFileSchema.safeParse({ ...file, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
  });

  it('a PDF lesson is a lesson plus its file, and paid by default', () => {
    const lesson = { classId: ID, month: '2026-10-01', title: 'Tute 08', file };
    expect(createPdfLessonSchema.parse(lesson)).toEqual({ ...lesson, notes: null, access: 'paid' });
    expect(createPdfLessonSchema.safeParse({ ...lesson, file: undefined }).success).toBe(false);
    expect(createPdfLessonSchema.safeParse({ ...lesson, status: 'ready' }).success).toBe(false);
  });
});
