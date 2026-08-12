import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import SectorBadge from './SectorBadge';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback: string) => fallback,
  }),
}));

const COLORED_SECTORS = [
  ['MARITIME', 'blue'],
  ['AVIATION', 'sky'],
  ['MANUFACTURING', 'amber'],
  ['FACILITY_MANAGEMENT', 'cyan'],
  ['TRANSPORTATION', 'teal'],
  ['ENERGY', 'yellow'],
  ['TELECOMMUNICATIONS', 'indigo'],
  ['AGRICULTURE', 'emerald'],
  ['CONSTRUCTION', 'stone'],
] as const;

describe('SectorBadge contrast contract', () => {
  it.each(COLORED_SECTORS)(
    'uses an AA-safe light token and keeps the dark token for %s',
    (sector, color) => {
      render(<SectorBadge sector={sector} />);

      expect(screen.getByText(sector)).toHaveClass(
        `text-${color}-800`,
        `dark:text-${color}-400`,
      );
    },
  );

  it('uses the AA-safe blue tokens for water and wastewater', () => {
    render(<SectorBadge sector="WATER_WASTEWATER" />);

    expect(screen.getByText('WATER_WASTEWATER')).toHaveClass(
      'text-blue-800',
      'dark:text-blue-300',
    );
  });
});
