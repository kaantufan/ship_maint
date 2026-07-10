import { systemsAPI, partsAPI } from '../services/api';

export type ScanEntityType = 'facility' | 'system' | 'part';

export interface ParsedScanCode {
    entityType: ScanEntityType;
    entityId: string;
}

const SCAN_CODE_RE = /\/scan\/(facility|system|part)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/**
 * Parse a raw scanned code (full URL from buildScanUrl, or a bare path) into
 * its entity type + id. Returns null if the code does not match the expected
 * /scan/{entityType}/{uuid} shape (mirrors the backend scan.ts UUID guard).
 */
export function parseScanCode(raw: string): ParsedScanCode | null {
    if (!raw) return null;
    const match = raw.match(SCAN_CODE_RE);
    if (!match) return null;
    const [, entityType, entityId] = match;
    return { entityType: entityType.toLowerCase() as ScanEntityType, entityId };
}

/**
 * Resolve a parsed scan code into a client-side route. The backend's
 * scan.ts routeMap incorrectly points system/part scans at
 * /facilities/{entityId} (using the system/part id as if it were the
 * facility id). This resolver corrects that by looking up the parent
 * facility via the systems/parts APIs before building the path.
 */
export async function resolveScanPath(entityType: ScanEntityType, entityId: string): Promise<string> {
    switch (entityType) {
        case 'facility':
            return `/facilities/${entityId}?scan=facility&scanId=${entityId}`;
        case 'system': {
            const r = await systemsAPI.getById(entityId);
            return `/facilities/${r.data.facilityId}?scan=system&scanId=${entityId}`;
        }
        case 'part': {
            const r = await partsAPI.getById(entityId);
            return `/facilities/${r.data.system.facilityId}?scan=part&scanId=${entityId}`;
        }
        default:
            throw new Error(`Unsupported scan entity type: ${entityType}`);
    }
}
