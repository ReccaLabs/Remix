import type { Provider } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/time/clock';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { MockMeetingProvider } from '../../integrations/meeting/meeting.mock';
import { MEETING_PROVIDER } from '../../integrations/meeting/meeting.provider';
import {
  MEETING_CALLS,
  unconfiguredMeetingCalls,
  ZoomMeetings,
  type MeetingCalls,
} from '../../integrations/meeting/zoom-meetings';
import { ZoomTokenService } from './zoom-tokens.service';

/**
 * Zoom's meeting calls, with tokens from {@link ZoomTokenService} only; the mock when no Zoom app
 * is configured outside production. Not part of `MeetingModule`, because the token service is not.
 */
export const meetingCallsProvider: Provider = {
  provide: MEETING_CALLS,
  useFactory: (
    config: AppConfig,
    tokens: ZoomTokenService,
    provider: unknown,
    clock: Clock,
  ): MeetingCalls => {
    if (config.zoom) return new ZoomMeetings(tokens, () => clock.now());
    return provider instanceof MockMeetingProvider ? provider : unconfiguredMeetingCalls;
  },
  inject: [APP_CONFIG, ZoomTokenService, MEETING_PROVIDER, CLOCK],
};
