import { z } from 'zod';
import type { SecretBox, SecretEnvelope } from '../../integrations/secret-box';

/**
 * A join link at rest. The box binds it to the institute; the value names its live class, student
 * and registration, and all are checked after opening, so a link moved to another row opens nothing.
 */
const sealedSchema = z.strictObject({
  purpose: z.literal('zoom_join'),
  liveSessionId: z.uuid(),
  studentId: z.uuid(),
  registrantId: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
});

interface LinkOwner {
  liveSessionId: string;
  studentId: string;
  registrantId: string;
}

export function sealLink(
  box: SecretBox,
  tenantId: string,
  owner: LinkOwner,
  url: string,
): SecretEnvelope {
  const value: z.output<typeof sealedSchema> = { purpose: 'zoom_join', ...owner, url };
  return box.seal(tenantId, JSON.stringify(value));
}

/** Throws without detail: a parse error would quote the link. */
export function openLink(
  box: SecretBox,
  tenantId: string,
  owner: LinkOwner,
  envelope: SecretEnvelope,
): string {
  let value: unknown = null;
  try {
    value = JSON.parse(box.open(tenantId, envelope));
  } catch {
    throw new Error('Invalid join link envelope');
  }
  const sealed = sealedSchema.safeParse(value).data;
  if (
    !sealed ||
    sealed.liveSessionId !== owner.liveSessionId ||
    sealed.studentId !== owner.studentId ||
    sealed.registrantId !== owner.registrantId
  )
    throw new Error('Invalid join link envelope');
  return sealed.url;
}
