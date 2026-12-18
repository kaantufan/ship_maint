import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { cn } from '../lib/utils';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import {
  Boat as Ship,
  Airplane as Plane,
  Factory,
  Building,
  Truck,
  Lightning as Zap,
  Broadcast as Radio,
  Plant as Wheat,
  Bed as HardHat,
  Drop as Droplets,
  Buildings as Building2,
  CircleNotch as Loader2,
  Check,
} from '@phosphor-icons/react';

interface SectorFromAPI {
  code: string;
  name: string;
  icon?: string;
  description?: string;
  featureCount?: number;
}

interface SectorPickerProps {
  selectedSector: string | null;
  onSelect: (sector: string) => void;
}

const SECTOR_META: Record<string, { icon: LucideIcon; description: string }> = {
  DEFAULT: { icon: Building2, description: 'General-purpose maintenance tracking' },
  MARITIME: { icon: Ship, description: 'Ships, vessels, and port facilities' },
  AVIATION: { icon: Plane, description: 'Aircraft and airport operations' },
  MANUFACTURING: { icon: Factory, description: 'Production lines and industrial plants' },
  FACILITY_MANAGEMENT: { icon: Building, description: 'Commercial buildings and campuses' },
  TRANSPORTATION: { icon: Truck, description: 'Fleet vehicles and logistics hubs' },
  ENERGY: { icon: Zap, description: 'Power generation and distribution' },
  TELECOMMUNICATIONS: { icon: Radio, description: 'Network infrastructure and towers' },
  AGRICULTURE: { icon: Wheat, description: 'Farms, greenhouses, and irrigation' },
  CONSTRUCTION: { icon: HardHat, description: 'Job sites and heavy equipment' },
  WATER_WASTEWATER: { icon: Droplets, description: 'Water treatment and sewage systems' },
};

interface SectorCardProps {
  sector: string;
  isSelected: boolean;
  onSelect: (sector: string) => void;
  apiDescription?: string;
}

function SectorCard({ sector, isSelected, onSelect, apiDescription }: SectorCardProps) {
  const { t } = useTranslation();
  const [showTooltip, setShowTooltip] = useState(false);

  const meta = SECTOR_META[sector] ?? { icon: Building2, description: '' };
  const Icon = meta.icon;
  const description = apiDescription || meta.description;
  const sectorLabel = t(`sectors.${sector}`, formatSectorName(sector));

  return (
    <button
      type="button"
      onClick={() => onSelect(sector)}
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      onFocus={() => setShowTooltip(true)}
      onBlur={() => setShowTooltip(false)}
      className={cn(
        'relative flex items-start gap-3 p-4 rounded-card text-left transition-all border',
        isSelected
          ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
          : 'bg-n-panel border-n-border hover:border-[rgb(var(--n-accent))]/30'
      )}
    >
      {/* Tooltip */}
      {showTooltip && description && (
        <div className="absolute bottom-full left-0 right-0 mb-2 z-20">
          <div className="bg-n-text text-n-panel text-xs rounded-lg py-2 px-3 shadow-lg">
            <p className="font-medium">{sectorLabel}</p>
            <p className="text-n-muted/80 mt-0.5">{description}</p>
            <div className="absolute top-full left-6 -mt-1 w-2 h-2 bg-n-text rotate-45" />
          </div>
        </div>
      )}

      <div
        className={cn(
          'p-2 rounded-lg flex-shrink-0',
          isSelected ? 'bg-[rgb(var(--n-accent))]/20' : 'bg-n-panel-alt'
        )}
      >
        <Icon
          size={20}
          className={isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-n-muted'}
        />
      </div>
      <div className="flex-1 min-w-0">
        <p
          className={cn(
            'text-sm font-semibold',
            isSelected ? 'text-[rgb(var(--n-accent))]' : 'text-n-text'
          )}
        >
          {sectorLabel}
        </p>
        <p className="text-xs text-n-muted mt-0.5 line-clamp-2">{description}</p>
      </div>
      {isSelected && (
        <div className="flex-shrink-0 mt-0.5 w-5 h-5 rounded-full bg-[rgb(var(--n-accent))]/20 flex items-center justify-center">
          <Check size={12} className="text-[rgb(var(--n-accent))]" />
        </div>
      )}
    </button>
  );
}

function formatSectorName(key: unknown): string {
  if (typeof key !== 'string') return String(key || '');
  return key
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function SectorPicker({ selectedSector, onSelect }: SectorPickerProps) {
  const { t } = useTranslation();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKeys.facilities.sectors(),
    queryFn: () => facilitiesAPI.getSectors(),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-6 h-6 animate-spin text-n-muted" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="text-center py-12">
        <p className="text-n-crit text-sm">{t('facilitySetup.sectorPickerError')}</p>
        {/* Without the list no facility can be created, so let the user retry in place. */}
        <button type="button" className="btn-secondary btn-sm mt-3" onClick={() => refetch()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }

  // API returns objects { code, name, description, ... } — normalize to string codes
  const rawData = data?.data;
  const sectorCodes: string[] = Array.isArray(rawData)
    ? rawData.map((s: SectorFromAPI | string) => (typeof s === 'string' ? s : s.code))
    : Object.keys(SECTOR_META);

  // Build a lookup for API-provided descriptions
  const apiDescriptions: Record<string, string> = {};
  if (Array.isArray(rawData)) {
    rawData.forEach((s: SectorFromAPI | string) => {
      if (typeof s !== 'string' && s.code && s.description) {
        apiDescriptions[s.code] = s.description;
      }
    });
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {sectorCodes.map((sector) => (
        <SectorCard
          key={sector}
          sector={sector}
          isSelected={selectedSector === sector}
          onSelect={onSelect}
          apiDescription={apiDescriptions[sector]}
        />
      ))}
    </div>
  );
}