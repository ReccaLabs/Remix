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
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';

/** LES-01/03/05 — owners, admins, and teachers for their own classes (STF-02). */
@Controller()
export class AdminLessonsController {
  constructor(private readonly lessons: LessonsService) {}

  @RequirePermission('lessons.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.listLessons)
  list(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointQuery() query: z.output<(typeof API.listLessons)['query']>,
  ): Promise<EndpointResult<typeof API.listLessons>> {
    return this.lessons.list(tenant.id, session, query);
  }

  @RequirePermission('lessons.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.createYoutubeLesson, { status: 201 })
  createYoutube(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.createYoutubeLesson>,
  ): Promise<EndpointResult<typeof API.createYoutubeLesson>> {
    return this.lessons.createYoutube(tenant.id, session, body);
  }

  @RequirePermission('lessons.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.updateLesson)
  update(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.updateLesson>,
  ): Promise<EndpointResult<typeof API.updateLesson>> {
    return this.lessons.update(tenant.id, session, params.id, body);
  }

  @RequirePermission('lessons.write')
  @Endpoint(API.deleteLesson)
  remove(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<undefined> {
    return this.lessons.remove(tenant.id, session, params.id);
  }
}

/** LES-07/08 — students only; the unlock rule is in the service. */
@Controller()
export class MyLessonsController {
  constructor(private readonly lessons: MyLessonsService) {}

  @SessionKinds('student')
  @Header('cache-control', 'no-store')
  @Endpoint(API.myClassLessons)
  classLessons(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @EndpointQuery() query: z.output<(typeof API.myClassLessons)['query']>,
  ): Promise<EndpointResult<typeof API.myClassLessons>> {
    return this.lessons.classLessons(tenant.id, session.userId, params.id, query.month);
  }

  @SessionKinds('student')
  @Header('cache-control', 'no-store')
  @Endpoint(API.myLesson)
  lesson(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.myLesson>> {
    return this.lessons.lesson(tenant.id, session.userId, params.id);
  }

  @SessionKinds('student')
  // Reloads and token renewals of one evening; the limiter being down means no token (fail closed).
  @RateLimit({ name: 'lesson-playback', limit: 120, windowSec: 60 * 60, by: 'user' })
  @Header('cache-control', 'no-store')
  @Endpoint(API.myLessonPlayback)
  playback(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.myLessonPlayback>> {
    return this.lessons.playback(tenant.id, session.userId, params.id);
  }
}
