'use client';

import { Button, Field, Input, useToast } from '@remix/ui';
import { Video } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { FormAlert } from '@/components/form-alert';
import { Dialog } from '@/components/people/dialog';
import { createBrowserApi } from '@/lib/browser-api';
import { addDays, colomboDate } from '@/lib/classes';
import { colomboTime, isLiveField, liveError, type LiveError } from '@/lib/live';
import { hardNavigate } from '@/lib/navigate';
import { WhenFields, type When } from './live-fields';

/**
 * The host link is asked for on the click and goes straight to the new tab. It is never put into
 * state, the page or a log: whoever has it is the host of the institute's Zoom account.
 */
export function StartButton({ id }: { id: string }) {
  const t = useTranslations('live');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LiveError | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    // Opened during the click, or the browser blocks it.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const { hostUrl } = await createBrowserApi().api.call('startLive', { params: { id } });
      if (tab) tab.location.replace(hostUrl);
      else hardNavigate(hostUrl);
    } catch (err) {
      tab?.close();
      setError(liveError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-3">
      {error ? (
        <FormAlert>
          {error === 'overlap' ? t('errors.startNotYet') : t(`errors.${error}`)}
        </FormAlert>
      ) : null}
      <Button size="lg" type="button" loading={busy} disabled={busy} onClick={() => void start()}>
        <Video aria-hidden="true" size={18} />
        {t('detail.start')}
      </Button>
    </div>
  );
}

export function ChangeButton({
  id,
  startsAt,
  durationMinutes,
}: {
  id: string;
  startsAt: string;
  durationMinutes: number;
}) {
  const t = useTranslations('live');
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LiveError | null>(null);
  const current = (): When => ({
    date: colomboDate(new Date(startsAt)),
    startTime: colomboTime(new Date(startsAt)),
    durationMinutes: String(durationMinutes),
  });
  const [form, setForm] = useState(current);
  const today = colomboDate();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createBrowserApi().api.call(
        'updateLive',
        { ...form, durationMinutes: Number(form.durationMinutes) },
        { params: { id } },
      );
      toast({ tone: 'success', title: t('change.done') });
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
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setForm(current());
          setError(null);
          setOpen(true);
        }}
      >
        {t('detail.change')}
      </Button>
      <Dialog
        open={open}
        variant="sheet"
        busy={busy}
        title={t('change.title')}
        description={t('change.body')}
        onClose={() => setOpen(false)}
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          {error && !isLiveField(error) ? <FormAlert>{t(`errors.${error}`)}</FormAlert> : null}
          <WhenFields
            value={form}
            onChange={(next) => setForm((f) => ({ ...f, ...next }))}
            min={today}
            max={addDays(today, 56)}
            error={error}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t('change.cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={busy}>
              {t('change.submit')}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export function CancelButton({ id, repeats }: { id: string; repeats: boolean }) {
  const t = useTranslations('live');
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<'this' | 'this_and_later'>('this');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<LiveError | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createBrowserApi().api.call(
        'cancelLive',
        { scope, reason: reason.trim() || null },
        { params: { id } },
      );
      toast({ tone: 'success', title: t('cancel.done') });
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
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          setScope('this');
          setReason('');
          setError(null);
          setOpen(true);
        }}
      >
        {t('detail.cancelClass')}
      </Button>
      <Dialog
        open={open}
        variant="sheet"
        busy={busy}
        title={t('cancel.title')}
        description={t('cancel.body')}
        onClose={() => setOpen(false)}
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
          {error ? <FormAlert>{t(`errors.${error}`)}</FormAlert> : null}
          {repeats ? (
            <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
              <legend className="mb-1 text-sm font-medium">{t('cancel.scope')}</legend>
              {(['this', 'this_and_later'] as const).map((value) => (
                <label key={value} className="flex min-h-11 items-center gap-2.5 text-base">
                  <input
                    type="radio"
                    name="scope"
                    className="size-4 accent-brand"
                    checked={scope === value}
                    onChange={() => setScope(value)}
                  />
                  {t(value === 'this' ? 'cancel.this' : 'cancel.thisAndLater')}
                </label>
              ))}
            </fieldset>
          ) : null}
          <Field label={t('cancel.reason')} optional={t('schedule.optional')}>
            <Input maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t('cancel.keep')}
            </Button>
            <Button type="submit" loading={busy} disabled={busy}>
              {t('cancel.submit')}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
