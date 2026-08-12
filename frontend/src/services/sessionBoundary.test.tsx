import { act, render, screen } from '@testing-library/react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appQueryClient } from './queryClient';
import { queryKeys } from './queryKeys';
import { useAuthStore, type User } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useSelectionStore } from '../store/selectionStore';
import { useChatStore } from '../store/chatStore';
import { DEFAULT_BRANDING, useBrandingStore } from '../store/brandingStore';
import { parseQuantityDecimalString } from '../lib/decimalString';
import {
    clearInventoryCommandRegistry,
    findInventoryCommand,
    getInventoryCommand,
} from './inventoryCommandRegistry';
import { loadReadSnapshot, writeReadSnapshot } from '../db/readSnapshotStore';
import { loadLocalDraft, saveLocalDraft } from '../db/localDraftStore';

const userA: User = {
    id: 'user-a',
    email: 'admin-a@tenant-a.test',
    name: 'Admin A',
    role: 'ADMIN',
    companyId: 'tenant-a',
    companyName: 'Tenant A',
    rank: null,
};

const userB: User = {
    id: 'user-b',
    email: 'manager-b@tenant-b.test',
    name: 'Manager B',
    role: 'MANAGER',
    companyId: 'tenant-b',
    companyName: 'Tenant B',
    rank: null,
};

const fetchPersonnel = vi.fn(() => new Promise<never>(() => undefined));

function PersonnelProbe() {
    const { data } = useQuery({
        queryKey: queryKeys.personnel.all(),
        queryFn: fetchPersonnel,
    });
    const personnel = (data as { data?: Array<{ email: string }> } | undefined)?.data ?? [];
    return <div>{personnel.map(({ email }) => <span key={email}>{email}</span>)}</div>;
}

function SessionShell() {
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
    const user = useAuthStore((state) => state.user);
    if (!isAuthenticated || !user) return <div>Signed out</div>;
    return (
        <div>
            <span>{user.email}</span>
            <PersonnelProbe />
        </div>
    );
}

