import React, { forwardRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ConfirmDialog from './ConfirmDialog';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-dom', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-dom')>();
    return { ...actual, createPortal: (node: React.ReactNode) => node };
});
vi.mock('framer-motion', () => {
    const MotionDiv = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(function MotionDiv(props, ref) {
        return <div {...props} ref={ref} />;
    });
    return { motion: { div: MotionDiv }, AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</> };
});

describe('ConfirmDialog', () => {
    it('uses localized defaults and invokes cancel', () => {
        const onClose = vi.fn();
        render(
            <ConfirmDialog
                isOpen
                onClose={onClose}
                onConfirm={vi.fn()}
                title="Delete"
                message="Confirm deletion"
            />
        );

        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('button', { name: 'common.confirm' })).toHaveClass('min-h-11');
    });
});
