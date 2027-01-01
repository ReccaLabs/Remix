import { describe, expect, it } from 'vitest';
import { MockMeetingProvider } from './meeting.mock';
import { MeetingProviderError, type MeetingVisit } from './meeting.provider';

const T1 = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const T2 = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
const NOW = Date.UTC(2026, 9, 3, 13, 30);
const connection = { provider: 'zoom' as const, connectionId: 'z1' };
const schedule = {
  startAt: new Date(NOW),
  durationMinutes: 90,
  timezone: 'Asia/Colombo' as const,
};
const student = {
  firstName: 'Nimali Perera',
  lastName: '· BR-1042',
  email: 'r-abc@example.invalid',
};
const reason = (r: string): unknown => expect.objectContaining({ name: 'MeetingProviderError', reason: r });

async function scheduled() {
  const zoom = new MockMeetingProvider(() => NOW);
  const { meetingId } = await zoom.createMeeting({
    tenantId: T1,
    connection,
    topic: 'Physics',
    schedule,
  });
  return { zoom, ref: { tenantId: T1, connection, meetingId } };
}

describe('MockMeetingProvider: meetings', () => {
  it('makes a second meeting when asked twice, as Zoom does', async () => {
    const { zoom, ref } = await scheduled();
    const again = await zoom.createMeeting({
      tenantId: T1,
      connection,
      topic: 'Physics',
      schedule,
    });
    expect(again.meetingId).not.toBe(ref.meetingId);
    expect(Object.keys(again)).toEqual(['meetingId']);
  });

  it('changes a meeting and keeps its registrations', async () => {
    const { zoom, ref } = await scheduled();
    const { registrantId } = await zoom.addRegistrant({ ...ref, ...student });
    await zoom.updateMeeting({
      ...ref,
      topic: 'Waves',
      schedule: { ...schedule, durationMinutes: 60 },
    });
    const meeting = zoom.meetings.get(ref.meetingId);
    expect(meeting).toMatchObject({ topic: 'Waves', schedule: { durationMinutes: 60 } });
    expect([...meeting!.registrants.keys()]).toEqual([registrantId]);
  });

  it('gives a new host link every time, and null once the meeting is gone', async () => {
    const { zoom, ref } = await scheduled();
    const first = await zoom.getMeeting(ref);
    zoom.setStatus(ref.meetingId, 'started');
    const second = await zoom.getMeeting(ref);
    expect([first?.status, second?.status]).toEqual(['waiting', 'started']);
    expect(first?.hostUrl).not.toBe(second?.hostUrl);
    await zoom.deleteMeeting(ref);
    await zoom.deleteMeeting(ref);
    expect(await zoom.getMeeting(ref)).toBeNull();
  });

  it('validates schedules', async () => {
    const { zoom, ref } = await scheduled();
    for (const bad of [
      { durationMinutes: 0 },
      { durationMinutes: 1.5 },
      { startAt: new Date('x') },
    ]) {
      const input = { ...ref, topic: 'x', schedule: { ...schedule, ...bad } };
      await expect(zoom.createMeeting(input)).rejects.toThrow(RangeError);
      await expect(zoom.updateMeeting(input)).rejects.toThrow(RangeError);
    }
  });

  it('shows another tenant, and another connection of the same tenant, nothing', async () => {
    const { zoom, ref } = await scheduled();
    const { registrantId } = await zoom.addRegistrant({ ...ref, ...student });
    for (const other of [
      { ...ref, tenantId: T2 },
      { ...ref, connection: { ...connection, connectionId: 'z2' } },
    ]) {
      expect(await zoom.getMeeting(other)).toBeNull();
      await expect(zoom.addRegistrant({ ...other, ...student })).rejects.toEqual(
        reason('not_found'),
      );
      await expect(zoom.updateMeeting({ ...other, topic: 'x', schedule })).rejects.toEqual(
        reason('not_found'),
      );
      await expect(zoom.listVisits({ ...other, instanceId: null })).rejects.toEqual(
        reason('not_found'),
      );
      await zoom.removeRegistrant({ ...other, registrantId });
      await zoom.deleteMeeting(other);
    }
    expect(zoom.meetings.get(ref.meetingId)?.registrants.size).toBe(1);
  });
});

describe('MockMeetingProvider: registrants and visits', () => {
  it('gives every registration its own link and removes one without the others', async () => {
    const { zoom, ref } = await scheduled();
    const a = await zoom.addRegistrant({ ...ref, ...student });
    const b = await zoom.addRegistrant({ ...ref, ...student, email: 'r-def@example.invalid' });
    expect(a.joinUrl).not.toBe(b.joinUrl);
    await zoom.removeRegistrant({ ...ref, registrantId: a.registrantId });
    await zoom.removeRegistrant({ ...ref, registrantId: a.registrantId });
    expect([...zoom.meetings.get(ref.meetingId)!.registrants.keys()]).toEqual([b.registrantId]);
  });

  it('says "not ready" instead of an empty list until the list is there', async () => {
    const { zoom, ref } = await scheduled();
    expect(await zoom.listVisits({ ...ref, instanceId: 'u1' })).toEqual({ ready: false });
    const visit: MeetingVisit = {
      registrantId: 'r1',
      email: null,
      joinedAt: new Date(NOW),
      leftAt: new Date(NOW + 60_000),
    };
    zoom.setVisits(ref.meetingId, [visit], 'u1');
    expect(await zoom.listVisits({ ...ref, instanceId: 'u1' })).toEqual({
      ready: true,
      visits: [visit],
    });
    expect(await zoom.listVisits({ ...ref, instanceId: 'u2' })).toEqual({ ready: false });
  });
});

describe('MockMeetingProvider: connection', () => {
  it('sends the state along, encoded', () => {
    expect(new MockMeetingProvider().authorizeUrl({ state: 'a&b=c' })).toMatch(
      /\?state=a%26b%3Dc$/,
    );
  });

  it('accepts a refresh token once, like Zoom', async () => {
    const zoom = new MockMeetingProvider(() => NOW);
    const first = await zoom.exchangeCode({ code: 'c' });
    expect(first.expiresAt).toEqual(new Date(NOW + 3_600_000));
    const second = await zoom.refresh(first);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    await expect(zoom.refresh(first)).rejects.toEqual(reason('reconnect'));
    await expect(zoom.getAccount(first)).rejects.toEqual(reason('reconnect'));
    expect(await zoom.getAccount(second)).toEqual(zoom.account);
  });

  it('kills both tokens when the connection is revoked, and can be told twice', async () => {
    const zoom = new MockMeetingProvider(() => NOW);
    const tokens = await zoom.exchangeCode({ code: 'c' });
    await zoom.revoke(tokens);
    await zoom.revoke(tokens);
    await expect(zoom.refresh(tokens)).rejects.toEqual(reason('reconnect'));
  });

  it('can be told to fail, and the message holds no secret', async () => {
    const zoom = new MockMeetingProvider();
    zoom.failNext(new MeetingProviderError('exchangeCode', 'unavailable'));
    const error: unknown = await zoom
      .exchangeCode({ code: 'secret-code' })
      .catch((e: unknown) => e);
    expect(error).toEqual(reason('unavailable'));
    expect((error as Error).message).toBe('Meeting provider: exchangeCode failed (unavailable)');
  });
});
