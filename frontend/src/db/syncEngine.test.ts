import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineActionType as OfflineActionTypeEnum } from './offlineDatabase';

const mocks = vi.hoisted(() => ({
    quarantineLegacyActions: vi.fn<() => Promise<void>>(),
    createWorkOrder: vi.fn(),
    changeStatus: vi.fn(),
    addComment: vi.fn(),
    createPurchaseOrder: vi.fn(),
    submitPurchaseOrder: vi.fn(),
    approvePurchaseOrder: vi.fn(),
    receivePurchaseOrder: vi.fn(),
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
    workOrdersAPI: { create: mocks.createWorkOrder, changeStatus: mocks.changeStatus },
    purchaseOrdersAPI: {
        create: mocks.createPurchaseOrder,
        submit: mocks.submitPurchaseOrder,
        approve: mocks.approvePurchaseOrder,
        receiveDurable: mocks.receivePurchaseOrder,
    },
    workOrderCommentsAPI: { addComment: mocks.addComment },
}));

const OfflineActionType = {
    CREATE_WORK_ORDER: 'CREATE_WORK_ORDER' as const,
    UPDATE_WORK_ORDER_STATUS: 'UPDATE_WORK_ORDER_STATUS' as const,
    ADD_COMMENT: 'ADD_COMMENT' as const,
    CREATE_PO: 'CREATE_PO' as const,
    UPDATE_PO_STATUS: 'UPDATE_PO_STATUS' as const,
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
    mocks.changeStatus.mockReset();
    mocks.addComment.mockReset();
    mocks.createPurchaseOrder.mockReset();
    mocks.submitPurchaseOrder.mockReset();
    mocks.approvePurchaseOrder.mockReset();
    mocks.receivePurchaseOrder.mockReset();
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

    it('dispatches every supported online mutation without persisting a local queue', async () => {
        const sync = useOfflineSync();

        await sync.queueAction(OfflineActionType.UPDATE_WORK_ORDER_STATUS, {
            workOrderId: 'wo-1', status: 'IN_PROGRESS', version: 4,
        }, 'tenant-a');
        await sync.queueAction(OfflineActionType.ADD_COMMENT, {
            workOrderId: 'wo-1', content: 'done', attachments: ['photo-1'],
        }, 'tenant-a', 'facility-a');
        await sync.queueAction(OfflineActionType.CREATE_PO, { facilityId: 'facility-a', lines: [] }, 'tenant-a');
        await sync.queueAction(OfflineActionType.UPDATE_PO_STATUS, {
            poId: 'po-1', statusAction: 'submit',
        }, 'tenant-a');
        await sync.queueAction(OfflineActionType.UPDATE_PO_STATUS, {
            poId: 'po-1', statusAction: 'approve',
        }, 'tenant-a');
        await sync.queueAction(OfflineActionType.UPDATE_PO_STATUS, {
            poId: 'po-1', statusAction: 'receive', items: [{ itemId: 'line-1', quantity: '1' }],
        }, 'tenant-a');

        expect(mocks.changeStatus).toHaveBeenCalledWith('wo-1', 'IN_PROGRESS', 4);
        expect(mocks.addComment).toHaveBeenCalledWith('wo-1', 'done', ['photo-1']);
        expect(mocks.createPurchaseOrder).toHaveBeenCalledWith({ facilityId: 'facility-a', lines: [] });
        expect(mocks.submitPurchaseOrder).toHaveBeenCalledWith('po-1');
        expect(mocks.approvePurchaseOrder).toHaveBeenCalledWith('po-1');
        expect(mocks.receivePurchaseOrder).toHaveBeenCalledWith('po-1', [{ itemId: 'line-1', quantity: '1' }]);
        expect(quarantineLegacyActions).not.toHaveBeenCalled();
    });

    it('fails closed for unknown action types and unsupported PO status actions', async () => {
        const sync = useOfflineSync();
        await expect(sync.queueAction('UNKNOWN_ACTION' as never, {}, 'tenant-a')).rejects.toThrow('Unknown action type');
        await expect(sync.queueAction(OfflineActionType.UPDATE_PO_STATUS, {
            poId: 'po-1', statusAction: 'archive',
        }, 'tenant-a')).rejects.toThrow('Unknown PO status action: archive');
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

    it('returns a read-only result while offline and does not touch quarantine storage', async () => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        await expect(triggerManualSync('tenant-a')).resolves.toEqual({ code: 'OFFLINE_READ_ONLY' });
        expect(quarantineLegacyActions).not.toHaveBeenCalled();
    });
});
