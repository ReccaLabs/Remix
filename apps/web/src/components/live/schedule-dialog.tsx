'use client';

import { Button, Checkbox, Field, Input, useToast } from '@remix/ui';
import { CalendarPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormAlert } from '@/components/form-alert';
import { Dialog } from '@/components/people/dialog';
import { Select } from '@/components/people/select';
import { createBrowserApi } from '@/lib/browser-api';
import { addDays } from '@/lib/classes';
import {
  DEFAULT_DURATION,
  isLiveField,
  liveError,
  schedulePayload,
  type LiveError,
  type ScheduleForm,
} from '@/lib/live';
import { WhenFields } from './live-fields';

const empty = (today: string): ScheduleForm => ({
  classId: '',
  date: today,
  startTime: '',
  durationMinutes: String(DEFAULT_DURATION),
  repeatWeekly: false,
  repeatUntil: '',
});

/** 10c and 10f — schedule one class, or every week. `classes` are the online and hybrid ones. */
export function ScheduleDialog({
  classes,
  today,
}: {
  classes: { id: string; name: string }[];
  today: string;
}) {
  const t = useTranslations('live');
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(() => empty(today));
  const [error, setError] = useState<LiveError | null>(null);
  const set = (next: Partial<ScheduleForm>) => setForm((f) => ({ ...f, ...next }));
  const max = addDays(today, 56);

  function show() {
    setForm(empty(today));
    setError(null);
    setOpen(true);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createBrowserApi().api.call('scheduleLive', schedulePayload(form));
      toast({ tone: 'success', title: t('schedule.done') });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(liveError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" onClick={show}>
        <CalendarPlus aria-hidden="true" size={18} />
        {t('schedule.button')}
      </Button>
      <Dialog
        open={open}
        variant="sheet"
        busy={busy}
        title={t('schedule.title')}
        onClose={() => setOpen(false)}
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          {error && !isLiveField(error) ? <FormAlert>{t(`errors.${error}`)}</FormAlert> : null}
          {classes.length === 0 ? <FormAlert>{t('schedule.noClasses')}</FormAlert> : null}
          <Field
            label={t('schedule.class')}
            error={error === 'classId' ? t('errors.classId') : undefined}
          >
            <Select
              required
              value={form.classId}
              onChange={(e) => set({ classId: e.target.value })}
            >
              <option value="">{t('schedule.chooseClass')}</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <WhenFields value={form} onChange={set} min={today} max={max} error={error} />
          <Checkbox
            label={t('schedule.repeat')}
            checked={form.repeatWeekly}
            onChange={(e) => set({ repeatWeekly: e.target.checked })}
          />
          {form.repeatWeekly ? (
            <Field
              label={t('schedule.until')}
              optional={t('schedule.optional')}
              hint={t('schedule.untilHint')}
              error={error === 'repeatUntil' ? t('errors.repeatUntil') : undefined}
            >
              <Input
                type="date"
                min={form.date}
                value={form.repeatUntil}
                onChange={(e) => set({ repeatUntil: e.target.value })}
              />
            </Field>
          ) : null}
          <p className="m-0 text-sm text-muted">{t('schedule.note')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t('schedule.cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={busy || classes.length === 0}>
              {t('schedule.submit')}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
