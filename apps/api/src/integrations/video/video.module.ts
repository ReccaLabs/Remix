import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { AppConfig } from '../../config/config';
import { BunnyVideoProvider } from './bunny.provider';
import { MockVideoProvider } from './video.mock';
import {
  VIDEO_PROVIDER,
  VideoProviderError,
  type VideoProvider,
  type VideoWebhook,
} from './video.provider';

/** Production stand-in when Bunny is not configured: every call fails visibly, nothing is faked. */
export class UnconfiguredVideoProvider implements VideoProvider {
  createCollection(): Promise<never> {
    return this.unavailable();
  }
  createVideo(): Promise<never> {
    return this.unavailable();
  }
  signUpload(): Promise<never> {
    return this.unavailable();
  }
  getVideo(): Promise<never> {
    return this.unavailable();
  }
  createPlaybackUrl(): Promise<never> {
    return this.unavailable();
  }
  deleteVideo(): Promise<never> {
    return this.unavailable();
  }
  deliveredBytes(): Promise<null> {
    return Promise.resolve(null);
  }
  readWebhook(): VideoWebhook {
    return { valid: false };
  }
  private unavailable(): Promise<never> {
    return Promise.reject(new VideoProviderError('call', 'not configured'));
  }
}

/**
 * Bunny whenever it is configured, in any environment; otherwise the mock outside production. The
 * mock can never be selected in production.
 */
export function videoProviderBinding(config: AppConfig): VideoProvider {
  if (config.video) return new BunnyVideoProvider(config.video);
  if (config.nodeEnv === 'production') return new UnconfiguredVideoProvider();
  return new MockVideoProvider(Date.now, { simulate: config.nodeEnv === 'development' });
}

@Global()
@Module({})
export class VideoModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: VideoModule,
      providers: [{ provide: VIDEO_PROVIDER, useFactory: () => videoProviderBinding(config) }],
      exports: [VIDEO_PROVIDER],
    };
  }
}
