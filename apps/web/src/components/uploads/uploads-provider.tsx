'use client';

import { useRouter } from 'next/navigation';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createBrowserApi } from '@/lib/browser-api';
import { UploadManager, type UploadItem } from '@/lib/uploads/upload-manager';
import { UploadTray } from './upload-tray';

const UploadsContext = createContext<UploadManager | null>(null);
const NONE: readonly UploadItem[] = [];

/**
 * Holds the running uploads of the admin area (LES-02/04). It sits in the admin layout, so an
 * upload goes on when the panel closes or another admin page opens. Closing the tab asks first.
 */
export function UploadsProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [manager] = useState(
    () => new UploadManager({ api: createBrowserApi().api, onChanged: () => router.refresh() }),
  );

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (manager.active) event.preventDefault();
    };
    const online = () => manager.retryAfterOffline();
    window.addEventListener('beforeunload', warn);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('online', online);
      manager.stopAll();
    };
  }, [manager]);

  return (
    <UploadsContext.Provider value={manager}>
      {children}
      <UploadTray />
    </UploadsContext.Provider>
  );
}

export function useUploads(): { manager: UploadManager; items: readonly UploadItem[] } {
  const manager = useContext(UploadsContext);
  if (!manager) throw new Error('useUploads needs <UploadsProvider>');
  const items = useSyncExternalStore(manager.subscribe, manager.snapshot, () => NONE);
  return { manager, items };
}
