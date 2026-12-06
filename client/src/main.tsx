import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { ApiError } from './api/client.ts';
import { useMe } from './api/hooks.ts';
import type { User } from './api/types.ts';
import { Layout } from './components/Layout.tsx';
import { PageMessage } from './components/PageMessage.tsx';
import { DeviceSelectionProvider } from './lib/device.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import './index.css';

// Charts are the heaviest code; load them only when History is opened.
const HistoryPage = lazy(() => import('./pages/HistoryPage.tsx'));

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    // Session expired or user deactivated: drop back to the login screen.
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
  if (me.isPending) return <PageMessage>Loading…</PageMessage>;
  if (me.error) return <PageMessage>{me.error.message}</PageMessage>;
  if (!me.data) return <Navigate to="/login" replace />;
  return children(me.data);
}

function App() {
  return (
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
