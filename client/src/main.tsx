import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { ApiError } from './api/client.ts';
import { useMe } from './api/hooks.ts';
import type { User } from './api/types.ts';
import { Layout } from './components/Layout.tsx';
import { ErrorMessage, LoadingMessage, PageMessage } from './components/PageMessage.tsx';
import { ServerStatusBanner } from './components/ServerStatusBanner.tsx';
import { DeviceSelectionProvider } from './lib/device.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import './index.css';

const HistoryPage = lazy(() => import('./pages/HistoryPage.tsx'));

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) queryClient.setQueryData(['me'], null);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

function RequireUser({ children }: { children: (user: User) => ReactNode }) {
  const me = useMe();
  if (me.isPending) return <LoadingMessage />;
  if (me.error) return <ErrorMessage error={me.error} onRetry={() => void me.refetch()} />;
  if (!me.data) return <Navigate to="/login" replace />;
  return children(me.data);
}

function App() {
  return (
    <>
      <ServerStatusBanner />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="*"
          element={
            <RequireUser>
              {(user) => (
                <DeviceSelectionProvider>
                  <Routes>
                    <Route element={<Layout user={user} />}>
                      <Route index element={<DashboardPage user={user} />} />
                      <Route
                        path="history"
                        element={
                          <Suspense fallback={<PageMessage>Loading charts…</PageMessage>}>
                            <HistoryPage user={user} />
                          </Suspense>
                        }
                      />
                      <Route path="alerts" element={<AlertsPage />} />
                      <Route path="settings" element={<SettingsPage user={user} />} />
                      <Route path="*" element={<PageMessage>Page not found.</PageMessage>} />
                    </Route>
                  </Routes>
                </DeviceSelectionProvider>
              )}
            </RequireUser>
          }
        />
      </Routes>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
