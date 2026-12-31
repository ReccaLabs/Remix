import { Body, Controller, Header } from '@nestjs/common';
import { API, type IdParams } from '@remix/types/api';
import {
  CurrentSession,
  CurrentTenant,
  RequirePermission,
  SessionKinds,
} from '../../common/auth/auth.decorators';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { RateLimit } from '../../common/rate-limit/rate-limit.guard';
import type { ResolvedTenant } from '../../common/tenant/tenant-resolver';
import { Endpoint, type EndpointBody, type EndpointResult } from '../../common/validation/endpoint';
import { EndpointParams } from '../../common/validation/request-input';
import { ProgressService } from './progress.service';
import { VideoUsageService } from './video-usage';

/** LES-09 — the student's own progress; the student id is the session's, never a parameter. */
@Controller()
export class MyProgressController {
  constructor(private readonly progress: ProgressService) {}

  @SessionKinds('student')
  // The player reports every 15 seconds: 240 an hour, plus pauses. Losing one is harmless.
  @RateLimit({ name: 'lesson-progress', limit: 900, windowSec: 60 * 60, by: 'user', onOutage: 'allow' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.saveLessonProgress)
  save(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.saveLessonProgress>,
  ): Promise<EndpointResult<typeof API.saveLessonProgress>> {
    return this.progress.save(tenant.id, session.userId, params.id, body);
  }

  @SessionKinds('student')
  @Header('cache-control', 'no-store')
  @Endpoint(API.continueWatching)
  continueWatching(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
  ): Promise<EndpointResult<typeof API.continueWatching>> {
    return this.progress.continueWatching(tenant.id, session.userId);
  }
}

/** LES-11 — the figure covers every class, so teachers do not get it. */
@Controller()
export class VideoUsageController {
  constructor(private readonly usage: VideoUsageService) {}

  @RequirePermission('usage.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.videoUsage)
  month(@CurrentTenant() tenant: ResolvedTenant): Promise<EndpointResult<typeof API.videoUsage>> {
    return this.usage.month(tenant.id);
  }
}
