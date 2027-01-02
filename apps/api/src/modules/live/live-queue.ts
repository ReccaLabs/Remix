import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/time/clock';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import type { JobPayload } from '../../jobs/queues';

/**
 * Puts live-class work on the `live` queue, after the change was committed. Ids only. A lost job is
 * made up for by the sweep, so a failure here never fails the request.
 */
@Injectable()
export class LiveQueue {
  private readonly logger = new Logger('LiveQueue');

  constructor(
    @Inject(JOB_PRODUCER) private readonly jobs: JobProducer,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async sessions(tenantId: string, liveSessionIds: readonly string[]): Promise<void> {
    // Never the same twice: a second change in the same instant still needs its own run.
    const ref = randomUUID();
    for (const liveSessionId of liveSessionIds)
      await this.add({ kind: 'session', tenantId, liveSessionId, ref });
  }

  payment(tenantId: string, paymentId: string): Promise<boolean> {
    return this.add({ kind: 'payment', tenantId, paymentId });
  }

  /** One job per student, class and five seconds: an impatient student adds nothing. */
  student(tenantId: string, studentId: string, liveSessionId: string): Promise<boolean> {
    const ref = String(Math.floor(this.clock.now().getTime() / 5000));
    return this.add({ kind: 'student', tenantId, studentId, liveSessionId, ref });
  }

  /** Everything of one institute, after Zoom was connected. */
  connected(tenantId: string): Promise<boolean> {
    const ref = randomUUID();
    return this.add({ kind: 'daily', tenantId, ref });
  }

  private async add(payload: JobPayload<'live'>): Promise<boolean> {
    try {
      await this.jobs.add('live', payload);
      return true;
    } catch (error) {
      this.logger.warn(
        {
          tenantId: payload.tenantId,
          kind: payload.kind,
          err: error instanceof Error ? error.name : 'unknown',
        },
        'Live class job was not queued',
      );
      return false;
    }
  }
}
