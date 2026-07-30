import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ExpiryBadge, { CertificateStatusBadge } from './ExpiryBadge';
import ClassSocietySelector, {
  ClassSocietyBadge,
  ClassSocietySelect,
} from './ClassSocietySelector';

describe('certificate status badges', () => {
  it.each([
    [-7, '7d overdue'],
    [0, 'Expires today'],
    [1, '1 day left'],
    [15, '15 days'],
    [45, '45 days'],
    [90, '90 days'],
  ])('formats expiry value %s across every status threshold', (days, label) => {
    const { container } = render(
      <ExpiryBadge
        daysUntilExpiry={days}
        size={days < 0 ? 'sm' : days > 60 ? 'lg' : 'md'}
        showIcon={days !== 45}
      />,
    );
    expect(screen.getByText(label)).toBeTruthy();
    expect(container.querySelector('span')).toBeTruthy();
  });

  it.each([
    ['ACTIVE', 'Active', 'sm'],
    ['EXPIRING_SOON', 'Expiring Soon', 'md'],
    ['EXPIRED', 'Expired', 'lg'],
    ['RENEWED', 'Renewed', 'md'],
    ['SUSPENDED', 'Suspended', 'md'],
    ['CUSTOM_STATUS', 'CUSTOM_STATUS', 'md'],
  ] as const)('renders certificate status %s', (status, label, size) => {
    render(<CertificateStatusBadge status={status} size={size} />);
    expect(screen.getByText(label)).toBeTruthy();
  });
});

describe('ClassSocietySelector', () => {
  it('selects and clears societies and respects disabled state', () => {
    const onChange = vi.fn();
    const view = render(<ClassSocietySelector value={null} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'DNV' }));
    expect(onChange).toHaveBeenCalledWith('DNV');
    view.unmount();

    const selected = render(<ClassSocietySelector value="DNV" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'DNV' }));
    expect(onChange).toHaveBeenCalledWith(null);
    selected.unmount();

    render(<ClassSocietySelector value="ABS" onChange={onChange} disabled />);
    expect(screen.getByRole('button', { name: 'ABS' })).toBeDisabled();
  });

  it('supports compact select value changes and disabled styling', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ClassSocietySelect value={null} onChange={onChange} className="custom-select" />,
    );

    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'RINA' } });
    expect(onChange).toHaveBeenCalledWith('RINA');
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(null);

    rerender(<ClassSocietySelect value="DNV" onChange={onChange} disabled />);
    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('renders empty, unknown and known society badges at all sizes', () => {
    const empty = render(<ClassSocietyBadge value={null} />);
    expect(screen.getByText('-')).toBeTruthy();
    empty.unmount();

    const unknown = render(<ClassSocietyBadge value="UNLISTED" />);
    expect(screen.getByText('UNLISTED')).toBeTruthy();
    unknown.unmount();

    const known = render(
      <div>
        <ClassSocietyBadge value="DNV" size="sm" />
        <ClassSocietyBadge value="ABS" size="md" />
        <ClassSocietyBadge value="RINA" size="lg" />
      </div>,
    );
    expect(known.getByText('DNV')).toBeTruthy();
    expect(known.getByText('ABS')).toBeTruthy();
    expect(known.getByText('RINA')).toBeTruthy();
  });
});
