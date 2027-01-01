import { z } from 'zod';
import { isoDateTime } from './common';

/**
 * Phase 5 — the institute's Zoom connection (LIV-01, LIV-09, SET-04). Rules: ADR 0011 §1–2. No
 * response ever holds a token, a code or the webhook secret.
 */

/** `needs_reconnect`: Zoom no longer accepts our token, the owner has to connect again. */
export const ZOOM_CONNECTION_STATES = ['not_connected', 'connected', 'needs_reconnect'] as const;
export type ZoomConnectionState = (typeof ZOOM_CONNECTION_STATES)[number];

const account = {
  email: z.string(),
  /** People in one meeting, as Zoom reports it. Null = Zoom did not say. */
  capacity: z.number().int().positive().nullable(),
  connectedAt: isoDateTime,
  /** Classes that lose their Zoom meeting on disconnect. */
  upcomingClasses: z.number().int().nonnegative(),
};

export const zoomConnectionSchema = z.discriminatedUnion('state', [
  /** `available` false: this server has no Zoom app configured, so there is nothing to connect. */
  z.object({ state: z.literal('not_connected'), available: z.boolean() }),
  z.object({ state: z.literal('connected'), ...account }),
  z.object({ state: z.literal('needs_reconnect'), ...account }),
]);
export type ZoomConnection = z.infer<typeof zoomConnectionSchema>;

/** Where to send the owner's browser. Holds the one-time state: never log or cache it. */
export const startZoomConnectResponseSchema = z.object({
  authorizeUrl: z.url({ protocol: /^https$/ }),
});
export type StartZoomConnectResponse = z.infer<typeof startZoomConnectResponseSchema>;

/** 256 random bits, base64url without padding. */
export const ZOOM_STATE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The admin page reads both from the URL fragment after Zoom and posts them. The tenant is not a
 * field: it comes from the address and must match the state.
 */
export const completeZoomConnectSchema = z.strictObject({
  state: z.string().regex(ZOOM_STATE),
  code: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[\x21-\x7e]+$/),
});
export type CompleteZoomConnectRequest = z.input<typeof completeZoomConnectSchema>;

/** The number the owner was warned about; 409 when it has changed since. */
export const disconnectZoomSchema = z.strictObject({
  upcomingClasses: z.number().int().min(0).max(100_000),
});
export type DisconnectZoomRequest = z.input<typeof disconnectZoomSchema>;
