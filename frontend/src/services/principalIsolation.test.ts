import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore, type User } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

const makeUser = (id: string, companyId: string): User => ({
    id,
    email: `${id}@example.com`,
    name: id,
    role: 'ADMIN',
    companyId,
    companyName: companyId,
});

const makeFacility = (id: string) => ({
    id,
    name: id,
    sector: 'DEFAULT' as const,
    isActive: true,
    isDeleted: false,
});

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({ token: null, refreshToken: null, user: null, isAuthenticated: false, sessionEpoch: 0 });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
});

afterEach(() => {
    useAuthStore.getState().logout();
    localStorage.clear();
    sessionStorage.clear();
});

describe('principal session isolation', () => {
    it('does not expose User A state to another same-tenant user', () => {
        useAuthStore.getState().login('a', 'ra', makeUser('user-a', 'tenant-a'));
        useFacilityStore.getState().setCurrentFacility(makeFacility('facility-a'));
        useAuthStore.getState().login('b', 'rb', makeUser('user-b', 'tenant-a'));
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
    });

    it('does not expose a tenant A selection to tenant B', () => {
        useAuthStore.getState().login('a', 'ra', makeUser('user-a', 'tenant-a'));
        useFacilityStore.getState().setCurrentFacility(makeFacility('facility-a'));
        useAuthStore.getState().login('b', 'rb', makeUser('user-a', 'tenant-b'));
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
    });

    it('restores only the returning principal selection after live facility validation', () => {
        useAuthStore.getState().login('a', 'ra', makeUser('user-a', 'tenant-a'));
        useFacilityStore.getState().setCurrentFacility(makeFacility('facility-a'));
        useAuthStore.getState().logout();
        useAuthStore.getState().login('a2', 'ra2', makeUser('user-a', 'tenant-a'));
        // Session bootstrap starts with no facility to prevent an unsafe
        // X-Facility-ID flash. The server list must validate the assignment.
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
        useFacilityStore.getState().hydrateForPrincipal(
            { companyId: 'tenant-a', userId: 'user-a' },
            [makeFacility('facility-a')],
        );
        expect(useFacilityStore.getState().currentFacilityId).toBe('facility-a');
    });

    it('clears state on a remote two-tab logout event', () => {
        useAuthStore.getState().login('a', 'ra', makeUser('user-a', 'tenant-a'));
        useFacilityStore.getState().setCurrentFacility(makeFacility('facility-a'));
        window.dispatchEvent(new StorageEvent('storage', {
            key: 'neryth-session-event',
            newValue: JSON.stringify({ version: 1, type: 'SESSION_CLEARED', id: 'remote-1', sourceId: 'remote-tab' }),
        }));
        expect(useAuthStore.getState().isAuthenticated).toBe(false);
        expect(useFacilityStore.getState().currentFacilityId).toBeNull();
    });
});
