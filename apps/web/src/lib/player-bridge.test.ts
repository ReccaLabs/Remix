// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenToPlayer, readPlayerMessage, type PlayerEvent } from './player-bridge';

const ORIGIN = 'https://player.test';
const message = (event: string, value?: unknown) =>
  JSON.stringify({ context: 'player.js', version: '0.0.11', event, value });

describe('readPlayerMessage', () => {
  it('reads the events we use, as text or as an object', () => {
    expect(readPlayerMessage(message('play'))).toEqual({ name: 'play' });
    expect(readPlayerMessage({ context: 'player.js', event: 'ended' })).toEqual({ name: 'ended' });
    expect(readPlayerMessage(message('timeupdate', { seconds: 12.5, duration: 60 }))).toEqual({
      name: 'timeupdate',
      seconds: 12.5,
    });
  });
  it('drops everything else', () => {
    for (const data of [
      'not json', '', null, undefined, 5, '5', '[]',
      message('seeked'), message('toString'),
      JSON.stringify({ context: 'other', event: 'play' }),
      message('timeupdate'), message('timeupdate', { seconds: '12' }),
      message('timeupdate', { seconds: -1 }), { context: 'player.js', event: 'timeupdate', value: { seconds: NaN } },
    ])
      expect(readPlayerMessage(data)).toBeNull();
  });
});

describe('listenToPlayer', () => {
  let frame: HTMLIFrameElement;
  let events: PlayerEvent[];
  let stop: () => void;
  let sent: ReturnType<typeof vi.fn>;
  const from = (data: unknown, over: Partial<MessageEventInit> = {}) =>
    window.dispatchEvent(new MessageEvent('message', { data, origin: ORIGIN, source: frame.contentWindow, ...over }));

  beforeEach(() => {
    frame = document.createElement('iframe');
    document.body.append(frame);
    Object.defineProperty(frame, 'src', { value: `${ORIGIN}/embed/1?token=x` });
    sent = vi.fn();
    frame.contentWindow!.postMessage = sent as unknown as Window['postMessage'];
    events = [];
    stop = listenToPlayer(frame, (event) => events.push(event));
  });
  afterEach(() => {
    stop();
    document.body.replaceChildren();
  });

  it('hears its own player', () => {
    from(message('play'));
    expect(events).toEqual([{ name: 'play' }]);
  });
  it('ignores the right window on another origin', () => {
    for (const origin of ['https://evil.test', 'http://player.test', 'https://player.test.evil.test', 'null'])
      from(message('ended'), { origin });
    expect(events).toEqual([]);
  });
  it('ignores the right origin from another window', () => {
    const other = document.createElement('iframe');
    document.body.append(other);
    from(message('ended'), { source: other.contentWindow });
    from(message('ended'), { source: window });
    from(message('ended'), { source: null });
    expect(events).toEqual([]);
  });
  it('asks for the events once, and only that origin can read the request', () => {
    from(message('ready'));
    from(message('ready'));
    expect(events).toEqual([{ name: 'ready' }]);
    expect(sent).toHaveBeenCalledTimes(6);
    for (const [text, target] of sent.mock.calls) {
      expect(target).toBe(ORIGIN);
      expect(JSON.parse(String(text))).toMatchObject({ context: 'player.js', method: 'addEventListener' });
    }
  });
  it('asks after the frame loads when "ready" was missed', () => {
    frame.dispatchEvent(new Event('load'));
    expect(sent).toHaveBeenCalledTimes(6);
  });
  it('is silent after it was stopped', () => {
    stop();
    from(message('play'));
    expect(events).toEqual([]);
  });
});
