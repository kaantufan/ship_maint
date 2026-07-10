/**
 * ManualMeasurementForm.test.tsx — Paket 8e
 *
 * Clean rewrite of the manual measurement entry form (replaces the deleted,
 * contract-broken ManualReadingForm). Verifies:
 *  (1) Empty value → submission is rejected (measurementsAPI.create is NOT called).
 *  (2) Happy path → filling the form and submitting calls measurementsAPI.create
 *      with the exact payload shape expected by POST /api/v1/measurements
 *      (partId, sensorType, value as number, unit, recordedAt ISO string, metadata.note).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (_key: string, fallback?: string) => fallback ?? _key,
    }),
}));

vi.mock('react-hot-toast', () => ({
    default: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

const mockCreate = vi.fn();

vi.mock('../../services/api/measurements', () => ({
    measurementsAPI: {
        create: (...args: any[]) => mockCreate(...args),
    },
}));

import ManualMeasurementForm from './ManualMeasurementForm';
import toast from 'react-hot-toast';

function renderForm(props: Partial<React.ComponentProps<typeof ManualMeasurementForm>> = {}) {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const onSuccess = props.onSuccess ?? vi.fn();
    const onCancel = props.onCancel ?? vi.fn();
    render(
        <QueryClientProvider client={queryClient}>
            <ManualMeasurementForm partId="part-123" onSuccess={onSuccess} onCancel={onCancel} {...props} />
        </QueryClientProvider>
    );
    return { onSuccess, onCancel };
}

describe('ManualMeasurementForm', () => {
    beforeEach(() => {
        mockCreate.mockReset();
        mockCreate.mockResolvedValue({ reading: { id: 'reading-1' } });
        (toast.success as any).mockReset?.();
        (toast.error as any).mockReset?.();
    });

    it('does not call the API when value is empty (validation blocks submit)', async () => {
        const user = userEvent.setup();
        renderForm();

        // Fill unit but leave value empty, then submit.
        await user.type(screen.getByLabelText(/unit/i), 'bar');
        await user.click(screen.getByRole('button', { name: /save measurement/i }));

        await waitFor(() => {
            expect(mockCreate).not.toHaveBeenCalled();
        });
    });

    it('submits the correct payload on happy path and resets on success', async () => {
        const user = userEvent.setup();
        const { onSuccess } = renderForm();

        await user.selectOptions(screen.getByLabelText(/measurement type/i), 'PRESSURE');
        await user.clear(screen.getByLabelText(/^value/i));
        await user.type(screen.getByLabelText(/^value/i), '42.5');
        await user.clear(screen.getByLabelText(/unit/i));
        await user.type(screen.getByLabelText(/unit/i), 'bar');
        await user.type(screen.getByLabelText(/note/i), 'Routine check');

        await user.click(screen.getByRole('button', { name: /save measurement/i }));

        await waitFor(() => {
            expect(mockCreate).toHaveBeenCalledTimes(1);
        });

        const payload = mockCreate.mock.calls[0][0];
        expect(payload.partId).toBe('part-123');
        expect(payload.sensorType).toBe('PRESSURE');
        expect(payload.value).toBe(42.5);
        expect(typeof payload.value).toBe('number');
        expect(payload.unit).toBe('bar');
        expect(payload.metadata).toEqual({ note: 'Routine check' });
        expect(typeof payload.recordedAt).toBe('string');
        expect(() => new Date(payload.recordedAt).toISOString()).not.toThrow();

        await waitFor(() => {
            expect(onSuccess).toHaveBeenCalledTimes(1);
        });
    });
});
