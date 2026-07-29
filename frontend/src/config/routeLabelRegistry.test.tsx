import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { buildPaletteCommands } from '../lib/paletteCommands';
import { CAPABILITY_KEYS, type CapabilityMap } from './capabilityRegistry';

interface PageIdentityFinding {
    code: string;
    location: string;
    message: string;
}

interface PageIdentityChecker {
    collectPageIdentityFindings(): PageIdentityFinding[];
}

const require = createRequire(import.meta.url);
const checker = require('../../../scripts/check-authenticated-page-identity.cjs') as PageIdentityChecker;

const terminology = {
    dashboard: 'Dashboard',
    workOrders: 'Work Orders',
    maintenance: 'Maintenance',
    fleet: 'Fleet',
    facility: 'Facility',
    facilities: 'Facilities',
    system: 'System',
    systems: 'Systems',
    part: 'Part',
    parts: 'Parts',
    inventory: 'Inventory',
    suppliers: 'Suppliers',
    manuals: 'Manuals',
    certificates: 'Certificates',
    personnel: 'Personnel',
    settings: 'Settings',
} as never;

const translate = (key: string, fallback?: string) => fallback ?? key;
const capabilities = Object.fromEntries(
    Object.values(CAPABILITY_KEYS).map((capability) => [capability, true]),
) as CapabilityMap;

describe('authenticated route label identity', () => {
    it('uses the selected-facility systems term for /assets in the command palette', () => {
        const assetCommand = buildPaletteCommands(
            terminology,
            translate,
            'DEFAULT',
            capabilities,
            'facility-1',
        ).find((command) => command.path === '/assets');

        expect(assetCommand?.label).toBe('Systems');
    });

    it('keeps every authenticated route segment inside localized breadcrumb coverage', () => {
        const findings = checker.collectPageIdentityFindings()
            .filter((item) => item.code === 'BREADCRUMB_IDENTITY_MISSING');

        expect(findings, findings.map((item) => `${item.location} ${item.message}`).join('\n')).toEqual([]);
    });

    it('uses sector terminology for Work Orders and Maintenance page headings', () => {
        const findings = checker.collectPageIdentityFindings()
            .filter((item) => item.code === 'SECTOR_TITLE_DRIFT');

        expect(findings, findings.map((item) => `${item.location} ${item.message}`).join('\n')).toEqual([]);
    });

    it('renders one visible Dashboard control per semantic create action', () => {
        const findings = checker.collectPageIdentityFindings()
            .filter((item) => item.code === 'DUPLICATE_DASHBOARD_ACTION');

        expect(findings, findings.map((item) => `${item.location} ${item.message}`).join('\n')).toEqual([]);
    });
});
