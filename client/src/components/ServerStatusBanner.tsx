import { useQueryClient } from '@tanstack/react-query';
import { DatabaseZap, Loader2, RefreshCw, ServerCrash, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError, serverStatus } from '../api/client.ts';

const PROBE_INTERVAL_MS = 15_000;

function useServerDown(): ApiError | null {
  return useSyncExternalStore(serverStatus.subscribe, serverStatus.current);
}

export function ServerStatusBanner() {
  const down = useServerDown();
  const isDown = down !== null;
  const queryClient = useQueryClient();
  const [checking, setChecking] = useState(false);
  const probing = useRef(false);
  const wasDown = useRef(false);

  const probe = useCallback(async () => {
    if (probing.current) return;
    probing.current = true;
    setChecking(true);
    try {
      await api('/health');
    } catch {
      return;
    } finally {
      probing.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (isDown) {
      wasDown.current = true;
    } else if (wasDown.current) {
      wasDown.current = false;
      void queryClient.invalidateQueries();
    }
  }, [isDown, queryClient]);

  useEffect(() => {
    window.addEventListener('online', probe);
    window.addEventListener('offline', probe);
    return () => {
      window.removeEventListener('online', probe);
      window.removeEventListener('offline', probe);
    };
  }, [probe]);

  useEffect(() => {
    if (!isDown) return;
    const id = setInterval(probe, PROBE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isDown, probe]);

  if (!down) return null;

  const { Icon, title } =
    down.kind === 'offline'
      ? { Icon: WifiOff, title: "You're offline" }
      : down.kind === 'database'
        ? { Icon: DatabaseZap, title: 'iFEED database unavailable' }
        : { Icon: ServerCrash, title: "Can't reach the iFEED server" };

  return (
    <div role="alert" className="border-b-2 border-red-900 bg-red-700 text-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-start gap-3 px-4 py-3">
        <Icon aria-hidden className="mt-0.5 size-6 shrink-0" />
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-bold">{title}</p>
          <p className="text-sm">{down.message}</p>
          <p className="text-sm">
            Retrying automatically. Data on screen may be out of date, and feeding commands can't be sent until the
            connection is back.
          </p>
        </div>
        <button
          type="button"
          className="btn min-w-11 border-2 border-white/80 px-3 text-white hover:bg-red-800"
          onClick={() => void probe()}
          disabled={checking}
        >
          {checking ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <RefreshCw aria-hidden className="size-5" />}
          {checking ? 'Checking…' : 'Try again'}
        </button>
      </div>
    </div>
  );
}
