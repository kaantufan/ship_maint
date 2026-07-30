import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { CommentItem } from './CommentItem';
import { CommentPanel } from './CommentPanel';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));

interface TestComment {
    id: string;
    content: string;
    createdAt: string;
    updatedAt: string;
    userId: string;
    user: { id: string; name: string; avatar?: string };
    attachments: Array<{ url: string; type: string; name: string }>;
    isDeleted?: boolean;
    isUpdate?: boolean;
}

function comment(overrides: Partial<TestComment> = {}): TestComment {
    return {
        id: 'comment-1',
        content: 'Checked the pump',
        createdAt: '2026-07-30T09:59:30.000Z',
        updatedAt: '2026-07-30T10:00:32.000Z',
        userId: 'user-1',
        user: { id: 'user-1', name: 'Ada Lovelace' },
        attachments: [],
        ...overrides,
    };
}

describe('CommentItem', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders own edited comment, attachments and complete edit/delete controls', () => {
        const onEdit = vi.fn();
        const onDelete = vi.fn();
        render(
            <CommentItem
                comment={comment({
                    user: {
                        id: 'user-1',
                        name: 'Ada Lovelace',
                        avatar: 'https://example.com/ada.png',
                    },
                    attachments: [
                        { url: '/photo.jpg', type: 'image/jpeg', name: 'photo.jpg' },
                        { url: '/report.pdf', type: 'application/pdf', name: 'report.pdf' },
                    ],
                })}
                isOwn
                onEdit={onEdit}
                onDelete={onDelete}
            />,
        );

        expect(screen.getByAltText('Ada Lovelace')).toHaveAttribute(
            'src',
            'https://example.com/ada.png',
        );
        expect(screen.getByText('workOrders_comments_justNow')).toBeTruthy();
        expect(screen.getByText('workOrders_comments_edited')).toBeTruthy();
        expect(screen.getByText('photo.jpg').closest('a')).toHaveAttribute('href', '/photo.jpg');

        fireEvent.click(screen.getByTitle('common.edit'));
        const textbox = screen.getByRole('textbox');
        fireEvent.change(textbox, { target: { value: '  Updated inspection  ' } });
        const editControls = within(textbox.parentElement as HTMLElement).getAllByRole('button');
        fireEvent.click(editControls[0]);
        expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({
            id: 'comment-1',
            content: 'Updated inspection',
        }));

        fireEvent.click(screen.getByTitle('common.edit'));
        const secondTextbox = screen.getByRole('textbox');
        fireEvent.change(secondTextbox, { target: { value: 'discard me' } });
        const cancelControls = within(secondTextbox.parentElement as HTMLElement).getAllByRole('button');
        fireEvent.click(cancelControls[1]);
        expect(screen.getByText('Checked the pump')).toBeTruthy();

        fireEvent.click(screen.getByTitle('common.delete'));
        expect(screen.getByText('workOrders_comments_deleteConfirm')).toBeTruthy();
        fireEvent.click(screen.getByText('common.no'));
        expect(onDelete).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTitle('common.delete'));
        fireEvent.click(screen.getByText('common.yes'));
        expect(onDelete).toHaveBeenCalledWith('comment-1');
    });

    it('keeps whitespace-only edits open and hides owner controls for other users', () => {
        const { rerender } = render(
            <CommentItem comment={comment()} isOwn onEdit={vi.fn()} onDelete={vi.fn()} />,
        );
        fireEvent.click(screen.getByTitle('common.edit'));
        const textbox = screen.getByRole('textbox');
        fireEvent.change(textbox, { target: { value: '   ' } });
        fireEvent.click(within(textbox.parentElement as HTMLElement).getAllByRole('button')[0]);
        expect(screen.getByRole('textbox')).toBeTruthy();

        rerender(
            <CommentItem
                comment={comment({
                    updatedAt: '2026-07-30T09:59:30.500Z',
                    user: { id: 'user-2', name: 'Grace Brewster Hopper' },
                })}
                isOwn={false}
                onEdit={vi.fn()}
                onDelete={vi.fn()}
            />,
        );
        expect(screen.getByText('GB')).toBeTruthy();
        expect(screen.queryByTitle('common.edit')).toBeNull();
        expect(screen.queryByText('workOrders_comments_edited')).toBeNull();
    });

    it.each([
        ['2026-07-30T09:45:00.000Z', 'workOrders_comments_minutesAgo:{"count":15}'],
        ['2026-07-30T07:00:00.000Z', 'workOrders_comments_hoursAgo:{"count":3}'],
        ['2026-07-27T10:00:00.000Z', 'workOrders_comments_daysAgo:{"count":3}'],
        ['2026-07-01T10:00:00.000Z', 'Jul 1'],
    ])('formats timestamp %s safely', (createdAt, expected) => {
        render(
            <CommentItem
                comment={comment({ createdAt, updatedAt: createdAt })}
                isOwn={false}
                onEdit={vi.fn()}
                onDelete={vi.fn()}
            />,
        );
        expect(screen.getByText(expected)).toBeTruthy();
    });
});

