import { Sector } from '@prisma/client';

// Features enabled for EVERY sector — never gated
export type UniversalFeature =
  | 'CHECKLIST'
  | 'RANKS'
  | 'SLA'
  | 'RUNNING_HOURS'
  | 'BOM'
  | 'WORK_ORDERS'
  | 'INVENTORY'
  | 'DOCUMENTS'
  | 'MANUALS'
  | 'NOTIFICATIONS'
  | 'ANALYTICS';

// Sector-gated features — the ONLY set checkFacilityFeature may guard
export type SectorFeature =
  | 'CERTIFICATES'
  | 'SURVEYS'
  | 'COMPLIANCE'
  | 'FLEET';

export type FacilityFeature = UniversalFeature | SectorFeature;

// Universal features enabled for ALL sectors
export const UNIVERSAL_FEATURES: UniversalFeature[] = [
  'CHECKLIST',
  'RANKS',
  'SLA',
  'RUNNING_HOURS',
  'BOM',
  'WORK_ORDERS',
  'INVENTORY',
  'DOCUMENTS',
  'MANUALS',
  'NOTIFICATIONS',
  'ANALYTICS',
];

export interface SectorTerminology {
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

export interface SectorPreset {
  code: Sector;
  name: string;
  icon: string;
  description: string;
  features: FacilityFeature[];
  terminology: SectorTerminology;
  defaultFacilityTypes: string[];
  defaultMaintenanceTypes: string[];
}

const DEFAULT_TERMINOLOGY: SectorTerminology = {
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
};

export const sectorPresets: Record<Sector, SectorPreset> = {
  [Sector.DEFAULT]: {
    code: Sector.DEFAULT,
    name: 'Default',
    icon: 'Building2',
    description: 'General-purpose maintenance management',
    features: [...UNIVERSAL_FEATURES],
    terminology: { ...DEFAULT_TERMINOLOGY },
    defaultFacilityTypes: ['Building', 'Office', 'Warehouse'],
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Emergency'],
  },

  [Sector.MARITIME]: {
    code: Sector.MARITIME,
    name: 'Maritime',
    icon: 'Ship',
    description: 'Ship and vessel maintenance management',
    features: [...UNIVERSAL_FEATURES, 'FLEET', 'CERTIFICATES', 'SURVEYS', 'COMPLIANCE'],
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
    defaultMaintenanceTypes: ['Planned', 'Corrective', 'Class Survey', 'Dry Dock', 'Emergency'],
  },

  [Sector.AVIATION]: {
    code: Sector.AVIATION,
    name: 'Aviation',
    icon: 'Plane',
    description: 'Aircraft and airport maintenance management',
    features: [...UNIVERSAL_FEATURES, 'FLEET', 'CERTIFICATES', 'COMPLIANCE'],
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
    defaultMaintenanceTypes: ['A-Check', 'B-Check', 'C-Check', 'D-Check', 'Line Maintenance', 'AOG'],
  },

  [Sector.MANUFACTURING]: {
    code: Sector.MANUFACTURING,
    name: 'Manufacturing',
    icon: 'Factory',
    description: 'Factory and production line maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Predictive', 'Corrective', 'Shutdown', 'Emergency'],
  },

  [Sector.FACILITY_MANAGEMENT]: {
    code: Sector.FACILITY_MANAGEMENT,
    name: 'Facility Management',
    icon: 'Building',
    description: 'Commercial and residential property maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Janitorial', 'HVAC', 'Emergency'],
  },

  [Sector.TRANSPORTATION]: {
    code: Sector.TRANSPORTATION,
    name: 'Transportation',
    icon: 'Truck',
    description: 'Vehicle fleet and logistics maintenance',
    features: [...UNIVERSAL_FEATURES, 'FLEET'],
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
    defaultMaintenanceTypes: ['Scheduled Service', 'Breakdown', 'Inspection', 'Tire Service', 'Emergency'],
  },

  [Sector.ENERGY]: {
    code: Sector.ENERGY,
    name: 'Energy',
    icon: 'Zap',
    description: 'Power generation and distribution maintenance',
    // DRIFT FIX (V7.6): sidebar showed Certificates for ENERGY but preset lacked it
    features: [...UNIVERSAL_FEATURES, 'CERTIFICATES', 'COMPLIANCE'],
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
    defaultMaintenanceTypes: ['Preventive', 'Predictive', 'Corrective', 'Outage', 'Emergency'],
  },

  [Sector.TELECOMMUNICATIONS]: {
    code: Sector.TELECOMMUNICATIONS,
    name: 'Telecommunications',
    icon: 'Radio',
    description: 'Network and telecom infrastructure maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Upgrade', 'Installation', 'Emergency'],
  },

  [Sector.AGRICULTURE]: {
    code: Sector.AGRICULTURE,
    name: 'Agriculture',
    icon: 'Wheat',
    description: 'Farm and agricultural equipment maintenance',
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
    defaultMaintenanceTypes: ['Seasonal', 'Preventive', 'Corrective', 'Overhaul', 'Emergency'],
  },

  [Sector.CONSTRUCTION]: {
    code: Sector.CONSTRUCTION,
    name: 'Construction',
    icon: 'HardHat',
    description: 'Construction site and heavy equipment maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Inspection', 'Overhaul', 'Emergency'],
  },

  [Sector.WATER_WASTEWATER]: {
    code: Sector.WATER_WASTEWATER,
    name: 'Water & Wastewater',
    icon: 'Droplets',
    description: 'Water treatment and distribution maintenance',
    // DRIFT FIX (V7.6): sidebar showed Certificates for WATER_WASTEWATER but preset lacked it
    features: [...UNIVERSAL_FEATURES, 'CERTIFICATES', 'COMPLIANCE'],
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Regulatory Inspection', 'Chemical Service', 'Emergency'],
  },
  // Note (12 May 2026): HEALTHCARE/HOSPITALITY/EDUCATION/RETAIL removed from
  // Sector enum in Neryth 4.0 (3 May). 11 sectors total. Any tenant still on
  // a removed sector should have been migrated to DEFAULT via Prisma migration.
};

// Helper: get features for a sector
export function getSectorFeatures(sector: Sector): FacilityFeature[] {
  return sectorPresets[sector]?.features ?? sectorPresets[Sector.DEFAULT].features;
}

// Helper: check if a feature is enabled for a sector
export function isSectorFeatureEnabled(sector: Sector, feature: SectorFeature): boolean {
  return getSectorFeatures(sector).includes(feature);
}

// Helper: get terminology for a sector
export function getSectorTerminology(sector: Sector): SectorTerminology {
  return sectorPresets[sector]?.terminology ?? sectorPresets[Sector.DEFAULT].terminology;
}

// Helper: get all sector codes
export function getAllSectors(): Sector[] {
  return Object.values(Sector);
}