describe('frontend session boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        appQueryClient.clear();
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            sessionEpoch: 0,
        });
        useFacilityStore.getState().clearCurrentFacility();
        useSelectionStore.getState().setSelectionMode(false);
        useChatStore.getState().setChatOpen(false);
        useBrandingStore.getState().resetBranding();
        clearInventoryCommandRegistry();
        localStorage.clear();
    });

    it('does not expose tenant A personnel data after logout and tenant B login in the same SPA', async () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        appQueryClient.setQueryData(queryKeys.personnel.all(), {
            data: [{ id: 'person-a', email: 'sensitive-person@tenant-a.test' }],
        });
        useFacilityStore.getState().setCurrentFacility({
            id: 'facility-a',
            name: 'Tenant A Facility',
            sector: 'MARITIME',
            isActive: true,
            isDeleted: false,
        });
        useSelectionStore.getState().setSelectionMode(true);
        useSelectionStore.getState().selectAll(['person-a']);
        useChatStore.getState().setChatOpen(true);
        useBrandingStore.getState().setBranding({
            companyName: 'Tenant A',
            appTitle: 'Tenant A CMMS',
            faviconUrl: 'https://tenant-a.test/favicon.ico',
        });
        expect(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.getAttribute('href'))
            .toBe('https://tenant-a.test/favicon.ico');

        render(
            <QueryClientProvider client={appQueryClient}>
                <SessionShell />
            </QueryClientProvider>,
        );
        expect(screen.getByText('sensitive-person@tenant-a.test')).toBeInTheDocument();

        act(() => {
            useAuthStore.getState().logout();
        });
        expect(screen.getByText('Signed out')).toBeInTheDocument();

        act(() => {
            useAuthStore.getState().login('access-b', 'refresh-b', userB);
        });

        expect(screen.getByText('manager-b@tenant-b.test')).toBeInTheDocument();
        expect(screen.queryByText('sensitive-person@tenant-a.test')).not.toBeInTheDocument();
        expect(appQueryClient.getQueryData(queryKeys.personnel.all())).toBeUndefined();
        expect(useFacilityStore.getState()).toMatchObject({
            currentFacilityId: null,
            currentFacility: null,
        });
        expect(useSelectionStore.getState()).toMatchObject({
            selectedIds: [],
            isSelectionMode: false,
        });
        expect(useChatStore.getState().isChatOpen).toBe(false);
        expect(useBrandingStore.getState().branding).toEqual(DEFAULT_BRANDING);
        expect(document.title).toBe('Neryth');
        expect(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.getAttribute('href'))
            .toBe('/favicon.svg');
    });

    it('clears offline snapshots and drafts across logout and principal replacement', () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        const scopeA = { companyId: userA.companyId, userId: userA.id, facilityId: 'facility-a' };
        writeReadSnapshot('dashboard', scopeA, { title: 'Tenant A' });
        saveLocalDraft('work-order', scopeA, { title: 'Tenant A draft' });
        expect(loadReadSnapshot('dashboard', scopeA)).toEqual({ title: 'Tenant A' });
        expect(loadLocalDraft('work-order', scopeA)).toEqual({ title: 'Tenant A draft' });

        act(() => {
            useAuthStore.getState().logout();
            useAuthStore.getState().login('access-b', 'refresh-b', userB);
        });

        expect(loadReadSnapshot('dashboard', scopeA)).toBeNull();
        expect(loadLocalDraft('work-order', scopeA)).toBeNull();
    });

    it('clears offline snapshots and drafts when the active facility changes', () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
            useFacilityStore.getState().setCurrentFacility({
                id: 'facility-a',
                name: 'Tenant A Facility',
                sector: 'MARITIME',
                isActive: true,
                isDeleted: false,
            });
        });
        const scopeA = { companyId: userA.companyId, userId: userA.id, facilityId: 'facility-a' };
        writeReadSnapshot('dashboard', scopeA, { title: 'Facility A' });
        saveLocalDraft('work-order', scopeA, { title: 'Facility A draft' });

        act(() => {
            useFacilityStore.getState().setCurrentFacility({
                id: 'facility-b',
                name: 'Tenant A Workshop',
                sector: 'MANUFACTURING',
                isActive: true,
                isDeleted: false,
            });
        });

        expect(loadReadSnapshot('dashboard', scopeA)).toBeNull();
        expect(loadLocalDraft('work-order', scopeA)).toBeNull();
    });

    it('cancels an old tenant query so its late response cannot repopulate the cache', async () => {
        let resolveTenantA!: (value: { data: Array<{ email: string }> }) => void;
        const tenantAResponse = new Promise<{ data: Array<{ email: string }> }>((resolve) => {
            resolveTenantA = resolve;
        });

        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        const oldRequest = appQueryClient.fetchQuery({
            queryKey: ['tenant-a', 'late-personnel'],
            queryFn: () => tenantAResponse,
        }).catch((error: unknown) => error);

        act(() => {
            useAuthStore.getState().logout();
            useAuthStore.getState().login('access-b', 'refresh-b', userB);
        });
        resolveTenantA({ data: [{ email: 'late-secret@tenant-a.test' }] });
        await oldRequest;

        expect(appQueryClient.getQueryData(['tenant-a', 'late-personnel'])).toBeUndefined();
    });

    it('applies a remote session replacement once without rebroadcasting it', () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        const oldPrincipal = `${userA.companyId}:${userA.id}`;
        getInventoryCommand(
            oldPrincipal,
            'adjustment',
            'part-1',
            { type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Issued to WO-7', expectedVersion: 3 },
        );
        const persistedReplacement = JSON.stringify({
            state: {
                user: {
                    id: userB.id,
                    name: userB.name,
                    role: userB.role,
                    companyId: userB.companyId,
                    rank: userB.rank,
                },
                isAuthenticated: true,
            },
            version: 0,
        });
        const storageWrite = vi.spyOn(Storage.prototype, 'setItem');
        const remoteEvent = JSON.stringify({
            version: 1,
            type: 'SESSION_REPLACED',
            id: 'remote-replacement-1',
            sourceId: 'another-tab',
            principalId: userB.id,
            companyId: userB.companyId,
            authorizationSignature: 'different-principal',
            persistedAuthState: persistedReplacement,
        });

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'neryth-session-event',
                newValue: remoteEvent,
            }));
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'neryth-session-event',
                newValue: remoteEvent,
            }));
        });

        expect(useAuthStore.getState()).toMatchObject({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            sessionEpoch: 2,
        });
        expect(findInventoryCommand(oldPrincipal, 'adjustment', 'part-1')).toBeNull();
        expect(localStorage.getItem('auth-storage')).toBe(persistedReplacement);
        expect(storageWrite.mock.calls.some(([key]) => key === 'neryth-session-event')).toBe(false);
        storageWrite.mockRestore();
    });

    it('fails closed on a same-principal authorization event until a fresh auth snapshot exists', () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        const principal = `${userA.companyId}:${userA.id}`;
        getInventoryCommand(
            principal,
            'adjustment',
            'part-1',
            { type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Issued to WO-7', expectedVersion: 3 },
        );

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'neryth-session-event',
                newValue: JSON.stringify({
                    version: 1,
                    type: 'AUTHORIZATION_CHANGED',
                    id: 'remote-authorization-change-1',
                    sourceId: 'another-tab',
                    principalId: userA.id,
                    companyId: userA.companyId,
                    authorizationSignature: 'updated-authorization',
                }),
            }));
        });

        expect(findInventoryCommand(principal, 'adjustment', 'part-1')).toBeNull();
        expect(useAuthStore.getState()).toMatchObject({
            user: null,
            isAuthenticated: false,
            token: null,
            refreshToken: null,
            sessionEpoch: 2,
        });
    });

    it('does not let a sibling tab retain an old server capability snapshot after authz loss', () => {
        const capabilityUser: User = {
            ...userA,
            capabilities: { 'inventory.adjust': true },
            authzEpoch: 'authz-before',
        };
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', capabilityUser);
        });
        appQueryClient.setQueryData(['server-capabilities', capabilityUser.id], {
            'inventory.adjust': true,
        });

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'neryth-session-event',
                newValue: JSON.stringify({
                    version: 1,
                    type: 'AUTHORIZATION_CHANGED',
                    id: 'remote-capability-revocation-1',
                    sourceId: 'sibling-tab',
                    principalId: capabilityUser.id,
                    companyId: capabilityUser.companyId,
                    authorizationSignature: JSON.stringify({
                        id: capabilityUser.id,
                        companyId: capabilityUser.companyId,
                        capabilities: [['inventory.adjust', false]],
                        authzEpoch: 'authz-after',
                    }),
                }),
            }));
        });

        expect(useAuthStore.getState().user).toBeNull();
        expect(useAuthStore.getState().isAuthenticated).toBe(false);
        expect(appQueryClient.getQueryData(['server-capabilities', capabilityUser.id])).toBeUndefined();
        expect(localStorage.getItem('auth-storage')).toBeNull();
    });

    it('clears the local principal on a remote logout without emitting an echo', () => {
        act(() => {
            useAuthStore.getState().login('access-a', 'refresh-a', userA);
        });
        const storageWrite = vi.spyOn(Storage.prototype, 'setItem');

        act(() => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: 'neryth-session-event',
                newValue: JSON.stringify({
                    version: 1,
                    type: 'SESSION_CLEARED',
                    id: 'remote-clear-1',
                    sourceId: 'another-tab',
                }),
            }));
        });

        expect(useAuthStore.getState()).toMatchObject({
            user: null,
            isAuthenticated: false,
            sessionEpoch: 2,
        });
        expect(localStorage.getItem('auth-storage')).toBeNull();
        expect(storageWrite.mock.calls.some(([key]) => key === 'neryth-session-event')).toBe(false);
        storageWrite.mockRestore();
    });
});
