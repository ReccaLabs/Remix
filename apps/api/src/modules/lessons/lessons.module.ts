import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AdminLessonsController, MyLessonsController } from './lessons.controller';
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';
import { TuteJobRunner } from './tute-jobs';
import { AdminTutesController, MyTutesController } from './tutes.controller';
import { TutesService } from './tutes.service';
import { VideoJobRunner } from './video-jobs';
import { BunnyWebhookController, VideoLessonsController } from './video-lessons.controller';
import { VideoLessonsService } from './video-lessons.service';

/**
 * Lessons (LES-01…03/05…08, ADR 0010). Global for one reason: in development without Valkey the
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
    BunnyWebhookController,
  ],
  providers: [
    LessonsService,
    MyLessonsService,
    VideoLessonsService,
    TutesService,
    VideoJobRunner,
    TuteJobRunner,
    AuditService,
  ],
  exports: [VideoJobRunner, TuteJobRunner],
})
export class LessonsModule {}
