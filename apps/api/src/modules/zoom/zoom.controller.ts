import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { API, completeZoomConnectSchema, ZOOM_STATE } from '@remix/types/api';
import type { Request, Response } from 'express';
import {
  CurrentSession,
  CurrentTenant,
  Public,
  RequirePermission,
} from '../../common/auth/auth.decorators';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { requireContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app-exception';
import { RateLimit } from '../../common/rate-limit/rate-limit.guard';
import { SkipCsrf } from '../../common/security/csrf.guard';
import { HostScope } from '../../common/tenant/tenant.guard';
import type { ResolvedTenant } from '../../common/tenant/tenant-resolver';
import { Endpoint, type EndpointBody, type EndpointResult } from '../../common/validation/endpoint';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import {
  MEETING_PROVIDER,
  type MeetingProvider,
} from '../../integrations/meeting/meeting.provider';
import { ZoomConnectionService } from './zoom-connection.service';

const HOUR = 60 * 60;

/** Web pages (apps/web): the Zoom card, and the page for a browser we know nothing about. */
const SETTINGS_PAGE = '/admin/settings/integrations';
const UNKNOWN_PAGE = '/zoom';

/** SET-04, LIV-01, LIV-09 — the owner's Zoom card. */
@Controller()
@RequirePermission('settings.manage')
export class ZoomController {
  constructor(private readonly connections: ZoomConnectionService) {}

  @Header('cache-control', 'no-store')
  @Endpoint(API.getZoomConnection)
  get(
    @CurrentTenant() tenant: ResolvedTenant,
  ): Promise<EndpointResult<typeof API.getZoomConnection>> {
    return this.connections.get(tenant.id);
  }

  @RateLimit({ name: 'zoom-connect', limit: 20, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.startZoomConnect)
  start(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentSession() session: AuthSession,
  ): Promise<EndpointResult<typeof API.startZoomConnect>> {
    const host = requireContext().host;
    if (!host) throw new Error('Missing validated request host');
    return this.connections.start(tenant.id, session, host);
  }

  @RateLimit({ name: 'zoom-complete', limit: 20, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.completeZoomConnect)
  complete(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentSession() session: AuthSession,
    @Body() body: EndpointBody<typeof API.completeZoomConnect>,
  ): Promise<EndpointResult<typeof API.completeZoomConnect>> {
    return this.connections.complete(tenant.id, session, body);
  }

  @RateLimit({ name: 'zoom-disconnect', limit: 20, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.disconnectZoom)
  disconnect(
    @CurrentTenant() tenant: ResolvedTenant,
    @CurrentSession() session: AuthSession,
    @Body() body: EndpointBody<typeof API.disconnectZoom>,
  ): Promise<EndpointResult<typeof API.disconnectZoom>> {
    return this.connections.disconnect(tenant.id, session, body.upcomingClasses);
  }
}

/**
 * The fixed redirect address (ADR 0011 §1). The browser has no session of the institute here, so
 * this decides nothing: it sends the browser to the institute's own admin page with the code and
 * state in the fragment, which is never sent to a server. The query string is never logged.
 */
@Controller()
@HostScope('platform')
export class ZoomCallbackController {
  constructor(
    private readonly connections: ZoomConnectionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @RateLimit({ name: 'zoom-callback', limit: 60, windowSec: 60, by: 'ip' })
  @Get('integrations/zoom/callback')
  async callback(
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    const { state, code } = query;
    const host =
      typeof state === 'string' && ZOOM_STATE.test(state)
        ? await this.connections.returnHost(state)
        : null;
    if (!host || typeof state !== 'string') {
      res.redirect(302, UNKNOWN_PAGE);
      return;
    }
    const accepted = completeZoomConnectSchema.safeParse({ state, code });
    // Nothing Zoom sends back is repeated, only whether there is a code.
    const fragment = accepted.success
      ? new URLSearchParams(accepted.data).toString()
      : 'refused=1';
    const { protocol, port } = new URL(this.config.zoomRedirectUrl);
    res.redirect(302, `${protocol}//${host}${port ? `:${port}` : ''}${SETTINGS_PAGE}#${fragment}`);
  }
}

/**
 * Zoom's webhook (ADR 0011 §8): one address for every institute, so no tenant, session or CSRF
 * check. The signature over the raw body authenticates it. Participant events arrive with 5-E;
 * until then they are answered and dropped.
 */
@Controller()
@HostScope('any')
export class ZoomWebhookController {
  private readonly logger = new Logger('ZoomWebhook');

  constructor(
    @Inject(MEETING_PROVIDER) private readonly provider: Pick<MeetingProvider, 'readWebhook'>,
    private readonly connections: ZoomConnectionService,
  ) {}

  @Public()
  @SkipCsrf()
  // Every institute's classes arrive from Zoom's few addresses.
  @RateLimit({ name: 'zoom-webhook', limit: 6000, windowSec: 60, by: 'ip', onOutage: 'allow' })
  @Post('webhooks/zoom')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  async notify(@Req() req: Request): Promise<Record<string, string>> {
    const rawBody: unknown = req.body;
    const webhook = Buffer.isBuffer(rawBody)
      ? this.provider.readWebhook({ rawBody, headers: req.headers })
      : { kind: 'invalid' as const };
    if (webhook.kind === 'invalid') {
      // Zoom switches the address off after failed checks, so a wrong secret must be noticed.
      this.logger.warn('Zoom webhook rejected');
      throw new AppException('UNAUTHENTICATED', 401, 'Webhook rejected');
    }
    if (webhook.kind === 'challenge') return webhook.response;
    if (webhook.kind === 'event' && webhook.event.type === 'deauthorized')
      await this.connections.deauthorize(webhook.event);
    return {};
  }
}
