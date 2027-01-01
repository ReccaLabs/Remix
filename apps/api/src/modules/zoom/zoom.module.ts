import { Module } from '@nestjs/common';
import { SecretBox } from '../../integrations/secret-box';
import { AuditService } from '../audit/audit.service';
import { ZoomConnectionService } from './zoom-connection.service';
import { ZoomTokenService } from './zoom-tokens.service';
import { ZoomCallbackController, ZoomController, ZoomWebhookController } from './zoom.controller';

/** The institute's Zoom connection (LIV-01, LIV-09, SET-04; ADR 0011 §1–2, §8). */
@Module({
  controllers: [ZoomController, ZoomCallbackController, ZoomWebhookController],
  providers: [ZoomConnectionService, ZoomTokenService, SecretBox, AuditService],
})
export class ZoomModule {}
