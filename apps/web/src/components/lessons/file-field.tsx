'use client';

import { Field, Input } from '@remix/ui';
import type { ComponentProps } from 'react';

/** A labelled file picker. The browser's own button keeps the phone's camera and file choices. */
export function FileField({
  accept,
  disabled,
  onFile,
  ...field
}: Omit<ComponentProps<typeof Field>, 'children'> & {
  accept: string;
  disabled?: boolean;
  onFile: (file: File | null) => void;
}) {
  return (
    <Field {...field}>
      <Input
        type="file"
        accept={accept}
        disabled={disabled}
        className="file:text-brand py-2 file:mr-3 file:border-0 file:bg-transparent file:p-0 file:font-semibold"
        onChange={(event) => onFile(event.target.files?.[0] ?? null)}
      />
    </Field>
  );
}
