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
import { meetingCallsProvider } from '../zoom/meeting-calls';
import { ZoomTokenService } from '../zoom/zoom-tokens.service';
import { LIVE_SCHEDULES, LiveJobRunner } from './live-jobs';
import { LiveSyncService } from './live-sync.service';

/** Registers the `live` processor, the 10-minute sweep and the daily run. */
@Injectable()
class LiveJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('LiveScheduler');
  private connection?: Redis;
  private queue?: Queue;
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    registry: ProcessorRegistry,
    runner: LiveJobRunner,
    @Inject(JOB_PRODUCER) jobs: JobProducer,
  ) {
    registry.register('live', (payload) => runner.run(payload, jobs));
  }
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.valkeyUrl) return;
    this.connection = new Redis(this.config.valkeyUrl, { maxRetriesPerRequest: null });
    this.connection.on('error', (error) => {
      this.logger.warn({ err: error.message }, 'Live scheduler connection error');
    });
    try {
      this.queue = new Queue('live', { connection: this.connection, prefix: JOBS_PREFIX });
      this.queue.on('error', (error) => {
        this.logger.warn({ err: error.message }, 'Live scheduler error');
      });
      for (const [kind, schedule] of [
        ['sweep_tick', LIVE_SCHEDULES.sweep],
        ['daily_tick', LIVE_SCHEDULES.daily],
      ] as const)
        await this.queue.upsertJobScheduler(`live-${kind}`, schedule, {
          name: 'live',
          data: { kind, tenantId: FEES_SYSTEM_TENANT },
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
export class LiveWorkerModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: LiveWorkerModule,
      imports: [HealthModule, MeetingModule.forRoot(config), JobsModule.forRoot(config)],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: CLOCK, useValue: systemClock },
        SecretBox,
        AuditService,
        ZoomTokenService,
        meetingCallsProvider,
        LiveSyncService,
        LiveJobRunner,
        LiveJobs,
      ],
    };
  }
}
