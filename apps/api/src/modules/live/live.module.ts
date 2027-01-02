import { Injectable, Module } from '@nestjs/common';
import { SecretBox } from '../../integrations/secret-box';
import { AuditService } from '../audit/audit.service';
import { FeesHooks } from '../fees/fees-hooks';
import { meetingCallsProvider } from '../zoom/meeting-calls';
import { ZoomTokenService } from '../zoom/zoom-tokens.service';
import { LiveJobRunner } from './live-jobs';
import { LiveQueue } from './live-queue';
import { LiveSyncService } from './live-sync.service';
import { LiveController, MyLiveController } from './live.controller';
import { LiveService } from './live.service';
import { MyLiveService } from './my-live.service';

/** LIV-05 — a paid month means a registration soon, not only at the next sweep. */
@Injectable()
class LivePaymentHook {
  constructor(hooks: FeesHooks, queue: LiveQueue) {
    hooks.registerPaymentCommitted(async ({ tenantId, paymentId }) => {
      await queue.payment(tenantId, paymentId);
    });
  }
}

/** Live classes (LIV-02..05, ADR 0011). */
@Module({
  controllers: [LiveController, MyLiveController],
  providers: [
    LiveService,
    MyLiveService,
    LiveSyncService,
    LiveJobRunner,
    LiveQueue,
    LivePaymentHook,
    ZoomTokenService,
    meetingCallsProvider,
    SecretBox,
    AuditService,
  ],
})
export class LiveModule {}
