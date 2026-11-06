import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import type { AdminUser } from '@/types/api';

export const adminUser: AdminUser = {
  id: 'admin-1',
  email: 'root@example.test',
  name: 'Root Admin',
  role: 'PLATFORM_ADMIN',
  isActive: true,
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

export function signIn(user: AdminUser = adminUser) {
  useAuthStore.getState().login('token', user);
}

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

/** Renders `ui` at `route`, with a catch-all that reports the current pathname via [data-testid="where"]. */
export function renderAt(ui: ReactElement, { route = '/', path = '/' } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path={path} element={ui} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
