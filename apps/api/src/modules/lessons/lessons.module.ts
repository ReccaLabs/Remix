import { Global, Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AdminLessonsController, MyLessonsController } from './lessons.controller';
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';
import { VideoJobRunner } from './video-jobs';
import { BunnyWebhookController, VideoLessonsController } from './video-lessons.controller';
import { VideoLessonsService } from './video-lessons.service';

/**
 * Lessons (LES-01…03/05…08, ADR 0010). Global for one reason: in development without Valkey the
 * (global) JobsModule runs `VideoJobRunner` in-process, as it does the slip and receipt runners.
 * `VideoLessonsController` comes first: its `lessons/video` must not be read as `lessons/:id`.
 */
@Global()
@Module({
  controllers: [VideoLessonsController, AdminLessonsController, MyLessonsController, BunnyWebhookController],
  providers: [LessonsService, MyLessonsService, VideoLessonsService, VideoJobRunner, AuditService],
  exports: [VideoJobRunner],
})
export class LessonsModule {}
