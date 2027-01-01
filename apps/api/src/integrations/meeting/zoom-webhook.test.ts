import { describe, expect, it } from 'vitest';
import { MockMeetingProvider, MOCK_MEETING_WEBHOOK_SECRET } from './meeting.mock';
import { readZoomWebhook, zoomWebhookSignature } from './zoom-webhook';

/**
 * Event bodies have the shape of Zoom's documentation with invented values. They are not recorded
 * from a real account (ADR 0011 §13).
 */
const SECRET = 'example-secret-token-0001';
const NOW = 1_790_000_000;
const HOST = 'kFFvsJc-Q1OSxaJQLvaa_A';
const UUID = '4444AAAiAAAAAiAiAiiAii/==';

const meeting = { id: '85512345678', uuid: UUID, host_id: HOST, topic: 'Physics', type: 2 };
const participant = {
  user_id: '16778240',
  user_name: 'Nimali Perera · BR-1042',
  registrant_id: 'abcdefghij0-klmnopq23456',
  participant_uuid: '55555AAAiAAAAAiAiAiiAii',
  email: 'r-abc@example.invalid',
};
const event = (name: string, payload: unknown) =>
  JSON.stringify({ event: name, event_ts: NOW * 1000, payload });
const joined = (over: object = {}, object: object = {}) =>
  event('meeting.participant_joined', {
    account_id: 'acc',
    object: {
      ...meeting,
      ...object,
      participant: { ...participant, join_time: '2026-09-21T13:31:00Z', ...over },
    },
  });

function send(
  body: string,
  opts: { at?: number; secret?: string; signature?: string; now?: number } = {},
) {
  const timestamp = String(opts.at ?? NOW);
  const raw = Buffer.from(body);
  return readZoomWebhook(
    raw,
    {
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature':
        opts.signature ?? zoomWebhookSignature(raw, timestamp, opts.secret ?? SECRET),
    },
    SECRET,
    (opts.now ?? NOW) * 1000,
  );
}

describe('signature', () => {
  it('matches values computed outside this code base', () => {
    expect(zoomWebhookSignature(Buffer.from('{"event":"x"}'), '1790000000', SECRET)).toBe(
      'v0=7cc6045c4b57261e351b36f98281acc3ee2766691ebf0e24cb4bc3b477168597',
    );
  });

  it('refuses another secret, a changed body, a changed time and a malformed header', () => {
    const body = joined();
    const good = zoomWebhookSignature(Buffer.from(body), String(NOW), SECRET);
    expect(send(body, { signature: good }).kind).toBe('event');
    expect(send(body, { secret: 'other' })).toEqual({ kind: 'invalid' });
    expect(send(`${body} `, { signature: good })).toEqual({ kind: 'invalid' });
    expect(send(body, { signature: good, at: NOW + 1 })).toEqual({ kind: 'invalid' });
    for (const signature of [
      '',
      'v0=',
      good.slice(3),
      good.toUpperCase(),
      `${good}0`,
      `v1${good.slice(2)}`,
    ])
      expect(send(body, { signature }), signature).toEqual({ kind: 'invalid' });
  });

  it('refuses missing, repeated and odd headers', () => {
    const raw = Buffer.from(joined());
    const signature = zoomWebhookSignature(raw, String(NOW), SECRET);
    for (const headers of [
      {},
      { 'x-zm-signature': signature },
      { 'x-zm-request-timestamp': String(NOW) },
      { 'x-zm-signature': [signature, signature], 'x-zm-request-timestamp': String(NOW) },
      {
        'x-zm-signature': zoomWebhookSignature(raw, '1e99', SECRET),
        'x-zm-request-timestamp': '1e99',
      },
    ])
      expect(readZoomWebhook(raw, headers as Record<string, string>, SECRET, NOW * 1000)).toEqual({
        kind: 'invalid',
      });
  });
});

