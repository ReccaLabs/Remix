// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import type {
  ClassSummary,
  MyClassLessonsResponse,
  MyLesson,
  MyLessonSummary,
  TenantPublic,
} from '@remix/types/api';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import learn from '../../../messages/en/learn.json';
import portal from '../../../messages/en/portal.json';
import { expectNoAxeViolations } from '../../../test/axe';

const messages = { learn, portal };
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getMessages: async () => messages,
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: messages as never, namespace } as never),
  getFormatter: async () => ({
    dateTime: (d: Date, opts?: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('en', { ...opts, timeZone: 'Asia/Colombo' }).format(d),
  }),
}));
const server = vi.hoisted(() => ({
  tenant: vi.fn(), student: vi.fn(), class: vi.fn(), lesson: vi.fn(), siblings: vi.fn(), classes: vi.fn(),
}));
vi.mock('@/server/api', () => ({
  getTenant: server.tenant,
  requireStudent: server.student,
  problemCode: (e: { code?: string }) => e.code ?? null,
}));
vi.mock('@/server/learn', () => ({
  loadClassLessons: server.class, loadLesson: server.lesson, loadSiblings: server.siblings,
}));
vi.mock('@/server/portal', () => ({ loadMyClasses: server.classes }));
vi.mock('@/components/intl-island', () => ({ IntlIsland: ({ children }: { children: ReactNode }) => children }));

const { default: ClassPage } = await import('@/app/tenant/app/(portal)/classes/[classId]/page');
const { default: LessonPage } = await import('@/app/tenant/app/(player)/lessons/[id]/page');
const { StudentGate } = await import('../portal/student-gate');
const { ContinueWatchingCard } = await import('./continue-watching');

/** Resolves async server components the way the server would, so that jsdom can render them. */
async function resolve(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!isValidElement(node)) return node;
  const { type, props, key } = node as ReactElement<Record<string, unknown>>;
  if (typeof type === 'function' && type.constructor.name === 'AsyncFunction')
    return resolve(await (type as (p: unknown) => Promise<ReactNode>)(props));
  const { cloneElement } = await import('react');
  const next: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(props))
    if (isValidElement(value) || Array.isArray(value)) next[name] = await resolve(value as ReactNode);
  const { children, ...rest } = next;
  return cloneElement(
    node,
    { ...rest, key } as never,
    ...(children === undefined ? [] : Array.isArray(children) ? (children as ReactNode[]) : [children as ReactNode]),
  );
}
const show = async (ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={messages}>
      {await resolve(ui)}
    </NextIntlClientProvider>,
  );

const id = (n: number) => `0193f1c2-7b1d-7c3e-9a4f-${String(n).padStart(12, '0')}`;
const DONE = '2026-10-10T00:00:00Z';
const item = (n: number, over: Partial<MyLessonSummary> = {}): MyLessonSummary => ({
  id: id(n), title: `Lesson ${n}`, source: 'video', access: 'paid', durationSec: 3130,
  releaseAt: '2026-10-03T02:30:00Z', locked: false, tute: null, progress: null, ...over,
});
const month = (over: Partial<MyClassLessonsResponse> = {}): MyClassLessonsResponse => ({
  classId: id(100), className: 'Physics Theory', teacherName: 'Kamal Jayasinghe', month: '2026-10-01',
  months: [
    { month: '2026-10-01', unlocked: true, openCents: 0 },
    { month: '2026-09-01', unlocked: false, openCents: 250_000 },
  ],
  items: [
    item(12, { progress: { positionSec: 3130, furthestSec: 3130, completedAt: DONE } }),
    item(14, { progress: { positionSec: 1080, furthestSec: 1080, completedAt: null } }),
    item(15, { tute: { name: 'Tute 07.pdf', sizeBytes: 2_500_000 } }),
    item(16, { source: 'pdf', durationSec: null, title: 'Formula sheet', tute: { name: 'f.pdf', sizeBytes: 900_000 } }),
  ],
  ...over,
});
const lesson = (over: Partial<MyLesson> = {}): MyLesson => ({
  id: id(14), classId: id(100), className: 'Physics Theory', teacherName: 'Kamal Jayasinghe', month: '2026-10-01',
  title: 'Lesson 14', notes: 'Read page 12\nTry Q3', source: 'video', access: 'paid', durationSec: 3130,
  youtubeId: null, tute: null, progress: null, feeCents: 250_000, enrolled: true, ...over,
});
const tenant = { id: id(1), name: 'Kamal Physics', status: 'active', logoUrl: null } as TenantPublic;

