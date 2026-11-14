import type { ReactNode } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const state = vi.hoisted(() => ({ frameworks: [] as unknown[] }));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a> };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { data: state.frameworks }, isLoading: false, isError: false }),
}));
vi.mock('../services/api', () => ({ complianceAPI: { getFrameworks: vi.fn() } }));
vi.mock('../store/facilityStore', () => ({
  useFacilityStore: (selector: (s: unknown) => unknown) => selector({ currentFacility: { id: 'f1', name: 'Vessel One' } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
import Compliance from './Compliance';

const fw = (id: string, totalChecks: number, compliantChecks: number) => ({
  id, code: id, version: '1', description: '', isActive: true, totalSections: 1,
  totalChecks, compliantChecks,
  compliancePercentage: totalChecks > 0 ? Math.round((compliantChecks / totalChecks) * 100) : 0,
  createdAt: '', updatedAt: '',
});

// The overall card is the first progress label; "N%" text appears once for the headline.
const headline = () => screen.getAllByText(/^\d+%$/)[0].textContent;

describe('Compliance headline percentage', () => {
  beforeEach(() => { state.frameworks = []; });

  it('shows 0% when there are no frameworks (no division by zero)', () => {
    render(<Compliance />);
    expect(headline()).toBe('0%');
  });

  it('shows 0% when frameworks have zero checks', () => {
    state.frameworks = [fw('A', 0, 0)];
    render(<Compliance />);
    expect(headline()).toBe('0%');
  });

  it('shows the real percentage for a fraction (4 of 5 = 80%, not 1%)', () => {
    state.frameworks = [fw('A', 5, 4)];
    render(<Compliance />);
    expect(headline()).toBe('80%');
  });

  it('weights multiple frameworks by their check counts', () => {
    state.frameworks = [fw('A', 10, 10), fw('B', 30, 0)];
    render(<Compliance />);
    expect(headline()).toBe('25%');
  });

  it('shows 100% when everything is compliant', () => {
    state.frameworks = [fw('A', 5, 5)];
    render(<Compliance />);
    expect(headline()).toBe('100%');
  });
});
