import type { Lesson } from '@remix/types/api';
import { describe, expect, it } from 'vitest';
import {
  changeIssues,
  fileSize,
  fromLocalInput,
  hasViews,
  isWorking,
  lessonChanges,
  lessonMonths,
  lessonsHref,
  newLessonIssues,
  parseLessonsQuery,
  toLocalInput,
  tuteFile,
  tuteProblem,
  valuesFromLesson,
  videoGb,
  videoProblem,
  type LessonFormValues,
} from './lessons';

const CLASS = '0193f1c2-7b1d-4c3e-9a4f-000000000001';
const values = (over: Partial<LessonFormValues> = {}): LessonFormValues => ({
  source: 'video',
  classId: CLASS,
  month: '2026-10-01',
  title: 'Sound',
  notes: '',
  access: 'paid',
  releaseAt: '',
  youtubeUrl: '',
  ...over,
});
const file = (name: string, type = '', size = 3) => {
  const f = new File(['abc'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
const mp4 = file('a.mp4', 'video/mp4');
const none = { video: null, tute: null };
const lesson: Lesson = {
  id: CLASS,
  classId: CLASS,
  className: 'Physics',
  month: '2026-10-01',
  title: 'Sound',
  notes: 'Read first',
  source: 'video',
  access: 'paid',
  status: 'ready',
  releaseAt: '2026-10-03T05:30:00.000Z',
  durationSec: 60,
  youtubeId: null,
  tute: null,
  views: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
};

describe('lessons query', () => {
  it('goes to the URL and back, dropping what is not valid', () => {
    const query = { classId: CLASS, month: '2026-10-01', source: 'pdf', q: 'sound' } as const;
    const href = lessonsHref('/admin/lessons', query);
    expect(parseLessonsQuery(Object.fromEntries(new URL(href, 'http://x').searchParams))).toEqual(query);
    expect(parseLessonsQuery({ classId: 'x', month: '2026-13', source: 'dvd', q: ['a', 'b'], z: '1' })).toEqual({ q: 'a' });
    expect(lessonsHref('/admin/lessons', {})).toBe('/admin/lessons');
  });

  it('offers half a year each way, newest first, and keeps an older chosen month', () => {
    const months = lessonMonths('2026-12-01', '2025-01-01');
    expect(months).toHaveLength(14);
    expect([months[0], months[12], months[13]]).toEqual(['2027-06-01', '2026-06-01', '2025-01-01']);
    expect(lessonMonths('2026-01-01').at(-1)).toBe('2025-07-01');
  });
});

describe('release time', () => {
  it('is typed and shown in Colombo time, whatever the computer is set to', () => {
    expect(fromLocalInput('2026-10-03T11:00')).toBe('2026-10-03T05:30:00.000Z');
    expect(toLocalInput('2026-10-03T05:30:00.000Z')).toBe('2026-10-03T11:00');
    expect(toLocalInput('2026-10-02T20:00:00.000Z')).toBe('2026-10-03T01:30');
    for (const bad of ['', '2026-10-03', '2026-13-03T11:00', '2026-10-03T25:00'])
      expect(fromLocalInput(bad)).toBeNull();
  });
});

describe('new lesson', () => {
  it('accepts a complete lesson of each kind', () => {
    expect(newLessonIssues(values(), { video: mp4, tute: null })).toEqual({});
    expect(newLessonIssues(values({ source: 'pdf' }), { video: null, tute: file('t.PDF') })).toEqual({});
    expect(
      newLessonIssues(values({ source: 'youtube', youtubeUrl: ' https://youtu.be/dQw4w9WgXcQ ' }), none),
    ).toEqual({});
  });

  it('says what is missing, on its field', () => {
    expect(newLessonIssues(values({ classId: '', title: ' ', releaseAt: 'soon' }), none)).toEqual({
      classId: 'required',
      title: 'required',
      releaseAt: 'invalid',
      video: 'videoMissing',
    });
    expect(newLessonIssues(values({ source: 'pdf' }), none)).toEqual({ tute: 'pdfMissing' });
    expect(newLessonIssues(values({ source: 'youtube', youtubeUrl: 'https://example.com' }), none)).toEqual({
      youtubeUrl: 'youtube',
    });
  });

  it('checks files before an upload starts', () => {
    expect(videoProblem(file('a.mkv'))).toBeNull();
    expect(videoProblem(file('a.docx', 'application/msword'))).toBe('videoType');
    expect(videoProblem(file('a.mp4', 'video/mp4', 0))).toBe('videoEmpty');
    expect(tuteProblem(file('a.docx'))).toBe('pdfType');
    expect(tuteProblem(file('a.pdf', '', 0))).toBe('pdfEmpty');
    expect(tuteProblem(file('a.pdf', '', 50 * 1024 * 1024))).toBeNull();
    expect(tuteProblem(file('a.pdf', '', 50 * 1024 * 1024 + 1))).toBe('pdfTooLarge');
  });

  it('gives a PDF a name the API accepts', () => {
    expect(tuteFile(file('Tute 08 · Sound.PDF')).name).toBe('Tute 08 · Sound.pdf');
    expect(tuteFile(file('a/b\\c\u0007.pdf')).name).not.toMatch(/[/\\\u0007]/);
    expect(tuteFile(file(`${'x'.repeat(300)}.pdf`)).name).toHaveLength(120);
    expect(tuteFile(file('.pdf')).name).toBe('tute.pdf');
  });
});

describe('edit', () => {
  it('sends only what changed', () => {
    const before = valuesFromLesson(lesson);
    expect(lessonChanges(lesson, before)).toEqual({});
    expect(lessonChanges(lesson, { ...before, notes: ' ', releaseAt: '2026-10-04T08:00' })).toEqual({
      notes: null,
      releaseAt: '2026-10-04T02:30:00.000Z',
    });
    const now = new Date('2026-10-02T00:00:00Z');
    expect(lessonChanges(lesson, { ...before, releaseAt: '' }, now)).toEqual({ releaseAt: now.toISOString() });
  });

  it('keeps the seconds of a release time nobody touched', () => {
    const exact = { ...lesson, releaseAt: '2026-10-03T05:30:41.123Z' };
    expect(lessonChanges(exact, { ...valuesFromLesson(exact), title: 'New' })).toEqual({ title: 'New' });
  });

  it('checks the changes with the API rules', () => {
    expect(changeIssues({})).toEqual({});
    expect(changeIssues({ title: '' })).toEqual({ title: 'required' });
    expect(changeIssues({ releaseAt: 'invalid' })).toEqual({ releaseAt: 'invalid' });
  });
});

it('sizes and work in progress', () => {
  expect(fileSize(2_202_009)).toEqual({ value: 2.1, unit: 'MB' });
  expect(fileSize(1.8 * 1024 ** 3)).toEqual({ value: 1.8, unit: 'GB' });
  expect(fileSize(3)).toEqual({ value: 1, unit: 'KB' });
  expect(fileSize(0)).toEqual({ value: 0, unit: 'KB' });
  expect(isWorking(lesson)).toBe(false);
  expect(isWorking({ status: 'ready', tute: { name: 'a.pdf', sizeBytes: 1, status: 'processing', failure: null } })).toBe(true);
});

describe('views and video use (LES-09, LES-11)', () => {
  it('shows a number only for lessons students can open, or could once', () => {
    expect(hasViews({ status: 'ready', views: 0 })).toBe(true);
    expect(hasViews({ status: 'scheduled', views: 0 })).toBe(false);
    expect(hasViews({ status: 'processing', views: 0 })).toBe(false);
    expect(hasViews({ status: 'scheduled', views: 3 })).toBe(true);
  });

  it('rounds bytes to decimal GB, and does not call a little nothing', () => {
    expect(videoGb(0)).toBe(0);
    expect(videoGb(1)).toBeNull();
    expect(videoGb(50_000_000)).toBe(0.1);
    expect(videoGb(3_250_000_000)).toBe(3.3);
    expect(videoGb(9_990_000_000)).toBe(10);
    expect(videoGb(212_400_000_000)).toBe(212);
  });
});
