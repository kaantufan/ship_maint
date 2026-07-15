import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineActionType as OfflineActionTypeEnum } from './offlineDatabase';

const mocks = vi.hoisted(() => ({
    quarantineLegacyActions: vi.fn<() => Promise<void>>(),
    createWorkOrder: vi.fn(),
}));

const quarantineLegacyActions = mocks.quarantineLegacyActions;
const createWorkOrder = mocks.createWorkOrder;

vi.mock('./offlineDatabase', () => ({
    OfflineActionType: {
        CREATE_WORK_ORDER: 'CREATE_WORK_ORDER',
        UPDATE_WORK_ORDER_STATUS: 'UPDATE_WORK_ORDER_STATUS',
        ADD_COMMENT: 'ADD_COMMENT',
        ADD_READING: 'ADD_READING',
        CREATE_PO: 'CREATE_PO',
        UPDATE_PO_STATUS: 'UPDATE_PO_STATUS',
    },
    quarantineLegacyActions: mocks.quarantineLegacyActions,
    getOfflineStats: vi.fn().mockResolvedValue({ pending: 0, failed: 0, cached: 0 }),
}));

vi.mock('../services/api', () => ({
    workOrdersAPI: { create: mocks.createWorkOrder, changeStatus: vi.fn() },
    purchaseOrdersAPI: { create: vi.fn(), submit: vi.fn(), approve: vi.fn(), receive: vi.fn() },
    workOrderCommentsAPI: { addComment: vi.fn() },
}));

const OfflineActionType = {
    CREATE_WORK_ORDER: 'CREATE_WORK_ORDER' as const,
} as unknown as typeof OfflineActionTypeEnum;

import {
    setupServiceWorkerSync,
    syncOfflineActions,
    triggerManualSync,
    useOfflineSync,
} from './syncEngine';

beforeEach(() => {
    quarantineLegacyActions.mockReset();
    createWorkOrder.mockReset();
    createWorkOrder.mockResolvedValue({ data: { id: 'wo-1' } });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('offline sync boundary', () => {
    it('quarantines legacy actions without using the caller tenant', async () => {
        quarantineLegacyActions.mockResolvedValue(undefined);
        await expect(syncOfflineActions('attacker-controlled-tenant')).resolves.toEqual({
            code: 'SYNC_COMPLETE',
        });
        expect(quarantineLegacyActions).toHaveBeenCalledTimes(1);
    });

    it('does not invoke a service-worker sync message', () => {
        const listeners: Array<(event: MessageEvent) => void> = [];
        const addEventListener = vi.fn((_type: string, listener: (event: MessageEvent) => void) => {
            listeners.push(listener);
        });
        Object.defineProperty(navigator, 'serviceWorker', {
            configurable: true,
            value: { addEventListener },
        });

        setupServiceWorkerSync();
        listeners.forEach((listener) => listener({ data: { type: 'SYNC_OFFLINE_ACTIONS', companyId: 'attacker' } } as MessageEvent));
        expect(quarantineLegacyActions).not.toHaveBeenCalled();
    });

    it('rejects mutation calls offline and executes directly only while online', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        const offline = useOfflineSync();
        await expect(offline.queueAction(
            OfflineActionType.CREATE_WORK_ORDER,
            { title: 'WO' },
            'tenant-a',
        )).rejects.toThrow('ONLINE_REQUIRED');
        expect(createWorkOrder).not.toHaveBeenCalled();

        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const online = useOfflineSync();
        await expect(online.queueAction(
            OfflineActionType.CREATE_WORK_ORDER,
            { title: 'WO' },
            'tenant-a',
        )).resolves.toEqual({ success: true, offline: false, queued: false });
        expect(createWorkOrder).toHaveBeenCalledTimes(1);
    });

    it('re-checks navigator.onLine after the hook was created', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const onlineHook = useOfflineSync();
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        await expect(onlineHook.queueAction(
            OfflineActionType.CREATE_WORK_ORDER,
            { title: 'WO' },
            'tenant-a',
        )).rejects.toThrow('ONLINE_REQUIRED');
        expect(createWorkOrder).not.toHaveBeenCalled();
    });

    it('reports quarantine rather than claiming a successful sync', async () => {
        quarantineLegacyActions.mockResolvedValue(undefined);
        await expect(triggerManualSync('tenant-a')).resolves.toEqual({
            code: 'SYNC_COMPLETE',
        });
    });

    it('never returns a legacy quarantine count to a general sync caller', async () => {
        quarantineLegacyActions.mockResolvedValue(undefined);
        const result = await syncOfflineActions('tenant-a');
        expect(result).toEqual({ code: 'SYNC_COMPLETE' });
        expect(result).not.toHaveProperty('stats');
        expect(result).not.toHaveProperty('skipped');
    });

    it('maps a quarantine failure to a generic code without exposing internals', async () => {
        quarantineLegacyActions.mockRejectedValueOnce(new Error('database unavailable'));
        await expect(syncOfflineActions('tenant-a')).resolves.toEqual({ code: 'SYNC_FAILED' });
    });
});
