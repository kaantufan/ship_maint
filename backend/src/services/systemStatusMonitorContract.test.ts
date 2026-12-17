import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/database', () => ({ prisma: {} }));

import { parseMonitorLines } from './systemStatusService';

/**
 * scripts/monitor.sh is the only writer of the host lines this screen maps. If somebody renames
 * a label or adds a check, this test fails instead of the check silently going missing from the panel.
 */
const monitor = readFileSync(path.resolve(__dirname, '..', '..', '..', 'scripts', 'monitor.sh'), 'utf8');

const SUBSTITUTIONS: Record<string, string[]> = {
    service: ['db', 'redis', 'backend', 'worker', 'frontend'],
    label: ['Scheduled backup', 'WAL archive'], // check_freshness_marker "<label>" ...
};

function loggedLabels(icon: string): string[] {
    const labels = new Set<string>();
    for (const match of monitor.matchAll(new RegExp(`log "${icon}\\s+([^"]+)"`, 'gu'))) {
        const text = match[1];
        const head = text.includes(':') ? text.slice(0, text.indexOf(':')) : text;
        const variable = /^\$\{(\w+)\}$/.exec(head)?.[1];
        const values = variable && SUBSTITUTIONS[variable] ? SUBSTITUTIONS[variable] : [head.replace(/\$\{[^}]+\}/g, 'x')];
        values.forEach((value) => labels.add(value));
    }
    return [...labels];
}

const line = (icon: string, label: string) => `[2026-12-17 13:00:00] ${icon} ${label}: detail`;
// Result lines that are not a check of their own.
const NOT_CHECKS = ['All checks passed', 'x issue(s) detected!', 'Monitor success evidence could not be committed'];

describe('monitor.sh log lines and the system status registry', () => {
    it('finds the labels it is meant to guard', () => {
        expect(loggedLabels('❌').length).toBeGreaterThan(25);
        expect(loggedLabels('✅')).toContain('API health');
        expect(loggedLabels('❌')).toContain('Scheduled backup');
    });

    it('maps every failing log label to a named check, never to the unmapped catch-all', () => {
        const unmapped = loggedLabels('❌').filter((label) => {
            const observed = parseMonitorLines([line('❌', label)]);
            return observed.size !== 1 || observed.get('host-other')?.parts.unmapped === 'FAIL';
        });
        expect(unmapped).toEqual([]);
    });

    it('maps every warning and success label too, so none of them loses its evidence', () => {
        const labels = [...loggedLabels('⚠️'), ...loggedLabels('✅')].filter((label) => !NOT_CHECKS.includes(label));
        const ignored = labels.filter((label) => parseMonitorLines([line('✅', label)]).size === 0);
        expect(ignored).toEqual([]);
    });
});
