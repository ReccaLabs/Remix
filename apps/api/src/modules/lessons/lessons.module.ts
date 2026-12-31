import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AdminLessonsController, MyLessonsController } from './lessons.controller';
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';

/** Lessons (LES-01/03/05/07/08). Video upload and playback join in track 4-B (ADR 0010). */
@Module({
  controllers: [AdminLessonsController, MyLessonsController],
  providers: [LessonsService, MyLessonsService, AuditService],
})
export class LessonsModule {}
