import { prisma } from '../config/database';
import logger from '../config/logger';

/**
 * ISM Code (International Safety Management Code) — IMO Res. A.741(18)
 * Seeds the full ISM Code framework with 13 sections and their specific requirements
 * as ComplianceChecks for a given facility.
 */

interface ISMSection {
    sectionNo: string;
    title: string;
    description: string;
    sortOrder: number;
    checks: { requirement: string; priority: string }[];
}

const ISM_SECTIONS: ISMSection[] = [
    {
        sectionNo: '1',
        title: 'General Provisions',
        description: 'Purpose, scope of application, and definitions of the ISM Code.',
        sortOrder: 1,
        checks: [
            { requirement: 'A Safety Management System (SMS) shall be established', priority: 'critical' },
            { requirement: 'SMS shall cover all company vessels', priority: 'high' },
            { requirement: 'The current version of the ISM Code shall be referenced', priority: 'medium' },
        ],
    },
    {
        sectionNo: '2',
        title: 'Safety and Environmental Protection Policy',
        description: 'The company\'s safety and environmental protection policy shall be defined.',
        sortOrder: 2,
        checks: [
            { requirement: 'A written safety and environmental protection policy is in place', priority: 'critical' },
            { requirement: 'The policy has been communicated to all personnel', priority: 'high' },
            { requirement: 'The policy is implemented on board and ashore', priority: 'high' },
            { requirement: 'The policy is periodically reviewed', priority: 'medium' },
        ],
    },
    {
        sectionNo: '3',
        title: 'Company Responsibilities and Authority',
        description: 'Distribution of company responsibilities and authority regarding safety.',
        sortOrder: 3,
        checks: [
            { requirement: 'Company responsibilities and authority are documented', priority: 'critical' },
            { requirement: 'Organization chart is up to date', priority: 'high' },
            { requirement: 'Adequate resources are provided for safety management', priority: 'high' },
            { requirement: 'Communication procedures between shore and ship are established', priority: 'medium' },
        ],
    },
    {
        sectionNo: '4',
        title: 'Designated Person(s) — DP',
        description: 'Designated person(s) to ensure safe operation.',
        sortOrder: 4,
        checks: [
            { requirement: 'Designated Person (DP) is appointed and documented', priority: 'critical' },
            { requirement: 'DP authority and responsibilities are defined', priority: 'critical' },
            { requirement: 'DP has direct access to senior management', priority: 'high' },
            { requirement: 'DP has adequate knowledge of safety and pollution prevention', priority: 'high' },
        ],
    },
    {
        sectionNo: '5',
        title: 'Master\'s Responsibility and Authority',
        description: 'Master\'s responsibilities and authority regarding safety.',
        sortOrder: 5,
        checks: [
            { requirement: 'Master\'s authority and responsibilities are defined in the SMS', priority: 'critical' },
            { requirement: 'Master is authorized to implement the safety policy', priority: 'high' },
            { requirement: 'Master has authority to request assistance from the company when needed', priority: 'high' },
            { requirement: 'No pressure is applied to override the master\'s decisions', priority: 'critical' },
        ],
    },
    {
        sectionNo: '6',
        title: 'Resources and Personnel',
        description: 'Personnel competence, training, and resource management.',
        sortOrder: 6,
        checks: [
            { requirement: 'Personnel competency certificates are up to date', priority: 'critical' },
            { requirement: 'Safety training plan is prepared and implemented', priority: 'high' },
            { requirement: 'New personnel orientation program is in place', priority: 'high' },
            { requirement: 'Common language communication is ensured', priority: 'medium' },
            { requirement: 'Drill and practice programs are implemented', priority: 'high' },
        ],
    },
    {
        sectionNo: '7',
        title: 'Shipboard Operations',
        description: 'Plans and instructions for shipboard operations.',
        sortOrder: 7,
        checks: [
            { requirement: 'Procedures for key shipboard operations are in place', priority: 'critical' },
            { requirement: 'Operational procedures are up to date', priority: 'high' },
            { requirement: 'Additional instructions for hazardous operations are prepared', priority: 'high' },
            { requirement: 'Procedures for entering environmentally sensitive areas are established', priority: 'medium' },
        ],
    },
    {
        sectionNo: '8',
        title: 'Emergency Preparedness',
        description: 'Identification, reporting, and response to emergency situations.',
        sortOrder: 8,
        checks: [
            { requirement: 'Emergency procedures are prepared and up to date', priority: 'critical' },
            { requirement: 'Emergency drill program is implemented', priority: 'critical' },
            { requirement: 'Emergency drill records are maintained', priority: 'high' },
            { requirement: 'Shore-based emergency support plan is in place', priority: 'high' },
            { requirement: 'Drill results are evaluated and improvements are made', priority: 'medium' },
        ],
    },
    {
        sectionNo: '9',
        title: 'Non-Conformity, Accident, and Hazardous Occurrence Reporting',
        description: 'Reporting and analysis of non-conformities, accidents, and hazardous occurrences.',
        sortOrder: 9,
        checks: [
            { requirement: 'Non-conformity reporting procedure is in place', priority: 'critical' },
            { requirement: 'Accident and incident reports are regularly prepared', priority: 'high' },
            { requirement: 'Root cause analysis is performed', priority: 'high' },
            { requirement: 'Corrective actions are implemented and followed up', priority: 'critical' },
            { requirement: 'Flag state notification requirements are met', priority: 'high' },
        ],
    },
    {
        sectionNo: '10',
        title: 'Maintenance of Ship and Equipment',
        description: 'Regular maintenance and repair procedures for ship and equipment.',
        sortOrder: 10,
        checks: [
            { requirement: 'Planned Maintenance System (PMS) is established and up to date', priority: 'critical' },
            { requirement: 'Critical equipment and systems are identified', priority: 'critical' },
            { requirement: 'Maintenance records are regularly maintained', priority: 'high' },
            { requirement: 'Spare parts procurement procedure is in place', priority: 'high' },
            { requirement: 'Maintenance failures are reported and analyzed', priority: 'medium' },
        ],
    },
    {
        sectionNo: '11',
        title: 'Documentation',
        description: 'Control and management of SMS documents.',
        sortOrder: 11,
        checks: [
            { requirement: 'All SMS documents are controlled and up to date', priority: 'critical' },
            { requirement: 'Document distribution list is in place', priority: 'high' },
            { requirement: 'Obsolete documents are removed or marked', priority: 'medium' },
            { requirement: 'Electronic document management system is in use', priority: 'medium' },
        ],
    },
    {
        sectionNo: '12',
        title: 'Company Verification, Review, and Evaluation',
        description: 'Internal audit and management review processes.',
        sortOrder: 12,
        checks: [
            { requirement: 'Internal audit plan is prepared and implemented', priority: 'critical' },
            { requirement: 'Internal audits are conducted at least once a year', priority: 'critical' },
            { requirement: 'Audit findings are closed with corrective actions', priority: 'high' },
            { requirement: 'Management review meetings are held regularly', priority: 'high' },
            { requirement: 'SMS effectiveness metrics are monitored', priority: 'medium' },
        ],
    },
    {
        sectionNo: '13',
        title: 'Certification and Periodic Verification',
        description: 'DOC and SMC certificates and periodic verification requirements.',
        sortOrder: 13,
        checks: [
            { requirement: 'Document of Compliance (DOC) certificate is valid', priority: 'critical' },
            { requirement: 'Safety Management Certificate (SMC) is valid', priority: 'critical' },
            { requirement: 'Intermediate audit has been completed on time', priority: 'high' },
            { requirement: 'Provisional certificate validity is tracked', priority: 'high' },
        ],
    },
];

