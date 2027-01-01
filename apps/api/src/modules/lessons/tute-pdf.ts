import { Worker } from 'node:worker_threads';
import type { TutePdfJob, TutePdfReply } from './tute-pdf.thread';

/** The file itself is the problem: trying again will not help. */
export class TutePdfError extends Error {
  constructor(readonly reason: 'unreadable' | 'password' | 'too_complex') {
    super(`PDF refused: ${reason}`);
    this.name = 'TutePdfError';
  }
}

export interface PdfLimits {
  timeoutMs: number;
  /** Extra memory the whole process may use while this PDF is open. */
  maxGrowthBytes: number;
}
const LIMITS: PdfLimits = { timeoutMs: 60_000, maxGrowthBytes: 1024 ** 3 };
const WATCH_EVERY_MS = 50;

/** `tute-pdf.thread.ts` here, `tute-pdf.thread.js` next to the bundle (tsdown entry). */
const THREAD = new URL(
  `./tute-pdf.thread${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`,
  import.meta.url,
);

/** The first bytes of a PDF. Readers accept a little noise before the header, so we do too. */
export function looksLikePdf(file: Buffer): boolean {
  return file.subarray(0, 1024).includes('%PDF-');
}

/**
 * Parse an untrusted PDF in a thread of its own and return a rewritten one, with a watermark if
 * asked. A file made to hang or to unpack into gigabytes ends that thread, not the worker process.
 */
export async function rewritePdf(
  job: { pdf: Buffer; watermark?: string },
  limits: Partial<PdfLimits> = {},
): Promise<Buffer> {
  if (!looksLikePdf(job.pdf)) throw new TutePdfError('unreadable');
  const { timeoutMs, maxGrowthBytes } = { ...LIMITS, ...limits };
  const before = process.memoryUsage.rss();
  const thread = new Worker(THREAD, {
    workerData: { pdf: job.pdf, watermark: job.watermark } satisfies TutePdfJob,
    resourceLimits: { maxOldGenerationSizeMb: 768 },
    // Nothing of ours is in reach of the parser: no environment, no flags.
    env: {},
    execArgv: [],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const reply = await new Promise<TutePdfReply>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      timer = setInterval(() => {
        if (Date.now() > deadline || process.memoryUsage.rss() - before > maxGrowthBytes)
          reject(new TutePdfError('too_complex'));
      }, WATCH_EVERY_MS);
      thread.once('message', resolve);
      thread.once('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new TutePdfError('too_complex') : error);
      });
      thread.once('exit', () => {
        reject(new Error('The PDF thread ended without an answer'));
      });
    });
    if ('refused' in reply) throw new TutePdfError(reply.refused);
    return Buffer.from(reply.pdf.buffer, reply.pdf.byteOffset, reply.pdf.byteLength);
  } finally {
    clearInterval(timer);
    await thread.terminate();
  }
}

/** A copy gets twice this; a file that needs longer here would fail for some students. */
const TRIAL_TIMEOUT_MS = 30_000;

/**
 * Clean an upload, and prove that a student copy can be made from it. Without the trial, a file that
 * opens but cannot be marked would be published, and every request for a copy would fail again.
 */
export async function checkPdf(pdf: Buffer): Promise<Buffer> {
  const clean = await rewritePdf({ pdf });
  await rewritePdf(
    { pdf: clean, watermark: tuteWatermark('W'.repeat(60), 'W'.repeat(20), '077 xxx 0000') },
    { timeoutMs: TRIAL_TIMEOUT_MS },
  );
  return clean;
}

/**
 * What a copy says: `Nimali Perera - BR-1042 - 077 xxx 4521`. The built-in PDF fonts know Latin
 * letters only, so a name in Sinhala or Tamil is left out; the number still names the student.
 */
export function tuteWatermark(name: string, studentNo: string, maskedPhone: string): string {
  const plain = name
    .normalize('NFKD')
    .replace(/[‘’]/g, "'")
    .replace(/\p{M}/gu, '')
    .trim()
    .slice(0, 60);
  const parts = [plain, studentNo, maskedPhone].filter((part) => /^[\x20-\x7e]+$/.test(part));
  return parts.join(' - ');
}
