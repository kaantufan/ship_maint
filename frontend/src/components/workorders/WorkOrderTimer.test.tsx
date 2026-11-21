import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkOrderTimer } from './WorkOrderTimer';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const entry = {
    id: 'te-1', workOrderId: 'wo-1', technicianId: 't-1', technicianName: 'Ada',
    startTime: '2026-01-01T08:00:00.000Z', endTime: '2026-01-01T09:00:00.000Z',
    duration: 60, hourlyRate: 10, cost: 10,
};

function renderTimer(onDelete = vi.fn()) {
    render(
        <WorkOrderTimer
            workOrderId="wo-1" timeEntries={[entry]} currentTechnicianId="t-1" currentTechnicianName="Ada"
            hourlyRate={10} onStart={vi.fn()} onStop={vi.fn()} onDelete={onDelete} onUpdate={vi.fn()}
        />,
    );
    return onDelete;
}

describe('WorkOrderTimer', () => {
    it('names its icon-only entry actions (A11Y-01)', () => {
        renderTimer();
        expect(screen.getByRole('button', { name: 'common.edit' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.delete' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
        expect(screen.getByRole('button', { name: 'common.save' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'common.cancel' })).toBeInTheDocument();
        expect(screen.getByLabelText('workOrders.actualDuration')).toBeInTheDocument();
    });

    it('deletes a time entry only after in-app confirmation instead of native confirm() (UX-04)', async () => {
        const nativeConfirm = vi.fn();
        vi.stubGlobal('confirm', nativeConfirm);
        const onDelete = renderTimer();

        fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.confirmDeleteTimeEntryTitle' });
        expect(onDelete).not.toHaveBeenCalled();

        fireEvent.click(within(dialog).getByRole('button', { name: 'common.delete' }));
        await waitFor(() => expect(onDelete).toHaveBeenCalledWith('te-1'));
        expect(nativeConfirm).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });

    it('keeps the time entry when the delete confirmation is cancelled', async () => {
        const onDelete = renderTimer();

        fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
        const dialog = await screen.findByRole('dialog', { name: 'workOrders.confirmDeleteTimeEntryTitle' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(onDelete).not.toHaveBeenCalled();
    });
});
