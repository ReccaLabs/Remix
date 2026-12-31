import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AdminLessonsController, MyLessonsController } from './lessons.controller';
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';
import { MyProgressController, VideoUsageController } from './progress.controller';
import { ProgressService } from './progress.service';
import { TuteJobRunner } from './tute-jobs';
import { AdminTutesController, MyTutesController } from './tutes.controller';
import { TutesService } from './tutes.service';
import { VideoJobRunner } from './video-jobs';
import { BunnyWebhookController, VideoLessonsController } from './video-lessons.controller';
import { VideoLessonsService } from './video-lessons.service';
import { VideoUsageService } from './video-usage';

/**
 * Lessons (LES-01…11, ADR 0010). Global for one reason: in development without Valkey the
 * (global) JobsModule runs both job runners in-process, as it does the slip and receipt runners.
 * Fixed paths (`lessons/video`, `lessons/pdf`) come before `lessons/:id`.
 */
@Global()
@Module({
  controllers: [
    VideoLessonsController,
    AdminTutesController,
    AdminLessonsController,
    MyLessonsController,
    MyTutesController,
    MyProgressController,
    VideoUsageController,
    BunnyWebhookController,
  ],
  providers: [
    LessonsService,
    MyLessonsService,
    VideoLessonsService,
    TutesService,
    ProgressService,
    VideoUsageService,
    VideoJobRunner,
    TuteJobRunner,
    AuditService,
  ],
  exports: [VideoJobRunner, TuteJobRunner],
})
export class LessonsModule {}
