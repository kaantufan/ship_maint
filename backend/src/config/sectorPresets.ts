import { Sector } from '@prisma/client';

// Feature flags that can be enabled/disabled per sector
export type SectorFeature =
  | 'CHECKLIST'
  | 'RANKS'
  | 'SLA'
  | 'FLEET'
  | 'RUNNING_HOURS'
  | 'BOM'
  | 'CERTIFICATES'
  | 'SURVEYS'
  | 'COMPLIANCE'
  | 'WORK_ORDERS'
  | 'INVENTORY'
  | 'DOCUMENTS'
  | 'MANUALS'
  | 'NOTIFICATIONS'
  | 'ANALYTICS'
  | 'API_ACCESS'
  | 'WEBHOOKS'
  | 'WORK_ORDER_APPROVAL'
  | 'COST_TRACKING'
  | 'PM_TRIGGERS';

// Universal features enabled for ALL sectors
const UNIVERSAL_FEATURES: SectorFeature[] = [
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
  features: SectorFeature[];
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
    defaultMaintenanceTypes: ['Planned', 'Corrective', 'Class Survey', 'Dry Dock', 'Emergency'],
  },

  [Sector.AVIATION]: {
    code: Sector.AVIATION,
    name: 'Aviation',
    icon: 'Plane',
    description: 'Aircraft and airport maintenance management',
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
    defaultMaintenanceTypes: ['A-Check', 'B-Check', 'C-Check', 'D-Check', 'Line Maintenance', 'AOG'],
  },

  [Sector.HEALTHCARE]: {
    code: Sector.HEALTHCARE,
    name: 'Healthcare',
    icon: 'Heart',
    description: 'Hospital and medical facility maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Calibration', 'Safety Inspection', 'Emergency'],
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
    defaultMaintenanceTypes: ['Scheduled Service', 'Breakdown', 'Inspection', 'Tire Service', 'Emergency'],
  },

  [Sector.ENERGY]: {
    code: Sector.ENERGY,
    name: 'Energy',
    icon: 'Zap',
    description: 'Power generation and distribution maintenance',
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

  [Sector.HOSPITALITY]: {
    code: Sector.HOSPITALITY,
    name: 'Hospitality',
    icon: 'Hotel',
    description: 'Hotel and resort maintenance management',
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
    defaultMaintenanceTypes: ['Preventive', 'Guest Request', 'Corrective', 'Renovation', 'Emergency'],
  },

  [Sector.EDUCATION]: {
    code: Sector.EDUCATION,
    name: 'Education',
    icon: 'GraduationCap',
    description: 'School and university facility maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Seasonal', 'Safety Inspection', 'Emergency'],
  },

  [Sector.RETAIL]: {
    code: Sector.RETAIL,
    name: 'Retail',
    icon: 'ShoppingBag',
    description: 'Store and retail space maintenance',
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Remodel', 'Equipment Repair', 'Emergency'],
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
    defaultMaintenanceTypes: ['Preventive', 'Corrective', 'Regulatory Inspection', 'Chemical Service', 'Emergency'],
  },
};

// Helper: get features for a sector
export function getSectorFeatures(sector: Sector): SectorFeature[] {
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
