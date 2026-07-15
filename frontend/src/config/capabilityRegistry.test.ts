import { describe, expect, it } from 'vitest';
import {
    CAPABILITY_KEYS,
    NAVIGATION_ITEMS,
    canUseNavigationItem,
    getNavigationItem,
    hasCapability,
} from './capabilityRegistry';

describe('capabilityRegistry', () => {
    it('uses one stable definition for all named navigation surfaces', () => {
        const item = getNavigationItem('access-management');
        expect(item).toEqual(expect.objectContaining({
            id: 'access-management',
            href: '/access-management',
            capability: CAPABILITY_KEYS.TENANT_ACCESS_MANAGE,
            facilityContext: 'none',
        }));
        expect(NAVIGATION_ITEMS.filter((candidate) => candidate.id === item?.id)).toHaveLength(1);
    });

    it('fails closed for missing, false, and unknown capability values', () => {
        expect(hasCapability(undefined, CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(hasCapability({}, CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(hasCapability({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: false }, CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(false);
        expect(hasCapability({ [CAPABILITY_KEYS.WORK_ORDERS_READ]: true }, CAPABILITY_KEYS.WORK_ORDERS_READ)).toBe(true);
    });

    it('requires facility context for facility-bound navigation', () => {
        const item = getNavigationItem('work-orders')!;
        const capabilities = { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true };
        expect(canUseNavigationItem(item, capabilities, null)).toBe(false);
        expect(canUseNavigationItem(item, capabilities, 'facility-1')).toBe(true);
    });
});
