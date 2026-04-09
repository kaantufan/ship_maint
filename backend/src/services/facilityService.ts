import { Sector, Department, PrismaClient } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { sectorPresets } from '../config/sectorPresets';
import logger from '../config/logger';

/**
 * Seeds default data for a newly created facility based on its sector.
 * Creates facility types, maintenance types, and ranks per sector preset.
 * Idempotent — skips creation if names already exist for the company.
 */
export async function seedFacilityDefaults(
  companyId: string,
  sector: Sector
): Promise<{ facilityTypes: number; maintenanceTypes: number; ranks: number }> {
  const db = getTenantPrisma(companyId);
  const preset = sectorPresets[sector] || sectorPresets[Sector.DEFAULT];
  let facilityTypesCreated = 0;
  let maintenanceTypesCreated = 0;
  let ranksCreated = 0;

  // Seed facility types (company-scoped, skip duplicates)
  for (const ftName of preset.defaultFacilityTypes) {
    try {
      await db.facilityType.upsert({
        where: { name_companyId: { name: ftName, companyId } },
        update: {},
        create: { name: ftName, description: `${preset.name} facility type`, companyId },
      });
      facilityTypesCreated++;
    } catch (e) {
      // Skip duplicates silently
    }
  }

  // Seed maintenance types (company-scoped, skip duplicates)
  const mtColors: Record<string, string> = {
    'Preventive': '#3B82F6',
    'Corrective': '#EF4444',
    'Emergency': '#DC2626',
    'Planned': '#3B82F6',
    'Predictive': '#8B5CF6',
    'Inspection': '#8B5CF6',
    'Overhaul': '#F59E0B',
    'Shutdown': '#F59E0B',
  };

  for (const mtName of preset.defaultMaintenanceTypes) {
    const color = Object.entries(mtColors).find(([k]) => mtName.includes(k))?.[1] || '#6B7280';
    try {
      await db.maintenanceType.upsert({
        where: { name_companyId: { name: mtName, companyId } },
        update: {},
        create: { name: mtName, description: `${preset.name}: ${mtName}`, color, companyId },
      });
      maintenanceTypesCreated++;
    } catch (e) {
      // Skip duplicates silently
    }
  }

  // Seed default ranks (company-scoped, skip duplicates)
  const defaultRanks = getDefaultRanksForSector(sector);
  for (const rank of defaultRanks) {
    try {
      await db.rank.upsert({
        where: { name_companyId: { name: rank.name, companyId } },
        update: {},
        create: { ...rank, companyId },
      });
      ranksCreated++;
    } catch (e) {
      // Skip duplicates silently
    }
  }

  logger.info('Facility defaults seeded', {
    companyId,
    sector,
    facilityTypes: facilityTypesCreated,
    maintenanceTypes: maintenanceTypesCreated,
    ranks: ranksCreated,
  });

  return { facilityTypes: facilityTypesCreated, maintenanceTypes: maintenanceTypesCreated, ranks: ranksCreated };
}

function getDefaultRanksForSector(sector: Sector) {
  const basePerms = [
    'MAINTENANCE_VIEW', 'MAINTENANCE_CREATE',
    'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE',
    'INVENTORY_VIEW',
  ];
  const managerPerms = [
    ...basePerms, 'MAINTENANCE_APPROVE',
    'WORK_ORDER_MANAGE', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE',
  ];

  switch (sector) {
    case Sector.MARITIME:
      return [
        { name: 'Chief Engineer', level: 1, canApprove: true, department: Department.TECHNICAL, permissions: managerPerms, canManagePersonnel: true, maxManageableLevel: 4, canAssignPermissions: true, canCreateRanks: false },
        { name: '2nd Engineer', level: 2, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
        { name: '3rd Engineer', level: 3, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
        { name: 'ETO', level: 4, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
      ];
    case Sector.AVIATION:
      return [
        { name: 'Lead Mechanic', level: 1, canApprove: true, department: Department.TECHNICAL, permissions: managerPerms, canManagePersonnel: true, maxManageableLevel: 3, canAssignPermissions: true, canCreateRanks: false },
        { name: 'A&P Mechanic', level: 2, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
        { name: 'Apprentice', level: 3, canApprove: false, department: Department.TECHNICAL, permissions: ['MAINTENANCE_VIEW', 'WORK_ORDER_VIEW'] },
      ];
    case Sector.HEALTHCARE:
      return [
        { name: 'Biomedical Manager', level: 1, canApprove: true, department: Department.TECHNICAL, permissions: managerPerms, canManagePersonnel: true, maxManageableLevel: 3, canAssignPermissions: true, canCreateRanks: false },
        { name: 'Biomedical Engineer', level: 2, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
        { name: 'Biomedical Technician', level: 3, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
      ];
    default:
      return [
        { name: 'Maintenance Manager', level: 1, canApprove: true, department: Department.TECHNICAL, permissions: managerPerms, canManagePersonnel: true, maxManageableLevel: 3, canAssignPermissions: true, canCreateRanks: false },
        { name: 'Senior Technician', level: 2, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
        { name: 'Technician', level: 3, canApprove: false, department: Department.TECHNICAL, permissions: basePerms },
      ];
  }
}
