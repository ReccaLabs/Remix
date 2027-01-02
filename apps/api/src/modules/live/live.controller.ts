import { Body, Controller, Header } from '@nestjs/common';
import { API, type IdParams } from '@remix/types/api';
import type { z } from 'zod';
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
import { EndpointParams, EndpointQuery } from '../../common/validation/request-input';
import { LiveService } from './live.service';
import { MyLiveService } from './my-live.service';

/** LIV-02/03 — owners, admins, and teachers for their own classes (STF-02). */
@Controller()
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @RequirePermission('live.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.listLive)
  list(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointQuery() query: z.output<(typeof API.listLive)['query']>,
  ): Promise<EndpointResult<typeof API.listLive>> {
    return this.live.list(tenant.id, session, query);
  }

  @RequirePermission('live.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.scheduleLive)
  schedule(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.scheduleLive>,
  ): Promise<EndpointResult<typeof API.scheduleLive>> {
    return this.live.schedule(tenant.id, session, body);
  }

  @RequirePermission('live.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.getLive)
  get(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.getLive>> {
    return this.live.get(tenant.id, session, params.id);
  }

  @RequirePermission('live.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.updateLive)
  update(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.updateLive>,
  ): Promise<EndpointResult<typeof API.updateLive>> {
    return this.live.update(tenant.id, session, params.id, body);
  }

  @RequirePermission('live.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.cancelLive)
  cancel(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.cancelLive>,
  ): Promise<EndpointResult<typeof API.cancelLive>> {
    return this.live.cancel(tenant.id, session, params.id, body);
  }

  @RequirePermission('live.write')
  @Header('cache-control', 'no-store')
  @RateLimit({ name: 'live-host-link', limit: 30, windowSec: 60 * 60, by: 'user' })
  @Endpoint(API.startLive)
  start(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.startLive>> {
    return this.live.start(tenant.id, session, params.id);
  }
}

/** LIV-04/05 — the signed-in student only. */
@Controller()
export class MyLiveController {
  constructor(private readonly mine: MyLiveService) {}

  @SessionKinds('student')
  @Header('cache-control', 'no-store')
  @Endpoint(API.myLive)
  list(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointQuery() query: z.output<(typeof API.myLive)['query']>,
  ): Promise<EndpointResult<typeof API.myLive>> {
    return this.mine.list(tenant.id, session.userId, query);
  }

  @SessionKinds('student')
  @Header('cache-control', 'no-store')
  @RateLimit({ name: 'live-join', limit: 30, windowSec: 60, by: 'user' })
  @Endpoint(API.joinLive)
  join(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.joinLive>> {
    return this.mine.join(tenant.id, session.userId, params.id);
  }
}
