import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CLOCK, systemClock } from '../../common/time/clock';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { HealthModule } from '../../health/health.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { VideoModule } from '../../integrations/video/video.module';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import { JobsModule } from '../../jobs/jobs.module';
import { ProcessorRegistry } from '../../jobs/processor-registry';
import { DEFAULT_JOB_OPTIONS, FEES_SYSTEM_TENANT, JOBS_PREFIX } from '../../jobs/queues';
import { TUTE_SCHEDULES, TuteJobRunner } from './tute-jobs';
import { VIDEO_SCHEDULES, VideoJobRunner } from './video-jobs';

const SCHEDULES = {
  videos: [
    ['videos-sweep', VIDEO_SCHEDULES.sweep, 'sweep_tick'],
    ['videos-usage', VIDEO_SCHEDULES.usage, 'usage_tick'],
  ],
  tutes: [['tutes-sweep', TUTE_SCHEDULES.sweep, 'sweep_tick']],
} as const;

/** Registers the `videos` and `tutes` processors and their schedules (ADR 0010, 0012). */
@Injectable()
class LessonJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('LessonJobs');
  private connection?: Redis;
  private readonly queues: Queue[] = [];
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    registry: ProcessorRegistry,
    videos: VideoJobRunner,
    tutes: TuteJobRunner,
    @Inject(JOB_PRODUCER) jobs: JobProducer,
  ) {
    registry.register('videos', (payload) => videos.run(payload, jobs));
    registry.register('tutes', (payload) => tutes.run(payload, jobs));
  }
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.valkeyUrl) return;
    this.connection = new Redis(this.config.valkeyUrl, { maxRetriesPerRequest: null });
    this.connection.on('error', (error) => {
      this.logger.warn({ err: error.message }, 'Lesson scheduler connection error');
    });
    try {
      for (const name of ['videos', 'tutes'] as const) {
        const queue = new Queue(name, { connection: this.connection, prefix: JOBS_PREFIX });
        this.queues.push(queue);
        queue.on('error', (error) => {
          this.logger.warn({ err: error.message }, 'Lesson scheduler error');
        });
        for (const [id, when, kind] of SCHEDULES[name])
          await queue.upsertJobScheduler(id, when, {
            name,
            data: { kind, tenantId: FEES_SYSTEM_TENANT },
            opts: DEFAULT_JOB_OPTIONS,
          });
      }
    } catch (error) {
      await this.onApplicationShutdown();
      throw error;
    }
  }
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.queues.map((queue) => queue.close()));
    await this.connection?.quit().catch(() => this.connection?.disconnect());
  }
}

/** Needs the global `DB` that ImportWorkerModule's DbModule.forRoot provides. */
@Module({})
export class LessonsWorkerModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: LessonsWorkerModule,
      imports: [
        HealthModule,
        StorageModule.forRoot(config),
        VideoModule.forRoot(config),
        JobsModule.forRoot(config),
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: CLOCK, useValue: systemClock },
        VideoJobRunner,
        TuteJobRunner,
        LessonJobs,
      ],
    };
  }
}
