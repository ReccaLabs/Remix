import { describe, expect, it } from 'vitest';
import { MeetingProviderError } from './meeting.provider';
import { unconfiguredMeetingCalls, ZoomMeetings, type ZoomAccessSource } from './zoom-meetings';

const NOW = new Date('2026-10-15T04:30:00Z');
const TENANT = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const target = { tenantId: TENANT, connection: { provider: 'zoom' as const, connectionId: 'c1' } };
const meeting = { ...target, meetingId: '123' };
const schedule = { startAt: NOW, durationMinutes: 90, timezone: 'Asia/Colombo' as const };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const noContent = () => new Response(null, { status: 204 });

function zoom(answers: (Response | Error)[], connectionId = 'c1') {
  const seen: { url: string; init: RequestInit }[] = [];
  const asked: (Date | undefined)[] = [];
  const tokens: ZoomAccessSource = {
    access: (_tenant, options) => {
      asked.push(options?.refreshedBefore);
      return Promise.resolve({ kind: 'ok', accessToken: `AT-${asked.length}`, connectionId });
    },
  };
  const calls = new ZoomMeetings(
    tokens,
    () => NOW,
    (url, init) => {
      seen.push({ url: url as string, init: init! });
      const next = answers.shift();
      if (!next) throw new Error('unexpected request');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  );
  return { calls, seen, asked };
}
const sent = (s: { init: RequestInit }) => JSON.parse(s.init.body as string) as object;
const reasonOf = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(MeetingProviderError);
  return (error as MeetingProviderError).reason;
};

describe('ZoomMeetings (ADR 0011 §5)', () => {
  it('creates a registration meeting that sends no mail', async () => {
    const { calls, seen } = zoom([
      json({ id: 98765432101, start_url: 'https://zoom.us/s/x' }, 201),
    ]);
    expect(await calls.createMeeting({ ...target, topic: 'Maths', schedule })).toEqual({
      meetingId: '98765432101',
    });
    expect(seen[0]!.url).toBe('https://api.zoom.us/v2/users/me/meetings');
    expect(seen[0]!.init.redirect).toBe('error');
    expect(sent(seen[0]!)).toMatchObject({
      type: 2,
      topic: 'Maths',
      start_time: '2026-10-15T04:30:00Z',
      duration: 90,
      timezone: 'Asia/Colombo',
      settings: {
        approval_type: 1,
        registrants_confirmation_email: false,
        registrants_email_notification: false,
        join_before_host: false,
        waiting_room: false,
        allow_multiple_devices: false,
        meeting_authentication: false,
      },
    });
  });

  it('registers with the alias and returns only the id and link', async () => {
    const { calls, seen } = zoom([
      json({ registrant_id: 'r1', join_url: 'https://zoom.us/w/1?tk=a', id: 1 }, 201),
    ]);
    expect(
      await calls.addRegistrant({
        ...meeting,
        firstName: 'Nimali',
        lastName: '· BR-1',
        email: 'r-a@nomail.remix.lk',
      }),
    ).toEqual({ registrantId: 'r1', joinUrl: 'https://zoom.us/w/1?tk=a' });
    expect(sent(seen[0]!)).toEqual({
      email: 'r-a@nomail.remix.lk',
      first_name: 'Nimali',
      last_name: '· BR-1',
      auto_approve: true,
    });
  });

  it('treats a registration without a link, or with a strange one, as refused', async () => {
    for (const body of [{ registrant_id: 'r1' }, { registrant_id: 'r1', join_url: 'javascript:1' }])
      expect(
        await reasonOf(
          zoom([json(body, 201)]).calls.addRegistrant({
            ...meeting,
            firstName: 'a',
            lastName: 'b',
            email: 'c@d.lk',
          }),
        ),
      ).toBe('refused');
  });

  it('renews the token once on 401, then asks the owner to reconnect', async () => {
    const ok = zoom([json({}, 401), noContent()]);
    await ok.calls.updateMeeting({ ...meeting, topic: 'x', schedule });
    expect(ok.asked).toEqual([undefined, NOW]);
    expect((ok.seen[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer AT-2');
    const dead = zoom([json({}, 401), json({}, 401)]);
    expect(await reasonOf(dead.calls.deleteMeeting(meeting))).toBe('reconnect');
  });

  it('never touches a meeting with the token of another connection', async () => {
    const { calls, seen } = zoom([], 'c2');
    expect(await reasonOf(calls.deleteMeeting(meeting))).toBe('reconnect');
    expect(seen).toEqual([]);
  });

  it('accepts that something is already gone', async () => {
    const { calls } = zoom([json({}, 404), json({}, 404), json({}, 404)]);
    await calls.deleteMeeting(meeting);
    await calls.removeRegistrant({ ...meeting, registrantId: 'r/1' });
    expect(await calls.getMeeting(meeting)).toBeNull();
  });

  it('reads the state and a fresh host link', async () => {
    const { calls } = zoom([json({ status: 'started', start_url: 'https://zoom.us/s/1?zak=z' })]);
    expect(await calls.getMeeting(meeting)).toEqual({
      status: 'started',
      hostUrl: 'https://zoom.us/s/1?zak=z',
    });
  });

  it.each([
    [429, 'rate_limited'],
    [500, 'unavailable'],
    [400, 'refused'],
    [404, 'not_found'],
  ] as const)('reads status %i as %s and keeps nothing of the answer', async (status, reason) => {
    const { calls } = zoom([json({ message: 'SECRET-DETAIL zak=abc' }, status)]);
    const error = (await calls
      .createMeeting({ ...target, topic: 'Maths', schedule })
      .catch((e: unknown) => e)) as MeetingProviderError;
    expect(error.reason).toBe(reason);
    expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toContain('SECRET');
    expect(error.cause).toBeUndefined();
  });

  it('is unavailable when the network fails, without the underlying error', async () => {
    const { calls } = zoom([new Error('connect https://api.zoom.us?token=SECRET')]);
    expect(await reasonOf(calls.deleteMeeting(meeting))).toBe('unavailable');
  });

  it('fails every call without a Zoom app in production', async () => {
    expect(await reasonOf(unconfiguredMeetingCalls.deleteMeeting(meeting))).toBe('unavailable');
  });
});