describe('time window', () => {
  it('is five minutes in both directions', () => {
    for (const shift of [-300, 300]) expect(send(joined(), { at: NOW + shift }).kind).toBe('event');
    for (const shift of [-301, 301])
      expect(send(joined(), { at: NOW + shift })).toEqual({ kind: 'invalid' });
  });

  it('is a day for a deauthorization only', () => {
    const body = event('app_deauthorized', {
      account_id: 'acc',
      user_id: HOST,
      signature: 'x',
      deauthorization_time: '2026-09-21T13:00:00.632Z',
      client_id: 'client',
    });
    expect(send(body, { at: NOW - 86_400 })).toEqual({
      kind: 'event',
      event: {
        type: 'deauthorized',
        userId: HOST,
        accountId: 'acc',
        at: new Date('2026-09-21T13:00:00.632Z'),
      },
    });
    expect(send(body, { at: NOW - 86_401 })).toEqual({ kind: 'invalid' });
    expect(send(body, { at: NOW + 301 })).toEqual({ kind: 'invalid' });
  });
});

describe('address validation', () => {
  const body = event('endpoint.url_validation', { plainToken: 'qgg8vlvZRS6UYooatFL8Aw' });

  it('answers with the hash of the token', () => {
    expect(send(body)).toEqual({
      kind: 'challenge',
      response: {
        plainToken: 'qgg8vlvZRS6UYooatFL8Aw',
        encryptedToken: 'e22b9dd247f2c1dc7b7f3089cbcf26035100bdbec78c9ea51580a4a56b9cb6e8',
      },
    });
  });

  it('does not hash anything for an unsigned request', () => {
    expect(send(body, { secret: 'other' })).toEqual({ kind: 'invalid' });
    expect(send(event('endpoint.url_validation', {}))).toEqual({ kind: 'ignored' });
  });
});

describe('events', () => {
  const place = { hostId: HOST, meetingId: '85512345678', instanceId: UUID };

  it('reads who joined and left, without the name', () => {
    const visit = {
      visitId: '16778240',
      registrantId: 'abcdefghij0-klmnopq23456',
      email: 'r-abc@example.invalid',
    };
    expect(send(joined())).toEqual({
      kind: 'event',
      event: { type: 'joined', ...place, ...visit, at: new Date('2026-09-21T13:31:00Z') },
    });
    const left = event('meeting.participant_left', {
      object: {
        ...meeting,
        participant: { ...participant, leave_time: '2026-09-21T14:00:00Z', leave_reason: 'x' },
      },
    });
    expect(send(left)).toEqual({
      kind: 'event',
      event: { type: 'left', ...place, ...visit, at: new Date('2026-09-21T14:00:00Z') },
    });
  });

  it('says null when Zoom does not know the registration or the address', () => {
    for (const nothing of ['', null, undefined])
      expect(send(joined({ registrant_id: nothing, email: nothing }))).toMatchObject({
        event: { registrantId: null, email: null },
      });
  });

  it('reads start and end, with the meeting id as text or number', () => {
    expect(
      send(
        event('meeting.started', {
          object: { ...meeting, id: 85_512_345_678, start_time: '2026-09-21T13:30:00Z' },
        }),
      ),
    ).toEqual({
      kind: 'event',
      event: { type: 'started', ...place, at: new Date('2026-09-21T13:30:00Z') },
    });
    expect(
      send(event('meeting.ended', { object: { ...meeting, end_time: '2026-09-21T15:00:00Z' } })),
    ).toEqual({
      kind: 'event',
      event: { type: 'ended', ...place, at: new Date('2026-09-21T15:00:00Z') },
    });
  });

  it('ignores genuine requests it cannot use, without throwing', () => {
    for (const body of [
      'not json',
      'null',
      '[]',
      '{}',
      event('meeting.created', { object: meeting }),
      event('meeting.started', null),
      joined({ join_time: 'yesterday' }),
      joined({ user_id: '' }),
      joined({}, { id: '../../users/me' }),
      joined({}, { host_id: undefined }),
    ])
      expect(send(body), body).toEqual({ kind: 'ignored' });
  });
});

describe('MockMeetingProvider.readWebhook', () => {
  it('uses the same check with the mock secret', () => {
    const raw = Buffer.from(joined());
    const headers = (secret: string) => ({
      'x-zm-request-timestamp': String(NOW),
      'x-zm-signature': zoomWebhookSignature(raw, String(NOW), secret),
    });
    const zoom = new MockMeetingProvider(() => NOW * 1000);
    const read = (secret: string) => zoom.readWebhook({ rawBody: raw, headers: headers(secret) });
    expect(read(MOCK_MEETING_WEBHOOK_SECRET).kind).toBe('event');
    expect(read(SECRET).kind).toBe('invalid');
  });
});
