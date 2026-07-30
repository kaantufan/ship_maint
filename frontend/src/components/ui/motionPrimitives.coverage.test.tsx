import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const motionState = vi.hoisted(() => ({
    dragEnds: [] as Array<(...args: any[]) => any>,
    drags: [] as Array<(...args: any[]) => any>,
    values: [] as Array<{ set: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> }>,
}));

vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const MotionDiv = React.forwardRef<HTMLDivElement, Record<string, any>>(
        ({
            children,
            onDragEnd,
            onDrag,
            initial: _initial,
            animate: _animate,
            exit: _exit,
            transition: _transition,
            drag: _drag,
            dragConstraints: _dragConstraints,
            dragElastic: _dragElastic,
            layout: _layout,
            style: _style,
            ...props
        }, ref) => {
            if (onDragEnd) motionState.dragEnds.push(onDragEnd);
            if (onDrag) motionState.drags.push(onDrag);
            return <div ref={ref} {...props}>{children}</div>;
        },
    );
    MotionDiv.displayName = 'MotionDiv';
    return {
        motion: { div: MotionDiv },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
        useMotionValue: (initial: number) => {
            const value = {
                set: vi.fn(),
                get: vi.fn(() => initial),
            };
            motionState.values.push(value);
            return value;
        },
        useTransform: () => 0,
    };
});

import {
    ActionSheet,
    BottomSheet,
    BottomSheetTrigger,
    ConfirmSheet,
} from './bottom-sheet';
import {
    PullToRefresh,
    Swipeable,
    SwipeableListItem,
} from './swipeable';

function pan(offsetX: number, velocityX = 0, offsetY = 0) {
    return {
        offset: { x: offsetX, y: offsetY },
        velocity: { x: velocityX, y: 0 },
    };
}

function last<T>(items: T[]): T {
    return items[items.length - 1];
}

describe('bottom sheet primitives', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        motionState.dragEnds.length = 0;
        motionState.drags.length = 0;
        motionState.values.length = 0;
    });

    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        document.body.style.overflow = '';
    });

    it('renders closed and fully decorated open states and restores scroll', () => {
        const onClose = vi.fn();
        const { rerender, container, unmount } = render(
            <BottomSheet isOpen={false} onClose={onClose}>
                Body
            </BottomSheet>,
        );
        expect(screen.queryByText('Body')).toBeNull();
        expect(document.body.style.overflow).toBe('');

        rerender(
            <BottomSheet
                isOpen
                onClose={onClose}
                title="Actions"
                description="Choose"
                contentClassName="content-extra"
            >
                Body
            </BottomSheet>,
        );
        expect(screen.getByText('Actions')).toBeTruthy();
        expect(screen.getByText('Choose')).toBeTruthy();
        expect(document.body.style.overflow).toBe('hidden');
        expect(container.querySelector('.content-extra')).toBeTruthy();

        fireEvent.keyDown(document, { key: 'Escape' });
        act(() => vi.advanceTimersByTime(200));
        expect(onClose).toHaveBeenCalledTimes(1);
        unmount();
        expect(document.body.style.overflow).toBe('');
    });

    it('handles backdrop, close button, ignored key, and both drag thresholds', () => {
        const onClose = vi.fn();
        const { container } = render(
            <BottomSheet isOpen onClose={onClose} title="Sheet">
                Content
            </BottomSheet>,
        );
        fireEvent.keyDown(document, { key: 'Enter' });
        expect(onClose).not.toHaveBeenCalled();

        const backdrop = container.querySelector('.fixed.inset-0') as HTMLElement;
        fireEvent.click(backdrop);
        act(() => vi.advanceTimersByTime(200));
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getAllByRole('button')[0]);
        act(() => vi.advanceTimersByTime(200));
        expect(onClose).toHaveBeenCalledTimes(2);

        const dragEnd = last(motionState.dragEnds);
        dragEnd({}, { offset: { y: 101 }, velocity: { y: 0 } });
        act(() => vi.advanceTimersByTime(200));
        dragEnd({}, { offset: { y: 0 }, velocity: { y: 501 } });
        act(() => vi.advanceTimersByTime(200));
        dragEnd({}, { offset: { y: 50 }, velocity: { y: 100 } });
        expect(onClose).toHaveBeenCalledTimes(4);
    });

    it('can ignore backdrop clicks and omit optional chrome', () => {
        const onClose = vi.fn();
        const { container } = render(
            <BottomSheet
                isOpen
                onClose={onClose}
                hideOnBackdropClick={false}
                showHandle={false}
                showCloseButton={false}
            >
                Minimal
            </BottomSheet>,
        );
        fireEvent.click(container.querySelector('.fixed.inset-0') as HTMLElement);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByText('Minimal')).toBeTruthy();
    });

    it('supports trigger, action sheet, disabled actions, icons, and cancel', () => {
        const trigger = vi.fn();
        const onClose = vi.fn();
        const active = vi.fn();
        const disabled = vi.fn();
        const { rerender } = render(
            <BottomSheetTrigger onClick={trigger}>Open</BottomSheetTrigger>,
        );
        fireEvent.click(screen.getByText('Open'));
        expect(trigger).toHaveBeenCalledTimes(1);

        rerender(
            <ActionSheet
                isOpen
                onClose={onClose}
                title="Actions"
                cancelLabel="Back"
                actions={[
                    {
                        label: 'Archive',
                        icon: <span>Icon</span>,
                        onClick: active,
                        destructive: true,
                    },
                    {
                        label: 'Disabled',
                        onClick: disabled,
                        disabled: true,
                    },
                ]}
            />,
        );
        fireEvent.click(screen.getByText('Archive'));
        expect(active).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByText('Disabled'));
        expect(disabled).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Back'));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('confirms and cancels destructive and default confirmation sheets', () => {
        const onClose = vi.fn();
        const onConfirm = vi.fn();
        const onCancel = vi.fn();
        const { rerender } = render(
            <ConfirmSheet
                isOpen
                onClose={onClose}
                onConfirm={onConfirm}
                onCancel={onCancel}
                title="Delete?"
                message="Permanent"
                destructive
                confirmLabel="Delete"
                cancelLabel="Keep"
            />,
        );
        fireEvent.click(screen.getByText('Delete'));
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByText('Keep'));
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(2);

        rerender(
            <ConfirmSheet
                isOpen
                onClose={onClose}
                onConfirm={onConfirm}
                onCancel={onCancel}
                message="Proceed"
            />,
        );
        expect(screen.getByText('common.areYouSure')).toBeTruthy();
        fireEvent.click(screen.getByText('Confirm'));
        fireEvent.click(screen.getByText('Cancel'));
    });
});

