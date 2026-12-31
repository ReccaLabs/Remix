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
import { TutesService } from './tutes.service';

const HOUR = 60 * 60;

/** LES-04 — the PDF of a lesson; same people and scope as the other lesson routes. */
@Controller()
export class AdminTutesController {
  constructor(private readonly tutes: TutesService) {}

  @RequirePermission('lessons.write')
  @RateLimit({ name: 'tute-upload', limit: 60, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.createPdfLesson, { status: 201 })
  createLesson(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.createPdfLesson>,
  ): Promise<EndpointResult<typeof API.createPdfLesson>> {
    return this.tutes.createLesson(tenant.id, session, body);
  }

  @RequirePermission('lessons.write')
  @RateLimit({ name: 'tute-upload', limit: 60, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.startTute, { status: 201 })
  start(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.startTute>,
  ): Promise<EndpointResult<typeof API.startTute>> {
    return this.tutes.start(tenant.id, session, params.id, body);
  }

  @RequirePermission('lessons.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.submitTute)
  submit(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.submitTute>> {
    return this.tutes.submit(tenant.id, session, params.id);
  }

  @RequirePermission('lessons.write')
  @Endpoint(API.removeTute)
  remove(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<undefined> {
    return this.tutes.remove(tenant.id, session, params.id);
  }

  @RequirePermission('lessons.read')
  @RateLimit({ name: 'tute-file', limit: 120, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.tuteFile)
  file(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.tuteFile>> {
    return this.tutes.staffFile(tenant.id, session, params.id);
  }
}

/** LES-10 — a student's own watermarked copy. */
@Controller()
export class MyTutesController {
  constructor(private readonly tutes: TutesService) {}

  @SessionKinds('student')
  // Asked again every two seconds while the copy is being made.
  @RateLimit({ name: 'my-tute', limit: 240, windowSec: HOUR, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.myTute)
  download(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.myTute>> {
    return this.tutes.myCopy(tenant.id, session.userId, params.id);
  }
}
