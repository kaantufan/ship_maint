import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { Icon as LucideIcon } from '@phosphor-icons/react';
import {
  Check,
  File as FileCheck,
  Notepad as ClipboardCheck,
  ShieldCheck,
  Buildings as Building2,
  Clock,
  Package,
  Wrench,
  Cube as Boxes,
  FileText,
  BookOpenText as BookOpen,
  Bell,
  ChartBar as BarChart3,
} from '@phosphor-icons/react';

type SectorCode =
  | 'DEFAULT'
  | 'MARITIME'
  | 'AVIATION'
  | 'HEALTHCARE'
  | 'MANUFACTURING'
  | 'FACILITY_MANAGEMENT'
  | 'TRANSPORTATION'
  | 'ENERGY'
  | 'TELECOMMUNICATIONS'
  | 'AGRICULTURE'
  | 'HOSPITALITY'
  | 'EDUCATION'
  | 'RETAIL'
  | 'CONSTRUCTION'
  | 'WATER_WASTEWATER';

interface SectorTerminology {
  facility: string;
  facilities: string;
  system: string;
  systems: string;
  part: string;
  parts: string;
  workOrder: string;
  workOrders: string;
  technician: string;
  technicians: string;
  maintenance: string;
}

interface SectorPreset {
  code: SectorCode;
  name: string;
  features: string[];
  terminology: SectorTerminology;
  defaultFacilityTypes: string[];
}

const UNIVERSAL_FEATURES = [
  'CHECKLIST',
  'RANKS',
  'SLA',
  'FLEET',
  'RUNNING_HOURS',
  'BOM',
  'WORK_ORDERS',
  'INVENTORY',
  'DOCUMENTS',
  'MANUALS',
  'NOTIFICATIONS',
  'ANALYTICS',
];

