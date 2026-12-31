import { describe, expect, it } from 'vitest';
import type { VideoState } from '../../integrations/video/video.provider';
import { playbackTtlSec, watermarkPhone } from './playback';
import { nextStatus } from './video-jobs';

describe('playback', () => {
  it('gives the lesson length plus half an hour, at most two hours', () => {
    expect(playbackTtlSec(600)).toBe(2400);
    expect(playbackTtlSec(5400)).toBe(7200);
    expect(playbackTtlSec(9000)).toBe(7200);
    expect(playbackTtlSec(null)).toBe(7200);
  });

  it('masks the phone in the watermark', () => {
    expect(watermarkPhone('+94771234521')).toBe('077 xxx 4521');
    expect(watermarkPhone('+447911123456')).toBe('xxx 3456');
  });
});

describe('nextStatus', () => {
  const state = (status: VideoState['status']): VideoState => ({ status, durationSec: null, sizeBytes: null });

  it('follows the provider forward', () => {
    expect(nextStatus('uploading', state('waiting'), false)).toBe('uploading');
    expect(nextStatus('uploading', state('processing'), false)).toBe('processing');
    expect(nextStatus('uploading', state('ready'), false)).toBe('ready');
    expect(nextStatus('processing', state('failed'), false)).toBe('failed');
    expect(nextStatus('failed', state('ready'), false)).toBe('ready');
  });

  it('keeps a ready lesson ready unless its video is gone', () => {
    for (const s of ['waiting', 'processing', 'failed'] as const) expect(nextStatus('ready', state(s), true)).toBe('ready');
    expect(nextStatus('ready', null, false)).toBe('failed');
  });

  it('gives up on an upload that never arrived, but not on a slow encode', () => {
    expect(nextStatus('uploading', state('waiting'), true)).toBe('failed');
    expect(nextStatus('processing', state('processing'), true)).toBe('processing');
    expect(nextStatus('uploading', null, false)).toBe('failed');
  });
});
