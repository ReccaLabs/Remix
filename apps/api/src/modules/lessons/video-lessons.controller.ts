import { createHash } from 'node:crypto';
import { Body, Controller, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { API, type IdParams } from '@remix/types/api';
import type { Request } from 'express';
import {
  CurrentSession,
  CurrentTenant,
  Public,
  RequirePermission,
} from '../../common/auth/auth.decorators';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import { RateLimit } from '../../common/rate-limit/rate-limit.guard';
import { SkipCsrf } from '../../common/security/csrf.guard';
import { HostScope } from '../../common/tenant/tenant.guard';
import type { ResolvedTenant } from '../../common/tenant/tenant-resolver';
import { Endpoint, type EndpointBody, type EndpointResult } from '../../common/validation/endpoint';
import { EndpointParams } from '../../common/validation/request-input';
import { VIDEO_PROVIDER, type VideoProvider } from '../../integrations/video/video.provider';
import { VideoLessonsService } from './video-lessons.service';

const HOUR = 60 * 60;

/** LES-02 upload and the staff preview; same people and scope as the other lesson routes. */
@Controller()
export class VideoLessonsController {
  constructor(private readonly videos: VideoLessonsService) {}

  @RequirePermission('lessons.write')
  @RateLimit({ name: 'video-create', limit: 60, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.createVideoLesson, { status: 201 })
  create(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.createVideoLesson>,
  ): Promise<EndpointResult<typeof API.createVideoLesson>> {
    return this.videos.create(tenant.id, session, body);
  }

  @RequirePermission('lessons.write')
  @RateLimit({ name: 'video-renew', limit: 120, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.renewVideoUpload)
  renewUpload(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.renewVideoUpload>> {
    return this.videos.renewUpload(tenant.id, session, params.id);
  }

  @RequirePermission('lessons.write')
  @RateLimit({ name: 'video-refresh', limit: 60, windowSec: 10 * 60, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.refreshVideo)
  refresh(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.refreshVideo>> {
    return this.videos.refresh(tenant.id, session, params.id);
  }

  @RequirePermission('lessons.read')
  @RateLimit({ name: 'lesson-preview', limit: 120, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.previewLesson)
  preview(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.previewLesson>> {
    return this.videos.preview(tenant.id, session, params.id);
  }
}

/**
 * Bunny Stream webhook (ADR 0010 §3): one address for the whole platform library, so it answers on
 * any host and has no tenant, session or CSRF check. The signature over the raw body (kept
 * unparsed for this path only, see bootstrap) authenticates it.
 */
@Controller()
@HostScope('any')
export class BunnyWebhookController {
  constructor(
    @Inject(VIDEO_PROVIDER) private readonly provider: VideoProvider,
    private readonly videos: VideoLessonsService,
  ) {}

  @Public()
  @SkipCsrf()
  // Signed and idempotent; the sweep would find a lost one, but ten minutes later.
  @RateLimit({ name: 'bunny-webhook', limit: 600, windowSec: 60, by: 'ip', onOutage: 'allow' })
  @Post('webhooks/bunny')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  @Header('content-type', 'text/plain; charset=utf-8')
  async notify(@Req() req: Request): Promise<string> {
    const rawBody: unknown = req.body;
    const webhook = Buffer.isBuffer(rawBody)
      ? this.provider.readWebhook({ rawBody, headers: req.headers })
      : { valid: false as const };
    if (!webhook.valid) throw new AppException('UNAUTHENTICATED', 401, 'Webhook rejected');
    // A repeated delivery has the same body, so its hash names the event.
    await this.videos.webhook(createHash('sha256').update(rawBody as Buffer).digest('hex'), webhook);
    return 'OK';
  }
}
