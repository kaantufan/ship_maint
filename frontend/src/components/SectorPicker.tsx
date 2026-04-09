import { useQuery } from '@tanstack/react-query';
import { facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { cn } from '../lib/utils';
import {
  Ship,
  Plane,
  Heart,
  Factory,
  Building,
  Truck,
  Zap,
  Radio,
  Wheat,
  Hotel,
  GraduationCap,
  ShoppingBag,
  HardHat,
  Droplets,
  Building2,
  Loader2,
  Check,
  type LucideIcon,
} from 'lucide-react';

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
  HEALTHCARE: { icon: Heart, description: 'Hospitals, clinics, and medical equipment' },
  MANUFACTURING: { icon: Factory, description: 'Production lines and industrial plants' },
  FACILITY_MANAGEMENT: { icon: Building, description: 'Commercial buildings and campuses' },
  TRANSPORTATION: { icon: Truck, description: 'Fleet vehicles and logistics hubs' },
  ENERGY: { icon: Zap, description: 'Power generation and distribution' },
  TELECOMMUNICATIONS: { icon: Radio, description: 'Network infrastructure and towers' },
  AGRICULTURE: { icon: Wheat, description: 'Farms, greenhouses, and irrigation' },
  HOSPITALITY: { icon: Hotel, description: 'Hotels, resorts, and restaurants' },
  EDUCATION: { icon: GraduationCap, description: 'Schools, universities, and labs' },
  RETAIL: { icon: ShoppingBag, description: 'Stores, warehouses, and distribution' },
  CONSTRUCTION: { icon: HardHat, description: 'Job sites and heavy equipment' },
  WATER_WASTEWATER: { icon: Droplets, description: 'Water treatment and sewage systems' },
};

function formatSectorName(key: string): string {
  return key
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function SectorPicker({ selectedSector, onSelect }: SectorPickerProps) {
  const { data, isLoading, isError } = useQuery({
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
        <p className="text-n-crit text-sm">Failed to load sectors. Please try again.</p>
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
      {sectorCodes.map((sector) => {
        const meta = SECTOR_META[sector] ?? { icon: Building2, description: '' };
        const Icon = meta.icon;
        const description = apiDescriptions[sector] || meta.description;
        const isSelected = selectedSector === sector;

        return (
          <button
            key={sector}
            type="button"
            onClick={() => onSelect(sector)}
            className={cn(
              'relative flex items-start gap-3 p-4 rounded-xl text-left transition-all border',
              isSelected
                ? 'bg-[rgb(var(--n-accent))]/10 border-[rgb(var(--n-accent))]/50 ring-1 ring-[rgb(var(--n-accent))]/30'
                : 'bg-n-panel border-n-border hover:border-[rgb(var(--n-accent))]/30'
            )}
          >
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
                {formatSectorName(sector)}
              </p>
              <p className="text-xs text-n-muted mt-0.5 line-clamp-2">{description}</p>
            </div>
            {isSelected && (
              <Check size={16} className="text-[rgb(var(--n-accent))] flex-shrink-0 mt-0.5" />
            )}
          </button>
        );
      })}
    </div>
  );
}
