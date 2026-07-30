import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Wrench } from '@phosphor-icons/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  themeState,
  toggleTheme,
  restartTour,
  tenantState,
  getTenants,
  apiGet,
} = vi.hoisted(() => ({
  themeState: { resolvedTheme: 'light' },
  toggleTheme: vi.fn(),
  restartTour: vi.fn(),
  tenantState: { data: undefined as unknown },
  getTenants: vi.fn(),
  apiGet: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: unknown) => (
      values === undefined ? key : `${key}:${JSON.stringify(values)}`
    ),
  }),
}));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({
      children,
      initial: _initial,
      animate: _animate,
      whileHover: _whileHover,
      transition: _transition,
      ...props
    }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
      <div {...props}>{children}</div>
    ),
    circle: ({
      initial: _initial,
      animate: _animate,
      transition: _transition,
      ...props
    }: React.SVGAttributes<SVGCircleElement> & Record<string, unknown>) => (
      <circle {...props} />
    ),
  },
}));
vi.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ ...themeState, toggleTheme }),
}));
vi.mock('../hooks/useOnboarding', () => ({
  useOnboarding: () => ({ restartTour }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    void options.queryFn();
    return tenantState;
  },
}));
vi.mock('../services/adminApi', () => ({
  tenantsAPI: { getAll: getTenants },
}));
vi.mock('../services/client', () => ({
  default: { get: apiGet },
}));
vi.mock('./admin/premium/NumberTicker', () => ({
  default: ({
    value,
    prefix,
    suffix,
  }: {
    value: number;
    prefix: string;
    suffix: string;
  }) => <span>{prefix}{value}{suffix}</span>,
}));
vi.mock('./admin/premium/SparklineChart', () => ({
  default: ({ data }: { data: number[] }) => <span>spark:{data.join(',')}</span>,
}));

import StatTrend from './admin/premium/StatTrend';
import PDFExportButton from './PDFExportButton';
import CertificatesExpiring from './dashboard/widgets/CertificatesExpiring';
import OEEDashboard from './dashboard/widgets/OEEDashboard';
import ThemeToggle from './ThemeToggle';
import GlassCard from './ui/GlassCard';
import MetricCard from './admin/premium/MetricCard';
import Skeleton, { CardSkeleton, StatsSkeleton, TableSkeleton } from './ui/Skeleton';
import HealthScoreGauge, { getScoreColor } from './HealthScoreGauge';
import FilterChips from './FilterChips';
import BulkActionBar from './BulkActionBar';
import SectorBadge from './SectorBadge';
import { SurveyStatus, SurveyStatusBadge } from './surveys/SurveyStatusBadge';
import AdminScopeSelector from './admin/AdminScopeSelector';
import HelpButton from './onboarding/HelpButton';
import ErrorState from './ui/ErrorState';
import NewBadge from './NewBadge';

describe('premium status components', () => {
  it.each([
    [12.34, 'Increase: 12.3%', true],
    [-2, 'Decrease: 2.0%', false],
    [0, 'No change: 0.0%', true],
  ])('renders trend %s', (value, label, showIcon) => {
    const { container } = render(
      <StatTrend value={value} showIcon={showIcon} className="custom-trend" />,
    );
    expect(screen.getByRole('status', { name: label })).toBeTruthy();
    expect(container.querySelector('svg') !== null).toBe(showIcon);
  });

  it('renders metric loading, trend, sparkline and plain-value paths', () => {
    const { rerender } = render(
      <MetricCard
        title="AI cost"
        value={42}
        trend={-3}
        icon={Wrench}
        sparklineData={[1, 2, 3]}
        loading
        prefix="$"
        suffix=" USD"
      />,
    );
    expect(screen.getByRole('progressbar', { name: 'Loading...' })).toBeTruthy();
    expect(screen.getByText('spark:1,2,3')).toBeTruthy();

    rerender(
      <MetricCard
        title="Calls"
        value={12}
        icon={Wrench}
        sparklineData={[]}
      />,
    );
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.queryByText(/spark:/)).toBeNull();
  });
});

describe('dashboard widgets', () => {
  it('renders certificate empty, count-only and bounded urgency lists', () => {
    const { rerender } = render(<CertificatesExpiring />);
    expect(screen.getByText('dashboard.noUpcomingExpirations')).toBeTruthy();

    rerender(<CertificatesExpiring count={8} />);
    expect(screen.getByText('8')).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();

    rerender(
      <CertificatesExpiring
        items={[
          { id: '1', name: 'Urgent', expiresIn: 13, facility: 'A' },
          { id: '2', name: 'Warning', expiresIn: 14, facility: 'A' },
          { id: '3', name: 'Third', expiresIn: 20, facility: 'A' },
          { id: '4', name: 'Fourth', expiresIn: 30, facility: 'A' },
          { id: '5', name: 'Hidden', expiresIn: 40, facility: 'A' },
        ]}
      />,
    );
    expect(screen.getByText('13d')).toBeTruthy();
    expect(screen.getByText('14d')).toBeTruthy();
    expect(screen.queryByText('Hidden')).toBeNull();
  });

  it('renders OEE empty, world-class, acceptable and below-target paths', () => {
    const { rerender } = render(<OEEDashboard />);
    expect(screen.getByText('dashboard.widgetEmptyState')).toBeTruthy();

    rerender(<OEEDashboard oee={90} availability={95} performance={null} quality={99} />);
    expect(screen.getByText('dashboard.oeeWorldClass')).toBeTruthy();
    expect(screen.getByText('0%')).toBeTruthy();

    rerender(<OEEDashboard oee={70} />);
    expect(screen.getByText('dashboard.oeeAcceptable')).toBeTruthy();

    rerender(<OEEDashboard oee={50} />);
    expect(screen.getByText('dashboard.oeeBelowTarget')).toBeTruthy();
  });
});