/**
 * Seeds the ISM Code framework with all sections and creates
 * ComplianceChecks for a specific facility.
 */
export async function seedISMFramework(companyId: string, facilityId: string): Promise<{
    frameworkId: string;
    sectionsCount: number;
    checksCount: number;
}> {
    // Check if ISM framework already exists for this company
    const existing = await prisma.complianceFramework.findUnique({
        where: { companyId_code_version: { companyId, code: 'ISM', version: '2018 Rev' } },
    });

    if (existing) {
        // Check if checks already exist for this facility
        const existingChecks = await prisma.complianceCheck.count({
            where: { companyId, facilityId, section: { frameworkId: existing.id } },
        });
        if (existingChecks > 0) {
            return { frameworkId: existing.id, sectionsCount: 0, checksCount: 0 };
        }
        // Framework exists but no checks for this facility — just create checks
        return await createChecksForFacility(existing.id, companyId, facilityId);
    }

    // Create framework
    const framework = await prisma.complianceFramework.create({
        data: {
            code: 'ISM',
            version: '2018 Rev',
            description: 'International Safety Management Code — IMO Resolution A.741(18), as amended by MSC.273(85)',
            isActive: true,
            companyId,
        },
    });

    // Create sections and checks
    let totalChecks = 0;

    for (const sectionData of ISM_SECTIONS) {
        const section = await prisma.complianceSection.create({
            data: {
                sectionNo: sectionData.sectionNo,
                title: sectionData.title,
                description: sectionData.description,
                sortOrder: sectionData.sortOrder,
                frameworkId: framework.id,
            },
        });

        // Create checks for this section and facility
        for (const check of sectionData.checks) {
            await prisma.complianceCheck.create({
                data: {
                    requirement: check.requirement,
                    priority: check.priority,
                    status: 'not_assessed',
                    sectionId: section.id,
                    facilityId,
                    companyId,
                },
            });
            totalChecks++;
        }
    }

    logger.info('ISM framework seeded', { companyId, facilityId, sections: ISM_SECTIONS.length, checks: totalChecks });

    return {
        frameworkId: framework.id,
        sectionsCount: ISM_SECTIONS.length,
        checksCount: totalChecks,
    };
}

/**
 * Creates compliance checks for a facility using an existing framework's sections.
 */
async function createChecksForFacility(frameworkId: string, companyId: string, facilityId: string) {
    const sections = await prisma.complianceSection.findMany({
        where: { frameworkId },
        orderBy: { sortOrder: 'asc' },
    });

    let totalChecks = 0;
    for (const section of sections) {
        const sectionData = ISM_SECTIONS.find(s => s.sectionNo === section.sectionNo);
        if (!sectionData) continue;

        for (const check of sectionData.checks) {
            await prisma.complianceCheck.create({
                data: {
                    requirement: check.requirement,
                    priority: check.priority,
                    status: 'not_assessed',
                    sectionId: section.id,
                    facilityId,
                    companyId,
                },
            });
            totalChecks++;
        }
    }

    return { frameworkId, sectionsCount: 0, checksCount: totalChecks };
}
