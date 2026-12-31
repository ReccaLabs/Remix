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
import { VideoModule } from '../../integrations/video/video.module';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import { JobsModule } from '../../jobs/jobs.module';
import { ProcessorRegistry } from '../../jobs/processor-registry';
import { DEFAULT_JOB_OPTIONS, FEES_SYSTEM_TENANT, JOBS_PREFIX } from '../../jobs/queues';
import { VIDEO_SCHEDULES, VideoJobRunner } from './video-jobs';

/** Registers the `videos` processor and its ten-minute sweep (ADR 0010, 0012). */
@Injectable()
class VideoJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('VideoJobs');
  private connection?: Redis;
  private queue?: Queue;
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    registry: ProcessorRegistry,
    runner: VideoJobRunner,
    @Inject(JOB_PRODUCER) jobs: JobProducer,
  ) {
    registry.register('videos', (payload) => runner.run(payload, jobs));
  }
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.valkeyUrl) return;
    this.connection = new Redis(this.config.valkeyUrl, { maxRetriesPerRequest: null });
    this.connection.on('error', (error) => {
      this.logger.warn({ err: error.message }, 'Video scheduler connection error');
    });
    this.queue = new Queue('videos', { connection: this.connection, prefix: JOBS_PREFIX });
    this.queue.on('error', (error) => {
      this.logger.warn({ err: error.message }, 'Video scheduler error');
    });
    try {
      await this.queue.upsertJobScheduler('videos-sweep', VIDEO_SCHEDULES.sweep, {
        name: 'videos',
        data: { kind: 'sweep_tick', tenantId: FEES_SYSTEM_TENANT },
        opts: DEFAULT_JOB_OPTIONS,
      });
    } catch (error) {
      await this.onApplicationShutdown();
      throw error;
    }
  }
  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close();
    await this.connection?.quit().catch(() => this.connection?.disconnect());
  }
}

/** Needs the global `DB` that ImportWorkerModule's DbModule.forRoot provides. */
@Module({})
export class VideoWorkerModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: VideoWorkerModule,
      imports: [HealthModule, VideoModule.forRoot(config), JobsModule.forRoot(config)],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: CLOCK, useValue: systemClock },
        VideoJobRunner,
        VideoJobs,
      ],
    };
  }
}
