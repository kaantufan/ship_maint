import { describe, expect, it } from 'vitest';
import {
    isCutoverWriteBlocked,
    resolveCutoverControlPlaneCommissioning,
    resolveCutoverWriteMode,
} from './cutover';

describe('resolveCutoverWriteMode', () => {
    it('fails closed in production when unset', () => {
        expect(resolveCutoverWriteMode('production', undefined)).toBe('blocked');
    });

    it('keeps non-production development usable when unset', () => {
        expect(resolveCutoverWriteMode('development', undefined)).toBe('enabled');
        expect(resolveCutoverWriteMode('test', undefined)).toBe('enabled');
        expect(resolveCutoverWriteMode('development', '')).toBe('enabled');
    });

    it('reports the effective blocked state without duplicating mode rules', () => {
        expect(isCutoverWriteBlocked('production', undefined)).toBe(true);
        expect(isCutoverWriteBlocked('production', 'blocked')).toBe(true);
        expect(isCutoverWriteBlocked('production', 'enabled')).toBe(false);
    });

    it('accepts only the two explicit modes', () => {
        expect(resolveCutoverWriteMode('production', 'blocked')).toBe('blocked');
        expect(resolveCutoverWriteMode('production', 'enabled')).toBe('enabled');
        expect(() => resolveCutoverWriteMode('production', ' ENABLED ')).toThrow('CUTOVER_WRITE_MODE');
        expect(() => resolveCutoverWriteMode('production', 'maybe')).toThrow('CUTOVER_WRITE_MODE');
    });
});

describe('resolveCutoverControlPlaneCommissioning', () => {
    it('fails closed unless target commissioning is exactly enabled', () => {
        expect(resolveCutoverControlPlaneCommissioning(undefined)).toBe(false);
        expect(resolveCutoverControlPlaneCommissioning('')).toBe(false);
        expect(resolveCutoverControlPlaneCommissioning('false')).toBe(false);
        expect(resolveCutoverControlPlaneCommissioning('true')).toBe(true);
        expect(() => resolveCutoverControlPlaneCommissioning('TRUE'))
            .toThrow('CUTOVER_CONTROL_PLANE_COMMISSIONING');
        expect(() => resolveCutoverControlPlaneCommissioning('enabled'))
            .toThrow('CUTOVER_CONTROL_PLANE_COMMISSIONING');
    });
});