describe('visual primitives', () => {
  beforeEach(() => {
    themeState.resolvedTheme = 'light';
    vi.clearAllMocks();
  });

  it('renders light/dark and collapsed/expanded theme toggles', () => {
    const light = render(<ThemeToggle />);
    fireEvent.click(screen.getByText('settings.themeLight'));
    expect(toggleTheme).toHaveBeenCalled();
    light.unmount();

    themeState.resolvedTheme = 'dark';
    render(<ThemeToggle collapsed />);
    expect(screen.getByTitle('settings.switchToLightTheme')).toBeTruthy();
    expect(screen.queryByText('settings.themeDark')).toBeNull();
  });

  it('composes every GlassCard modifier and forwards attributes', () => {
    const { rerender } = render(
      <GlassCard
        interactive
        elevated
        accentLeft
        warnAccent
        className="custom-card"
        data-testid="glass"
      >
        Content
      </GlassCard>,
    );
    expect(screen.getByTestId('glass')).toHaveClass(
      'card-elevated',
      'card-interactive',
      'card-accent',
      'card-accent-warn',
      'custom-card',
    );
    rerender(<GlassCard>Plain</GlassCard>);
    expect(screen.getByText('Plain')).toHaveClass('card');
  });

  it('renders skeleton variants, explicit sizes and composed layouts', () => {
    const { container } = render(
      <div>
        <Skeleton variant="text" />
        <Skeleton variant="card" />
        <Skeleton variant="table-row" />
        <Skeleton variant="stat" />
        <Skeleton variant="circle" width="12px" height="13px" count={2} className="custom" />
        <TableSkeleton rows={2} />
        <StatsSkeleton count={2} />
        <CardSkeleton count={2} />
      </div>,
    );
    expect(container.querySelectorAll('.skeleton').length).toBeGreaterThan(10);
    const custom = container.querySelector('.custom') as HTMLElement;
    expect(custom.style.width).toBe('12px');
    expect(custom.style.height).toBe('13px');
  });

  it('clamps health progress and renders every score/size level', () => {
    const { rerender } = render(<HealthScoreGauge score={101} size="sm" />);
    expect(screen.getByText('101')).toBeTruthy();
    expect(screen.getByText('fleet.severity.good')).toBeTruthy();
    expect(getScoreColor(81).level).toBe('good');

    rerender(<HealthScoreGauge score={50} size="md" />);
    expect(screen.getByText('fleet.severity.warning')).toBeTruthy();
    expect(getScoreColor(50).level).toBe('warning');

    rerender(<HealthScoreGauge score={-5} size="lg" showLabel={false} />);
    expect(screen.getByText('-5')).toBeTruthy();
    expect(screen.queryByText('fleet.severity.critical')).toBeNull();
    expect(getScoreColor(49).level).toBe('critical');
  });
});

