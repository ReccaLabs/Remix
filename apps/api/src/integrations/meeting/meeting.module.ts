import { type DynamicModule, Global, Module } from '@nestjs/common';
import { CLOCK, type Clock, systemClock } from '../../common/time/clock';
import type { AppConfig } from '../../config/config';
import { MockMeetingProvider } from './meeting.mock';
import {
  MEETING_AUTH_PROVIDER,
  MEETING_PROVIDER,
  MeetingProviderError,
  type MeetingAuthProvider,
  type MeetingProvider,
  type MeetingWebhook,
} from './meeting.provider';
import { ZoomProvider } from './zoom.provider';

/** Webhooks of the configured app, or nothing at all. */
export type MeetingWebhookReader = Pick<MeetingProvider, 'readWebhook'>;

/** Production stand-in when no Zoom app is configured: every call fails, nothing is faked. */
export class UnconfiguredMeetingProvider implements MeetingAuthProvider, MeetingWebhookReader {
  authorizeUrl(): never {
    throw new MeetingProviderError('authorizeUrl', 'refused');
  }
  exchangeCode(): Promise<never> {
    return this.unavailable('exchangeCode');
  }
  refresh(): Promise<never> {
    return this.unavailable('refresh');
  }
  revoke(): Promise<never> {
    return this.unavailable('revoke');
  }
  getAccount(): Promise<never> {
    return this.unavailable('getAccount');
  }
  readWebhook(): MeetingWebhook {
    return { kind: 'invalid' };
  }
  private unavailable(operation: string): Promise<never> {
    return Promise.reject(new MeetingProviderError(operation, 'unavailable'));
  }
}

/**
 * Zoom whenever it is configured; otherwise the mock outside production. The real app's meeting
 * calls are `ZoomMeetings`, bound beside the token service (`modules/zoom/meeting-calls.ts`).
 */
export function meetingBinding(
  config: AppConfig,
  clock: Clock,
): MeetingAuthProvider & MeetingWebhookReader {
  const now = () => clock.now().getTime();
  if (config.zoom) return new ZoomProvider(config.zoom, config.zoomRedirectUrl, now);
  if (config.nodeEnv === 'production') return new UnconfiguredMeetingProvider();
  return new MockMeetingProvider(now);
}

/** Whether there is a Zoom app to connect to; without the sealing key tokens cannot be kept. */
export const zoomAvailable = (config: AppConfig): boolean =>
  Boolean(config.integrationsKey) && (Boolean(config.zoom) || config.nodeEnv !== 'production');

@Global()
@Module({})
export class MeetingModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: MeetingModule,
      providers: [
        {
          provide: MEETING_PROVIDER,
          // The API has a global clock (tests move it); the worker has none to give.
          useFactory: (clock?: Clock) => meetingBinding(config, clock ?? systemClock),
          inject: [{ token: CLOCK, optional: true }],
        },
        { provide: MEETING_AUTH_PROVIDER, useExisting: MEETING_PROVIDER },
      ],
      exports: [MEETING_PROVIDER, MEETING_AUTH_PROVIDER],
    };
  }
}
