import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { formatActivityEvent } from './activityEventLabels';

describe('activityEventLabels', () => {
    it('turns a canonical event into a human-readable sentence', () => {
        const copy = formatActivityEvent(i18n.t.bind(i18n), {
            id: 'event-1', eventCode: 'WORK_ORDER_COMPLETED', category: 'WORK_ORDER', occurredAt: '2026-07-15T12:00:00.000Z',
            outcome: 'SUCCESS', actor: { id: 'user-1', name: 'Ada', role: 'TECHNICIAN' }, company: { id: 'company-1', name: 'Acme' },
            facility: null, entity: { type: 'WorkOrder', id: 'wo-1', label: 'WO-1' }, variables: {},
        });

        expect(copy.primary).toContain('Ada');
        expect(copy.primary).toContain('WO-1');
        expect(copy.primary).not.toContain('/api/');
    });
});
