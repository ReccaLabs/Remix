import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import { DEFAULT_ATTENDANCE_SETTINGS, type API, type AttendanceSettings } from '@remix/types/api';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import { AuditService } from '../audit/audit.service';
import { actor } from '../classes/class-support';
import { DB } from '../db/db.module';

const { attendanceSettings } = schema;

type UpdateBody = EndpointBody<typeof API.updateAttendanceSettings>;

/** LIV-06/07 — owner only (`settings.manage`). No row means the defaults. */
@Injectable()
export class AttendanceSettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  get(tenantId: string): Promise<AttendanceSettings> {
    return withTenant(this.db, tenantId, async (tx) => this.read(tx));
  }

  update(tenantId: string, session: AuthSession, body: UpdateBody): Promise<AttendanceSettings> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      // Make sure the row exists, then lock it: the audited old values are the ones replaced.
      await tx.execute(sql`insert into public.attendance_settings (tenant_id)
        values (${tenantId}::uuid) on conflict (tenant_id) do nothing`);
      const before = await this.read(tx, { lock: true });
      const after: AttendanceSettings = {
        lateAfterMinutes: body.lateAfterMinutes ?? before.lateAfterMinutes,
        minPresentPercent: body.minPresentPercent ?? before.minPresentPercent,
        absentSms: body.absentSms ?? before.absentSms,
      };
      const changed = (Object.keys(after) as (keyof AttendanceSettings)[]).some(
        (key) => after[key] !== before[key],
      );
      if (!changed) return before;
      await tx
        .update(attendanceSettings)
        .set(after)
        .where(eq(attendanceSettings.tenantId, tenantId));
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'settings.attendance_update',
        entity: 'tenant',
        entityId: tenantId,
        before: { ...before },
        after: { ...after },
      });
      return after;
    });
  }

  /** RLS limits the table to this institute's single row. */
  private async read(tx: Tx, options: { lock?: boolean } = {}): Promise<AttendanceSettings> {
    const query = tx
      .select({
        lateAfterMinutes: attendanceSettings.lateAfterMinutes,
        minPresentPercent: attendanceSettings.minPresentPercent,
        absentSms: attendanceSettings.absentSms,
      })
      .from(attendanceSettings);
    const [row] = await (options.lock ? query.for('update') : query);
    return row ?? { ...DEFAULT_ATTENDANCE_SETTINGS };
  }
}