describe('CommentPanel', () => {
    const scrollIntoView = vi.fn();

    beforeEach(() => {
        vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(scrollIntoView);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('shows connecting and connected empty states', () => {
        const props = {
            workOrderId: 'wo-1',
            socket: null,
            comments: [],
            onCommentsChange: vi.fn(),
            currentUserId: 'user-1',
            onEdit: vi.fn(),
            onDelete: vi.fn(),
        };
        const { rerender } = render(<CommentPanel {...props} isConnected={false} />);
        expect(screen.getByText('workOrders_comments_connecting')).toBeTruthy();

        rerender(<CommentPanel {...props} isConnected />);
        expect(screen.getByText('workOrders_comments_empty')).toBeTruthy();
        expect(screen.getByText('workOrders_comments_emptyHint')).toBeTruthy();
    });

    it('joins the room and handles new, update, delete, duplicate and typing events', () => {
        const handlers: Record<string, (value: unknown) => void> = {};
        const socket = {
            emit: vi.fn(),
            on: vi.fn((event: string, handler: (value: unknown) => void) => {
                handlers[event] = handler;
                return socket;
            }),
            off: vi.fn(() => socket),
        } as unknown as Socket;
        const onCommentsChange = vi.fn();
        const onDelete = vi.fn();
        const existing = comment();
        const { unmount } = render(
            <CommentPanel
                workOrderId="wo-1"
                socket={socket}
                isConnected
                comments={[existing]}
                onCommentsChange={onCommentsChange}
                currentUserId="user-1"
                onEdit={vi.fn()}
                onDelete={onDelete}
            />,
        );

        expect(socket.emit).toHaveBeenCalledWith('join:workorder', 'wo-1');
        expect(scrollIntoView).toHaveBeenCalled();

        handlers['comment:new'](comment({ id: 'comment-2', userId: 'user-2' }));
        expect(onCommentsChange).toHaveBeenLastCalledWith([
            existing,
            expect.objectContaining({ id: 'comment-2' }),
        ]);
        const callsAfterNew = onCommentsChange.mock.calls.length;
        handlers['comment:new'](comment({ id: 'comment-1' }));
        expect(onCommentsChange).toHaveBeenCalledTimes(callsAfterNew);

        handlers['comment:new'](comment({
            id: 'comment-1',
            content: 'Updated from socket',
            isUpdate: true,
        }));
        expect(onCommentsChange).toHaveBeenLastCalledWith([
            expect.objectContaining({ id: 'comment-1', content: 'Updated from socket' }),
        ]);
        handlers['comment:new'](comment({ id: 'comment-1', isDeleted: true }));
        expect(onCommentsChange).toHaveBeenLastCalledWith([]);

        act(() => {
            handlers['user:typing']({
                workOrderId: 'other',
                userId: 'user-2',
                userName: 'Grace',
                isTyping: true,
            });
            handlers['user:typing']({
                workOrderId: 'wo-1',
                userId: 'user-1',
                userName: 'Ada',
                isTyping: true,
            });
        });
        expect(screen.queryByText(/workOrders_comments_userTyping/)).toBeNull();

        fireEvent.click(screen.getByTitle('common.delete'));
        fireEvent.click(screen.getByText('common.yes'));
        expect(onDelete).toHaveBeenCalledWith('comment-1');

        act(() => {
            handlers['user:typing']({
                workOrderId: 'wo-1',
                userId: 'user-2',
                userName: 'Grace',
                isTyping: true,
            });
        });
        expect(screen.getByText('workOrders_comments_userTyping:{"name":"Grace"}')).toBeTruthy();
        act(() => {
            handlers['user:typing']({
                workOrderId: 'wo-1',
                userId: 'user-3',
                userName: 'Katherine',
                isTyping: true,
            });
        });
        expect(screen.getByText('workOrders_comments_peopleTyping:{"count":2}')).toBeTruthy();
        act(() => {
            handlers['user:typing']({
                workOrderId: 'wo-1',
                userId: 'user-2',
                userName: 'Grace',
                isTyping: false,
            });
        });
        expect(screen.getByText('workOrders_comments_userTyping:{"name":"Katherine"}')).toBeTruthy();

        unmount();
        expect(socket.off).toHaveBeenCalledWith('comment:new', handlers['comment:new']);
        expect(socket.off).toHaveBeenCalledWith('user:typing', handlers['user:typing']);
        expect(socket.emit).toHaveBeenCalledWith('leave:workorder', 'wo-1');
    });
});
