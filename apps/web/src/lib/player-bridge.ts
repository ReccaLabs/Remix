/**
 * LES-06/09 — listens to the video player inside its iframe. Bunny's player speaks the open
 * player.js protocol: JSON strings over `postMessage`. Bunny's own helper script is not used: it
 * would be a third-party script with access to the student's page, for these few lines.
 *
 * Messages are accepted only from this iframe and only from its own origin. They are hints about
 * playback, so every field is checked before use.
 */
const CONTEXT = 'player.js';
const EVENTS = ['ready', 'play', 'pause', 'timeupdate', 'ended', 'error'] as const;
type PlayerEventName = (typeof EVENTS)[number];

export type PlayerEvent =
  | { name: Exclude<PlayerEventName, 'timeupdate'> }
  | { name: 'timeupdate'; seconds: number };

/** The event in one message, or null when it is not one we know. */
export function readPlayerMessage(data: unknown): PlayerEvent | null {
  let message: unknown = data;
  if (typeof data === 'string') {
    try {
      message = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (typeof message !== 'object' || message === null) return null;
  const { context, event, value } = message as Record<string, unknown>;
  const name = EVENTS.find((known) => known === event);
  if (context !== CONTEXT || !name) return null;
  if (name !== 'timeupdate') return { name };
  const seconds = (value as { seconds?: unknown } | null | undefined)?.seconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? { name, seconds }
    : null;
}

/** Calls `onEvent` for every player event until the returned function is called. */
export function listenToPlayer(
  frame: HTMLIFrameElement,
  onEvent: (event: PlayerEvent) => void,
): () => void {
  const { origin } = new URL(frame.src);
  let subscribed = false;
  const subscribe = () => {
    for (const value of EVENTS)
      frame.contentWindow?.postMessage(
        JSON.stringify({ context: CONTEXT, version: '0.0.11', method: 'addEventListener', value, listener: value }),
        origin,
      );
  };
  const receive = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const found = readPlayerMessage(event.data);
    if (!found) return;
    // The player answers a subscription to `ready` with `ready` again: subscribe once.
    if (found.name === 'ready') {
      if (subscribed) return;
      subscribed = true;
      subscribe();
    }
    onEvent(found);
  };
  // `ready` can come before this listener or after it, so ask again once the frame has loaded.
  const loaded = () => {
    if (!subscribed) subscribe();
  };
  window.addEventListener('message', receive);
  frame.addEventListener('load', loaded);
  return () => {
    window.removeEventListener('message', receive);
    frame.removeEventListener('load', loaded);
  };
}