const SECTOR_PRESETS: Record<SectorCode, SectorPreset> = {
  DEFAULT: {
    code: 'DEFAULT',
    name: 'Default',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Facility',
      facilities: 'Facilities',
      system: 'System',
      systems: 'Systems',
      part: 'Part',
      parts: 'Parts',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Technician',
      technicians: 'Technicians',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Building', 'Office', 'Warehouse'],
  },
  MARITIME: {
    code: 'MARITIME',
    name: 'Maritime',
    features: [...UNIVERSAL_FEATURES, 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE'],
    terminology: {
      facility: 'Vessel',
      facilities: 'Fleet',
      system: 'System',
      systems: 'Systems',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Job',
      workOrders: 'Jobs',
      technician: 'Crew Member',
      technicians: 'Crew',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Bulk Carrier', 'Tanker', 'Container Ship', 'Ro-Ro', 'General Cargo', 'Tugboat', 'Yacht'],
  },
  AVIATION: {
    code: 'AVIATION',
    name: 'Aviation',
    features: [...UNIVERSAL_FEATURES, 'CERTIFICATES', 'COMPLIANCE'],
    terminology: {
      facility: 'Aircraft',
      facilities: 'Fleet',
      system: 'System',
      systems: 'Systems',
      part: 'Component',
      parts: 'Components',
      workOrder: 'Task',
      workOrders: 'Tasks',
      technician: 'Mechanic',
      technicians: 'Mechanics',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Narrow-Body', 'Wide-Body', 'Regional', 'Helicopter', 'Cargo'],
  },
  HEALTHCARE: {
    code: 'HEALTHCARE',
    name: 'Healthcare',
    features: [...UNIVERSAL_FEATURES, 'COMPLIANCE'],
    terminology: {
      facility: 'Facility',
      facilities: 'Facilities',
      system: 'Department',
      systems: 'Departments',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Service Request',
      workOrders: 'Service Requests',
      technician: 'Biomedical Engineer',
      technicians: 'Biomedical Engineers',
      maintenance: 'Service',
    },
    defaultFacilityTypes: ['Hospital', 'Clinic', 'Laboratory', 'Pharmacy'],
  },
  MANUFACTURING: {
    code: 'MANUFACTURING',
    name: 'Manufacturing',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Plant',
      facilities: 'Plants',
      system: 'Production Line',
      systems: 'Production Lines',
      part: 'Machine',
      parts: 'Machines',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Maintenance Tech',
      technicians: 'Maintenance Team',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Factory', 'Assembly Plant', 'Processing Plant', 'Warehouse'],
  },
  FACILITY_MANAGEMENT: {
    code: 'FACILITY_MANAGEMENT',
    name: 'Facility Management',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Property',
      facilities: 'Properties',
      system: 'Zone',
      systems: 'Zones',
      part: 'Asset',
      parts: 'Assets',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Technician',
      technicians: 'Technicians',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Office Building', 'Shopping Mall', 'Residential Complex', 'Campus'],
  },
  TRANSPORTATION: {
    code: 'TRANSPORTATION',
    name: 'Transportation',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Vehicle',
      facilities: 'Fleet',
      system: 'System',
      systems: 'Systems',
      part: 'Part',
      parts: 'Parts',
      workOrder: 'Service Order',
      workOrders: 'Service Orders',
      technician: 'Mechanic',
      technicians: 'Mechanics',
      maintenance: 'Service',
    },
    defaultFacilityTypes: ['Truck', 'Bus', 'Van', 'Trailer', 'Rail Car'],
  },
  ENERGY: {
    code: 'ENERGY',
    name: 'Energy',
    features: [...UNIVERSAL_FEATURES, 'COMPLIANCE'],
    terminology: {
      facility: 'Station',
      facilities: 'Stations',
      system: 'Unit',
      systems: 'Units',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Field Engineer',
      technicians: 'Field Engineers',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Power Plant', 'Substation', 'Wind Farm', 'Solar Farm', 'Oil Rig'],
  },
  TELECOMMUNICATIONS: {
    code: 'TELECOMMUNICATIONS',
    name: 'Telecommunications',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Site',
      facilities: 'Sites',
      system: 'Network',
      systems: 'Networks',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Ticket',
      workOrders: 'Tickets',
      technician: 'Field Tech',
      technicians: 'Field Techs',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Cell Tower', 'Data Center', 'Central Office', 'Hub Site'],
  },
  AGRICULTURE: {
    code: 'AGRICULTURE',
    name: 'Agriculture',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Farm',
      facilities: 'Farms',
      system: 'Section',
      systems: 'Sections',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Operator',
      technicians: 'Operators',
      maintenance: 'Service',
    },
    defaultFacilityTypes: ['Crop Farm', 'Livestock Farm', 'Greenhouse', 'Processing Facility'],
  },
  HOSPITALITY: {
    code: 'HOSPITALITY',
    name: 'Hospitality',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Property',
      facilities: 'Properties',
      system: 'Department',
      systems: 'Departments',
      part: 'Asset',
      parts: 'Assets',
      workOrder: 'Request',
      workOrders: 'Requests',
      technician: 'Engineer',
      technicians: 'Engineering Team',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Hotel', 'Resort', 'Restaurant', 'Convention Center'],
  },
  EDUCATION: {
    code: 'EDUCATION',
    name: 'Education',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Campus',
      facilities: 'Campuses',
      system: 'Building',
      systems: 'Buildings',
      part: 'Asset',
      parts: 'Assets',
      workOrder: 'Work Request',
      workOrders: 'Work Requests',
      technician: 'Facilities Staff',
      technicians: 'Facilities Team',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['School', 'University', 'Library', 'Stadium'],
  },
  RETAIL: {
    code: 'RETAIL',
    name: 'Retail',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Store',
      facilities: 'Stores',
      system: 'Area',
      systems: 'Areas',
      part: 'Fixture',
      parts: 'Fixtures',
      workOrder: 'Service Request',
      workOrders: 'Service Requests',
      technician: 'Technician',
      technicians: 'Technicians',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Store', 'Warehouse', 'Distribution Center', 'Mall Unit'],
  },
  CONSTRUCTION: {
    code: 'CONSTRUCTION',
    name: 'Construction',
    features: [...UNIVERSAL_FEATURES],
    terminology: {
      facility: 'Project Site',
      facilities: 'Project Sites',
      system: 'Zone',
      systems: 'Zones',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Operator',
      technicians: 'Operators',
      maintenance: 'Service',
    },
    defaultFacilityTypes: ['Construction Site', 'Equipment Yard', 'Office Trailer', 'Material Storage'],
  },
  WATER_WASTEWATER: {
    code: 'WATER_WASTEWATER',
    name: 'Water & Wastewater',
    features: [...UNIVERSAL_FEATURES, 'COMPLIANCE'],
    terminology: {
      facility: 'Plant',
      facilities: 'Plants',
      system: 'Process',
      systems: 'Processes',
      part: 'Equipment',
      parts: 'Equipment',
      workOrder: 'Work Order',
      workOrders: 'Work Orders',
      technician: 'Operator',
      technicians: 'Operators',
      maintenance: 'Maintenance',
    },
    defaultFacilityTypes: ['Treatment Plant', 'Pump Station', 'Reservoir', 'Distribution Center'],
  },
};

const FEATURE_ICONS: Record<string, LucideIcon> = {
  CHECKLIST: ClipboardCheck,
  RANKS: Building2,
  SLA: Clock,
  FLEET: Building2,
  RUNNING_HOURS: Clock,
  BOM: Boxes,
  WORK_ORDERS: Wrench,
  INVENTORY: Package,
  DOCUMENTS: FileText,
  MANUALS: BookOpen,
  NOTIFICATIONS: Bell,
  ANALYTICS: BarChart3,
  CERTIFICATES: FileCheck,
  SURVEYS: ClipboardCheck,
  COMPLIANCE: ShieldCheck,
};

interface SectorPresetPreviewProps {
  sector: string | null;
  variant?: 'compact' | 'full';
}

export default function SectorPresetPreview({ sector, variant = 'full' }: SectorPresetPreviewProps) {
  const { t } = useTranslation();

  const preset = useMemo(() => {
    if (!sector) return null;
    return SECTOR_PRESETS[sector as SectorCode] ?? SECTOR_PRESETS.DEFAULT;
  }, [sector]);

  if (!preset) {
    return (
      <div className="bg-n-panel-alt/50 border border-dashed border-n-border rounded-lg p-6 text-center">
        <p className="text-sm text-n-muted">{t('facilitySetup.selectSectorToPreview')}</p>
      </div>
    );
  }

  const universalFeatures = preset.features.filter((f) => UNIVERSAL_FEATURES.includes(f));
  const sectorSpecificFeatures = preset.features.filter((f) => !UNIVERSAL_FEATURES.includes(f));

  if (variant === 'compact') {
    return (
      <div className="bg-n-panel-alt rounded-lg p-4 border border-n-border">
        <h4 className="text-sm font-semibold text-n-text mb-2">
          {t('facilitySetup.activeModules')}
        </h4>
        <div className="flex flex-wrap gap-2">
          {sectorSpecificFeatures.map((feature) => {
            const Icon = FEATURE_ICONS[feature] || Check;
            return (
              <div
                key={feature}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-n-ok/10 text-n-ok text-xs"
              >
                <Icon size={12} />
                <span>{t(`modules.${feature.toLowerCase()}`)}</span>
              </div>
            );
          })}
        </div>
        {sectorSpecificFeatures.length === 0 && (
          <p className="text-xs text-n-muted">{t('facilitySetup.standardModules')}</p>
        )}
      </div>
    );
  }

  return (
    <div className="bg-n-panel-alt rounded-lg p-4 border border-n-border space-y-4">
      {/* Header */}
      <div>
        <h4 className="text-sm font-semibold text-n-text flex items-center gap-2">
          <Check size={16} className="text-n-ok" />
          {t('facilitySetup.activeModules')}
        </h4>
      </div>

      {/* Sector-Specific Features */}
      {sectorSpecificFeatures.length > 0 && (
        <div>
          <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
            {t('facilitySetup.sectorSpecific')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {sectorSpecificFeatures.map((feature) => {
              const Icon = FEATURE_ICONS[feature] || Check;
              return (
                <div
                  key={feature}
                  className="flex items-center gap-2 p-2 rounded-md bg-n-panel border border-n-border"
                >
                  <div className="p-1.5 rounded-md bg-[rgb(var(--n-accent))]/10">
                    <Icon size={14} className="text-[rgb(var(--n-accent))]" />
                  </div>
                  <span className="text-sm text-n-text">
                    {t(`modules.${feature.toLowerCase()}`, feature.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()))}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Universal Features */}
      <div>
        <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
          {t('facilitySetup.universalModules')}
        </p>
        <div className="flex flex-wrap gap-2">
          {universalFeatures.slice(0, 6).map((feature) => (
            <span
              key={feature}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-n-panel border border-n-border text-xs text-n-muted"
            >
              <Check size={10} className="text-n-ok" />
              {t(`modules.${feature.toLowerCase()}`, feature.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()))}
            </span>
          ))}
          {universalFeatures.length > 6 && (
            <span className="text-xs text-n-muted px-2 py-1">
              +{universalFeatures.length - 6} {t('common.more')}
            </span>
          )}
        </div>
      </div>

      {/* Terminology Note */}
      {preset.code !== 'DEFAULT' && (
        <div className="border-t border-n-border pt-3">
          <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
            {t('facilitySetup.terminologyNote')}
          </p>
          <div className="bg-n-panel rounded-md p-3 border border-n-border">
            <p className="text-sm text-n-text">
              {t('facilitySetup.terminologyPreview', {
                facility: preset.terminology.facility,
                facilities: preset.terminology.facilities,
                default: t('facilitySetup.defaultFacility'),
              })}
            </p>
          </div>
        </div>
      )}

      {/* Default Facility Types */}
      <div className="border-t border-n-border pt-3">
        <p className="text-xs font-medium text-n-muted uppercase tracking-wider mb-2">
          {t('facilitySetup.defaultTemplates')}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {preset.defaultFacilityTypes.slice(0, 4).map((type) => (
            <span
              key={type}
              className="text-xs px-2 py-1 rounded-md bg-[rgb(var(--n-accent))]/5 text-n-text border border-[rgb(var(--n-accent))]/10"
            >
              {type}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

export { SECTOR_PRESETS };
export type { SectorCode, SectorPreset, SectorTerminology };
