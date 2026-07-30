import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Wrench } from '@phosphor-icons/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StatCard from './StatCard';
import NetworkUptimeBoard from './dashboard/widgets/NetworkUptimeBoard';
import PullToRefreshIndicator from './PullToRefreshIndicator';
import { Tooltip, TooltipProvider } from './ui/tooltip';
import CSVImportButton from './CSVImportButton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => (
      values ? `${key}:${JSON.stringify(values)}` : key
    ),
  }),
}));
vi.mock('framer-motion', () => ({
  motion: {
    div: ({
      children,
      animate: _animate,
      transition: _transition,
      ...props
    }: React.HTMLAttributes<HTMLDivElement> & {
      animate?: unknown;
      transition?: unknown;
    }) => <div {...props}>{children}</div>,
  },
}));

describe('StatCard', () => {
  it('renders value, subtitle, colors and optional click behavior', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <StatCard
        title="Open work orders"
        value={12345}
        icon={Wrench}
        color="green"
        subtitle="Current facility"
        onClick={onClick}
      />,
    );
    expect(screen.getByText('12,345')).toBeTruthy();
    fireEvent.click(screen.getByText('Open work orders').closest('.card')!);
    expect(onClick).toHaveBeenCalled();

    rerender(
      <StatCard
        title="Fallback"
        value="N/A"
        icon={Wrench}
        color={'unknown' as 'blue'}
      />,
    );
    expect(screen.getByText('N/A')).toBeTruthy();
  });

  it.each([
    ['blue', 5, '+5%', 'up'],
    ['purple', -2, '-2%', 'down'],
    ['cyan', 0, '0%', 'flat'],
    ['amber', 1, '+1%', undefined],
    ['red', -1, '-1%', undefined],
  ] as const)('renders %s trend direction', (color, value, expected, label) => {
    render(
      <StatCard
        title={`${color} metric`}
        value={10}
        icon={Wrench}
        color={color}
        trend={{ value, label }}
        subtitle="hidden by trend"
      />,
    );
    expect(screen.getByText(expected)).toBeTruthy();
    if (label) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText('hidden by trend')).toBeNull();
  });
});

describe('NetworkUptimeBoard', () => {
  it('renders empty state with translated or custom label', () => {
    const { rerender } = render(<NetworkUptimeBoard />);
    expect(screen.getByText('dashboard.networkUptime')).toBeTruthy();
    expect(screen.getByText('dashboard.widgetEmptyState')).toBeTruthy();

    rerender(<NetworkUptimeBoard label="Grid availability" />);
    expect(screen.getByText('Grid availability')).toBeTruthy();
  });

  it('renders breach, at-risk and SLA-met thresholds including site rows', () => {
    const sites = [
      { id: 'a', name: 'Alpha', uptime: 100 },
      { id: 'b', name: 'Bravo', uptime: 99.5 },
      { id: 'c', name: 'Charlie', uptime: 98 },
      { id: 'd', name: 'Delta', uptime: 99.9 },
      { id: 'e', name: 'Hidden', uptime: 100 },
    ];
    const { rerender } = render(<NetworkUptimeBoard sites={[]} />);
    expect(screen.getByText('0.00%')).toBeTruthy();
    expect(screen.getByText('dashboard.breach')).toBeTruthy();

    rerender(<NetworkUptimeBoard uptime={99.5} sites={sites} />);
    expect(screen.getByText('dashboard.atRisk')).toBeTruthy();
    expect(screen.getByText('98.00%')).toBeTruthy();
    expect(screen.queryByText('Hidden')).toBeNull();

    rerender(<NetworkUptimeBoard uptime={99.95} sites={sites} />);
    expect(screen.getByText('dashboard.slaMet')).toBeTruthy();
  });
});

describe('PullToRefreshIndicator', () => {
  it('hides when idle and renders pulling and refreshing variants', () => {
    const { container, rerender } = render(
      <PullToRefreshIndicator
        pullProgress={0}
        isRefreshing={false}
        isPulling={false}
        pullDistance={0}
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <PullToRefreshIndicator
        pullProgress={0.05}
        isRefreshing={false}
        isPulling
        pullDistance={20}
      />,
    );
    expect(container.querySelector('.bg-n-panel-alt')).toBeTruthy();

    rerender(
      <PullToRefreshIndicator
        pullProgress={1}
        isRefreshing={false}
        isPulling
        pullDistance={60}
      />,
    );
    expect(container.querySelector('.bg-n-accent\\/10')).toBeTruthy();

    rerender(
      <PullToRefreshIndicator
        pullProgress={0.5}
        isRefreshing
        isPulling={false}
        pullDistance={45}
      />,
    );
    expect(container.querySelector('.text-n-accent')).toBeTruthy();
  });
});

