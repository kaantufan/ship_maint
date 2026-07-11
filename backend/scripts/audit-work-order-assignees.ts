import 'dotenv/config';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { prisma } from '../src/config/database';
import {
    auditWorkOrderFacilityAssignments,
    WorkOrderAssignmentFinding,
} from '../src/audits/workOrderFacilityAssignmentAudit';

interface CliOptions {
    companyId: string;
    includeNames: boolean;
    json: boolean;
    failOnFindings: boolean;
}

function printUsage(): void {
    console.log(`Usage:
  npm run audit:work-order-assignees -- --company-id <tenant-id> [options]

Options:
  --include-names       Include facility and assignee names (PII-sensitive)
  --json                Emit machine-readable JSON
  --fail-on-findings    Exit with status 2 when inconsistencies are found
  --help                Show this help

The audit is read-only and checks DRAFT, OPEN, IN_PROGRESS, and ON_HOLD work
orders. AUDIT_COMPANY_ID may be used instead of --company-id.`);
}

function parseArgs(args: string[]): CliOptions {
    let companyId = process.env.AUDIT_COMPANY_ID ?? '';
    let includeNames = false;
    let json = false;
    let failOnFindings = false;

    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === '--help') {
            printUsage();
            process.exit(0);
        } else if (arg === '--include-names') {
            includeNames = true;
        } else if (arg === '--json') {
            json = true;
        } else if (arg === '--fail-on-findings') {
            failOnFindings = true;
        } else if (arg === '--company-id') {
            companyId = args[index + 1] ?? '';
            index += 1;
        } else if (arg.startsWith('--company-id=')) {
            companyId = arg.slice('--company-id='.length);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    if (!companyId.trim()) {
        throw new Error('A tenant id is required. Pass --company-id or set AUDIT_COMPANY_ID.');
    }

    return { companyId: companyId.trim(), includeNames, json, failOnFindings };
}

function displayFinding(finding: WorkOrderAssignmentFinding, includeNames: boolean) {
    return {
        workOrderId: finding.workOrderId,
        workOrderNumber: finding.workOrderNumber,
        status: finding.status,
        facility: includeNames && finding.facilityName
            ? `${finding.facilityName} (${finding.facilityId})`
            : finding.facilityId ?? '[missing]',
        assignee: includeNames && finding.assigneeName
            ? `${finding.assigneeName} (${finding.assigneeId})`
            : finding.assigneeId,
        issues: finding.issues.join(', '),
    };
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    const db = getTenantPrisma(options.companyId);
    const result = await auditWorkOrderFacilityAssignments(db, {
        companyId: options.companyId,
    });

    if (options.json) {
        const output = {
            ...result,
            findings: result.findings.map((finding) => ({
                ...finding,
                facilityName: options.includeNames ? finding.facilityName : undefined,
                assigneeName: options.includeNames ? finding.assigneeName : undefined,
            })),
        };
        console.log(JSON.stringify(output, null, 2));
    } else {
        console.log(`Work-order assignee audit: ${result.findingCount} finding(s) across ${result.inspectedCount} inspected open work order(s).`);
        if (result.findings.length > 0) {
            console.table(result.findings.map((finding) => displayFinding(finding, options.includeNames)));
        }
        if (!options.includeNames) {
            console.log('Names are redacted by default. Re-run with --include-names in an authorized terminal if needed.');
        }
    }

    if (options.failOnFindings && result.findingCount > 0) {
        process.exitCode = 2;
    }
}

main()
    .catch((error) => {
        console.error(error instanceof Error ? error.message : 'Work-order assignee audit failed.');
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