describe('swipeable primitives', () => {
    beforeEach(() => {
        motionState.dragEnds.length = 0;
        motionState.drags.length = 0;
        motionState.values.length = 0;
    });

    it('reveals and triggers both configured actions', () => {
        const left = vi.fn();
        const right = vi.fn();
        render(
            <Swipeable
                leftAction={{
                    icon: <span>L</span>,
                    label: 'Edit',
                    onTrigger: left,
                }}
                rightAction={{
                    icon: <span>R</span>,
                    label: 'Delete',
                    onTrigger: right,
                }}
            >
                Row
            </Swipeable>,
        );
        const dragEnd = last(motionState.dragEnds);
        dragEnd({}, pan(-101));
        expect(motionState.values[0].set).toHaveBeenCalledWith(-100);
        dragEnd({}, pan(101));
        expect(motionState.values[0].set).toHaveBeenCalledWith(100);
        dragEnd({}, pan(0));
        expect(motionState.values[0].set).toHaveBeenCalledWith(0);

        fireEvent.click(screen.getByText('Edit'));
        fireEvent.click(screen.getByText('Delete'));
        expect(left).toHaveBeenCalledTimes(1);
        expect(right).toHaveBeenCalledTimes(1);
    });

    it('emits direct swipe callbacks through distance and velocity branches', () => {
        const onSwipeLeft = vi.fn();
        const onSwipeRight = vi.fn();
        render(
            <Swipeable
                onSwipeLeft={onSwipeLeft}
                onSwipeRight={onSwipeRight}
                threshold={50}
            >
                Row
            </Swipeable>,
        );
        const dragEnd = last(motionState.dragEnds);
        dragEnd({}, pan(-51));
        dragEnd({}, pan(0, -501));
        dragEnd({}, pan(51));
        dragEnd({}, pan(0, 501));
        expect(onSwipeLeft).toHaveBeenCalledTimes(2);
        expect(onSwipeRight).toHaveBeenCalledTimes(2);
    });

    it('builds list item actions only when callbacks exist', () => {
        const onDelete = vi.fn();
        const onEdit = vi.fn();
        const { rerender } = render(
            <SwipeableListItem
                onDelete={onDelete}
                onEdit={onEdit}
                deleteLabel="Remove"
                editLabel="Change"
            >
                Item
            </SwipeableListItem>,
        );
        fireEvent.click(screen.getByText('Change'));
        fireEvent.click(screen.getByText('Remove'));
        expect(onEdit).toHaveBeenCalledTimes(1);
        expect(onDelete).toHaveBeenCalledTimes(1);

        rerender(<SwipeableListItem>Plain</SwipeableListItem>);
        expect(screen.queryByText('Change')).toBeNull();
        expect(screen.queryByText('Remove')).toBeNull();
    });

    it('refreshes only after a full top-edge pull and resets otherwise', async () => {
        const onRefresh = vi.fn().mockResolvedValue(undefined);
        const { container } = render(
            <PullToRefresh onRefresh={onRefresh} pullDistance={50}>
                Content
            </PullToRefresh>,
        );
        const root = container.firstElementChild as HTMLDivElement;
        Object.defineProperty(root, 'scrollTop', { value: 0, writable: true });

        const drag = last(motionState.drags);
        act(() => {
            drag({}, pan(0, 0, 100));
        });
        const dragEnd = last(motionState.dragEnds);
        await act(async () => {
            await dragEnd();
        });
        expect(onRefresh).toHaveBeenCalledTimes(1);
        expect(motionState.values.some(
            (value) => value.set.mock.calls.some((call) => call[0] === 0),
        )).toBe(true);

        await act(async () => {
            await last(motionState.dragEnds)();
        });
        expect(onRefresh).toHaveBeenCalledTimes(1);

        root.scrollTop = 10;
        act(() => {
            last(motionState.drags)({}, pan(0, 0, 100));
            last(motionState.drags)({}, pan(0, 0, -10));
        });
    });
});
