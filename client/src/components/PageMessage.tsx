import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, errorText } from '../api/client.ts';

export function PageMessage({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-5xl p-4">
      <p className="card text-slate-900">{children}</p>
    </main>
  );
}

export function LoadingMessage({ slowAfterMs = 5000 }: { slowAfterMs?: number }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), slowAfterMs);
    return () => clearTimeout(id);
  }, [slowAfterMs]);

  return (
    <PageMessage>
      {slow ? (
        <>
          <span className="block font-semibold">Connecting to the iFEED server…</span>
          <span className="block text-sm text-slate-700">
            If nobody has used it for a while, it can take up to a minute to start up.
          </span>
        </>
      ) : (
        'Loading…'
      )}
    </PageMessage>
  );
}

export function ErrorMessage({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  const serverDown = error instanceof ApiError && error.serverDown;
  return (
    <main className="mx-auto max-w-5xl p-4">
      <div role={serverDown ? undefined : 'alert'} className="card flex flex-col items-start gap-3 text-slate-900">
        <p className="font-semibold">{errorText(error)}</p>
        {onRetry && !serverDown && (
          <button type="button" className="btn-secondary" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    </main>
  );
}
