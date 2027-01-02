// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@remix/ui';
import common from '../../../messages/en/common.json';
import live from '../../../messages/en/live.json';
import { expectNoAxeViolations } from '../../../test/axe';
import { addDays, colomboDate } from '@/lib/classes';
import { ScheduleDialog } from './schedule-dialog';
import { CancelButton, ChangeButton, StartButton } from './session-actions';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const navigate = vi.hoisted(() => ({ hardNavigate: vi.fn() }));
vi.mock('@/lib/navigate', () => navigate);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.refresh.mockReset();
  navigate.hardNavigate.mockReset();
});

const wrap = (ui: ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ common, live }}>
      <ToastProvider dismissLabel="Dismiss" regionLabel="Notifications">
        {ui}
      </ToastProvider>
    </NextIntlClientProvider>,
  );

const ID = '0193f1c2-7b1d-7c3e-9a4f-000000000001';
const HOST = 'https://zoom.example/s/1?zak=secret';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string, extra: object = {}) =>
  json({ type: 'about:blank', title: code, status, code, requestId: 'r1', ...extra }, status);
function stubFetch(respond: () => Response) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => respond());
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const bodyOf = (fetch: ReturnType<typeof stubFetch>): unknown =>
  JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));

describe('ScheduleDialog (10c)', () => {
  const open = async () => {
    wrap(<ScheduleDialog classes={[{ id: ID, name: 'A/L Physics' }]} today="2026-10-15" />);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule live class' }));
    return screen.getByRole('dialog');
  };
  const fill = async (dialog: HTMLElement) => {
    const form = within(dialog);
    await userEvent.selectOptions(form.getByLabelText('Class'), ID);
    await userEvent.type(form.getByLabelText('Start'), '18:30');
    return form;
  };

  it('sends exactly the fields of the contract', async () => {
    const fetch = stubFetch(() => problem(409, 'CONFLICT'));
    const dialog = await open();
    await expectNoAxeViolations(dialog);
    const form = await fill(dialog);
    await userEvent.click(form.getByRole('checkbox', { name: 'Repeat every week' }));
    await userEvent.click(form.getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(fetch)).toEqual({
      classId: ID,
      date: '2026-10-15',
      startTime: '18:30',
      durationMinutes: 120,
      repeatWeekly: true,
      repeatUntil: null,
    });
    expect(await form.findByRole('alert')).toHaveTextContent('Another live class');
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it('puts a refused field next to it, in our words', async () => {
    stubFetch(() =>
      problem(400, 'VALIDATION_FAILED', {
        errors: [{ path: 'startTime', message: 'SERVER WORDS' }],
      }),
    );
    const form = await fill(await open());
    await userEvent.click(form.getByRole('button', { name: 'Schedule' }));
    expect(await form.findByText('Choose a time that has not passed.')).toBeInTheDocument();
    expect(form.queryByText('SERVER WORDS')).not.toBeInTheDocument();
  });

  it('says why nothing can be scheduled without an online class', async () => {
    wrap(<ScheduleDialog classes={[]} today="2026-10-15" />);
    await userEvent.click(screen.getByRole('button', { name: 'Schedule live class' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByRole('alert')).toHaveTextContent('online and hybrid');
    expect(form.getByRole('button', { name: 'Schedule' })).toBeDisabled();
  });
});

describe('StartButton', () => {
  const tab = () => {
    const win = { opener: 'x' as unknown, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(win as unknown as Window);
    return win;
  };

  it('sends the new tab to Zoom and keeps the link out of the page', async () => {
    const win = tab();
    stubFetch(() => json({ hostUrl: HOST }));
    const { container } = wrap(<StartButton id={ID} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start in Zoom' }));
    await waitFor(() => expect(win.location.replace).toHaveBeenCalledWith(HOST));
    expect(win.opener).toBeNull();
    expect(container.innerHTML).not.toContain('zak=');
  });

  it('closes the empty tab when Zoom does not answer', async () => {
    const win = tab();
    stubFetch(() => problem(503, 'MEETING_PROVIDER_UNAVAILABLE'));
    wrap(<StartButton id={ID} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start in Zoom' }));
    expect(await screen.findByText(/Zoom is not answering/)).toBeInTheDocument();
    expect(win.close).toHaveBeenCalled();
    expect(navigate.hardNavigate).not.toHaveBeenCalled();
  });
});

describe('changing and cancelling', () => {
  it('starts the change form from the class, in Colombo time', async () => {
    const fetch = stubFetch(() => problem(409, 'CONFLICT'));
    // A week ahead: the date field only takes the next eight weeks.
    const date = addDays(colomboDate(), 7);
    wrap(<ChangeButton id={ID} startsAt={`${date}T02:30:00.000Z`} durationMinutes={100} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change time' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByLabelText('Date')).toHaveValue(date);
    expect(form.getByLabelText('Start')).toHaveValue('08:00');
    await userEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(fetch)).toEqual({ date, startTime: '08:00', durationMinutes: 100 });
  });

  it('offers later dates only for a weekly class, and sends the reason', async () => {
    const fetch = stubFetch(() => problem(404, 'NOT_FOUND'));
    wrap(<CancelButton id={ID} repeats />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel class' }));
    const dialog = screen.getByRole('dialog');
    await expectNoAxeViolations(dialog);
    const form = within(dialog);
    await userEvent.click(form.getByRole('radio', { name: 'This and all later dates' }));
    await userEvent.type(form.getByLabelText(/Reason students see/), '  Teacher is unwell ');
    await userEvent.click(form.getByRole('button', { name: 'Cancel class' }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(fetch)).toEqual({ scope: 'this_and_later', reason: 'Teacher is unwell' });
  });

  it('asks no scope for a single class', async () => {
    wrap(<CancelButton id={ID} repeats={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel class' }));
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});