beforeEach(() => {
  server.tenant.mockResolvedValue(tenant);
  server.student.mockResolvedValue({ user: { displayName: 'Nimali Perera' } });
  server.classes.mockResolvedValue({
    ok: true,
    items: [{ id: id(100), schedule: [{ weekday: 6, startTime: '08:00' }], place: 'hybrid', medium: 'sinhala' } as unknown as ClassSummary],
  });
  server.siblings.mockResolvedValue(month());
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const classPage = (query = {}) =>
  show(<ClassPage params={Promise.resolve({ classId: id(100) })} searchParams={Promise.resolve(query)} />);
const lessonPage = () => show(<LessonPage params={Promise.resolve({ id: id(14) })} />);

describe('class page (LES-08)', () => {
  it('shows a paid month: videos with progress in words, tutes, months oldest first; axe clean', async () => {
    server.class.mockResolvedValue(month());
    const { container } = await classPage({ month: '2026-10' });
    expect(server.class).toHaveBeenCalledWith(id(100), '2026-10-01');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Physics Theory');
    expect(screen.getByText('Kamal Jayasinghe · Sat 8:00 AM · Hall and online · Sinhala medium')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Months' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      `/app/classes/${id(100)}?month=2026-09`,
      `/app/classes/${id(100)}?month=2026-10`,
    ]);
    const videos = within(screen.getByRole('region', { name: 'Video lessons · 3' }));
    expect(videos.getByRole('link', { name: /Lesson 12/ })).toHaveTextContent('52 min · Watched');
    expect(videos.getByRole('link', { name: /Lesson 14/ })).toHaveTextContent('18 / 52 min');
    expect(videos.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35');
    expect(videos.getByRole('link', { name: /Lesson 15/ })).toHaveTextContent('52 min · New');
    const tutes = within(screen.getByRole('region', { name: 'Tutes · 2' }));
    expect(tutes.getByRole('button', { name: /Tute 07\.pdf/ })).toHaveTextContent('PDF · 2.4 MB · With Lesson 15');
    expect(tutes.getByRole('link', { name: 'Notes for Formula sheet' })).toHaveAttribute('href', `/app/lessons/${id(16)}`);
    expect(screen.queryByRole('link', { name: /unlock/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('shows a locked month: titles without links, the price, and a free lesson that still opens', async () => {
    server.class.mockResolvedValue(
      month({
        months: [{ month: '2026-10-01', unlocked: false, openCents: 250_000 }],
        items: [
          item(16, { locked: true }),
          item(17, { source: 'pdf', locked: true, title: 'Tute 08' }),
          item(18, { source: 'youtube', access: 'free', durationSec: null }),
        ],
      }),
    );
    const { container } = await classPage();
    expect(screen.getByRole('link', { name: 'Pay LKR 2,500 to unlock October' })).toHaveAttribute('href', '/app/pay');
    expect(screen.getByText('Sat, Oct 3 · Locked')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Lesson 16/ })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: /Lesson 18/ })).toHaveTextContent('Free');
    await expectNoAxeViolations(container);
  });

  it('shows cents that are left to pay, and does not send a student without an invoice to Pay', async () => {
    server.class.mockResolvedValue(month({ months: [{ month: '2026-10-01', unlocked: false, openCents: 50_050 }] }));
    await classPage();
    expect(screen.getByRole('link', { name: 'Pay LKR 500.50 to unlock October' })).toBeInTheDocument();
    cleanup();
    server.class.mockResolvedValue(month({ months: [{ month: '2026-10-01', unlocked: false, openCents: null }], items: [] }));
    await classPage();
    expect(screen.getByText(/no fee to pay for it yet/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /unlock/ })).toBeNull();
    expect(screen.getByRole('heading', { name: 'No lessons for October yet' })).toBeInTheDocument();
  });

  it('an error keeps the month in "Try again"', async () => {
    server.class.mockResolvedValue(null);
    await classPage({ month: '2026-09' });
    expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', `/app/classes/${id(100)}?month=2026-09`);
  });
});

describe('lesson page (LES-06/07)', () => {
  it('shows notes, tute, Mark as done and the month, and no pass in the page; axe clean', async () => {
    server.lesson.mockResolvedValue({ kind: 'open', lesson: lesson({ tute: { name: 'Tute 07.pdf', sizeBytes: 2_500_000 } }) });
    const { container } = await lessonPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Lesson 14' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Teacher notes' })).toHaveTextContent('Read page 12');
    expect(screen.getByRole('button', { name: /Tute 07\.pdf/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark as done' })).toBeInTheDocument();
    expect(screen.getByText(/can't be downloaded/)).toBeInTheDocument();
    const list = within(screen.getByRole('region', { name: 'October 2026 · 4 lessons' }));
    expect(list.getByRole('link', { current: 'page' })).toHaveTextContent('This lesson · 18 of 52 min');
    expect(list.getByRole('link', { name: /Lesson 12/ })).toHaveTextContent('Watched');
    expect(container.innerHTML).not.toMatch(/token|iframe/);
    expect(screen.queryByText(/free preview/)).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('a free preview of another class names the fee and who can add the student', async () => {
    server.siblings.mockResolvedValue(null);
    server.lesson.mockResolvedValue({
      kind: 'open',
      lesson: lesson({ source: 'youtube', access: 'free', youtubeId: 'dQw4w9WgXcQ', durationSec: null, enrolled: false }),
    });
    const { container } = await lessonPage();
    expect(screen.getByText('This lesson is a free preview.')).toBeInTheDocument();
    const join = screen.getByRole('region', { name: 'Full lessons are for enrolled students' });
    expect(join).toHaveTextContent('Physics Theory · LKR 2,500 / month');
    expect(join).toHaveTextContent('To join this class, ask Kamal Physics.');
    expect(screen.getByRole('button', { name: /Play video/ })).toBeInTheDocument();
    // No links to a class page that would answer 404.
    expect(container.querySelector('a[href^="/app/classes/"]')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('a PDF lesson has no player', async () => {
    server.lesson.mockResolvedValue({ kind: 'open', lesson: lesson({ source: 'pdf', durationSec: null, tute: { name: 'f.pdf', sizeBytes: 10 } }) });
    await lessonPage();
    expect(screen.queryByTestId('stage')).toBeNull();
    expect(screen.getByRole('button', { name: /f\.pdf/ })).toBeInTheDocument();
  });

  it('locked and failed say what to do', async () => {
    server.lesson.mockResolvedValue({ kind: 'locked' });
    const { container } = await lessonPage();
    expect(screen.getByRole('link', { name: 'Go to Pay' })).toHaveAttribute('href', '/app/pay');
    await expectNoAxeViolations(container);
    cleanup();
    server.lesson.mockResolvedValue({ kind: 'error' });
    await lessonPage();
    expect(screen.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', `/app/lessons/${id(14)}`);
  });
});

describe('Continue watching (LES-09)', () => {
  const watching = { lessonId: id(14), title: 'Lesson 14', classId: id(100), className: 'Physics Theory', month: '2026-09-01', positionSec: 1080 };
  it('links to the lesson and says how far', async () => {
    const { container } = await show(<ContinueWatchingCard item={{ ...watching, durationSec: 3130 }} />);
    const link = screen.getByRole('link', { name: /Lesson 14/ });
    expect(link).toHaveAttribute('href', `/app/lessons/${id(14)}`);
    expect(link).toHaveTextContent('18 of 52 min · Physics Theory · Sep 2026');
    await expectNoAxeViolations(container);
  });
  it('works without a known length', async () => {
    await show(<ContinueWatchingCard item={{ ...watching, durationSec: null }} />);
    expect(screen.getByRole('link')).toHaveTextContent('18 min watched');
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('StudentGate', () => {
  const inside = vi.fn(() => <p>Inside</p>);
  beforeEach(() => inside.mockClear());
  const gate = () => StudentGate({ children: inside });

  it('hands the institute and the student to the layout', async () => {
    await gate();
    expect(inside).toHaveBeenCalledWith({ tenant, session: { user: { displayName: 'Nimali Perera' } } });
  });
  it('renders nothing of the page while the institute is suspended', async () => {
    server.tenant.mockResolvedValue({ ...tenant, status: 'suspended' });
    await gate();
    server.tenant.mockResolvedValue(tenant);
    server.student.mockRejectedValue({ code: 'TENANT_UNAVAILABLE' });
    await gate();
    expect(inside).not.toHaveBeenCalled();
  });
  it('lets the redirect to the login through', async () => {
    server.student.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(gate()).rejects.toThrow('NEXT_REDIRECT');
  });
});