describe('selection and labeling helpers', () => {
  it('hides empty filters and supports remove and clear-all actions', () => {
    const remove = vi.fn();
    const clear = vi.fn();
    const empty = render(<FilterChips chips={[]} />);
    expect(empty.container.firstChild).toBeNull();
    empty.unmount();

    const single = render(
      <FilterChips chips={[{ key: 'one', label: 'Open', onRemove: remove }]} />,
    );
    fireEvent.click(screen.getByRole('button', {
      name: 'filterChips.removeAria:{"label":"Open"}',
    }));
    expect(remove).toHaveBeenCalled();
    single.unmount();

    render(
      <FilterChips
        chips={[
          { key: 'one', label: 'Open', onRemove: remove },
          { key: 'two', label: 'Urgent', onRemove: remove },
        ]}
        onClearAll={clear}
        clearAllLabel="Reset filters"
      />,
    );
    fireEvent.click(screen.getByText('Reset filters'));
    expect(clear).toHaveBeenCalled();
  });

  it('hides zero selection and runs default/danger bulk actions with icons', () => {
    const clear = vi.fn();
    const normal = vi.fn();
    const danger = vi.fn();
    const empty = render(<BulkActionBar selectedCount={0} actions={[]} onClear={clear} />);
    expect(empty.container.firstChild).toBeNull();
    empty.unmount();

    render(
      <BulkActionBar
        selectedCount={2}
        onClear={clear}
        actions={[
          { key: 'normal', label: 'Assign', onClick: normal, icon: Wrench },
          { key: 'danger', label: 'Delete', onClick: danger, variant: 'danger' },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(screen.getByText('Assign'));
    fireEvent.click(screen.getByText('Delete'));
    expect(clear).toHaveBeenCalled();
    expect(normal).toHaveBeenCalled();
    expect(danger).toHaveBeenCalled();
  });

  it('renders known/fallback sectors and every survey status', () => {
    const { rerender } = render(<SectorBadge sector="MARITIME" />);
    expect(screen.getByText('sectors.MARITIME:"MARITIME"')).toBeTruthy();
    rerender(<SectorBadge sector="UNLISTED" size="md" />);
    expect(screen.getByText('sectors.UNLISTED:"UNLISTED"')).toBeTruthy();

    for (const status of Object.values(SurveyStatus)) {
      rerender(<SurveyStatusBadge status={status} className="custom-status" />);
      expect(screen.getByText(/Scheduled|Due Soon|Overdue|In Progress|Completed|Postponed/))
        .toHaveClass('custom-status');
    }
    rerender(<SurveyStatusBadge status={'INVALID' as SurveyStatus} />);
    expect(screen.getByText('Scheduled')).toBeTruthy();
  });
});

describe('admin scope and utility controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenantState.data = undefined;
    getTenants.mockResolvedValue([]);
  });

  it('normalizes tenant response shapes and changes company scope', () => {
    tenantState.data = {
      data: [{ id: 'company-1', name: 'Oceanic' }],
    };
    const onChange = vi.fn();
    const first = render(<AdminScopeSelector companyId="" onCompanyChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'company-1' } });
    expect(onChange).toHaveBeenCalledWith('company-1');
    expect(getTenants).toHaveBeenCalledWith({ page: 1, pageSize: 100 });
    first.unmount();

    tenantState.data = [{ id: 'company-2', name: 'Maritime Co' }];
    render(<AdminScopeSelector companyId="company-2" onCompanyChange={onChange} />);
    expect(screen.getByText('Maritime Co')).toBeTruthy();
  });

  it('restarts onboarding from floating and header controls', () => {
    const floating = render(<HelpButton />);
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.restartTour' }));
    floating.unmount();

    render(<HelpButton variant="header" />);
    fireEvent.click(screen.getByRole('button', { name: 'onboarding.restartTour' }));
    expect(restartTour).toHaveBeenCalledTimes(2);
    expect(screen.getByText('chat.tabHelp')).toBeTruthy();
  });

  it('renders error defaults and an actionable retry', () => {
    const retry = vi.fn();
    const defaultView = render(<ErrorState />);
    expect(screen.getByText('Failed to load data')).toBeTruthy();
    expect(screen.queryByText('common.retry')).toBeNull();
    defaultView.unmount();

    render(<ErrorState message="Network unavailable" onRetry={retry} />);
    fireEvent.click(screen.getByText('common.retry'));
    expect(retry).toHaveBeenCalled();
  });

  it('renders the localized new badge with custom styling', () => {
    render(<NewBadge className="custom-new" />);
    expect(screen.getByText('common.new')).toHaveClass('custom-new');
  });
});

describe('PDFExportButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window.URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:pdf'),
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    apiGet.mockResolvedValue({ data: new Uint8Array([1, 2, 3]) });
  });

  it('downloads a custom endpoint with report parameters', async () => {
    render(
      <PDFExportButton
        endpoint="/custom.pdf"
        reportId="report-1"
        reportType="inventory"
        fileName="inventory.pdf"
        size="lg"
        variant="secondary"
        className="pdf-button"
      />,
    );
    fireEvent.click(screen.getByText('report.exportPDF'));

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/custom.pdf', {
      responseType: 'blob',
      params: { type: 'inventory' },
    }));
    expect(window.URL.createObjectURL).toHaveBeenCalled();
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:pdf');
  });

  it('uses default URL/name branches and recovers from export failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const success = render(<PDFExportButton reportId="report-2" />);
    fireEvent.click(screen.getByText('report.exportPDF'));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/reports/report-2/export/pdf', {
      responseType: 'blob',
      params: undefined,
    }));
    success.unmount();

    apiGet.mockRejectedValueOnce(new Error('export failed'));
    render(<PDFExportButton reportType="custom" />);
    fireEvent.click(screen.getByText('report.exportPDF'));
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith('PDF export failed'));
    expect(screen.getByText('report.exportPDF').closest('button')).not.toBeDisabled();
  });

  it('exposes loading state while the PDF request is pending', async () => {
    let resolveRequest: ((value: { data: Uint8Array }) => void) | undefined;
    apiGet.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRequest = resolve;
    }));
    render(<PDFExportButton />);
    fireEvent.click(screen.getByText('report.exportPDF'));
    expect(await screen.findByText('common.loading')).toBeTruthy();

    await act(async () => resolveRequest?.({ data: new Uint8Array([1]) }));
    await waitFor(() => expect(screen.getByText('report.exportPDF')).toBeTruthy());
  });
});
