import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AttendanceSettingsService } from './attendance-settings.service';
import { AttendanceController, AttendanceSettingsController } from './attendance.controller';
import { RegisterService } from './register.service';
import { SessionsService } from './sessions.service';

/** Class sessions and attendance (ATT-01/02, ADR 0011 §9–11). */
@Module({
  controllers: [AttendanceController, AttendanceSettingsController],
  providers: [SessionsService, RegisterService, AttendanceSettingsService, AuditService],
})
export class AttendanceModule {}
