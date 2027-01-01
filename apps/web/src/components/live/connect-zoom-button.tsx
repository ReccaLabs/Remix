'use client';

import { Button } from '@remix/ui';
import { Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { FormAlert } from '@/components/form-alert';
import { createBrowserApi } from '@/lib/browser-api';
import { hardNavigate } from '@/lib/navigate';
import { actionError, type ActionError } from '@/lib/people';
import { zoomProblem } from '@/lib/zoom';

/** Asks the API for a one-time address and sends the owner's browser to Zoom. */
export function ConnectZoomButton({ label }: { label: string }) {
  const t = useTranslations('settings');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ActionError | 'unavailable' | null>(null);

  async function connect() {
    setBusy(true);
    setFailure(null);
    try {
      const { authorizeUrl } = await createBrowserApi().api.call('startZoomConnect');
      hardNavigate(authorizeUrl);
    } catch (err) {
      setFailure(zoomProblem(err) === 'unavailable' ? 'unavailable' : actionError(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-3">
      {failure ? (
        <FormAlert>
          {failure === 'unavailable'
            ? t('integrations.zoom.problems.unavailable')
            : t(`errors.${failure}`)}
        </FormAlert>
      ) : null}
      <Button size="lg" type="button" loading={busy} disabled={busy} onClick={() => void connect()}>
        <Video aria-hidden="true" size={18} />
        {label}
      </Button>
    </div>
  );
}
