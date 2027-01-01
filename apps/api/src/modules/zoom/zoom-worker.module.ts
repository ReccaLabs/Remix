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
import { MeetingModule } from '../../integrations/meeting/meeting.module';
import { SecretBox } from '../../integrations/secret-box';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import { JobsModule } from '../../jobs/jobs.module';
import { ProcessorRegistry } from '../../jobs/processor-registry';
import { DEFAULT_JOB_OPTIONS, FEES_SYSTEM_TENANT, JOBS_PREFIX } from '../../jobs/queues';
import { AuditService } from '../audit/audit.service';
import { ZOOM_SCHEDULES, ZoomJobRunner } from './zoom-jobs';
import { ZoomTokenService } from './zoom-tokens.service';

/** Registers the `zoom` processor and its daily tick (ADR 0011 §2, 0012). */
@Injectable()
class ZoomJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('ZoomScheduler');
  private connection?: Redis;
  private queue?: Queue;
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    registry: ProcessorRegistry,
    runner: ZoomJobRunner,
    @Inject(JOB_PRODUCER) jobs: JobProducer,
  ) {
    registry.register('zoom', (payload) => runner.run(payload, jobs));
  }
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.valkeyUrl) return;
    this.connection = new Redis(this.config.valkeyUrl, { maxRetriesPerRequest: null });
    this.connection.on('error', (error) => {
      this.logger.warn({ err: error.message }, 'Zoom scheduler connection error');
    });
    try {
      this.queue = new Queue('zoom', { connection: this.connection, prefix: JOBS_PREFIX });
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error.message }, 'Zoom scheduler error');
      });
      await this.queue.upsertJobScheduler('zoom-refresh', ZOOM_SCHEDULES.refresh, {
        name: 'zoom',
        data: { kind: 'refresh_tick', tenantId: FEES_SYSTEM_TENANT },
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
export class ZoomWorkerModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ZoomWorkerModule,
      imports: [HealthModule, MeetingModule.forRoot(config), JobsModule.forRoot(config)],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: CLOCK, useValue: systemClock },
        SecretBox,
        AuditService,
        ZoomTokenService,
        ZoomJobRunner,
        ZoomJobs,
      ],
    };
  }
}
