import { Body, Controller, Header } from '@nestjs/common';
import { API, type IdParams } from '@remix/types/api';
import type { z } from 'zod';
import {
  CurrentSession,
  CurrentTenant,
  RequirePermission,
} from '../../common/auth/auth.decorators';
import type { AuthSession } from '../../common/auth/session-authenticator';
import type { ResolvedTenant } from '../../common/tenant/tenant-resolver';
import { Endpoint, type EndpointBody, type EndpointResult } from '../../common/validation/endpoint';
import { EndpointParams, EndpointQuery } from '../../common/validation/request-input';
import { AttendanceSettingsService } from './attendance-settings.service';
import { RegisterService } from './register.service';
import { SessionsService } from './sessions.service';

/** ATT-01/02 — owners, admins, and teachers for their own classes (STF-02). */
@Controller()
export class AttendanceController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly registers: RegisterService,
  ) {}

  @RequirePermission('attendance.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.classSessions)
  classSessions(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @EndpointQuery() query: z.output<(typeof API.classSessions)['query']>,
  ): Promise<EndpointResult<typeof API.classSessions>> {
    return this.sessions.list(tenant.id, session, params.id, query);
  }

  @RequirePermission('attendance.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.openSession)
  openSession(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.openSession>,
  ): Promise<EndpointResult<typeof API.openSession>> {
    return this.sessions.open(tenant.id, session, body);
  }

  @RequirePermission('attendance.read')
  @Header('cache-control', 'no-store')
  @Endpoint(API.getRegister)
  register(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
  ): Promise<EndpointResult<typeof API.getRegister>> {
    return this.registers.get(tenant.id, session, params.id);
  }

  @RequirePermission('attendance.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.markAttendance)
  mark(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.markAttendance>,
  ): Promise<EndpointResult<typeof API.markAttendance>> {
    return this.registers.mark(tenant.id, session, params.id, body);
  }

  @RequirePermission('attendance.write')
  @Header('cache-control', 'no-store')
  @Endpoint(API.closeRegister)
  close(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @EndpointParams() params: IdParams,
    @Body() body: EndpointBody<typeof API.closeRegister>,
  ): Promise<EndpointResult<typeof API.closeRegister>> {
    return this.registers.close(tenant.id, session, params.id, body);
  }
}

@Controller()
export class AttendanceSettingsController {
  constructor(private readonly settings: AttendanceSettingsService) {}

  @RequirePermission('settings.manage')
  @Header('cache-control', 'no-store')
  @Endpoint(API.getAttendanceSettings)
  get(
    @CurrentTenant() tenant: ResolvedTenant,
  ): Promise<EndpointResult<typeof API.getAttendanceSettings>> {
    return this.settings.get(tenant.id);
  }

  @RequirePermission('settings.manage')
  @Header('cache-control', 'no-store')
  @Endpoint(API.updateAttendanceSettings)
  update(
    @CurrentSession() session: AuthSession,
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EndpointBody<typeof API.updateAttendanceSettings>,
  ): Promise<EndpointResult<typeof API.updateAttendanceSettings>> {
    return this.settings.update(tenant.id, session, body);
  }
}
