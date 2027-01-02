'use client';

import { Field, Input } from '@remix/ui';
import { useTranslations } from 'next-intl';
import { Select } from '@/components/people/select';
import { DURATIONS, type LiveError } from '@/lib/live';

export interface When {
  date: string;
  startTime: string;
  durationMinutes: string;
}

/** Date, start and duration, shared by scheduling and changing a class. */
export function WhenFields({
  value,
  onChange,
  min,
  max,
  error,
}: {
  value: When;
  onChange: (next: Partial<When>) => void;
  min: string;
  max: string;
  error: LiveError | null;
}) {
  const t = useTranslations('live');
  const label = (minutes: number) =>
    t('duration', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  const durations = DURATIONS.map(String);
  // A class that was made elsewhere may have another length.
  if (!durations.includes(value.durationMinutes)) durations.push(value.durationMinutes);
  return (
    <>
      <Field label={t('schedule.date')} error={error === 'date' ? t('errors.date') : undefined}>
        <Input
          type="date"
          required
          min={min}
          max={max}
          value={value.date}
          onChange={(e) => onChange({ date: e.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field
          label={t('schedule.start')}
          error={error === 'startTime' ? t('errors.startTime') : undefined}
        >
          <Input
            type="time"
            required
            value={value.startTime}
            onChange={(e) => onChange({ startTime: e.target.value })}
          />
        </Field>
        <Field
          label={t('schedule.duration')}
          error={error === 'durationMinutes' ? t('errors.durationMinutes') : undefined}
        >
          <Select
            value={value.durationMinutes}
            onChange={(e) => onChange({ durationMinutes: e.target.value })}
          >
            {durations.map((d) => (
              <option key={d} value={d}>
                {label(Number(d))}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </>
  );
}
