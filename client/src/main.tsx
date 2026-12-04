import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { api, ApiError } from './lib/api';
import type { Me } from './lib/types';
import { Layout } from './components/Layout';
import { Spinner, ToastProvider } from './components/ui';
import { LoginPage } from './pages/Login';
import { UsagePage } from './pages/UsagePage';
import { LegacySettings, SettingsPage } from './pages/SettingsPage';
import { ConceptsPage } from './pages/ConceptsPage';
import { ConceptEditorPage } from './pages/ConceptEditorPage';
import { GenerationsPage } from './pages/GenerationsPage';
import { GenerationDetailPage } from './pages/GenerationDetailPage';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2, refetchOnWindowFocus: false, staleTime: 10_000 },
    mutations: { retry: false },
  },
});

function Protected() {
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), retry: false, staleTime: 5 * 60_000 });
  useEffect(() => {
    const go = () => navigate('/login', { replace: true });
    window.addEventListener('nb:unauthenticated', go);
    return () => window.removeEventListener('nb:unauthenticated', go);
  }, [navigate]);
  if (me.isPending) return <Spinner />;
  if (me.isError) return <Navigate to="/login" replace />;
  return (
    <Layout me={me.data}>
      <Routes>
        <Route path="/" element={<Navigate to="/usage" replace />} />
        <Route path="/usage" element={<UsagePage />} />
        <Route path="/ai" element={<LegacySettings mode="ai" />} />
        <Route path="/concepts" element={<ConceptsPage canEdit={me.data.role !== 'viewer'} />} />
        <Route path="/concepts/:id" element={<ConceptEditorPage canEdit={me.data.role !== 'viewer'} />} />
        <Route path="/generations" element={<GenerationsPage />} />
        <Route path="/generations/:id" element={<GenerationDetailPage canEdit={me.data.role !== 'viewer'} />} />
        <Route path="/bot" element={<LegacySettings mode="bot" />} />
        <Route path="/settings/:tab?" element={<SettingsPage canEdit={me.data.role !== 'viewer'} />} />
        <Route path="*" element={<Navigate to="/usage" replace />} />
      </Routes>
    </Layout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/*" element={<Protected />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
