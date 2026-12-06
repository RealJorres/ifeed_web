import type { ReactNode } from 'react';

export function PageMessage({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-5xl p-4">
      <p className="card text-slate-900">{children}</p>
    </main>
  );
}