describe('Tooltip', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['top', 'right', 'bottom', 'left'] as const)(
    'opens on focus and closes on blur on the %s side',
    (side) => {
      render(
        <TooltipProvider>
          <Tooltip content={`${side} help`} side={side} className="custom-tooltip">
            <button type="button">{side} trigger</button>
          </Tooltip>
        </TooltipProvider>,
      );
      const trigger = screen.getByText(`${side} trigger`);
      fireEvent.focus(trigger);
      expect(screen.getByRole('tooltip')).toHaveTextContent(`${side} help`);
      fireEvent.blur(trigger);
      expect(screen.queryByRole('tooltip')).toBeNull();
    },
  );

  it('honors hover delay, cancellation and disabled state', () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <Tooltip content="Delayed help" delay={100}>
        <button type="button">hover trigger</button>
      </Tooltip>,
    );
    const wrapper = screen.getByText('hover trigger').parentElement!;
    fireEvent.mouseEnter(wrapper);
    fireEvent.mouseLeave(wrapper);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(wrapper);
    act(() => vi.advanceTimersByTime(100));
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.mouseLeave(wrapper);
    expect(screen.queryByRole('tooltip')).toBeNull();

    rerender(
      <Tooltip content="Disabled help" disabled>
        <button type="button">disabled trigger</button>
      </Tooltip>,
    );
    fireEvent.mouseEnter(screen.getByText('disabled trigger').parentElement!);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('CSVImportButton', () => {
  it('imports a CSV and shows a successful result', async () => {
    const onImport = vi.fn().mockResolvedValue({ success: 3, errors: [] });
    const { container } = render(<CSVImportButton onImport={onImport} />);
    const file = new File(['name\\nfilter'], 'parts.csv', { type: 'text/csv' });

    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });

    await waitFor(() => expect(onImport).toHaveBeenCalledWith(file));
    expect(await screen.findByText('common.csvResult:{"success":3}')).toBeTruthy();
  });

  it('shows bounded import errors and remaining count', async () => {
    const errors = ['1', '2', '3', '4', '5', '6', '7'];
    const onImport = vi.fn().mockResolvedValue({ success: 1, errors });
    const { container } = render(
      <CSVImportButton onImport={onImport} label="Upload list" accept=".txt" />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('.txt');
    fireEvent.click(screen.getByText('Upload list'));
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'list.txt')] },
    });

    await waitFor(() => expect(screen.getByText('• 5')).toBeTruthy());
    expect(screen.queryByText('• 6')).toBeNull();
    expect(screen.getByText('... common.moreCount:{"count":2}')).toBeTruthy();
  });

  it('normalizes thrown import errors and the fallback error message', async () => {
    const onImport = vi.fn()
      .mockRejectedValueOnce(new Error('Malformed CSV'))
      .mockRejectedValueOnce({});
    const { container } = render(<CSVImportButton onImport={onImport} />);
    const input = container.querySelector('input[type="file"]')!;

    fireEvent.change(input, {
      target: { files: [new File(['x'], 'bad.csv')] },
    });
    await waitFor(() => expect(screen.getByText('• Malformed CSV')).toBeTruthy());

    fireEvent.change(input, {
      target: { files: [new File(['y'], 'worse.csv')] },
    });
    await waitFor(() => expect(screen.getByText('• common.importFailed')).toBeTruthy());
  });

  it('ignores an empty file selection and exposes busy state while importing', async () => {
    let resolveImport: ((value: { success: number; errors: string[] }) => void) | undefined;
    const onImport = vi.fn(() => new Promise<{ success: number; errors: string[] }>((resolve) => {
      resolveImport = resolve;
    }));
    const { container } = render(<CSVImportButton onImport={onImport} />);
    const input = container.querySelector('input[type="file"]')!;

    fireEvent.change(input, { target: { files: [] } });
    expect(onImport).not.toHaveBeenCalled();

    fireEvent.change(input, {
      target: { files: [new File(['x'], 'pending.csv')] },
    });
    expect(screen.getByText('common.csvImport').closest('button')).toBeDisabled();

    await act(async () => resolveImport?.({ success: 1, errors: [] }));
    await waitFor(() => expect(screen.getByText('common.csvImport').closest('button')).not.toBeDisabled());
  });
});
